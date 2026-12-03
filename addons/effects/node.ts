/**
 * Node implementations of the capabilities a contracted step reaches the world through (DEC-139).
 *
 * Each capability is made only when asked for: a bag holds exactly the members named, and nothing is defaulted
 * (a files capability needs its root; a seeded random source needs its seed; a log needs its writer).
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {capabilities} from '../../index';
import type {
    Capabilities,
    ClockCapability,
    EnvironmentCapability,
    FilesCapability,
    NetworkCapability,
    NetworkRequest,
    ObservabilityCapability,
    RandomnessCapability,
} from '../../index';

/** Which capabilities to make, and what each needs. A member left out is not in the bag. */
export interface NodeCapabilityOptions {
    /** A file system rooted at `root`; scope patterns are read relative to the root's real path. */
    readonly files?: {readonly root: string};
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

function filesAt(root: string): FilesCapability {
    if (typeof root !== 'string' || root === '')
        throw new TypeError('nodeCapabilities: files.root must be a path');
    const rootReal = fs.realpathSync.native(path.resolve(root));
    const at = (p: string) => path.resolve(rootReal, p);
    return {
        locate(p) {
            const rel = path.relative(rootReal, realPath(at(p)));
            if (rel === '') return '';
            if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
            return rel.split(path.sep).join('/');
        },
        exists: p => fs.existsSync(at(p)),
        read: p => fs.promises.readFile(at(p), 'utf8'),
        readSync: p => fs.readFileSync(at(p), 'utf8'),
        write: (p, data) => fs.promises.writeFile(at(p), data),
        writeSync: (p, data) => fs.writeFileSync(at(p), data),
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

const environment: EnvironmentCapability = {
    get: name => process.env[name],
    set: (name, value) => {
        process.env[name] = value;
    },
};

const network: NetworkCapability = {
    async request(url: string, init?: NetworkRequest) {
        const response = await fetch(url, {method: init?.method, headers: init?.headers, body: init?.body});
        return {status: response.status, body: await response.text()};
    },
};

/**
 * Make a capability bag from Node's file system, clock, random sources, environment, network and a log writer
 * (DEC-139). Pass it to a step whose contract declares `effects`; every use is checked against the declaration.
 */
export function nodeCapabilities(options: NodeCapabilityOptions): Capabilities {
    if (!options || typeof options !== 'object') throw new TypeError('nodeCapabilities: expected options');
    const bag: {-readonly [K in keyof Capabilities]: Capabilities[K]} = {};
    if (options.files) bag.files = filesAt(options.files.root);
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
    return capabilities(bag);
}
