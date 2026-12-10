/**
 * The recording capability bag (Hence DEC-405): a bag that records every use of the bag it wraps.
 *
 * It wraps `files`, `clock`, `randomness`, `environment` and `observability`, and refuses to wrap any other member:
 * a member passed through unrecorded would make the record claim less than the run did. Each use becomes one entry,
 * made when the use is asked for (so the record keeps the order of requests) and completed when it settles: what was
 * read or written, its SHA-256, or the error it raised, which is then rethrown unchanged. A `files` probe (`exists`,
 * `locate`, `locateEntry`) is a `world.probe`, marked `origin: 'guard'` when the frame's guard made it to judge a use
 * (`guardProbing` from `adorn/observe`, or the child's word for a use asked for from another process, Hence DEC-410),
 * else `origin: 'program'`.
 *
 * The bag records; it does not judge. A contracted step handed it still has every use checked by its frame.
 */

import {capabilities} from '../../index';
import type {
    Capabilities,
    ClockCapability,
    EnvironmentCapability,
    FilesCapability,
    FileWriteMode,
    ObservabilityCapability,
    RandomnessCapability,
} from '../../index';
import {probingNow} from './probing';
import {encode, encodeError, freezeMembers} from './encode';
import type {EntryKind, Recorder, RecordEntry} from './recorder';
import {sha256} from './recorder';

/** The members a recording bag can record. */
export const RECORDED_MEMBERS = ['files', 'clock', 'randomness', 'environment', 'observability'] as const;

/** How a recording bag is named and what its files mean. */
export interface RecordingBagOptions {
    /** The bag's id in the record (unique per record). */
    readonly bag: string;
    /** Where its files world is rooted, for the manifest only. */
    readonly root?: string;
    /** Paths (as the step names them) whose uses are the run's `input` or `output`. */
    readonly roles?: Readonly<Record<string, 'input' | 'output'>>;
}

/** A path as roles key it: `/` separators, no leading `./`. */
export function rolePath(p: string): string {
    return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

/** Wrap `inner` so that every use is recorded into `recorder`. Returns a bag made by `capabilities()`. */
export function recordingCapabilities(
    inner: Capabilities,
    recorder: Recorder,
    options: RecordingBagOptions,
): Capabilities {
    if (!inner || typeof inner !== 'object')
        throw new TypeError('recordingCapabilities: expected a capability bag');
    if (!options || typeof options.bag !== 'string' || options.bag === '')
        throw new TypeError('recordingCapabilities: options.bag must name the bag');
    const bag = options.bag;
    const members = Object.keys(inner).sort();
    for (const m of members) {
        if (!(RECORDED_MEMBERS as ReadonlyArray<string>).includes(m)) {
            throw new TypeError(
                `recordingCapabilities: the ${m} member is not recorded (not-recorded); only ${RECORDED_MEMBERS.join(', ')} are, ` +
                    'and a member passed through unrecorded would make the record claim less than the run did (Hence DEC-405)',
            );
        }
    }
    const roles: Record<string, 'input' | 'output'> = {};
    for (const [p, role] of Object.entries(options.roles ?? {})) {
        if (role !== 'input' && role !== 'output')
            throw new TypeError(`recordingCapabilities: the role of ${p} must be input or output`);
        roles[rolePath(p)] = role;
    }

    /** Record a synchronous use: the entry first, then its outcome. */
    const sync = <T>(
        kind: EntryKind,
        fields: Record<string, unknown>,
        run: () => T,
        done: (e: RecordEntry, v: T) => void,
    ): T => {
        const entry = recorder.world(kind, {bag, ...fields});
        let value: T;
        try {
            value = run();
        } catch (error) {
            entry.error = encodeError(error);
            throw error;
        }
        done(entry, value);
        return value;
    };
    const later = <T>(
        kind: EntryKind,
        fields: Record<string, unknown>,
        run: () => Promise<T>,
        done: (e: RecordEntry, v: T) => void,
    ): Promise<T> => {
        const entry = recorder.world(kind, {bag, ...fields});
        let started: Promise<T>;
        try {
            started = Promise.resolve(run());
        } catch (error) {
            entry.error = encodeError(error);
            return Promise.reject(error);
        }
        return started.then(
            value => {
                done(entry, value);
                return value;
            },
            error => {
                entry.error = encodeError(error);
                throw error;
            },
        );
    };
    const text = (e: RecordEntry, t: string): void => {
        e.text = t;
        e.sha256 = sha256(t);
    };
    const nothing = (): void => undefined;

    const out: Record<string, unknown> = {};
    if (inner.files) {
        const f: FilesCapability = inner.files;
        const readKind = (p: string): EntryKind => (roles[rolePath(p)] === 'input' ? 'input' : 'world.read');
        const writeKind = (p: string): EntryKind =>
            roles[rolePath(p)] === 'output' ? 'output' : 'world.write';
        const probe = <T>(op: 'exists' | 'locate' | 'locateEntry', p: string, run: () => T): T => {
            const judging = probingNow();
            return sync(
                'world.probe',
                {
                    world: 'files',
                    op,
                    path: p,
                    origin: judging ? 'guard' : 'program',
                    ...(judging ? {for: judging} : {}),
                },
                run,
                (e, v) => (e.answer = encode(v)),
            );
        };
        const writing = (p: string, data: string, mode: FileWriteMode | undefined) => ({
            world: 'files',
            op: 'write',
            path: p,
            mode: mode ?? null,
            text: data,
            sha256: sha256(String(data)),
        });
        out.files = {
            locate: (p: string) => probe('locate', p, () => f.locate(p)),
            locateEntry: (p: string) => probe('locateEntry', p, () => f.locateEntry(p)),
            exists: (p: string) => probe('exists', p, () => f.exists(p)),
            read: (p: string) =>
                later(readKind(p), {world: 'files', op: 'read', path: p}, () => f.read(p), text),
            readSync: (p: string) =>
                sync(readKind(p), {world: 'files', op: 'read', path: p}, () => f.readSync(p), text),
            write: (p: string, d: string, mode?: FileWriteMode) =>
                later(writeKind(p), writing(p, d, mode), () => f.write(p, d, mode), nothing),
            writeSync: (p: string, d: string, mode?: FileWriteMode) =>
                sync(writeKind(p), writing(p, d, mode), () => f.writeSync(p, d, mode), nothing),
            remove: (p: string) =>
                later('world.write', {world: 'files', op: 'remove', path: p}, () => f.remove(p), nothing),
            removeSync: (p: string) =>
                sync('world.write', {world: 'files', op: 'remove', path: p}, () => f.removeSync(p), nothing),
        } satisfies FilesCapability;
    }
    const valued = (e: RecordEntry, v: unknown): void => {
        e.value = encode(v);
    };
    if (inner.clock) {
        const c: ClockCapability = inner.clock;
        out.clock = {
            now: () => sync('world.read', {world: 'clock', op: 'now', place: 'wall'}, () => c.now(), valued),
            monotonic: () =>
                sync(
                    'world.read',
                    {world: 'clock', op: 'monotonic', place: 'monotonic'},
                    () => c.monotonic(),
                    valued,
                ),
        } satisfies ClockCapability;
    }
    if (inner.randomness) {
        const r: RandomnessCapability = inner.randomness;
        out.randomness = {
            source: r.source,
            next: () =>
                sync(
                    'world.read',
                    {world: 'randomness', op: 'next', place: r.source},
                    () => r.next(),
                    valued,
                ),
        } satisfies RandomnessCapability;
    }
    if (inner.environment) {
        const e: EnvironmentCapability = inner.environment;
        out.environment = {
            ...(e.namesIgnoreCase !== undefined ? {namesIgnoreCase: e.namesIgnoreCase} : {}),
            get: (name: string) =>
                sync('world.read', {world: 'environment', op: 'get', place: name}, () => e.get(name), valued),
            set: (name: string, value: string) =>
                sync(
                    'world.write',
                    {
                        world: 'environment',
                        op: 'set',
                        place: name,
                        text: value,
                        sha256: sha256(String(value)),
                    },
                    () => e.set(name, value),
                    nothing,
                ),
        } satisfies EnvironmentCapability;
    }
    if (inner.observability) {
        const o: ObservabilityCapability = inner.observability;
        out.observability = {
            write: (channel: string, message: string) =>
                sync(
                    'world.write',
                    {
                        world: 'observability',
                        op: 'write',
                        place: channel,
                        text: message,
                        sha256: sha256(String(message)),
                    },
                    () => o.write(channel, message),
                    nothing,
                ),
        } satisfies ObservabilityCapability;
    }
    const made = capabilities(freezeMembers(out) as Capabilities); // members frozen too (DEC-161)
    recorder.registerBag(made, {
        id: bag,
        members,
        ...(options.root !== undefined ? {root: options.root} : {}),
        ...(Object.keys(roles).length ? {roles} : {}),
        ...(inner.randomness ? {randomness: inner.randomness.source} : {}),
        ...(inner.environment?.namesIgnoreCase !== undefined
            ? {namesIgnoreCase: inner.environment.namesIgnoreCase}
            : {}),
    });
    return made;
}
