/**
 * The relational-clause normal form (DEC-105, DEC-106).
 *
 * `normalise(a)` and `normalise(b)` serialise identically exactly when the rewrite rules relate `a` and `b`, and
 * every rule keeps the clause's meaning under adorn's own relation semantics (DEC-098) on data bindings. These
 * tests pin each rule, the counterexamples a naive rule would get wrong, Axiform's REWRITE-NOOP vectors where
 * their assumptions match adorn's, the domain boundary, and two properties: a normal form holds on exactly the
 * bindings the clause holds on, and equivalent rewrites of a random clause reach one normal form.
 */

import * as fc from 'fast-check';
import {
    constraintFromJSON,
    NumberContracts,
    RelationContracts as R,
    StringContracts,
    defineConstraint,
} from '../index';
import type {ConstraintDescriptor} from '../index';
import {normalise, sameNormalForm} from '../introspection';

type Clause = ConstraintDescriptor;

const text = (c: Clause) => normalise(c).describe();
const json = (c: Clause) => JSON.stringify(normalise(c));
/** Same normal form, and (as a spot check of soundness) the same verdict on each witness. */
function expectSame(a: Clause, b: Clause, witnesses: object[] = []) {
    expect(json(a)).toBe(json(b));
    expect(sameNormalForm(a, b)).toBe(true);
    for (const w of witnesses) expect(a.predicate(w)).toBe(b.predicate(w));
}
/** Different normal forms, and a witness on which the two clauses really disagree. */
function expectDifferent(a: Clause, b: Clause, witness?: object) {
    expect(sameNormalForm(a, b)).toBe(false);
    if (witness) expect(a.predicate(witness)).not.toBe(b.predicate(witness));
}

const x = R.Arg(0, 'x');
const y = R.Arg(0, 'y');
const ALWAYS = R.Equal(true, true);
const NEVER = R.Equal(false, true);

describe('the rules', () => {
    it('rule 1: Implies becomes Any(Not(a), b), and its negation All(a, Not(b))', () => {
        expectSame(R.Implies(R.Equal(x, 1), R.LessThan(y, 2)), R.Any(R.NotEqual(x, 1), R.LessThan(y, 2)));
        expectSame(
            R.Not(R.Implies(R.Equal(x, 1), R.LessThan(y, 2))),
            R.All(R.Equal(x, 1), R.Not(R.LessThan(y, 2))),
        );
    });

    it('rule 2: double negation and De Morgan', () => {
        expectSame(R.Not(R.Not(R.LessThan(x, y))), R.LessThan(x, y));
        expectSame(R.Not(R.All(R.Equal(x, 1), R.Equal(y, 2))), R.Any(R.NotEqual(x, 1), R.NotEqual(y, 2)));
        expectSame(R.Not(R.Any(R.Equal(x, 1), R.Equal(y, 2))), R.All(R.NotEqual(x, 1), R.NotEqual(y, 2)));
    });

    it('rule 3: Not(Equal) is NotEqual and Not(NotEqual) is Equal', () => {
        expectSame(R.Not(R.Equal(x, y)), R.NotEqual(x, y));
        expectSame(R.Not(R.NotEqual(x, y)), R.Equal(x, y));
    });

    it('rule 4: a negated ordering keeps its Not', () => {
        expect(text(R.Not(R.LessThan(x, y)))).toBe('not (args[0].x < args[0].y)');
        expect(text(R.Not(R.GreaterThanEqual(x, y)))).toBe('not (args[0].y <= args[0].x)');
    });

    it('rule 5: GreaterThan and GreaterThanEqual are mirrored, not reordered', () => {
        expectSame(R.GreaterThan(x, y), R.LessThan(y, x), [{args: [{x: 2, y: 1}]}, {args: [{x: 'a', y: 1}]}]);
        expectSame(R.GreaterThanEqual(x, 0), R.LessThanEqual(0, x), [{args: [{x: 0}]}, {args: [{}]}]);
    });

    it('rule 6: literals, path segments, and Equal/NotEqual operands are canonical', () => {
        expectSame(
            R.Equal(x, R.Value({b: 1, a: [-0, {d: 1, c: 2}]})),
            R.Equal(R.Value({a: [0, {c: 2, d: 1}], b: 1}), x),
        );
        expectSame(R.LessThan(R.Arg(0, 'items', '1'), 3), R.LessThan(R.Arg(0, 'items', 1), 3), [
            {args: [{items: [9, 2]}]},
        ]);
        expectSame(R.NotEqual(R.Result(), R.Arg(0)), R.NotEqual(R.Arg(0), R.Result()));
    });

    it('rule 7: a comparison of two literals folds to a constant from the vocabulary', () => {
        expect(json(R.LessThan(1, 2))).toBe(JSON.stringify(ALWAYS));
        expect(json(R.LessThan(2, 1))).toBe(JSON.stringify(NEVER));
        expect(json(R.Equal(1, '1'))).toBe(JSON.stringify(NEVER)); // structural: no coercion
        expect(json(R.Equal(R.Value({a: 1}), R.Value({a: 1})))).toBe(JSON.stringify(ALWAYS));
        // Incomparable literals: the ordering fails, and so its negation holds.
        expect(json(R.LessThanEqual(1, '1'))).toBe(JSON.stringify(NEVER));
        expect(json(R.Not(R.LessThanEqual(1, '1')))).toBe(JSON.stringify(ALWAYS));
        expect(json(R.Not(R.GreaterThan(1, '1')))).toBe(JSON.stringify(ALWAYS));
        // Each constant is its own normal form, and holds (or not) on any bindings.
        expect(json(ALWAYS)).toBe(JSON.stringify(ALWAYS));
        expect(json(NEVER)).toBe(JSON.stringify(NEVER));
        expect(normalise(R.LessThan(1, 2)).predicate({})).toBe(true);
        expect(normalise(R.LessThan(2, 1)).predicate({args: [1]})).toBe(false);
    });

    it('rule 8: All/Any flatten, dedupe, sort, absorb, and collapse', () => {
        const [a, b, c] = [R.Equal(x, 1), R.LessThan(y, 2), R.NotEqual(R.Result(), null)];
        expectSame(R.All(a, R.All(b, c)), R.All(R.All(c, a), b));
        expectSame(R.Any(a, a, b), R.Any(b, a));
        expectSame(R.All(a, a), a);
        expectSame(R.All(a, R.LessThan(1, 2)), a);
        expectSame(R.All(a, R.LessThan(2, 1)), NEVER);
        expectSame(R.Any(a, R.LessThan(1, 2)), ALWAYS);
        expectSame(R.Any(a, R.LessThan(2, 1)), a);
        expectSame(R.All(R.LessThan(1, 2), R.Equal(0, 0)), ALWAYS);
        expectSame(R.Any(R.LessThan(2, 1)), NEVER);
    });

    it('leaves a Satisfies and a consumer-defined descriptor as they are', () => {
        const uuid = R.Satisfies(R.Result('id'), StringContracts.Uuid());
        expect(json(uuid)).toBe(JSON.stringify(uuid));
        expect(json(R.Not(uuid))).toBe(JSON.stringify(R.Not(uuid)));
        expect(json(R.Not(R.Not(uuid)))).toBe(JSON.stringify(uuid));
        const custom = defineConstraint<{limit: number; unit: string}>({
            kind: 'generic',
            constraint: 'test.normalise.custom',
            derive: p => () => p.limit > 0,
            describe: p => `custom ${p.limit}${p.unit}`,
        });
        const c1 = custom({limit: 3, unit: 'x'});
        expect(json(c1)).toBe(JSON.stringify(c1));
        // An opaque clause is identified by its JSON, so params written in another key order are not merged.
        expect(sameNormalForm(R.All(c1, R.Equal(x, 1)), R.All(R.Equal(x, 1), c1))).toBe(true);
        expect(sameNormalForm(c1, custom({unit: 'x', limit: 3} as {limit: number; unit: string}))).toBe(
            false,
        );
    });

    it('leaves a built-in identity with params the vocabulary does not build opaque', () => {
        // An operand with neither `ref` nor `value` (it reads undefined): not folded or reordered, since the
        // normaliser does not read it as an operand, and a Not stays a Not.
        const odd = {
            kind: 'generic' as const,
            constraint: 'relation.compare',
            params: {op: 'gt', left: {}, right: {value: 1}},
        };
        expect(JSON.stringify(normalise(odd))).toBe(JSON.stringify(odd));
        const negated = {kind: 'generic' as const, constraint: 'relation.not', params: {clause: odd}};
        expect(JSON.stringify(normalise(negated))).toBe(JSON.stringify(negated));
    });

    it('throws on an unknown compare operator, as rehydration does (RELEASE-REVIEW finding 4)', () => {
        // Before the fix an unknown `op` was kept opaque and its descriptor threw on every call.
        const odd = {
            kind: 'generic' as const,
            constraint: 'relation.compare',
            params: {op: 'approx', left: {value: 1}, right: {value: 1}},
        };
        expect(() => normalise(odd)).toThrow(/relation\.compare: unknown operator approx/);
    });

    it('returns an ordinary descriptor that round-trips, and is idempotent', () => {
        const clause = R.Implies(
            R.GreaterThan(R.Result(), R.Arg(0)),
            R.Not(R.Any(R.Equal(x, 1), R.LessThan(y, 2))),
        );
        const n = normalise(clause);
        expect(JSON.stringify(constraintFromJSON(n.toJSON()))).toBe(JSON.stringify(n));
        expect(JSON.stringify(normalise(n))).toBe(JSON.stringify(n));
        expect(n.describe()).toBe('(args[0].x != 1 and not (args[0].y < 2)) or not (args[0] < result)');
        // A plain serialised clause works as well as a descriptor.
        expect(JSON.stringify(normalise(clause.toJSON()))).toBe(JSON.stringify(n));
    });
});

describe('counterexamples: rewrites a naive normaliser would make, and adorn must not', () => {
    it('Not(LessThan(a, b)) is not GreaterThanEqual(a, b): incomparable operands fail both orderings', () => {
        expectDifferent(R.Not(R.LessThan(x, y)), R.GreaterThanEqual(x, y), {args: [{x: 1, y: 'x'}]});
        expectDifferent(R.Not(R.LessThanEqual(x, 0)), R.GreaterThan(x, 0), {args: [{x: NaN}]});
        expectDifferent(R.Not(R.GreaterThan(x, 0)), R.LessThanEqual(x, 0), {args: [{}]});
        expectDifferent(R.Not(R.GreaterThanEqual(x, 0)), R.LessThan(x, 0), {args: [{x: null}]});
    });

    it('ordering operands are mirrored, never sorted', () => {
        expectDifferent(R.LessThan(x, y), R.LessThan(y, x), {args: [{x: 1, y: 2}]});
        expectDifferent(R.LessThanEqual(x, y), R.GreaterThanEqual(x, y), {args: [{x: 1, y: 2}]});
    });

    it('a clause comparing a reference with itself is not folded: NaN and incomparable values', () => {
        expectDifferent(R.Equal(x, x), ALWAYS, {args: [{x: NaN}]});
        expectDifferent(R.LessThanEqual(x, x), ALWAYS, {args: [{x: undefined}]});
        expectDifferent(R.NotEqual(x, x), NEVER, {args: [{x: NaN}]});
    });

    it('a path segment with a leading zero is not an index', () => {
        expectDifferent(R.Equal(R.Arg(0, '05'), 1), R.Equal(R.Arg(0, 5), 1), {args: [{'05': 1}]});
    });

    it('a missing value is not null, and Equal does not coerce', () => {
        expectDifferent(R.Equal(x, null), R.Equal(x, R.Arg(0, 'missing')), {args: [{}]});
        expectDifferent(R.Equal(x, 1), R.Equal(x, '1'), {args: [{x: 1}]});
    });
});

/**
 * Axiform's REWRITE-NOOP vectors (Axiform test/vectors/rule-normalise.json), translated: a port `in.x` is
 * `Arg(0, 'x')`, and a boolean port `in.p` used as a rule is `Equal(Arg(0, 'p'), true)` (adorn has no bare
 * boolean reference clause). `same` is adorn's verdict; `axiform` is Axiform's where it differs.
 */
describe("Axiform's rule-normalise vectors", () => {
    const p = R.Equal(R.Arg(0, 'p'), true);
    const q = R.Equal(R.Arg(0, 'q'), true);
    const r = R.Equal(R.Arg(0, 'r'), true);
    const v = R.Arg(0, 'proposedAfterSpoken');
    const kind = R.Arg(0, 'kind');
    const startsX = R.Satisfies(R.Arg(0, 's'), StringContracts.Matches(/^x/));
    const a = R.Arg(0, 'a');
    const b = R.Arg(0, 'b');

    const cases: Array<{id: string; before: Clause; after: Clause; same: boolean; witness?: object}> = [
        {
            // Axiform: same, assuming well-typed ports. adorn has no port typing: a non-number `v` fails both
            // orderings of the first and passes both negated orderings of the second.
            id: 'owner-67',
            before: R.All(R.GreaterThanEqual(v, 0), R.LessThanEqual(v, 10000)),
            after: R.Not(R.Any(R.LessThan(v, 0), R.GreaterThan(v, 10000))),
            same: false,
            witness: {args: [{proposedAfterSpoken: '5'}]},
        },
        {id: 'mirror', before: R.GreaterThan(a, b), after: R.LessThan(b, a), same: true},
        {id: 'de-morgan-or', before: R.Not(R.Any(p, q)), after: R.All(R.Not(p), R.Not(q)), same: true},
        {id: 'de-morgan-and', before: R.Not(R.All(p, q)), after: R.Any(R.Not(q), R.Not(p)), same: true},
        {id: 'double-negation', before: R.Not(R.Not(p)), after: p, same: true},
        {id: 'implies', before: R.Implies(p, q), after: R.Any(R.Not(p), q), same: true},
        {id: 'not-implies', before: R.Not(R.Implies(p, q)), after: R.All(p, R.Not(q)), same: true},
        {id: 'eq-operands', before: R.Equal(a, 3), after: R.Equal(3, a), same: true},
        {id: 'not-eq', before: R.Not(R.Equal(a, b)), after: R.NotEqual(b, a), same: true},
        {id: 'flatten-sort', before: R.All(R.All(p, q), r), after: R.All(r, R.All(q, p)), same: true},
        {id: 'duplicate', before: R.All(p, p), after: p, same: true},
        {id: 'fold-boolean', before: R.All(p, R.LessThan(1, 2)), after: p, same: true},
        {
            id: 'fold-absorbing',
            before: R.Any(p, R.LessThan(2, 1), R.Equal(0, 0)),
            after: ALWAYS,
            same: true,
        },
        {
            id: 'starts-with-implies',
            before: R.Implies(startsX, p),
            after: R.Any(p, R.Not(startsX)),
            same: true,
        },
        {
            id: 'membership-order',
            before: R.Any(R.Equal(kind, 'information'), R.Equal(kind, 'correction')),
            after: R.Any(R.Equal('correction', kind), R.Equal(kind, 'information')),
            same: true,
        },
        {
            id: 'weaker',
            before: R.GreaterThanEqual(a, 0),
            after: R.GreaterThan(a, 0),
            same: false,
            witness: {args: [{a: 0}]},
        },
        {id: 'integer-fact-not-used', before: R.LessThan(a, 1), after: R.LessThanEqual(a, 0), same: false},
        // Not translated: fold-arithmetic, fault-not-folded, arithmetic-not-flattened. adorn's vocabulary has no
        // arithmetic (DEC-098), and no literal comparison can fault, so there is nothing to keep unfolded.
    ];

    it.each(cases)('$id', ({before, after, same, witness}) => {
        expect(sameNormalForm(before, after)).toBe(same);
        if (witness) expect(before.predicate(witness)).not.toBe(after.predicate(witness));
    });
});

/** Where the data-bindings domain (DEC-106) is needed, pinned so a change to either side is noticed. */
describe('the domain boundary', () => {
    it('Equal stays symmetric off data too, so sorting its operands is sound there (DEC-098 review fix)', () => {
        // This pinned an asymmetry (`same` compared `Object.keys(left)` with `hasOwnProperty` on the right) until
        // the DEC-098 review made `same` symmetric; an Error is now compared by identity on both sides.
        const error = Object.assign(new Error('x'), {code: 'E'}); // own non-enumerable `message`, enumerable `code`
        const left = R.Equal(R.Arg(0), R.Value({message: 'x'}));
        const right = R.Equal(R.Value({message: 'x'}), R.Arg(0));
        expect(sameNormalForm(left, right)).toBe(true);
        expect(left.predicate({args: [error]})).toBe(right.predicate({args: [error]}));
        expect(left.predicate({args: [{message: 'x'}]})).toBe(right.predicate({args: [{message: 'x'}]}));
    });

    it('a throwing child makes Any order-sensitive, since it short-circuits left to right', () => {
        const throws = defineConstraint<Record<string, never>>({
            kind: 'generic',
            constraint: 'test.normalise.throws',
            derive: () => () => {
                throw new Error('boom');
            },
            describe: () => 'throws',
        })({});
        const holds = R.Equal(R.Arg(0), 1);
        const [first, second] = [R.Any(holds, throws), R.Any(throws, holds)];
        expect(sameNormalForm(first, second)).toBe(true);
        expect(first.predicate({args: [1]})).toBe(true);
        expect(() => second.predicate({args: [1]})).toThrow('boom');
    });
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const scalar = fc.oneof(
    fc.integer({min: -2, max: 2}),
    fc.constantFrom<unknown>(NaN, -0, 0.5, undefined, null, true, false, '', 'a', 'b', '1'),
);
/** A data value: what a reference may read (DEC-106). */
const value: fc.Arbitrary<unknown> = fc.oneof(
    {weight: 4, arbitrary: scalar},
    {weight: 1, arbitrary: fc.array(scalar, {maxLength: 2})},
    {weight: 1, arbitrary: fc.record({x: scalar, y: scalar}, {requiredKeys: []})},
);
const bindings = fc.record({
    args: fc.tuple(value, value),
    result: value,
    old: value,
});

const literal = fc.oneof(
    fc.integer({min: -2, max: 2}),
    fc.constantFrom<R.OperandInput>(0.5, null, true, false, '', 'a', 'b', '1', R.Value({x: 1}), R.Value([1])),
);
const reference = fc.constantFrom(
    R.Arg(0),
    R.Arg(1),
    R.Result(),
    R.Old(),
    R.Arg(0, 'x'),
    R.Arg(0, 'y'),
    R.Arg(1, 0),
    R.Arg(1, '0'),
    R.Result('x'),
);
const operand = fc.oneof({weight: 3, arbitrary: reference}, {weight: 1, arbitrary: literal});
const COMPARISONS = [R.Equal, R.NotEqual, R.LessThan, R.LessThanEqual, R.GreaterThan, R.GreaterThanEqual];

const {clause} = fc.letrec<{clause: Clause}>(tie => ({
    clause: fc.oneof(
        {depthSize: 'small', withCrossShrink: true},
        fc
            .tuple(fc.integer({min: 0, max: COMPARISONS.length - 1}), operand, operand)
            .map(([i, l, r]) => COMPARISONS[i](l, r)),
        reference.map(ref => R.Satisfies(ref, NumberContracts.Integer())),
        tie('clause').map(c => R.Not(c)),
        fc.array(tie('clause'), {minLength: 1, maxLength: 3}).map(cs => R.All(...cs)),
        fc.array(tie('clause'), {minLength: 1, maxLength: 3}).map(cs => R.Any(...cs)),
        fc.tuple(tie('clause'), tie('clause')).map(([a, b]) => R.Implies(a, b)),
    ),
}));

/** Rewrites every node of a clause by a rule-sanctioned equivalence, so the result must share its normal form. */
function rewrite(c: Clause, pick: (n: number) => number): Clause {
    const params = c.params as Record<string, any>;
    const kid = (s: any) => rewrite(constraintFromJSON(s), pick);
    let out: Clause;
    switch (c.constraint) {
        case 'relation.compare': {
            const {op, left, right} = params;
            const mirror: Record<string, (l: any, r: any) => Clause> = {
                lt: (l, r) => R.GreaterThan(r, l),
                le: (l, r) => R.GreaterThanEqual(r, l),
                gt: (l, r) => R.LessThan(r, l),
                ge: (l, r) => R.LessThanEqual(r, l),
                eq: (l, r) => (pick(2) ? R.Equal(r, l) : R.Not(R.NotEqual(l, r))),
                ne: (l, r) => (pick(2) ? R.NotEqual(r, l) : R.Not(R.Equal(l, r))),
            };
            out = mirror[op](left, right);
            break;
        }
        case 'relation.all':
        case 'relation.any': {
            const kids = (params.clauses as any[]).map(kid).reverse();
            const both = c.constraint === 'relation.all' ? R.All : R.Any;
            const dual = c.constraint === 'relation.all' ? R.Any : R.All;
            out = pick(2) ? both(...kids, kids[0]) : R.Not(dual(...kids.map(k => R.Not(k))));
            break;
        }
        case 'relation.not':
            out = R.Not(kid(params.clause));
            break;
        case 'relation.implies':
            out = pick(2)
                ? R.Any(R.Not(kid(params.if)), kid(params.then))
                : R.Implies(R.Not(R.Not(kid(params.if))), kid(params.then));
            break;
        default:
            out = c;
    }
    return pick(4) === 0 ? R.Not(R.Not(out)) : out;
}

describe('properties', () => {
    it('a normal form holds on exactly the data bindings its clause holds on', () => {
        fc.assert(
            fc.property(clause, fc.array(bindings, {minLength: 1, maxLength: 8}), (c, bs) => {
                const n = normalise(c);
                for (const b of bs) expect(n.predicate(b)).toBe(c.predicate(b));
            }),
            {numRuns: 2000},
        );
    });

    it('normalising is idempotent', () => {
        fc.assert(
            fc.property(clause, c => {
                const n = normalise(c);
                expect(JSON.stringify(normalise(n))).toBe(JSON.stringify(n));
            }),
            {numRuns: 1000},
        );
    });

    it('rule-sanctioned rewrites of a clause reach its normal form', () => {
        fc.assert(
            fc.property(clause, fc.array(fc.nat(), {minLength: 1, maxLength: 64}), (c, choices) => {
                let i = 0;
                const pick = (n: number) => choices[i++ % choices.length] % n;
                expect(sameNormalForm(c, rewrite(c, pick))).toBe(true);
            }),
            {numRuns: 1000},
        );
    });
});
