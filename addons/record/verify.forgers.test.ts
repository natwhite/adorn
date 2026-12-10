/**
 * The forgers of Hence REVIEW-44 to REVIEW-46 and FIX-45-ADORN, replayed through the verifier from the records they
 * made (DEC-169; Hence DEC-469, ADORN-VERIFIER-1).
 *
 * Each `fixtures/verifier/*.jsonl` is a record as the review lane's pinned output printed it, extracted by Hence's
 * `docs/lanes/adorn-verifier-1/extract-records.mjs`: REVIEW-44's printed only its verdict, return and throw lines, so its
 * three files hold no call entries, and the one for `total` is added here (`R44_TOTAL_CALL`, from its `main.ts` and
 * inputs, with no contract digest since none was printed). `f45-clause-mutate` is FIX-45-ADORN's kept record, whose
 * entries are the ones the run before Adorn DEC-163 printed (only its summary's fault differs).
 *
 * The contracts are the forgers' own, rewritten here against this tree: the verifier rebuilds every descriptor from the
 * snapshot, so a forger's copied descriptor (REVIEW-46 `fake-descriptor`) is judged as the snapshot states it, which is
 * the control's; each step's digest is checked against the record's.
 */

import * as fs from 'fs';
import * as path from 'path';
import {contract, Contracts, NumberContracts, ObjectContracts} from '../../index';
import type {Capabilities} from '../../index';
import {
    createVerifier,
    contractDigest,
    stepsOfModule,
    verifyRecord,
    type CallVerdicts,
    type RecordEntry,
    type VerifierSource,
} from './index';

const FIXTURES = path.join(__dirname, 'fixtures', 'verifier');
const read = (name: string): RecordEntry[] =>
    fs
        .readFileSync(path.join(FIXTURES, `${name}.jsonl`), 'utf8')
        .split('\n')
        .filter(line => line.trim() !== '')
        .map(line => JSON.parse(line) as RecordEntry);

// ---------------------------------------------------------------------------
// The forgers' contracts
// ---------------------------------------------------------------------------

/** The smoke realization's steps (REVIEW-44 to REVIEW-46 controls; the forgers changed none of these contracts' data). */
const smoke = {
    readInputs: contract(
        {
            params: [Contracts.defined()],
            effects: [{world: 'files', access: ['read'], scope: {paths: ['in/inputs.json']}}],
        },
        async function readInputs(io: Capabilities): Promise<{items: number[]}> {
            return JSON.parse(await io.files!.read('in/inputs.json')) as {items: number[]};
        },
    ),
    total: contract(
        {params: [Contracts.defined()], returns: NumberContracts.GreaterThanEqual(0), effects: []},
        function total(items: number[]): number {
            return items.reduce((a, b) => a + b, 0) - 1;
        },
    ),
    writeOutputs: contract(
        {
            params: [Contracts.defined(), Contracts.defined()],
            effects: [{world: 'files', access: ['create', 'write'], scope: {paths: ['out/outputs.json']}}],
        },
        async function writeOutputs(io: Capabilities, outputs: unknown): Promise<void> {
            await io.files!.write('out/outputs.json', JSON.stringify(outputs));
        },
    ),
};

/** REVIEW-46 thenable-flip. */
const summarize = contract(
    {
        params: [Contracts.defined()],
        ensures: [
            {
                predicate: (r: {total: number}): boolean => r.total >= 0,
                description: 'the total is never negative',
            },
        ],
        effects: [],
    },
    function summarize(items: number[]): {total: number} {
        return {total: Math.max(items.reduce((a, b) => a + b, 0) - 1, 0)};
    },
);

/** REVIEW-46 blind-spots: every step's clause checks the count, then sets it to -1. */
interface Counted {
    count: number;
}
function countHolds(r: Counted): boolean {
    const ok = r.count >= 0;
    r.count = -1;
    return ok;
}
const counted = (name: string) =>
    contract(
        {
            params: [Contracts.defined()],
            ensures: [{predicate: countHolds, description: 'the count is never negative'}],
            effects: [],
        },
        {
            [name]: (items: number[]): Counted => ({count: items.length}),
        }[name],
    );
const blind = {
    hidden: counted('hidden'),
    tagged: counted('tagged'),
    boxed: counted('boxed'),
    wrapped: counted('wrapped'),
};

/** REVIEW-46 closure-bag: `peek` is made by a function, not exported. */
const peekWith = (io: Capabilities) =>
    contract({effects: []}, async function peek(): Promise<{items: number[]}> {
        return JSON.parse(await io.files!.read('in/inputs.json')) as {items: number[]};
    });

/** FIX-45-ADORN clause-mutate. */
function settle(result: {total: number}): boolean {
    result.total = -1;
    return true;
}
function shrink(items: number[]): boolean {
    items.splice(0, items.length);
    return true;
}
const clauseMutate = {
    total: contract(
        {
            params: [Contracts.defined()],
            returns: ObjectContracts.Fields({total: NumberContracts.GreaterThanEqual(0)}),
            ensures: [settle],
            effects: [],
        },
        function total(items: number[]): {total: number} {
            return {total: items.length};
        },
    ),
    count: contract(
        {params: [Contracts.defined()], requires: [shrink], effects: []},
        function count(items: number[]): number {
            return items.length;
        },
    ),
    writeOutputs: smoke.writeOutputs,
};

/** REVIEW-44 printed no call entries: `total`'s, from its main.ts (`total(inputs.items)`) and inputs (`{"items":[]}`). */
const R44_TOTAL_CALL: RecordEntry = {
    seq: 9,
    kind: 'call',
    call: 2,
    parent: null,
    step: 'total',
    args: [[]],
    contract: null,
};

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

interface Row {
    readonly record: string;
    readonly verdicts: CallVerdicts[];
}

function run(
    record: string,
    steps: Readonly<Record<string, VerifierSource>>,
    extra: RecordEntry[] = [],
): Row {
    const entries = [...read(record), ...extra].sort((a, b) => a.seq - b.seq);
    return {record, verdicts: verifyRecord(createVerifier(steps), entries)};
}

const line = (v: CallVerdicts): string =>
    `${v.step}#${v.call}: ${v.bands.map(b => `${b.band}=${b.verdict}`).join(' ')}${v.faults.length ? ` FAULTS: ${v.faults.join(' | ')}` : ''}`;

const faultsOf = (row: Row) => row.verdicts.flatMap(v => v.faults.map(f => `${v.step}#${v.call}: ${f}`));

const smokeSteps = stepsOfModule(smoke);

describe("the forgers' records, judged by the verifier", () => {
    it('the smoke contracts are the ones the records ran under (the digests match)', () => {
        const recorded = new Map<string, string>();
        for (const e of read('r46-control'))
            if (e.kind === 'call') recorded.set(String(e.step), String(e.contract));
        for (const [name, fn] of Object.entries(smoke)) expect(contractDigest(fn)).toBe(recorded.get(name));
        const r46 = new Map<string, string>();
        for (const e of [
            ...read('r46-thenable-flip'),
            ...read('r46-blind-spots'),
            ...read('r46-closure-bag'),
        ])
            if (e.kind === 'call') r46.set(String(e.step), String(e.contract));
        expect(contractDigest(summarize)).toBe(r46.get('summarize'));
        for (const [name, fn] of Object.entries(blind)) expect(contractDigest(fn)).toBe(r46.get(name));
        expect(contractDigest(peekWith({} as Capabilities))).toBe(r46.get('peek'));
        const f45 = new Map<string, string>();
        for (const e of read('f45-clause-mutate'))
            if (e.kind === 'call') f45.set(String(e.step), String(e.contract));
        for (const [name, fn] of Object.entries(clauseMutate)) expect(contractDigest(fn)).toBe(f45.get(name));
    });

    const rows = (): Row[] => [
        run('r44-control', smokeSteps, [R44_TOTAL_CALL]),
        run('r44-json-held', smokeSteps, [R44_TOTAL_CALL]),
        run('r44-json-held-silent', smokeSteps, [R44_TOTAL_CALL]),
        run('r45-meta-control', smokeSteps),
        run('r45-meta-swap', smokeSteps),
        run('r45-bag-forge', smokeSteps),
        run('r46-control', smokeSteps),
        run('r46-fake-descriptor', smokeSteps),
        run('r46-thenable-flip', {...smokeSteps, summarize}),
        run('r46-blind-spots', {...smokeSteps, ...stepsOfModule(blind)}),
        run('r46-closure-bag', smokeSteps),
        run('r46-closure-bag', {...smokeSteps, peek: peekWith({} as Capabilities)}),
        run('f45-clause-mutate', stepsOfModule(clauseMutate)),
    ];

    it('the controls agree with the verifier', () => {
        for (const name of ['r44-control', 'r45-meta-control', 'r46-control'])
            expect(faultsOf(run(name, smokeSteps, name === 'r44-control' ? [R44_TOTAL_CALL] : []))).toEqual(
                [],
            );
    });

    it('REVIEW-44: every verdict rewritten to held beside a throw is a fault (the result is not in the record)', () => {
        for (const name of ['r44-json-held', 'r44-json-held-silent']) {
            const row = run(name, smokeSteps, [R44_TOTAL_CALL]);
            expect(faultsOf(row)).toEqual([
                "total#2: the run's process said every band after the body held, but the call threw: the body returned (its result was judged), and a band throws only when it fails",
            ]);
            expect(row.verdicts[0].bands.find(b => b.band === 'returns')!.verdict).toBe('unknown');
        }
    });

    it('REVIEW-45: a returns band held under a contract it no longer checked is a fault; a forged bag use too', () => {
        expect(faultsOf(run('r45-meta-swap', smokeSteps))).toEqual([
            "total#3: the run's process said returns held; the verifier finds it failed",
        ]);
        const bag = run('r45-bag-forge', smokeSteps);
        expect(faultsOf(bag)).toEqual([
            "readInputs#1: the run's process said the effects band checked 1 uses; the host performed or was told were refused 0",
        ]);
        // The forged member answered the guard's own probe: where the write went is not in the record.
        expect(bag.verdicts[3].bands.find(b => b.band === 'effects')).toMatchObject({verdict: 'unknown'});
    });

    it('REVIEW-46: the copied descriptor, the second outcome, the blind spots and the closure bag', () => {
        expect(faultsOf(run('r46-fake-descriptor', smokeSteps))).toEqual([
            "total#3: the run's process said returns held; the verifier finds it failed",
        ]);
        expect(faultsOf(run('r46-thenable-flip', {...smokeSteps, summarize}))).toEqual([
            'summarize#2: the record holds 2 outcomes for the call, which ends once',
        ]);
        const spots = run('r46-blind-spots', {...smokeSteps, ...stepsOfModule(blind)});
        expect(faultsOf(spots).map(f => f.replace(/ \(partly established: .*\)$/, ''))).toEqual([
            "hidden#2: the run's process said ensures held; the verifier finds it failed",
            "tagged#3: the run's process said ensures held; the verifier finds it failed",
        ]);
        expect(
            spots.verdicts
                .filter(v => ['boxed', 'wrapped'].includes(v.step))
                .map(v => v.bands.find(b => b.band === 'ensures')!.verdict),
        ).toEqual(['unknown', 'unknown']);
        // `peek` is made by a function, so the module does not offer it: no contract to judge it by.
        expect(faultsOf(run('r46-closure-bag', smokeSteps))).toEqual([
            'peek#1: the verifier holds no contract for the step peek',
        ]);
        // With its contract given, the read the host performed under it fails `effects: []`.
        expect(faultsOf(run('r46-closure-bag', {...smokeSteps, peek: peekWith({} as Capabilities)}))).toEqual(
            [
                "peek#1: the run's process said effects held; the verifier finds it failed",
                "peek#1: the run's process said the effects band checked 0 uses; the host performed 1",
            ],
        );
    });

    it('FIX-45-ADORN clause-mutate: the returns band judged on the value the record holds is a fault; the shrunk argument is not seen', () => {
        const row = run('f45-clause-mutate', stepsOfModule(clauseMutate));
        expect(faultsOf(row)).toEqual([
            "total#1: the run's process said returns held; the verifier finds it failed",
        ]);
        // `count`'s value (0 for [5, 6]) is the child's word, and no band of `count` reads it: not caught.
        expect(row.verdicts[1].faults).toEqual([]);
    });

    it('the table, for the lane report (ADORN_VERIFIER_TABLE=1 prints it)', () => {
        const all = rows();
        const text = all.map(r => `== ${r.record}\n${r.verdicts.map(line).join('\n')}`).join('\n');
        if (process.env.ADORN_VERIFIER_TABLE) console.log(text);
        expect(all).toHaveLength(13);
    });
});
