/**
 * The run recorder (Hence DEC-405): one run's record, format `hence.adorn-record/0`.
 *
 * A record is JSON Lines, one entry per line, each `{seq, kind, ...}`; `seq` counts from 0 with no gap. The first entry
 * is the `header`, the second `absent`, the last `summary`. There is no wall time and no duration anywhere in it.
 *
 * | kind | holds |
 * | --- | --- |
 * | `header` | `schema`, the caller's `build` identity and other header fields, and the bag manifest (`bags`) |
 * | `absent` | `notOffered`: the nondeterminism sources no bag offers (`clock`, `randomness`, `environment`, `network`, `programs`) |
 * | `call` | a `contract()` call: `call` (its id), `parent` (the enclosing call's id or `null`), `step`, `args`, `contract` |
 * | `verdict` | one band evaluated: `band`, `clauses`, `held`, and `failed` (value-free facts) or `uses` (effects) |
 * | `effect.refused` / `effect.softened` | an effects violation where the guard met it, refused or let through |
 * | `return` / `throw` | the call's one terminal outcome after its last band: `value` or `error` |
 * | `input` / `output` | a world use of a file the bag's roles name as the run's input or output (as `world.*`) |
 * | `world.read` / `world.write` | one capability use: `bag`, `world`, `op`, the `path` or `place`, what was read or written, or `error` |
 * | `world.probe` | `exists`, `locate` or `locateEntry` and its `answer`; `origin` is `guard` (the frame's own probe, with `for`, the operation judged) or `program` |
 * | `summary` | `exitCode`, `counts` by kind, `complete`, and `error` when the run ended by a throw |
 *
 * Every entry after `absent` carries `call`: the call that was current when it was made, or `null` (the bootstrap).
 *
 * Format `/1` (Hence DEC-411) differs from `/0` in two places:
 * - a `call` carries `contract`, `sha256:` over the canonical JSON of the step's `contractSnapshot`, or `null`
 *   when the seam did not say which contract the call ran under. A replay compares it (`DifferentContract`).
 * - `absent` names its list `notOffered`: it says which sources no bag offers, which is all a recorder can know.
 *   Whether the code reached one some other way (a global clock, `Math.random`, `process.env`) is not in it: that is
 *   the static check's, which a trusted runner states in the header.
 *
 * Format `/2` (DEC-170; Hence DEC-530) adds what an out-of-process verifier needs to judge a call again from the record
 * alone (Hence GAP-480):
 * - a `throw` after the result was handed to the bands carries `judged`: the result as they were given it, so `returns`
 *   and `ensures` of a call a band made throw are judged again, not left unknown;
 * - a use asked for through an asynchronous member (`read`, `write`, `remove`) carries `pending` (an id unique in the
 *   record), and a `world.done` entry with that id says when it finished, so a use left unfinished when its call
 *   settled is seen;
 * - a `files` use made by a bag that is the world itself says where it was (`place`, as the frame names a place; or
 *   `outside: true` beyond the bag's root) and, for a write with no mode, whether the file was there (`existed`), so the
 *   effects band is judged without a guard probe;
 * - `verified`: one entry per call, written by a verifier in another process after the run (its verdicts, and the faults
 *   it found in the child's claims). The recorder never makes one; the runner adds them. A reader takes verdicts from
 *   them, never from `verdict` entries, which are the child's claims.
 * A `/1` record is refused, as `/0` is: record the run again.
 */

import {AsyncLocalStorage} from 'async_hooks';
import * as crypto from 'crypto';
import {contractSnapshot} from '../../introspection';
import type {BandOutcome, CallOutcome, CallRecorder, RecordedEffect} from '../../observe';
import {canonical, encode, encodeError, fingerprint, type Json} from './encode';

/** The earlier formats, read as not a record of this version (Hence DEC-411; DEC-170). */
const RECORD_SCHEMA_0 = 'hence.adorn-record/0';
const RECORD_SCHEMA_1 = 'hence.adorn-record/1';

const digests = new WeakMap<object, string>();

/**
 * The identity of the contract a `contract()` function enforces (Hence DEC-411): `sha256:` over the canonical JSON of
 * its `contractSnapshot`. A clause given as a closure is in the snapshot only as being one (with its id and
 * description), so two closures that differ in what they check have one identity. `null` when there is no function,
 * or it has no contract the snapshot can read.
 */
export function contractDigest(fn: unknown): string | null {
    if (typeof fn !== 'function') return null;
    const known = digests.get(fn);
    if (known !== undefined) return known;
    let digest: string;
    try {
        digest = `sha256:${sha256(canonical(JSON.parse(JSON.stringify(contractSnapshot(fn)))))}`;
    } catch {
        return null;
    }
    digests.set(fn, digest);
    return digest;
}

/**
 * The faults a recorder states when a value changed while a call's bands were checking it (DEC-163): the record would
 * otherwise carry arguments the body did not run on, or a result its bands did not judge.
 */
export const changedArgs = (call: number): string =>
    `call ${call}'s arguments changed after its call entry recorded them and before its body ran (a clause or a capture wrote them)`;
export const changedResult = (call: number): string =>
    `call ${call}'s result changed after its bands began checking it (a clause wrote it), so the record's return is not the value they judged`;

/**
 * Why a band's verdict is only partly established (DEC-166, Hence REVIEW-46 finding 3), or `undefined`: the band
 * judged a value part of which no fingerprint reads (a proxy, an accessor, a function, a class instance), so a clause
 * could have changed that part unseen, and the record could not show what was judged. The params and requires bands
 * judge the arguments; the returns and ensures bands judge the result, and the arguments (an `ensures` clause is
 * handed both). A verdict so marked is written with `partly`, never as plainly held.
 */
export function partlyJudged(
    band: string,
    blind: {readonly args?: string; readonly result?: string},
): string | undefined {
    const args = blind.args !== undefined ? `the arguments hold ${blind.args}` : undefined;
    if (band === 'params' || band === 'requires') return args;
    if (band === 'returns' || band === 'ensures')
        return blind.result !== undefined ? `the result holds ${blind.result}` : args;
    return undefined;
}

/** The record format's name. */
export const RECORD_SCHEMA = 'hence.adorn-record/2';

/** The nondeterminism sources whose absence a record states. */
export const NONDETERMINISM_SOURCES = ['clock', 'randomness', 'environment', 'network', 'programs'] as const;

/** Every kind of entry. */
export const ENTRY_KINDS = [
    'header',
    'absent',
    'call',
    'verdict',
    'effect.refused',
    'effect.softened',
    'return',
    'throw',
    'input',
    'output',
    'world.read',
    'world.write',
    'world.probe',
    'world.done',
    'verified',
    'summary',
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

/** One entry of a record. */
export interface RecordEntry {
    seq: number;
    kind: EntryKind;
    call?: number | null;
    [field: string]: unknown;
}

/** A bag as the header lists it. */
export interface BagManifest {
    readonly id: string;
    /** The members it offers, sorted. */
    readonly members: ReadonlyArray<string>;
    /** Where its files world is rooted, as the bootstrap gave it; absent when it has no files member. */
    readonly root?: string;
    /** Paths whose uses are the run's `input` or `output`. */
    readonly roles?: Readonly<Record<string, 'input' | 'output'>>;
    /** The kind of random source its randomness member is, when it has one. */
    readonly randomness?: 'seeded' | 'cryptographic';
    /** Whether its environment member's names ignore case, when it states it. */
    readonly namesIgnoreCase?: boolean;
}

/** What a record is made with. */
export interface RecorderOptions {
    /** The caller's identity of the code run (hashes, entry, export); a replay checks it unless told the build changed. */
    readonly build?: Json;
    /** Other header fields (conventions hash, Adorn commit, lockfile hash, Node version, policy). */
    readonly header?: {readonly [key: string]: Json};
    /** Told of each entry as it is made (a replay matches calls with it). */
    readonly onEntry?: (entry: RecordEntry) => void;
}

/** A recorder: the core's {@link CallRecorder}, plus what the recording bag and the bootstrap use. */
export interface Recorder extends CallRecorder {
    /** The current call's id, or `null` outside every recorded call. */
    current(): number | null;
    /** Add a world entry, owned by the current call. Returns it, so an async use can complete it when it settles. */
    world(kind: EntryKind, fields: Record<string, unknown>): RecordEntry;
    /**
     * Add an entry made in another process (Hence DEC-410): `call`, `verdict`, `effect.*`, `return` or `throw`, with its
     * fields as that process encoded them (`call` included). The framing kinds are refused: only {@link finish} makes them.
     */
    append(kind: EntryKind, fields: Record<string, unknown>): RecordEntry;
    /** Register a bag the recording bag made, for the manifest and for `$bag` references. */
    registerBag(bag: object, manifest: BagManifest): void;
    /** The id given to `bag`, if this recorder made it. */
    bagId(bag: object): string | undefined;
    /** Note a fault of the recorder itself: the record is then not complete. */
    fault(why: string): void;
    /** The finished record: header, absent, every entry, summary. Call once. */
    finish(end: {readonly exitCode: number; readonly error?: unknown}): RecordEntry[];
}

/** SHA-256 of a text's UTF-8 bytes, lower-case hex. */
export function sha256(text: string): string {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Make a recorder. Install it with `setCallRecorder` from `adorn/observe` for `contract()` calls to reach it. */
export function createRecorder(options: RecorderOptions = {}): Recorder {
    const store = new AsyncLocalStorage<number>();
    const entries: RecordEntry[] = [];
    const bags: BagManifest[] = [];
    const bagIds = new WeakMap<object, string>();
    const faults: string[] = [];
    let finished = false;
    const add = (kind: EntryKind, fields: Record<string, unknown>): RecordEntry => {
        const entry = {seq: -1, kind, ...fields} as RecordEntry;
        if (finished) {
            faults.push(`an entry (${kind}) came after the record was finished`);
            return entry;
        }
        entries.push(entry);
        options.onEntry?.(entry);
        return entry;
    };
    const current = (): number | null => store.getStore() ?? null;
    const snapshot = (value: unknown): Json => encode(value, b => bagIds.get(b));
    // What each open call's entry said of its arguments, and the result as the post bands were given it (DEC-163),
    // as fingerprints, wider than a snapshot (DEC-166); and what of each the fingerprint could not read.
    const fingerprintOf = (value: unknown) => fingerprint(value, b => bagIds.get(b));
    const entered = new Map<number, string>();
    const judged = new Map<number, string>();
    // The result as the post bands were given it, encoded then (DEC-170): a `throw` after them carries it.
    const judgedValues = new Map<number, Json>();
    const blinds = new Map<number, {args?: string; result?: string}>();
    const settled = new Set<number>();
    return {
        enter(call) {
            const args = snapshot(call.args);
            const print = fingerprintOf(call.args);
            entered.set(call.callId, print.text);
            if (print.blind !== undefined) blinds.set(call.callId, {args: print.blind});
            add('call', {
                call: call.callId,
                parent: current(),
                step: call.name,
                args,
                contract: contractDigest(call.contract),
            });
        },
        within(callId, run) {
            return store.run(callId, run);
        },
        band(callId, outcome: BandOutcome) {
            const partly = partlyJudged(outcome.band, blinds.get(callId) ?? {});
            add('verdict', {
                call: callId,
                band: outcome.band,
                clauses: outcome.clauses,
                held: outcome.held,
                ...(outcome.uses !== undefined ? {uses: outcome.uses} : {}),
                ...(outcome.failed ? {failed: JSON.parse(JSON.stringify(outcome.failed)) as Json} : {}),
                ...(partly !== undefined ? {partly} : {}),
            });
        },
        effect(callId, effect: RecordedEffect) {
            add(effect.refused ? 'effect.refused' : 'effect.softened', {
                call: callId,
                world: effect.use.world,
                access: effect.use.access,
                place: effect.use.place ?? null,
                operation: effect.use.operation,
                reason: effect.reason,
            });
        },
        checking(callId, what, value) {
            const print = fingerprintOf(value);
            const now = print.text;
            if (what === 'result') {
                judged.set(callId, now);
                judgedValues.set(callId, snapshot(value));
                if (print.blind !== undefined)
                    blinds.set(callId, {...blinds.get(callId), result: print.blind});
                return;
            }
            if (entered.has(callId) && entered.get(callId) !== now) faults.push(changedArgs(callId));
        },
        settle(callId, outcome: CallOutcome) {
            // A call ends once (DEC-165): a second outcome is a fault, and its entry is not taken.
            if (settled.has(callId)) {
                faults.push(`call ${callId} settled a second time`);
                return;
            }
            settled.add(callId);
            entered.delete(callId);
            blinds.delete(callId);
            const before = judged.get(callId);
            const judgedValue = judgedValues.get(callId);
            judged.delete(callId);
            judgedValues.delete(callId);
            if (outcome.outcome === 'returned') {
                const value = snapshot(outcome.value);
                if (before !== undefined && before !== fingerprintOf(outcome.value).text)
                    faults.push(changedResult(callId));
                add('return', {call: callId, value});
            } else
                add('throw', {
                    call: callId,
                    error: encodeError(outcome.error),
                    ...(judgedValue !== undefined ? {judged: judgedValue} : {}),
                });
        },
        current,
        world(kind, fields) {
            return add(kind, {call: current(), ...fields});
        },
        append(kind, fields) {
            if (
                kind === 'header' ||
                kind === 'absent' ||
                kind === 'summary' ||
                kind === 'verified' ||
                !ENTRY_KINDS.includes(kind)
            )
                throw new TypeError(`record: an entry of kind ${String(kind)} cannot be appended`);
            return add(kind, {...fields});
        },
        registerBag(bag, manifest) {
            if (bags.some(b => b.id === manifest.id))
                throw new TypeError(`record: two bags are named '${manifest.id}'`);
            bags.push(manifest);
            bagIds.set(bag, manifest.id);
        },
        bagId: bag => bagIds.get(bag),
        fault(why) {
            faults.push(why);
        },
        finish(end) {
            if (finished) throw new Error('record: finish() was called twice');
            const offered = new Set(bags.flatMap(b => b.members));
            const header: RecordEntry = {
                seq: 0,
                kind: 'header',
                schema: RECORD_SCHEMA,
                ...(options.header ?? {}),
                build: options.build ?? null,
                bags: bags.map(b => ({...b})),
            };
            const absent: RecordEntry = {
                seq: 1,
                kind: 'absent',
                notOffered: NONDETERMINISM_SOURCES.filter(s => !offered.has(s)),
            };
            finished = true;
            const all = [header, absent, ...entries];
            all.forEach((e, i) => (e.seq = i));
            const counts: Record<string, number> = {};
            for (const e of all) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
            counts.summary = 1;
            all.push({
                seq: all.length,
                kind: 'summary',
                exitCode: end.exitCode,
                counts,
                complete: faults.length === 0,
                ...(faults.length ? {faults: [...faults]} : {}),
                ...(end.error !== undefined ? {error: encodeError(end.error)} : {}),
            });
            return all;
        },
    };
}

/** The record as JSON Lines text. */
export function serialiseRecord(entries: ReadonlyArray<RecordEntry>): string {
    return entries.map(e => JSON.stringify(e)).join('\n') + '\n';
}

/** A record that is not one: bad framing, a missing header or summary, counts that disagree, or an incomplete trace. */
export class RecordInvalid extends Error {
    constructor(why: string) {
        super(`record: ${why}`);
        this.name = 'RecordInvalid';
    }
}

/**
 * Read a record and check its framing (Hence DEC-406): every line JSON, `seq` from 0 with no gap, the header first with
 * this schema, `absent` second, the summary last with counts that match and `complete: true`. A truncated or
 * incomplete record is refused here; it is never a program divergence.
 */
export function readRecord(text: string): RecordEntry[] {
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    const entries = lines.map((line, i) => {
        try {
            return JSON.parse(line) as RecordEntry;
        } catch {
            throw new RecordInvalid(`line ${i + 1} is not JSON`);
        }
    });
    if (entries.length < 3) throw new RecordInvalid('fewer than three entries (header, absent, summary)');
    entries.forEach((e, i) => {
        if (!e || typeof e !== 'object' || e.seq !== i)
            throw new RecordInvalid(`entry ${i} has seq ${String(e?.seq)}, not ${i}`);
        if (!(ENTRY_KINDS as ReadonlyArray<string>).includes(e.kind))
            throw new RecordInvalid(`entry ${i} has the unknown kind ${JSON.stringify(e.kind)}`);
    });
    const header = entries[0];
    if (header.kind === 'header' && header.schema === RECORD_SCHEMA_0)
        throw new RecordInvalid(
            `the record is ${RECORD_SCHEMA_0}, made before a call carried its step's contract; record the run again for ${RECORD_SCHEMA}`,
        );
    if (header.kind === 'header' && header.schema === RECORD_SCHEMA_1)
        throw new RecordInvalid(
            `the record is ${RECORD_SCHEMA_1}, made before a record said what a verifier needs to judge a call again; record the run again for ${RECORD_SCHEMA}`,
        );
    if (header.kind !== 'header' || header.schema !== RECORD_SCHEMA)
        throw new RecordInvalid(`the first entry is not a ${RECORD_SCHEMA} header`);
    if (entries[1].kind !== 'absent') throw new RecordInvalid('the second entry is not absent');
    const summary = entries[entries.length - 1];
    if (summary.kind !== 'summary')
        throw new RecordInvalid('the last entry is not a summary: the record is truncated');
    const counts: Record<string, number> = {};
    for (const e of entries) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    if (canonical(counts) !== canonical(summary.counts))
        throw new RecordInvalid('the summary counts disagree with the entries');
    if (summary.complete !== true) throw new RecordInvalid('the summary says the record is not complete');
    return entries;
}
