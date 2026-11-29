/**
 * contractDiff over two `contract()` versions whose bodies have different arities (0-3): numeric descriptors,
 * requires, returns and ensures, under every extraArgs mode. From the 0.4.0 review's `fuzz-arity`.
 */
import fc from 'fast-check';
import {contract, NumberContracts as N, RelationContracts as R} from '../../index';
import {contractSnapshot} from '../../introspection';
import {allowFor, padParams, relate, RunConfig, RunResult, ser, tally} from './common';
import {checkPair} from './pair';

const num = fc.constantFrom(-2, -1, -0.5, 0, 0.5, 1, 2, 3, 1e9);
const desc: fc.Arbitrary<any> = fc.oneof(
    num.map(n => N.GreaterThanEqual(n)),
    num.map(n => N.LessThanEqual(n)),
    num.map(n => N.GreaterThan(n)),
    num.map(n => N.LessThan(n)),
    fc
        .tuple(num, num)
        .filter(([a, b]) => a <= b)
        .map(([a, b]) => N.Between(a, b)),
    fc.constant(N.Integer()),
    fc.constant(N.Finite()),
    fc.constantFrom(0.5, 1, 2).map(d => N.MultipleOf(d)),
);
const op = fc.constantFrom(
    'LessThan',
    'LessThanEqual',
    'GreaterThan',
    'GreaterThanEqual',
    'Equal',
    'NotEqual',
);
const arg = fc.constantFrom(0, 1, 2).map(i => R.Arg(i));
const lit = fc.constantFrom(-1, 0, 0.5, 1, 2);
const cmp = (o: string, l: unknown, r: unknown) => (R as any)[o](l, r);
const reqAtom: fc.Arbitrary<any> = fc.oneof(
    fc.tuple(arg, desc).map(([r, d]) => R.Satisfies(r, d)),
    fc.tuple(op, arg, lit).map(([o, r, l]) => cmp(o, r, l)),
    fc.tuple(op, arg, arg).map(([o, a, b]) => cmp(o, a, b)),
);
const ensAtom: fc.Arbitrary<any> = fc.oneof(
    desc.map(d => R.Satisfies(R.Result(), d)),
    fc.tuple(op, lit).map(([o, l]) => cmp(o, R.Result(), l)),
    fc.tuple(op, arg).map(([o, a]) => cmp(o, R.Result(), a)),
    fc.tuple(arg, desc).map(([r, d]) => R.Satisfies(r, d)),
);
const version = fc.integer({min: 0, max: 3}).chain(arity =>
    fc.record({
        arity: fc.constant(arity),
        params: fc.array(fc.option(desc, {nil: null, freq: 4}), {maxLength: arity}),
        requires: fc.array(reqAtom, {maxLength: 1}),
        returns: fc.option(desc, {nil: undefined, freq: 2}),
        ensures: fc.array(ensAtom, {maxLength: 2}),
        allow: fc.boolean(),
        pad: fc.constantFrom(0, 0, 0, 1, 2),
    }),
);
const VALS: unknown[] = [undefined, null, NaN, Infinity, -Infinity, -0, 0, 0.5, 1, 2, 3, -1, -2, 1e9, 'a'];

let current: unknown;
const bodies = [
    () => current,
    (_a: unknown) => current,
    (_a: unknown, _b: unknown) => current,
    (_a: unknown, _b: unknown, _c: unknown) => current,
];

function build(v: any, withOutput: boolean): any {
    const params = padParams(v.params, Math.max(v.allow ? 0 : v.arity, v.params.length + v.pad), [
        ...v.requires,
        ...v.ensures,
    ]);
    const s: any = {params, requires: v.requires};
    if (v.allow) s.extraArgs = 'allow';
    if (withOutput) {
        s.ensures = v.ensures;
        if (v.returns) s.returns = v.returns;
    }
    return contract(s, bodies[v.arity] as any);
}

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
        ),
        {minLength: 120, maxLength: 120},
    );
    fc.assert(
        fc.property(
            version,
            version,
            fc.integer({min: 0, max: 1 << 20}),
            sample,
            (vb0, va1, bits, samples) => {
                const va0 = relate(cfg.related, vb0, va1, bits);
                const vb = {...vb0, allow: allowFor(cfg.mode, 'old', vb0.allow)};
                const va = {...va0, allow: allowFor(cfg.mode, 'new', va0.allow)};
                let b: any, a: any, bIn: any, aIn: any;
                try {
                    b = build(vb, true);
                    a = build(va, true);
                    bIn = build(vb, false);
                    aIn = build(va, false);
                } catch {
                    t.buildThrew++;
                    return;
                }
                const beforeSnapshot = contractSnapshot(b);
                const afterSnapshot = contractSnapshot(a);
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
                        calls: samples.map(([vals, n]) => vals.slice(0, n)),
                        results: VALS,
                        setResult: r => (current = r),
                        describe: () => ser({old: vb, new: va, beforeSnapshot, afterSnapshot}),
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
