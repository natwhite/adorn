/**
 * Typed params slots (DEC-118): what a `contract()` slot may be, what an optional slot accepts, the order rule, the
 * defaulted-parameter diagnostic, and how a slot reads in a snapshot and a diff.
 */

/* eslint-disable adorn/contract-spec-shape -- this file pins the DEC-118 slot refusals and the defaulted-parameter diagnostic */
import {
    contract,
    contractSpecOf,
    Contracts as C,
    NumberContracts as N,
    setContractDiagnosticsSink,
    StringContracts as S,
} from '../index';
import type {ConstraintDescriptor, ContractSpec, ContractVerdict} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';
import type {ContractDiff, DiffPosition} from '../introspection';
import {resetConfiguration} from '../src/Core/Configuration';

const id = (...args: unknown[]) => args;

/** Every declaration path a spec goes through: each must refuse a malformed slot with the same words. */
const DECLARE: Array<[string, (spec: ContractSpec) => unknown]> = [
    ['contract()', spec => contract(spec, id)],
    ['contract.checked()', spec => contract.checked(spec, id)],
    ['contractSnapshot', spec => contractSnapshot(spec)],
];

afterEach(() => {
    setContractDiagnosticsSink(null);
    resetConfiguration();
});

describe('a slot that is not a typed descriptor is refused at declaration', () => {
    const sparse: unknown[] = [];
    sparse[1] = N.Finite();
    const notADescriptor = {constraint: 'x'};
    const cases: Array<[string, unknown[], RegExp]> = [
        [
            'null',
            [null],
            /params\[0\] is null\. Every parameter is typed \(DEC-118\).*Contracts\.defined\(\).*optional: true/,
        ],
        ['undefined', [undefined], /params\[0\] is undefined/],
        ['a hole', sparse, /params\[0\] is a hole/],
        [
            'a closure',
            [(v: unknown) => typeof v === 'number'],
            /params\[0\] is a function, not a descriptor.*Contracts\.func\(\)/,
        ],
        ['a bare array', [[N.Finite(), N.Integer()]], /params\[0\] is an array.*\{descriptor: \[a, b\]\}/],
        ['a string', ['number'], /params\[0\] is string, not a descriptor/],
        ['an empty stack', [{descriptor: []}], /params\[0\]\.descriptor is an empty stack/],
        [
            'a non-descriptor in a stack',
            [{descriptor: [N.Finite(), notADescriptor]}],
            /params\[0\]\.descriptor\[1\] is not a descriptor/,
        ],
        ['a missing descriptor', [{optional: true}], /params\[0\]\.descriptor is not a descriptor/],
        ['an unknown key', [{descriptor: N.Finite(), nullable: true}], /params\[0\] has the key 'nullable'/],
        [
            'description',
            [{descriptor: N.Finite(), description: 'n'}],
            /params\[0\] has the key 'description': nothing reads/,
        ],
        [
            'default',
            [{descriptor: N.Finite(), optional: true, default: 1}],
            /params\[0\] has the key 'default': nothing reads/,
        ],
        [
            'a non-boolean optional',
            [{descriptor: N.Finite(), optional: 'yes'}],
            /params\[0\]\.optional must be a boolean/,
        ],
    ];
    for (const [path, run] of DECLARE) {
        it.each(cases)(`${path}: %s`, (_label, params, message) => {
            expect(() => run({params: params as never})).toThrow(TypeError);
            expect(() => run({params: params as never})).toThrow(message);
        });
        it(`${path}: params that is not an array`, () => {
            expect(() => run({params: N.Finite() as never})).toThrow(/params must be an array of slots/);
        });
    }

    it('names the path that refused it', () => {
        expect(() => contract({params: [null as never]}, id)).toThrow(/^contract\(\): params\[0\]/);
        expect(() => contract.checked({params: [null as never]}, id)).toThrow(
            /^contract\.checked\(\): params\[0\]/,
        );
        expect(() => contractSnapshot({params: [null as never]})).toThrow(/^contractSnapshot: params\[0\]/);
    });
});

describe('an optional slot', () => {
    const spec: ContractSpec = {params: [S.Str(), {descriptor: N.Integer(), optional: true}]};
    const f = contract(spec, (a: string, b?: number) => [a, b]);
    const checked = contract.checked(spec, (a: string, b?: number) => [a, b]);
    const failsAt = (v: ContractVerdict, index: number) =>
        expect(v).toMatchObject({ok: false, band: 'params', index, facts: {constraint: 'integer'}});

    it('accepts an absent or undefined argument', () => {
        expect(f('a')).toEqual(['a', undefined]);
        expect(f('a', undefined)).toEqual(['a', undefined]);
        expect(checked('a')).toMatchObject({ok: true});
    });

    it('checks a present value, null included', () => {
        expect(f('a', 2)).toEqual(['a', 2]);
        expect(() => f('a', null as never)).toThrow(/arg1 expected an integer/);
        expect(() => f('a', 1.5)).toThrow(/arg1 expected an integer/);
        failsAt(checked('a', null as never) as ContractVerdict, 1);
        failsAt(checked('a', 1.5) as ContractVerdict, 1);
    });

    it('is inside the signature', () => {
        expect(() => (f as (...a: unknown[]) => unknown)('a', 1, 'x')).toThrow(/takes at most 2 arguments/);
    });

    it('a Nullable stack accepts null as a present value (the strict-mode tool shape)', () => {
        const g = contract(
            {params: [{descriptor: C.nullable(N.Integer()), optional: true}]},
            (n?: number | null) => n,
        );
        expect(g(null)).toBeNull();
        expect(g()).toBeUndefined();
        expect(() => g(1.5)).toThrow();
    });

    it('{descriptor: Defined(), optional: true} is the old null slot: any value, absence included', () => {
        const g = contract({params: [{descriptor: C.defined(), optional: true}]}, (v?: unknown) => v);
        expect(g()).toBeUndefined();
        expect(g(null)).toBeNull();
        expect(g(() => 1)).toEqual(expect.any(Function));
        // Defined() alone refuses an absent argument.
        expect(() => contract({params: [C.defined()]}, (v?: unknown) => v)()).toThrow(
            /any value except undefined/,
        );
    });
});

describe('a stack', () => {
    it('is checked in order, reporting the first failing descriptor', () => {
        const spec: ContractSpec = {params: [{descriptor: [N.Finite(), N.Integer(), N.GreaterThan(0)]}]};
        const checked = contract.checked(spec, (n: number) => n);
        expect(checked(1)).toMatchObject({ok: true});
        expect(checked('x' as never)).toMatchObject({ok: false, facts: {constraint: 'finite'}});
        expect(checked(1.5)).toMatchObject({ok: false, facts: {constraint: 'integer'}});
        expect(checked(-1)).toMatchObject({ok: false, facts: {constraint: 'greaterThan'}});
        expect(() => contract(spec, (n: number) => n)(-1)).toThrow(/greater than 0/);
    });

    it('snapshots as the whole stack', () => {
        const snap = contractSnapshot({params: [{descriptor: [N.Finite(), N.Integer()], optional: true}]});
        expect(snap.params).toEqual([{stack: [N.Finite().toJSON(), N.Integer().toJSON()], optional: true}]);
    });
});

describe('the order rule', () => {
    it('refuses a required slot after an optional one, on every declaration path', () => {
        for (const [, run] of DECLARE) {
            expect(() => run({params: [{descriptor: N.Finite(), optional: true}, S.Str()]})).toThrow(
                /params\[1\] is required but follows the optional params\[0\]\. A caller can omit only trailing arguments: move params\[1\] before params\[0\], or make it optional \(DEC-118\)/,
            );
        }
    });

    it('accepts optional slots after optional ones, and required ones before', () => {
        const spec: ContractSpec = {
            params: [
                S.Str(),
                {descriptor: N.Finite(), optional: true},
                {descriptor: N.Finite(), optional: true},
            ],
        };
        expect(contract(spec, (a: string, b?: number, c?: number) => [a, b, c])('a')).toEqual([
            'a',
            undefined,
            undefined,
        ]);
    });
});

describe('the defaulted-parameter diagnostic', () => {
    const capture = (): string[] => {
        const seen: string[] = [];
        setContractDiagnosticsSink(m => seen.push(m));
        return seen;
    };

    it('names a required slot at or past the function length', () => {
        const seen = capture();
        contract({params: [S.Str(), N.Finite()]}, (a: string, b = 1) => [a, b]);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatch(
            /params\[1\] is required, but the function has 1 parameter before its first default or rest parameter/,
        );
        expect(seen[0]).toMatch(/make the slot optional/);
    });

    it('is silent for an optional slot there, for a slot inside the length, and for contractSnapshot(spec)', () => {
        const seen = capture();
        contract({params: [S.Str(), {descriptor: N.Finite(), optional: true}]}, (a: string, b = 1) => [a, b]);
        contract({params: [S.Str(), N.Finite()]}, (a: string, b: number) => [a, b]);
        contractSnapshot({params: [S.Str(), N.Finite()]});
        expect(seen).toEqual([]);
    });

    it('is a diagnostic, never a refusal', () => {
        capture();
        const f = contract({params: [N.Finite()]}, (...args: number[]) => args.length);
        expect(f(1)).toBe(1);
    });
});

describe('contractSpecOf', () => {
    it('returns the spec as written, not the normalised slots', () => {
        const spec: ContractSpec = {params: [N.Finite(), {descriptor: [S.Str()], optional: true}]};
        const f = contract(spec, (a: number, b?: string) => [a, b]);
        expect(contractSpecOf(f)).toBe(spec);
    });
});

describe('snapshots and diffs', () => {
    const at = (d: ContractDiff, position: string): DiffPosition => {
        const found = d.positions.find(p => p.position === position);
        if (!found) throw new Error(`no position ${position}`);
        return found;
    };
    const opt = (d: ConstraintDescriptor = N.Finite()) => ({descriptor: d, optional: true});
    /** A witness call, run through both real wrappers: the old one accepts it, the new one refuses it. */
    const refusedByNewOnly = (
        old: (...a: never[]) => unknown,
        next: (...a: never[]) => unknown,
        args: unknown[],
    ) => {
        expect(() => (old as (...a: unknown[]) => unknown)(...args)).not.toThrow();
        expect(() => (next as (...a: unknown[]) => unknown)(...args)).toThrow();
    };

    it('an optional slot snapshots as optional: true', () => {
        const f = contract({params: [N.Finite(), opt(S.Str())]}, (a: number, b?: string) => [a, b]);
        expect(contractSnapshot(f).params).toEqual([
            {stack: [N.Finite().toJSON()]},
            {stack: [S.Str().toJSON()], optional: true},
        ]);
    });

    it('adding a trailing optional slot is compatible; adding a required one breaks', () => {
        const v1 = contract({params: [N.Finite()]}, (a: number) => a);
        expect(
            contractDiff(
                v1,
                contract({params: [N.Finite(), opt()]}, (a: number, b?: number) => [a, b]),
            ).verdict,
        ).toBe('compatible');
        const v2 = contract({params: [N.Finite(), N.Finite()]}, (a: number, b: number) => [a, b]);
        const d = at(contractDiff(v1, v2), 'params[1]');
        expect(d.verdict).toBe('breaking');
        refusedByNewOnly(v1, v2, d.witness!.args as unknown[]);
    });

    it('required to optional is compatible; optional to required breaks with an absent witness', () => {
        const required = contract({params: [N.Finite(), N.Finite()]}, (a: number, b: number) => [a, b]);
        const optional = contract({params: [N.Finite(), opt()]}, (a: number, b?: number) => [a, b]);
        expect(contractDiff(required, optional).verdict).toBe('compatible');
        const d = at(contractDiff(optional, required), 'params[1]');
        expect(d.verdict).toBe('breaking');
        const args = d.witness!.args as unknown[];
        expect(args[1]).toBeUndefined();
        refusedByNewOnly(optional, required, args);
    });

    it('a stored null position reads as any value: compatible with {Defined, optional}, breaking against Defined()', () => {
        const old = {
            format: 'adorn.contract/1' as const,
            arity: 1,
            extraArgs: 'refuse' as const,
            params: [null],
            requires: [],
            ensures: [],
        };
        expect(
            contractDiff(
                old,
                contract({params: [opt(C.defined())]}, (v?: unknown) => v),
            ).verdict,
        ).toBe('compatible');
        const next = contract({params: [C.defined()]}, (v: unknown) => v);
        const d = at(contractDiff(old, next), 'params[0]');
        expect(d.verdict).toBe('breaking');
        expect((d.witness!.args as unknown[])[0]).toBeUndefined();
        expect(() => (next as () => unknown)()).toThrow();
    });
});
