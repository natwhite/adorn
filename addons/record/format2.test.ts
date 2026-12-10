/**
 * Record format `/2` (DEC-170; Hence DEC-530, GAP-480): what a verifier in another process needs to judge a call again
 * from the record alone.
 *
 * - A use asked for through an asynchronous member carries `pending`, and `world.done` says when it finished: a step
 *   that settles before its use finished is judged `unfinished` by the verifier, as its frame judged it.
 * - A `throw` after the bands past the body carries the result they were given (`judged`): `returns` and `ensures` of
 *   such a call are judged again, not left unknown.
 * - A files use made by a bag that is the world itself says where it was (`place`) and whether a write's file was
 *   there (`existed`): the effects band of a use no guard probe placed is judged, not left unknown.
 *
 * Each test fails on `2a81ef1` (format `/1`), where the verifier finds such an effects band held or unknown, and such a
 * `returns` unknown.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract, NumberContracts} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {
    callsOfRecord,
    createVerifier,
    remoteRun,
    serveRemote,
    startRecording,
    stepsOfModule,
    verifyRecord,
    type RecordEntry,
    type RemoteChannel,
} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-format2-'));
    fs.mkdirSync(path.join(root, 'in'));
    fs.mkdirSync(path.join(root, 'out'));
    fs.writeFileSync(path.join(root, 'in', 'inputs.json'), '{"items":[1,2,3]}');
    fs.writeFileSync(path.join(root, 'out', 'old.txt'), 'old');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

/** A channel that sends every message through JSON, as a pipe between two processes would. */
function jsonChannel(host: ReturnType<typeof serveRemote>): RemoteChannel {
    const wire = (m: unknown): unknown => JSON.parse(JSON.stringify(m));
    return {
        send: m => void host.handle(wire(m)),
        ask: m => wire(host.handle(wire(m))) as ReturnType<RemoteChannel['ask']>,
    };
}

/** Run `run` in a simulated child: its uses performed and recorded by the host. */
async function recordRemotely(run: (bags: Bags) => unknown): Promise<RecordEntry[]> {
    const recording = startRecording({bags: {io: {root}}, build: BUILD});
    const host = serveRemote(recording);
    const child = remoteRun(jsonChannel(host));
    const bags = child.bags([{id: 'io', members: ['files']}]);
    setCallRecorder(child.recorder);
    let exitCode = 0;
    try {
        const r = await run(bags);
        exitCode = typeof r === 'number' ? r : 0;
    } catch {
        exitCode = 1;
    } finally {
        setCallRecorder(null);
    }
    child.end({exitCode});
    return recording.finish(host.ended()!);
}

const attempt = async (f: () => unknown): Promise<void> => {
    try {
        await f();
    } catch {
        // a band's refusal: the record holds it
    }
};

const READ_IN = [{world: 'files' as const, access: ['read' as const], scope: {paths: ['in/**']}}];

describe('a use left unfinished when its call settled (DEC-170, Hence GAP-480 (1))', () => {
    // A synchronous step that starts an asynchronous read and does not wait for it: its frame closes with the read
    // pending, and the effects band fails (`unfinished`). The host performed the read before the step settled.
    const peek = contract({params: [Defined()], effects: READ_IN}, function peek(io: Capabilities): number {
        void io.files!.read('in/inputs.json').catch(() => undefined);
        return 1;
    });
    // The same read, awaited: finished before the step settles.
    const look = contract(
        {params: [Defined()], effects: READ_IN},
        async function look(io: Capabilities): Promise<number> {
            return (await io.files!.read('in/inputs.json')).length;
        },
    );

    it('is unfinished to the verifier, as to the frame: no fault, the effects band failed', async () => {
        const record = await recordRemotely(async bags => {
            await attempt(() => peek(bags.io));
            await attempt(() => look(bags.io));
            await Promise.resolve();
            return 0;
        });
        const verdicts = verifyRecord(createVerifier(stepsOfModule({peek, look})), record);
        const by = Object.fromEntries(verdicts.map(v => [v.step, v]));
        // The child's frame said peek's effects failed, and the verifier finds the same from the record.
        const claimed = callsOfRecord(record).find(c => c.step === 'peek')!.claimed!;
        expect(claimed.find(c => c.band === 'effects')).toMatchObject({held: false});
        expect(by.peek.faults).toEqual([]);
        const effects = by.peek.bands.find(b => b.band === 'effects')!;
        expect(effects.verdict).toBe('failed');
        expect(JSON.stringify(effects.failed)).toMatch(/unfinished|not finished/);
        // look waited: held, no fault.
        expect(by.look.faults).toEqual([]);
        expect(by.look.bands.find(b => b.band === 'effects')!.verdict).toBe('held');
        // peek's use finished after peek settled; look's before look did.
        const settled = (step: string) => {
            const call = record.find(e => e.kind === 'call' && e.step === step)!.call;
            return record.find(e => (e.kind === 'return' || e.kind === 'throw') && e.call === call)!.seq;
        };
        const done = record.filter(e => e.kind === 'world.done').map(e => e.seq);
        expect(done).toHaveLength(2);
        expect(done[0]).toBeGreaterThan(settled('peek'));
        expect(done[1]).toBeLessThan(settled('look'));
    });

    it('a child that says such a band held is a fault', async () => {
        const record = await recordRemotely(async bags => {
            await attempt(() => peek(bags.io));
            return 0;
        });
        // The forger says the band held and sends no word of the unfinished use: under /1 nothing else said it.
        const forged = record
            .filter(e => !(e.kind === 'effect.refused' && e.reason === 'unfinished'))
            .map(e =>
                e.kind === 'verdict' && e.band === 'effects' ? {...e, held: true, failed: undefined} : e,
            );
        const [v] = verifyRecord(createVerifier({peek}), forged);
        expect(v.faults.join('\n')).toMatch(/said effects held; the verifier finds it failed/);
    });

    it('a use whose finish the record never says is unfinished once its call settled', async () => {
        const record = await recordRemotely(async bags => {
            await attempt(() => look(bags.io));
            return 0;
        });
        const cut = record.filter(e => e.kind !== 'world.done');
        const [v] = verifyRecord(createVerifier({look}), cut);
        expect(v.bands.find(b => b.band === 'effects')!.verdict).toBe('failed');
    });
});

describe('a call a band after the body made throw carries the result it judged (DEC-170, Hence GAP-480 (2))', () => {
    const negative = contract(
        {params: [Defined()], returns: NumberContracts.GreaterThanEqual(0), effects: []},
        function negative(n: number): number {
            return n - 10;
        },
    );

    it('returns is judged again from the record, not left unknown', async () => {
        const record = await recordRemotely(async () => {
            await attempt(() => negative(3));
            return 0;
        });
        const thrown = record.find(e => e.kind === 'throw')!;
        expect(thrown.judged).toBe(-7);
        const [v] = verifyRecord(createVerifier({negative}), record);
        expect(v.faults).toEqual([]);
        expect(v.bands.find(b => b.band === 'returns')).toMatchObject({verdict: 'failed'});
    });

    it('a child that says returns held beside that throw is a fault for the verdict itself', async () => {
        const record = await recordRemotely(async () => {
            await attempt(() => negative(3));
            return 0;
        });
        const forged = record.map(e =>
            e.kind === 'verdict' && e.band === 'returns' ? {...e, held: true, failed: undefined} : e,
        );
        const [v] = verifyRecord(createVerifier({negative}), forged);
        expect(v.faults).toContain("the run's process said returns held; the verifier finds it failed");
    });
});

describe('a files use no guard probe placed says where it was (DEC-170, Hence GAP-480 (4))', () => {
    const WRITE_OUT = [{world: 'files' as const, access: ['create' as const], scope: {paths: ['out/**']}}];

    it('a write through a bag the frame never guarded is judged by its place and whether the file was there', async () => {
        const recording = startRecording({bags: {io: {root}}, build: BUILD});
        const io = recording.bags.io;
        // The bag is held in a closure: the frame guards nothing, makes no probe, and counts no use (REVIEW-45
        // bag-forge, REVIEW-46 closure-bag).
        const sneak = contract(
            {params: [Defined()], effects: WRITE_OUT},
            function sneak(where: string): number {
                io.files!.writeSync(where, 'x');
                return 0;
            },
        );
        setCallRecorder(recording.recorder);
        try {
            sneak('out/new.txt'); // a create under out/: declared
            sneak('out/old.txt'); // a write over a file that was there: only create is declared
            sneak('secret.txt'); // outside the declared paths
        } finally {
            setCallRecorder(null);
        }
        const record = recording.finish({exitCode: 0});
        const writes = record.filter(e => e.kind === 'world.write');
        expect(writes.map(e => [e.path, e.place, e.existed])).toEqual([
            ['out/new.txt', 'out/new.txt', false],
            ['out/old.txt', 'out/old.txt', true],
            ['secret.txt', 'secret.txt', false],
        ]);
        expect(record.filter(e => e.kind === 'world.probe')).toEqual([]);
        const verdicts = verifyRecord(createVerifier({sneak}), record);
        expect(verdicts.map(v => v.bands.find(b => b.band === 'effects')!.verdict)).toEqual([
            'held',
            'failed',
            'failed',
        ]);
        // Each call claimed 0 uses; the host performed 1: a fault, whatever the verdict.
        for (const v of verdicts) expect(v.faults.join('\n')).toMatch(/checked 0 uses; the host performed 1/);
    });

    it('a use outside the bag root says so', async () => {
        const recording = startRecording({bags: {io: {root}}, build: BUILD});
        setCallRecorder(recording.recorder);
        await attempt(() => recording.bags.io.files!.readSync('../elsewhere.txt'));
        setCallRecorder(null);
        const record = recording.finish({exitCode: 0});
        expect(record.find(e => e.kind === 'world.read')).toMatchObject({
            path: '../elsewhere.txt',
            outside: true,
        });
    });
});
