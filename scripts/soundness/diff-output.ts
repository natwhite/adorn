/**
 * contractDiff on both sides over rich descriptors: requires, returns, and ensures clauses (All/Any/Implies)
 * reading the result, its paths and the arguments, with a body of length 2. From the 0.4.0 review's `fuzz3`.
 */
import fc from 'fast-check';
import {contract} from '../../index';
import {contractSnapshot} from '../../introspection';
import {allowFor, padParams, relate, RunConfig, RunResult, ser, tally} from './common';
import {ensuresClause, requiresClause, richDescriptor} from './gen';
import {checkPair} from './pair';

const spec = fc.record({
    params: fc.array(fc.option(richDescriptor, {nil: null, freq: 3}), {maxLength: 2}),
    requires: fc.array(requiresClause, {maxLength: 1}),
    returns: fc.option(richDescriptor, {nil: undefined}),
    ensures: fc.array(ensuresClause, {maxLength: 2}),
    allow: fc.boolean(),
    pad: fc.constantFrom(0, 0, 0, 1, 2),
});
const VALS: unknown[] = [
    undefined,
    null,
    true,
    false,
    NaN,
    Infinity,
    -0,
    0,
    0.5,
    1,
    2,
    -1,
    'a',
    'b',
    'ab',
    '',
    [],
    [1],
    ['a'],
    {},
    {p: 1},
    {p: 'a'},
    {p: 1, q: 2},
];

let current: unknown;
const body = (_a: any, _b: any) => current;

export function run(cfg: RunConfig): RunResult {
    const t = tally([
        'pairs',
        'buildThrew',
        'inChecked',
        'outChecked',
        'inFalseLive',
        'outFalseLive',
        'overallFalse',
    ]);
    const fails: string[] = [];
    const sample = fc.array(
        fc.tuple(
            fc.array(fc.constantFrom(...VALS), {minLength: cfg.maxLen, maxLength: cfg.maxLen}),
            fc.integer({min: 0, max: cfg.maxLen}),
            fc.constantFrom(...VALS),
        ),
        {minLength: 80, maxLength: 80},
    );
    const params = (x: any) =>
        padParams(x.params, Math.max(x.allow ? 0 : 2, x.params.length + x.pad), [
            ...x.requires,
            ...x.ensures,
        ]);
    const extra = (x: any) => (x.allow ? {extraArgs: 'allow'} : {});
    const full = (x: any) => ({
        params: params(x),
        requires: x.requires,
        ensures: x.ensures,
        ...(x.returns ? {returns: x.returns} : {}),
        ...extra(x),
    });
    const inputOnly = (x: any) => ({params: params(x), requires: x.requires, ...extra(x)});
    fc.assert(
        fc.property(spec, spec, fc.integer({min: 0, max: 1 << 20}), sample, (sb0, sa1, bits, samples) => {
            const sa0 = relate(cfg.related, sb0, sa1, bits);
            const sb = {...sb0, allow: allowFor(cfg.mode, 'old', sb0.allow)};
            const sa = {...sa0, allow: allowFor(cfg.mode, 'new', sa0.allow)};
            let b: any, a: any, bIn: any, aIn: any;
            try {
                b = contract(full(sb) as any, body);
                a = contract(full(sa) as any, body);
                bIn = contract(inputOnly(sb) as any, body);
                aIn = contract(inputOnly(sa) as any, body);
            } catch {
                t.buildThrew++;
                return;
            }
            const beforeSnapshot = contractSnapshot(b);
            const afterSnapshot = contractSnapshot(a);
            // Each sample's own result is tried first, then the pool.
            const calls = samples.map(([vals, n]) => vals.slice(0, n));
            checkPair(
                {
                    before: b,
                    after: a,
                    beforeSnapshot,
                    afterSnapshot,
                    oldFull: b,
                    oldIn: bIn,
                    newFull: a,
                    newIn: aIn,
                    calls,
                    results: [...new Set(samples.map(s => s[2])), ...VALS],
                    setResult: r => (current = r),
                    describe: () => ser({old: sb, new: sa, beforeSnapshot, afterSnapshot}),
                },
                t,
                fails,
            );
        }),
        {numRuns: cfg.runs, seed: cfg.seed},
    );
    return {counts: t, failures: fails};
}
