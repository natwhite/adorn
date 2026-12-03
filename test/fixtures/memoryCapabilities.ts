/**
 * In-memory capabilities for the frame-rule tests (DEC-139): a file system held in a map, a fixed clock, a counting
 * random source, an environment map, a network that answers from a table, and a log that keeps its lines. No real
 * world is touched; the add-on's own tests (`addons/effects/*.test.ts`) use the Node ones.
 */

import {capabilities} from '../../index';
import type {Capabilities} from '../../index';

export interface MemoryWorld {
    readonly files: Map<string, string>;
    readonly env: Map<string, string>;
    readonly log: Array<{channel: string; message: string}>;
    readonly requests: string[];
}

const later = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** A root-relative path with `.` and `..` segments resolved; `undefined` when it leaves the root. */
function normalise(p: string): string | undefined {
    const out: string[] = [];
    for (const segment of p.replace(/\\/g, '/').split('/')) {
        if (segment === '' || segment === '.') continue;
        if (segment === '..') {
            if (out.length === 0) return undefined;
            out.pop();
        } else out.push(segment);
    }
    return out.join('/');
}

// eslint-disable-next-line adorn/contract-coverage -- test fixture: builds synthetic worlds for the effects tests
export function memoryWorld(
    files: Record<string, string> = {},
    env: Record<string, string> = {},
): MemoryWorld {
    return {files: new Map(Object.entries(files)), env: new Map(Object.entries(env)), log: [], requests: []};
}

// eslint-disable-next-line adorn/contract-coverage -- test fixture: the capability bag under test, not a contracted step
export function memoryCapabilities(world: MemoryWorld): Capabilities {
    const key = (p: string): string => {
        const n = normalise(p);
        if (n === undefined) throw new Error(`outside the root: ${p}`);
        return n;
    };
    const read = (p: string): string => {
        const v = world.files.get(key(p));
        if (v === undefined) throw new Error(`no such file: ${p}`);
        return v;
    };
    let draws = 0;
    return capabilities({
        files: {
            locate: p => normalise(p),
            locateEntry: p => normalise(p),
            exists: p => normalise(p) !== undefined && world.files.has(normalise(p) as string),
            // The asynchronous operations finish on a later turn, as real I/O does, so one a step does not await is
            // still pending when the step settles.
            read: async p => {
                await later();
                return read(p);
            },
            readSync: p => read(p),
            write: async (p, d) => {
                const k = key(p);
                await later();
                world.files.set(k, d);
            },
            writeSync: (p, d) => {
                world.files.set(key(p), d);
            },
            remove: async p => {
                const k = key(p);
                await later();
                world.files.delete(k);
            },
            removeSync: p => {
                world.files.delete(key(p));
            },
        },
        clock: {now: () => 1_700_000_000_000, monotonic: () => 42},
        randomness: {source: 'seeded', next: () => (draws++ % 10) / 10},
        environment: {
            get: name => world.env.get(name),
            set: (name, value) => void world.env.set(name, value),
        },
        network: {
            request: async url => {
                await later();
                world.requests.push(url);
                return {status: 200, body: 'ok'};
            },
        },
        observability: {write: (channel, message) => void world.log.push({channel, message})},
    });
}
