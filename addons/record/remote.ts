/**
 * A recorded run in another process (Hence DEC-410): the code runs in a child, and the trusted host keeps the record.
 *
 * ## Why
 *
 * In one process, nothing the bootstrap does is out of the code's reach: the code can write the record file before the
 * bootstrap does, or reach the installed recorder through adorn's process-global registry and add or hide entries
 * (Hence REVIEW-40 findings 1 and 2). So the code runs in a child process, and:
 * - **every world use crosses to the host**, which performs it on its own recording bags and records it there. What
 *   was read and written is the host's observation, not the child's word;
 * - **the record file is the host's**: the child has no bag that reaches it, and a runner gives the child no other
 *   way to write (Node's permission model, Hence DEC-412);
 * - **what `contract()` reports** (a call, each band's verdict, an effects violation, the outcome) is sent by the child,
 *   because that is where the contract runs. It is the child's claim. The child's bootstrap locks the recorder
 *   (`setCallRecorder(..., {lock: true})`), so code cannot remove or replace it, but code that reaches it can still
 *   call it: only a static check (`adorn/eslint` `no-escape-hatch`, which reports both the registry and the seam's
 *   imports) stands between such code and a forged verdict. A runner states that check's result in the header.
 *
 * ## The protocol
 *
 * Messages are JSON, in one ordered stream from the child to the host. `enter`, `band`, `effect` and `settle` carry the
 * recorder seam's reports, encoded in the child (a bag is named by its id); `changed` says a call's arguments or result
 * changed while its bands checked them (DEC-163), which the host makes a fault; `use` asks for one world use and waits for
 * its answer (`{ok: true, value}` with the value encoded, or `{ok: false, error}`); `end` says how the run ended. The
 * transport is the runner's: {@link RemoteChannel} on the child's side, {@link serveRemote}'s `handle` on the host's.
 * The host checks every message's shape, and a message it cannot take is a recorder fault, so the record is then not
 * complete rather than wrong.
 */

import {AsyncLocalStorage} from 'async_hooks';
import type {
    Capabilities,
    ClockCapability,
    EnvironmentCapability,
    FilesCapability,
    ObservabilityCapability,
    RandomnessCapability,
} from '../../index';
import {capabilities} from '../../index';
import type {BandOutcome, CallOutcome, CallRecorder, RecordedEffect} from '../../observe';
import {guardProbing} from '../../observe';
import {decode, encode, encodeError, fingerprint, freezeMembers, freezePlain, type Json} from './encode';
import {isolation} from './isolate';
import {answeringRemote} from './probing';
import {
    changedArgs,
    changedResult,
    contractDigest,
    partlyJudged,
    type BagManifest,
    type Recorder,
} from './recorder';

/** A world use asked for by the child. */
export interface RemoteUse {
    readonly t: 'use';
    /** The call current in the child when it asked, or `null`. */
    readonly call: number | null;
    /** The operation the child's guard was judging, when the use is its probe. */
    readonly for?: string;
    readonly bag: string;
    readonly world: string;
    readonly op: string;
    /** The path, channel or variable name, or the clock's or random source's place. */
    readonly at: string;
    /** What a write sends. */
    readonly data?: string;
    /** A file write's mode. */
    readonly mode?: string;
    /**
     * An id unique in the run, when the use was asked for through an asynchronous member (DEC-170): a `done` message
     * with it says when the use finished in the child (when a frame's own reaction to it would run).
     */
    readonly pending?: number;
}

/** The answer to a use. */
export type RemoteAnswer =
    | {readonly ok: true; readonly value: Json}
    | {readonly ok: false; readonly error: {readonly [key: string]: Json}};

/** Every message the child sends. */
export type RemoteMessage =
    | {
          readonly t: 'enter';
          readonly call: number;
          readonly parent: number | null;
          readonly step: string;
          readonly args: Json;
          readonly contract: string | null;
          /**
           * Whether the `contract()` function called is an export of the steps' module (DEC-173), once the child was
           * told that module (`RemoteRun.steps`); absent before.
           */
          readonly exported?: boolean;
      }
    | {
          readonly t: 'band';
          readonly call: number;
          readonly band: string;
          readonly clauses: number;
          readonly held: boolean;
          readonly uses?: number;
          readonly failed?: Json;
          /** Why the verdict is only partly established (DEC-166), when it is. */
          readonly partly?: string;
      }
    | {
          readonly t: 'effect';
          readonly call: number;
          readonly world: string;
          readonly access: string;
          readonly place: string | null;
          readonly operation: string;
          readonly reason: string;
          readonly refused: boolean;
      }
    | {
          readonly t: 'settle';
          readonly call: number;
          readonly outcome: 'returned';
          readonly value: Json;
          /** Why the caller was handed a refusal in place of this outcome (DEC-182), when it was. */
          readonly refused?: string;
      }
    | {
          readonly t: 'settle';
          readonly call: number;
          readonly outcome: 'threw';
          readonly error: {readonly [key: string]: Json};
          /** The result as the bands after the body were given it, when they were (DEC-170). */
          readonly judged?: Json;
          /** Why the caller was handed a refusal in place of this outcome (DEC-182), when it was. */
          readonly refused?: string;
      }
    | {readonly t: 'done'; readonly pending: number}
    | {readonly t: 'changed'; readonly call: number; readonly what: 'args' | 'result'}
    | RemoteUse
    | {readonly t: 'end'; readonly exitCode: number; readonly error?: {readonly [key: string]: Json}};

/** The child's side of the transport. */
export interface RemoteChannel {
    /** Send a message that takes no answer, in order with every other. */
    send(message: RemoteMessage): void;
    /** Send a use and wait for its answer, synchronously. */
    ask(message: RemoteUse): RemoteAnswer;
}

/** The child's side of a remote run: the recorder to install (locked) and the bags to hand the code. */
export interface RemoteRun {
    readonly recorder: CallRecorder;
    /**
     * The bags to hand the code, one per manifest the host sent (call once). The recorder exists before them, so it can
     * be installed and locked before the code is loaded, and the code then names its places.
     */
    bags(manifests: ReadonlyArray<BagManifest>): Readonly<Record<string, Capabilities>>;
    /**
     * The steps' module (Hence's `contracts.ts`), loaded before the program (DEC-173, Hence REVIEW-47 finding 2): from
     * then on every call says whether the `contract()` function called is one of the module's exports, and the host
     * faults one that is not. The grader fuzzes and the verifier judges the exports; a call to another function with
     * the same name and contract would be judged as if it were the export. Call once.
     */
    steps(module: Readonly<Record<string, unknown>>): void;
    /** Say how the run ended (call once, last). */
    end(end: {readonly exitCode: number; readonly error?: unknown}): void;
}

/** How the child's side records. */
export interface RemoteRunOptions {
    /**
     * Isolate each call of a step whose contract declares `effects: []` from its caller (DEC-181; Hence DEC-660): the
     * body runs on fresh copies of its recorded arguments and the caller receives a fresh copy of its recorded outcome,
     * so neither holds an object the other made or kept. What the record does not hold in full is refused.
     */
    readonly isolate?: boolean;
}

/** The error a use's answer carried, rebuilt to be thrown in the child. */
function rebuilt(error: {readonly [key: string]: Json} | undefined): Error {
    const e = (error ?? {}) as {name?: unknown; message?: unknown; code?: unknown};
    const out = new Error(typeof e.message === 'string' ? e.message : 'the host refused the use');
    out.name = typeof e.name === 'string' ? e.name : 'Error';
    if (typeof e.code === 'string' || typeof e.code === 'number') Object.assign(out, {code: e.code});
    return out;
}

/**
 * The child's side (Hence DEC-410): a call recorder that sends what `contract()` reports, and one bag per manifest whose
 * every use is asked of the host. Install the recorder with `setCallRecorder(run.recorder, {lock: true})` before the
 * code is loaded.
 *
 * With `isolate` (DEC-181), a call of a step whose contract declares `effects: []` shares no object with its caller:
 * its body runs on a fresh decode of its arguments as recorded, with no `this`, and its caller receives a fresh decode
 * of its outcome as recorded; what the record does not hold in full is refused with a `TypeError` (`./isolate`).
 */
export function remoteRun(channel: RemoteChannel, options: RemoteRunOptions = {}): RemoteRun {
    const store = new AsyncLocalStorage<number>();
    const current = (): number | null => store.getStore() ?? null;
    const ids = new WeakMap<object, string>();
    const name = (bag: object): string | undefined => ids.get(bag);
    // The bags by id, for a fresh decode of an isolated call's arguments (DEC-181): a bag is decoded to itself.
    const byId = new Map<string, object>();
    const isolated = options.isolate ? isolation(id => byId.get(id)) : undefined;

    // What each open call's entry said of its arguments, and the result as the post bands were given it (DEC-163),
    // as fingerprints, wider than a snapshot (DEC-166); and what of each the fingerprint could not read.
    const entered = new Map<number, string>();
    const judged = new Map<number, string>();
    const judgedValues = new Map<number, Json>();
    const blinds = new Map<number, {args?: string; result?: string}>();
    // Each open call's arguments as entered, frozen with its result before the bands after the body run (DEC-172).
    const argsOf = new Map<number, unknown>();
    // The steps' module's exports, once given (DEC-173).
    let exported: Set<unknown> | undefined;
    const recorder: CallRecorder = {
        enter(call) {
            // The plain arguments are frozen on entry, before the body runs (DEC-176, Hence REVIEW-49 finding 2): every
            // plain value a step is handed is frozen, wherever it came from (an earlier call's frozen result, a value
            // the program built, a fuzzer's case), so whether an argument is frozen tells the step nothing about who
            // called it. They are frozen again with the result (DEC-172), which names what no freeze holds.
            freezePlain(call.args);
            const args = encode(call.args, name);
            const print = fingerprint(call.args, name);
            entered.set(call.callId, print.text);
            argsOf.set(call.callId, call.args);
            if (print.blind !== undefined) blinds.set(call.callId, {args: print.blind});
            isolated?.enter(call.callId, call.name, call.contract, args, current());
            channel.send({
                t: 'enter',
                call: call.callId,
                parent: current(),
                step: call.name,
                args,
                contract: contractDigest(call.contract),
                ...(exported !== undefined ? {exported: exported.has(call.contract)} : {}),
            });
        },
        checking(callId, what, value) {
            // The result and the arguments are frozen before the bands after the body judge them, and before the
            // fingerprint is taken (DEC-172, Hence REVIEW-47 finding 1): what those bands held of is what the caller
            // receives. A part no freeze holds (a map's entries, an instance's private fields) marks them partly.
            let unfrozen: string | undefined;
            if (what === 'result') {
                const inResult = freezePlain(value);
                const inArgs = freezePlain(argsOf.get(callId));
                unfrozen = inResult ?? inArgs;
            }
            const print = fingerprint(value, name);
            const now = print.text;
            if (what === 'result') {
                judged.set(callId, now);
                judgedValues.set(callId, encode(value, name));
                const blind =
                    print.blind ??
                    (unfrozen !== undefined
                        ? `${unfrozen} (record mode freezes the rest, DEC-172)`
                        : undefined);
                if (blind !== undefined) blinds.set(callId, {...blinds.get(callId), result: blind});
            } else if (entered.has(callId) && entered.get(callId) !== now)
                channel.send({t: 'changed', call: callId, what: 'args'});
        },
        within(callId, run) {
            return store.run(callId, run);
        },
        band(callId, outcome: BandOutcome) {
            const partly = partlyJudged(outcome.band, blinds.get(callId) ?? {});
            channel.send({
                t: 'band',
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
            channel.send({
                t: 'effect',
                call: callId,
                world: effect.use.world,
                access: effect.use.access,
                place: effect.use.place ?? null,
                operation: effect.use.operation,
                reason: effect.reason,
                refused: effect.refused,
            });
        },
        settle(callId, outcome: CallOutcome) {
            entered.delete(callId);
            argsOf.delete(callId);
            blinds.delete(callId);
            const before = judged.get(callId);
            const judgedValue = judgedValues.get(callId);
            judged.delete(callId);
            judgedValues.delete(callId);
            if (outcome.outcome === 'returned') {
                const value = encode(outcome.value, name);
                if (before !== undefined && before !== fingerprint(outcome.value, name).text)
                    channel.send({t: 'changed', call: callId, what: 'result'});
                // DEC-182: the hand-over is decided now, from the live outcome as it was encoded, and a refusal's
                // reason goes into the record beside the outcome.
                const refused = isolated?.settled(callId, {value}, outcome);
                channel.send({
                    t: 'settle',
                    call: callId,
                    outcome: 'returned',
                    value,
                    ...(refused !== undefined ? {refused} : {}),
                });
            } else {
                const error = encodeError(outcome.error);
                const refused = isolated?.settled(callId, {error}, outcome);
                channel.send({
                    t: 'settle',
                    call: callId,
                    outcome: 'threw',
                    error,
                    ...(judgedValue !== undefined ? {judged: judgedValue} : {}),
                    ...(refused !== undefined ? {refused} : {}),
                });
            }
        },
        ...(isolated
            ? {
                  // DEC-181: an isolated call runs on fresh copies of its recorded arguments. Its arguments' fingerprint
                  // and the values frozen with its result are then those copies', which the body was given.
                  handIn(callId: number, args: ReadonlyArray<unknown>, thisArg: unknown) {
                      const fresh = isolated.handIn(callId, args, thisArg);
                      if (fresh !== undefined) {
                          entered.set(callId, fingerprint(fresh, name).text);
                          argsOf.set(callId, fresh);
                      }
                      return fresh;
                  },
                  handOut: (callId: number, outcome: CallOutcome) => isolated.handOut(callId, outcome),
                  // DEC-183: a write to adorn's module state inside an isolated call is refused.
                  writing: (what: string) => isolated.writing(current(), what),
              }
            : {}),
    };

    let made = false;
    // Each use asked for through an asynchronous member gets an id (DEC-170).
    let nextPending = 1;
    const bagsFor = (manifests: ReadonlyArray<BagManifest>): Record<string, Capabilities> => {
        if (made) throw new Error('remoteRun: the bags were already made');
        made = true;
        const bags: Record<string, Capabilities> = {};
        for (const manifest of manifests) {
            const bag = manifest.id;
            const ask = (
                world: string,
                op: string,
                at: string,
                extra: {data?: string; mode?: string; pending?: number} = {},
            ): unknown => {
                const probing = guardProbing();
                const answer = channel.ask({
                    t: 'use',
                    call: current(),
                    ...(probing ? {for: probing} : {}),
                    bag,
                    world,
                    op,
                    at,
                    ...extra,
                });
                if (!answer.ok) throw rebuilt(answer.error);
                return decode(answer.value);
            };
            // An asynchronous member asks at once and answers with a settled promise. Its id goes with the use, and
            // `done` with that id is sent from a microtask queued now (DEC-170): before a frame's own reaction to the
            // promise, which is queued when the frame takes it, so the host learns that the use finished in the order a
            // frame does. A call that settles before then (a step that returned without waiting) left it unfinished.
            // Queued as a microtask, not as a reaction to the promise, so no handler is added to what the code holds.
            const later = <T>(run: (pending: number) => T): Promise<T> => {
                const pending = nextPending++;
                const finished = (): void => queueMicrotask(() => channel.send({t: 'done', pending}));
                try {
                    const value = run(pending);
                    finished();
                    return Promise.resolve(value);
                } catch (error) {
                    finished();
                    return Promise.reject(error);
                }
            };
            const out: Record<string, unknown> = {};
            for (const member of manifest.members) {
                switch (member) {
                    case 'files':
                        out.files = {
                            locate: p => ask('files', 'locate', p) as string | undefined,
                            locateEntry: p => ask('files', 'locateEntry', p) as string | undefined,
                            exists: p => ask('files', 'exists', p) as boolean,
                            read: p => later(pending => ask('files', 'read', p, {pending}) as string),
                            readSync: p => ask('files', 'read', p) as string,
                            write: (p, d, m) =>
                                later(
                                    pending =>
                                        void ask('files', 'write', p, {
                                            data: String(d),
                                            ...(m ? {mode: m} : {}),
                                            pending,
                                        }),
                                ),
                            writeSync: (p, d, m) =>
                                void ask('files', 'write', p, {data: String(d), ...(m ? {mode: m} : {})}),
                            remove: p => later(pending => void ask('files', 'remove', p, {pending})),
                            removeSync: p => void ask('files', 'remove', p),
                        } satisfies FilesCapability;
                        break;
                    case 'clock':
                        out.clock = {
                            now: () => ask('clock', 'now', 'wall') as number,
                            monotonic: () => ask('clock', 'monotonic', 'monotonic') as number,
                        } satisfies ClockCapability;
                        break;
                    case 'randomness': {
                        const source = manifest.randomness;
                        if (source !== 'seeded' && source !== 'cryptographic')
                            throw new TypeError(`remoteRun: the bag ${bag} has randomness but no source`);
                        out.randomness = {
                            source,
                            next: () => ask('randomness', 'next', source) as number,
                        } satisfies RandomnessCapability;
                        break;
                    }
                    case 'environment':
                        out.environment = {
                            ...(manifest.namesIgnoreCase !== undefined
                                ? {namesIgnoreCase: manifest.namesIgnoreCase}
                                : {}),
                            get: n => ask('environment', 'get', n) as string | undefined,
                            set: (n, v) => void ask('environment', 'set', n, {data: String(v)}),
                        } satisfies EnvironmentCapability;
                        break;
                    case 'observability':
                        out.observability = {
                            write: (c, m) => void ask('observability', 'write', c, {data: String(m)}),
                        } satisfies ObservabilityCapability;
                        break;
                    default:
                        throw new TypeError(
                            `remoteRun: the bag ${bag} lists the member ${member}, which is not recorded`,
                        );
                }
            }
            // Each member frozen, so the code holding the bag cannot answer a use in the host's place (DEC-161).
            const one = capabilities(freezeMembers(out) as Capabilities);
            ids.set(one, bag);
            byId.set(bag, one);
            bags[bag] = one;
        }
        return bags;
    };

    let ended = false;
    return {
        recorder,
        bags: bagsFor,
        steps(module) {
            if (exported !== undefined) throw new Error('remoteRun: the steps were already given');
            exported = new Set(Object.values(module).filter(v => typeof v === 'function'));
        },
        end(end) {
            if (ended) return;
            ended = true;
            channel.send({
                t: 'end',
                exitCode: end.exitCode,
                ...(end.error !== undefined ? {error: encodeError(end.error)} : {}),
            });
        },
    };
}

/** The host's side of a remote run. */
export interface RemoteHost {
    /** Take one message, in the order the child sent them; a `use` gets its answer, any other `undefined`. */
    handle(message: unknown): RemoteAnswer | undefined;
    /** How the child said the run ended, or `undefined` when it has not (it may have been stopped or have crashed). */
    ended(): {readonly exitCode: number; readonly error?: Error} | undefined;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isFacts = (v: unknown): v is {[key: string]: Json} =>
    v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The host's side (Hence DEC-410): take the child's messages into `target.recorder`, and answer each `use` by
 * performing it on `target.bags` (recording bags, or a replay's replaying bags) as the child's current call, so the
 * host records it. A message the host cannot take is a recorder fault: the record is then not complete.
 */
export function serveRemote(target: {
    readonly recorder: Recorder;
    readonly bags: Readonly<Record<string, Capabilities>>;
}): RemoteHost {
    const {recorder, bags} = target;
    const entered = new Set<number>();
    const settled = new Set<number>();
    let end: {exitCode: number; error?: Error} | undefined;
    const refuse = (why: string): RemoteAnswer => {
        recorder.fault(`the run's process sent ${why}`);
        return {ok: false, error: {name: 'Error', message: `refused by the host: ${why}`}};
    };
    const drop = (why: string): undefined => {
        refuse(why);
        return undefined;
    };
    const known = (call: unknown): call is number => isInt(call) && entered.has(call);
    // The asynchronous uses the child gave an id (DEC-170): the call each was asked for under, and whether it is done.
    const pendingUses = new Map<number, {call: number | null; done: boolean}>();
    // What the host saw of each call's world uses (DEC-161), to check an effects band's `uses` against: the program's
    // uses (a guard's own probe is not one) performed in the call or a call inside it, and the uses refused in it or
    // a call inside it. A use made in an inner call through an outer call's guarded bag is counted by both frames, and
    // reaches the host once, as the inner call's; a use counted by a frame and refused by an enclosing frame's guard
    // never reaches the host, and is reported as the enclosing call's. So a band may claim at most the uses performed
    // in its subtree, plus those refused there or by an enclosing call; a band claiming more says a use happened that
    // the host never performed, which is a fault. Fewer is a fault too (DEC-167, Hence REVIEW-46 finding 4): a program use
    // the host performed in a call's subtree passed through no bag that call's frame guarded (a bag held in a closure or
    // a module variable), so a band claiming fewer says the call made fewer uses than it did. Every bag reaches an honest
    // step as an argument, and its frame counts each use made through it, in the step or a call inside it. The lower
    // bound is checked when the band arrives and again when the run ends, for a use made after the band.
    const parents = new Map<number, number | null>();
    const claimed = new Map<number, number>();
    const underclaimed = new Set<number>();
    const checkClaim = (call: number, when: string): void => {
        const made = performed.get(call) ?? 0;
        const said = claimed.get(call);
        if (said === undefined || made <= said || underclaimed.has(call)) return;
        underclaimed.add(call);
        recorder.fault(
            `the run's process said call ${call} made ${said} world use${said === 1 ? '' : 's'} in its effects band, but ` +
                `the host performed ${made} for it or a call inside it${when}: a use through a bag its frame did not guard ` +
                '(one held in a closure or a module variable, not passed as an argument)',
        );
    };
    const performed = new Map<number, number>();
    const refusedWithin = new Map<number, number>();
    const refusedAt = new Map<number, number>();
    const add = (counts: Map<number, number>, call: number) => counts.set(call, (counts.get(call) ?? 0) + 1);
    const upward = (call: number | null, visit: (call: number) => void): void => {
        for (let at = call; at !== null && at !== undefined; at = parents.get(at) ?? null) visit(at);
    };
    const usesAllowed = (call: number): number => {
        let allowed = (performed.get(call) ?? 0) + (refusedWithin.get(call) ?? 0);
        upward(parents.get(call) ?? null, a => (allowed += refusedAt.get(a) ?? 0));
        return allowed;
    };

    const perform = (u: RemoteUse, bag: Capabilities): unknown => {
        const f = bag.files;
        switch (`${u.world}.${u.op}`) {
            case 'files.locate':
                return f?.locate(u.at);
            case 'files.locateEntry':
                return f?.locateEntry(u.at);
            case 'files.exists':
                return f?.exists(u.at);
            case 'files.read':
                return f?.readSync(u.at);
            case 'files.write':
                return f?.writeSync(
                    u.at,
                    String(u.data),
                    u.mode as Parameters<FilesCapability['writeSync']>[2],
                );
            case 'files.remove':
                return f?.removeSync(u.at);
            case 'clock.now':
                return bag.clock?.now();
            case 'clock.monotonic':
                return bag.clock?.monotonic();
            case 'randomness.next':
                return bag.randomness?.next();
            case 'environment.get':
                return bag.environment?.get(u.at);
            case 'environment.set':
                return bag.environment?.set(u.at, String(u.data));
            case 'observability.write':
                return bag.observability?.write(u.at, String(u.data));
        }
        throw new Error(`no such use: ${u.world}.${u.op}`);
    };

    const use = (m: Record<string, unknown>): RemoteAnswer => {
        if (!(m.call === null || known(m.call)))
            return refuse(`a use owned by a call it never entered (${String(m.call)})`);
        if (!isText(m.bag) || !isText(m.world) || !isText(m.op) || !isText(m.at))
            return refuse('a use without its bag, world, operation and place');
        if (m.for !== undefined && !isText(m.for)) return refuse('a use whose guard operation is not text');
        if (m.data !== undefined && !isText(m.data)) return refuse('a use whose data is not text');
        if (m.mode !== undefined && !isText(m.mode)) return refuse('a use whose mode is not text');
        if (m.pending !== undefined && (!isInt(m.pending) || pendingUses.has(m.pending)))
            return refuse('an asynchronous use whose id is not a count, or was given before');
        const bag = Object.prototype.hasOwnProperty.call(bags, m.bag) ? bags[m.bag] : undefined;
        if (!bag) return refuse(`a use of the bag ${m.bag}, which the host does not hold`);
        const member = (bag as unknown as Record<string, unknown>)[m.world];
        if (!member) return refuse(`a use of ${m.world}, which the bag ${m.bag} does not offer`);
        const u = m as unknown as RemoteUse;
        if (u.for === undefined && u.call !== null) upward(u.call, c => add(performed, c));
        if (u.pending !== undefined) pendingUses.set(u.pending, {call: u.call, done: false});
        try {
            const value = recorder.within(u.call as number, () =>
                answeringRemote(u.for, () => perform(u, bag), u.pending),
            );
            return {ok: true, value: encode(value)};
        } catch (error) {
            return {ok: false, error: encodeError(error)};
        }
    };

    return {
        handle(message) {
            if (end) return drop('a message after the run ended');
            if (!isFacts(message)) return drop('a message that is not an object');
            const m = message as Record<string, unknown>;
            switch (m.t) {
                case 'use':
                    return use(m);
                case 'enter':
                    if (
                        !isInt(m.call) ||
                        entered.has(m.call) ||
                        !(m.parent === null || known(m.parent)) ||
                        !isText(m.step)
                    )
                        return drop('a call entered twice, or without its id, parent or step');
                    if (!(m.contract === null || isText(m.contract)))
                        return drop('a call whose contract is not a digest');
                    if (m.exported !== undefined && typeof m.exported !== 'boolean')
                        return drop('a call whose exported mark is not true or false');
                    // A call to a contract() function the steps' module does not export (DEC-173, Hence REVIEW-47
                    // finding 2): the steps the grader fuzzed and the verifier judges are the exports, so this call
                    // would be judged as one of them by its name and digest alone.
                    if (m.exported === false)
                        recorder.fault(
                            `the run's process called ${JSON.stringify(m.step)} (call ${m.call}) through a contract() function that is not an export of the steps' module: the exports are what the grader fuzzed and the verifier judges`,
                        );
                    entered.add(m.call);
                    parents.set(m.call, m.parent as number | null);
                    recorder.append('call', {
                        call: m.call,
                        parent: m.parent,
                        step: m.step,
                        args: (m.args ?? null) as Json,
                        contract: m.contract,
                    });
                    return undefined;
                case 'band':
                    if (!known(m.call) || !isText(m.band) || !isInt(m.clauses) || typeof m.held !== 'boolean')
                        return drop('a verdict without its call, band, clauses or outcome');
                    if (m.uses !== undefined && !isInt(m.uses))
                        return drop('a verdict whose uses are not a count');
                    if (m.partly !== undefined && !isText(m.partly))
                        return drop('a verdict whose partly mark is not text');
                    recorder.append('verdict', {
                        call: m.call,
                        band: m.band,
                        clauses: m.clauses,
                        held: m.held,
                        ...(m.uses !== undefined ? {uses: m.uses} : {}),
                        ...(m.failed !== undefined ? {failed: m.failed as Json} : {}),
                        ...(m.partly !== undefined ? {partly: m.partly} : {}),
                    });
                    if (m.band === 'effects' && isInt(m.uses)) {
                        claimed.set(m.call, Math.max(claimed.get(m.call) ?? 0, m.uses));
                        checkClaim(m.call, '');
                    }
                    if (isInt(m.uses) && m.uses > usesAllowed(m.call)) {
                        recorder.fault(
                            `the run's process said call ${m.call} made ${m.uses} world use${m.uses === 1 ? '' : 's'} ` +
                                `in its ${m.band} band, but the host performed or refused ${usesAllowed(m.call)} for it`,
                        );
                    }
                    return undefined;
                case 'effect':
                    if (
                        !known(m.call) ||
                        typeof m.refused !== 'boolean' ||
                        ![m.world, m.access, m.operation, m.reason].every(isText)
                    )
                        return drop('an effects violation without its call or facts');
                    if (m.refused) {
                        upward(m.call, c => add(refusedWithin, c));
                        add(refusedAt, m.call);
                    }
                    recorder.append(m.refused ? 'effect.refused' : 'effect.softened', {
                        call: m.call,
                        world: m.world,
                        access: m.access,
                        place: isText(m.place) ? m.place : null,
                        operation: m.operation,
                        reason: m.reason,
                    });
                    return undefined;
                case 'changed':
                    if (!known(m.call) || (m.what !== 'args' && m.what !== 'result'))
                        return drop('a changed value without its call or what changed');
                    recorder.fault(
                        `the run's process reported that ${m.what === 'args' ? changedArgs(m.call) : changedResult(m.call)}`,
                    );
                    return undefined;
                case 'settle':
                    if (!known(m.call)) return drop('an outcome for a call it never entered');
                    // A call ends once (DEC-165, Hence REVIEW-46 finding 2): a second return or throw says the record's
                    // outcome is not the one the caller received, so it is a fault and the entry is not taken.
                    if (settled.has(m.call))
                        return drop(`a second outcome for call ${m.call}, which had settled`);
                    if (m.refused !== undefined && !isText(m.refused))
                        return drop('an outcome whose refusal is not text');
                    settled.add(m.call);
                    // DEC-182: the caller was handed a refusal in place of this outcome, and why, in the record.
                    if (m.outcome === 'returned')
                        recorder.append('return', {
                            call: m.call,
                            value: (m.value ?? null) as Json,
                            ...(m.refused !== undefined ? {refused: m.refused} : {}),
                        });
                    else if (m.outcome === 'threw' && isFacts(m.error))
                        recorder.append('throw', {
                            call: m.call,
                            error: m.error,
                            ...(m.judged !== undefined ? {judged: m.judged as Json} : {}),
                            ...(m.refused !== undefined ? {refused: m.refused} : {}),
                        });
                    else return drop('an outcome that is neither a return nor a throw');
                    return undefined;
                case 'done': {
                    // An asynchronous use finished in the child (DEC-170): in the order the child says it, which is the
                    // order a frame there learns it.
                    const p = isInt(m.pending) ? pendingUses.get(m.pending) : undefined;
                    if (!p || p.done) return drop('a use finished that was not asked for, or finished twice');
                    p.done = true;
                    recorder.append('world.done', {call: p.call, pending: m.pending});
                    return undefined;
                }
                case 'end':
                    if (!isInt(m.exitCode)) return drop('an end without an exit code');
                    for (const call of claimed.keys()) checkClaim(call, ', counting the uses after its band');
                    end = {
                        exitCode: m.exitCode,
                        ...(m.error !== undefined
                            ? {error: rebuilt(isFacts(m.error) ? m.error : undefined)}
                            : {}),
                    };
                    return undefined;
            }
            return drop(`a message of the unknown type ${JSON.stringify(m.t)}`);
        },
        ended: () => end,
    };
}
