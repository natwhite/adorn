/**
 * `fuzzFunction(Async)`'s `onCase` (DEC-171; Hence DEC-531): every case the run makes is told to the caller, so a
 * verifier in another process can judge each case again from its arguments and outcome, and compare its verdict with
 * the run's own oracle. Fails on `0695fa3`, which has no such option.
 */

import {contract, NumberContracts} from '../../index';
import {createVerifier} from '../record';
import {fuzzFunction, fuzzFunctionAsync, type FuzzCaseReporter} from './index';

const shift = contract(
    {params: [NumberContracts.Between(0, 100)], returns: NumberContracts.GreaterThanEqual(0), effects: []},
    function shift(n: number): number {
        return Math.round(n) - 1;
    },
);

interface Case {
    args: unknown[];
    outcome?: {kind: 'return'; value: unknown} | {kind: 'throw'; error: unknown};
    finding?: {type: string; message: string} | null;
}

function collect(): {cases: Case[]; onCase: (args: ReadonlyArray<unknown>) => FuzzCaseReporter} {
    const cases: Case[] = [];
    return {
        cases,
        onCase: args => {
            const c: Case = {args: [...args]};
            cases.push(c);
            return {settled: o => void (c.outcome = o), judged: f => void (c.finding = f)};
        },
    };
}

describe('onCase (DEC-171)', () => {
    it.each([
        ['fuzzFunction', (o: object) => Promise.resolve(fuzzFunction(shift, o))],
        ['fuzzFunctionAsync', (o: object) => fuzzFunctionAsync(shift, o)],
    ] as const)('%s tells every case, how it settled, and its finding', async (_name, fuzz) => {
        const {cases, onCase} = collect();
        const result = await fuzz({seed: 7, numRuns: 50, onCase});
        expect(result.passed).toBe(false);
        expect(cases.length).toBeGreaterThan(0);
        for (const c of cases) expect(c.outcome).toBeDefined();
        // The oracle's finding for each case follows from the value: a result below 0 breaks returns.
        for (const c of cases.filter(x => x.finding !== undefined)) {
            const value = (c.outcome as {value: number}).value;
            expect(c.finding === null).toBe(value >= 0);
        }
        expect(cases.some(c => c.finding && c.finding.type)).toBe(true);
    });

    it('a verifier judges each told case alike from its arguments and outcome', async () => {
        const {cases, onCase} = collect();
        await fuzzFunctionAsync(shift, {seed: 3, numRuns: 30, onCase});
        const verifier = createVerifier({shift});
        for (const c of cases.filter(x => x.finding !== undefined && x.outcome?.kind === 'return')) {
            const v = verifier.verify({
                step: 'shift',
                args: c.args as never,
                outcome: {kind: 'return', value: (c.outcome as {value: number}).value},
            });
            const returns = v.bands.find(b => b.band === 'returns')!;
            expect(returns.verdict).toBe(c.finding === null ? 'held' : 'failed');
        }
    });

    it('without onCase nothing changes', async () => {
        const a = await fuzzFunctionAsync(shift, {seed: 5, numRuns: 20});
        const b = await fuzzFunctionAsync(shift, {seed: 5, numRuns: 20, onCase: () => undefined});
        expect(JSON.stringify(a.finding)).toBe(JSON.stringify(b.finding));
    });
});
