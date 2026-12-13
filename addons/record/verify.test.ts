/**
 * The verifier's evaluator (DEC-169; Adorn DEC-168, Hence DEC-469).
 *
 * - One evaluator: the same calls, judged in process by `contract()` (recorded) and again from the record by the
 *   verifier, give the same verdict and the same failure facts for every band the run reached, under the default
 *   policy and under a policy that lets every band run; and both go through `src/Functional/bands.ts`.
 * - Fresh decodes, snapshot-derived checks, the host's log, and `unknown` where a value does not decode.
 * - Load once, verify many.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    contract,
    NumberContracts,
    ObjectContracts,
    RelationContracts as R,
    setViolationPolicy,
} from '../../index';
import type {Capabilities} from '../../index';
import {contractSnapshot} from '../../introspection';
import {setCallRecorder} from '../../observe';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import * as bands from '../../src/Functional/bands';
import * as record from './index';
import {
    callsOfRecord,
    contractDigest,
    createVerifier,
    decode,
    snapshotDigest,
    startRecording,
    stepsOfModule,
    verifyRecord,
    type CallVerdicts,
    type Json,
    type RecordEntry,
    type RecordedCall,
} from './index';

const BUILD = {code: 'sha256:fixture', entry: 'job.ts', export: 'run'};

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-verify-'));
    fs.mkdirSync(path.join(root, 'in'));
    fs.writeFileSync(path.join(root, 'in', 'a.txt'), 'alpha');
    fs.writeFileSync(path.join(root, 'secret.txt'), 'shh');
});
afterEach(() => {
    setCallRecorder(null);
    resetConfiguration();
    fs.rmSync(root, {recursive: true, force: true});
});

// ---------------------------------------------------------------------------
// The steps: honest code, each band failing on some input.
// ---------------------------------------------------------------------------

const scale = contract(
    {
        params: [NumberContracts.Between(0, 100)],
        requires: [R.GreaterThan(R.Arg(0), R.Value(0))],
        returns: NumberContracts.GreaterThanEqual(0),
        ensures: [{predicate: (r: number, n: number) => r === n * 2, description: 'doubles', id: 'double'}],
        effects: [],
    },
    function scale(n: number): number {
        if (n === 7) return -1; // the returns band fails
        if (n === 9) return 19; // the ensures band fails
        return n * 2;
    },
);

const grow = contract(
    {
        params: [ObjectContracts.Fields({count: NumberContracts.GreaterThanEqual(0)})],
        ensures: [
            {
                relation: R.Equal(R.Result('count'), R.Old('count')),
                capture: (o: {count: number}) => ({count: o.count + 1}),
                description: 'one more',
            },
        ],
        effects: [],
    },
    function grow(o: {count: number}): {count: number} {
        return {count: o.count === 3 ? 99 : o.count + 1};
    },
);

const readOne = contract(
    {
        params: [Defined(), Defined()],
        effects: [{world: 'files', access: ['read'], scope: {paths: ['in/*']}}],
    },
    function readOne(io: Capabilities, p: string): string {
        return io.files!.readSync(p);
    },
);

const STEPS = {scale, grow, readOne};

/** Run `body` recorded in process; return the record. */
function recordInProcess(body: (io: Capabilities) => void, policy: 'throw' | 'suppress'): RecordEntry[] {
    const recording = startRecording({bags: {io: {root}}, build: BUILD});
    if (policy === 'suppress') setViolationPolicy(() => undefined);
    setCallRecorder(recording.recorder);
    try {
        body(recording.bags.io);
    } finally {
        setCallRecorder(null);
    }
    return recording.finish({exitCode: 0});
}

const attempt = (f: () => unknown): void => {
    try {
        f();
    } catch {
        // a band's refusal: the record holds it
    }
};

const CALLS = (io: Capabilities): void => {
    for (const n of [5, 500, 0, 7, 9]) attempt(() => scale(n));
    attempt(() => (scale as (...a: unknown[]) => unknown)(5, 6)); // past the signature
    for (const count of [1, 3, -1]) attempt(() => grow({count}));
    attempt(() => readOne(io, 'in/a.txt'));
    attempt(() => readOne(io, 'secret.txt'));
};

/**
 * Every band the run reached: the verifier says what the run said, with the same failure facts. The one exception is a
 * band after the body of a call that threw: the record holds no result, so the verifier leaves it unknown. Returns how
 * many bands were compared, and how many were left unknown so.
 */
function expectAgreement(
    entries: RecordEntry[],
    verdicts: CallVerdicts[],
): {compared: number; noResult: number} {
    const calls = callsOfRecord(entries);
    let compared = 0;
    let noResult = 0;
    calls.forEach((call, k) => {
        const v = verdicts[k];
        expect(v.faults).toEqual([]);
        expect(v.contract).toBe('matches');
        for (const c of call.claimed ?? []) {
            const band = v.bands.find(b => b.band === c.band)!;
            if (band.verdict === 'unknown') {
                noResult += 1;
                continue;
            }
            expect({call: call.call, band: c.band, verdict: band.verdict}).toEqual({
                call: call.call,
                band: c.band,
                verdict: c.held ? 'held' : 'failed',
            });
            expect(band.clauses).toBe(c.clauses);
            expect(JSON.parse(JSON.stringify(band.failed ?? null))).toEqual(c.failed ?? null);
            if (c.band === 'effects') expect(band.uses).toBe(c.uses);
            compared += 1;
        }
    });
    return {compared, noResult};
}

describe('one evaluator: in process and out of process judge the same calls alike (DEC-169)', () => {
    it.each(['throw', 'suppress'] as const)(
        'every band the run reached, under the %s policy, has the same verdict and facts',
        policy => {
            const entries = recordInProcess(CALLS, policy);
            const verifier = createVerifier(stepsOfModule(STEPS));
            const {compared, noResult} = expectAgreement(entries, verifyRecord(verifier, entries));
            // Every band the run reached is compared. Under the throw policy, a call whose band after the body threw
            // carries the result those bands were given (format /2, DEC-170): scale(7)'s returns, scale(9)'s returns
            // and ensures, grow({count: 3})'s ensures are judged again, not left unknown (they were 4 under /1).
            expect(noResult).toBe(0);
            if (policy === 'throw')
                expect(
                    callsOfRecord(entries).filter(
                        c => c.outcome?.kind === 'throw' && c.outcome.judged !== undefined,
                    ).length,
                ).toBe(3);
            // Each band failed somewhere, and held somewhere.
            const claimed = callsOfRecord(entries).flatMap(c => c.claimed ?? []);
            for (const band of ['params', 'signature', 'requires', 'effects', 'returns', 'ensures'])
                expect(new Set(claimed.filter(c => c.band === band).map(c => c.held))).toEqual(
                    new Set([true, false]),
                );
            expect(compared).toBeGreaterThan(policy === 'throw' ? 30 : 40);
        },
    );

    it('both go through the band evaluator: contract() and the verifier call the same judges', () => {
        const spy = jest.spyOn(bands, 'judgeReturns');
        try {
            attempt(() => scale(7));
            expect(spy).toHaveBeenCalledTimes(1);
            const verifier = createVerifier({scale});
            verifier.verify({step: 'scale', args: [7], outcome: {kind: 'return', value: -1}});
            expect(spy).toHaveBeenCalledTimes(2);
            expect(spy.mock.results.map(r => (r.value as bands.BandJudgement).outcome.held)).toEqual([
                false,
                false,
            ]);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('what the verifier is given and how it judges', () => {
    it('a call ran under the contract it says: the digest is the snapshot digest the recorder writes', () => {
        const verifier = createVerifier({scale});
        expect(snapshotDigest(contractSnapshot(scale))).toBe(contractDigest(scale));
        const good = verifier.verify({
            step: 'scale',
            contract: contractDigest(scale),
            args: [5],
            outcome: {kind: 'return', value: 10},
        });
        expect(good.contract).toBe('matches');
        expect(good.faults).toEqual([]);
        const other = verifier.verify({
            step: 'scale',
            contract: 'sha256:other',
            args: [5],
            outcome: {kind: 'return', value: 10},
        });
        expect(other.contract).toBe('differs');
        expect(other.faults[0]).toMatch(/does not declare/);
    });

    it('a snapshot alone judges every reified band; a closure clause is unknown without the module', () => {
        const json = JSON.parse(JSON.stringify(contractSnapshot(scale)));
        const verifier = createVerifier({scale: {snapshot: json}});
        const v = verifier.verify({step: 'scale', args: [7], outcome: {kind: 'return', value: -1}});
        const by = Object.fromEntries(v.bands.map(b => [b.band, b]));
        expect(by.params.verdict).toBe('held');
        expect(by.requires.verdict).toBe('held');
        expect(by.returns.verdict).toBe('failed');
        expect(by.ensures.verdict).toBe('unknown');
        expect(by.ensures.partly).toMatch(/closure, and no module/);
        // With the module beside it, the closure runs.
        const both = createVerifier({scale: {snapshot: json, contract: scale}});
        expect(
            both
                .verify({step: 'scale', args: [9], outcome: {kind: 'return', value: 19}})
                .bands.find(b => b.band === 'ensures')!.verdict,
        ).toBe('failed');
    });

    it('a snapshot that is not the module contract is refused at load', () => {
        const json = JSON.parse(JSON.stringify(contractSnapshot(grow)));
        expect(() => createVerifier({scale: {snapshot: json, contract: scale}})).toThrow(
            /not the snapshot given/,
        );
    });

    it('each clause gets its own fresh decode: a clause that changes its input changes only its copy', () => {
        // FIX-45-ADORN clause-mutate: `settle` sets the result's total to -1 and holds; the returns band runs first.
        const settleClause = (r: {total: number}) => {
            r.total = -1;
            return true;
        };
        const total = contract(
            {
                params: [Defined()],
                returns: ObjectContracts.Fields({total: NumberContracts.GreaterThanEqual(0)}),
                ensures: [settleClause, (r: {total: number}) => r.total >= 0],
                effects: [],
            },
            function total(items: number[]) {
                return {total: items.length};
            },
        );
        const v = createVerifier({total}).verify({
            step: 'total',
            args: [[5]],
            outcome: {kind: 'return', value: {total: 1}},
            uses: [],
        });
        expect(v.bands.map(b => [b.band, b.verdict])).toEqual([
            ['params', 'held'],
            ['signature', 'held'],
            ['effects', 'held'],
            ['returns', 'held'],
            ['ensures', 'held'],
        ]);
    });

    it('a value the record cannot decode leaves its band unknown, never held', () => {
        const box = contract(
            {params: [Defined()], ensures: [(r: {count: number}) => r.count >= 0], effects: []},
            function box(n: number) {
                return {count: n};
            },
        );
        const verifier = createVerifier({box});
        const values: Json[] = [
            {
                $instance: 'Box',
                fields: {},
                accessors: ['count'],
                opaque: 'private fields and inherited accessors are not read',
            },
            {$unreadable: 'a proxy: its members are answered by code, so it is not read'},
            {$promise: true},
            {count: {$accessor: 'get'}},
        ];
        for (const value of values) {
            const ensures = verifier
                .verify({step: 'box', args: [1], outcome: {kind: 'return', value}, uses: []})
                .bands.find(b => b.band === 'ensures')!;
            expect(ensures.verdict).toBe('unknown');
            expect(ensures.partly).toMatch(/does not decode/);
        }
    });

    it('a clause that reads a capability bag is unknown: the verifier holds no bag', () => {
        const probe = contract(
            {
                params: [Defined()],
                requires: [(io: Capabilities) => io.files!.exists('in/a.txt')],
                effects: [{world: 'files', access: ['read'], scope: {unscoped: 'the probe reads any file'}}],
            },
            function probe(_io: Capabilities) {
                return 1;
            },
        );
        const v = createVerifier({probe}).verify({
            step: 'probe',
            args: [{$bag: 'io'}],
            outcome: {kind: 'return', value: 1},
            uses: [],
        });
        const by = Object.fromEntries(v.bands.map(b => [b.band, b]));
        expect(by.params.verdict).toBe('held'); // `Defined()` reads nothing of the bag
        expect(by.requires.verdict).toBe('unknown');
        expect(by.requires.partly).toMatch(/capability bag/);
    });

    it('the effects band is judged from the host log with the frame rule', () => {
        const verifier = createVerifier({readOne});
        const call = (uses: RecordedCall['uses']): RecordedCall => ({
            step: 'readOne',
            args: [{$bag: 'io'}, 'x'],
            outcome: {kind: 'return', value: 'alpha'},
            uses,
        });
        const effects = (c: RecordedCall) => verifier.verify(c).bands.find(b => b.band === 'effects')!;
        expect(
            effects(call([{world: 'files', access: ['read'], place: 'in/a.txt', operation: 'files.read'}])),
        ).toMatchObject({verdict: 'held', uses: 1});
        expect(
            effects(call([{world: 'files', access: ['read'], place: 'secret.txt', operation: 'files.read'}])),
        ).toMatchObject({verdict: 'failed', uses: 1});
        expect(
            effects(call([{world: 'files', access: ['write'], place: null, operation: 'files.write'}]))
                .verdict,
        ).toBe('failed');
        // Where a read was is not recorded, and a read is declared somewhere: not decided.
        expect(
            effects(call([{world: 'files', access: ['read'], place: null, operation: 'files.read'}])).verdict,
        ).toBe('unknown');
        expect(effects(call(undefined)).verdict).toBe('unknown');
        // A bag inside an argument cannot be guarded (DEC-142).
        const inside = verifier.verify({
            step: 'readOne',
            args: [{$bag: 'io'}, {nested: {$bag: 'io'}}],
            outcome: {kind: 'return', value: 'x'},
            uses: [],
        });
        expect(inside.bands.find(b => b.band === 'effects')!.verdict).toBe('failed');
    });

    it('an ensures clause is judged against the arguments as entered, and says so when the body could change them', () => {
        const tally = contract(
            {params: [Defined()], ensures: [(r: number, items: number[]) => r === items.length], effects: []},
            function tally(items: number[]) {
                return items.length;
            },
        );
        const t = createVerifier({tally}).verify({
            step: 'tally',
            args: [[1, 2]],
            outcome: {kind: 'return', value: 2},
            uses: [],
        });
        const ensures = t.bands.find(b => b.band === 'ensures')!;
        expect(ensures.verdict).toBe('held');
        expect(ensures.partly).toMatch(/as the call entry recorded them/);
        // A relation that reads no argument, or arguments that are values only, cannot be changed under it: no mark.
        const g = createVerifier({grow}).verify({
            step: 'grow',
            args: [{count: 1}],
            outcome: {kind: 'return', value: {count: 2}},
            uses: [],
        });
        expect(g.bands.find(b => b.band === 'ensures')).toMatchObject({verdict: 'held'});
        expect(g.bands.find(b => b.band === 'ensures')!.partly).toBeUndefined();
        const s = createVerifier({scale}).verify({
            step: 'scale',
            args: [5],
            outcome: {kind: 'return', value: 10},
            uses: [],
        });
        expect(s.bands.find(b => b.band === 'ensures')!.partly).toBeUndefined();
    });
});
describe('FIX050-14: a malformed lossless body is unknown, not a throw', () => {
    // A record whose framing/sequence/counts are valid (so `readRecord` accepts it), but whose call args carry an
    // ill-shaped lossless body — a `$map` or `$set` whose body is not the array (of pairs) that `decode` requires —
    // used to make `decode` throw out of `judgeBands`, and so out of `Verifier.verify`/`verifyRecord`, unhandled. It
    // must now decode to an opaque stand-in and leave the value's bands `unknown`, never held.
    const sumMap = contract(
        {
            params: [Defined()],
            requires: [(m: Map<string, number>) => m.size >= 0],
            ensures: [(r: number, m: Map<string, number>) => r >= 0],
            effects: [],
        },
        function sumMap(m: Map<string, number>): number {
            let total = 0;
            for (const v of m.values()) total += v;
            return total;
        },
    );

    const malformed: Json[] = [
        {$map: 'x'}, // the report's case: a $map body that is not an array at all
        {$set: 7}, // a $set body that is not an array
        {$map: [['a', 1], 'not-a-pair']}, // a $map array whose entry is not a [key, value] pair
        {$map: [[{$map: 'y'}, 1]]}, // a well-formed pair holding a malformed $map inside
    ];

    it('leaves the value-reading bands unknown and does not throw', () => {
        const verifier = createVerifier({sumMap});
        for (const value of malformed) {
            const call: RecordedCall = {
                step: 'sumMap',
                args: [value],
                outcome: {kind: 'return', value: 0},
                uses: [],
            };
            expect(() => verifier.verify(call)).not.toThrow();
            const by = Object.fromEntries(verifier.verify(call).bands.map(b => [b.band, b]));
            expect(by.params.verdict).toBe('unknown');
            expect(by.params.partly).toMatch(/does not decode/);
            expect(by.requires.verdict).toBe('unknown');
            expect(by.ensures.verdict).toBe('unknown');
        }
    });

    it('verifyRecord does not throw on a well-framed record carrying a malformed body', () => {
        const verifier = createVerifier({sumMap});
        const entries: RecordEntry[] = [
            {
                seq: 0,
                kind: 'call',
                call: 0,
                parent: null,
                step: 'sumMap',
                contract: contractDigest(sumMap),
                args: [{$map: 'x'}],
            },
            {seq: 1, kind: 'return', call: 0, value: 0},
        ];
        expect(() => verifyRecord(verifier, entries)).not.toThrow();
        const out = verifyRecord(verifier, entries);
        expect(out).toHaveLength(1);
        expect(out[0].contract).toBe('matches');
        expect(out[0].bands.find(b => b.band === 'params')!.verdict).toBe('unknown');
    });

    it('a well-formed $map still decodes and verifies normally', () => {
        const v = createVerifier({sumMap}).verify({
            step: 'sumMap',
            args: [
                {
                    $map: [
                        ['a', 1],
                        ['b', 2],
                    ],
                },
            ],
            outcome: {kind: 'return', value: 3},
            uses: [],
        });
        const by = Object.fromEntries(v.bands.map(b => [b.band, b]));
        expect(by.params.verdict).toBe('held');
        expect(by.requires.verdict).toBe('held');
        expect(by.ensures.verdict).toBe('held');
        expect(v.faults).toEqual([]);
    });

    // FIX050-14 follow-up: close the whole throw class. Every lossless tag in `decode` that could throw on a forged
    // body ($map, $set, $bigint, $bytes, $object) now returns the body as written and is marked opaque by `opaqueIn`.
    it('decode never throws on an ill-formed lossless body, and returns it as written', () => {
        const illFormed: Json[] = [
            {$map: 'x'},
            {$set: 7},
            {$bigint: 'x'},
            {$bigint: 123},
            {$bigint: {}},
            {$bytes: 123},
            {$object: null},
            {$object: 5},
            {$object: [1, 2]},
        ];
        for (const body of illFormed) {
            expect(() => decode(body)).not.toThrow();
            expect(decode(body)).toEqual(body); // no partial value the verifier could mistake for the real one
        }
    });

    const doubleBig = contract(
        {
            params: [Defined()],
            requires: [(n: bigint) => typeof n === 'bigint'],
            ensures: [(r: bigint, n: bigint) => r === n + n],
            effects: [],
        },
        function doubleBig(n: bigint): bigint {
            return n + n;
        },
    );

    it('a malformed $bigint is unknown, not a throw; a well-formed one verifies normally', () => {
        const verifier = createVerifier({doubleBig});
        const bad: Json[] = [{$bigint: 'x'}, {$bigint: 123}, {$bigint: {}}];
        for (const value of bad) {
            const call: RecordedCall = {
                step: 'doubleBig',
                args: [value],
                outcome: {kind: 'return', value: {$bigint: '0'}},
                uses: [],
            };
            expect(() => verifier.verify(call)).not.toThrow();
            const by = Object.fromEntries(verifier.verify(call).bands.map(b => [b.band, b]));
            expect(by.params.verdict).toBe('unknown');
            expect(by.params.partly).toMatch(/does not decode/);
            expect(by.requires.verdict).toBe('unknown');
            expect(by.ensures.verdict).toBe('unknown');
        }
        const ok = verifier.verify({
            step: 'doubleBig',
            args: [{$bigint: '21'}],
            outcome: {kind: 'return', value: {$bigint: '42'}},
            uses: [],
        });
        const by = Object.fromEntries(ok.bands.map(b => [b.band, b]));
        expect(by.params.verdict).toBe('held');
        expect(by.requires.verdict).toBe('held');
        expect(by.ensures.verdict).toBe('held');
        expect(ok.faults).toEqual([]);
    });

    const readA = contract(
        {
            params: [Defined()],
            requires: [(o: {a: number}) => typeof o.a === 'number'],
            ensures: [(r: number, o: {a: number}) => r === o.a],
            effects: [],
        },
        function readA(o: {a: number}): number {
            return o.a;
        },
    );

    it('a malformed $object is unknown, not a throw; a well-formed one verifies normally', () => {
        const verifier = createVerifier({readA});
        const bad: Json[] = [{$object: null}, {$object: 5}, {$object: [1, 2]}];
        for (const value of bad) {
            const call: RecordedCall = {
                step: 'readA',
                args: [value],
                outcome: {kind: 'return', value: 0},
                uses: [],
            };
            expect(() => verifier.verify(call)).not.toThrow();
            const by = Object.fromEntries(verifier.verify(call).bands.map(b => [b.band, b]));
            expect(by.params.verdict).toBe('unknown');
            expect(by.params.partly).toMatch(/does not decode/);
            expect(by.requires.verdict).toBe('unknown');
            expect(by.ensures.verdict).toBe('unknown');
        }
        const ok = verifier.verify({
            step: 'readA',
            args: [{$object: {a: 7}}],
            outcome: {kind: 'return', value: 7},
            uses: [],
        });
        const by = Object.fromEntries(ok.bands.map(b => [b.band, b]));
        expect(by.params.verdict).toBe('held');
        expect(by.requires.verdict).toBe('held');
        expect(by.ensures.verdict).toBe('held');
        expect(ok.faults).toEqual([]);
    });

    const bytesLen = contract({params: [Defined()], effects: []}, function bytesLen(b: Uint8Array): number {
        return b.length;
    });

    it('a malformed $bytes does not throw; a well-formed one still decodes ($bytes is opaque by design)', () => {
        const verifier = createVerifier({bytesLen});
        // A $bytes value is opaque whether or not its body is well-formed; the fix is only that decode no longer
        // throws on a non-string body.
        const values: Json[] = [{$bytes: 123}, {$bytes: 'AAEC'}];
        for (const value of values) {
            const call: RecordedCall = {
                step: 'bytesLen',
                args: [value],
                outcome: {kind: 'return', value: 3},
                uses: [],
            };
            expect(() => verifier.verify(call)).not.toThrow();
            expect(verifier.verify(call).bands.find(b => b.band === 'params')!.verdict).toBe('unknown');
        }
        expect(decode({$bytes: 'AAEC'})).toEqual(new Uint8Array([0, 1, 2]));
    });
});

describe("the child's claims compared", () => {
    const verifier = () => createVerifier({scale});
    const base: RecordedCall = {step: 'scale', args: [7], outcome: {kind: 'return', value: -1}, uses: []};

    it('a band claimed held that fails is a fault', () => {
        const v = verifier().verify({
            ...base,
            claimed: [
                {band: 'params', held: true},
                {band: 'signature', held: true},
                {band: 'requires', held: true},
                {band: 'effects', held: true, uses: 0},
                {band: 'returns', held: true},
                {band: 'ensures', held: false},
            ],
        });
        expect(v.faults).toEqual(["the run's process said returns held; the verifier finds it failed"]);
    });

    it('every band held beside a throw is a fault, and so is a band missing from a call that returned', () => {
        const thrown = verifier().verify({
            ...base,
            outcome: {kind: 'throw', error: {name: 'Error', message: 'x'}},
            claimed: [
                {band: 'params', held: true},
                {band: 'returns', held: true},
            ],
        });
        expect(thrown.faults.join('\n')).toMatch(/every band after the body held, but the call threw/);
        const missing = verifier().verify({
            ...base,
            outcome: {kind: 'return', value: 10},
            args: [5],
            claimed: [{band: 'params', held: true}],
        });
        expect(missing.faults).toContain("the call returned, but the run's process claimed no returns band");
    });

    it('an effects band claiming fewer uses than the host performed is a fault', () => {
        const v = createVerifier({readOne}).verify({
            step: 'readOne',
            args: [{$bag: 'io'}, 'in/a.txt'],
            outcome: {kind: 'return', value: 'alpha'},
            uses: [{world: 'files', access: ['read'], place: 'in/a.txt', operation: 'files.read'}],
            claimed: [
                {band: 'params', held: true},
                {band: 'signature', held: true},
                {band: 'effects', held: true, uses: 0},
            ],
        });
        expect(v.faults).toEqual([
            "the run's process said the effects band checked 0 uses; the host performed 1",
        ]);
    });
});

describe('load once, verify many', () => {
    it('one verifier judges many calls, each independently, and the same input gives the same output', () => {
        let runs = 0;
        const count = contract(
            {
                params: [Defined()],
                requires: [
                    (items: number[]) => {
                        runs += 1;
                        items.splice(0); // changes only its own decode
                        return true;
                    },
                ],
                ensures: [(r: number, items: number[]) => r === items.length],
                effects: [],
            },
            function count(items: number[]) {
                return items.length;
            },
        );
        const verifier = createVerifier({count});
        const calls: RecordedCall[] = Array.from({length: 500}, (_, i) => ({
            step: 'count',
            args: [Array.from({length: i % 7}, (_, k) => k)],
            outcome: {kind: 'return' as const, value: i % 7},
            uses: [],
        }));
        const out = calls.map(c => verifier.verify(c));
        expect(runs).toBe(500);
        expect(out.every(v => v.bands.every(b => b.verdict === 'held'))).toBe(true);
        expect(verifier.verify(calls[3])).toEqual(out[3]);
    });

    it('stepsOfModule names steps as a record does, and the record addon exports the verifier', () => {
        expect(Object.keys(stepsOfModule({...STEPS, notAStep: () => 1, value: 3})).sort()).toEqual([
            'grow',
            'readOne',
            'scale',
        ]);
        for (const name of [
            'createVerifier',
            'stepsOfModule',
            'callsOfRecord',
            'verifyRecord',
            'snapshotDigest',
        ])
            expect(typeof (record as Record<string, unknown>)[name]).toBe('function');
    });
});
