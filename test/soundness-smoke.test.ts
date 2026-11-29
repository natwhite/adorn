/**
 * A seeded slice of the contractDiff / fragmentImplies soundness harness (`scripts/soundness/`, `npm run
 * soundness`). The full runner covers more seeds and cases; this keeps the harness compiling and running, and its
 * oracle honest, in the default jest run.
 */
import {contract, NumberContracts as N} from '../index';
import {contractSnapshot} from '../introspection';
import {resetConfiguration} from '../src/Core/Configuration';
import {checkPair} from '../scripts/soundness/pair';
import {formatSummary, runSuite} from '../scripts/soundness/suite';

afterEach(() => resetConfiguration());

describe('the soundness harness', () => {
    it('finds no false compatible and no false implies on a seeded slice', () => {
        const summary = runSuite({seeds: [7], scale: 0.06, modes: ['exact', 'mixed']});
        const report = formatSummary(summary);
        expect({
            unsound: summary.unsound,
            failures: summary.fuzzers.flatMap(f => f.failures).slice(0, 3),
        }).toEqual({
            unsound: 0,
            failures: [],
        });
        // Every fuzzer ran and checked something.
        for (const f of summary.fuzzers)
            expect({name: f.name, pairs: (f.counts.pairs ?? 0) > 0}).toEqual({name: f.name, pairs: true});
        expect(report).toMatch(/diff-decorated/);
    });

    it('is deterministic for a seed', () => {
        const once = runSuite({
            seeds: [3],
            scale: 0.05,
            modes: ['mixed'],
            only: ['diff-output', 'implies-stacks'],
        });
        const again = runSuite({
            seeds: [3],
            scale: 0.05,
            modes: ['mixed'],
            only: ['diff-output', 'implies-stacks'],
        });
        expect(again.fuzzers.map(f => f.counts)).toEqual(once.fuzzers.map(f => f.counts));
    });

    it("counts a false compatible when the wrappers contradict the diff's claim", () => {
        // The diff reads two identical specs (compatible), but the new wrapper is narrower than the old one: the
        // oracle must catch the refusal rather than trust the verdict.
        const spec = {params: [N.GreaterThanEqual(0)]};
        const wide = contract(spec, (_n: unknown) => 0);
        const narrow = contract({params: [N.GreaterThanEqual(1)]}, (_n: unknown) => 0);
        const t: Record<string, number> = {};
        const fails: string[] = [];
        checkPair(
            {
                before: spec,
                after: spec,
                beforeSnapshot: contractSnapshot(spec),
                afterSnapshot: contractSnapshot(spec),
                oldFull: wide,
                oldIn: wide,
                newFull: narrow,
                newIn: narrow,
                calls: [[0], [1]],
                results: [],
                setResult: () => undefined,
                describe: () => 'planted',
            },
            t,
            fails,
        );
        expect(t.inFalseLive).toBe(1);
        expect(t.overallFalse).toBe(1);
        expect(fails[0]).toMatch(/^FALSE COMPATIBLE INPUT args=\[0\] planted/);
    });
});
