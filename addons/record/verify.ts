/**
 * The verifier (DEC-169; Adorn DEC-168, Hence DEC-469): every band of a recorded `contract()` call judged again from
 * the record, by the band evaluator `contract()` itself runs (`src/Functional/bands.ts`), in a process the recorded code
 * never touched. The judging is the core's (`judgeBands` on `adorn/introspection`); this is its record half.
 *
 * ## What it is given
 *
 * - **The contract**: each step's contract snapshot (`adorn.contract/1` JSON), or the `contract()` function of a freshly
 *   loaded frozen module, whose snapshot is then taken. Every descriptor a band checks is rebuilt from the snapshot JSON
 *   with `constraintFromJSON` (a reified `requires`/`ensures` clause too), so the check is derived from what the contract
 *   states and never from an object the recorded code made (Hence REVIEW-46 finding 1 cannot arise). A closure clause
 *   is in the snapshot only as being one; it is taken from the module's function, when one is given, and is otherwise
 *   not evaluated.
 * - **A recorded call**: its serialized arguments, its `return` value or `throw`, the contract digest its call entry
 *   carries, and the host's log of the world uses performed under it or a call inside it. Optionally the child's
 *   claimed verdicts, to compare.
 *
 * ## What it does
 *
 * Each band is judged on a **fresh decode** of the recorded values, one per clause: a clause that changes its input
 * changes only its own copy (FIX-45-ADORN `clause-mutate`, Hence REVIEW-46 finding 3), and an `old` capture runs on its
 * own decode of the arguments. The effects band is judged from the host's log with `permits`, the frame's own rule,
 * not from any frame (Hence REVIEW-45 finding 3, REVIEW-46 finding 4).
 *
 * A band whose values do not decode to what was judged (a value the record writes as `$instance`, `$unreadable`,
 * `$function`, `$accessor`, `$promise`, `$error`, `$symbol`, `$cycle` or `$bytes`, an object with symbol members) is
 * `unknown`, never held, and says why in `partly`. So is a band a clause of which could not be had (a closure with no
 * module), or that read a capability bag (the verifier holds none: a bag argument decodes to a stand-in that marks
 * any read of it).
 *
 * Nothing here does I/O: it is a function of its inputs. It does run the closure clauses the module holds, which are the
 * recorded code's; its verdict for such a clause is sound only when the clause reads nothing but its parameters
 * (`pure-clauses`, DEC-140). The process it runs in, and what that process may reach, are the caller's (Hence's).
 */

import {
    judgeBands,
    loadStep,
    type BandVerdict,
    type ContractFunction,
    type HostUse,
    type LoadedStep,
    type RecordedCallValues,
    type RecordedValue,
    type RefusedUse,
    type VerifiedBand,
    type VerifierSource,
    contractTargetOf,
} from '../../introspection';
import type {EffectAccess} from '../../index';
import {canonical, decode, encode, encodeError, type Json} from './encode';
import {sha256, type RecordEntry} from './recorder';

export {stepsOfModule} from '../../introspection';
export type {BandVerdict, ContractFunction, HostUse, RefusedUse, VerifiedBand, VerifierSource};

// ---------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------

/** A band's verdict as the child claimed it, from a `verdict` entry. */
export interface ClaimedBand {
    readonly band: string;
    readonly clauses?: number;
    readonly held: boolean;
    readonly uses?: number;
    readonly failed?: unknown;
    readonly partly?: string;
}

/** One recorded call, as the verifier reads it. */
export interface RecordedCall {
    /** The call's id in the record, for a reader. */
    readonly call?: number;
    /** The step's name, as the call entry gives it. */
    readonly step: string;
    /** The contract digest the call entry carries (`sha256:...`), or `null`/absent when it carries none. */
    readonly contract?: string | null;
    /** The arguments as the call entry encodes them (an array). */
    readonly args: Json;
    /**
     * How the call ended, as its `return` or `throw` entry says; absent when the record holds no outcome. A `throw` after
     * the bands past the body were given the result carries it as `judged` (format `/2`, DEC-170).
     */
    readonly outcome?:
        | {readonly kind: 'return'; readonly value: Json}
        | {readonly kind: 'throw'; readonly error: Json; readonly judged?: Json};
    /**
     * The host's log of the world uses performed under the call or a call inside it, before the call settled. Absent
     * when not given: the effects band is then `unknown`.
     */
    readonly uses?: ReadonlyArray<HostUse>;
    /** The child's claimed verdicts for the call, to compare; absent when there is nothing to compare. */
    readonly claimed?: ReadonlyArray<ClaimedBand>;
    /**
     * The uses the child says its frames refused in the call or a call inside it (`effect.refused` entries). A refused
     * use never reaches the host, so its log cannot show it; the child's word against itself is taken (a forger gains
     * nothing by claiming a refusal).
     */
    readonly refused?: ReadonlyArray<RefusedUse>;
    /** How many uses the child says an enclosing call's frame refused: an inner frame counted them first. */
    readonly refusedAbove?: number;
    /** How many outcomes the record holds for the call (a call ends once, DEC-165). */
    readonly outcomes?: number;
    /**
     * Why the call's effects band is only partly established because of what ran beside it (DEC-174): another call, or
     * the program outside any call, made a world use while this call was open. Absent when nothing did.
     */
    readonly concurrent?: string;
}

/** Every band of one call, judged again, and what disagrees with the child's claims. */
export interface CallVerdicts {
    readonly call?: number;
    readonly step: string;
    /** Whether the call ran under the contract the verifier holds: the digests match, differ, or cannot be compared. */
    readonly contract: 'matches' | 'differs' | 'unknown';
    readonly bands: ReadonlyArray<VerifiedBand>;
    /**
     * Each way the child's claims differ from what the verifier finds, in words; empty when they agree, or when nothing
     * was claimed. A child verdict that differs from the verifier's is a fault (Hence's design, GAP-427).
     */
    readonly faults: ReadonlyArray<string>;
}

/** A verifier: the contracts loaded once, any number of recorded calls judged against them. */
export interface Verifier {
    /** The steps it holds a contract for. */
    readonly steps: ReadonlyArray<string>;
    /** Every band of one recorded call. Pure: it changes nothing, and two calls with the same input give the same output. */
    verify(call: RecordedCall): CallVerdicts;
}

// ---------------------------------------------------------------------------
// Decoding a recorded value, fresh, for one clause
// ---------------------------------------------------------------------------

/** The tags a record writes for a value that decodes to the value it stands for. */
const LOSSLESS = new Set(['$undefined', '$number', '$bigint', '$date', '$map', '$set', '$object', '$bag']);

/** Why a recorded value does not decode to what was judged, or `undefined` when it does. */
function opaqueIn(json: Json, at = '$'): string | undefined {
    if (json === null || typeof json !== 'object') return undefined;
    if (Array.isArray(json)) {
        for (let i = 0; i < json.length; i++) {
            const why = opaqueIn(json[i], `${at}[${i}]`);
            if (why) return why;
        }
        return undefined;
    }
    const keys = Object.keys(json);
    if (keys.length >= 1 && keys[0].startsWith('$')) {
        const tag = keys[0];
        if (tag === '$hole') return undefined;
        if (!LOSSLESS.has(tag))
            return `${at} is written as ${tag}, which does not decode to the value judged`;
        if (tag === '$object') {
            if (keys.includes('symbols')) return `${at} has members keyed by a symbol, which do not decode`;
            const body = json.$object;
            return body !== null && typeof body === 'object' && !Array.isArray(body)
                ? Object.entries(body).reduce<string | undefined>(
                      (why, [k, v]) => why ?? opaqueIn(v, `${at}.${k}`),
                      undefined,
                  )
                : `${at} is written as $object, whose body is not a plain object, so it does not decode to the value judged`;
        }
        if (tag === '$map' || tag === '$set') {
            // The body `decode` requires: an array, and for `$map` an array of `[key, value]` pairs. A body of any
            // other shape (e.g. `{"$map":"x"}`) is ill-formed — `decode` cannot build the map or set from it — so the
            // value does not decode to what was judged. Mark it opaque, exactly as an unreadable value is, so its band
            // is `unknown` rather than throwing out of the verifier (FIX050-14).
            const body = json[tag];
            if (!Array.isArray(body))
                return `${at} is written as ${tag}, whose body is not an array, so it does not decode to the value judged`;
            if (tag === '$map' && body.some(entry => !Array.isArray(entry)))
                return `${at} is written as $map, whose body is not an array of [key, value] pairs, so it does not decode to the value judged`;
            return opaqueIn(body, at);
        }
        if (tag === '$bigint') {
            // The body `decode` requires: a decimal-integer string (`BigInt('x')` throws otherwise). Any other shape is
            // ill-formed — it does not decode to what was judged — so mark it opaque (FIX050-14).
            const body = json.$bigint;
            return typeof body === 'string' && /^-?\d+$/.test(body)
                ? undefined
                : `${at} is written as $bigint, whose body is not a decimal-integer string, so it does not decode to the value judged`;
        }
        return undefined;
    }
    for (const [k, v] of Object.entries(json)) {
        const why = opaqueIn(v, `${at}.${k}`);
        if (why) return why;
    }
    return undefined;
}

/** The thrown value of a read of a bag stand-in. */
const BAG_READ = Object.freeze(new Error('the verifier holds no capability bag'));

/** A capability bag's stand-in: any read of it is reported and throws. Checking that it is defined reads nothing. */
function bagStandIn(onRead: () => void): object {
    const read = (): never => {
        onRead();
        throw BAG_READ;
    };
    return new Proxy(Object.freeze({}), {
        get: read,
        has: read,
        ownKeys: read,
        getOwnPropertyDescriptor: read,
        getPrototypeOf: read,
        set: read,
        defineProperty: read,
        deleteProperty: read,
        isExtensible: read,
        preventExtensions: read,
        setPrototypeOf: read,
    });
}

/** The tags of the values a record decodes losslessly that no freeze holds (DEC-172). */
const UNFREEZABLE = new Set(['$map', '$set', '$date']);

/** Whether a recorded value holds a map, a set or a date anywhere. */
function holdsUnfreezable(json: Json): boolean {
    if (json === null || typeof json !== 'object') return false;
    if (Array.isArray(json)) return json.some(holdsUnfreezable);
    const keys = Object.keys(json);
    if (keys.length >= 1 && UNFREEZABLE.has(keys[0])) return true;
    return Object.values(json).some(holdsUnfreezable);
}

/**
 * Why the bands after the body are only partly established for a call whose result or arguments hold a map, a set or a
 * date (DEC-172): record mode freezes plain data before those bands run, so the caller receives what they judged, but
 * a map's or set's entries and a date's time can change after the call reported, unseen. `undefined` when none.
 */
function unfrozenAfter(call: RecordedCall): string | undefined {
    const result =
        call.outcome?.kind === 'return'
            ? call.outcome.value
            : call.outcome?.kind === 'throw'
              ? call.outcome.judged
              : undefined;
    const held = (result !== undefined && holdsUnfreezable(result)) || holdsUnfreezable(call.args);
    return held
        ? 'the result or the arguments hold a map, a set or a date, whose contents no freeze holds: they may have changed after the call reported, before its caller used them (DEC-172)'
        : undefined;
}

/** A recorded value as the core reads it: a fresh decode per call, every `$bag` a stand-in. */
const recordedValue = (json: Json, at: string): RecordedValue => {
    const opaque = opaqueIn(json, at);
    return {
        ...(opaque !== undefined ? {opaque} : {}),
        fresh: onBagRead => decode(json, () => bagStandIn(onBagRead)),
    };
};

/** The digest a record's call entry carries for a snapshot (Hence DEC-411): `sha256:` over its canonical JSON. */
export function snapshotDigest(snapshot: unknown): string {
    return `sha256:${sha256(canonical(JSON.parse(JSON.stringify(snapshot))))}`;
}

/** Whether a recorded value is a bag reference. */
const isBagRef = (j: Json): boolean =>
    j !== null && typeof j === 'object' && !Array.isArray(j) && Object.keys(j).length === 1 && '$bag' in j;

/** The bags an argument holds anywhere but as the argument itself: the frame cannot guard them (DEC-142). */
function bagsInside(args: ReadonlyArray<Json>): string[] {
    const found: string[] = [];
    const walk = (j: Json, at: string, top: boolean): void => {
        if (j === null || typeof j !== 'object') return;
        if (Array.isArray(j)) return j.forEach((x, i) => walk(x, `${at}[${i}]`, false));
        if (isBagRef(j)) {
            if (!top) found.push(at);
            return;
        }
        for (const [k, v] of Object.entries(j)) walk(v, `${at}.${k}`, false);
    };
    args.forEach((a, i) => walk(a, `argument ${i}`, true));
    return found;
}

/** A recorded call's values, as the core judges them. */
function valuesOf(call: RecordedCall): RecordedCallValues {
    const args = Array.isArray(call.args) ? call.args : undefined;
    const noResult =
        call.outcome === undefined
            ? 'the record holds no outcome for the call'
            : 'the call threw: the record holds no result, so whether its body returned is not known';
    return {
        ...(args
            ? {
                  args: args.map((a, i) => recordedValue(a, `argument ${i}`)),
                  argsChangeable: args.some(a => a !== null && typeof a === 'object' && !isBagRef(a)),
                  bagsInside: bagsInside(args),
              }
            : {}),
        ...(call.outcome?.kind === 'return'
            ? {result: recordedValue(call.outcome.value, 'the result')}
            : call.outcome?.kind === 'throw' && call.outcome.judged !== undefined
              ? // The body returned and a band after it threw: the result those bands were given (DEC-170).
                {result: recordedValue(call.outcome.judged, 'the result')}
              : {noResult}),
        ...(call.uses ? {uses: call.uses} : {}),
        ...(call.refused ? {refused: call.refused} : {}),
    };
}

// ---------------------------------------------------------------------------
// Comparing the child's claims
// ---------------------------------------------------------------------------

/** The order the bands are evaluated in. */
const ORDER: ReadonlyArray<VerifiedBand['band']> = [
    'params',
    'signature',
    'requires',
    'effects',
    'returns',
    'ensures',
];

/** What the child's claims say that the verifier finds otherwise. */
function compare(call: RecordedCall, bands: ReadonlyArray<VerifiedBand>): string[] {
    const faults: string[] = [];
    const claimed = call.claimed ?? [];
    const said = (held: boolean) => (held ? 'held' : 'failed');
    if ((call.outcomes ?? 0) > 1)
        faults.push(`the record holds ${call.outcomes} outcomes for the call, which ends once`);
    for (const c of claimed) {
        const v = bands.find(b => b.band === c.band);
        if (!v) {
            faults.push(`the run's process claimed a ${c.band} band the contract does not have`);
            continue;
        }
        if (v.verdict !== 'unknown' && said(c.held) !== v.verdict)
            faults.push(
                `the run's process said ${c.band} ${said(c.held)}; the verifier finds it ${v.verdict}` +
                    (v.partly !== undefined ? ` (partly established: ${v.partly})` : ''),
            );
        if (v.band === 'effects' && v.uses !== undefined && c.uses !== undefined) {
            if (c.uses < v.uses)
                faults.push(
                    `the run's process said the effects band checked ${c.uses} use${c.uses === 1 ? '' : 's'}; the host performed ${v.uses}`,
                );
            else if (c.uses > v.uses + (call.refusedAbove ?? 0))
                faults.push(
                    `the run's process said the effects band checked ${c.uses} uses; the host performed or was told were refused ${v.uses}`,
                );
        }
    }
    // A band after the body that held, beside a throw: a body's throw skips those bands, and a band throws only when it
    // fails, so one of them (or the effects band) must have failed.
    if (call.outcome?.kind === 'throw') {
        const after = claimed.filter(c => c.band === 'returns' || c.band === 'ensures');
        const failedAfter = claimed.some(
            c => (c.band === 'effects' || c.band === 'returns' || c.band === 'ensures') && !c.held,
        );
        if (after.length && !failedAfter)
            faults.push(
                "the run's process said every band after the body held, but the call threw: the body returned (its result was judged), and a band throws only when it fails",
            );
    }
    // A call that returned ran every band it has: one the child does not claim is missing.
    if (call.outcome?.kind === 'return' && call.claimed) {
        for (const band of ORDER) {
            if (bands.some(b => b.band === band) && !claimed.some(c => c.band === band))
                faults.push(`the call returned, but the run's process claimed no ${band} band`);
        }
    }
    return faults;
}

/**
 * A verifier over the given steps' contracts, loaded once (DEC-168: a fuzz campaign verifies many records against one
 * frozen module). `steps` maps each step's name, as the record's call entries give it, to its contract.
 */
export function createVerifier(steps: Readonly<Record<string, VerifierSource>>): Verifier {
    const loaded = new Map<string, {step: LoadedStep; digest: string}>();
    for (const name of Object.keys(steps)) {
        const step = loadStep(name, steps[name]);
        loaded.set(name, {step, digest: snapshotDigest(step.snapshot)});
    }
    return Object.freeze({
        steps: Object.freeze([...loaded.keys()]),
        verify(call: RecordedCall): CallVerdicts {
            const held = loaded.get(call.step);
            const id = call.call !== undefined ? {call: call.call} : {};
            if (!held) {
                return {
                    ...id,
                    step: call.step,
                    contract: 'unknown',
                    bands: [],
                    faults: [`the verifier holds no contract for the step ${call.step}`],
                };
            }
            const contract =
                call.contract === undefined || call.contract === null
                    ? 'unknown'
                    : call.contract === held.digest
                      ? 'matches'
                      : 'differs';
            const unfrozen = unfrozenAfter(call);
            const mark = (b: VerifiedBand, why: string): VerifiedBand => ({
                ...b,
                partly: b.partly !== undefined ? `${b.partly}; ${why}` : why,
            });
            const bands = judgeBands(held.step, valuesOf(call)).map(b =>
                b.verdict === 'unknown'
                    ? b
                    : unfrozen !== undefined && (b.band === 'returns' || b.band === 'ensures')
                      ? mark(b, unfrozen)
                      : call.concurrent !== undefined && b.band === 'effects'
                        ? mark(b, call.concurrent)
                        : b,
            );
            const faults = compare(call, bands);
            if (contract === 'differs')
                faults.unshift(
                    `the call ran under the contract ${call.contract}, which the frozen code does not declare (${held.digest})`,
                );
            return {...id, step: call.step, contract, bands, faults};
        },
    });
}

// ---------------------------------------------------------------------------
// Reading a record's calls (format `hence.adorn-record/2`; a `/1` record reads as before, without what `/2` adds)
// ---------------------------------------------------------------------------

const USE_KINDS = new Set(['world.read', 'world.write', 'input', 'output']);

/**
 * The host's world uses, attributed to each call and every call it is inside, before that call settled. A use asked
 * for asynchronously (`pending`) that had not finished (`world.done`) when a call settled is `unfinished` in that
 * call's frame (DEC-170).
 */
function hostUses(entries: ReadonlyArray<RecordEntry>): Map<number, HostUse[]> {
    const parents = new Map<number, number | null>();
    const settledAt = new Map<number, number>();
    const caseless = new Set<string>();
    const doneAt = new Map<number, number>();
    for (const e of entries) {
        if (e.kind === 'world.done' && typeof e.pending === 'number' && !doneAt.has(e.pending))
            doneAt.set(e.pending, e.seq);
        if (e.kind === 'header' && Array.isArray(e.bags))
            for (const b of e.bags as Array<{id?: unknown; namesIgnoreCase?: unknown}>)
                if (b && b.namesIgnoreCase === true && typeof b.id === 'string') caseless.add(b.id);
        if (e.kind === 'call' && typeof e.call === 'number')
            parents.set(e.call, typeof e.parent === 'number' ? e.parent : null);
        if (
            (e.kind === 'return' || e.kind === 'throw') &&
            typeof e.call === 'number' &&
            !settledAt.has(e.call)
        )
            settledAt.set(e.call, e.seq);
    }
    const out = new Map<number, HostUse[]>();
    const guardProbes: RecordEntry[] = [];
    for (const e of entries) {
        if (e.kind === 'world.probe' && e.origin === 'guard') {
            guardProbes.push(e);
            continue;
        }
        const program = e.kind === 'world.probe' ? e.origin === 'program' : USE_KINDS.has(e.kind);
        if (!program || typeof e.call !== 'number') continue;
        const use = asHostUse(e, guardProbes, caseless);
        if (!use) continue;
        const done = typeof e.pending === 'number' ? (doneAt.get(e.pending) ?? Infinity) : e.seq;
        for (let at: number | null = e.call; at !== null && at !== undefined; at = parents.get(at) ?? null) {
            const end = settledAt.get(at);
            if (end !== undefined && e.seq > end) continue; // after that call settled: not its band's
            const list = out.get(at) ?? [];
            list.push(end !== undefined && done > end ? {...use, unfinished: true} : use);
            out.set(at, list);
        }
    }
    return out;
}

/**
 * Why each call's effects band is only partly established by what ran beside it (DEC-174, Hence REVIEW-47 finding 3).
 * A use is owned by the call whose asynchronous context asked for it, which is where its reaction was registered, not
 * what caused it: a call can have a use made for it inside another open call, through a function or a promise that
 * call left for it, and the host's log puts the use there. Causation is not in the record, so a call that was open
 * (between its call entry and its outcome) while a use was made by any call that is not the call itself or a call
 * inside it — an enclosing call, a call beside it, or the program outside any call — has its effects band marked
 * `partly`. Honest concurrent code loses the plain `held` too, which is what the record can say of it.
 */
function concurrentUses(entries: ReadonlyArray<RecordEntry>): Map<number, string> {
    const parents = new Map<number, number | null>();
    const steps = new Map<number, string>();
    const opened = new Map<number, number>();
    const closed = new Map<number, number>();
    const uses: Array<{seq: number; call: number | null}> = [];
    for (const e of entries) {
        const id = e.call;
        if (e.kind === 'call' && typeof id === 'number') {
            parents.set(id, typeof e.parent === 'number' ? e.parent : null);
            steps.set(id, String(e.step));
            opened.set(id, e.seq);
        } else if ((e.kind === 'return' || e.kind === 'throw') && typeof id === 'number' && !closed.has(id))
            closed.set(id, e.seq);
        else if (e.kind === 'world.probe' ? e.origin === 'program' : USE_KINDS.has(e.kind))
            uses.push({seq: e.seq, call: typeof id === 'number' ? id : null});
    }
    const inside = (call: number | null, outer: number): boolean => {
        for (let at = call; at !== null && at !== undefined; at = parents.get(at) ?? null)
            if (at === outer) return true;
        return false;
    };
    const out = new Map<number, string>();
    for (const [id, start] of opened) {
        const end = closed.get(id) ?? Infinity;
        const other = uses.find(u => u.seq > start && u.seq < end && !inside(u.call, id));
        if (!other) continue;
        const who =
            other.call === null
                ? 'the program, outside any call,'
                : `call ${other.call} (${steps.get(other.call) ?? '?'})`;
        out.set(
            id,
            `${who} made a world use while this call was open: a use is owned by the asynchronous context that asked for it, so one made for this call there is not counted in its band`,
        );
    }
    return out;
}

/** One host entry as a use the frame would have judged; `undefined` for an entry that is not a use. */
function asHostUse(
    e: RecordEntry,
    probes: ReadonlyArray<RecordEntry>,
    caseless: ReadonlySet<string>,
): HostUse | undefined {
    const world = String(e.world);
    const op = String(e.op);
    const seq = e.seq;
    if (world === 'files') {
        const path = e.path;
        // Where the host says the use was, when its bag was the world itself (format `/2`, DEC-170).
        const hostPlace: string | undefined | null =
            typeof e.place === 'string' ? e.place : e.outside === true ? undefined : null;
        // The guard's own probe of this path, in this call, just before the use: where the frame placed it.
        const probe = (ops: ReadonlyArray<string>): RecordEntry | undefined => {
            for (let i = probes.length - 1; i >= 0; i--) {
                const p = probes[i];
                if (p.seq < seq && p.call === e.call && p.path === path && ops.includes(String(p.op)))
                    return p;
            }
            return undefined;
        };
        const locate = probe(op === 'remove' ? ['locateEntry'] : ['locate']);
        const answer = locate ? decode(locate.answer as Json) : null;
        const place =
            hostPlace !== null ? hostPlace : !locate ? null : typeof answer === 'string' ? answer : undefined;
        let access: EffectAccess[];
        if (op === 'write') {
            if (e.mode === 'create' || e.mode === 'write') access = [e.mode];
            else if (typeof e.existed === 'boolean') access = [e.existed ? 'write' : 'create'];
            else {
                const exists = probe(['exists']);
                access = exists
                    ? [decode(exists.answer as Json) === true ? 'write' : 'create']
                    : ['create', 'write'];
            }
        } else if (op === 'remove') access = ['delete'];
        else access = ['read'];
        // The operation as the frame named it (`files.readSync` or `files.read`) is the guard probe's `for`; else an
        // asynchronous use (`pending`) is the member `op`, a synchronous one `opSync`.
        const named =
            locate && typeof locate.for === 'string'
                ? locate.for
                : typeof e.pending === 'number'
                  ? `files.${op}`
                  : hostPlace !== null
                    ? `files.${op}Sync`
                    : `files.${op}`;
        return {world, access, place, operation: named, seq};
    }
    const access: EffectAccess = e.kind === 'world.write' || e.kind === 'output' ? 'write' : 'read';
    const place = typeof e.place === 'string' ? e.place : null;
    return {
        world,
        access: [access],
        place,
        operation: `${world}.${op}`,
        ...(world === 'environment' && typeof e.bag === 'string' && caseless.has(e.bag)
            ? {caseless: true as const}
            : {}),
        seq,
    };
}

/**
 * The calls a record holds (format `hence.adorn-record/2`, its framing not checked here: `readRecord` checks it), each
 * with its arguments, its outcome, the host's uses under it, and the child's claimed verdicts.
 */
export function callsOfRecord(entries: ReadonlyArray<RecordEntry>): RecordedCall[] {
    const uses = hostUses(entries);
    const concurrent = concurrentUses(entries);
    const calls = new Map<
        number,
        {
            entry: RecordEntry;
            claimed: ClaimedBand[];
            outcome?: RecordedCall['outcome'];
            outcomes: number;
            refused: RefusedUse[];
            refusedAt: number;
        }
    >();
    const parents = new Map<number, number | null>();
    for (const e of entries) {
        const id = e.call;
        if (e.kind === 'call' && typeof id === 'number') {
            calls.set(id, {entry: e, claimed: [], outcomes: 0, refused: [], refusedAt: 0});
            parents.set(id, typeof e.parent === 'number' ? e.parent : null);
            continue;
        }
        if (typeof id !== 'number') continue;
        const c = calls.get(id);
        if (!c) continue;
        if (e.kind === 'verdict')
            c.claimed.push({
                band: String(e.band),
                held: e.held === true,
                ...(typeof e.clauses === 'number' ? {clauses: e.clauses} : {}),
                ...(typeof e.uses === 'number' ? {uses: e.uses} : {}),
                ...(e.failed !== undefined ? {failed: e.failed} : {}),
                ...(typeof e.partly === 'string' ? {partly: e.partly} : {}),
            });
        else if (e.kind === 'return' || e.kind === 'throw') {
            c.outcomes += 1;
            if (c.outcomes === 1)
                c.outcome =
                    e.kind === 'return'
                        ? {kind: 'return', value: (e.value ?? null) as Json}
                        : {
                              kind: 'throw',
                              error: (e.error ?? null) as Json,
                              ...(e.judged !== undefined ? {judged: e.judged as Json} : {}),
                          };
        } else if (e.kind === 'effect.refused' && e.reason !== 'unfinished') {
            // A use left unfinished was made: it reached the host, whose log has it, and whether it finished is the
            // record's (`pending`, `world.done`; DEC-170). The frame reports it when it closes, through the reaction that
            // throws, so it is written as refused; it is not a use the host never saw.
            const use: RefusedUse = {
                world: String(e.world),
                access: String(e.access),
                place: typeof e.place === 'string' ? e.place : null,
                operation: String(e.operation),
                reason: String(e.reason),
                seq: e.seq,
            };
            c.refusedAt += 1;
            for (let at: number | null = id; at !== null && at !== undefined; at = parents.get(at) ?? null)
                calls.get(at)?.refused.push(use);
        }
    }
    const above = (id: number): number => {
        let n = 0;
        for (let at = parents.get(id) ?? null; at !== null && at !== undefined; at = parents.get(at) ?? null)
            n += calls.get(at)?.refusedAt ?? 0;
        return n;
    };
    return [...calls.entries()].map(([id, c]) => ({
        call: id,
        step: String(c.entry.step),
        contract: typeof c.entry.contract === 'string' ? c.entry.contract : null,
        args: (c.entry.args ?? null) as Json,
        ...(c.outcome ? {outcome: c.outcome} : {}),
        uses: uses.get(id) ?? [],
        claimed: c.claimed,
        refused: c.refused,
        refusedAbove: above(id),
        outcomes: c.outcomes,
        ...(concurrent.has(id) ? {concurrent: concurrent.get(id)} : {}),
    }));
}

/** Every call of a record, judged by `verifier`: load once, verify many. */
export function verifyRecord(verifier: Verifier, entries: ReadonlyArray<RecordEntry>): CallVerdicts[] {
    return callsOfRecord(entries).map(c => verifier.verify(c));
}

// ---------------------------------------------------------------------------
// Calling a step that reaches no world again (DEC-177)
// ---------------------------------------------------------------------------

/** How a step called again on a recorded call's arguments compares with the call's recorded outcome (DEC-177). */
export type CalledAgain =
    | {readonly kind: 'same'}
    | {readonly kind: 'differs'; readonly why: string}
    | {readonly kind: 'not called'; readonly why: string};

/** Whether a recorded value holds a capability bag anywhere. */
function holdsBag(json: Json): boolean {
    if (json === null || typeof json !== 'object') return false;
    if (Array.isArray(json)) return json.some(holdsBag);
    const keys = Object.keys(json);
    if (keys.length >= 1 && keys[0] === '$bag') return true;
    return Object.values(json).some(holdsBag);
}

const shown = (json: Json): string => {
    const text = JSON.stringify(json);
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

/**
 * The function a `contract()` wrapper wraps, with no band enforced, or `undefined` for anything else (DEC-179, Hence
 * DEC-601). A fuzzer runs this raw target (so its oracle stays independent of the wrapper's enforcement, DEC-034), and
 * records each case's outcome from it; calling such a case again with {@link callAgain} must call the same raw target,
 * or a case the oracle found broken (a return the wrapper would refuse) differs only because the wrapper threw.
 */
export function rawTargetOf(fn: unknown): ((...args: unknown[]) => unknown) | undefined {
    const target = contractTargetOf(fn) as unknown;
    return typeof target === 'function' ? (target as (...args: unknown[]) => unknown) : undefined;
}
/**
 * Call `fn`, a step whose contract declares `effects: []`, again on a fresh decode of `call`'s recorded arguments, and
 * compare its outcome, encoded as the record encodes it, with the recorded one (DEC-177, Hence REVIEW-49 finding 1).
 *
 * A step that reaches no world returns the same for the same arguments: its result is a function of them alone. A value
 * an earlier call left in state the step reads (a closure's variable, an instance's field, a module object changed
 * through an alias) makes the recorded result one the arguments do not give; called again where that state is fresh,
 * the step returns something else, and the difference is `differs`. The caller (Hence's verifier) owns where `fn` comes
 * from: sound only when `fn` is a fresh load of the frozen code, with nothing an earlier call did to it.
 *
 * - `not called` when the record holds no outcome for the call, or its arguments do not decode to what the step was
 *   given (a value the record cannot decode, or a capability bag, through which the step would reach a world).
 * - A returned value is encoded with `encode` and compared with the recorded `return` value as text, member order
 *   included; a thrown one with the record's error facts (its name, message and code). A return where the record holds
 *   a throw, or the other way round, differs.
 * - The result is awaited when it is a promise, as the recorded outcome of an asynchronous step is its settled value.
 *
 * It runs the recorded code: the process it runs in, and what that process may reach, are the caller's.
 */
export async function callAgain(
    call: RecordedCall,
    fn: (...args: unknown[]) => unknown,
): Promise<CalledAgain> {
    const recorded = call.outcome;
    if (recorded === undefined)
        return {
            kind: 'not called',
            why: 'the record holds no outcome for the call, so there is nothing to compare',
        };
    if (!Array.isArray(call.args))
        return {kind: 'not called', why: 'the record holds no list of arguments for the call'};
    const opaque = opaqueIn(call.args, '$args');
    if (opaque !== undefined) return {kind: 'not called', why: `its arguments do not decode: ${opaque}`};
    if (holdsBag(call.args))
        return {
            kind: 'not called',
            why: 'an argument is a capability bag, which the verifier does not hold (a step given one reaches a world)',
        };
    const args = decode(call.args) as unknown[];
    let outcome: {kind: 'return'; value: Json} | {kind: 'throw'; error: Json};
    try {
        outcome = {kind: 'return', value: encode(await fn(...args))};
    } catch (error) {
        outcome = {kind: 'throw', error: encodeError(error)};
    }
    if (recorded.kind === 'return' && outcome.kind === 'return') {
        if (JSON.stringify(recorded.value) === JSON.stringify(outcome.value)) return {kind: 'same'};
        return {
            kind: 'differs',
            why: `called again on its recorded arguments, the step returned ${shown(outcome.value)}, where the record holds ${shown(recorded.value)}`,
        };
    }
    if (recorded.kind === 'throw' && outcome.kind === 'throw') {
        if (sameError(recorded.error, outcome.error)) return {kind: 'same'};
        return {
            kind: 'differs',
            why: `called again on its recorded arguments, the step threw ${shown(outcome.error)}, where the record holds ${shown(recorded.error)}`,
        };
    }
    return {
        kind: 'differs',
        why:
            outcome.kind === 'return'
                ? `called again on its recorded arguments, the step returned ${shown(outcome.value)}, where the record holds a throw ${shown(recorded.kind === 'throw' ? recorded.error : null)}`
                : `called again on its recorded arguments, the step threw ${shown(outcome.error)}, where the record holds the return ${shown(recorded.kind === 'return' ? recorded.value : null)}`,
    };
}

/**
 * Whether two errors' facts name the same error: the same name and message, and the same code where the recorded one
 * states a code (a fuzz case's outcome states only a name and a message).
 */
function sameError(recorded: Json, again: Json): boolean {
    const facts = (j: Json): {[key: string]: Json} =>
        j !== null && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const a = facts(recorded);
    const b = facts(again);
    return a.name === b.name && a.message === b.message && (a.code === undefined || a.code === b.code);
}
