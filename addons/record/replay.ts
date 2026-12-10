/**
 * The replayer (Hence DEC-406): run code again against a record, serving what the world answered from the record, and
 * compare every new entry with its recorded counterpart.
 *
 * ## Serving
 *
 * Each bag the record's header lists is rebuilt as a replaying bag: a recording bag over a bag that performs nothing
 * and answers from the record. A use is served from the recorded use at the same site: the same owner call (matched as
 * below), bag, world, operation and probe origin, and the same occurrence among those. Reads, probes, clock and random
 * draws, environment reads and recorded errors (a write's failure included) are given back as recorded; no write is
 * performed. A use whose site has nothing recorded, or whose path or place differs from the recorded one, cannot be
 * served: an answer for another request would be invented. The run is then stopped there (every later use is refused
 * too) and what it did not reach is reported unexamined, never missing.
 *
 * ## Matching
 *
 * A call is matched under its matched parent, by its step's name; among siblings of the same name, in order. The raw
 * call id is never compared. Every other entry is matched by its site: its owner call (or the bootstrap), its kind of
 * site, and its occurrence there.
 *
 * ## Divergence classes
 *
 * - `ExtraRequest`: a new entry with no recorded counterpart (a call, a use, a verdict).
 * - `MissingRequest`: a recorded entry the run did not reach before it ended (or, when it stopped, before its last
 *   matched entry).
 * - `DifferentRequest`: the same site, a different request: a call's arguments, a use's path or place.
 * - `DifferentEffect`: the same site and request, a different outcome: bytes written, an output, a result or error,
 *   a band's verdict, an effects violation, the exit code.
 * - `DifferentContract` (Hence DEC-411): a matched call whose step ran under another contract than the recorded one:
 *   its `contractSnapshot` differs (a widened `effects` declaration, a clause removed or changed). A closure clause is
 *   compared only as being one, so two closures that check different things are not told apart.
 * - `Order`: a matched entry that comes before one matched earlier in the record.
 * - `RecordGap`: a use the record has nothing to serve for.
 *
 * Strict mode (the default) reports the first divergence only; lenient reports all. Neither invents an answer to go on.
 * The header, `absent` and the summary's counts are not compared; the build identity is checked before the run unless
 * the caller says the build changed.
 */

import type {
    Capabilities,
    ClockCapability,
    EnvironmentCapability,
    FilesCapability,
    ObservabilityCapability,
    RandomnessCapability,
} from '../../index';
import {capabilities} from '../../index';
import {getCallRecorder, setCallRecorder} from '../../observe';
import {recordingCapabilities} from './bag';
import {canonical, decode, freezeMembers, holdsOpaque, type Json} from './encode';
import {probingNow} from './probing';
import {
    createRecorder,
    readRecord,
    serialiseRecord,
    type BagManifest,
    type Recorder,
    type RecordEntry,
} from './recorder';

export type DivergenceClass =
    | 'ExtraRequest'
    | 'MissingRequest'
    | 'DifferentRequest'
    | 'DifferentEffect'
    | 'DifferentContract'
    | 'Order'
    | 'RecordGap';

/** One divergence: its class, the entries involved (by `seq`), and what differed, in words. */
export interface Divergence {
    readonly class: DivergenceClass;
    readonly kind: string;
    readonly recordedSeq?: number;
    readonly replayedSeq?: number;
    readonly detail: string;
}

/**
 * A matched entry found equal whose snapshots hold a class instance (Hence DEC-411): its private fields and what its
 * inherited accessors answer are not in a snapshot, so the two may differ there unseen.
 */
export interface PartlyCompared {
    readonly kind: string;
    readonly recordedSeq: number;
    readonly replayedSeq: number;
}

/** What a replay found. */
export interface ReplayResult {
    /** Entries matched and found equal only as far as their snapshots go (Hence DEC-411). */
    readonly partlyCompared: ReadonlyArray<PartlyCompared>;
    readonly mode: 'strict' | 'lenient';
    readonly divergences: ReadonlyArray<Divergence>;
    /** Recorded entries matched with a new one. */
    readonly matched: number;
    /** Uses served from the record. */
    readonly served: number;
    /** Recorded entries the run did not reach because it was stopped. */
    readonly unexamined: number;
    /** Why the run was stopped, when it was. */
    readonly stopped?: string;
    readonly buildChecked: boolean;
    readonly exitCode: {readonly recorded: unknown; readonly replayed: number};
    /** The new run's own record. */
    readonly record: ReadonlyArray<RecordEntry>;
}

/** A replay refused before running: the build differs, or the record is not one. */
export class ReplayRefused extends Error {
    constructor(why: string) {
        super(`replay: ${why}`);
        this.name = 'ReplayRefused';
    }
}

/** The error a replaying bag throws when a use cannot be served. */
export class ReplayStopped extends Error {
    constructor(why: string) {
        super(`replay stopped: ${why}`);
        this.name = 'ReplayStopped';
    }
}

// A `world.done` (when an asynchronous use finished) and a `verified` (a verifier's verdicts, added after the run) are
// not compared (DEC-170): the first is the order of the code's own promise bookkeeping, the second is not the run's.
const COMPARED_OUT = new Set(['header', 'absent', 'summary', 'world.done', 'verified']);
const WORLD_KINDS = new Set(['input', 'output', 'world.read', 'world.write', 'world.probe']);

/** Matches a new run's calls with a record's, under matched parents, by step name, siblings in order. */
export class CallMatcher {
    private readonly children = new Map<string, RecordEntry[]>();
    private readonly taken = new Set<number>();
    private readonly map = new Map<number, number>();

    constructor(recorded: ReadonlyArray<RecordEntry>) {
        for (const e of recorded) {
            if (e.kind !== 'call') continue;
            const key = String(e.parent ?? 'root');
            const list = this.children.get(key) ?? [];
            list.push(e);
            this.children.set(key, list);
        }
    }

    /** Match a new `call` entry; returns the recorded call's id, or `undefined`. */
    add(entry: RecordEntry): number | undefined {
        const parent =
            entry.parent === null || entry.parent === undefined
                ? 'root'
                : this.map.get(entry.parent as number);
        if (parent === undefined) return undefined;
        const found = (this.children.get(String(parent)) ?? []).find(
            c => c.step === entry.step && !this.taken.has(c.call as number),
        );
        if (!found) return undefined;
        this.taken.add(found.call as number);
        this.map.set(entry.call as number, found.call as number);
        return found.call as number;
    }

    /** The recorded owner of a new entry's call: `'root'` for the bootstrap, `undefined` for an unmatched call. */
    owner(call: unknown): string | undefined {
        if (call === null || call === undefined) return 'root';
        const old = this.map.get(call as number);
        return old === undefined ? undefined : String(old);
    }
}

/** The site of a world use, without its occurrence. */
function worldSite(owner: string, e: {readonly [field: string]: unknown}): string {
    return `world|${owner}|${String(e.bag)}|${String(e.world)}|${String(e.op)}|${String(e.origin ?? '')}`;
}

/** Where a use was requested: its path, or its place. */
const requestOf = (e: RecordEntry): string => String(e.path ?? e.place ?? '');

class ReplaySession {
    readonly matcher: CallMatcher;
    private readonly sites = new Map<string, RecordEntry[]>();
    private readonly used = new Map<string, number>();
    served = 0;
    stopped?: string;

    constructor(recorded: ReadonlyArray<RecordEntry>) {
        this.matcher = new CallMatcher(recorded);
        for (const e of recorded) {
            if (!WORLD_KINDS.has(e.kind)) continue;
            const site = worldSite(String(e.call ?? 'root'), e);
            const list = this.sites.get(site) ?? [];
            list.push(e);
            this.sites.set(site, list);
        }
    }

    private stop(why: string): never {
        this.stopped = why;
        throw new ReplayStopped(why);
    }

    serve(
        owner: number | null,
        use: {bag: string; world: string; op: string; origin?: string; request: string},
    ): RecordEntry {
        if (this.stopped) throw new ReplayStopped(this.stopped);
        const old = this.matcher.owner(owner);
        if (old === undefined)
            this.stop(
                `${use.bag}.${use.world}.${use.op} ${use.request} was asked for by a call with no recorded counterpart`,
            );
        const site = worldSite(old, use);
        const n = this.used.get(site) ?? 0;
        this.used.set(site, n + 1);
        const entry = this.sites.get(site)?.[n];
        if (!entry)
            this.stop(
                `nothing is recorded to serve ${use.bag}.${use.world}.${use.op} ${use.request} (use ${n + 1} at that site)`,
            );
        if (requestOf(entry) !== use.request) {
            this.stop(
                `${use.bag}.${use.world}.${use.op} asked for ${JSON.stringify(use.request)} where the record asked for ` +
                    `${JSON.stringify(requestOf(entry))}; the recorded answer is not served for another request`,
            );
        }
        this.served++;
        return entry;
    }
}

/** The recorded error, rebuilt to be thrown again. */
function rethrown(error: unknown): Error {
    const e = (error ?? {}) as {name?: string; message?: string; code?: string | number};
    return Object.assign(new Error(e.message ?? 'recorded error'), {
        name: e.name ?? 'Error',
        ...(e.code !== undefined ? {code: e.code} : {}),
    });
}

/** A bag that performs nothing and answers every use from the record. */
function servingBag(manifest: BagManifest, session: ReplaySession, owner: () => number | null): Capabilities {
    const bag = manifest.id;
    const ask = (world: string, op: string, request: string, origin?: string) =>
        session.serve(owner(), {bag, world, op, request, ...(origin ? {origin} : {})});
    const answer = (e: RecordEntry, field: 'text' | 'answer' | 'value'): unknown => {
        if (e.error !== undefined) throw rethrown(e.error);
        return field === 'text' ? e.text : decode(e[field] as Json);
    };
    const done = (e: RecordEntry): void => {
        if (e.error !== undefined) throw rethrown(e.error);
    };
    const later = <T>(run: () => T): Promise<T> => {
        try {
            return Promise.resolve(run());
        } catch (error) {
            return Promise.reject(error);
        }
    };
    const origin = (): string => (probingNow() ? 'guard' : 'program');
    const out: Record<string, unknown> = {};
    for (const member of manifest.members) {
        switch (member) {
            case 'files':
                out.files = {
                    locate: p => answer(ask('files', 'locate', p, origin()), 'answer') as string | undefined,
                    locateEntry: p =>
                        answer(ask('files', 'locateEntry', p, origin()), 'answer') as string | undefined,
                    exists: p => answer(ask('files', 'exists', p, origin()), 'answer') as boolean,
                    read: p => later(() => answer(ask('files', 'read', p), 'text') as string),
                    readSync: p => answer(ask('files', 'read', p), 'text') as string,
                    write: p => later(() => done(ask('files', 'write', p))),
                    writeSync: p => done(ask('files', 'write', p)),
                    remove: p => later(() => done(ask('files', 'remove', p))),
                    removeSync: p => done(ask('files', 'remove', p)),
                } satisfies FilesCapability;
                break;
            case 'clock':
                out.clock = {
                    now: () => answer(ask('clock', 'now', 'wall'), 'value') as number,
                    monotonic: () => answer(ask('clock', 'monotonic', 'monotonic'), 'value') as number,
                } satisfies ClockCapability;
                break;
            case 'randomness': {
                const source = manifest.randomness;
                if (source !== 'seeded' && source !== 'cryptographic')
                    throw new ReplayRefused(
                        `the bag ${bag} has randomness but the header does not say which source`,
                    );
                out.randomness = {
                    source,
                    next: () => answer(ask('randomness', 'next', source), 'value') as number,
                } satisfies RandomnessCapability;
                break;
            }
            case 'environment':
                out.environment = {
                    ...(manifest.namesIgnoreCase !== undefined
                        ? {namesIgnoreCase: manifest.namesIgnoreCase}
                        : {}),
                    get: name => answer(ask('environment', 'get', name), 'value') as string | undefined,
                    set: name => done(ask('environment', 'set', name)),
                } satisfies EnvironmentCapability;
                break;
            case 'observability':
                out.observability = {
                    write: channel => done(ask('observability', 'write', channel)),
                } satisfies ObservabilityCapability;
                break;
            default:
                throw new ReplayRefused(
                    `the bag ${bag} lists the member ${member}, which no recording bag records`,
                );
        }
    }
    return capabilities(freezeMembers(out) as Capabilities); // members frozen too (DEC-161)
}

/** The fields of an entry its payload is compared on, by kind. */
function payload(e: RecordEntry): {request: string; outcome: string} {
    switch (e.kind) {
        case 'call':
            return {request: canonical(e.args), outcome: ''};
        case 'return':
        case 'throw':
            return {
                request: '',
                // DEC-182: whether the caller was handed a refusal in place of the outcome is compared too.
                outcome: canonical({
                    kind: e.kind,
                    value: e.value ?? null,
                    error: e.error ?? null,
                    ...(e.refused !== undefined ? {refused: e.refused} : {}),
                }),
            };
        case 'verdict':
            return {
                request: '',
                outcome: canonical({
                    held: e.held,
                    clauses: e.clauses,
                    uses: e.uses ?? null,
                    failed: e.failed ?? null,
                }),
            };
        case 'effect.refused':
        case 'effect.softened':
            return {
                request: '',
                outcome: canonical({
                    kind: e.kind,
                    world: e.world,
                    access: e.access,
                    place: e.place,
                    op: e.operation,
                    why: e.reason,
                }),
            };
        default:
            return {
                request: canonical({kind: e.kind, request: requestOf(e), mode: e.mode ?? null}),
                outcome: canonical({
                    text: e.text ?? null,
                    sha256: e.sha256 ?? null,
                    answer: e.answer ?? null,
                    value: e.value ?? null,
                    error: e.error ?? null,
                }),
            };
    }
}

/** An entry's site in the record's terms, without its occurrence; `undefined` when its call has no counterpart. */
function siteOf(e: RecordEntry, owner: (call: unknown) => string | undefined): string | undefined {
    if (WORLD_KINDS.has(e.kind)) {
        const o = owner(e.call);
        return o === undefined ? undefined : worldSite(o, e);
    }
    const o = owner(e.call);
    if (o === undefined || o === 'root') return undefined;
    switch (e.kind) {
        case 'call':
            return `call|${o}`;
        case 'return':
        case 'throw':
            return `end|${o}`;
        case 'verdict':
            return `verdict|${o}|${String(e.band)}`;
        default:
            return `effect|${o}`;
    }
}

/**
 * Compare a new run's entries with a record's (Hence DEC-406). `stoppedWhy` says the new run was stopped by its
 * replaying bags; entries after the first refused use are then not compared.
 */
export function compareRecords(
    recorded: ReadonlyArray<RecordEntry>,
    replayed: ReadonlyArray<RecordEntry>,
    options: {readonly mode?: 'strict' | 'lenient'; readonly stopped?: string} = {},
): {divergences: Divergence[]; matched: number; unexamined: number; partlyCompared: PartlyCompared[]} {
    const mode = options.mode ?? 'strict';
    const matcher = new CallMatcher(recorded);
    for (const e of replayed) if (e.kind === 'call') matcher.add(e);

    const bySite = new Map<string, RecordEntry>();
    const counted = new Map<string, number>();
    const occurrence = (base: string): string => {
        const n = counted.get(base) ?? 0;
        counted.set(base, n + 1);
        return `${base}#${n}`;
    };
    const comparable = recorded.filter(e => !COMPARED_OUT.has(e.kind));
    for (const e of comparable) {
        const base = siteOf(e, c => (c === null || c === undefined ? 'root' : String(c)));
        if (base !== undefined) bySite.set(occurrence(base), e);
    }
    counted.clear();

    const divergences: Divergence[] = [];
    const partly: PartlyCompared[] = [];
    const matched = new Set<RecordEntry>();
    let latest = -1;
    let stopAt: RecordEntry | undefined;
    for (const e of replayed) {
        if (COMPARED_OUT.has(e.kind)) continue;
        if (stopAt) break;
        const stoppedHere =
            options.stopped !== undefined &&
            (e.error as {name?: string} | undefined)?.name === 'ReplayStopped';
        const base = siteOf(e, c => matcher.owner(c));
        const twin = base === undefined ? undefined : bySite.get(occurrence(base));
        if (stoppedHere) stopAt = e;
        if (!twin || matched.has(twin)) {
            divergences.push({
                class: stoppedHere ? 'RecordGap' : 'ExtraRequest',
                kind: e.kind,
                replayedSeq: e.seq,
                detail: stoppedHere
                    ? options.stopped!
                    : `${describe(e)} has no recorded counterpart${base === undefined ? ' (its call is unmatched)' : ''}`,
            });
            continue;
        }
        matched.add(twin);
        if (twin.seq < latest) {
            divergences.push({
                class: 'Order',
                kind: e.kind,
                recordedSeq: twin.seq,
                replayedSeq: e.seq,
                detail: `${describe(e)} came after an entry the record has after it`,
            });
        } else latest = twin.seq;
        const a = payload(twin);
        const b = payload(e);
        if (e.kind === 'call' && canonical(twin.contract ?? null) !== canonical(e.contract ?? null)) {
            divergences.push({
                class: 'DifferentContract',
                kind: e.kind,
                recordedSeq: twin.seq,
                replayedSeq: e.seq,
                detail: `${describe(e)} ran under another contract: recorded ${String(twin.contract ?? null)}, now ${String(e.contract ?? null)}`,
            });
        }
        // A verdict marked `partly` (DEC-166) judged a value part of which no fingerprint reads: matched, not established.
        const marked = (x: RecordEntry): boolean => x.kind === 'verdict' && x.partly !== undefined;
        if (
            a.request === b.request &&
            a.outcome === b.outcome &&
            (holdsOpaque(twin) || holdsOpaque(e) || marked(twin) || marked(e))
        )
            partly.push({kind: e.kind, recordedSeq: twin.seq, replayedSeq: e.seq});
        if (a.request !== b.request) {
            divergences.push({
                class: 'DifferentRequest',
                kind: e.kind,
                recordedSeq: twin.seq,
                replayedSeq: e.seq,
                detail: `${describe(e)}: recorded ${a.request}, now ${b.request}`,
            });
        } else if (!stoppedHere && a.outcome !== b.outcome) {
            divergences.push({
                class: 'DifferentEffect',
                kind: e.kind,
                recordedSeq: twin.seq,
                replayedSeq: e.seq,
                detail: `${describe(e)}: recorded ${a.outcome}, now ${b.outcome}`,
            });
        }
    }

    let unexamined = 0;
    for (const e of comparable) {
        if (matched.has(e)) continue;
        if (stopAt && e.seq > latest) {
            unexamined++;
            continue;
        }
        divergences.push({
            class: 'MissingRequest',
            kind: e.kind,
            recordedSeq: e.seq,
            detail: `${describe(e)} was not reached`,
        });
    }
    if (!stopAt) {
        const was = recorded[recorded.length - 1]?.exitCode;
        const now = replayed[replayed.length - 1]?.exitCode;
        if (was !== now) {
            divergences.push({
                class: 'DifferentEffect',
                kind: 'summary',
                recordedSeq: recorded.length - 1,
                replayedSeq: replayed.length - 1,
                detail: `the run exited ${String(now)}; the record exited ${String(was)}`,
            });
        }
    }
    const position = (d: Divergence): number => d.replayedSeq ?? Number.MAX_SAFE_INTEGER;
    divergences.sort((x, y) => position(x) - position(y) || (x.recordedSeq ?? 0) - (y.recordedSeq ?? 0));
    return {
        divergences: mode === 'strict' ? divergences.slice(0, 1) : divergences,
        matched: matched.size,
        unexamined,
        partlyCompared: partly,
    };
}

function describe(e: RecordEntry): string {
    if (WORLD_KINDS.has(e.kind))
        return `${e.kind} ${String(e.bag)}.${String(e.world)}.${String(e.op)} ${requestOf(e)}`;
    if (e.kind === 'call') return `call of ${String(e.step)}`;
    if (e.kind === 'verdict') return `verdict of the ${String(e.band)} band`;
    return e.kind;
}

/** What to replay, and how. */
export interface ReplayOptions {
    /** The record: its JSON Lines text, or its entries (checked as if read). */
    readonly record: string | ReadonlyArray<RecordEntry>;
    /** Run the code with the replaying bags (by id); its result is the exit code (`undefined` is 0; a throw is 1). */
    readonly run: (bags: Readonly<Record<string, Capabilities>>) => unknown;
    readonly mode?: 'strict' | 'lenient';
    /** The identity of the code being replayed, compared with the header's `build` unless `changedBuild`. */
    readonly build?: Json;
    /** Say the build changed (a planted change): the identity is not compared. */
    readonly changedBuild?: boolean;
}

/** A replay, started: the replaying bags, the recorder of the new run, and how to finish it into a result. */
export interface StartedReplay {
    readonly bags: Readonly<Record<string, Capabilities>>;
    /** The new run's recorder: install it where the code runs, or answer a run in another process with `serveRemote`. */
    readonly recorder: Recorder;
    /** The bags the record's header lists, for a run in another process to build its own of. */
    readonly manifests: ReadonlyArray<BagManifest>;
    /** Compare the new run with the record (call once). */
    finish(end: {readonly exitCode: number; readonly error?: unknown}): ReplayResult;
}

/** Replay a record (Hence DEC-406). Installs its own run recorder for the run and restores the one before it. */
export async function replay(options: ReplayOptions): Promise<ReplayResult> {
    const started = startReplay(options);
    const before = getCallRecorder();
    setCallRecorder(started.recorder);
    let exitCode: number;
    let error: unknown;
    try {
        const result = await options.run(started.bags);
        exitCode = typeof result === 'number' ? result : 0;
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(before);
    }
    return started.finish({exitCode, ...(error !== undefined ? {error} : {})});
}

/**
 * Start a replay without running anything (Hence DEC-410): read and check the record, check the build, and make the
 * replaying bags and recorder. The caller runs the code, here or in another process.
 */
export function startReplay(options: Omit<ReplayOptions, 'run'>): StartedReplay {
    const recorded = readRecord(
        typeof options.record === 'string' ? options.record : serialiseRecord(options.record),
    );
    const header = recorded[0];
    let buildChecked = false;
    if (options.build !== undefined && !options.changedBuild) {
        if (canonical(header.build ?? null) !== canonical(options.build))
            throw new ReplayRefused(
                `the build differs from the record's (${canonical(header.build ?? null)})`,
            );
        buildChecked = true;
    }
    const session = new ReplaySession(recorded);
    const replaying = createRecorder({
        build: options.build ?? (header.build as Json) ?? null,
        onEntry: e => {
            if (e.kind === 'call') session.matcher.add(e);
        },
    });
    const bags: Record<string, Capabilities> = {};
    for (const manifest of (header.bags ?? []) as BagManifest[]) {
        const inner = servingBag(manifest, session, () => replaying.current());
        bags[manifest.id] = recordingCapabilities(inner, replaying, {
            bag: manifest.id,
            ...(manifest.root !== undefined ? {root: manifest.root} : {}),
            ...(manifest.roles ? {roles: manifest.roles} : {}),
        });
    }
    let finished = false;
    return {
        bags,
        recorder: replaying,
        manifests: (header.bags ?? []) as BagManifest[],
        finish(end) {
            if (finished) throw new Error('replay: finish() was called twice');
            finished = true;
            const record = replaying.finish(end);
            const mode = options.mode ?? 'strict';
            const compared = compareRecords(recorded, record, {
                mode,
                ...(session.stopped ? {stopped: session.stopped} : {}),
            });
            return {
                mode,
                divergences: compared.divergences,
                matched: compared.matched,
                served: session.served,
                unexamined: compared.unexamined,
                partlyCompared: compared.partlyCompared,
                ...(session.stopped ? {stopped: session.stopped} : {}),
                buildChecked,
                exitCode: {recorded: recorded[recorded.length - 1].exitCode, replayed: end.exitCode},
                record,
            };
        },
    };
}
