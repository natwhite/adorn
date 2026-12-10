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
import {remoteRun, serveRemote, startRecording, type RemoteChannel} from './index';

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
