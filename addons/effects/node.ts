/**
 * Node implementations of the capabilities a contracted step reaches the world through (DEC-139).
 *
 * Each capability is made only when asked for: a bag holds exactly the members named, and nothing is defaulted
 * (a files capability needs its root; a seeded random source needs its seed; a log needs its writer; programs need the
 * directory they run in; shared memory needs the map that holds it). Rows, a service, message channels, secrets and the
 * person have no Node implementation here: the caller passes its own to `capabilities()` (DEC-143).
 */

import * as childProcess from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {capabilities} from '../../index';
import type {
    Capabilities,
    ClockCapability,
    EnvironmentCapability,
    FilesCapability,
    FileWriteMode,
    MemoryCapability,
    NetworkCapability,
    NetworkRequest,
    ObservabilityCapability,
    ProgramResult,
    ProgramsCapability,
    RandomnessCapability,
} from '../../index';

/** Which capabilities to make, and what each needs. A member left out is not in the bag. */
export interface NodeCapabilityOptions {
    /**
     * A file system rooted at `root`; scope patterns are read relative to the root's real path.
     *
     * `readsRoot` (DEC-188; default `true`, as before): with `false` the root folder itself is never read. The bag is
     * made without resolving the root, and each path is resolved alone: when its real path is the path as written
     * (no link or junction on the way), its place is read from the written path; otherwise the root is resolved as
     * before. So a runtime that grants file by file (Deno's `--allow-read=<file>`) needs read on each file a step
     * uses and on the folder of each file a step creates, not on the root, and a file in the root that no step
     * declares stays refused by the runtime. The places answered are the same either way.
     */
    readonly files?: {readonly root: string; readonly readsRoot?: boolean};
    /** The wall clock (`Date.now`) and the monotonic one (`performance.now`). */
    readonly clock?: true;
    /** A cryptographic source (`crypto.randomBytes`), or a seeded one (mulberry32 over the seed). */
    readonly randomness?:
        {readonly source: 'cryptographic'} | {readonly source: 'seeded'; readonly seed: number};
    /** `process.env`. */
    readonly environment?: true;
    /** The global `fetch`. */
    readonly network?: true;
    /** Where a log line goes. */
    readonly observability?: {readonly write: (channel: string, message: string) => void};
    /**
     * Other programs, run with `child_process.execFile` (no shell) in `cwd` (DEC-143). The executable is looked up as
     * Node looks it up (`PATH` for a bare name); the scope names it as the step does.
     *
     * `env` (DEC-189): the program's whole environment, exactly these variables and no other. Left out, the program
     * inherits this process's environment (`process.env`), as before; under a runtime that grants variables one by
     * one (Deno), inheriting reads every variable and so needs the whole environment granted, where an explicit
     * `env` reads none of this process's.
     */
    readonly programs?: {readonly cwd: string; readonly env?: Readonly<Record<string, string>>};
    /** Shared state objects held in `store`, a map the caller owns, so steps given the same map share them (DEC-143). */
    readonly memory?: {readonly store: Map<string, unknown>};
}

/** The most links followed while resolving one path: past it, a cycle is assumed. */
const MAX_LINKS = 40;

/**
 * The real path of `target`, symbolic links and junctions resolved first (DEC-139 item 5). A path that does not
 * exist resolves through its nearest existing ancestor; a dangling link is followed to where it points, so a write
 * through it is judged by the place it would land.
 */
function realPath(target: string): string {
    let current = target;
    const rest: string[] = [];
    let links = 0;
    for (;;) {
        try {
            const resolved = fs.realpathSync.native(current);
            return rest.length ? path.join(resolved, ...[...rest].reverse()) : resolved;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
        }
        let stat: fs.Stats | undefined;
        try {
            stat = fs.lstatSync(current);
        } catch {
            stat = undefined;
        }
        if (stat && stat.isSymbolicLink()) {
            if (++links > MAX_LINKS) throw new Error(`files: too many links resolving ${target}`);
            current = path.resolve(path.dirname(current), fs.readlinkSync(current));
            continue;
        }
        const parent = path.dirname(current);
        if (parent === current) return target;
        rest.push(path.basename(current));
        current = parent;
    }
}

/**
 * Refuse a path that names an NTFS alternate data stream (`notes.txt:hidden.log`) on Windows (DEC-142): a `:` after the
 * drive designator. Its place would read as a file of its own while it changes the file the stream belongs to.
 */
function refuseStream(full: string, given: string): void {
    if (process.platform !== 'win32') return;
    const bare = full.replace(/^\\\\[?.]\\(UNC\\)?/i, '').replace(/^[A-Za-z]:/, '');
    if (bare.indexOf(':') !== -1) {
        throw new TypeError(
            `files: ${JSON.stringify(given)} names an alternate data stream (a ':' in the path); refused (DEC-142)`,
        );
    }
}

/** A write refused because the file has more than one name (DEC-142). */
function refuseLinked(given: string, links: number): never {
    throw new Error(
        `files: ${JSON.stringify(given)} has ${links} names (a hard link); a write through it changes every name, ` +
            'some of which may lie outside the scope, so it is refused (DEC-142)',
    );
}

/**
 * Write in `mode` (DEC-142): `'create'` opens with `wx`, so a file already there fails; `'write'` opens the file that
 * is there (`r+`, never creating one), refuses it when it has more than one name, then truncates and writes through
 * the same handle; no mode tries `create`, then `write`.
 */
function writeSyncAt(full: string, given: string, data: string, mode: FileWriteMode | undefined): void {
    if (mode !== 'write') {
        try {
            fs.writeFileSync(full, data, {flag: 'wx'});
            return;
        } catch (error) {
            if (mode === 'create' || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
    }
    const fd = fs.openSync(full, 'r+');
    try {
        const links = fs.fstatSync(fd).nlink;
        if (links > 1) refuseLinked(given, links);
        fs.ftruncateSync(fd, 0);
        fs.writeSync(fd, data, 0, 'utf8');
    } finally {
        fs.closeSync(fd);
    }
}

async function writeAt(
    full: string,
    given: string,
    data: string,
    mode: FileWriteMode | undefined,
): Promise<void> {
    if (mode !== 'write') {
        try {
            await fs.promises.writeFile(full, data, {flag: 'wx'});
            return;
        } catch (error) {
            if (mode === 'create' || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
    }
    const handle = await fs.promises.open(full, 'r+');
    try {
        const links = (await handle.stat()).nlink;
        if (links > 1) refuseLinked(given, links);
        await handle.truncate(0);
        await handle.write(data, 0, 'utf8');
    } finally {
        await handle.close();
    }
}

/** `real` relative to `base` with `/` separators, or `undefined` when it lies outside `base`. */
function inside(base: string, real: string): string | undefined {
    const rel = path.relative(base, real);
    if (rel === '') return '';
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
    return rel.split(path.sep).join('/');
}

function filesAt(root: string, readsRoot: boolean): FilesCapability {
    if (typeof root !== 'string' || root === '')
        throw new TypeError('nodeCapabilities: files.root must be a path');
    if (typeof readsRoot !== 'boolean')
        throw new TypeError('nodeCapabilities: files.readsRoot must be a boolean (DEC-188)');
    // DEC-188: with `readsRoot: false` the root's real path is only found when a path's own resolution needs it.
    const written = path.resolve(root);
    let resolvedRoot: string | undefined = readsRoot ? fs.realpathSync.native(written) : undefined;
    const rootReal = (): string => (resolvedRoot ??= fs.realpathSync.native(written));
    // A path is joined to the real root once it is known. Until then it is joined to the root as written, as long as it
    // stays under it: that names the same file as the real root would, since no `..` climbs past the root. A path
    // that leaves the written root needs the real root, as `..` is read from there.
    const at = (p: string) => {
        let full = path.resolve(resolvedRoot ?? written, p);
        if (resolvedRoot === undefined && inside(written, full) === undefined)
            full = path.resolve(rootReal(), p);
        refuseStream(full, p);
        return full;
    };
    /**
     * The place of `full` (from {@link at}), whose resolved form is `real`. A real path equal to the written one has no
     * link or junction on the way, the root's own folders included, so its place is read from the written path and
     * the root is not resolved; any other is judged against the root's real path, as with `readsRoot: true`.
     */
    const placeOf = (full: string, real: string): string | undefined =>
        resolvedRoot === undefined && real === full ? inside(written, full) : inside(rootReal(), real);
    return {
        locate(p) {
            const full = at(p);
            return placeOf(full, realPath(full));
        },
        // The entry itself: its parent resolved, its own name kept, so a link is judged where it is (DEC-142).
        locateEntry(p) {
            const full = at(p);
            const parent = path.dirname(full);
            return parent === full
                ? placeOf(full, realPath(full))
                : placeOf(full, path.join(realPath(parent), path.basename(full)));
        },
        exists: p => fs.existsSync(at(p)),
        read: p => fs.promises.readFile(at(p), 'utf8'),
        readSync: p => fs.readFileSync(at(p), 'utf8'),
        write: (p, data, mode) => writeAt(at(p), p, data, mode),
        writeSync: (p, data, mode) => writeSyncAt(at(p), p, data, mode),
        remove: p => fs.promises.unlink(at(p)),
        removeSync: p => fs.unlinkSync(at(p)),
    };
}
const clock: ClockCapability = {now: () => Date.now(), monotonic: () => performance.now()};

/** mulberry32: a small, well-known 32-bit generator; the same seed gives the same draws. */
function seeded(seed: number): RandomnessCapability {
    if (!Number.isInteger(seed)) throw new TypeError('nodeCapabilities: randomness.seed must be an integer');
    let state = seed >>> 0;
    return {
        source: 'seeded',
        next() {
            state = (state + 0x6d2b79f5) >>> 0;
            let t = state;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        },
    };
}

const cryptographic: RandomnessCapability = {
    source: 'cryptographic',
    next: () => crypto.randomBytes(4).readUInt32BE(0) / 4294967296,
};

/** On Windows the environment's names ignore case (`Path` is `PATH`), so a declared name matches either (DEC-142). */
const environment: EnvironmentCapability = {
    namesIgnoreCase: process.platform === 'win32',
    get: name => process.env[name],
    set: (name, value) => {
        process.env[name] = value;
    },
};

const network: NetworkCapability = {
    // A redirect is not followed (DEC-142): the hop's host was never checked. Its status and `location` come back, and a
    // step that follows it makes a new request, judged against its declared hosts.
    async request(url: string, init?: NetworkRequest) {
        const response = await fetch(url, {
            method: init?.method,
            headers: init?.headers,
            body: init?.body,
            redirect: 'manual',
        });
        const location =
            response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
        const body = await response.text();
        return location === null
            ? {status: response.status, body}
            : {status: response.status, body, location: new URL(location, url).href};
    },
};

/** Run an executable with no shell and wait for it to end (DEC-143). A program that cannot be started rejects. */
function programsIn(cwd: string, env: Readonly<Record<string, string>> | undefined): ProgramsCapability {
    if (typeof cwd !== 'string' || cwd === '')
        throw new TypeError('nodeCapabilities: programs.cwd must be a path');
    const dir = path.resolve(cwd);
    // DEC-189: an explicit environment is copied once, when the bag is made, so a later change to the caller's object
    // does not reach a program; each value must be a string, as a child's environment holds only strings.
    let given: Record<string, string> | undefined;
    if (env !== undefined) {
        if (!env || typeof env !== 'object' || Array.isArray(env))
            throw new TypeError('nodeCapabilities: programs.env must be an object of strings (DEC-189)');
        given = Object.create(null) as Record<string, string>;
        for (const [name, value] of Object.entries(env)) {
            if (typeof value !== 'string')
                throw new TypeError(`nodeCapabilities: programs.env.${name} must be a string (DEC-189)`);
            given[name] = value;
        }
    }
    return {
        run: (executable, args) =>
            new Promise<ProgramResult>((resolve, reject) => {
                childProcess.execFile(
                    executable,
                    [...args],
                    {
                        cwd: dir,
                        shell: false,
                        windowsHide: true,
                        encoding: 'utf8',
                        ...(given ? {env: {...given}} : {}),
                    },
                    (error, stdout, stderr) => {
                        const code = (error as NodeJS.ErrnoException | null)?.code;
                        // A program that ran and failed has a status; one that never started has none to give.
                        if (error && typeof code !== 'number' && !(error as {signal?: unknown}).signal) {
                            reject(error);
                            return;
                        }
                        resolve({
                            status: error ? (typeof code === 'number' ? code : null) : 0,
                            stdout,
                            stderr,
                        });
                    },
                );
            }),
    };
}

/**
 * Shared objects in a caller's map (DEC-143). A write in `'create'` mode fails when the object is there, in `'write'`
 * mode when it is not, so a write is never the other access than the one judged.
 */
function memoryIn(store: Map<string, unknown>): MemoryCapability {
    if (!(store instanceof Map)) throw new TypeError('nodeCapabilities: memory.store must be a Map');
    return {
        has: object => store.has(object),
        read: object => store.get(object),
        write(object, value, mode) {
            if (mode === 'create' && store.has(object))
                throw new Error(`memory: ${JSON.stringify(object)} is already there (create)`);
            if (mode === 'write' && !store.has(object))
                throw new Error(`memory: ${JSON.stringify(object)} is not there (write)`);
            store.set(object, value);
        },
        remove: object => void store.delete(object),
    };
}

/**
 * Make a capability bag from Node's file system, clock, random sources, environment, network, a log writer, other
 * programs and a shared-object map (DEC-139, DEC-143). Pass it to a step whose contract declares `effects`; every use
 * is checked against the declaration.
 */
export function nodeCapabilities(options: NodeCapabilityOptions): Capabilities {
    if (!options || typeof options !== 'object') throw new TypeError('nodeCapabilities: expected options');
    const bag: {-readonly [K in keyof Capabilities]: Capabilities[K]} = {};
    if (options.files) bag.files = filesAt(options.files.root, options.files.readsRoot ?? true);
    if (options.clock) bag.clock = clock;
    if (options.randomness) {
        bag.randomness =
            options.randomness.source === 'seeded' ? seeded(options.randomness.seed) : cryptographic;
    }
    if (options.environment) bag.environment = environment;
    if (options.network) bag.network = network;
    if (options.observability) {
        const write = options.observability.write;
        if (typeof write !== 'function')
            throw new TypeError('nodeCapabilities: observability.write must be a function');
        bag.observability = {
            write: (channel, message) => write(channel, message),
        } satisfies ObservabilityCapability;
    }
    if (options.programs) bag.programs = programsIn(options.programs.cwd, options.programs.env);
    if (options.memory) bag.memory = memoryIn(options.memory.store);
    return capabilities(bag);
}
