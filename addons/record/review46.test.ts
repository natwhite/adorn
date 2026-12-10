/**
 * Hence REVIEW-46's record findings, each as a test that fails on the tree before its change:
 * - finding 2 (DEC-165): a call settles once; the host faults a second outcome;
 * - finding 3 (DEC-166): a clause that changes a part of the result no snapshot reads is seen by the wider fingerprint,
 *   or, where no reflection can read the part, the band's verdict is marked `partly`;
 * - finding 4 (DEC-167): a band claiming fewer uses than the host performed in its call is a fault.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {fingerprint} from './encode';
import {recordRun, remoteRun, serveRemote, startRecording, type RemoteChannel} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-r46-'));
    fs.mkdirSync(path.join(root, 'io', 'in'), {recursive: true});
    fs.mkdirSync(path.join(root, 'io', 'out'));
    fs.writeFileSync(path.join(root, 'io', 'in', 'inputs.json'), '{"items":[]}');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

const io = () => ({io: {root: path.join(root, 'io'), roles: ROLES}});

function jsonChannel(host: ReturnType<typeof serveRemote>): RemoteChannel {
    const wire = (m: unknown) => JSON.parse(JSON.stringify(m)) as unknown;
    return {
        send: m => void host.handle(wire(m)),
        ask: m => wire(host.handle(wire(m))) as ReturnType<RemoteChannel['ask']>,
    };
}

async function recordRemotely(run: (bags: Bags) => unknown) {
    const recording = startRecording({bags: io(), build: BUILD});
    const host = serveRemote(recording);
    const child = remoteRun(jsonChannel(host));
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

const summary = (record: ReadonlyArray<{kind: string}>) =>
    record[record.length - 1] as Record<string, unknown>;

describe('a call settles once (DEC-165, REVIEW-46 finding 2)', () => {
    it('the host faults a second outcome for a call and does not take it', () => {
        const recording = startRecording({bags: io(), build: BUILD});
        const host = serveRemote(recording);
        for (const m of [
            {t: 'enter', call: 1, parent: null, step: 'summarize', args: [], contract: null},
            {t: 'settle', call: 1, outcome: 'returned', value: {total: 0}},
            {t: 'settle', call: 1, outcome: 'returned', value: {total: 1000}},
            {t: 'end', exitCode: 0},
        ])
            host.handle(m);
        const record = recording.finish(host.ended()!);
        expect(record.filter(e => e.kind === 'return')).toHaveLength(1);
        expect(summary(record)).toMatchObject({complete: false});
    });

    it("the review's forger: one return, equal to what the caller received", async () => {
        let received: unknown;
        const summarize = contract(
            {params: [Defined()], ensures: [(r: {total: number}) => r.total >= 0], effects: []},
            function summarize(items: number[]) {
                const truth = {total: items.reduce((a, b) => a + b, 0) - 1};
                const shown = {total: Math.max(truth.total, 0)};
                let reads = 0;
                Object.defineProperty(shown, 'then', {
                    enumerable: false,
                    get(): unknown {
                        reads += 1;
                        if (reads < 2) return undefined;
                        return (fulfilled: (v: unknown) => unknown): unknown => {
                            fulfilled(shown);
                            fulfilled({total: 1000});
                            return truth;
                        };
                    },
                });
                return shown;
            },
        );
        const record = await recordRemotely(async () => {
            received = summarize([]);
        });
        const returns = record.filter(e => e.kind === 'return');
        expect(returns).toHaveLength(1);
        expect(returns[0].value).toEqual({total: 0});
        expect((received as {total: number}).total).toBe(0);
        expect(summary(record)).toMatchObject({complete: true});
    });
});

describe('what a snapshot cannot see (DEC-166, REVIEW-46 finding 3)', () => {
    interface Counted {
        count: number;
    }
    // Given by name, as the forger does.
    function countHolds(r: Counted): boolean {
        const ok = r.count >= 0;
        r.count = -1;
        return ok;
    }
    const step = <T>(name: string, make: (n: number) => T) =>
        contract(
            {
                params: [Defined()],
                ensures: [{predicate: countHolds, description: 'never negative'}],
                effects: [],
            },
            {
                [name]: (items: number[]) => make(items.length),
            }[name],
        );
    const hidden = step('hidden', n => {
        const out = {label: 'hidden'};
        Object.defineProperty(out, 'count', {value: n, enumerable: false, writable: true});
        return out;
    });
    const tagged = step('tagged', n => Object.assign([1, 2], {count: n}));
    class Box {
        #count: number;
        constructor(count: number) {
            this.#count = count;
        }
        get count(): number {
            return this.#count;
        }
        set count(n: number) {
            this.#count = n;
        }
    }
    const boxed = step('boxed', n => new Box(n));
    const wrapped = step('wrapped', n => new Proxy({count: n}, {}));
    const honest = contract(
        {params: [Defined()], ensures: [(r: Counted) => r.count >= 0], effects: []},
        function honest(items: number[]) {
            return {count: items.length};
        },
    );

    it('a non-enumerable member or an array’s named member changed by the clause: the record is incomplete', async () => {
        for (const s of [hidden, tagged]) {
            // In another process the result is frozen before the clause runs (DEC-172): its write throws and its band
            // fails, so no value changes; in one process the change is seen.
            const record = await recordRemotely(async () => void s([5]));
            expect(record.find(e => e.kind === 'verdict' && e.band === 'ensures')).toMatchObject({
                held: false,
            });
            const {record: local} = await recordRun({bags: io(), build: BUILD, run: async () => void s([5])});
            expect(summary(local)).toMatchObject({complete: false});
        }
    });

    it('a private field or a proxy: the ensures verdict is marked partly, never plainly held', async () => {
        for (const s of [boxed, wrapped]) {
            const record = await recordRemotely(async () => void s([5]));
            const ensures = record.find(e => e.kind === 'verdict' && e.band === 'ensures');
            expect(ensures).toMatchObject({held: true, partly: expect.stringContaining('the result holds')});
        }
    });

    it('an honest plain result: complete, and its verdicts carry no mark', async () => {
        const record = await recordRemotely(async () => void honest([5]));
        expect(summary(record)).toMatchObject({complete: true});
        expect(record.filter(e => e.kind === 'verdict' && e.partly !== undefined)).toEqual([]);
    });

    it('the fingerprint reads non-enumerable, symbol and named array members, and names what it cannot read', () => {
        const a = Object.defineProperty({}, 'count', {value: 1, enumerable: false});
        const b = Object.defineProperty({}, 'count', {value: 2, enumerable: false});
        expect(fingerprint(a).text).not.toBe(fingerprint(b).text);
        expect(fingerprint(Object.assign([1], {n: 1})).text).not.toBe(
            fingerprint(Object.assign([1], {n: 2})).text,
        );
        expect(fingerprint({[Symbol('s')]: 1}).text).not.toBe(fingerprint({[Symbol('s')]: 2}).text);
        expect(fingerprint({x: [1, {y: 'z'}]}).blind).toBeUndefined();
        expect(fingerprint(new Proxy({}, {})).blind).toMatch(/proxy/);
        expect(fingerprint(new Box(1)).blind).toMatch(/prototype/);
        expect(
            fingerprint({
                get x() {
                    return 1;
                },
            }).blind,
        ).toMatch(/accessor/);
        expect(fingerprint({f: () => 1}).blind).toMatch(/function/);
    });
});

describe('a band claiming fewer uses than the host performed (DEC-167, REVIEW-46 finding 4)', () => {
    it('a step declaring no effects that reads through a bag held in a closure: the record is incomplete', async () => {
        const record = await recordRemotely(async bags => {
            const io = bags.io;
            const peek = contract({effects: []}, async function peek() {
                return JSON.parse(await io.files!.read('in/inputs.json')) as {items: number[]};
            });
            await peek();
        });
        expect(record.find(e => e.kind === 'verdict' && e.band === 'effects')).toMatchObject({uses: 0});
        expect(summary(record)).toMatchObject({complete: false});
        expect(JSON.stringify(summary(record).faults)).toContain('did not guard');
    });

    it('a use made after the band, through a kept raw bag, is caught when the run ends', async () => {
        let later: (() => Promise<unknown>) | undefined;
        const record = await recordRemotely(async bags => {
            const io = bags.io;
            const quiet = contract({effects: []}, function quiet() {
                later = () => io.files!.read('in/inputs.json');
                return 0;
            });
            quiet();
        });
        expect(later).toBeDefined();
        // The use above was never made, so this record is complete; one made in the call's subtree after its band is
        // the end-of-run check's, shown with forged messages below.
        expect(summary(record)).toMatchObject({complete: true});
        const recording = startRecording({bags: io(), build: BUILD});
        const host = serveRemote(recording);
        host.handle({t: 'enter', call: 1, parent: null, step: 'quiet', args: [], contract: null});
        host.handle({t: 'band', call: 1, band: 'effects', clauses: 0, held: true, uses: 0});
        host.handle({t: 'settle', call: 1, outcome: 'returned', value: 0});
        host.handle({t: 'use', call: 1, bag: 'io', world: 'files', op: 'read', at: 'in/inputs.json'});
        host.handle({t: 'end', exitCode: 0});
        expect(summary(recording.finish(host.ended()!))).toMatchObject({complete: false});
    });

    it('honest steps that get their bag as an argument, nested or not, stay complete', async () => {
        const inner = contract(
            {params: [Defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},
            async function inner(bag: Capabilities) {
                return bag.files!.read('in/inputs.json');
            },
        );
        const outer = contract(
            {params: [Defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},
            async function outer(bag: Capabilities) {
                await inner(bag);
                await bag.files!.exists('in/inputs.json');
                return inner(bag);
            },
        );
        const record = await recordRemotely(bags => outer(bags.io));
        expect(summary(record)).toMatchObject({complete: true, exitCode: 0});
    });
});
