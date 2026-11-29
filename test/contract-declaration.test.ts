/**
 * Two declaration rules of `contract()` (DEC-118): a reified clause may not read an argument past an exact
 * signature (FINAL-REVIEW-B F4b), and a `contract()` around a `contract()` function carries the composed contract,
 * so `contractSnapshot` and `fuzzFunction` see both (FINAL-REVIEW-A F2c).
 */

/* eslint-disable adorn/justify-opt-out, adorn/contract-spec-shape -- this file pins declaration refusals, with the opt-out as the accepted case */
import {
    contract,
    contractSpecOf,
    Contracts as C,
    defineConstraint,
    NumberContracts as N,
    RelationContracts as R,
    StringContracts as S,
} from '../index';
import type {ContractSpec} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';
import {fuzzFunction} from '../addons/test/oracle';
import {resetConfiguration} from '../src/Core/Configuration';

afterEach(() => resetConfiguration());

const DECLARE: Array<[string, (spec: ContractSpec) => unknown]> = [
    ['contract()', spec => contract(spec, (..._a: unknown[]) => 0)],
    ['contract.checked()', spec => contract.checked(spec, (..._a: unknown[]) => 0)],
    ['contractSnapshot', spec => contractSnapshot(spec)],
];

describe('a clause reading past an exact signature is refused at declaration (F4b)', () => {
    const refused: Array<[string, ContractSpec, RegExp]> = [
        [
            'a requires clause',
            {params: [N.Finite()], requires: [R.GreaterThan(R.Arg(1), 0)]},
            /requires\[0\] reads Arg\(1\), but the signature has 1 parameter and refuses extra arguments/,
        ],
        [
            'no params at all',
            {requires: [R.Equal(R.Arg(0), 1)]},
            /requires\[0\] reads Arg\(0\), but the signature has 0 parameters/,
        ],
        [
            'an ensures clause',
            {params: [N.Finite()], ensures: [R.Equal(R.Result(), R.Arg(3))]},
            /ensures\[0\] reads Arg\(3\)/,
        ],
        [
            'a path into it',
            {params: [N.Finite()], requires: [R.Satisfies(R.Arg(1, 'n'), N.Integer())]},
            /reads Arg\(1\)/,
        ],
        [
            'nested in All',
            {params: [N.Finite()], requires: [R.All(R.GreaterThan(R.Arg(0), 0), R.LessThan(R.Arg(2), 1))]},
            /reads Arg\(2\)/,
        ],
        [
            'nested in Not',
            {params: [N.Finite()], requires: [R.Not(R.LessThanEqual(R.Arg(1), 0))]},
            /reads Arg\(1\)/,
        ],
        [
            'nested in Implies',
            {
                params: [N.Finite()],
                requires: [R.Implies(R.GreaterThan(R.Arg(0), 0), R.GreaterThan(R.Arg(1), 0))],
            },
            /reads Arg\(1\)/,
        ],
        [
            'the second clause',
            {
                params: [N.Finite()],
                requires: [R.GreaterThan(R.Arg(0), 0), {relation: R.GreaterThan(R.Arg(1), 0), id: 'b'}],
            },
            /requires\[1\] reads Arg\(1\)/,
        ],
    ];
    for (const [path, run] of DECLARE) {
        it.each(refused)(`${path}: %s`, (_label, spec, message) => {
            expect(() => run(spec)).toThrow(TypeError);
            expect(() => run(spec)).toThrow(message);
            expect(() => run(spec)).toThrow(/Give argument \d+ a params slot, or pass extraArgs: 'allow'/);
        });
    }

    it('accepts a clause within the signature, an optional slot included', () => {
        const f = contract(
            {
                params: [N.Finite(), {descriptor: N.Finite(), optional: true}],
                requires: [R.LessThan(R.Arg(0), R.Arg(1))],
            },
            (a: number, b?: number) => [a, b],
        );
        expect(f(1, 2)).toEqual([1, 2]);
    });

    it('accepts it when the signature allows extra arguments (the position may then be passed)', () => {
        const f = contract(
            {params: [N.Finite()], requires: [R.GreaterThan(R.Arg(1), 0)], extraArgs: 'allow'},
            (a: number) => a,
        );
        expect((f as (...a: unknown[]) => unknown)(1, 5)).toBe(1);
    });

    it('does not read what it cannot see: a closure, a consumer relation, an Old() or Value() operand', () => {
        const reads = defineConstraint({
            kind: 'generic',
            constraint: 'test.declaration.readsArg9',
            derive: () => (b: unknown) => (b as {args: unknown[]}).args[9] === undefined,
            describe: () => 'args[9] is absent',
        });
        expect(() =>
            contract(
                {params: [N.Finite()], requires: [(_a: number, b: number) => b === undefined]},
                (a: number) => a,
            ),
        ).not.toThrow();
        expect(() =>
            contract({params: [N.Finite()], requires: [{relation: reads({})}]}, (a: number) => a),
        ).not.toThrow();
        expect(() =>
            contract(
                {
                    params: [N.Finite()],
                    ensures: [{relation: R.Equal(R.Result(), R.Old(1)), capture: (a: number) => [a, a]}],
                },
                (a: number) => a,
            ),
        ).not.toThrow();
        expect(() =>
            contract(
                {params: [C.defined()], requires: [R.Equal(R.Arg(0), R.Value({ref: ['args', 5]}))]},
                (a: unknown) => a,
            ),
        ).not.toThrow();
    });
});

describe('a contract() around a contract() function is composed (F2c)', () => {
    const inner = contract(
        {
            params: [N.Finite(), {descriptor: S.Str(), optional: true}],
            requires: [R.GreaterThan(R.Arg(0), 0)],
            returns: N.Finite(),
            ensures: [R.GreaterThanEqual(R.Result(), 0)],
        },
        function scaled(n: number, unit?: string) {
            return unit === undefined ? n : n * 2;
        },
    );
    const outer = contract(
        {
            params: [N.Integer(), {descriptor: S.NotEmpty(), optional: true}],
            requires: [R.LessThan(R.Arg(0), 100)],
            returns: N.LessThan(1000),
        },
        inner,
    );

    it('the snapshot states both contracts: stacks in order, clauses of both, returns of both', () => {
        const snap = contractSnapshot(outer);
        expect(snap.arity).toBe(2);
        expect(snap.extraArgs).toBe('refuse');
        expect(snap.params).toEqual([
            {stack: [N.Integer().toJSON(), N.Finite().toJSON()]},
            {stack: [S.NotEmpty().toJSON(), S.Str().toJSON()], optional: true},
        ]);
        expect(snap.requires.map(c => ('relation' in c ? c.relation.params : null))).toEqual([
            R.LessThan(R.Arg(0), 100).toJSON().params,
            R.GreaterThan(R.Arg(0), 0).toJSON().params,
        ]);
        expect(snap.returns).toEqual([N.Finite().toJSON(), N.LessThan(1000).toJSON()]);
        expect(snap.ensures).toHaveLength(1);
    });

    it('reads as what the nested wrappers enforce, call by call', () => {
        const calls: unknown[][] = [
            [5],
            [5, 'x'],
            [0],
            [100],
            [1.5],
            [5, ''],
            [5, 3],
            [5, undefined],
            [5, 'x', 1],
            ['5'],
        ];
        const accepted = (f: (...a: never[]) => unknown, args: unknown[]) => {
            try {
                (f as (...a: unknown[]) => unknown)(...args);
                return true;
            } catch {
                return false;
            }
        };
        // The composed snapshot, rehydrated as a spec of its own (every band is data here), accepts the same calls.
        const snap = contractSnapshot(outer);
        expect(contractDiff(snap, outer).verdict).toBe('compatible');
        expect(contractDiff(outer, snap).verdict).toBe('compatible');
        expect(calls.map(args => accepted(outer, args))).toEqual([
            true,
            true,
            false,
            false,
            false,
            false,
            false,
            true,
            false,
            false,
        ]);
        // Neither layer alone is the contract: the inner one is wider, and so is the outer spec on its own (the
        // inner requires refuses 0, which the outer spec alone accepts).
        expect(contractDiff(inner, outer).verdict).toBe('breaking');
        expect(contractDiff(contractSpecOf(outer)!, outer).verdict).toBe('breaking');
    });

    it('takes the shorter of two exact signatures, and an exact one over an allowing one', () => {
        const one = contract({params: [N.Finite()]}, (n: number) => n);
        const wide = contract({params: [N.Finite(), {descriptor: N.Finite(), optional: true}]}, one);
        expect(contractSnapshot(wide)).toMatchObject({arity: 1, extraArgs: 'refuse'});
        const lenient = contract({params: [N.Finite()], extraArgs: 'allow'}, (n: number) => n);
        const exact = contract({params: [N.Finite(), {descriptor: N.Finite(), optional: true}]}, lenient);
        expect(contractSnapshot(exact)).toMatchObject({arity: 2, extraArgs: 'refuse'});
        expect(contractSnapshot(exact).params[1]).toEqual({stack: [N.Finite().toJSON()], optional: true});
        const both = contract({params: [N.Integer(), N.Finite()], extraArgs: 'allow'}, lenient);
        expect(contractSnapshot(both)).toMatchObject({arity: 2, extraArgs: 'allow'});
    });

    it('refuses a composition whose signature drops a required slot (FINAL2-A F1)', () => {
        // Inner exact on two required slots, outer exact on one: argument 1 is always absent, and the inner wrapper
        // refuses an absent one, so no call is accepted. The composed contract must not claim one.
        const innerTwo = contract({params: [N.Finite(), N.Finite()]}, (a: number, b = 0) => a + b);
        expect(() => contract({params: [N.Finite()]}, innerTwo)).toThrow(
            /inner contract requires argument 1, but the composed signature takes at most 1 argument/,
        );
        // Outer allowing, on two required slots, around an inner exact one: the same, on the outer side.
        const innerOne = contract({params: [N.Finite()]}, (a: number) => a);
        expect(() => contract({params: [N.Finite(), N.Finite()], extraArgs: 'allow'}, innerOne)).toThrow(
            /outer contract requires argument 1/,
        );
        // A dropped slot that absence satisfies (optional, or a stack accepting undefined) is still dropped.
        const absentOk = contract({params: [N.Finite(), {descriptor: N.Finite(), optional: true}]}, innerOne);
        expect(contractSnapshot(absentOk)).toMatchObject({arity: 1, extraArgs: 'refuse'});
    });

    it('a position is optional only when undefined passes both sides', () => {
        const absentOk = defineConstraint({
            kind: 'generic',
            constraint: 'test.declaration.absentOk',
            derive: () => (v: unknown) => v === undefined || typeof v === 'number',
            describe: () => 'absent or a number',
        });
        const innerRequired = contract({params: [N.Finite()]}, (n?: number) => n);
        const optionalOverRequired = contract(
            {params: [{descriptor: N.Finite(), optional: true}]},
            innerRequired,
        );
        expect(contractSnapshot(optionalOverRequired).params[0]).toEqual({
            stack: [N.Finite().toJSON(), N.Finite().toJSON()],
        });
        expect(() => optionalOverRequired()).toThrow();
        // A required inner stack that itself accepts undefined: absence passes both layers.
        const innerLoose = contract({params: [absentOk({})]}, (n?: number) => n);
        const loose = contract({params: [{descriptor: N.Finite(), optional: true}]}, innerLoose);
        expect(contractSnapshot(loose).params[0]).toMatchObject({optional: true});
        expect(loose()).toBeUndefined();
    });

    it('refuses an outer clause that reads past the inner exact signature', () => {
        const one = contract({params: [N.Finite()]}, (n: number) => n);
        expect(() =>
            contract(
                {
                    params: [N.Finite(), {descriptor: N.Finite(), optional: true}],
                    requires: [R.GreaterThan(R.Arg(1), 0)],
                },
                one,
            ),
        ).toThrow(
            /contract\(\) around a contract\(\) function: requires\[0\] reads Arg\(1\), but the signature has 1 parameter/,
        );
    });

    it('fuzzFunction fuzzes the raw function against both contracts', () => {
        const result = fuzzFunction(outer, {numRuns: 100, seed: 11});
        expect(result.declined).toBe(false);
        // Generated inputs meet both stacks and both requires, so the oracle never sees an inner refusal.
        expect(result.passed).toBe(true);
        expect(result.coverage[0].constraints).toEqual(['integer', 'finite']);
    });
});
