/**
 * Objects the record addon hands the code and reads back (DEC-161; Hence REVIEW-45 finding 3). A bag's members were
 * plain objects: code holding the bag could replace `files.read` and `files.locate`, so the guard's probe and the
 * step's read were answered by the code, the effects band said `uses: 1`, and the host never performed a use. Each
 * member a record bag makes is now frozen, and the host faults a band that claims more uses than it saw.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {contract} from '../../index';
import type {Capabilities} from '../../index';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {recordRun, remoteRun, serveRemote, startRecording, type RemoteChannel} from './index';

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
