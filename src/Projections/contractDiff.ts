/**
 * The contract diff (DEC-113): is a change to a contract breaking? It compares two versions of a function or
 * method contract (or of one descriptor) on the {@link fragmentImplies} engine (DEC-112) and answers, position by
 * position, `compatible`, `breaking` (with a witness and a direction), or `unknown` (with a reason).
 *
 * ## What "breaking" means
 *
 * A caller of the old version sends inputs the old contract accepts and relies on what it guarantees. So:
 *
 * - **Input** (`params`, `requires`): every call the old contract accepts must still be accepted. Each position
 *   of the NEW input contract (each parameter, each `requires` clause) is checked against everything the OLD
 *   input contract says. A position that refuses an old-valid call has **narrowed the input**.
 * - **Output** (`returns`, `ensures`): every guarantee the old contract made must still hold. Each position of
 *   the OLD output contract is checked against everything the NEW one guarantees, for calls both accept. A
 *   guarantee the new contract no longer implies has **widened the output**.
 *
 * Arguments past the old contract's declared arity are taken to be absent (`undefined`): an old caller does
 * not pass a parameter it did not know about. So a new parameter that refuses `undefined` is breaking, and a
 * new optional one is not. The declared arity is read from the function's source (defaulted parameters
 * count; `Function.length` stops at the first one). When it cannot be read (a rest parameter, a body that
 * reads `arguments`, a {@link ContractSpec} with no function, a source the scan does not recognise) the
 * snapshot's `arity` is `null`, and a position past the checked ones may receive any value. The old contract's
 * own clauses receive every argument, so a position one of them reads (`Arg(k)` anywhere in a `requires` or
 * `ensures` relation, nested ones included) is one old callers do pass, whatever the function declares; and a
 * clause whose reads cannot be bounded (a closure, an `Old(...)` capture, a relation adorn does not own) makes
 * every position past the checked ones possibly passed, as an unknown arity does. This is applied when two
 * snapshots are diffed, so a stored snapshot is read by the same rule.
 *
 * ## How a position is decided
 *
 * The producer side (the old input, or the new output with the inputs both accept) is read into a reading of
 * the call's bindings: one {@link Dom} per argument, and one for the result. Parameter stacks are read exactly;
 * a relation clause adds what it states about a reference (`Satisfies(ref, d)`, a comparison of a reference
 * with a literal, and `All` of those); everything else is left out, which only widens the producer (safe).
 * A consumer position is `compatible` when it is proved: a parameter stack contains the producer's reading of
 * its argument; a relation clause has the same normal form (DEC-105) as a producer clause, or its references'
 * readings are contained in what it requires (`All` needs every child, `Any` one). It is `breaking` when a
 * candidate call (or call and result) passes every real check of the producer side and fails the real check
 * of the consumer position: the witness has been run through the same evaluators enforcement runs. Otherwise
 * `unknown`. A closure is never proved; it can only be shown breaking, by running it on a witness.
 *
 * Old-state clauses (`Old(...)`) are never matched by normal form: each version's `capture` is its own closure,
 * so the same words can read different snapshots.
 *
 * The witness is synthetic: a value this module built from the params, never a caller's data (DEC-035/036
 * concern emitted facts; a witness is not one).
 */

import {
    ConstraintDescriptor,
    ConstraintParams,
    constraintFromJSON,
    SerializedConstraint,
} from '../Core/Descriptor';
import {
    candidates,
    Dom,
    fragmentImplies,
    FragmentLike,
    isEmpty,
    liftPath,
    meet,
    pointDom,
    projectPath,
    rangeDom,
    readDescriptor,
    readStack,
    run,
    stackPredicate,
    subset,
    TOP,
    unknownReason,
    withUndefined,
} from '../Core/implication';
import {
    getEffectiveContract,
    getEffectiveEnablednessGuards,
    getEffectiveParameterOptional,
    getEffectivePostconditions,
    getEffectivePreconditions,
    getEffectiveReturnConstraints,
    getParameterInstallFacts,
    MethodKey,
    Postcondition,
    Precondition,
} from '../Core/ContractRegistry';
import {evaluatePreconditions} from '../Core/Preconditions';
import {evaluatePostconditions} from '../Core/Postconditions';
import {captureOldState} from '../Core/prestate';
import {
    isBuiltInRelation,
    isDescriptor,
    relationalPostcondition,
    relationalPrecondition,
} from '../Core/relations';
import {DecoratorFactory} from '../Core/common';
import {contract, contractMetaOf, ContractSpec} from '../Functional/contract';
import {normalise, sameNormalForm} from '../Contracts/normalise';
import {Arg, Result, Satisfies} from '../Contracts/relation';

// ---------------------------------------------------------------------------
// The snapshot: a contract as data
// ---------------------------------------------------------------------------

/** The `format` tag a snapshot carries, so stored JSON says what it is. */
export const CONTRACT_SNAPSHOT_FORMAT = 'adorn.contract/1';

/** One parameter position. */
export interface ParamSnapshot {
    /** The descriptor stack checked at this position (a conjunction), serialised. */
    readonly stack: ReadonlyArray<SerializedConstraint>;
    /**
     * `true` when an absent (`undefined`) argument skips the checks (`@Optional`, or a default parameter).
     * `'unknown'` when it may: the method was never installed, so a default parameter could not be read.
     */
    readonly optional?: true | 'unknown';
    /** How many hand-written closure checks also run here (`CreateSimpleDecorator`); they cannot be read. */
    readonly closures?: number;
}

/** One `requires` or `ensures` clause: a relation as data, or a closure (which only its presence states). */
export type ClauseSnapshot =
    | {
          readonly relation: SerializedConstraint;
          readonly capture?: true;
          readonly id?: string;
          readonly description?: string;
      }
    | {readonly closure: true; readonly capture?: true; readonly id?: string; readonly description?: string};

/**
 * A contract as plain, serialisable data: what {@link contractSnapshot} reads from a `contract()` function, a
 * {@link ContractSpec}, or a decorated method. Store `JSON.stringify(snapshot)` with a release and diff the
 * parsed JSON against the next one. A snapshot built in this process also keeps its closures (unserialised),
 * so a witness can be checked against them; parsed JSON keeps only the fact that a closure was there.
 */
export interface ContractSnapshot {
    readonly format: typeof CONTRACT_SNAPSHOT_FORMAT;
    /**
     * The declared parameter count (defaulted parameters included): a position at or past it is one an old
     * caller does not pass, unless the contract's own clauses read it (see {@link contractDiff}). `null` when
     * it is not known or not bounded (a rest parameter, `arguments`, a {@link ContractSpec} with no function):
     * then a position past `params` may receive any value.
     */
    readonly arity: number | null;
    /** Per position; `null` is a position with nothing checked. */
    readonly params: ReadonlyArray<ParamSnapshot | null>;
    readonly requires: ReadonlyArray<ClauseSnapshot>;
    /** The return descriptor stack; absent when the result is not checked by a descriptor. */
    readonly returns?: ReadonlyArray<SerializedConstraint>;
    readonly ensures: ReadonlyArray<ClauseSnapshot>;
    /** How many `@EnabledWhen` guards (state-reading closures) the method carries. */
    readonly enabledWhen?: number;
}

/** The live evaluators behind a snapshot built in this process, keyed by the clause object. */
const LIVE_PRE = new WeakMap<object, Precondition>();
const LIVE_POST = new WeakMap<object, Postcondition>();

function freezeDeep<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.values(value as object).forEach(freezeDeep);
        Object.freeze(value);
    }
    return value;
}

function clauseOf(
    entry: Precondition | Postcondition,
    relationOverride?: ConstraintDescriptor<ConstraintParams, unknown>,
): ClauseSnapshot {
    const relation = relationOverride ?? entry.relation;
    const capture = 'capture' in entry && typeof entry.capture === 'function';
    const meta = {
        ...(capture ? {capture: true as const} : {}),
        ...(entry.id !== undefined ? {id: entry.id} : {}),
        ...(entry.description !== undefined ? {description: entry.description} : {}),
    };
    return relation ? {relation: relation.toJSON(), ...meta} : {closure: true, ...meta};
}

function snapshotFromMeta(
    spec: ContractSpec,
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
    arity: number | null,
): ContractSnapshot {
    const params = (spec.params ?? []).map(d => (d ? {stack: [d.toJSON()]} : null));
    // A bare non-relation descriptor in `requires`/`ensures` keeps its pre-DEC-098 meaning, `predicate(...args)`
    // / `predicate(result, ...args)`: the descriptor checks the first argument / the result. That is exactly
    // `Satisfies(Arg(0), d)` / `Satisfies(Result(), d)`, so it is read as one.
    const bare = (entry: unknown) => isDescriptor(entry) && !isBuiltInRelation(entry);
    const requires = pres.map((p, i) => {
        const entry = spec.requires?.[i];
        const clause = clauseOf(
            p,
            bare(entry) ? Satisfies(Arg(0), entry as ConstraintDescriptor) : undefined,
        );
        LIVE_PRE.set(clause, p);
        return clause;
    });
    const ensures = posts.map((p, i) => {
        const entry = spec.ensures?.[i];
        const clause = clauseOf(
            p,
            bare(entry) ? Satisfies(Result(), entry as ConstraintDescriptor) : undefined,
        );
        LIVE_POST.set(clause, p);
        return clause;
    });
    const snapshot: ContractSnapshot = {
        format: CONTRACT_SNAPSHOT_FORMAT,
        arity: arity === null ? null : Math.max(arity, params.length),
        params,
        requires,
        ...(spec.returns ? {returns: [spec.returns.toJSON()]} : {}),
        ensures,
    };
    return freezeDeep(snapshot);
}

function snapshotOfMethod(target: object, key: MethodKey): ContractSnapshot {
    const method = getEffectiveContract(target, key);
    const pres = getEffectivePreconditions(target, key);
    const posts = getEffectivePostconditions(target, key);
    const returns = getEffectiveReturnConstraints(target, key);
    const guards = getEffectiveEnablednessGuards(target, key);
    const facts = getParameterInstallFacts(target, key);
    const fn = (target as Record<MethodKey, unknown>)[key];
    if (!method && pres.length === 0 && posts.length === 0 && returns.length === 0 && guards.length === 0) {
        if (typeof fn !== 'function') {
            throw new TypeError(`contractSnapshot: ${String(key)} is not a method with a recorded contract`);
        }
    }
    // The installed wrapper reports the original's source, so this reads the method as declared.
    const arity = typeof fn === 'function' ? DecoratorFactory.getDeclaredArity(fn) : null;
    const closureIndices = facts ? facts.closureIndices : [];
    const indices = [...(method?.params.map(p => p.index) ?? []), ...closureIndices];
    const size = indices.length ? Math.max(...indices) + 1 : 0;
    const params: Array<ParamSnapshot | null> = [];
    for (let i = 0; i < size; i++) {
        const stack = (method?.params.find(p => p.index === i)?.constraints ?? []).map(c => c.toJSON());
        const closures = closureIndices.filter(c => c === i).length;
        if (stack.length === 0 && closures === 0) {
            params.push(null);
            continue;
        }
        const optional: true | 'unknown' | undefined =
            getEffectiveParameterOptional(target, key, i) || (facts && i >= facts.arity)
                ? true
                : facts
                  ? undefined
                  : 'unknown';
        params.push({stack, ...(optional ? {optional} : {}), ...(closures ? {closures} : {})});
    }
    const requires = pres.map(p => {
        const clause = clauseOf(p);
        LIVE_PRE.set(clause, p);
        return clause;
    });
    const ensures = posts.map(p => {
        const clause = clauseOf(p);
        LIVE_POST.set(clause, p);
        return clause;
    });
    const snapshot: ContractSnapshot = {
        format: CONTRACT_SNAPSHOT_FORMAT,
        arity: arity === null ? null : Math.max(arity, size),
        params,
        requires,
        ...(returns.length ? {returns: returns.map(r => r.toJSON())} : {}),
        ensures,
        ...(guards.length ? {enabledWhen: guards.length} : {}),
    };
    return freezeDeep(snapshot);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const isSerialized = (v: unknown): v is SerializedConstraint =>
    isRecord(v) && typeof v.constraint === 'string' && typeof v.kind === 'string' && isRecord(v.params);

function isSnapshot(v: unknown): v is ContractSnapshot {
    return isRecord(v) && v.format === CONTRACT_SNAPSHOT_FORMAT;
}

/** Check a stored snapshot's shape; a malformed one throws rather than being read as something it is not. */
function validated(v: ContractSnapshot): ContractSnapshot {
    const bad = (what: string) => {
        throw new TypeError(`contractSnapshot: not a valid ${CONTRACT_SNAPSHOT_FORMAT} snapshot (${what})`);
    };
    if (v.arity !== null && (typeof v.arity !== 'number' || !Number.isInteger(v.arity) || v.arity < 0))
        bad('arity');
    if (!Array.isArray(v.params) || !Array.isArray(v.requires) || !Array.isArray(v.ensures)) bad('bands');
    v.params.forEach((p, i) => {
        if (p === null) return;
        if (!isRecord(p) || !Array.isArray(p.stack) || !p.stack.every(isSerialized)) bad(`params[${i}]`);
        if (p.optional !== undefined && p.optional !== true && p.optional !== 'unknown')
            bad(`params[${i}].optional`);
    });
    for (const [band, clauses] of [
        ['requires', v.requires],
        ['ensures', v.ensures],
    ] as const) {
        clauses.forEach((c, i) => {
            const ok =
                isRecord(c) &&
                (isSerialized((c as {relation?: unknown}).relation) ||
                    (c as {closure?: unknown}).closure === true);
            if (!ok) bad(`${band}[${i}]`);
        });
    }
    if (v.returns !== undefined && (!Array.isArray(v.returns) || !v.returns.every(isSerialized)))
        bad('returns');
    return v;
}

/**
 * A contract as data (DEC-113).
 *
 * - `contractSnapshot(fn)`: a function built by `contract()`.
 * - `contractSnapshot(spec)`: a {@link ContractSpec}, normalised exactly as `contract()` normalises it.
 * - `contractSnapshot(target, key)`: a decorated method, read from the registry as it is in force (inherited
 *   clauses included). Pass `Class.prototype` for an instance method, the class for a static one. Install the
 *   class (`@Contract()`) first: until then a default parameter's optionality is `'unknown'`.
 * - `contractSnapshot(snapshot)`: a snapshot, or its parsed JSON, checked and returned.
 */
export function contractSnapshot(source: unknown, key?: MethodKey): ContractSnapshot {
    if (key !== undefined) {
        if (!source || (typeof source !== 'object' && typeof source !== 'function')) {
            throw new TypeError('contractSnapshot: the target must be a prototype or a class');
        }
        return snapshotOfMethod(source as object, key);
    }
    if (isSnapshot(source)) return validated(source);
    if (typeof source === 'function') {
        const meta = contractMetaOf(source);
        if (!meta) {
            throw new TypeError(
                'contractSnapshot: a function must come from contract(); for a decorated method pass (Class.prototype, key)',
            );
        }
        return snapshotFromMeta(
            meta.spec,
            meta.pres,
            meta.posts,
            DecoratorFactory.getDeclaredArity(meta.target),
        );
    }
    if (isRecord(source)) {
        const meta = contractMetaOf(contract(source as ContractSpec, () => undefined));
        if (!meta) throw new TypeError('contractSnapshot: could not read the spec');
        // A spec has no function, so nothing says how many arguments a caller passes.
        return snapshotFromMeta(meta.spec, meta.pres, meta.posts, null);
    }
    throw new TypeError(
        'contractSnapshot: expected a contract() function, a ContractSpec, a snapshot, or (target, key)',
    );
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

export type DiffVerdict = 'compatible' | 'breaking' | 'unknown';

export type DiffBand = 'params' | 'requires' | 'returns' | 'ensures' | 'enabledWhen' | 'value';

/** One position's answer. */
export interface DiffPosition {
    /** `params[0]`, `requires[1]` (of the NEW contract), `returns`, `ensures[0]` (of the OLD one), `enabledWhen`, `value`. */
    readonly position: string;
    readonly band: DiffBand;
    readonly index?: number;
    readonly verdict: DiffVerdict;
    /** On `breaking`: whether the new version refuses an old-valid input, or no longer guarantees an old promise. */
    readonly direction?: 'narrowed-input' | 'widened-output';
    /**
     * On `breaking`: the synthetic call that shows it, already run through the real checks. `{args}` for an input
     * position, `{result, args}` for an output one, `{value}` for a single descriptor.
     */
    readonly witness?: {
        readonly args?: ReadonlyArray<unknown>;
        readonly result?: unknown;
        readonly value?: unknown;
    };
    /** On `unknown`: why neither a proof nor a checked witness was found. */
    readonly reason?: string;
}

export interface ContractDiff {
    /** `breaking` if any position is, else `unknown` if any position is, else `compatible`. */
    readonly verdict: DiffVerdict;
    readonly positions: ReadonlyArray<DiffPosition>;
}

export interface ContractDiffOptions {
    /**
     * For a single-descriptor diff: whether the descriptor is an input (a parameter: narrowing breaks callers,
     * the default) or an output (a return: widening breaks them).
     */
    readonly as?: 'input' | 'output';
}

/** What {@link contractDiff} compares: a contract in any form {@link contractSnapshot} reads, or a descriptor. */
export type DiffSide = ContractSnapshot | ContractSpec | ((...args: never[]) => unknown) | FragmentLike;

function overall(positions: ReadonlyArray<DiffPosition>): DiffVerdict {
    if (positions.some(p => p.verdict === 'breaking')) return 'breaking';
    if (positions.some(p => p.verdict === 'unknown')) return 'unknown';
    return 'compatible';
}

const isFragment = (v: unknown): boolean =>
    Array.isArray(v) ||
    isSerialized(v) ||
    (isDescriptor(v) && typeof (v as {kind?: unknown}).kind === 'string');

// ---------------------------------------------------------------------------
// Positions and clauses as evaluators
// ---------------------------------------------------------------------------

type Tri = boolean | undefined;

/** Whether a position accepts `v`: `undefined` when it cannot be told (a closure, an unknown default). */
function positionAccepts(p: ParamSnapshot | null | undefined, v: unknown): Tri {
    if (!p) return true;
    if (v === undefined && p.optional === true) return true;
    const pred = stackPredicate(p.stack);
    const stack = pred ? run(pred, v) : undefined;
    if (stack === false) return v === undefined && p.optional === 'unknown' ? undefined : false;
    if (stack === undefined) return undefined;
    return p.closures || (v === undefined && p.optional === 'unknown') ? undefined : true;
}

/** The precondition behind a clause: the live one, or one rebuilt from its relation. */
function preOf(c: ClauseSnapshot): Precondition | undefined {
    const live = LIVE_PRE.get(c);
    if (live) return live;
    if (!('relation' in c)) return undefined;
    try {
        return relationalPrecondition(constraintFromJSON(c.relation), {}, 'contractDiff');
    } catch {
        return undefined;
    }
}

function postOf(c: ClauseSnapshot): Postcondition | undefined {
    const live = LIVE_POST.get(c);
    if (live) return live;
    if (!('relation' in c) || c.capture) return undefined;
    try {
        return relationalPostcondition(constraintFromJSON(c.relation), {}, 'contractDiff');
    } catch {
        return undefined;
    }
}

function preHolds(c: ClauseSnapshot, args: ReadonlyArray<unknown>): Tri {
    const pre = preOf(c);
    return pre ? evaluatePreconditions([pre], args).ok : undefined;
}

function postHolds(c: ClauseSnapshot, result: unknown, args: ReadonlyArray<unknown>): Tri {
    const post = postOf(c);
    if (!post) return undefined;
    let olds: ReadonlyArray<unknown> | undefined;
    try {
        olds = captureOldState([post], args);
    } catch {
        return undefined;
    }
    return evaluatePostconditions([post], result, args, olds).ok;
}

const all = (xs: Tri[]): Tri =>
    xs.some(x => x === false) ? false : xs.every(x => x === true) ? true : undefined;

function inputAccepts(s: ContractSnapshot, args: ReadonlyArray<unknown>): Tri {
    const n = Math.max(s.params.length, args.length);
    const checks: Tri[] = [];
    for (let i = 0; i < n; i++) checks.push(positionAccepts(s.params[i], args[i]));
    s.requires.forEach(c => checks.push(preHolds(c, args)));
    return all(checks);
}

function outputHolds(s: ContractSnapshot, result: unknown, args: ReadonlyArray<unknown>): Tri {
    const checks: Tri[] = [];
    if (s.returns) {
        const pred = stackPredicate(s.returns);
        checks.push(pred ? run(pred, result) : undefined);
    }
    s.ensures.forEach(c => checks.push(postHolds(c, result, args)));
    return all(checks);
}

// ---------------------------------------------------------------------------
// The reading of the bindings
// ---------------------------------------------------------------------------

interface Bindings {
    args: Dom[];
    result: Dom;
}

type Ref = ReadonlyArray<string | number>;

/** A reference and the values a clause requires it to read, when the clause is exactly that. */
interface Fact {
    readonly ref: Ref;
    readonly dom: Dom;
}

const isRef = (v: unknown): v is {ref: Ref} => isRecord(v) && Array.isArray(v.ref);
const isValue = (v: unknown): v is {value: unknown} => isRecord(v) && 'value' in v && !('ref' in v);

/** A comparison of a reference with a primitive literal, as the values the reference may read. */
function compareFact(op: unknown, ref: Ref, literal: unknown): Fact | undefined {
    if (op === 'eq') {
        const dom = pointDom(literal);
        return dom && literal !== undefined ? {ref, dom} : undefined;
    }
    if (typeof literal !== 'number' || !Number.isFinite(literal)) return undefined;
    const range = {lo: -Infinity, loInc: true, hi: Infinity, hiInc: true, int: false};
    if (op === 'lt') return {ref, dom: rangeDom({...range, hi: literal, hiInc: false})};
    if (op === 'le') return {ref, dom: rangeDom({...range, hi: literal})};
    if (op === 'gt') return {ref, dom: rangeDom({...range, lo: literal, loInc: false})};
    if (op === 'ge') return {ref, dom: rangeDom({...range, lo: literal})};
    return undefined;
}

const MIRROR: Readonly<Record<string, string>> = {eq: 'eq', lt: 'gt', le: 'ge', gt: 'lt', ge: 'le'};

/** The single fact a clause states exactly (`Satisfies(ref, d)`, a reference against a literal). */
function atomicFact(node: SerializedConstraint): Fact | undefined {
    const p = node.params;
    if (node.constraint === 'relation.satisfies' && isRef(p.operand) && isSerialized(p.descriptor)) {
        return {ref: p.operand.ref, dom: readDescriptor(p.descriptor)};
    }
    if (node.constraint === 'relation.compare') {
        if (isRef(p.left) && isValue(p.right)) return compareFact(p.op, p.left.ref, p.right.value);
        if (isValue(p.left) && isRef(p.right) && typeof p.op === 'string' && MIRROR[p.op]) {
            return compareFact(MIRROR[p.op], p.right.ref, p.left.value);
        }
    }
    return undefined;
}

/** Every fact a clause states, for the producer side: the exact ones, and those of an `All`'s children. */
function producerFacts(node: SerializedConstraint): Fact[] {
    if (node.constraint === 'relation.all' && Array.isArray(node.params.clauses)) {
        return (node.params.clauses as unknown[]).filter(isSerialized).flatMap(producerFacts);
    }
    const fact = atomicFact(node);
    return fact ? [fact] : [];
}

function argIndex(ref: Ref): number | undefined {
    return ref[0] === 'args' && typeof ref[1] === 'number' ? ref[1] : undefined;
}

function applyFact(b: Bindings, fact: Fact): void {
    const index = argIndex(fact.ref);
    if (index !== undefined) {
        while (b.args.length <= index) b.args.push(TOP);
        b.args[index] = meet(b.args[index], liftPath(fact.ref.slice(2), fact.dom));
    } else if (fact.ref[0] === 'result') {
        b.result = meet(b.result, liftPath(fact.ref.slice(1), fact.dom));
    }
}

function readRef(b: Bindings, ref: Ref): Dom {
    const index = argIndex(ref);
    if (index !== undefined) return projectPath(b.args[index] ?? TOP, ref.slice(2));
    if (ref[0] === 'result') return projectPath(b.result, ref.slice(1));
    return TOP; // `old`: the capture is a closure, so its snapshot is not read
}

/** The reading of a parameter position. A closure check is left out (the producer side may ignore it). */
function paramDom(p: ParamSnapshot | null | undefined, side: 'producer' | 'consumer'): Dom {
    if (!p) return TOP;
    const dom = readStack(p.stack);
    return p.optional === true || (p.optional === 'unknown' && side === 'producer')
        ? withUndefined(dom)
        : dom;
}

/** One past the highest argument position an operand reads (`0` for a literal or a non-`args` root); `null` when unread. */
function operandReach(operand: unknown): number | null {
    if (isValue(operand)) return 0;
    if (!isRef(operand)) return null;
    if (operand.ref[0] !== 'args') return 0;
    const index = operand.ref[1];
    return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 1 : null;
}

/**
 * One past the highest argument position a relation reads, through every child (`All`, `Any`, `Not`,
 * `Implies`); `null` when that cannot be read: a constraint adorn does not own (a consumer's relation is a
 * predicate over the whole `{args}` record) or a shape this does not recognise.
 */
function relationReach(node: unknown): number | null {
    if (!isSerialized(node)) return null;
    const p = node.params;
    const most = (xs: unknown[], read: (x: unknown) => number | null): number | null => {
        let n = 0;
        for (const x of xs) {
            const r = read(x);
            if (r === null) return null;
            n = Math.max(n, r);
        }
        return n;
    };
    switch (node.constraint) {
        case 'relation.compare':
        case 'relation.time':
            return most([p.left, p.right], operandReach);
        case 'relation.satisfies':
            return operandReach(p.operand); // its descriptor reads the operand's value, not the bindings
        case 'relation.all':
        case 'relation.any':
            return Array.isArray(p.clauses) ? most(p.clauses, relationReach) : null;
        case 'relation.not':
            return relationReach(p.clause);
        case 'relation.implies':
            return most([p.if, p.then], relationReach);
        default:
            return null;
    }
}

/**
 * One past the highest argument position a contract's own clauses read; `null` when it is not bounded: a
 * closure clause (or an `Old(...)` capture, a closure too) receives every argument, as does a relation whose
 * references cannot be read.
 */
function clauseReach(s: ContractSnapshot): number | null {
    let n = 0;
    for (const c of [...s.requires, ...s.ensures]) {
        if (!('relation' in c) || c.capture) return null;
        const r = relationReach(c.relation);
        if (r === null) return null;
        n = Math.max(n, r);
    }
    return n;
}

/**
 * How many leading positions an old caller may pass, or `null` when any number (RE-REVIEW-2-040 F1). The rule
 * "an old caller does not pass a parameter it did not know about" holds only for a position the old contract
 * itself never reads: its clauses receive every argument, so one that reads `Arg(k)` (or may read any
 * position, as a closure may) states a position old callers do pass, whatever the function declares. So the
 * bound is the most of the declared arity, the checked positions and one past every position a clause reads;
 * none when the arity is unknown or a clause's reads cannot be bounded.
 */
function passedBound(s: ContractSnapshot): number | null {
    if (s.arity === null) return null;
    const reach = clauseReach(s);
    return reach === null ? null : Math.max(s.arity, s.params.length, reach);
}

/** The positions a contract states: those an old caller may pass, or its checked positions when unbounded. */
const declared = (s: ContractSnapshot) => passedBound(s) ?? s.params.length;

/** One past the highest `Arg(k)` written anywhere in a contract's relation clauses: the positions to examine. */
function clauseRefs(s: ContractSnapshot): number {
    let n = 0;
    const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (isRecord(v)) {
            if (isRef(v) && v.ref[0] === 'args' && typeof v.ref[1] === 'number')
                n = Math.max(n, v.ref[1] + 1);
            Object.values(v).forEach(walk);
        }
    };
    for (const c of [...s.requires, ...s.ensures]) if ('relation' in c) walk(c.relation);
    return n;
}

/** The argument positions a diff examines: every position either version states or any clause names. */
const positionCount = (before: ContractSnapshot, after: ContractSnapshot) =>
    Math.max(declared(before), declared(after), clauseRefs(before), clauseRefs(after));

/**
 * The producer reading of an input contract over `count` arguments. A position past what an old caller may
 * pass ({@link passedBound}) reads `undefined`; when that is unbounded, a position past the checked ones reads
 * any value (a rest parameter, `arguments` or a closure clause may read it).
 */
function inputReading(s: ContractSnapshot, count: number): Bindings {
    const b: Bindings = {args: [], result: TOP};
    const bound = passedBound(s);
    for (let i = 0; i < count; i++)
        b.args.push(i < declared(s) ? paramDom(s.params[i], 'producer') : bound === null ? TOP : {undef: []});
    s.requires.forEach(c => 'relation' in c && producerFacts(c.relation).forEach(f => applyFact(b, f)));
    return b;
}

/**
 * The calls an input contract admits, over `count` arguments: each checked position reads its stack, every
 * other position any value. This is the NEW version's side of the calls both versions accept: its arity says
 * what its own callers pass, never what an old caller passes, so it must not narrow a position to `undefined`
 * (an old caller still passes the arguments the new version stopped declaring).
 */
function admittedReading(s: ContractSnapshot, count: number): Bindings {
    const b: Bindings = {args: [], result: TOP};
    for (let i = 0; i < count; i++)
        b.args.push(i < s.params.length ? paramDom(s.params[i], 'producer') : TOP);
    s.requires.forEach(c => 'relation' in c && producerFacts(c.relation).forEach(f => applyFact(b, f)));
    return b;
}

/** What survives the body: a primitive cannot be mutated, an array or object can (postconditions read post-state). */
function afterBody(dom: Dom): Dom {
    if (dom === TOP) return TOP;
    return {...dom, ...(dom.arr ? {arr: TOP.arr} : {}), ...(dom.obj ? {obj: TOP.obj} : {})};
}

const readsOld = (node: SerializedConstraint) => JSON.stringify(node).includes('"ref":["old"');

function sameForm(a: SerializedConstraint, b: SerializedConstraint): boolean {
    try {
        return sameNormalForm(a, b);
    } catch {
        return false;
    }
}

/** A producer clause holds, and so does each child of an `All` it is. */
function flattenAll(clauses: ReadonlyArray<SerializedConstraint>): SerializedConstraint[] {
    return clauses.flatMap(c =>
        c.constraint === 'relation.all' && Array.isArray(c.params.clauses)
            ? flattenAll((c.params.clauses as unknown[]).filter(isSerialized))
            : [c],
    );
}

/**
 * `a < b` implies `a <= b` on the same operands: the strict ordering holds only on a comparable pair, where the
 * weak one holds too. Read on the normal forms, so `GreaterThan(b, a)` counts as `LessThan(a, b)`.
 */
function strictGivesWeak(producer: SerializedConstraint, node: SerializedConstraint): boolean {
    try {
        const p = normalise(producer).toJSON();
        const n = normalise(node).toJSON();
        return (
            p.constraint === 'relation.compare' &&
            n.constraint === 'relation.compare' &&
            p.params.op === 'lt' &&
            n.params.op === 'le' &&
            JSON.stringify(p.params.left) === JSON.stringify(n.params.left) &&
            JSON.stringify(p.params.right) === JSON.stringify(n.params.right)
        );
    } catch {
        return false;
    }
}

/** Proved from the producer: the same normal form as a producer clause, or its facts contained in the reading. */
function proves(
    node: SerializedConstraint,
    b: Bindings,
    producer: ReadonlyArray<SerializedConstraint>,
): boolean {
    if (
        !readsOld(node) &&
        producer.some(p => !readsOld(p) && (sameForm(p, node) || strictGivesWeak(p, node)))
    ) {
        return true;
    }
    const children = Array.isArray(node.params.clauses)
        ? (node.params.clauses as unknown[]).filter(isSerialized)
        : [];
    if (node.constraint === 'relation.all' && children.length > 0)
        return children.every(c => proves(c, b, producer));
    if (node.constraint === 'relation.any' && children.length > 0)
        return children.some(c => proves(c, b, producer));
    const fact = atomicFact(node);
    return !!fact && subset(readRef(b, fact.ref), fact.dom);
}

// ---------------------------------------------------------------------------
// Witness search
// ---------------------------------------------------------------------------

const MAX_TRIES = 600;

/** A member of each argument's reading that the contract's own position accepts, where one can be found. */
function baseArgs(b: Bindings, s: ContractSnapshot, count: number): unknown[] {
    const out: unknown[] = [];
    for (let i = 0; i < count; i++) {
        const options = candidates(b.args[i] ?? TOP).slice(0, 40);
        out.push(options.find(v => positionAccepts(s.params[i], v) === true) ?? options[0]);
    }
    return out;
}

/** Trailing absent arguments past the old arity are left off, as an old caller leaves them off. */
function trim(args: unknown[], arity: number): unknown[] {
    const out = [...args];
    while (out.length > arity && out[out.length - 1] === undefined) out.pop();
    return out;
}

/** Candidate argument tuples: the base, then each position varied over its reading (towards `hints` first). */
function* argTuples(
    b: Bindings,
    base: unknown[],
    hints: ReadonlyMap<number, Dom>,
    focus?: number,
): Generator<unknown[]> {
    yield base;
    const order =
        focus !== undefined
            ? [focus, ...base.keys()].filter((v, i, a) => a.indexOf(v) === i)
            : [...base.keys()];
    for (const i of order) {
        for (const v of candidates(b.args[i] ?? TOP, hints.get(i)).slice(0, 120)) {
            const t = [...base];
            t[i] = v;
            yield t;
        }
    }
}

function hintsOf(node: SerializedConstraint | undefined): Map<number, Dom> {
    const out = new Map<number, Dom>();
    if (!node) return out;
    for (const f of producerFacts(node)) {
        const i = argIndex(f.ref);
        if (i !== undefined) out.set(i, liftPath(f.ref.slice(2), f.dom));
    }
    return out;
}

function resultHint(node: SerializedConstraint | undefined): Dom | undefined {
    if (!node) return undefined;
    const facts = producerFacts(node).filter(f => f.ref[0] === 'result');
    return facts.length
        ? facts.reduce<Dom>((d, f) => meet(d, liftPath(f.ref.slice(1), f.dom)), TOP)
        : undefined;
}

// ---------------------------------------------------------------------------
// The diff
// ---------------------------------------------------------------------------

function diffDescriptors(before: FragmentLike, after: FragmentLike, as: 'input' | 'output'): ContractDiff {
    const answer = as === 'input' ? fragmentImplies(before, after) : fragmentImplies(after, before);
    const position: DiffPosition =
        answer.verdict === 'implies'
            ? {position: 'value', band: 'value', verdict: 'compatible'}
            : answer.verdict === 'does-not-imply'
              ? {
                    position: 'value',
                    band: 'value',
                    verdict: 'breaking',
                    direction: as === 'input' ? 'narrowed-input' : 'widened-output',
                    witness: {value: answer.witness},
                }
              : {position: 'value', band: 'value', verdict: 'unknown', reason: answer.reason};
    return {verdict: overall([position]), positions: [position]};
}

const UNPROVED_CLOSURE =
    'a closure is never proved (it carries no data to read), and no candidate call refused by it was accepted by every check of the other side';

function inputPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    const count = positionCount(before, after);
    const reading = inputReading(before, count);
    const producerClauses = flattenAll(before.requires.flatMap(c => ('relation' in c ? [c.relation] : [])));
    const base = baseArgs(reading, before, count);
    const out: DiffPosition[] = [];

    const search = (rejects: (args: unknown[]) => Tri, hints: Map<number, Dom>, focus?: number) => {
        let tries = 0;
        for (const t of argTuples(reading, base, hints, focus)) {
            if (++tries > MAX_TRIES) break;
            const args = trim(t, declared(before));
            if (inputAccepts(before, args) === true && rejects(args) === true) return args;
        }
        return undefined;
    };

    for (let i = 0; i < count; i++) {
        const p = after.params[i];
        if (!p) continue;
        const position = `params[${i}]`;
        const consumer = paramDom(p, 'consumer');
        const producer = reading.args[i];
        if (!p.closures && subset(producer, consumer)) {
            out.push({position, band: 'params', index: i, verdict: 'compatible'});
            continue;
        }
        const witness = search(
            args => {
                const accepted = positionAccepts(p, args[i]);
                return accepted === undefined ? undefined : !accepted;
            },
            new Map([[i, consumer]]),
            i,
        );
        out.push(
            witness
                ? {
                      position,
                      band: 'params',
                      index: i,
                      verdict: 'breaking',
                      direction: 'narrowed-input',
                      witness: {args: witness},
                  }
                : {
                      position,
                      band: 'params',
                      index: i,
                      verdict: 'unknown',
                      reason: p.closures
                          ? `${UNPROVED_CLOSURE} (a hand-written check runs at this position)`
                          : unknownReason(producer, consumer),
                  },
        );
    }

    after.requires.forEach((c, j) => {
        const position = `requires[${j}]`;
        if ('relation' in c && proves(c.relation, reading, producerClauses)) {
            out.push({position, band: 'requires', index: j, verdict: 'compatible'});
            return;
        }
        const node = 'relation' in c ? c.relation : undefined;
        const witness = search(args => {
            const held = preHolds(c, args);
            return held === undefined ? undefined : !held;
        }, hintsOf(node));
        out.push(
            witness
                ? {
                      position,
                      band: 'requires',
                      index: j,
                      verdict: 'breaking',
                      direction: 'narrowed-input',
                      witness: {args: witness},
                  }
                : {
                      position,
                      band: 'requires',
                      index: j,
                      verdict: 'unknown',
                      reason: node
                          ? 'not proved: no clause of the old contract has the same normal form, and what this clause reads is not contained in what the old contract states; no candidate call it refuses passed every old check'
                          : UNPROVED_CLOSURE,
                  },
        );
    });
    return out;
}

function outputPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    if (!before.returns && before.ensures.length === 0) return [];
    const count = positionCount(before, after);
    const old = inputReading(before, count);
    // What old callers pass (old arity), met with what the new version admits (never its arity: see above).
    const next = admittedReading(after, count);
    // The calls both contracts accept, at entry; then what the body may leave of them.
    const entry: Bindings = {args: old.args.map((d, i) => meet(d, next.args[i] ?? TOP)), result: TOP};
    // No call both versions accept: no old caller reaches the new body, so no old guarantee is relied on.
    if (entry.args.some(d => isEmpty(d))) {
        const vacuous = (position: string, band: DiffBand, index?: number): DiffPosition => ({
            position,
            band,
            ...(index !== undefined ? {index} : {}),
            verdict: 'compatible',
        });
        return [
            ...(before.returns ? [vacuous('returns', 'returns')] : []),
            ...before.ensures.map((_c, j) => vacuous(`ensures[${j}]`, 'ensures', j)),
        ];
    }
    const reading: Bindings = {args: entry.args.map(afterBody), result: readStack(after.returns ?? [])};
    after.ensures.forEach(
        c => 'relation' in c && producerFacts(c.relation).forEach(f => applyFact(reading, f)),
    );
    const producerClauses = flattenAll(after.ensures.flatMap(c => ('relation' in c ? [c.relation] : [])));
    const base = trim(baseArgs(entry, before, count), declared(before));
    const baseOk = inputAccepts(before, base) === true && inputAccepts(after, base) === true;

    const search = (
        rejects: (result: unknown, args: unknown[]) => Tri,
        hint: Dom | undefined,
        argHints: Map<number, Dom>,
    ) => {
        if (!baseOk && argHints.size === 0) return undefined;
        let tries = 0;
        const tuples = [...argTuples(entry, base, argHints)].slice(0, 40);
        for (const t of tuples) {
            const args = trim(t, declared(before));
            if (inputAccepts(before, args) !== true || inputAccepts(after, args) !== true) continue;
            for (const result of candidates(reading.result, hint).slice(0, 200)) {
                if (++tries > MAX_TRIES * 2) return undefined;
                if (outputHolds(after, result, args) === true && rejects(result, args) === true)
                    return {result, args};
            }
        }
        return undefined;
    };

    const out: DiffPosition[] = [];
    if (before.returns) {
        const consumer = readStack(before.returns);
        if (subset(reading.result, consumer)) {
            out.push({position: 'returns', band: 'returns', verdict: 'compatible'});
        } else {
            const pred = stackPredicate(before.returns);
            const witness = pred
                ? search(
                      result => {
                          const held = run(pred, result);
                          return held === undefined ? undefined : !held;
                      },
                      consumer,
                      new Map(),
                  )
                : undefined;
            out.push(
                witness
                    ? {
                          position: 'returns',
                          band: 'returns',
                          verdict: 'breaking',
                          direction: 'widened-output',
                          witness,
                      }
                    : {
                          position: 'returns',
                          band: 'returns',
                          verdict: 'unknown',
                          reason: unknownReason(reading.result, consumer),
                      },
            );
        }
    }
    before.ensures.forEach((c, j) => {
        const position = `ensures[${j}]`;
        if ('relation' in c && proves(c.relation, reading, producerClauses)) {
            out.push({position, band: 'ensures', index: j, verdict: 'compatible'});
            return;
        }
        const node = 'relation' in c ? c.relation : undefined;
        const witness = search(
            (result, args) => {
                const held = postHolds(c, result, args);
                return held === undefined ? undefined : !held;
            },
            resultHint(node),
            hintsOf(node),
        );
        out.push(
            witness
                ? {
                      position,
                      band: 'ensures',
                      index: j,
                      verdict: 'breaking',
                      direction: 'widened-output',
                      witness,
                  }
                : {
                      position,
                      band: 'ensures',
                      index: j,
                      verdict: 'unknown',
                      reason: node
                          ? readsOld(node)
                              ? 'not proved: the clause reads Old(...), and each version captures its own snapshot with a closure'
                              : 'not proved: no clause of the new contract has the same normal form, and what this clause reads is not contained in what the new contract guarantees; no candidate result it refuses passed every new check'
                          : UNPROVED_CLOSURE,
                  },
        );
    });
    return out;
}

/**
 * Whether a change from `before` to `after` is breaking (DEC-113).
 *
 * Each side is a contract — a `contract()` function, a {@link ContractSpec}, a {@link ContractSnapshot} or its
 * parsed JSON (take a method's with `contractSnapshot(Class.prototype, 'method')`) — or, on both sides, a
 * single descriptor (or its JSON, or a stack), compared as an input by default (`{as: 'output'}` for a return).
 * See the module comment for what each position means and how it is decided.
 */
export function contractDiff(
    before: DiffSide,
    after: DiffSide,
    options: ContractDiffOptions = {},
): ContractDiff {
    const fragments = [isFragment(before), isFragment(after)];
    if (fragments[0] || fragments[1]) {
        if (!(fragments[0] && fragments[1])) {
            throw new TypeError('contractDiff: compare two contracts, or two descriptors, not one of each');
        }
        return diffDescriptors(before as FragmentLike, after as FragmentLike, options.as ?? 'input');
    }
    const b = contractSnapshot(before);
    const a = contractSnapshot(after);
    const positions = [...inputPositions(b, a), ...outputPositions(b, a)];
    if (a.enabledWhen) {
        positions.push({
            position: 'enabledWhen',
            band: 'enabledWhen',
            verdict: 'unknown',
            reason: 'the new version has @EnabledWhen guards: they read object state with a closure, which is never read',
        });
    }
    return {verdict: overall(positions), positions};
}
