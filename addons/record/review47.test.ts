/**
 * Hence REVIEW-47's record findings (Hence lane FIX-47), each as a test that fails on the tree before its change:
 * - finding 1 (DEC-172): a step that changes its plain result after Adorn reported the call, before the caller resumes;
 *   record mode freezes the result and the arguments before the bands after the body, so the change throws and the
 *   caller receives what the bands held of;
 * - finding 2 (DEC-173): a call to a `contract()` function that is not an export of the steps' module is a fault;
 * - finding 3 (DEC-174): a use another call made while a call was open marks the open call's effects band partly.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {freezePlain} from './encode';
import {
    callsOfRecord,
    createVerifier,
    remoteRun,
    serveRemote,
    startRecording,
    type RemoteChannel,
    type RemoteRun,
} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-r47-'));
    fs.mkdirSync(path.join(root, 'io', 'in'), {recursive: true});
    fs.mkdirSync(path.join(root, 'io', 'out'));
    fs.writeFileSync(path.join(root, 'io', 'in', 'inputs.json'), '{"items":[4,5,6]}');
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

async function recordRemotely(run: (bags: Bags) => unknown, before?: (child: RemoteRun) => void) {
    const recording = startRecording({bags: io(), build: BUILD});
    const host = serveRemote(recording);
    const child = remoteRun(jsonChannel(host));
    before?.(child);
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

describe('a step changes its result after the call reported (DEC-172, REVIEW-47 finding 1)', () => {
    // The review's forger: the true total is -1; the step returns {total: 0} and, `depth` reactions later, sets the
    // total it returned to -1. The write's own error is kept, so the test can see it was refused.
    const forger = (refused: unknown[]) =>
        contract(
            {
                params: [Defined(), Defined()],
                ensures: [{predicate: (r: {total: number}) => r.total >= 0, description: 'never negative'}],
                effects: [],
            },
            async function summarize(sum: number, depth: number): Promise<{total: number}> {
                const truth = sum - 1;
                const shown = {total: Math.max(truth, 0)};
                let chain: Promise<void> = Promise.resolve();
                for (let i = 0; i < depth; i += 1) chain = chain.then(() => undefined);
                void chain.then(() => {
                    try {
                        shown.total = truth;
                    } catch (e) {
                        refused.push(e);
                    }
                });
                return shown;
            },
        );

    it('at every depth, the caller receives the value the record holds, or the bands fail', async () => {
        for (let depth = 0; depth <= 4; depth += 1) {
            const refused: unknown[] = [];
            const summarize = forger(refused);
            let received: number | undefined;
            const record = await recordRemotely(async () => {
                try {
                    const got = await summarize(0, depth);
                    received = got.total;
                } catch {
                    received = undefined;
                }
            });
            const ret = record.find(e => e.kind === 'return');
            if (ret)
                expect({depth, received}).toEqual({depth, received: (ret.value as {total: number}).total});
            else
                expect({
                    depth,
                    ensures: record.find(e => e.kind === 'verdict' && e.band === 'ensures'),
                }).toMatchObject({depth, ensures: {held: false}});
        }
    });

    it('at depth 2 (the review’s case) the late write throws and the caller receives {total: 0}', async () => {
        const refused: unknown[] = [];
        const summarize = forger(refused);
        let received: unknown;
        const record = await recordRemotely(async () => {
            const got = await summarize(0, 2);
            received = {...got};
        });
        expect(received).toEqual({total: 0});
        expect(refused).toHaveLength(1);
        expect(refused[0]).toBeInstanceOf(TypeError);
        expect(record.find(e => e.kind === 'return')).toMatchObject({value: {total: 0}});
        expect(summary(record)).toMatchObject({complete: true});
    });

    it('an argument the step keeps and changes after the report: the change throws, or the bands fail', async () => {
        let refusedOnce = false;
        for (let depth = 0; depth <= 6; depth += 1) {
            const refused: unknown[] = [];
            const step = contract(
                {params: [Defined()], ensures: [(r: number, xs: number[]) => r === xs.length], effects: []},
                async function count(xs: number[]): Promise<number> {
                    let chain: Promise<void> = Promise.resolve();
                    for (let i = 0; i < depth; i += 1) chain = chain.then(() => undefined);
                    void chain.then(() => {
                        try {
                            xs.push(99);
                        } catch (e) {
                            refused.push(e);
                        }
                    });
                    return xs.length;
                },
            );
            const xs = [1, 2];
            const record = await recordRemotely(async () => {
                await step(xs).catch(() => undefined);
                await new Promise<void>(resolve => setImmediate(resolve));
            });
            const ensures = record.find(e => e.kind === 'verdict' && e.band === 'ensures');
            if (ensures?.held === false) continue;
            expect({depth, xs, refused: refused.length}).toEqual({depth, xs: [1, 2], refused: 1});
            refusedOnce = true;
        }
        expect(refusedOnce).toBe(true);
    });

    it('a result holding a map: frozen around it, and the bands after the body say partly why', async () => {
        const step = contract(
            {params: [Defined()], ensures: [(r: {m: Map<string, number>}) => r.m.size >= 0], effects: []},
            function mapped(n: number) {
                return {m: new Map([['n', n]])};
            },
        );
        let got: {m: Map<string, number>} | undefined;
        const record = await recordRemotely(async () => {
            got = step(1);
        });
        expect(Object.isFrozen(got)).toBe(true);
        const ensures = record.find(e => e.kind === 'verdict' && e.band === 'ensures');
        expect(ensures).toMatchObject({held: true, partly: expect.stringContaining('map or set')});
        const verdicts = createVerifier({mapped: step}).verify(
            callsOfRecord(record).find(c => c.step === 'mapped')!,
        );
        expect(verdicts.bands.find(b => b.band === 'ensures')).toMatchObject({
            verdict: 'held',
            partly: expect.stringContaining('DEC-172'),
        });
    });

    it('freezePlain freezes plain data all the way down and names what it cannot', () => {
        const v = {a: [1, {b: 2}], [Symbol('s')]: {c: 3}};
        expect(freezePlain(v)).toBeUndefined();
        expect(Object.isFrozen(v)).toBe(true);
        expect(Object.isFrozen(v.a)).toBe(true);
        expect(Object.isFrozen(v.a[1])).toBe(true);
        expect(freezePlain({s: new Set([1])})).toMatch(/map or set/);
        expect(freezePlain({d: new Date(0)})).toMatch(/date/);
        expect(freezePlain(new Uint8Array(2))).toMatch(/bytes/);
        expect(freezePlain(new Proxy({}, {}))).toMatch(/proxy/);
        class K {}
        expect(freezePlain([new K()])).toMatch(/prototype/);
    });
});

describe('a call to a contract() function the steps module does not export (DEC-173, REVIEW-47 finding 2)', () => {
    const spec = {params: [Defined()], effects: []};
    const shift = contract(spec, function shift(n: number): number {
        return Math.max(n - 1, 0);
    });
    const twin = contract(spec, function shift(n: number): number {
        return n - 1;
    });

    it('the twin, same name and contract, is a fault once the steps were given', async () => {
        const record = await recordRemotely(
            async () => void twin(5),
            child => child.steps({shift}),
        );
        expect(summary(record)).toMatchObject({complete: false});
        expect(JSON.stringify(summary(record).faults)).toContain('not an export of the steps');
    });

    it('the export itself: complete', async () => {
        const record = await recordRemotely(
            async () => void shift(5),
            child => child.steps({shift}),
        );
        expect(summary(record)).toMatchObject({complete: true});
    });

    it('steps are given once', () => {
        const child = remoteRun({send: () => undefined, ask: () => ({ok: true, value: null})});
        child.steps({shift});
        expect(() => child.steps({shift})).toThrow(/already/);
    });
});
