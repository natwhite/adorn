/**
 * Record mode's isolation of a step that reaches no world (DEC-181; Hence lane FIX-52, Hence GAP-655 (1)), each test
 * failing on the tree before it: a step declaring `effects: []` handed state out by identity (which object it returned,
 * a private field stamped onto its result or onto an argument), which every encoding of the record agrees on.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {remoteRun, serveRemote, startRecording, type RemoteChannel} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-iso-'));
    fs.mkdirSync(path.join(root, 'io', 'in'), {recursive: true});
    fs.mkdirSync(path.join(root, 'io', 'out'));
    fs.writeFileSync(path.join(root, 'io', 'in', 'inputs.json'), '{"items":[4,5,6]}');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

function jsonChannel(host: ReturnType<typeof serveRemote>): RemoteChannel {
    const wire = (m: unknown) => JSON.parse(JSON.stringify(m)) as unknown;
    return {
        send: m => void host.handle(wire(m)),
        ask: m => wire(host.handle(wire(m))) as ReturnType<RemoteChannel['ask']>,
    };
}

async function recordIsolated(run: (bags: Bags) => unknown, isolate = true) {
    const recording = startRecording({bags: {io: {root: path.join(root, 'io'), roles: ROLES}}, build: BUILD});
    const host = serveRemote(recording);
    // Typed loosely so the test compiles, and fails by behaviour, on the tree before DEC-181 (no options).
    const remote = remoteRun as (c: RemoteChannel, o?: {isolate?: boolean}) => ReturnType<typeof remoteRun>;
    const child = remote(jsonChannel(host), {isolate});
    const childBags = child.bags([{id: 'io', members: ['files']}]);
    setCallRecorder(child.recorder);
    let exitCode = 0;
    let error: unknown;
    try {
        await run(childBags);
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(null);
    }
    child.end({exitCode, ...(error !== undefined ? {error} : {})});
    return recording.finish(host.ended()!);
}

// A private field stamped onto an object the class did not make (Hence FIX-51's `stamp`).
class Base {
    constructor(o: object) {
        return o;
    }
}
class Stamp extends Base {
    #n: number;
    constructor(o: object, n: number) {
        super(o);
        this.#n = n;
    }
    static read(o: object): number {
        return #n in o ? (o as Stamp).#n : -1;
    }
}
const stamp = (o: object, n: number): void => void new Stamp(o, n);

describe('a step declaring effects: [] shares no object with its caller (DEC-181)', () => {
    it('the caller receives a fresh copy, never a module constant the step returned (identity-constant)', async () => {
        const SAMPLE = {k: 1};
        let state = 0;
        const count = contract({params: [Defined()], effects: []}, function count(label: string) {
            return {label, tag: state > 0 ? SAMPLE : {k: 1}};
        });
        const seen: boolean[] = [];
        const record = await recordIsolated(() => {
            state = 3;
            seen.push(count('same').tag === SAMPLE);
        });
        expect(seen).toEqual([false]);
        expect(record[record.length - 1]).toMatchObject({kind: 'summary', complete: true});
        // The record holds what the step returned; the caller's copy equals it.
        expect(record.find(e => e.kind === 'return')).toMatchObject({value: {label: 'same', tag: {k: 1}}});
    });

    it('a private field stamped onto the result does not reach the caller (stamp)', async () => {
        const count = contract({params: [Defined()], effects: []}, function count(label: string) {
            const r = {label};
            stamp(r, 3);
            return r;
        });
        const read: number[] = [];
        await recordIsolated(() => {
            const r = count('same');
            read.push(Stamp.read(r), Object.isFrozen(r) ? 1 : 0);
        });
        expect(read).toEqual([-1, 1]);
    });

    it('a private field the step stamps onto its argument does not reach the caller’s object', async () => {
        const count = contract({params: [Defined()], effects: []}, function count(o: {label: string}) {
            stamp(o, 3);
            return o.label;
        });
        const read: number[] = [];
        await recordIsolated(() => {
            const mine = {label: 'same'};
            count(mine);
            read.push(Stamp.read(mine));
        });
        expect(read).toEqual([-1]);
    });

    it('the caller’s private field on an argument does not reach the step', async () => {
        const seen: number[] = [];
        const count = contract({params: [Defined()], effects: []}, function count(o: {label: string}) {
            seen.push(Stamp.read(o));
            return 0;
        });
        await recordIsolated(() => {
            const mine = {label: 'same'};
            stamp(mine, 7);
            count(mine);
        });
        expect(seen).toEqual([-1]);
    });

    it('an asynchronous step’s caller receives a fresh copy too', async () => {
        const SAMPLE = {k: 1};
        const count = contract({params: [Defined()], effects: []}, async function count(label: string) {
            await Promise.resolve();
            return {label, tag: SAMPLE};
        });
        const seen: boolean[] = [];
        await recordIsolated(async () => {
            const r = await count('same');
            seen.push(r.tag === SAMPLE, r.tag.k === 1);
        });
        expect(seen).toEqual([false, true]);
    });

    it('a built-in error is thrown anew, with its kind, message and code', async () => {
        const kept = Object.assign(new RangeError('too big'), {code: 'E_BIG'});
        const check = contract({params: [Defined()], effects: []}, function check(n: number): number {
            if (n > 1) throw kept;
            return n;
        });
        const caught: unknown[] = [];
        await recordIsolated(() => {
            try {
                check(2);
            } catch (e) {
                caught.push(e);
            }
        });
        expect(caught).toHaveLength(1);
        expect(caught[0]).not.toBe(kept);
        expect(caught[0]).toBeInstanceOf(RangeError);
        expect(caught[0]).toMatchObject({message: 'too big', code: 'E_BIG'});
    });

    it('a this is refused: the record does not hold one', async () => {
        const count = contract(
            {params: [Defined()], effects: []},
            function count(this: unknown, label: string) {
                if (this && typeof this === 'object') stamp(this, 3);
                return label;
            },
        );
        const caught: unknown[] = [];
        const mine = {};
        await recordIsolated(() => {
            try {
                count.call(mine, 'same');
            } catch (e) {
                caught.push(e);
            }
        });
        expect(caught[0]).toBeInstanceOf(TypeError);
        expect(String((caught[0] as Error).message)).toMatch(/its this is not held in full/);
        expect(Stamp.read(mine)).toBe(-1);
    });
});

describe('what the record does not hold in full is refused, not handed over (fail-closed)', () => {
    it('a returned function is refused with a TypeError; the record still holds the return, and says why', async () => {
        const make = contract({params: [Defined()], effects: []}, function make(n: number) {
            return () => n;
        });
        const caught: unknown[] = [];
        const record = await recordIsolated(() => {
            try {
                make(1);
            } catch (e) {
                caught.push(e);
            }
        });
        expect(caught[0]).toBeInstanceOf(TypeError);
        // DEC-182: the caller's text is constant; why is in the record.
        expect(String((caught[0] as Error).message)).toMatch(/its outcome is not held in full by the record/);
        expect(record.find(e => e.kind === 'return')).toMatchObject({
            refused: expect.stringMatching(/what it returned: .*function/),
        });
    });

    it('a class instance, an object of null prototype and bytes are refused', async () => {
        class Box {
            constructor(readonly n: number) {}
        }
        const outs: Array<() => unknown> = [
            () => new Box(1),
            () => Object.assign(Object.create(null) as object, {n: 1}),
            () => new Uint8Array([1]),
        ];
        const give = contract({params: [Defined()], effects: []}, function give(i: number) {
            return outs[i]();
        });
        const caught: unknown[] = [];
        await recordIsolated(() => {
            for (let i = 0; i < outs.length; i++) {
                try {
                    give(i);
                } catch (e) {
                    caught.push(e);
                }
            }
        });
        expect(caught.map(e => e instanceof TypeError)).toEqual([true, true, true]);
    });

    it('an error of the step’s own class, or with a cause, is refused', async () => {
        class Mine extends Error {}
        const fail = contract({params: [Defined()], effects: []}, function fail(i: number): number {
            throw i === 0 ? new Mine('mine') : Object.assign(new Error('caused'), {cause: 1});
        });
        const caught: unknown[] = [];
        await recordIsolated(() => {
            for (const i of [0, 1]) {
                try {
                    fail(i);
                } catch (e) {
                    caught.push(e);
                }
            }
        });
        expect(
            caught.map(e => e instanceof TypeError && /not held in full/.test((e as Error).message)),
        ).toEqual([true, true]);
    });

    it('an argument the record does not hold in full is refused before the body runs', async () => {
        let ran = false;
        const use = contract({params: [Defined()], effects: []}, function use(f: () => number) {
            ran = true;
            return f();
        });
        const caught: unknown[] = [];
        await recordIsolated(() => {
            try {
                use(() => 1);
            } catch (e) {
                caught.push(e);
            }
        });
        expect(ran).toBe(false);
        expect(String((caught[0] as Error).message)).toMatch(/its argument 0 is not held in full/);
    });
});

describe('what isolation leaves as it was', () => {
    it('a step that declares effects is not isolated: its caller receives its own object', async () => {
        const SAMPLE = {k: 1};
        const look = contract(
            {
                params: [Defined(), Defined()],
                effects: [{world: 'files', access: ['read'], scope: {paths: ['in/inputs.json']}}],
            },
            async function look(io: Capabilities, _label: string) {
                await io.files!.read('in/inputs.json');
                return SAMPLE;
            },
        );
        const seen: boolean[] = [];
        await recordIsolated(async bags => {
            seen.push((await look(bags.io, 'x')) === SAMPLE);
        });
        expect(seen).toEqual([true]);
    });

    it('without isolate, record mode hands the caller the step’s own object, as before', async () => {
        const SAMPLE = {k: 1};
        const count = contract({params: [Defined()], effects: []}, function count(_n: number) {
            return SAMPLE;
        });
        const seen: boolean[] = [];
        await recordIsolated(() => {
            seen.push(count(1) === SAMPLE);
        }, false);
        expect(seen).toEqual([true]);
    });

    it('plain data with a part named twice, a map, a set and a date are handed over as copies equal to them', async () => {
        const part = {n: 1};
        const give = contract({params: [Defined()], effects: []}, function give(_n: number) {
            return {a: part, b: part, m: new Map([['k', 1]]), s: new Set([2]), d: new Date(0)};
        });
        const got: unknown[] = [];
        const record = await recordIsolated(() => {
            got.push(give(1));
        });
        expect(got[0]).toEqual({
            a: {n: 1},
            b: {n: 1},
            m: new Map([['k', 1]]),
            s: new Set([2]),
            d: new Date(0),
        });
        expect((got[0] as {a: unknown}).a).not.toBe(part);
        expect(record[record.length - 1]).toMatchObject({kind: 'summary', complete: true});
    });
});
