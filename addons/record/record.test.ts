/**
 * `adorn/record` (Hence DEC-405, DEC-406): the golden file-job fixture, its replay with live I/O gone, a guard denial and
 * an I/O error, the planted-change table for each divergence class, and the record's framing.
 *
 * The expected trace below was written by hand from the job's code and Adorn's documented guard order, not printed
 * from the recorder and pasted back.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract, NumberContracts} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {nodeCapabilities} from '../effects';
import {
    canonical,
    createRecorder,
    decode,
    encode,
    readRecord,
    recordingCapabilities,
    recordRun,
    replay,
    RecordInvalid,
    ReplayRefused,
    serialiseRecord,
    type RecordEntry,
    type ReplayResult,
} from './index';

const READ_IN = [{world: 'files' as const, access: ['read' as const], scope: {paths: ['in/**']}}];
const WRITE_OUT = [
    {world: 'files' as const, access: ['create' as const, 'write' as const], scope: {paths: ['out/**']}},
];
const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};

type Bags = Readonly<Record<string, Capabilities>>;

/** The job's steps, with knobs for the planted changes. */
function job(
    plant: {
        reads?: string;
        readTwice?: boolean;
        spaced?: boolean;
        audit?: boolean;
        skipTotal?: boolean;
        swap?: boolean;
        outside?: boolean;
    } = {},
) {
    const loadInput = contract(
        {params: [Defined()], effects: READ_IN},
        async function loadInput(io: Capabilities) {
            const where = plant.reads ?? 'in/inputs.json';
            if (!io.files!.exists(where)) throw new Error('no inputs');
            const text = await io.files!.read(where);
            if (plant.readTwice) await io.files!.read(where);
            return JSON.parse(text) as {items: number[]};
        },
    );
    const total = contract(
        {params: [Defined()], returns: NumberContracts.GreaterThanEqual(0)},
        function total(items: number[]) {
            return items.reduce((a, b) => a + b, 0);
        },
    );
    const count = contract({params: [Defined()]}, function count(items: number[]) {
        return items.length;
    });
    const audit = contract({params: [Defined()]}, function audit(n: number) {
        return n >= 0;
    });
    const writeOut = contract(
        {params: [Defined(), Defined()], effects: WRITE_OUT},
        async function writeOut(io: Capabilities, value: unknown) {
            const where = plant.outside ? 'elsewhere/outputs.json' : 'out/outputs.json';
            await io.files!.write(
                where,
                plant.spaced ? JSON.stringify(value, null, 1) : JSON.stringify(value),
            );
        },
    );
    return async (bags: Bags): Promise<number> => {
        const input = await loadInput(bags.io);
        let t: number;
        let n: number;
        if (plant.swap) {
            n = count(input.items);
            t = total(input.items);
        } else {
            t = plant.skipTotal ? input.items.reduce((a, b) => a + b, 0) : total(input.items);
            n = count(input.items);
        }
        if (plant.audit) audit(t);
        await writeOut(bags.io, {total: t, count: n});
        return 0;
    };
}

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-'));
    fs.mkdirSync(path.join(root, 'in'));
    fs.mkdirSync(path.join(root, 'out'));
    fs.writeFileSync(path.join(root, 'in', 'inputs.json'), '{"items":[1,2,3]}');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

async function recordJob(run = job()) {
    return recordRun({
        bags: {io: {root, roles: {'in/inputs.json': 'input', 'out/outputs.json': 'output'}}},
        run,
        build: BUILD,
    });
}

/** The fields of an entry the expected trace pins. */
function shape(e: RecordEntry): unknown[] {
    switch (e.kind) {
        case 'call':
            return [e.kind, e.step];
        case 'verdict':
            return [e.kind, e.band, e.held];
        case 'world.probe':
            return [e.kind, e.op, e.path, e.origin, e.for ?? null];
        case 'input':
        case 'output':
        case 'world.read':
        case 'world.write':
            return [e.kind, e.op, e.path];
        default:
            return [e.kind];
    }
}

describe('the golden file job (Hence DEC-405)', () => {
    it('records the trace written by hand', async () => {
        const {exitCode, record} = await recordJob();
        expect(exitCode).toBe(0);
        // DEC-170: each asynchronous use carries `pending`, and a `world.done` with that id comes after it and before its
        // call settles (the step awaited it); its bag is the world itself, so it says where the use was.
        const io = record.filter(e => e.kind === 'input' || e.kind === 'output');
        const dones = record.filter(e => e.kind === 'world.done');
        expect(io.map(e => [e.kind, e.pending, e.place])).toEqual([
            ['input', 1, 'in/inputs.json'],
            ['output', 2, 'out/outputs.json'],
        ]);
        expect(dones.map(e => e.pending)).toEqual([1, 2]);
        for (const [k, use] of io.entries()) {
            const settled = record.find(e => e.kind === 'return' && e.call === use.call)!;
            expect(dones[k].call).toBe(use.call);
            expect(dones[k].seq).toBeGreaterThan(use.seq);
            expect(dones[k].seq).toBeLessThan(settled.seq);
        }
        expect(record.filter(e => e.kind !== 'world.done').map(shape)).toEqual([
            ['header'],
            ['absent'],
            ['call', 'loadInput'],
            ['verdict', 'params', true],
            ['verdict', 'signature', true],
            ['world.probe', 'locate', 'in/inputs.json', 'guard', 'files.exists'],
            ['world.probe', 'exists', 'in/inputs.json', 'program', null],
            ['world.probe', 'locate', 'in/inputs.json', 'guard', 'files.read'],
            ['input', 'read', 'in/inputs.json'],
            ['verdict', 'effects', true],
            ['return'],
            ['call', 'total'],
            ['verdict', 'params', true],
            ['verdict', 'signature', true],
            ['verdict', 'returns', true],
            ['return'],
            ['call', 'count'],
            ['verdict', 'params', true],
            ['verdict', 'signature', true],
            ['return'],
            ['call', 'writeOut'],
            ['verdict', 'params', true],
            ['verdict', 'signature', true],
            ['world.probe', 'exists', 'out/outputs.json', 'guard', 'files.write'],
            ['world.probe', 'locate', 'out/outputs.json', 'guard', 'files.write'],
            ['output', 'write', 'out/outputs.json'],
            ['verdict', 'effects', true],
            ['return'],
            ['summary'],
        ]);
        const byKind = (k: string) => record.filter(e => e.kind === k);
        expect(record.map(e => e.seq)).toEqual(record.map((_, i) => i));
        expect(record[0]).toMatchObject({
            schema: 'hence.adorn-record/2',
            build: BUILD,
            enforcementMode: 'development',
            violationPolicy: 'throw',
            bags: [
                {
                    id: 'io',
                    members: ['files'],
                    root,
                    roles: {'in/inputs.json': 'input', 'out/outputs.json': 'output'},
                },
            ],
        });
        expect(record[1].notOffered).toEqual(['clock', 'randomness', 'environment', 'network', 'programs']);
        const calls = byKind('call');
        expect(calls[0]).toMatchObject({parent: null, args: [{$bag: 'io'}]});
        expect(calls[3]).toMatchObject({args: [{$bag: 'io'}, {total: 6, count: 3}]});
        expect(byKind('input')[0]).toMatchObject({text: '{"items":[1,2,3]}', call: calls[0].call});
        expect(byKind('output')[0]).toMatchObject({
            mode: 'create',
            text: '{"total":6,"count":3}',
            call: calls[3].call,
        });
        expect(byKind('return')[0].value).toEqual({items: [1, 2, 3]});
        expect(byKind('return')[3].value).toEqual({$undefined: true});
        expect(record[record.length - 1]).toMatchObject({exitCode: 0, complete: true});
        expect(fs.readFileSync(path.join(root, 'out', 'outputs.json'), 'utf8')).toBe('{"total":6,"count":3}');
    });

    it('replays with live I/O gone: no divergence, every use served, no real write', async () => {
        const {record} = await recordJob();
        fs.rmSync(root, {recursive: true, force: true});
        const result = await replay({record: serialiseRecord(record), run: job(), build: BUILD});
        expect(result.divergences).toEqual([]);
        expect(result.buildChecked).toBe(true);
        expect(result.exitCode).toEqual({recorded: 0, replayed: 0});
        expect(result.served).toBe(
            record.filter(e => ['input', 'output', 'world.probe'].includes(e.kind)).length,
        );
        // Every entry but the framing and when each asynchronous use finished (DEC-170: not compared).
        expect(result.matched).toBe(record.filter(e => e.kind !== 'world.done').length - 3);
        expect(fs.existsSync(root)).toBe(false);
        // The replay's own record is the same trace.
        expect(result.record.map(shape)).toEqual(record.map(shape));
    });

    it('a guard denial: refused where the guard met it, the run fails, and the replay reproduces it', async () => {
        const {exitCode, record} = await recordJob(job({outside: true}));
        expect(exitCode).toBe(1);
        const refused = record.filter(e => e.kind === 'effect.refused');
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatchObject({
            world: 'files',
            access: 'create',
            place: 'elsewhere/outputs.json',
            reason: 'undeclared',
        });
        expect(record.filter(e => e.kind === 'output' || e.kind === 'world.write')).toEqual([]);
        expect(record[record.length - 1]).toMatchObject({
            exitCode: 1,
            complete: true,
            error: {name: 'Error'},
        });
        const result = await replay({record, run: job({outside: true}), build: BUILD});
        expect(result.divergences).toEqual([]);
    });

    it('an I/O error is recorded with its code, and served again on replay', async () => {
        fs.rmSync(path.join(root, 'in', 'inputs.json'));
        fs.writeFileSync(path.join(root, 'in', 'other.json'), '{}');
        const run = async (bags: Bags) => {
            const read = contract(
                {params: [Defined()], effects: READ_IN},
                async function read(io: Capabilities) {
                    return io.files!.read('in/inputs.json');
                },
            );
            try {
                await read(bags.io);
                return 0;
            } catch (e) {
                return (e as {code?: string}).code === 'ENOENT' ? 3 : 4;
            }
        };
        const {exitCode, record} = await recordRun({bags: {io: {root}}, run, build: BUILD});
        expect(exitCode).toBe(3);
        const failed = record.find(e => e.kind === 'world.read');
        expect(failed?.error).toMatchObject({code: 'ENOENT'});
        fs.rmSync(root, {recursive: true, force: true});
        const result = await replay({record, run, build: BUILD});
        expect(result.divergences).toEqual([]);
        expect(result.exitCode).toEqual({recorded: 3, replayed: 3});
    });
});

describe('planted changes: each divergence class (Hence DEC-406, F3)', () => {
    let recorded: RecordEntry[];
    beforeEach(async () => {
        recorded = (await recordJob()).record;
        fs.rmSync(root, {recursive: true, force: true});
    });
    const again = (
        plant: Parameters<typeof job>[0],
        mode: 'strict' | 'lenient' = 'strict',
    ): Promise<ReplayResult> =>
        replay({record: recorded, run: job(plant), mode, build: BUILD, changedBuild: true});

    it('unchanged: the negative control has no divergence', async () => {
        const r = await again({});
        expect(r.divergences).toEqual([]);
        expect(r.buildChecked).toBe(false);
    });

    it.each([
        ['an output byte changed', {spaced: true}, 'DifferentEffect', 'output'],
        ['a call inserted', {audit: true}, 'ExtraRequest', 'call'],
        ['a call deleted', {skipTotal: true}, 'MissingRequest', 'call'],
        ['two calls swapped', {swap: true}, 'Order', 'call'],
        ['a request changed (another path)', {reads: 'in/other.json'}, 'DifferentRequest', 'world.probe'],
        ['an answer the record does not hold', {readTwice: true}, 'RecordGap', 'world.probe'],
    ] as const)('%s: strict reports %s first', async (_name, plant, klass, kind) => {
        const r = await again(plant);
        expect(r.divergences).toHaveLength(1);
        expect(r.divergences[0]).toMatchObject({class: klass, kind});
    });

    it('a changed output is reported at that write, with every request before it unchanged', async () => {
        const r = await again({spaced: true}, 'lenient');
        expect(r.divergences.map(d => d.class)).toEqual(['DifferentEffect']);
        const at = recorded.find(e => e.kind === 'output')!;
        expect(r.divergences[0].recordedSeq).toBe(at.seq);
    });

    it('a stopped run: what it did not reach is unexamined, never missing', async () => {
        const r = await again({reads: 'in/other.json'}, 'lenient');
        expect(r.stopped).toMatch(/not served for another request/);
        expect(r.divergences.map(d => d.class)).toEqual(['DifferentRequest']);
        expect(r.unexamined).toBeGreaterThan(0);
    });

    it('lenient goes on past a nonterminal change and reports both', async () => {
        const r = await again({spaced: true, audit: true}, 'lenient');
        const classes = new Set(r.divergences.map(d => d.class));
        expect(classes).toEqual(new Set(['ExtraRequest', 'DifferentEffect']));
        expect(r.stopped).toBeUndefined();
    });
});

describe('the record itself (Hence DEC-405, DEC-406)', () => {
    it('a truncated record is refused as invalid framing, not reported as a divergence', async () => {
        const {record} = await recordJob();
        const text = serialiseRecord(record);
        const cut = text.split('\n').slice(0, -3).join('\n') + '\n';
        expect(() => readRecord(cut)).toThrow(RecordInvalid);
        await expect(replay({record: cut, run: job()})).rejects.toThrow(RecordInvalid);
        expect(readRecord(text)).toHaveLength(record.length);
    });

    it('a different build is refused unless the caller says it changed', async () => {
        const {record} = await recordJob();
        await expect(replay({record, run: job(), build: {...BUILD, code: 'sha256:other'}})).rejects.toThrow(
            ReplayRefused,
        );
    });

    it('a recording bag refuses to wrap a member it cannot record', () => {
        const recorder = createRecorder();
        expect(() =>
            recordingCapabilities(nodeCapabilities({network: true}), recorder, {bag: 'net'}),
        ).toThrow(/not recorded/);
    });

    it('the record is written after the run, outside the recorded bags, and once', async () => {
        const out = path.join(root, 'adorn', 'record.jsonl');
        const io = path.join(root, 'io');
        fs.mkdirSync(io);
        const {record} = await recordRun({bags: {io: {root: io}}, run: () => 0, build: BUILD, out});
        expect(readRecord(fs.readFileSync(out, 'utf8'))).toEqual(JSON.parse(JSON.stringify(record)));
        expect(record.filter(e => e.kind === 'output' || e.kind === 'world.write')).toEqual([]);
    });

    it('snapshots keep what JSON loses, and a bag is a reference', () => {
        const recorder = createRecorder();
        const bag = recordingCapabilities(nodeCapabilities({files: {root}}), recorder, {bag: 'io'});
        const list = [1, 2, 3];
        delete list[1];
        const value = {
            u: undefined,
            z: -0,
            n: NaN,
            big: BigInt(12),
            m: new Map([['a', 1]]),
            s: new Set([1]),
            d: new Date(0),
            $tricky: 1,
            list,
        };
        const json = encode(value, b => recorder.bagId(b));
        expect(json).toMatchObject({
            $object: {u: {$undefined: true}, z: {$number: '-0'}, n: {$number: 'NaN'}},
        });
        expect(canonical(encode(decode(json)))).toBe(canonical(json));
        expect(encode([bag], b => recorder.bagId(b))).toEqual([{$bag: 'io'}]);
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(encode(cyclic)).toEqual({self: {$cycle: '$'}});
    });
});
