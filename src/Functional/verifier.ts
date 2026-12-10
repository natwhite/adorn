/**
 * The bands of one recorded call, judged again (DEC-169; Adorn DEC-168, Hence DEC-469): the core half of the
 * out-of-process verifier, on `adorn/introspection`. The record half (`adorn/record`: reading a record, decoding its
 * values, the contract digest, comparing the child's claims) is built on it.
 *
 * - `loadStep` loads one step's contract once: every descriptor a band checks is rebuilt from the snapshot JSON with
 *   `constraintFromJSON` (a reified `requires`/`ensures` clause too), so a check is derived from what the contract states
 *   and never from an object the recorded code made. A closure clause, or an `Old(...)` capture, is in the snapshot only
 *   as being one: it is taken from the module's `contract()` function when one is given, and is otherwise not evaluated.
 * - `judgeBands` judges every band of one call by the band evaluator `contract()` itself runs (`./bands`), on values
 *   the caller supplies as fresh copies, one per clause: a clause that changes its input changes only its own copy. A
 *   value the caller cannot supply exactly (`opaque`), a clause that could not be had, or a check that read a
 *   capability bag (the caller's stand-in for a bag reports the read) leaves its band `unknown`, never held, and the
 *   band says why in `partly`. The effects band is judged from the host's log of uses with `permits`, the frame's own
 *   rule.
 *
 * Nothing here does I/O. It does run the closure clauses the module holds, which are the recorded code's; its verdict
 * for such a clause is sound only when the clause reads nothing but its parameters (`pure-clauses`, DEC-140).
 */

import {constraintFromJSON, type SerializedConstraint} from '../Core/Descriptor';
import type {Postcondition, Precondition} from '../Core/ContractRegistry';
import {argumentsReferenced, relationalPostcondition, relationalPrecondition} from '../Core/relations';
import {captureOldState} from '../Core/prestate';
import {
    normaliseEffects,
    permits,
    type EffectAccess,
    type EffectViolation,
    type NormalEffect,
} from '../Core/effects';
import type {RecordedBand} from '../Core/callRecorder';
import type {ViolationFacts} from '../Core/Observation';
import {contractSnapshot} from '../Projections/contractDiff';
import {contractMetaOf, contractSpecOf, type Slot} from './contract';
import {
    judgeEffects,
    judgeEnsures,
    judgeParams,
    judgeRequires,
    judgeReturns,
    judgeSignature,
    type BandJudgement,
} from './bands';

// ---------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------

/** A `contract()` function, as a freshly loaded frozen module exports it. */
export type ContractFunction = (...args: never[]) => unknown;

/**
 * Where a step's contract comes from: the module's `contract()` function (its snapshot is taken, and its closure clauses
 * are run), or a stored snapshot, with the module's function beside it when its closure clauses are to be run.
 */
export type VerifierSource =
    ContractFunction | {readonly snapshot: unknown; readonly contract?: ContractFunction};

/**
 * One world use the host performed, under the call or a call inside it (the program's uses only: a guard's own probe is
 * not one). `access` lists the accesses the use may have been when the record does not settle which (a file write with
 * no mode and no `exists` probe is `create` or `write`). `place` is the place as the frame names it, `undefined` when
 * the record says it lies outside the bag's root, `null` when the record does not say (no guard probe located it).
 */
export interface HostUse {
    readonly world: string;
    readonly access: ReadonlyArray<EffectAccess>;
    readonly place: string | undefined | null;
    readonly operation: string;
    /** The environment's names ignore case (the bag's manifest says so). */
    readonly caseless?: true;
    /**
     * The use was asynchronous and had not finished when the call settled (DEC-170): the frame finds it `unfinished`
     * when it closes.
     */
    readonly unfinished?: true;
    /** The record's `seq` of the use, for a reader. */
    readonly seq?: number;
}

/** A use the child says a frame refused, from an `effect.refused` entry. */
export interface RefusedUse {
    readonly world: string;
    readonly access: string;
    readonly place: string | null;
    readonly operation: string;
    readonly reason: string;
    readonly seq?: number;
}

/**
 * One recorded value, as the caller supplies it: a fresh copy per call of `fresh`, or why it cannot be supplied exactly.
 * `fresh` is given the function to call when a check reads a capability bag inside the value (the caller decodes a bag
 * to a stand-in that calls it, then throws).
 */
export interface RecordedValue {
    /** Why the value cannot be supplied as it was judged; `undefined` when it can. */
    readonly opaque?: string;
    fresh(onBagRead: () => void): unknown;
}

/** One call's recorded values, as `judgeBands` reads them. */
export interface RecordedCallValues {
    /** The arguments, one value each; `undefined` when the record holds no argument list. */
    readonly args?: ReadonlyArray<RecordedValue>;
    /**
     * Whether an argument is an object or an array the body could have changed (a bag is not one): an ensures clause
     * that reads the arguments is then judged against them as the call entered, and says so.
     */
    readonly argsChangeable?: boolean;
    /** Where an argument holds a capability bag other than as the argument itself (the frame cannot guard it, DEC-142). */
    readonly bagsInside?: ReadonlyArray<string>;
    /** The result, for a call that returned. */
    readonly result?: RecordedValue;
    /** Why there is no result (the call threw, or the record holds no outcome); read when `result` is absent. */
    readonly noResult?: string;
    /** The host's log of uses under the call; absent when not given (the effects band is then `unknown`). */
    readonly uses?: ReadonlyArray<HostUse>;
    /** The uses the child says its frames refused in the call or a call inside it. */
    readonly refused?: ReadonlyArray<RefusedUse>;
}

/** What the verifier finds of one band. */
export type BandVerdict = 'held' | 'failed' | 'unknown';

/** One band, judged again. */
export interface VerifiedBand {
    readonly band: RecordedBand;
    /** `held` and `failed` are established from the record's values; `unknown` is not evaluated (see `partly`). */
    readonly verdict: BandVerdict;
    /** The clauses the band has: parameters, preconditions, return descriptors, postconditions, declared effects. */
    readonly clauses: number;
    /** The first failure's value-free facts, when the band failed. */
    readonly failed?: ViolationFacts;
    /** For the effects band: the uses the frame would have checked (performed by the host, or said refused). */
    readonly uses?: number;
    /**
     * Why the verdict is not fully established: why it is `unknown`, or why a `held`/`failed` verdict rests on
     * something the record does not settle.
     */
    readonly partly?: string;
}

/** A clause the verifier could not have, and why. */
interface Missing {
    readonly missing: string;
}

/** One step's contract, loaded once. Opaque to callers but for its name and snapshot. */
export interface LoadedStep {
    readonly name: string;
    /** The snapshot as JSON: what a record's digest is taken over and every descriptor was rebuilt from. */
    readonly snapshot: unknown;
}

interface Loaded extends LoadedStep {
    readonly slots: ReadonlyArray<Slot> | Missing;
    readonly signature: {readonly max: number; readonly extraArgs: 'refuse' | 'allow'};
    readonly pres: ReadonlyArray<Precondition | Missing>;
    readonly posts: ReadonlyArray<Postcondition | Missing>;
    readonly returns: ReadonlyArray<ReturnType<typeof constraintFromJSON>> | Missing;
    readonly effects?: ReadonlyArray<NormalEffect>;
}

const LOADED = new WeakMap<LoadedStep, Loaded>();

const isMissing = (v: unknown): v is Missing =>
    !!v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'missing');

type SnapshotJson = {
    readonly arity: number;
    readonly extraArgs: string;
    readonly params: ReadonlyArray<{
        readonly stack: ReadonlyArray<SerializedConstraint>;
        readonly optional?: unknown;
        readonly name?: string;
        readonly closures?: number;
    } | null>;
    readonly requires: ReadonlyArray<Record<string, unknown>>;
    readonly ensures: ReadonlyArray<Record<string, unknown>>;
    readonly returns?: ReadonlyArray<SerializedConstraint>;
    readonly effects?: unknown;
};

const rebuild = (d: SerializedConstraint, where: string) => {
    try {
        return constraintFromJSON(d);
    } catch (error) {
        return {missing: `${where}: ${(error as Error).message}`};
    }
};

const canonicalJson = (v: unknown): string => JSON.stringify(sortKeys(JSON.parse(JSON.stringify(v))));
function sortKeys(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v === null || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
    return out;
}

/**
 * One step's contract, loaded once (DEC-168: a fuzz campaign verifies many records against one frozen module). A
 * snapshot given with a module's function must be that function's contract, or it is refused.
 */
export function loadStep(name: string, source: VerifierSource): LoadedStep {
    const fn = typeof source === 'function' ? source : source.contract;
    if (fn !== undefined && !contractMetaOf(fn))
        throw new TypeError(`createVerifier: ${name}: the function given is not a contract() function`);
    const given = typeof source === 'function' ? contractSnapshot(source) : contractSnapshot(source.snapshot);
    const snapshot = JSON.parse(JSON.stringify(given)) as SnapshotJson;
    const meta = fn ? contractMetaOf(fn) : undefined;
    if (
        meta &&
        typeof source !== 'function' &&
        canonicalJson(contractSnapshot(fn!)) !== canonicalJson(snapshot)
    )
        throw new TypeError(`createVerifier: ${name}: the module's contract is not the snapshot given`);

    // params: each slot's stack rebuilt from the snapshot.
    const built: Slot[] = [];
    let slotsMissing: string | undefined;
    snapshot.params.forEach((p, i) => {
        if (p === null) {
            built.push({stack: [], optional: true});
            return;
        }
        if (p.closures) slotsMissing ??= `params[${i}] has a hand-written check, which no snapshot states`;
        const stack = p.stack.map((d, k) => rebuild(d, `params[${i}].stack[${k}]`));
        const lost = stack.find(isMissing);
        if (lost) slotsMissing ??= lost.missing;
        built.push({
            stack: stack.filter(d => !isMissing(d)) as Slot['stack'],
            optional: p.optional === true,
            ...(p.name !== undefined ? {name: p.name} : {}),
        });
    });
    const slots: ReadonlyArray<Slot> | Missing = slotsMissing ? {missing: slotsMissing} : built;

    // requires and ensures: a relation rebuilt from the snapshot; a closure, or a capture, from the module.
    const clause = <T extends Precondition | Postcondition>(
        band: 'requires' | 'ensures',
        c: Record<string, unknown>,
        i: number,
        live: ReadonlyArray<T> | undefined,
    ): T | Missing => {
        const own = live && live.length === snapshot[band].length ? live[i] : undefined;
        const facts = {
            ...(typeof c.description === 'string' ? {description: c.description} : {}),
            ...(typeof c.id === 'string' ? {id: c.id} : {}),
        };
        if (c.relation !== undefined) {
            const relation = rebuild(c.relation as SerializedConstraint, `${band}[${i}].relation`);
            if (isMissing(relation)) return relation;
            if (band === 'requires') return relationalPrecondition(relation, facts, 'verifier') as T;
            const capture = c.capture === true ? (own as Postcondition | undefined)?.capture : undefined;
            if (c.capture === true && !capture)
                return {
                    missing: `${band}[${i}] reads Old(...), whose capture is a closure, and no module was given`,
                };
            return relationalPostcondition(
                relation,
                {...facts, ...(capture ? {capture} : {})},
                'verifier',
            ) as T;
        }
        if (!own) return {missing: `${band}[${i}] is a closure, and no module was given to run it`};
        if (own.relation)
            return {missing: `${band}[${i}] is a closure in the snapshot and a relation in the module`};
        return own;
    };
    const pres = snapshot.requires.map((c, i) => clause('requires', c, i, meta?.pres));
    const posts = snapshot.ensures.map((c, i) => clause('ensures', c, i, meta?.posts));

    const ret = (snapshot.returns ?? []).map((d, k) => rebuild(d, `returns[${k}]`));
    const lostReturn = ret.find(isMissing);
    const effects =
        snapshot.effects === undefined ? undefined : normaliseEffects(snapshot.effects, `verifier: ${name}`);
    const step: LoadedStep = Object.freeze({name, snapshot});
    LOADED.set(step, {
        name,
        snapshot,
        slots,
        signature: {max: snapshot.arity, extraArgs: snapshot.extraArgs === 'refuse' ? 'refuse' : 'allow'},
        pres,
        posts,
        returns: lostReturn ?? (ret as ReadonlyArray<ReturnType<typeof constraintFromJSON>>),
        ...(effects ? {effects} : {}),
    });
    return step;
}

/**
 * The steps a freshly loaded frozen module offers, by the name a record's call entry gives each: the `contract()`
 * function's `observe.name`, else its function's name (as `contract()` names its site). Every export that is a
 * `contract()` function; two exports naming one step are refused, since a record could not say which ran.
 */
export function stepsOfModule(module: Readonly<Record<string, unknown>>): Record<string, ContractFunction> {
    const steps: Record<string, ContractFunction> = {};
    for (const key of Object.keys(module)) {
        const value = module[key];
        if (typeof value !== 'function' || !contractMetaOf(value)) continue;
        const name = contractSpecOf(value)?.observe?.name || value.name || 'anonymous';
        if (Object.prototype.hasOwnProperty.call(steps, name) && steps[name] !== value)
            throw new TypeError(`stepsOfModule: two exports are the step ${name}`);
        steps[name] = value as ContractFunction;
    }
    return steps;
}

// ---------------------------------------------------------------------------
// Judging one call
// ---------------------------------------------------------------------------

/** A band that could not be evaluated. */
const unknownBand = (band: RecordedBand, clauses: number, why: string): VerifiedBand => ({
    band,
    verdict: 'unknown',
    clauses,
    partly: why,
});

const fromJudgement = (j: BandJudgement, partly?: string): VerifiedBand => ({
    band: j.outcome.band,
    verdict: j.outcome.held ? 'held' : 'failed',
    clauses: j.outcome.clauses,
    ...(j.outcome.failed ? {failed: j.outcome.failed} : {}),
    ...(j.outcome.uses !== undefined ? {uses: j.outcome.uses} : {}),
    ...(partly !== undefined ? {partly} : {}),
});

const BAG_TOUCHED = 'a check read a capability bag, which the verifier does not hold';

/**
 * A clause band (`requires`, `ensures`), clause by clause, each on its own fresh copy: the first failing clause fails
 * the band (it fails whatever an earlier clause did); with none failing, a clause not evaluated leaves it unknown.
 */
function clauseBand(
    band: 'requires' | 'ensures',
    clauses: ReadonlyArray<{readonly judge: () => BandJudgement | string}>,
): VerifiedBand {
    let unknownBefore: string | undefined;
    for (const c of clauses) {
        const j = c.judge();
        if (typeof j === 'string') {
            unknownBefore ??= j;
            continue;
        }
        if (!j.outcome.held)
            return {
                band,
                verdict: 'failed',
                clauses: clauses.length,
                ...(j.outcome.failed ? {failed: j.outcome.failed} : {}),
                ...(unknownBefore !== undefined
                    ? {
                          partly: `an earlier clause was not evaluated (${unknownBefore}), so this may not be the first failure`,
                      }
                    : {}),
            };
    }
    return unknownBefore !== undefined
        ? unknownBand(band, clauses.length, unknownBefore)
        : {band, verdict: 'held', clauses: clauses.length};
}

/** Marks whether a check read a capability bag in the values it was given. */
interface Touch {
    touched: boolean;
}

/**
 * Every band of one recorded call, in the order `contract()` runs them, judged by the band evaluator it runs. Pure: it
 * changes nothing, and the same input gives the same output (given closure clauses that read only their parameters).
 */
export function judgeBands(loaded: LoadedStep, call: RecordedCallValues): VerifiedBand[] {
    const step = LOADED.get(loaded);
    if (!step) throw new TypeError('judgeBands: the step was not loaded by loadStep');
    const bands: VerifiedBand[] = [];
    if (!call.args) return [unknownBand('params', 0, 'the call entry holds no argument list')];
    const argv = call.args;
    const argsOpaque = argv.find(a => a.opaque !== undefined)?.opaque;
    const freshArgs = (touch: Touch): unknown[] => argv.map(a => a.fresh(() => (touch.touched = true)));

    // params: judged position by position, each on what the record shows of its own argument.
    if (isMissing(step.slots)) bands.push(unknownBand('params', step.signature.max, step.slots.missing));
    else {
        const slots = step.slots;
        const touch: Touch = {touched: false};
        const j = judgeParams(slots, freshArgs(touch));
        const opaque = slots.map((_, i) => argv[i]?.opaque);
        const definite = j.failures.filter(f => opaque[f.index] === undefined);
        const blind = opaque.find(o => o !== undefined);
        if (touch.touched) bands.push(unknownBand('params', slots.length, BAG_TOUCHED));
        else if (definite.length) {
            const firstBlind = opaque.findIndex(o => o !== undefined);
            bands.push({
                band: 'params',
                verdict: 'failed',
                clauses: slots.length,
                failed: definite[0].facts,
                ...(firstBlind >= 0 && firstBlind < definite[0].index
                    ? {partly: `${blind}, so an earlier position's failure may come first`}
                    : {}),
            });
        } else if (blind !== undefined) bands.push(unknownBand('params', slots.length, blind));
        else bands.push(fromJudgement(j));
    }

    // signature: a count, which the record states exactly.
    const sig = judgeSignature(step.signature, freshArgs({touched: false}), step.name);
    if (sig) bands.push(fromJudgement(sig));

    // requires: each clause on its own fresh copy of the arguments.
    if (step.pres.length) {
        bands.push(
            clauseBand(
                'requires',
                step.pres.map(pre => ({
                    judge: () => {
                        if (isMissing(pre)) return pre.missing;
                        if (argsOpaque) return argsOpaque;
                        const touch: Touch = {touched: false};
                        const j = judgeRequires([pre], freshArgs(touch));
                        return touch.touched
                            ? BAG_TOUCHED
                            : {...j, outcome: {...j.outcome, clauses: step.pres.length}};
                    },
                })),
            ),
        );
    }

    // effects: from the host's log, by the frame's own rule.
    if (step.effects) bands.push(effectsBand(step, step.effects, call));

    // returns and ensures: on the result, which the record holds only for a call that returned.
    const post = isMissing(step.returns) ? 1 : step.returns.length;
    if (post === 0 && step.posts.length === 0) return bands;
    const result = call.result;
    const valueOpaque = result
        ? result.opaque
        : (call.noResult ?? 'the record holds no outcome for the call');
    const freshResult = (touch: Touch): unknown => result!.fresh(() => (touch.touched = true));

    if (isMissing(step.returns)) bands.push(unknownBand('returns', 1, step.returns.missing));
    else if (step.returns.length) {
        if (valueOpaque !== undefined) bands.push(unknownBand('returns', step.returns.length, valueOpaque));
        else {
            const touch: Touch = {touched: false};
            const j = judgeReturns(step.returns, freshResult(touch));
            bands.push(
                touch.touched ? unknownBand('returns', step.returns.length, BAG_TOUCHED) : fromJudgement(j),
            );
        }
    }

    if (step.posts.length) {
        // An ensures clause reads the arguments after the body ran; the record holds them as the call entered. A body
        // that changed an argument it was handed (an object or an array) changed what the run's clause read.
        const readsArgs = step.posts.some(
            p => isMissing(p) || !p.relation || argumentsReferenced(p.relation).length > 0,
        );
        const asEntered =
            readsArgs && call.argsChangeable
                ? "judged against the arguments as the call entry recorded them; the run's ensures clauses read them " +
                  'after the body, which may have changed them'
                : undefined;
        const ensures = clauseBand(
            'ensures',
            step.posts.map(p => ({
                judge: () => {
                    if (isMissing(p)) return p.missing;
                    if (valueOpaque !== undefined) return valueOpaque;
                    if (argsOpaque) return argsOpaque;
                    const touch: Touch = {touched: false};
                    // The `old` capture on its own copy of the arguments, as the entry-time capture ran on them.
                    let olds: ReadonlyArray<unknown> | undefined;
                    try {
                        olds = captureOldState([p], freshArgs(touch));
                    } catch (error) {
                        return touch.touched
                            ? BAG_TOUCHED
                            : `the capture threw (${String((error as Error)?.message ?? error)}): in the run that fails the call before its body`;
                    }
                    const j = judgeEnsures([p], freshResult(touch), freshArgs(touch), olds);
                    return touch.touched
                        ? BAG_TOUCHED
                        : {...j, outcome: {...j.outcome, clauses: step.posts.length}};
                },
            })),
        );
        bands.push(
            asEntered !== undefined && ensures.verdict !== 'unknown' && ensures.partly === undefined
                ? {...ensures, partly: asEntered}
                : ensures,
        );
    }
    return bands;
}

/** The effects band, from the host's log of uses, by the frame's own rule (`permits`). */
function effectsBand(
    step: Loaded,
    declared: ReadonlyArray<NormalEffect>,
    call: RecordedCallValues,
): VerifiedBand {
    if (!call.uses) return unknownBand('effects', declared.length, "the host's log of uses was not given");
    const violations: EffectViolation[] = (call.bagsInside ?? []).map(where => ({
        use: {
            world: 'any',
            access: 'any',
            place: where,
            operation: 'call (a capability bag that is not a direct argument)',
        },
        reason: 'unguarded',
        refused: false,
        reported: true,
    }));
    let undecided: string | undefined;
    const found: Array<{seq: number; v: EffectViolation}> = [];
    for (const r of call.refused ?? []) {
        found.push({
            seq: r.seq ?? Number.MAX_SAFE_INTEGER,
            v: {
                use: {
                    world: r.world as NormalEffect['world'],
                    access: r.access as EffectAccess,
                    place: r.place ?? undefined,
                    operation: r.operation,
                },
                reason: r.reason as EffectViolation['reason'],
                refused: true,
                reported: true,
            },
        });
    }
    for (const u of call.uses) {
        const answers = u.access.map(access => {
            if (u.place === null) {
                // Where the use was is not recorded: no declared capability of its world and access permits it
                // anywhere, or it is not decided.
                const any = declared.some(e => e.world === u.world && e.access.includes(access));
                return any ? undefined : false;
            }
            return permits(declared, {
                world: u.world as NormalEffect['world'],
                access,
                place: u.place,
                operation: u.operation,
                ...(u.caseless ? {caseless: true as const} : {}),
            });
        });
        if (answers.length && answers.every(a => a === true)) continue;
        if (answers.length && answers.every(a => a === false)) {
            found.push({
                seq: u.seq ?? Number.MAX_SAFE_INTEGER,
                v: {
                    use: {
                        world: u.world as NormalEffect['world'],
                        access: u.access[0],
                        place: u.place ?? undefined,
                        operation: u.operation,
                    },
                    reason: 'undeclared',
                    refused: false,
                    reported: true,
                },
            });
            continue;
        }
        undecided ??=
            u.place === null
                ? `the record does not say where the use ${u.operation} was (no guard probe located it)`
                : `the record does not say which access the use ${u.operation} was (${u.access.join(' or ')})`;
    }
    violations.push(...found.sort((a, b) => a.seq - b.seq).map(f => f.v));
    // A use still pending when the call settled: the frame finds these when it closes, after every other (DEC-170).
    for (const u of call.uses) {
        if (!u.unfinished) continue;
        violations.push({
            use: {
                world: u.world as NormalEffect['world'],
                access: u.access[0],
                place: u.place ?? undefined,
                operation: u.operation,
            },
            reason: 'unfinished',
            refused: false,
            reported: true,
        });
    }
    // The uses the frame checked: those the host performed, and those it refused, which never reached the host.
    const checked = call.uses.length + (call.refused?.length ?? 0);
    const j = judgeEffects(declared, checked, violations, step.name);
    if (violations.length) return fromJudgement(j, undecided);
    if (undecided !== undefined)
        return {...unknownBand('effects', declared.length, undecided), uses: checked};
    return fromJudgement(j);
}
