/**
 * The frame-rule vectors (DEC-139, `test/vectors/effects.json`), each run through the three paths that enforce a
 * declared effect set: `contract.checked` (the verdict as data), `contract()` and `@Effects` (routed through the
 * violation policy). The paths must agree on the verdict and on the first violation's facts.
 */

import * as fs from 'fs';
import * as path from 'path';
import {Contracts, Effects, contract, setViolationPolicy} from '../index';
import type {Capabilities, EffectCapability} from '../index';
import {resetConfiguration} from '../src/Core/Configuration';
import {memoryCapabilities, memoryWorld} from './fixtures/memoryCapabilities';

interface Step {
    readonly op: string;
    readonly path?: string;
    readonly data?: string;
    readonly name?: string;
    readonly value?: string;
    readonly url?: string;
    readonly channel?: string;
    readonly message?: string;
    readonly await?: boolean;
}

interface Case {
    readonly name: string;
    readonly effects: EffectCapability[];
    readonly files?: Record<string, string>;
    readonly async?: boolean;
    readonly catch?: boolean;
    readonly steps: Step[];
    readonly expect: {readonly ok: boolean; readonly band?: string; readonly index?: number};
    readonly facts?: Record<string, unknown>;
    readonly after?: Record<string, string>;
}

const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', 'effects.json'), 'utf8')) as {
    format: string;
    version: number;
    cases: Case[];
};

/** One step through the bag: the operation named, with the case's arguments. */
function perform(caps: Capabilities, s: Step): unknown {
    const [world, op] = s.op.split('.');
    const cap = (caps as Record<string, Record<string, (...a: unknown[]) => unknown>>)[world];
    const args: unknown[] = {
        files: [s.path, s.data],
        clock: [],
        randomness: [],
        environment: [s.name, s.value],
        network: [s.url],
        observability: [s.channel, s.message],
    }[world] as unknown[];
    return cap[op](...args.filter(a => a !== undefined));
}

/** The step a case describes: sync, or async awaiting each asynchronous use unless told not to. */
function stepOf(c: Case): (caps: Capabilities) => unknown {
    if (c.async) {
        return async (caps: Capabilities) => {
            for (const s of c.steps) {
                try {
                    const out = perform(caps, s);
                    if (s.await !== false) await out;
                } catch (e) {
                    if (!c.catch) throw e;
                }
            }
            return 'done';
        };
    }
    return (caps: Capabilities) => {
        for (const s of c.steps) {
            try {
                perform(caps, s);
            } catch (e) {
                if (!c.catch) throw e;
            }
        }
        return 'done';
    };
}

/** Run, then wait one turn so a refused asynchronous use's rejection and a late write have landed. */
async function outcome(run: () => unknown): Promise<{threw: boolean; error?: unknown}> {
    try {
        await run();
        return {threw: false};
    } catch (error) {
        return {threw: true, error};
    }
}

afterEach(() => resetConfiguration());

describe('effects vectors (DEC-139)', () => {
    it('the file states its format and version', () => {
        expect(file.format).toBe('adorn.effects-vectors');
        expect(file.version).toBe(1);
        expect(file.cases.length).toBeGreaterThan(0);
    });

    describe.each(file.cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
        const spec = {params: [Contracts.defined()], effects: c.effects};

        it('contract.checked returns the expected verdict and facts', async () => {
            const world = memoryWorld(c.files);
            const verdict = (await contract.checked(spec, stepOf(c))(memoryCapabilities(world))) as Record<
                string,
                unknown
            >;
            expect(verdict.ok).toBe(c.expect.ok);
            if (!c.expect.ok) {
                expect(verdict.band).toBe(c.expect.band);
                expect(verdict.index).toBe(c.expect.index);
                expect(verdict.facts).toMatchObject(c.facts as object);
            }
            if (c.after) expect(Object.fromEntries(world.files)).toEqual(c.after);
        });

        it('contract() routes the same first violation through the policy', async () => {
            const routed: unknown[] = [];
            setViolationPolicy(v => {
                routed.push((v as {facts?: unknown}).facts);
                throw v;
            });
            const world = memoryWorld(c.files);
            const fn = contract(spec, stepOf(c));
            const result = await outcome(() => fn(memoryCapabilities(world)));
            expect(result.threw).toBe(!c.expect.ok);
            if (!c.expect.ok) expect(routed[0]).toMatchObject(c.facts as object);
            else expect(routed).toEqual([]);
        });

        it('@Effects routes the same first violation through the policy', async () => {
            const routed: unknown[] = [];
            setViolationPolicy(v => {
                routed.push((v as {facts?: unknown}).facts);
                throw v;
            });
            const body = stepOf(c);
            class Step {
                @Effects(c.effects)
                run(caps: Capabilities): unknown {
                    return body(caps);
                }
            }
            const world = memoryWorld(c.files);
            const result = await outcome(() => new Step().run(memoryCapabilities(world)));
            expect(result.threw).toBe(!c.expect.ok);
            if (!c.expect.ok) expect(routed[0]).toMatchObject(c.facts as object);
            else expect(routed).toEqual([]);
        });
    });
});
