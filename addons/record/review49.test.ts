/**
 * Hence REVIEW-49's record findings (Hence lane FIX-49), each as a test that fails on the tree before its change:
 * - finding 2 (DEC-176): record mode freezes a call's plain arguments on entry, so whether an argument is frozen tells
 *   the step nothing about who called it (the run's program, the grader's fuzzer);
 * - finding 1 (DEC-177): `callAgain` calls a step that reaches no world again on a recorded call's arguments, and says
 *   whether its outcome is the recorded one, so a result carried in from an earlier call's state shows as a difference.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {
    callAgain,
    freezePlain,
    rawTargetOf,
    callsOfRecord,
    remoteRun,
    serveRemote,
    startRecording,
    type RecordedCall,
    type RemoteChannel,
} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-r49-'));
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

async function recordRemotely(run: (bags: Bags) => unknown) {
    const recording = startRecording({bags: {io: {root: path.join(root, 'io'), roles: ROLES}}, build: BUILD});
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

describe('the arguments are frozen on entry (DEC-176, REVIEW-49 finding 2)', () => {
    it('a step sees its plain argument frozen, though the program built it unfrozen', async () => {
        const seen: boolean[] = [];
        const look = contract({params: [Defined()], effects: []}, function look(x: {n: number}): number {
            seen.push(Object.isFrozen(x));
            return x.n;
        });
        await recordRemotely(() => {
            const fresh = {n: 1};
            look(fresh);
        });
        expect(seen).toEqual([true]);
    });

    it('a step that changes its plain argument throws, and the call is recorded as thrown', async () => {
        const bump = contract({params: [Defined()], effects: []}, function bump(x: {n: number}): number {
            x.n += 1;
            return x.n;
        });
        const record = await recordRemotely(() => {
            try {
                bump({n: 1});
            } catch {
                // the change throws
            }
        });
        const thrown = record.find(e => e.kind === 'throw');
        expect(thrown).toMatchObject({error: {name: 'TypeError'}});
    });

    it('a nested call’s plain argument, made inside a step, is frozen inside the nested step too', async () => {
        const seen: boolean[] = [];
        const inner = contract({params: [Defined()], effects: []}, function inner(x: number[]): number {
            seen.push(Object.isFrozen(x));
            return x.length;
        });
        const outer = contract({params: [Defined()], effects: []}, function outer(n: number): number {
            return inner([n, n]);
        });
        await recordRemotely(() => void outer(2));
        expect(seen).toEqual([true]);
    });
});

describe('a step that reaches no world, called again (DEC-177, REVIEW-49 finding 1)', () => {
    /** REVIEW-49's `cell`: a closure's own variable carries what an earlier call read into a step declaring no world. */
    function cell() {
        const memo = (() => {
            let kept = '{"items":[]}';
            return {
                keep(text: string): void {
                    kept = text;
                },
                peek(): string {
                    return kept;
                },
            };
        })();
        const fetchFor = contract(
            {
                params: [Defined()],
                effects: [{world: 'files', access: ['read'], scope: {paths: ['in/inputs.json']}}],
            },
            async function fetchFor(io: Capabilities): Promise<number> {
                memo.keep(await io.files!.read('in/inputs.json'));
                return 0;
            },
        );
        const count = contract({params: [Defined()], effects: []}, function count(label: string) {
            return {label, items: (JSON.parse(memo.peek()) as {items: number[]}).items.length};
        });
        return {fetchFor, count};
    }

    it('a fresh copy of the step returns what its arguments give, not what the run returned: differs', async () => {
        const run = cell();
        const record = await recordRemotely(async bags => {
            await run.fetchFor(bags.io);
            run.count('same');
        });
        const counted = callsOfRecord(record).find(c => c.step === 'count')!;
        expect(counted.outcome).toEqual({kind: 'return', value: {label: 'same', items: 3}});
        const again = await callAgain(counted, cell().count as (...a: unknown[]) => unknown);
        expect(again.kind).toBe('differs');
        expect((again as {why: string}).why).toContain('"items":0');
    });

    it('a step whose result is a function of its arguments alone: same', async () => {
        const make = () =>
            contract({params: [Defined()], effects: []}, function double(n: number): {n: number} {
                return {n: n * 2};
            });
        const run = make();
        const record = await recordRemotely(() => void run(21));
        const [call] = callsOfRecord(record);
        expect(await callAgain(call, make() as (...a: unknown[]) => unknown)).toEqual({kind: 'same'});
    });

    it('an asynchronous step is awaited, and a throw compares by name and message', async () => {
        const make = () =>
            contract({params: [Defined()], effects: []}, async function check(n: number): Promise<number> {
                if (n < 0) throw new RangeError(`negative: ${n}`);
                return n;
            });
        const run = make();
        const record = await recordRemotely(async () => {
            await run(4);
            await run(-1).catch(() => undefined);
        });
        const calls = callsOfRecord(record);
        expect(calls.map(c => c.outcome?.kind)).toEqual(['return', 'throw']);
        for (const c of calls)
            expect(await callAgain(c, make() as (...a: unknown[]) => unknown)).toEqual({kind: 'same'});
        const swapped: RecordedCall = {...calls[1], outcome: {kind: 'return', value: -1}};
        expect((await callAgain(swapped, make() as (...a: unknown[]) => unknown)).kind).toBe('differs');
    });

    it('arguments the record cannot decode, a bag, or no outcome: not called', async () => {
        const fn = (): number => 1;
        const base: RecordedCall = {step: 's', args: [1], outcome: {kind: 'return', value: 1}};
        expect((await callAgain({...base, args: [{$function: 'f'}]}, fn)).kind).toBe('not called');
        expect((await callAgain({...base, args: [{$bag: 'io'}]}, fn)).kind).toBe('not called');
        expect((await callAgain({step: 's', args: [1]}, fn)).kind).toBe('not called');
        expect(await callAgain(base, fn)).toEqual({kind: 'same'});
    });
});

describe('the freeze is exported (DEC-178)', () => {
    it('freezes plain data deeply, as record mode does, and names what it cannot hold', () => {
        const plain = {a: [{b: 1}]};
        expect(freezePlain(plain)).toBeUndefined();
        expect(Object.isFrozen(plain) && Object.isFrozen(plain.a) && Object.isFrozen(plain.a[0])).toBe(true);
        expect(freezePlain({m: new Map()})).toMatch(/a map or set/);
    });
});

describe('rawTargetOf (DEC-179)', () => {
    it('gives the function a contract() wrapper wraps, unenforced, and undefined for anything else', async () => {
        const half = contract(
            {params: [Defined()], returns: Defined(), effects: []},
            function half(n: number): number {
                return n / 2;
            },
        );
        const raw = rawTargetOf(half)!;
        expect(raw(4)).toBe(2);
        expect(rawTargetOf(() => 1)).toBeUndefined();
        expect(rawTargetOf(42)).toBeUndefined();
        // A fuzz case the raw target returned is called again on the raw target and agrees; the wrapper would refuse it.
        const nonNegative = contract(
            {params: [Defined()], ensures: [(r: number) => r >= 0], effects: []},
            function neg(n: number): number {
                return -n;
            },
        );
        const recorded = {call: 1, step: 'neg', args: [3], outcome: {kind: 'return', value: -3}} as never;
        expect(await callAgain(recorded, rawTargetOf(nonNegative)!)).toEqual({kind: 'same'});
        expect((await callAgain(recorded, nonNegative as (...a: unknown[]) => unknown)).kind).toBe('differs');
    });
});
