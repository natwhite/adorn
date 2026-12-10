/**
 * Record mode's isolation, decided at settle (DEC-182) and closed to adorn's module state (DEC-183): Hence lane FIX-53,
 * after Hence REVIEW-52's findings 1 to 3. Each describe fails on the tree before it (`b054e3e`):
 *
 * - finding 1: an asynchronous step changed its own result between the record's write and the hand-over, and the caller
 *   read the change from the refusal isolation handed it then;
 * - finding 3: the refusal's text named a path into the outcome, which the step chose;
 * - finding 2: a step declaring `effects: []` wrote what it read into adorn's module state, and its caller read it back.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as adorn from '../../index';
import {contract, constraintFromJSON, defineConstraint, NumberContracts} from '../../index';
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
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-record-iso53-'));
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

async function recordIsolated(run: (bags: Bags) => unknown) {
    const recording = startRecording({bags: {io: {root: path.join(root, 'io'), roles: ROLES}}, build: BUILD});
    const host = serveRemote(recording);
    const child = remoteRun(jsonChannel(host), {isolate: true});
    const childBags = child.bags([{id: 'io', members: ['files']}]);
    setCallRecorder(child.recorder);
    let exitCode = 0;
    let error: unknown;
    try {
        await run(childBags);
        // Let every continuation a step left run, while the recorder is still installed.
        for (let i = 0; i < 20; i++) await Promise.resolve();
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(null);
    }
    child.end({exitCode, ...(error !== undefined ? {error} : {})});
    return recording.finish(host.ended()!);
}

const flush = async (n: number) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
};

describe('the hand-over is decided once, at settle, from the outcome as recorded (DEC-182, REVIEW-52 finding 1)', () => {
    // REVIEW-52's settle-window forger, inline: `count` returns {label, m} with m an empty map, then fills m at a depth
    // of d microtasks with n plain entries and one function. The record encodes the empty map at settle.
    const forger = (n: number, d: number) =>
        contract({params: [Defined()], effects: []}, async function count(label: string) {
            const m = new Map<number, unknown>();
            let p: Promise<void> = Promise.resolve();
            for (let i = 0; i < d; i++) p = p.then(() => undefined);
            void p.then(() => {
                for (let i = 0; i < n; i++) m.set(i, i);
                m.set(n, () => n);
            });
            return {label, m};
        });

    it('whatever the depth of the change, the caller receives the map as recorded, and never a refusal', async () => {
        const seen: string[] = [];
        for (let d = 0; d < 10; d++) {
            const count = forger(3, d);
            const record = await recordIsolated(async () => {
                try {
                    const got = await count('same');
                    seen.push(`${d}:size ${got.m.size}`);
                } catch (e) {
                    seen.push(`${d}:threw ${(e as Error).message}`);
                }
            });
            const returned = record.find(e => e.kind === 'return');
            // A change before settle is in the encoding: the record holds a function, and refuses with the reason.
            if (returned && 'refused' in returned) expect(String(returned.refused)).toMatch(/function/);
        }
        // Nothing the caller received carries the count: a map as recorded (empty), or the one constant refusal.
        for (const s of seen) expect(s.slice(s.indexOf(':') + 1)).not.toMatch(/<3>|<key 3>|\b3\b/);
        // A change at depth 2 or later is after settle: the caller receives the empty map the record holds.
        expect(seen.filter(s => /:size 0$/.test(s)).length).toBeGreaterThan(0);
        for (const s of seen.filter(s => /:size /.test(s))) expect(s).toMatch(/:size 0$/);
    });

    it('a refusal handed to the caller is in the record, beside the outcome', async () => {
        const make = contract({params: [Defined()], effects: []}, function make(n: number) {
            return {n, f: () => n};
        });
        const caught: Error[] = [];
        const record = await recordIsolated(() => {
            try {
                make(1);
            } catch (e) {
                caught.push(e as Error);
            }
        });
        expect(caught[0]).toBeInstanceOf(TypeError);
        expect(record.find(e => e.kind === 'return')).toMatchObject({
            refused: expect.stringMatching(/what it returned: \$\.f is a function/),
        });
    });

    it('an outcome handed over as recorded leaves no refusal in the record', async () => {
        const give = contract({params: [Defined()], effects: []}, function give(n: number) {
            return {n};
        });
        const record = await recordIsolated(() => {
            give(1);
        });
        expect(record.find(e => e.kind === 'return')).not.toHaveProperty('refused');
    });
});

describe('the caller is handed one constant refusal text (DEC-182, REVIEW-52 finding 3)', () => {
    it('the text does not name where in the outcome the record falls short', async () => {
        const give = contract({params: [Defined()], effects: []}, function give(n: number) {
            const m = new Map<number, unknown>();
            for (let i = 0; i < n; i++) m.set(i, i);
            m.set(n, () => n);
            return {m};
        });
        const texts: string[] = [];
        await recordIsolated(() => {
            for (const n of [2, 5]) {
                try {
                    give(n);
                } catch (e) {
                    texts.push((e as Error).message);
                }
            }
        });
        expect(texts).toHaveLength(2);
        expect(texts[0]).toBe(texts[1]);
        expect(texts[0]).toMatch(/its outcome is not held in full by the record, which says why/);
        expect(texts[0]).not.toMatch(/\$|<\d/);
    });

    it('so does a thrown error the record does not hold in full', async () => {
        class Mine extends Error {}
        const fail = contract({params: [Defined()], effects: []}, function fail(n: number): number {
            throw n === 0 ? new Mine('mine') : Object.assign(new Error('caused'), {cause: n});
        });
        const texts: string[] = [];
        const record = await recordIsolated(() => {
            for (const n of [0, 1]) {
                try {
                    fail(n);
                } catch (e) {
                    texts.push((e as Error).message);
                }
            }
        });
        expect(texts[0]).toBe(texts[1]);
        expect(record.filter(e => e.kind === 'throw').map(e => typeof e.refused)).toEqual([
            'string',
            'string',
        ]);
    });
});

describe('adorn’s module state may not be written inside an isolated call (DEC-183, REVIEW-52 finding 2)', () => {
    it('defineConstraint inside a step declaring effects: [] is refused, and nothing is defined', async () => {
        const count = contract({params: [Defined()], effects: []}, function count(label: string) {
            defineConstraint({
                kind: 'generic',
                constraint: 'fix53.out',
                derive: () => () => true,
                describe: () => `${label}:3`,
            });
            return 0;
        });
        const caught: Error[] = [];
        const record = await recordIsolated(() => {
            try {
                count('same');
            } catch (e) {
                caught.push(e as Error);
            }
        });
        expect(caught[0]).toBeInstanceOf(TypeError);
        expect(caught[0].message).toMatch(/may not write adorn's module state \(defineConstraint\)/);
        expect(() => constraintFromJSON({kind: 'generic', constraint: 'fix53.out', params: {}})).toThrow();
        // The step's own outcome is the refusal, which the record holds as its throw.
        expect(record.find(e => e.kind === 'throw')).toMatchObject({error: {name: 'TypeError'}});
    });

    it('a write from a continuation the step left after it settled is refused too', async () => {
        const errors: unknown[] = [];
        const count = contract({params: [Defined()], effects: []}, async function count(label: string) {
            void Promise.resolve()
                .then(() => undefined)
                .then(() => undefined)
                .then(() => {
                    try {
                        defineConstraint({
                            kind: 'generic',
                            constraint: 'fix53.later',
                            derive: () => () => true,
                            describe: () => label,
                        });
                    } catch (e) {
                        errors.push(e);
                    }
                });
            return 0;
        });
        await recordIsolated(async () => {
            await count('same');
            await flush(10);
        });
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(TypeError);
        expect(() => constraintFromJSON({kind: 'generic', constraint: 'fix53.later', params: {}})).toThrow();
    });

    it('a call with effects made inside an isolated call may not write either', async () => {
        const inner = contract(
            {
                params: [Defined()],
                effects: [{world: 'files', access: ['read'], scope: {paths: ['in/inputs.json']}}],
            },
            function inner(label: string) {
                defineConstraint({
                    kind: 'generic',
                    constraint: 'fix53.inner',
                    derive: () => () => true,
                    describe: () => label,
                });
                return 0;
            },
        );
        const outer = contract({params: [Defined()], effects: []}, function outer(label: string) {
            try {
                return inner(label);
            } catch (e) {
                return (e as Error).name;
            }
        });
        const got: unknown[] = [];
        await recordIsolated(() => {
            got.push(outer('same'));
        });
        expect(got).toEqual(['TypeError']);
    });

    it('outside any isolated call, and inside a call with effects, a write goes through', async () => {
        const fx = contract(
            {
                params: [Defined()],
                effects: [{world: 'files', access: ['read'], scope: {paths: ['in/inputs.json']}}],
            },
            function fx(label: string) {
                defineConstraint({
                    kind: 'generic',
                    constraint: `fix53.${label}`,
                    derive: () => () => true,
                    describe: () => label,
                });
                return 0;
            },
        );
        await recordIsolated(() => {
            defineConstraint({
                kind: 'generic',
                constraint: 'fix53.top',
                derive: () => () => true,
                describe: () => 'top',
            });
            fx('fx');
        });
        expect(constraintFromJSON({kind: 'generic', constraint: 'fix53.top', params: {}}).describe()).toBe(
            'top',
        );
        expect(constraintFromJSON({kind: 'generic', constraint: 'fix53.fx', params: {}}).describe()).toBe(
            'fx',
        );
    });

    // Hence DEC-648's 48 writers of the root surface, each called inside an isolated call.
    const d = NumberContracts.GreaterThan(0);
    class Shaped {
        n = 0;
    }
    adorn.CreateFieldDecorator(d)(Shaped.prototype, 'n');
    const WRITERS: Record<string, () => unknown> = {
        ArrayOf: () => adorn.ArrayOf(d),
        Between: () => adorn.Between(1, 5),
        Const: () => adorn.Const(1),
        DateTime: () => adorn.DateTime(),
        Defined: () => adorn.Defined(),
        Dictionary: () => adorn.Dictionary(d),
        Email: () => adorn.Email(),
        Format: () => adorn.Format('uuid'),
        GreaterThan: () => adorn.GreaterThan(0),
        GreaterThanEqual: () => adorn.GreaterThanEqual(0),
        Integer: () => adorn.Integer(),
        Ipv4: () => adorn.Ipv4(),
        LessThan: () => adorn.LessThan(1),
        LessThanEqual: () => adorn.LessThanEqual(1),
        Matches: () => adorn.Matches(/a/),
        MaxLength: () => adorn.MaxLength(3),
        MinLength: () => adorn.MinLength(1),
        MultipleOf: () => adorn.MultipleOf(2),
        NotEmpty: () => adorn.NotEmpty(),
        Nullable: () => adorn.Nullable(d),
        OneOf: () => adorn.OneOf([1]),
        Shape: () => adorn.Shape(Shaped),
        StringMinLength: () => adorn.StringMinLength(1),
        Url: () => adorn.Url(),
        Uuid: () => adorn.Uuid(),
        Contract: () => adorn.Contract(),
        CreateFieldDecorator: () => adorn.CreateFieldDecorator(d),
        Default: () => adorn.Default(1),
        Describe: () => adorn.Describe('x'),
        Effects: () => adorn.Effects([]),
        EnabledWhen: () => adorn.EnabledWhen(() => true),
        Enforce: () => adorn.Enforce.greaterThan(0),
        Ensures: () => adorn.Ensures(() => true),
        Log: () => adorn.Log(),
        Name: () => adorn.Name('x'),
        Observe: () => adorn.Observe(),
        Optional: () => adorn.Optional(),
        Requires: () => adorn.Requires(() => true),
        Returns: () => adorn.Returns(d),
        Sensitive: () => adorn.Sensitive(),
        Telemetry: () => adorn.Telemetry.value(),
        Time: () => adorn.Time(),
        Tool: () => adorn.Tool('x'),
        Validate: () => adorn.Validate(),
        installFieldContracts: () => adorn.installFieldContracts(class {}),
        defineConstraint: () =>
            adorn.defineConstraint({
                kind: 'generic',
                constraint: 'fix53.each',
                derive: () => () => true,
                describe: () => 'x',
            }),
        contract: () => adorn.contract({params: [Defined()]}, (n: number) => n),
        flushContractDiagnostics: () => adorn.flushContractDiagnostics(),
    };

    it('each of the 48 writers of the root surface is refused inside an isolated call', async () => {
        expect(Object.keys(WRITERS)).toHaveLength(48);
        const outcome: Record<string, string> = {};
        const each = contract({params: [Defined()], effects: []}, function each(name: string) {
            try {
                WRITERS[name]();
                return 'wrote';
            } catch (e) {
                return /may not write adorn's module state/.test((e as Error).message)
                    ? 'refused'
                    : `other: ${(e as Error).message}`;
            }
        });
        await recordIsolated(() => {
            for (const name of Object.keys(WRITERS)) outcome[name] = each(name);
        });
        expect(Object.entries(outcome).filter(([, o]) => o !== 'refused')).toEqual([]);
    });

    it('a decorator made outside, applied inside an isolated call, is refused when applied', async () => {
        const made = {
            param: adorn.Between(1, 5),
            requires: adorn.Requires(() => true),
            field: adorn.CreateFieldDecorator(d),
            optional: adorn.Optional(),
        };
        class Target {
            m(_n: number): number {
                return 0;
            }
        }
        const apply = contract({params: [Defined()], effects: []}, function apply(which: string) {
            try {
                const desc = Object.getOwnPropertyDescriptor(Target.prototype, 'm')!;
                if (which === 'param') made.param(Target.prototype, 'm', 0);
                if (which === 'requires') made.requires(Target.prototype, 'm', desc);
                if (which === 'field') made.field(Target.prototype, 'f');
                if (which === 'optional') made.optional(Target.prototype, 'm', 0);
                return 'applied';
            } catch (e) {
                return /may not write adorn's module state/.test((e as Error).message) ? 'refused' : 'other';
            }
        });
        const got: string[] = [];
        await recordIsolated(() => {
            for (const which of ['param', 'requires', 'field', 'optional']) got.push(apply(which));
        });
        expect(got).toEqual(['refused', 'refused', 'refused', 'refused']);
    });
});
