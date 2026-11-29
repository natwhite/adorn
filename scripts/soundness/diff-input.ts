/**
 * contractDiff on the input side over rich descriptors (numbers, strings, enums, arrays, exact and open objects,
 * nullable) and relation clauses (All/Any/Implies/Not), with body arities 0-3. From the 0.4.0 review's `fuzz2o`.
 */
import fc from 'fast-check';
import {contract} from '../../index';
import {contractSnapshot} from '../../introspection';
import {allowFor, padParams, relate, RunConfig, RunResult, ser, tally} from './common';
import {RICH_VALUES, requiresClause, richDescriptor} from './gen';
import {checkPair} from './pair';

const spec = fc.record({
    params: fc.array(fc.option(richDescriptor, {nil: null, freq: 3}), {maxLength: 3}),
    requires: fc.array(requiresClause, {maxLength: 2}),
    allow: fc.boolean(),
    pad: fc.constantFrom(0, 0, 0, 1, 2),
});
const arities = fc.constantFrom(0, 1, 2, 3);
const fnOf = (n: number) =>
    [() => 0, (_a: any) => 0, (_a: any, _b: any) => 0, (_a: any, _b: any, _c: any) => 0][n];

function build(s: any, n: number): any {
    const params = padParams(s.params, Math.max(s.allow ? 0 : n, s.params.length + s.pad), s.requires);
    return contract({params, requires: s.requires, ...(s.allow ? {extraArgs: 'allow'} : {})} as any, fnOf(n));
}

export function run(cfg: RunConfig): RunResult {
    const t = tally(['pairs', 'buildThrew', 'inChecked', 'inFalseLive', 'overallFalse']);
    const fails: string[] = [];
    const sample = fc.array(
        fc.tuple(
            fc.array(fc.constantFrom(...RICH_VALUES), {minLength: cfg.maxLen, maxLength: cfg.maxLen}),
            fc.integer({min: 0, max: cfg.maxLen}),
        ),
        {minLength: 60, maxLength: 60},
    );
    fc.assert(
        fc.property(
            spec,
            spec,
            arities,
            arities,
            fc.integer({min: 0, max: 1 << 20}),
            sample,
            (sb0, sa1, nb, na1, bits, samples) => {
                const sa0 = relate(cfg.related, sb0, sa1, bits);
                const na = cfg.related && (bits >> 10) & 1 ? nb : na1;
                const sb = {...sb0, allow: allowFor(cfg.mode, 'old', sb0.allow)};
                const sa = {...sa0, allow: allowFor(cfg.mode, 'new', sa0.allow)};
                let b: any, a: any;
                try {
                    b = build(sb, nb);
                    a = build(sa, na);
                } catch {
                    t.buildThrew++;
                    return;
                }
                const beforeSnapshot = contractSnapshot(b);
                const afterSnapshot = contractSnapshot(a);
                // Input only: the full wrapper and the input wrapper are the same function.
                checkPair(
                    {
                        before: b,
                        after: a,
                        beforeSnapshot,
                        afterSnapshot,
                        oldFull: b,
                        oldIn: b,
                        newFull: a,
                        newIn: a,
                        calls: samples.map(([vals, n]) => vals.slice(0, n)),
                        results: [],
                        setResult: () => undefined,
                        describe: () => ser({old: sb, new: sa, nb, na, beforeSnapshot, afterSnapshot}),
                    },
                    t,
                    fails,
                );
            },
        ),
        {numRuns: cfg.runs, seed: cfg.seed},
    );
    return {counts: t, failures: fails};
}
