/**
 * Hence REVIEW-40's Adorn-arm findings, fixed (Hence DEC-410, DEC-411):
 * - F1: the record file is opened before the run, refused if it is there, and must lie outside every bag;
 * - F1/F2: a run in another process (simulated here by a JSON round trip): its uses are performed and recorded by the
 *   host, a message the host cannot take makes the record incomplete, and a bag limited to its roles refuses the rest;
 * - F4: a call carries its step's contract, and a widened contract replays as `DifferentContract`;
 * - F12: `absent` says what it lists (`notOffered`);
 * - F13: snapshots keep symbol keys, never run an accessor, and mark a class instance `opaque`, which a replay reports
 *   as partly compared.
 * Each test here fails on `2bec01e`, the commit REVIEW-40 read.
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
    encode,
    readRecord,
    recordRun,
    RecordInvalid,
    RecordRefused,
    remoteRun,
    replay,
    serialiseRecord,
    serveRemote,
    startRecording,
    startReplay,
    type BootstrapBag,
    type RecordEntry,
    type RemoteChannel,
} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

/** A two-step job; `widen` declares every access to every file for the write step instead of a write of the output. */
function job(plant: {widen?: boolean; instance?: (n: number) => unknown} = {}) {
    const read = contract(
        {params: [Defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},
        async function read(io: Capabilities) {
            return JSON.parse(await io.files!.read('in/inputs.json')) as {items: number[]};
        },
    );
    const write = contract(
        {
            params: [Defined(), Defined()],
            effects: plant.widen
                ? [{world: 'files', access: ['read', 'write', 'create', 'delete'], scope: {paths: ['**']}}]
                : [{world: 'files', access: ['create', 'write'], scope: {paths: ['out/**']}}],
        },
        async function write(io: Capabilities, total: number) {
            await io.files!.write('out/outputs.json', JSON.stringify({total}));
            return plant.instance ? plant.instance(total) : total;
        },
    );
    return async (bags: Bags): Promise<number> => {
        const input = await read(bags.io);
        await write(
            bags.io,
            input.items.reduce((a, b) => a + b, 0),
        );
        return 0;
    };
}

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-h-'));
    fs.mkdirSync(path.join(root, 'io', 'in'), {recursive: true});
    fs.mkdirSync(path.join(root, 'io', 'out'));
    fs.writeFileSync(path.join(root, 'io', 'in', 'inputs.json'), '{"items":[1,2,3]}');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

const io = () => ({io: {root: path.join(root, 'io'), roles: ROLES}});

describe("F1: the record file is the bootstrap's (Hence DEC-410)", () => {
    it('a record file already there refuses the run before anything runs, and is left as it was', async () => {
        const out = path.join(root, 'adorn', 'record.jsonl');
        fs.mkdirSync(path.dirname(out));
        fs.writeFileSync(out, 'forged\n');
        let ran = false;
        await expect(
            recordRun({bags: io(), run: () => void (ran = true), build: BUILD, out}),
        ).rejects.toThrow(RecordRefused);
        expect(ran).toBe(false);
        expect(fs.readFileSync(out, 'utf8')).toBe('forged\n');
    });

    it("a record file under a bag's root is refused, since the code could write it through the bag", async () => {
        let ran = false;
        await expect(
            recordRun({
                bags: io(),
                run: () => void (ran = true),
                build: BUILD,
                out: path.join(root, 'io', 'out', 'r.jsonl'),
            }),
        ).rejects.toThrow(/lies under the bag io/);
        expect(ran).toBe(false);
    });

    it('a second run to the same file is refused, not written beside', async () => {
        const out = path.join(root, 'adorn', 'record.jsonl');
        await recordRun({bags: io(), run: job(), build: BUILD, out});
        const first = fs.readFileSync(out, 'utf8');
        await expect(recordRun({bags: io(), run: job(), build: BUILD, out})).rejects.toThrow(/already there/);
        expect(fs.readFileSync(out, 'utf8')).toBe(first);
    });
});

/** A channel to a host in the same process, through JSON both ways: what a pipe between two processes carries. */
function jsonChannel(host: ReturnType<typeof serveRemote>): RemoteChannel {
    const wire = (m: unknown) => JSON.parse(JSON.stringify(m)) as unknown;
    return {
        send: m => void host.handle(wire(m)),
        ask: m => wire(host.handle(wire(m))) as ReturnType<RemoteChannel['ask']>,
    };
}

/** Record `run` with its code on the far side of a JSON channel, as the isolated runner does. */
async function recordRemotely(
    run: (bags: Bags) => unknown,
    bags: Readonly<Record<string, BootstrapBag>> = io(),
) {
    const recording = startRecording({bags, build: BUILD});
    const host = serveRemote(recording);
    const child = remoteRun(jsonChannel(host));
    const childBags = child.bags(Object.keys(bags).map(id => ({id, members: ['files']})));
    setCallRecorder(child.recorder);
    let exitCode = 0;
    let error: unknown;
    try {
        const r = await run(childBags);
        exitCode = typeof r === 'number' ? r : 0;
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(null);
    }
    child.end({exitCode, ...(error !== undefined ? {error} : {})});
    const ended = host.ended()!;
    return recording.finish(ended);
}

/** A record with each call id replaced by the call's ordinal, so two runs' ownership can be compared. */
const strip = (r: ReadonlyArray<RecordEntry>) => {
    const ordinal = new Map<unknown, number>();
    for (const e of r) if (e.kind === 'call') ordinal.set(e.call, ordinal.size);
    const of = (c: unknown) => (c === null || c === undefined ? c : (ordinal.get(c) ?? 'unknown'));
    return r.map(e => JSON.parse(JSON.stringify({...e, call: of(e.call), parent: of(e.parent)})) as unknown);
};

describe('F1/F2: the code in another process, its uses recorded by the host (Hence DEC-410)', () => {
    it('records the same trace as a run in one process', async () => {
        const here = (await recordRun({bags: io(), run: job(), build: BUILD})).record;
        fs.rmSync(path.join(root, 'io', 'out', 'outputs.json'));
        const there = await recordRemotely(job());
        expect(strip(there)).toEqual(strip(here));
        expect(there[there.length - 1]).toMatchObject({complete: true, exitCode: 0});
        expect(fs.readFileSync(path.join(root, 'io', 'out', 'outputs.json'), 'utf8')).toBe('{"total":6}');
    });

    it('a use asked for by a call the child never entered, or a step settled that never ran, makes the record incomplete', async () => {
        for (const forged of [
            {t: 'use', call: 999, bag: 'io', world: 'files', op: 'read', at: 'in/inputs.json'},
            {t: 'settle', call: 998, outcome: 'returned', value: 1},
            {t: 'enter', call: 5, parent: 4242, step: 'everyNoteIsCheckedTwice', args: [], contract: null},
            {t: 'band', call: 997, band: 'ensures', clauses: 7, held: true},
            'not even an object',
        ]) {
            const recording = startRecording({bags: io(), build: BUILD});
            const host = serveRemote(recording);
            host.handle(JSON.parse(JSON.stringify(forged)));
            host.handle({t: 'end', exitCode: 0});
            const record = recording.finish(host.ended()!);
            expect(record[record.length - 1]).toMatchObject({complete: false});
            expect(() => readRecord(serialiseRecord(record))).toThrow(RecordInvalid);
        }
    });

    it('a bag limited to its roles refuses any other path, and the refusal is recorded', async () => {
        const bags = {io: {root, roles: {'io/in/inputs.json': 'input' as const}, onlyRoles: true}};
        const run = async (b: Bags) => {
            await b.io.files!.read('io/in/inputs.json');
            await b.io.files!.write('adorn/record.jsonl', 'forged');
        };
        const record = await recordRemotely(run, bags);
        const refused = record.find(e => e.kind === 'world.write');
        expect(refused).toMatchObject({path: 'adorn/record.jsonl', error: {code: 'EACCES'}});
        expect(fs.existsSync(path.join(root, 'adorn', 'record.jsonl'))).toBe(false);
        expect(record[record.length - 1]).toMatchObject({exitCode: 1, complete: true});
    });

    it('replays across the same boundary with no divergence', async () => {
        const recorded = (await recordRun({bags: io(), run: job(), build: BUILD})).record;
        const started = startReplay({record: recorded, build: BUILD});
        const host = serveRemote(started);
        const child = remoteRun(jsonChannel(host));
        setCallRecorder(child.recorder);
        const exitCode = (await job()(child.bags(started.manifests))) as number;
        setCallRecorder(null);
        child.end({exitCode});
        const result = started.finish(host.ended()!);
        expect(result.divergences).toEqual([]);
        // Every entry but the framing and when each asynchronous use finished (DEC-170: not compared).
        expect(result.matched).toBe(recorded.filter(e => e.kind !== 'world.done').length - 3);
    });
});

describe('F4: a call carries its contract, and a widened one diverges (Hence DEC-411)', () => {
    it("each call entry carries a digest of its step's contract", async () => {
        const {record} = await recordRun({bags: io(), run: job(), build: BUILD});
        const calls = record.filter(e => e.kind === 'call');
        expect(calls.map(c => c.contract)).toEqual([
            expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
            expect.stringMatching(/^sha256:/),
        ]);
        expect(calls[0].contract).not.toBe(calls[1].contract);
    });

    it('a widened effects declaration replays as DifferentContract, strict and lenient', async () => {
        const {record} = await recordRun({bags: io(), run: job(), build: BUILD});
        for (const mode of ['strict', 'lenient'] as const) {
            const r = await replay({record, run: job({widen: true}), mode, build: BUILD, changedBuild: true});
            expect(r.divergences.map(d => d.class)).toEqual(['DifferentContract']);
            expect(r.divergences[0]).toMatchObject({
                kind: 'call',
                detail: expect.stringMatching(/call of write ran under another contract/),
            });
        }
        const same = await replay({record, run: job(), build: BUILD});
        expect(same.divergences).toEqual([]);
    });

    it('a record of the earlier format, whose calls carry no contract, is refused, not replayed', async () => {
        const {record} = await recordRun({bags: io(), run: job(), build: BUILD});
        const old = serialiseRecord(record).replace('hence.adorn-record/2', 'hence.adorn-record/0');
        expect(() => readRecord(old)).toThrow(/made before a call carried its step's contract/);
    });

    it('a record of format /1, which does not say what a verifier needs, is refused, not replayed (DEC-170)', async () => {
        const {record} = await recordRun({bags: io(), run: job(), build: BUILD});
        const text = serialiseRecord(record);
        expect(readRecord(text)).toHaveLength(record.length);
        const one = text.replace('hence.adorn-record/2', 'hence.adorn-record/1');
        expect(() => readRecord(one)).toThrow(/made before a record said what a verifier needs/);
    });
});

describe('F12: absent says what it lists (Hence DEC-411)', () => {
    it('names the sources no bag offers notOffered, and has no field claiming the run did not use them', async () => {
        const {record} = await recordRun({bags: io(), run: job(), build: BUILD});
        expect(Object.keys(record[1]).sort()).toEqual(['kind', 'notOffered', 'seq']);
    });
});

describe('F13: snapshots (Hence DEC-411)', () => {
    class Box {
        #secret: number;
        constructor(
            public shown: number,
            secret: number,
        ) {
            this.#secret = secret;
        }
        get secret(): number {
            return this.#secret;
        }
    }

    it('keep symbol keys, never run an accessor, and mark a class instance opaque', () => {
        let ran = 0;
        const tag = Symbol('tag');
        const o = {
            a: 1,
            [tag]: 2,
            get g() {
                ran++;
                return 3;
            },
        };
        expect(encode(o)).toEqual({$object: {a: 1, g: {$accessor: 'get'}}, symbols: [[{$symbol: 'tag'}, 2]]});
        expect(ran).toBe(0);
        const snap = encode(new Box(1, 2)) as Record<string, unknown>;
        expect(snap).toEqual({
            $instance: 'Box',
            fields: {shown: 1},
            accessors: ['secret'],
            opaque: 'private fields and inherited accessors are not read',
        });
        expect(encode({[tag]: 1})).not.toEqual(encode({[tag]: 2}));
    });

    it('a replay reports a match of two instances as partly compared, since they may differ in private fields', async () => {
        const {record} = await recordRun({
            bags: io(),
            run: job({instance: n => new Box(n, 1)}),
            build: BUILD,
        });
        const r = await replay({
            record,
            run: job({instance: n => new Box(n, 999)}),
            build: BUILD,
            changedBuild: true,
        });
        expect(r.divergences).toEqual([]);
        expect(r.partlyCompared).toEqual([expect.objectContaining({kind: 'return'})]);
    });
});
