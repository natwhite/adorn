/**
 * Descriptor and relation generators shared by the `contract()` fuzzers: rich descriptors (numbers, strings,
 * enums, booleans, arrays, exact and open objects, nullable) and relation clauses over arguments and the result.
 */
import fc from 'fast-check';
import {
    BooleanContracts as B,
    NullableContracts as Nu,
    NumberContracts as N,
    ObjectContracts as O,
    RelationContracts as R,
    StringContracts as S,
} from '../../index';
import {arrayOfConstraint} from '../../src/Contracts/array';
import {constConstraint, oneOfConstraint} from '../../src/Contracts/enum';

const NUMS = [
    -2,
    -1,
    -0.5,
    0,
    0.5,
    1,
    2,
    3,
    2 ** 53,
    2 ** 53 + 2,
    -(2 ** 53),
    Number.MAX_VALUE,
    Number.MIN_VALUE,
];
// Lone surrogates and astral characters exercise the code-point length rules.
const STRS = ['', 'a', 'b', 'ab', 'ba', 'aa', '😀', '\ud83d', '\ude00', 'a😀', '😀a'];
const num = fc.constantFrom(...NUMS);
const len = fc.constantFrom(0, 1, 2, 3);
const str = fc.constantFrom(...STRS);
const prim = fc.oneof(num, str, fc.constantFrom<unknown>(true, false, null));

const leaf: fc.Arbitrary<any> = fc.oneof(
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
    fc.constantFrom(0.5, 1, 2, 3).map(d => N.MultipleOf(d)),
    fc.constant(S.Str()),
    len.map(l => S.MinLength(l)),
    len.map(l => S.MaxLength(l)),
    fc.constant(S.NotEmpty()),
    str.map(x => S.StartsWith(x)),
    str.map(x => S.EndsWith(x)),
    str.map(x => S.Contains(x)),
    fc.constant(S.Matches(/^a/)),
    fc.array(prim, {minLength: 1, maxLength: 4}).map(vs => oneOfConstraint({values: vs as any})),
    prim.map(v => constConstraint({value: v as any})),
    fc.constant(B.Bool()),
);

/** A rich descriptor, nested through Nullable, ArrayOf (with bounds) and Fields (exact or open, optional keys). */
export const richDescriptor: fc.Arbitrary<any> = fc.letrec(tie => ({
    d: fc.oneof(
        {depthSize: 'small', withCrossShrink: true},
        leaf,
        leaf,
        leaf,
        tie('d').map((x: any) => Nu.Nullable(x)),
        fc
            .tuple(tie('d'), fc.option(len, {nil: undefined}), fc.option(len, {nil: undefined}))
            .map(([x, mn, mx]: any) =>
                arrayOfConstraint({
                    item: x.toJSON(),
                    ...(mn !== undefined ? {minItems: mn} : {}),
                    ...(mx !== undefined ? {maxItems: mx} : {}),
                }),
            ),
        fc
            .tuple(
                fc.dictionary(fc.constantFrom('p', 'q'), fc.tuple(tie('d'), fc.boolean()), {
                    minKeys: 1,
                    maxKeys: 2,
                }),
                fc.boolean(),
            )
            .map(([fs, exact]: any) => {
                const spec: any = {};
                for (const k of Object.keys(fs))
                    spec[k] = fs[k][1] ? {descriptor: fs[k][0], optional: true} : fs[k][0];
                return O.Fields(spec, exact ? undefined : {extra: 'allow'});
            }),
    ),
})).d;

const lit = fc.constantFrom<unknown>(-1, 0, 0.5, 1, 2, 'a', 'b', true, null);
const op = fc.constantFrom(
    'LessThan',
    'LessThanEqual',
    'GreaterThan',
    'GreaterThanEqual',
    'Equal',
    'NotEqual',
);
const argRef = fc
    .tuple(
        fc.constantFrom(0, 1, 2),
        fc.option(fc.constantFrom<string | number>('p', 'length', 0), {nil: undefined}),
    )
    .map(([i, p]) => (p === undefined ? R.Arg(i) : R.Arg(i, p as any)));
const resultRef = fc
    .option(fc.constantFrom<string | number>('p', 'length', 0), {nil: undefined})
    .map(p => (p === undefined ? R.Result() : R.Result(p as any)));

const compare = (o: string, l: unknown, r: unknown) => (R as any)[o](l, r);

/** An atomic precondition over the arguments: Satisfies, a comparison with a literal, or with another argument. */
const requiresAtom: fc.Arbitrary<any> = fc.oneof(
    fc.tuple(argRef, richDescriptor).map(([r, d]) => R.Satisfies(r, d)),
    fc
        .tuple(op, argRef, lit, fc.boolean())
        .map(([o, r, l, flip]) => (flip ? compare(o, l, r) : compare(o, r, l))),
    fc.tuple(op, argRef, argRef).map(([o, a, b]) => compare(o, a, b)),
);

/** A precondition clause: an atom, All, Any, Implies or Not. */
export const requiresClause: fc.Arbitrary<any> = fc.oneof(
    requiresAtom,
    requiresAtom,
    fc.array(requiresAtom, {minLength: 1, maxLength: 3}).map(cs => R.All(...cs)),
    fc.array(requiresAtom, {minLength: 1, maxLength: 2}).map(cs => R.Any(...cs)),
    fc.tuple(requiresAtom, requiresAtom).map(([a, b]) => R.Implies(a, b)),
    requiresAtom.map(a => R.Not(a)),
);

const ensuresAtom: fc.Arbitrary<any> = fc.oneof(
    fc.tuple(resultRef, richDescriptor).map(([r, d]) => R.Satisfies(r, d)),
    fc
        .tuple(op, resultRef, lit, fc.boolean())
        .map(([o, r, l, flip]) => (flip ? compare(o, l, r) : compare(o, r, l))),
    fc.tuple(op, resultRef, argRef).map(([o, a, b]) => compare(o, a, b)),
    fc.tuple(argRef, richDescriptor).map(([r, d]) => R.Satisfies(r, d)),
);

/** A postcondition clause over the result, its paths and the arguments: an atom, All, Any or Implies. */
export const ensuresClause: fc.Arbitrary<any> = fc.oneof(
    ensuresAtom,
    ensuresAtom,
    fc.array(ensuresAtom, {minLength: 1, maxLength: 3}).map(cs => R.All(...cs)),
    fc.array(ensuresAtom, {minLength: 1, maxLength: 2}).map(cs => R.Any(...cs)),
    fc.tuple(ensuresAtom, ensuresAtom).map(([a, b]) => R.Implies(a, b)),
);

/** Values the sampled calls draw from: the edges of every rule above. */
export const RICH_VALUES: ReadonlyArray<unknown> = [
    undefined,
    null,
    true,
    false,
    NaN,
    Infinity,
    -Infinity,
    -0,
    0,
    0.5,
    1,
    2,
    3,
    -1,
    -2,
    'a',
    'b',
    'ab',
    '',
    '😀',
    [],
    [1],
    ['a'],
    {},
    {p: 1},
    {p: 'a'},
    {p: 1, q: 2},
];

/** A numeric descriptor over small edges, for the decorated fuzzers. */
export const numericDescriptor = (nums: ReadonlyArray<number>): fc.Arbitrary<any> => {
    const n = fc.constantFrom(...nums);
    return fc.oneof(
        n.map(x => N.GreaterThanEqual(x)),
        n.map(x => N.LessThanEqual(x)),
        n.map(x => N.GreaterThan(x)),
        n.map(x => N.LessThan(x)),
        fc
            .tuple(n, n)
            .filter(([a, b]) => a <= b)
            .map(([a, b]) => N.Between(a, b)),
        fc.constant(N.Integer()),
        fc.constant(N.Finite()),
    );
};

/** Clause generators over a descriptor generator, for the decorated fuzzers (arguments 0-3 and `.v`). */
export function decoratedClauses(desc: fc.Arbitrary<any>): {req: fc.Arbitrary<any>; ens: fc.Arbitrary<any>} {
    const ref = fc.oneof(
        {weight: 4, arbitrary: fc.constantFrom(0, 1, 2, 3).map(i => R.Arg(i))},
        {weight: 1, arbitrary: fc.constantFrom(0, 1).map(i => R.Arg(i, 'v'))},
    );
    const small = fc.constantFrom(-1, 0, 0.5, 1, 2);
    const reqAtom: fc.Arbitrary<any> = fc.oneof(
        fc.tuple(ref, desc).map(([r, d]) => R.Satisfies(r, d)),
        fc.tuple(op, ref, small).map(([o, r, l]) => compare(o, r, l)),
        fc.tuple(op, ref, ref).map(([o, a, b]) => compare(o, a, b)),
    );
    const req = fc.oneof(
        {weight: 4, arbitrary: reqAtom},
        {weight: 1, arbitrary: fc.array(reqAtom, {minLength: 2, maxLength: 2}).map(xs => R.All(...xs))},
    );
    const ens: fc.Arbitrary<any> = fc.oneof(
        desc.map(d => R.Satisfies(R.Result(), d)),
        fc.tuple(op, small).map(([o, l]) => compare(o, R.Result(), l)),
        fc.tuple(op, ref).map(([o, a]) => compare(o, R.Result(), a)),
        fc.tuple(ref, desc).map(([r, d]) => R.Satisfies(r, d)),
        fc.constant(R.Satisfies(R.Result('v'), N.GreaterThanEqual(0))),
    );
    return {req, ens};
}

/** A boolean that is true with probability about `p` (a deterministic replacement for `x && Math.random() < p`). */
export const sometimes = (p: number): fc.Arbitrary<boolean> =>
    fc.integer({min: 0, max: 99}).map(n => n < Math.round(p * 100));
