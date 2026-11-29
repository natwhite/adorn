/**
 * `fragmentImplies` (DEC-112): the decidable implication engine over descriptors.
 *
 * Each answer is pinned: `implies` only where the params prove it, `does-not-imply` only with a witness that both
 * real predicates were run on, `unknown` everywhere else. The adversarial cases are the ones a naive reader gets
 * wrong: inclusive against exclusive edges, the integers in an open interval, `Infinity` and `NaN`, integers past
 * 2^53, a gap between doubles, empty finite sets, code-point lengths, exact against open objects, a descriptor
 * with no reader, and a witness the real predicates refuse. A property test then runs random pairs from a pool
 * and checks every `does-not-imply` witness and spot-checks every `implies` on sample values.
 */

/* eslint-disable adorn/justify-opt-out -- open objects ({extra: allow}) are one side of the implications under test */
import * as fc from 'fast-check';
import {
    ArrayContracts as A,
    BooleanContracts,
    constraintFromJSON,
    defineConstraint,
    EnumContracts as E,
    NullableContracts,
    NumberContracts as N,
    ObjectContracts as O,
    StringContracts as S,
    TimeContracts as T,
    ValueContracts as V,
} from '../index';
import type {ConstraintDescriptor} from '../index';
import {fragmentImplies} from '../introspection';
import {contains, readDescriptor} from '../src/Core/implication';
import {oneOfConstraint} from '../src/Contracts/enum';

type D = ConstraintDescriptor;
type Side = D | D[];

const verdict = (a: Side, b: Side) => fragmentImplies(a, b).verdict;
const conj = (side: Side) => (v: unknown) => (Array.isArray(side) ? side : [side]).every(d => d.predicate(v));

/** A `does-not-imply` answer, with its witness checked here too: `a` accepts it and `b` refuses it. */
function witnessOf(a: Side, b: Side): unknown {
    const answer = fragmentImplies(a, b);
    expect(answer.verdict).toBe('does-not-imply');
    if (answer.verdict !== 'does-not-imply') return undefined;
    expect(conj(a)(answer.witness)).toBe(true);
    expect(conj(b)(answer.witness)).toBe(false);
    return answer.witness;
}

const even = defineConstraint({
    kind: 'number',
    constraint: 'implication-test.even',
    derive: () => (v: unknown) => typeof v === 'number' && v % 2 === 0,
    describe: () => 'an even number',
});
const anything = defineConstraint({
    kind: 'generic',
    constraint: 'implication-test.anything',
    derive: () => () => true,
    describe: () => 'anything',
});
const nothing = defineConstraint({
    kind: 'number',
    constraint: 'implication-test.nothing',
    derive: () => () => false,
    describe: () => 'nothing',
});
const onlyNaN = defineConstraint({
    kind: 'generic',
    constraint: 'implication-test.nan',
    derive: () => (v: unknown) => Number.isNaN(v),
    describe: () => 'NaN',
});

describe('numeric intervals', () => {
    it('decides inclusive against exclusive edges in both directions', () => {
        expect(verdict(N.GreaterThan(0), N.GreaterThanEqual(0))).toBe('implies');
        expect(witnessOf(N.GreaterThanEqual(0), N.GreaterThan(0))).toBe(0);
        expect(verdict(N.LessThan(10), N.LessThanEqual(10))).toBe('implies');
        expect(witnessOf(N.LessThanEqual(10), N.LessThan(10))).toBe(10);
        expect(verdict(N.Between(0, 10), N.Between(0, 10))).toBe('implies');
        expect(verdict(N.Between(0, 10), [N.GreaterThan(-1), N.LessThan(11)])).toBe('implies');
        expect(witnessOf(N.Between(0, 10), N.LessThan(10))).toBe(10);
    });

    it('reads Infinity as accepted by a bound and refused by Finite and Integer', () => {
        expect(witnessOf(N.GreaterThan(5), N.Finite())).toBe(Infinity);
        expect(witnessOf(N.LessThanEqual(0), N.Finite())).toBe(-Infinity);
        expect(verdict(N.Integer(), N.Finite())).toBe('implies');
        expect(Number.isInteger(witnessOf(N.Finite(), N.Integer()))).toBe(false);
    });

    it('treats an open interval with no integer in it as empty, so it implies anything', () => {
        expect(verdict([N.Integer(), N.GreaterThan(0), N.LessThan(1)], E.Const('never'))).toBe('implies');
        expect(verdict([N.Integer(), N.Between(0.25, 0.75)], E.Const('never'))).toBe('implies');
        expect(verdict([N.Integer(), N.GreaterThan(1), N.LessThan(3)], E.Const(2))).toBe('implies');
        // One integer more and it is not empty, and the witness is that integer.
        expect(witnessOf([N.Integer(), N.GreaterThanEqual(0), N.LessThan(1)], E.Const('never'))).toBe(0);
    });

    it('steps over an exclusive integer bound past 2^53 by the next double, not by +1', () => {
        const big = 2 ** 53;
        // Past 2^53 the next integer after `big` is big + 2; `big + 1` rounds back to `big`.
        expect(verdict([N.Integer(), N.GreaterThan(big)], N.GreaterThanEqual(big + 2))).toBe('implies');
    });

    it('answers unknown, not implies, for a range empty only between doubles', () => {
        // (0, MIN_VALUE) holds no double, but it is not empty over the reals; the proof is over the reals.
        const answer = fragmentImplies([N.GreaterThan(0), N.LessThan(Number.MIN_VALUE)], E.Const('x'));
        expect(answer.verdict).toBe('unknown');
    });

    it('decides integer ranges against finite sets by enumeration', () => {
        expect(verdict([N.Integer(), N.Between(1, 3)], E.OneOf([1, 2, 3]))).toBe('implies');
        expect(witnessOf([N.Integer(), N.Between(1, 4)], E.OneOf([1, 2, 3]))).toBe(4);
        expect(verdict(N.Between(2, 2), E.Const(2))).toBe('implies');
    });

    it('does not enumerate an integer run past 2^53, where +1 stops stepping (REVIEW-040 F3)', () => {
        const big = 2 ** 53;
        const started = Date.now();
        const answer = fragmentImplies([N.Integer(), N.Between(big, big + 4)], E.OneOf([big]));
        expect(Date.now() - started).toBeLessThan(2000);
        expect(answer.verdict).not.toBe('implies');
        if (answer.verdict === 'does-not-imply') {
            expect(N.Between(big, big + 4).predicate(answer.witness)).toBe(true);
            expect(E.OneOf([big]).predicate(answer.witness)).toBe(false);
        }
    });

    it('reads -0 in params as 0, as the predicate and the wire form do (REVIEW-040 F2)', () => {
        const same = defineConstraint<{z: number}>({
            kind: 'number',
            constraint: 'test.implication.sameValue',
            derive: p => v => Object.is(v, p.z),
            describe: p => `exactly ${p.z}`,
        });
        const negZero = same({z: -0});
        const zero = same({z: 0});
        // The params are canonicalised before the predicate is derived, so both test the same value.
        expect(Object.is(negZero.params.z, 0)).toBe(true);
        expect(negZero.predicate(-0)).toBe(zero.predicate(-0));
        expect(negZero.predicate(0)).toBe(true);
        const answer = fragmentImplies(negZero, zero);
        if (answer.verdict === 'implies') {
            for (const v of [0, -0]) expect(!negZero.predicate(v) || zero.predicate(v)).toBe(true);
        }
    });

    it('keeps NaN out of every numeric reading, and finds it where a producer accepts it', () => {
        expect(Number.isNaN(witnessOf(onlyNaN({}), N.GreaterThanEqual(0)))).toBe(true);
        expect(verdict(onlyNaN({}), onlyNaN({}))).toBe('implies');
    });
});

describe('finite sets (OneOf, Const, Bool), decided by enumeration', () => {
    it('compares member sets and keeps types apart', () => {
        expect(verdict(E.OneOf(['a', 'b']), E.OneOf(['b', 'a', 'c']))).toBe('implies');
        expect(witnessOf(E.OneOf(['a', 'b', 'c']), E.OneOf(['a', 'b']))).toBe('c');
        expect(witnessOf(E.Const(1), E.OneOf(['1']))).toBe(1);
        expect(verdict(E.Const(-0), E.Const(0))).toBe('implies');
        expect(verdict(E.OneOf([1, 2]), [N.Integer(), N.Between(0, 5)])).toBe('implies');
        expect(witnessOf(E.OneOf([1, 2.5]), N.Integer())).toBe(2.5);
    });

    it('reads Bool as the set {true, false}', () => {
        expect(verdict(BooleanContracts.Bool(), E.OneOf([false, true]))).toBe('implies');
        expect(verdict(E.OneOf([true, false]), BooleanContracts.Bool())).toBe('implies');
        expect(witnessOf(BooleanContracts.Bool(), E.Const(true))).toBe(false);
    });

    it('treats an empty OneOf (only reachable by rehydration) as accepting nothing', () => {
        const empty = oneOfConstraint({values: []});
        expect(verdict(empty, E.Const('anything'))).toBe('implies');
        expect(witnessOf(S.Str(), empty)).toBe('');
    });

    it('filters a finite set through a descriptor read only by identity', () => {
        expect(verdict([E.OneOf([2, 4, 6])], even({}))).toBe('implies');
        expect(witnessOf(E.OneOf([2, 3]), even({}))).toBe(3);
    });
});

describe('strings: code-point lengths and literal text', () => {
    it('counts length in code points', () => {
        expect(verdict(S.MinLength(3), S.NotEmpty())).toBe('implies');
        expect(witnessOf(S.NotEmpty(), S.MinLength(3))).toBe('a');
        expect(verdict(E.Const('😀'), S.MaxLength(1))).toBe('implies');
        expect(witnessOf(E.Const('😀😀'), S.MaxLength(1))).toBe('😀😀');
    });

    it('reads prefixes, suffixes and parts', () => {
        expect(verdict(S.StartsWith('ab'), S.StartsWith('a'))).toBe('implies');
        expect(witnessOf(S.StartsWith('a'), S.StartsWith('ab'))).toBe('a');
        expect(verdict(S.EndsWith('.json'), S.EndsWith('json'))).toBe('implies');
        expect(verdict(S.StartsWith('abc'), S.Contains('b'))).toBe('implies');
        expect(verdict(S.Str(), S.StartsWith(''))).toBe('implies');
        expect(witnessOf(S.Contains('x'), S.Contains('y'))).toBe('x');
    });

    it('proves a literal longer than the length allows empty', () => {
        expect(verdict([S.MaxLength(2), S.StartsWith('abc')], E.Const(0))).toBe('implies');
        expect(verdict([S.StartsWith('ab'), S.StartsWith('b')], E.Const(0))).toBe('implies');
    });

    it('builds a witness through a field read only by identity, from a sample of the format', () => {
        // GreaterThanEqual(0) alone admits Infinity, which Finite refuses, so the old total is both.
        const before = O.Fields({id: S.Uuid(), total: [N.Finite(), N.GreaterThanEqual(0)]});
        const after = O.Fields({id: S.Uuid(), total: N.Finite()});
        expect(verdict(before, after)).toBe('implies');
        const w = witnessOf(after, before) as {id: string; total: number};
        expect(w.total).toBeLessThan(0);
    });

    it('reads a format or pattern only by identity: the same one implies, anything else is shown or unknown', () => {
        expect(verdict(S.Email(), S.Email())).toBe('implies');
        expect(verdict([S.Uuid(), S.MaxLength(100)], S.Uuid())).toBe('implies');
        expect(witnessOf(S.Str(), S.Email())).toBe('');
        expect(verdict(S.Matches(/^a+$/), S.Matches(/^a+$/))).toBe('implies');
        // `^a+$` does imply `^a*$`, but a pattern is not read, and every candidate `^a+$` accepts, `^a*$` accepts.
        expect(verdict(S.Matches(/^a+$/), S.Matches(/^a*$/))).toBe('unknown');
    });

    it('keeps the string-only built-ins it reads by identity to strings (the reading assumes they refuse the rest)', () => {
        const nonStrings: unknown[] = [undefined, null, true, 0, NaN, [], {}, () => 'x'];
        const atoms = [
            S.Matches(/.*/),
            S.Email(),
            S.Url(),
            S.Uuid(),
            S.DateTime(),
            S.Ipv4(),
            S.Format('hex'),
            T.Date(),
            T.Timestamp(),
            T.Duration(),
        ];
        for (const d of atoms) for (const v of nonStrings) expect(d.predicate(v)).toBe(false);
    });
});

describe('Nullable, ArrayOf, Fields', () => {
    it('reads Nullable as a union with null', () => {
        expect(witnessOf(NullableContracts.Nullable(S.Str()), S.Str())).toBeNull();
        expect(verdict(S.Str(), NullableContracts.Nullable(S.Str()))).toBe('implies');
        expect(verdict(NullableContracts.Nullable(E.Const(1)), E.OneOf([1, null]))).toBe('implies');
    });

    it('reads ArrayOf items and counts', () => {
        expect(verdict(A.ArrayOf(N.Integer(), {maxItems: 3}), A.ArrayOf(N.Finite(), {maxItems: 5}))).toBe(
            'implies',
        );
        expect(witnessOf(A.ArrayOf(N.Finite()), A.ArrayOf(N.Integer()))).toEqual([0.5]);
        expect(witnessOf(A.ArrayOf(N.Finite()), A.ArrayOf(N.Finite(), {minItems: 1}))).toEqual([]);
        expect(
            witnessOf(A.ArrayOf(N.Finite(), {maxItems: 4}), A.ArrayOf(N.Finite(), {maxItems: 3})),
        ).toHaveLength(4);
        // No item can be present, so the item readings do not matter.
        expect(verdict(A.ArrayOf(S.Str(), {maxItems: 0}), A.ArrayOf(N.Integer()))).toBe('implies');
    });

    it('reads Fields presence: required, optional, and absent', () => {
        // Width subtyping needs an OPEN consumer (DEC-114): an exact one refuses the producer's `b`.
        expect(verdict(O.Fields({a: S.Str(), b: S.Str()}), O.Fields({a: S.Str()}, {extra: 'allow'}))).toBe(
            'implies',
        );
        expect(witnessOf(O.Fields({a: S.Str(), b: S.Str()}), O.Fields({a: S.Str()}))).toHaveProperty('b');
        expect(
            witnessOf(O.Fields({a: {descriptor: S.Str(), optional: true}}), O.Fields({a: S.Str()})),
        ).toEqual({});
        expect(verdict(O.Fields({a: S.Str()}), O.Fields({a: {descriptor: S.Str(), optional: true}}))).toBe(
            'implies',
        );
        expect(witnessOf(O.Fields({a: N.Between(0, 10)}), O.Fields({a: N.Between(0, 5)}))).toEqual({a: 10});
    });

    it('reads exact (the default, DEC-114) against open objects (DEC-107)', () => {
        const open = O.Fields({a: S.Str()}, {extra: 'allow'});
        const exact = O.Fields({a: S.Str()});
        const withB = O.Fields({a: S.Str(), b: {descriptor: N.Integer(), optional: true}}, {extra: 'allow'});
        expect(verdict(exact, open)).toBe('implies');
        const extra = witnessOf(open, exact) as Record<string, unknown>;
        expect(Object.keys(extra).length).toBeGreaterThan(1);
        // An open object may carry any `b`; the consumer requires an integer when it is there.
        expect(witnessOf(open, withB)).toHaveProperty('b');
        // An exact object cannot carry `b` at all, so the consumer's `b` is never read.
        expect(verdict(exact, withB)).toBe('implies');
        expect(
            witnessOf(O.Fields({a: S.Str(), b: {descriptor: S.Str(), optional: true}}), exact),
        ).toHaveProperty('b');
    });
});

describe('descriptors with no reader, and witnesses the real predicates refuse', () => {
    it('never answers implies because nothing said otherwise', () => {
        // `anything` accepts every value, so Integer does imply it; but it has no reader, so it is not proved, and no
        // witness can exist: unknown.
        const answer = fragmentImplies(N.Integer(), anything({}));
        expect(answer.verdict).toBe('unknown');
        if (answer.verdict === 'unknown') expect(answer.reason).toMatch(/implication-test\.anything/);
    });

    it('proves a descriptor implies itself by identity, and finds a checked witness against it', () => {
        expect(verdict(even({}), even({}))).toBe('implies');
        expect(witnessOf(N.Integer(), even({}))).toBe(1);
        expect(witnessOf([N.Between(0, 10), even({})], N.Between(0, 5))).toBe(10);
    });

    it('turns a witness the real predicates refuse into unknown', () => {
        // The reading of the producer keeps `nothing` as an atom; its candidates (6..10) satisfy the range, but the
        // real predicate refuses every one. (The producer is in fact empty; unknown is the honest answer.)
        const answer = fragmentImplies([N.Between(0, 10), nothing({})], N.Between(0, 5));
        expect(answer.verdict).toBe('unknown');
        // A predicate that throws decides nothing: the reading keeps its candidates (6..10), and only running the
        // real producer predicate on each one stops them becoming a witness.
        const fragile = defineConstraint({
            kind: 'number',
            constraint: 'implication-test.fragile',
            derive: () => (v: unknown) => {
                if (typeof v === 'number' && v > 5) throw new Error('cannot judge');
                return true;
            },
            describe: () => 'fragile',
        });
        expect(fragmentImplies([N.Between(0, 10), fragile({})], N.Between(0, 5)).verdict).toBe('unknown');
    });

    it('keeps a stored Fields with an extra mode the definition refuses opaque, never exact', () => {
        const stack = [{kind: 'string', constraint: 'string', params: {}}];
        // `'reject'` is the 0.3.0 stored spelling of an exact object; since DEC-114 the definition refuses it.
        const legacy = {
            kind: 'generic',
            constraint: 'fields',
            params: {fields: {a: {stack}}, extra: 'reject'},
        };
        const exact = O.Fields({a: S.Str()});
        expect(fragmentImplies(legacy as never, exact).verdict).toBe('unknown');
    });

    it('reads an identity that is not registered as an atom with no predicate', () => {
        const stored = {kind: 'generic' as const, constraint: 'not-registered.anywhere', params: {}};
        expect(verdict(stored as never, stored as never)).toBe('implies');
        const answer = fragmentImplies(N.Integer(), stored as never);
        expect(answer.verdict).toBe('unknown');
        if (answer.verdict === 'unknown') expect(answer.reason).toMatch(/rehydrated/);
    });

    it('refuses a closure as input: it carries nothing to read', () => {
        expect(() => fragmentImplies((() => true) as never, N.Integer())).toThrow(TypeError);
    });

    it('accepts serialised forms and stacks', () => {
        expect(verdict(N.Between(0, 10).toJSON() as never, [N.Finite().toJSON() as never])).toBe('implies');
        expect(verdict([], N.Integer())).toBe('does-not-imply');
        expect(verdict(N.Integer(), [])).toBe('implies');
    });
});

// ---------------------------------------------------------------------------
// Readers are exact, and answers are sound, over a pool
// ---------------------------------------------------------------------------

const POOL: Array<[string, D]> = [
    ['GT(0)', N.GreaterThan(0)],
    ['GTE(0)', N.GreaterThanEqual(0)],
    ['LT(1)', N.LessThan(1)],
    ['LTE(1)', N.LessThanEqual(1)],
    ['Between(-1,1)', N.Between(-1, 1)],
    ['Between(0,0.5)', N.Between(0, 0.5)],
    ['Integer', N.Integer()],
    ['Finite', N.Finite()],
    ['MultipleOf(2)', N.MultipleOf(2)],
    ['OneOf(0,1,a)', E.OneOf([0, 1, 'a'])],
    ['Const(0)', E.Const(0)],
    ['Const(null)', E.Const(null)],
    ['Bool', BooleanContracts.Bool()],
    ['Str', S.Str()],
    ['NotEmpty', S.NotEmpty()],
    ['MaxLength(1)', S.MaxLength(1)],
    ['StartsWith(a)', S.StartsWith('a')],
    ['EndsWith(b)', S.EndsWith('b')],
    ['Contains(ab)', S.Contains('ab')],
    ['Nullable(Integer)', NullableContracts.Nullable(N.Integer())],
    ['ArrayOf(Integer)', A.ArrayOf(N.Integer())],
    ['ArrayOf(Finite,1..2)', A.ArrayOf(N.Finite(), {minItems: 1, maxItems: 2})],
    ['Fields{a} open', O.Fields({a: N.Integer()}, {extra: 'allow'})],
    ['Fields{a?} open', O.Fields({a: {descriptor: N.Integer(), optional: true}}, {extra: 'allow'})],
    ['Fields{a} exact', O.Fields({a: N.Integer()})],
    ['Fields{a?} exact', O.Fields({a: {descriptor: N.Integer(), optional: true}})],
    ['even', even({})],
    ['Defined', V.Defined()],
    ['Func', V.Func()],
];

const SAMPLES: unknown[] = [
    undefined,
    null,
    true,
    false,
    NaN,
    0,
    -0,
    0.5,
    1,
    -1,
    2,
    1.5,
    Infinity,
    -Infinity,
    '',
    'a',
    'b',
    'ab',
    'ba',
    'abc',
    '😀',
    [],
    [1],
    [0.5],
    [1, 2],
    [1, 2, 3],
    ['a'],
    {},
    {a: 1},
    {a: 0.5},
    {a: 1, b: 2},
    {a: undefined},
    new Date(0),
    () => 1,
];

describe('Defined() and Func() (DEC-117)', () => {
    it('Defined() is every value except undefined', () => {
        expect(verdict(N.Integer(), V.Defined())).toBe('implies');
        expect(verdict(O.Fields({a: N.Integer()}), V.Defined())).toBe('implies');
        expect(verdict(V.Func(), V.Defined())).toBe('implies');
        expect(verdict(V.Defined(), V.Defined().toJSON() as never)).toBe('implies');
        // A consumer's descriptor that accepts undefined: its own predicate decides the witness.
        expect(witnessOf(anything({}), V.Defined())).toBeUndefined();
        const w = witnessOf(V.Defined(), N.Integer());
        expect(w).not.toBeUndefined();
    });

    it('Func() is an atom on the function kind only', () => {
        expect(verdict(V.Func(), V.Func())).toBe('implies');
        // Disjoint from every JSON kind: a string is never a function, and a function is never a string.
        expect(verdict(S.Str(), V.Func())).toBe('does-not-imply');
        expect(verdict(V.Func(), S.Str())).toBe('does-not-imply');
        expect(verdict(V.Func(), N.Finite())).toBe('does-not-imply');
        expect(witnessOf(V.Func(), S.Str())).toEqual(expect.any(Function));
    });
});

describe('the readers are exact for the built-ins', () => {
    it.each(POOL)('%s: the reading agrees with the predicate on every sample', (_label, d) => {
        const dom = readDescriptor(d.toJSON());
        for (const v of SAMPLES) {
            const read = contains(dom, v);
            if (read !== undefined) expect([String(v), read]).toEqual([String(v), d.predicate(v)]);
        }
    });

    it('round-trips through JSON: a rehydrated descriptor reads the same', () => {
        for (const [, d] of POOL) {
            const back = constraintFromJSON(JSON.parse(JSON.stringify(d)));
            expect(fragmentImplies(d, back).verdict).toBe('implies');
            expect(fragmentImplies(back, d).verdict).toBe('implies');
        }
    });
});

describe('soundness over random pairs and stacks from the pool', () => {
    const side = fc.array(fc.constantFrom(...POOL.map(([, d]) => d)), {minLength: 1, maxLength: 2});
    it('every does-not-imply witness passes a and fails b; every implies holds on the samples', () => {
        fc.assert(
            fc.property(side, side, (a, b) => {
                const answer = fragmentImplies(a, b);
                if (answer.verdict === 'does-not-imply') {
                    expect(conj(a)(answer.witness)).toBe(true);
                    expect(conj(b)(answer.witness)).toBe(false);
                }
                if (answer.verdict === 'implies') {
                    for (const v of SAMPLES) if (conj(a)(v)) expect(conj(b)(v)).toBe(true);
                }
            }),
            {numRuns: 400, seed: 112},
        );
    });
});
