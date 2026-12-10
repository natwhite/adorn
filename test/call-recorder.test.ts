/**
 * The call recorder seam (Hence DEC-404): what `contract()` tells an installed run recorder, and that the value-free
 * sink is unchanged. The lifecycle fixture: nested sync and async steps, on success, a precondition failure (the body
 * never runs), a body rejection and a postcondition failure; exactly one terminal outcome each time.
 */

import {capabilities, contract, setObservationSink, NumberContracts} from '../index';
import type {Capabilities, FilesCapability} from '../index';
import type {BandOutcome, CallOutcome, CallRecorder, ObservationCall, RecordedEffect} from '../observe';
import {getCallRecorder, guardProbing, setCallRecorder} from '../observe';
import {resetConfiguration} from '../src/Core/Configuration';
import {Defined} from '../src/Contracts/value';

type Seen =
    | {at: 'enter'; callId: number; name: string; args: unknown[]; parent: number | null}
    | {at: 'band'; callId: number; outcome: BandOutcome}
    | {at: 'effect'; callId: number; effect: RecordedEffect}
    | {at: 'settle'; callId: number; outcome: CallOutcome};

function spy(): {recorder: CallRecorder; seen: Seen[]} {
    const seen: Seen[] = [];
    const stack: number[] = [];
    let current: number | null = null;
    const recorder: CallRecorder = {
        enter: c =>
            seen.push({at: 'enter', callId: c.callId, name: c.name, args: [...c.args], parent: current}),
        within(callId, run) {
            // Synchronous nesting only: enough for the sync fixture, where no await crosses a call.
            stack.push(callId);
            const before = current;
            current = callId;
            try {
                return run();
            } finally {
                current = before;
                stack.pop();
            }
        },
        band: (callId, outcome) => seen.push({at: 'band', callId, outcome}),
        effect: (callId, effect) => seen.push({at: 'effect', callId, effect}),
        settle: (callId, outcome) => seen.push({at: 'settle', callId, outcome}),
    };
    return {recorder, seen};
}

afterEach(() => {
    setCallRecorder(null);
    setObservationSink(null);
    resetConfiguration();
});

const terminals = (seen: Seen[], callId: number) =>
    seen.filter(s => s.at === 'settle' && s.callId === callId);

describe('the call recorder seam (Hence DEC-404)', () => {
    it('is off until installed, and refuses a recorder missing a member', () => {
        expect(getCallRecorder()).toBeNull();
        expect(() => setCallRecorder({enter() {}} as unknown as CallRecorder)).toThrow(/no within/);
    });

    it('records nested sync calls: arguments before the first band, every band held, one terminal each, the parent', () => {
        const {recorder, seen} = spy();
        const inner = contract(
            {
                params: [NumberContracts.Between(0, 10)],
                returns: NumberContracts.GreaterThanEqual(0),
                ensures: [(r: number) => r >= 0],
            },
            function inner(n: number) {
                return n * 2;
            },
        );
        const outer = contract(
            {params: [Defined()], requires: [(n: number) => n < 5]},
            function outer(n: number) {
                return inner(n) + 1;
            },
        );
        setCallRecorder(recorder);
        const result = outer(3);
        expect(result).toBe(7);
        const enters = seen.filter((s): s is Extract<Seen, {at: 'enter'}> => s.at === 'enter');
        expect(enters.map(e => [e.name, e.args])).toEqual([
            ['outer', [3]],
            ['inner', [3]],
        ]);
        expect(enters[0].parent).toBeNull();
        expect(enters[1].parent).toBe(enters[0].callId);
        const bandsOf = (id: number) =>
            seen
                .filter((s): s is Extract<Seen, {at: 'band'}> => s.at === 'band' && s.callId === id)
                .map(s => s.outcome);
        expect(bandsOf(enters[0].callId)).toEqual([
            {band: 'params', clauses: 1, held: true},
            {band: 'signature', clauses: 1, held: true},
            {band: 'requires', clauses: 1, held: true},
        ]);
        expect(bandsOf(enters[1].callId)).toEqual([
            {band: 'params', clauses: 1, held: true},
            {band: 'signature', clauses: 1, held: true},
            {band: 'returns', clauses: 1, held: true},
            {band: 'ensures', clauses: 1, held: true},
        ]);
        expect(terminals(seen, enters[0].callId)).toEqual([
            {at: 'settle', callId: enters[0].callId, outcome: {outcome: 'returned', value: 7}},
        ]);
        expect(terminals(seen, enters[1].callId)).toHaveLength(1);
        // The terminal comes after the call's last band.
        const lastBand = seen.map(s => s.at === 'band' && s.callId === enters[1].callId).lastIndexOf(true);
        expect(seen.findIndex(s => s.at === 'settle' && s.callId === enters[1].callId)).toBeGreaterThan(
            lastBand,
        );
    });

    it('a precondition failure: the body never runs, the band failed, and one terminal throw', () => {
        const {recorder, seen} = spy();
        let ran = false;
        const f = contract({params: [Defined()], requires: [(n: number) => n > 0]}, function f(n: number) {
            ran = true;
            return n;
        });
        setCallRecorder(recorder);
        expect(() => f(-1)).toThrow(/precondition/i);
        expect(ran).toBe(false);
        const id = (seen[0] as Extract<Seen, {at: 'enter'}>).callId;
        const requires = seen.find(s => s.at === 'band' && s.outcome.band === 'requires') as Extract<
            Seen,
            {at: 'band'}
        >;
        expect(requires.outcome.held).toBe(false);
        expect(requires.outcome.failed?.blame).toBe('caller');
        const ends = terminals(seen, id);
        expect(ends).toHaveLength(1);
        expect((ends[0] as Extract<Seen, {at: 'settle'}>).outcome.outcome).toBe('threw');
    });

    it('a params failure is recorded before the body, with the failing facts', () => {
        const {recorder, seen} = spy();
        const f = contract({params: [NumberContracts.Between(1, 7)]}, (n: number) => n);
        setCallRecorder(recorder);
        expect(() => f(99)).toThrow();
        const params = seen.find(s => s.at === 'band') as Extract<Seen, {at: 'band'}>;
        expect(params.outcome).toMatchObject({band: 'params', clauses: 1, held: false});
        expect(terminals(seen, params.callId)).toHaveLength(1);
    });

    it('an async body that rejects: one terminal throw, after it settles; the call stays async', async () => {
        const {recorder, seen} = spy();
        const f = contract({params: [Defined()]}, async function f(_n: number) {
            throw new Error('nope');
        });
        setCallRecorder(recorder);
        const pending = f(1);
        expect(pending).toBeInstanceOf(Promise);
        expect(seen.filter(s => s.at === 'settle')).toHaveLength(0);
        await expect(pending).rejects.toThrow('nope');
        const ends = seen.filter(s => s.at === 'settle');
        expect(ends).toHaveLength(1);
        expect(((ends[0] as Extract<Seen, {at: 'settle'}>).outcome as {error: Error}).error.message).toBe(
            'nope',
        );
    });

    it('a postcondition failure after an awaited body: the ensures band failed, one terminal throw', async () => {
        const {recorder, seen} = spy();
        const f = contract({params: [Defined()], ensures: [(r: number) => r > 100]}, async (n: number) => n);
        setCallRecorder(recorder);
        await expect(f(1)).rejects.toThrow();
        const ensures = seen.find(s => s.at === 'band' && s.outcome.band === 'ensures') as Extract<
            Seen,
            {at: 'band'}
        >;
        expect(ensures.outcome.held).toBe(false);
        expect(ensures.outcome.failed?.blame).toBe('callee');
        expect(seen.filter(s => s.at === 'settle')).toHaveLength(1);
    });

    it('a synchronous function stays synchronous under a recorder', () => {
        const {recorder} = spy();
        const f = contract({params: [Defined()]}, (n: number) => n + 1);
        setCallRecorder(recorder);
        expect(f(1)).toBe(2);
    });

    it('the value-free sink still receives no arguments', () => {
        const {recorder} = spy();
        const calls: ObservationCall[] = [];
        setObservationSink({scope: (call, proceed) => (calls.push(call), proceed())});
        setCallRecorder(recorder);
        const f = contract({params: [Defined()], observe: {name: 'f'}}, (n: number) => n);
        f(42);
        expect(calls).toHaveLength(1);
        expect(calls[0].values).toEqual([]);
        expect(Object.keys(calls[0])).not.toContain('arguments');
        expect(Object.keys(calls[0])).not.toContain('args');
    });

    it('the effects band: uses counted, a refusal reported where the guard made it, and guard probes marked', () => {
        const {recorder, seen} = spy();
        const probes: Array<[string, string | undefined]> = [];
        const files: FilesCapability = {
            locate: (p: string) => (probes.push(['locate', guardProbing()]), p),
            locateEntry: (p: string) => p,
            exists: (p: string) => (probes.push(['exists', guardProbing()]), false),
            read: async () => '',
            readSync: () => '',
            write: async () => undefined,
            writeSync: () => undefined,
            remove: async () => undefined,
            removeSync: () => undefined,
        };
        const bag: Capabilities = capabilities({files});
        const body = (caps: typeof bag, where: string) => {
            caps.files!.exists(where);
            caps.files!.writeSync(where, 'x');
        };
        // Writes only: the step's exists is a read of out/a.txt, which the declaration does not give.
        const writesOnly = contract(
            {
                params: [Defined(), Defined()],
                effects: [{world: 'files', access: ['create', 'write'], scope: {paths: ['out/**']}}],
            },
            body,
        );
        setCallRecorder(recorder);
        expect(() => writesOnly(bag, 'out/a.txt')).toThrow();
        const refusals = seen.filter((s): s is Extract<Seen, {at: 'effect'}> => s.at === 'effect');
        expect(refusals).toHaveLength(1);
        expect(refusals[0].effect).toMatchObject({
            reason: 'undeclared',
            refused: true,
            use: {world: 'files', access: 'read', place: 'out/a.txt', operation: 'files.exists'},
        });
        const band = seen.find(s => s.at === 'band' && s.outcome.band === 'effects') as Extract<
            Seen,
            {at: 'band'}
        >;
        expect(band.outcome).toMatchObject({held: false, uses: 1, clauses: 1});
        // Only the guard's probe reached the raw bag; the refused exists never ran.
        expect(probes).toEqual([['locate', 'files.exists']]);

        // Reads too: the step's own exists is not a guard probe; the guard's are, each naming the operation judged.
        seen.length = 0;
        probes.length = 0;
        const readsToo = contract(
            {
                params: [Defined(), Defined()],
                effects: [{world: 'files', access: ['read', 'create', 'write'], scope: {paths: ['out/**']}}],
            },
            body,
        );
        readsToo(bag, 'out/a.txt');
        expect(probes).toEqual([
            ['locate', 'files.exists'],
            ['exists', undefined],
            ['exists', 'files.write'],
            ['locate', 'files.writeSync'],
        ]);
        const held = seen.find(s => s.at === 'band' && s.outcome.band === 'effects') as Extract<
            Seen,
            {at: 'band'}
        >;
        expect(held.outcome).toEqual({band: 'effects', clauses: 1, held: true, uses: 2});
        expect(guardProbing()).toBeUndefined();
    });
});

describe('handIn and handOut (DEC-180)', () => {
    it('the body runs on the arguments handIn gives, and the caller receives the outcome handOut gives', () => {
        const {recorder, seen} = spy();
        const bodyGot: unknown[] = [];
        const kept = {k: 1};
        setCallRecorder({
            ...recorder,
            handIn: (_id, args) => args.map(a => ({...(a as object)})),
            handOut: (_id, outcome) =>
                outcome.outcome === 'returned'
                    ? {outcome: 'returned', value: {...(outcome.value as object)}}
                    : outcome,
        });
        const step = contract({params: [Defined()]}, function step(o: object) {
            bodyGot.push(o);
            return kept;
        });
        const mine = {n: 1};
        const out = step(mine);
        expect(bodyGot[0]).toEqual({n: 1});
        expect(bodyGot[0]).not.toBe(mine);
        expect(out).toEqual({k: 1});
        expect(out).not.toBe(kept);
        // `settle` is told the call's own outcome; only the caller's is replaced.
        const id = (seen.find(s => s.at === 'enter') as {callId: number}).callId;
        expect(terminals(seen, id)).toHaveLength(1);
        expect((seen.find(s => s.at === 'settle') as {outcome: CallOutcome}).outcome).toEqual({
            outcome: 'returned',
            value: kept,
        });
    });

    it('a handIn throw is the call\u2019s outcome: settled, handed out, and the body does not run', () => {
        const {recorder, seen} = spy();
        let ran = false;
        setCallRecorder({
            ...recorder,
            handIn: () => {
                throw new TypeError('refused');
            },
            handOut: (_id, outcome) => outcome,
        });
        const step = contract({params: [Defined()]}, function step(n: number) {
            ran = true;
            return n;
        });
        expect(() => step(1)).toThrow('refused');
        expect(ran).toBe(false);
        expect(seen.filter(s => s.at === 'settle')).toHaveLength(1);
    });

    it('handOut may turn a return into a throw, and a throw into another; an async call\u2019s promise follows it', async () => {
        const {recorder} = spy();
        setCallRecorder({
            ...recorder,
            handOut: (_id, outcome) =>
                outcome.outcome === 'returned'
                    ? {outcome: 'threw', error: new RangeError('not handed')}
                    : {outcome: 'returned', value: 'recovered'},
        });
        const sync = contract({params: [Defined()]}, function sync(n: number) {
            return n;
        });
        const fails = contract({params: [Defined()]}, function fails(_n: number): number {
            throw new Error('own');
        });
        const later = contract({params: [Defined()]}, async function later(n: number) {
            await Promise.resolve();
            return n;
        });
        expect(() => sync(1)).toThrow('not handed');
        expect(fails(1)).toBe('recovered');
        await expect(later(1)).rejects.toThrow('not handed');
    });
});
