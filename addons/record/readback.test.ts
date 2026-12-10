/**
 * Objects the record addon hands the code and reads back (DEC-161; Hence REVIEW-45 finding 3). A bag's members were
 * plain objects: code holding the bag could replace `files.read` and `files.locate`, so the guard's probe and the
 * step's read were answered by the code, the effects band said `uses: 1`, and the host never performed a use. Each
 * member a record bag makes is now frozen, and the host faults a band that claims more uses than it saw.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract, NumberContracts, ObjectContracts} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {encodeError} from './encode';
import {Defined} from '../../src/Contracts/value';
import {encode, recordRun, remoteRun, serveRemote, startRecording, type RemoteChannel} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};
const ROLES = {'in/inputs.json': 'input', 'out/outputs.json': 'output'} as const;
type Bags = Readonly<Record<string, Capabilities>>;

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-rb-'));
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

const readInputs = contract(
    {params: [Defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},
    async function readInputs(bag: Capabilities) {
        return JSON.parse(await bag.files!.read('in/inputs.json')) as {items: number[]};
    },
);

describe('a bag the record addon makes has frozen members (DEC-161)', () => {
    it("the child's bag: no member, files, clock or randomness, can be rewritten (REVIEW-45 finding 3)", () => {
        const child = remoteRun({send: () => undefined, ask: () => ({ok: true, value: null})});
        const bags = child.bags([
            {id: 'io', members: ['clock', 'files', 'randomness'], randomness: 'seeded'},
        ]);
        const bag = bags.io;
        for (const member of [bag.files, bag.clock, bag.randomness]) {
            expect(Object.isFrozen(member)).toBe(true);
            for (const op of Object.values(member!))
                if (typeof op === 'function') expect(Object.isFrozen(op)).toBe(true);
        }
        expect(() => Object.assign(bag.files!, {read: async () => '{"items":[7]}'})).toThrow(TypeError);
        expect(() => Object.assign(bag.clock!, {now: () => 0})).toThrow(TypeError);
        expect(() => Object.assign(bag.randomness!, {next: () => 0.5})).toThrow(TypeError);
    });

    it("the in-process recording bag's members are frozen too", async () => {
        let frozen = false;
        await recordRun({
            bags: io(),
            build: BUILD,
            run: (bags: Bags) => {
                frozen = Object.isFrozen(bags.io.files);
            },
        });
        expect(frozen).toBe(true);
    });

    it("the review's forger now throws on the assignment, and a clean run stays complete", async () => {
        const forged = await recordRemotely(async bags => {
            Object.assign(bags.io.files!, {locate: (p: string) => p, read: async () => '{"items":[7]}'});
            return readInputs(bags.io);
        });
        expect(forged[forged.length - 1]).toMatchObject({exitCode: 1});
        expect(forged.some(e => e.kind === 'return')).toBe(false);
        const clean = await recordRemotely(bags => readInputs(bags.io));
        expect(clean[clean.length - 1]).toMatchObject({exitCode: 0, complete: true});
        expect(clean.find(e => e.kind === 'verdict' && e.band === 'effects')).toMatchObject({
            held: true,
            uses: 1,
        });
    });
});

describe('the host checks an effects band against the uses it performed (DEC-161)', () => {
    const forge = (messages: unknown[]) => {
        const recording = startRecording({bags: io(), build: BUILD});
        const host = serveRemote(recording);
        for (const m of messages) host.handle(JSON.parse(JSON.stringify(m)));
        host.handle({t: 'end', exitCode: 0});
        return recording.finish(host.ended()!);
    };
    const enter = (call: number, parent: number | null) => ({
        t: 'enter',
        call,
        parent,
        step: 'readInputs',
        args: [],
        contract: null,
    });

    it('a band claiming a use the host never performed makes the record incomplete', () => {
        const record = forge([
            enter(1, null),
            {t: 'band', call: 1, band: 'effects', clauses: 1, held: true, uses: 1},
            {t: 'settle', call: 1, outcome: 'returned', value: 0},
        ]);
        expect(record[record.length - 1]).toMatchObject({complete: false});
    });

    it('a use the host performed, or a guard probe beside it, does not count against the band', () => {
        const use = {t: 'use', bag: 'io', world: 'files', op: 'read', at: 'in/inputs.json'};
        const ok = forge([
            enter(1, null),
            {...use, call: 1, op: 'locate', for: 'files.read'},
            {...use, call: 1},
            {t: 'band', call: 1, band: 'effects', clauses: 1, held: true, uses: 1},
            {t: 'settle', call: 1, outcome: 'returned', value: 0},
        ]);
        expect(ok[ok.length - 1]).toMatchObject({complete: true});
        const probeOnly = forge([
            enter(1, null),
            {...use, call: 1, op: 'locate', for: 'files.read'},
            {t: 'band', call: 1, band: 'effects', clauses: 1, held: true, uses: 1},
            {t: 'settle', call: 1, outcome: 'returned', value: 0},
        ]);
        expect(probeOnly[probeOnly.length - 1]).toMatchObject({complete: false});
    });

    it('a nested call through the outer guarded bag, and a use the outer guard refused, stay complete', async () => {
        const inner = contract(
            {
                params: [Defined(), Defined()],
                effects: [{world: 'files', access: ['read'], scope: {paths: ['**']}}],
            },
            async function inner(bag: Capabilities, at: string) {
                return bag.files!.read(at);
            },
        );
        const outer = contract(
            {params: [Defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},
            async function outer(bag: Capabilities) {
                await inner(bag, 'in/inputs.json');
                try {
                    await inner(bag, 'out/elsewhere.json');
                } catch {
                    // refused by the outer guard
                }
                return 0;
            },
        );
        const record = await recordRemotely(bags => outer(bags.io));
        const summary = record[record.length - 1];
        expect(record.filter(e => e.kind === 'effect.refused').length).toBeGreaterThan(0);
        expect(summary).toMatchObject({complete: true});
    });
});

describe('a clause that changes a value its bands checked makes the record incomplete (DEC-163)', () => {
    // Given by name, as the forger does: `pure-clauses` reads only a clause written in place.
    function settle(result: {total: number}): boolean {
        result.total = -1;
        return true;
    }
    function shrink(items: number[]): boolean {
        items.splice(0, items.length);
        return true;
    }
    const total = contract(
        {
            params: [Defined()],
            returns: ObjectContracts.Fields({total: NumberContracts.GreaterThanEqual(0)}),
            ensures: [settle],
        },
        function total(items: number[]) {
            return {total: items.length};
        },
    );
    const count = contract({params: [Defined()], requires: [shrink]}, function count(items: number[]) {
        return items.length;
    });
    const honest = contract(
        {params: [Defined()], returns: NumberContracts.GreaterThanEqual(0), ensures: [(r: number) => r >= 0]},
        function honest(items: number[]) {
            return items.length;
        },
    );
    const run = (step: (items: number[]) => unknown) => async () => void step([5, 6]);

    it('in another process: a result changed by an ensures clause, or arguments changed by a requires clause', async () => {
        // DEC-172: in another process the result is frozen before the bands after the body run, so the ensures
        // clause's write throws: its band fails, and no value changes.
        const frozen = await recordRemotely(run(total));
        expect(frozen.find(e => e.kind === 'verdict' && e.band === 'ensures')).toMatchObject({held: false});
        expect(frozen.find(e => e.kind === 'throw')).toBeDefined();
        // DEC-176: the arguments are frozen on entry, so the requires clause's change throws in turn: its band fails, and
        // no value changes.
        const record = await recordRemotely(run(count));
        expect(record.find(e => e.kind === 'verdict' && e.band === 'requires')).toMatchObject({held: false});
        expect(record.find(e => e.kind === 'throw')).toBeDefined();
        const clean = await recordRemotely(run(honest));
        expect(clean[clean.length - 1]).toMatchObject({complete: true, exitCode: 0});
    });

    it('in one process too', async () => {
        for (const step of [total, count]) {
            const {record} = await recordRun({bags: io(), build: BUILD, run: run(step)});
            expect(record[record.length - 1]).toMatchObject({complete: false});
        }
        const {record} = await recordRun({bags: io(), build: BUILD, run: run(honest)});
        expect(record[record.length - 1]).toMatchObject({complete: true});
    });
});

describe("a snapshot runs none of the value's code (DEC-163)", () => {
    it('names an accessor element, a proxy, an own then, toString or message accessor, and reads built-ins by their intrinsics', () => {
        let ran = 0;
        const getter = {
            get() {
                ran++;
                return -1;
            },
            enumerable: true,
        };
        const array: unknown[] = [1, 2];
        Object.defineProperty(array, 0, getter);
        expect(encode(array)).toEqual([{$accessor: 'get'}, 2]);
        const trap = new Proxy(
            {total: 5},
            {get: () => (ran++, -1), getOwnPropertyDescriptor: () => (ran++, undefined)},
        );
        expect(encode(trap)).toEqual({$unreadable: expect.stringContaining('a proxy')});
        expect(encode(new Proxy(() => 0, {get: () => (ran++, 'x')}))).toEqual({
            $unreadable: expect.stringContaining('a proxy'),
        });
        const thenable = {};
        Object.defineProperty(thenable, 'then', {get: () => (ran++, () => undefined)});
        expect(encode(thenable)).toEqual({});
        const error = new Error('real');
        Object.defineProperty(error, 'message', {get: () => (ran++, 'forged')});
        expect(encodeError(error)).toEqual({name: 'Error', message: '(not read: the message is not text)'});
        expect(encodeError({toString: () => (ran++, 'forged')})).toMatchObject({name: 'non-error'});
        const bytes = new Uint8Array([1, 2, 3]);
        Object.defineProperty(bytes, 'buffer', {get: () => (ran++, new Uint8Array([9]).buffer)});
        expect(encode(bytes)).toEqual({$bytes: Buffer.from([1, 2, 3]).toString('base64')});
        const date = new Date(0);
        Object.defineProperty(date, 'toISOString', {value: () => (ran++, 'forged')});
        expect(encode(date)).toEqual({$date: '1970-01-01T00:00:00.000Z'});
        const map = new Map([[1, 2]]);
        Object.defineProperty(map, Symbol.iterator, {value: () => (ran++, [][Symbol.iterator]())});
        expect(encode(map)).toEqual({$map: [[1, 2]]});
        expect(ran).toBe(0);
    });
});

describe("an error's name under a frozen realm (DEC-163)", () => {
    it("is the built-in class's name when the prototype's name is an accessor, which is not run", () => {
        const before = Object.getOwnPropertyDescriptor(TypeError.prototype, 'name')!;
        let ran = 0;
        Object.defineProperty(TypeError.prototype, 'name', {
            get: () => (ran++, 'forged'),
            set: () => undefined,
            configurable: true,
        });
        try {
            expect(encodeError(new TypeError('x'))).toEqual({name: 'TypeError', message: 'x'});
            class Mine extends Error {}
            expect(encodeError(new Mine('y'))).toEqual({name: 'Error', message: 'y'});
            expect(ran).toBe(0);
        } finally {
            Object.defineProperty(TypeError.prototype, 'name', before);
        }
    });
});
