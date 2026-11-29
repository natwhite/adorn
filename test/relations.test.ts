/**
 * Reified relational clauses (DEC-098, axiform GAP-002).
 *
 * A pre/postcondition that relates values was a closure: enforceable, but it could not say what it checks to a
 * document, a serialised contract, or a violation fact. A relation is a descriptor checked against the call's
 * bindings (`{args}` / `{result, args, old?}`). These tests pin the vocabulary's semantics, the round-trip, the
 * declaration-time checks, and that every path — `contract()`, `contract.checked`, `@Requires`/`@Ensures`, the
 * docs projection, and the observation facts — treats a relation as a clause that is also data.
 */

import {
    contract,
    constraintFromJSON,
    Contract,
    Contracts,
    Defined as DefinedParam,
    defineConstraint,
    Ensures,
    NumberContracts,
    RelationContracts as R,
    Requires,
    setObservationSink,
    StringContracts,
} from '../index';
import type {ContractVerdict, EnsuresBindings} from '../index';
import {documentClass, renderMarkdown} from '../schema';
import {getObservationSink} from '../observe';
import type {ObservationEvent} from '../observe';
import {resetConfiguration} from '../src/Core/Configuration';
import {Defined} from '../src/Contracts/value';

beforeEach(resetConfiguration);

function sync<V>(v: ContractVerdict<V> | Promise<ContractVerdict<V>>): ContractVerdict<V> {
    if (v instanceof Promise) throw new Error('expected a synchronous verdict');
    return v;
}

const holds = (relation: {predicate: (v: unknown) => boolean}, bindings: object) =>
    relation.predicate(bindings);

const positiveNumber = NumberContracts.GreaterThan(0);

describe('the vocabulary', () => {
    it('compares references and literals', () => {
        const b = {args: [3, 5]};
        expect(holds(R.LessThan(R.Arg(0), R.Arg(1)), b)).toBe(true);
        expect(holds(R.GreaterThan(R.Arg(0), R.Arg(1)), b)).toBe(false);
        expect(holds(R.LessThanEqual(R.Arg(0), 3), b)).toBe(true);
        expect(holds(R.GreaterThanEqual(R.Arg(1), 6), b)).toBe(false);
        expect(holds(R.Equal(R.Arg(0), 3), b)).toBe(true);
        expect(holds(R.NotEqual(R.Arg(0), 3), b)).toBe(false);
    });

    it('reads paths into results and arguments', () => {
        const b = {result: {total: 40}, args: [{limit: 50}]};
        expect(holds(R.LessThanEqual(R.Result('total'), R.Arg(0, 'limit')), b)).toBe(true);
        expect(
            holds(R.LessThanEqual(R.Result('total'), R.Arg(0, 'limit')), {...b, result: {total: 51}}),
        ).toBe(false);
    });

    it('reads own properties only, and a missing path reads undefined', () => {
        const b = {args: [{}]};
        expect(holds(R.Equal(R.Arg(0, 'constructor'), null), b)).toBe(false);
        expect(holds(R.Equal(R.Arg(0, 'missing'), R.Arg(0, 'alsoMissing')), b)).toBe(true);
        expect(holds(R.LessThan(R.Arg(0, 'missing'), 1), b)).toBe(false);
    });

    it('orders two numbers or two strings, and no other pair', () => {
        expect(holds(R.LessThan(R.Arg(0), R.Arg(1)), {args: ['apple', 'banana']})).toBe(true);
        expect(holds(R.LessThan(R.Arg(0), R.Arg(1)), {args: [1, '2']})).toBe(false);
        expect(holds(R.GreaterThanEqual(R.Arg(0), R.Arg(1)), {args: [1, '2']})).toBe(false);
        expect(holds(R.LessThan(R.Arg(0), 1), {args: [NaN]})).toBe(false);
        expect(holds(R.GreaterThanEqual(R.Arg(0), 1), {args: [NaN]})).toBe(false);
    });

    it('compares structurally, and NotEqual is exactly Not(Equal)', () => {
        const b = {result: {a: [1, {b: 2}]}, args: [{a: [1, {b: 2}]}]};
        expect(holds(R.Equal(R.Result(), R.Arg(0)), b)).toBe(true);
        expect(holds(R.Equal(R.Result(), R.Value({a: [1, {b: 3}]})), b)).toBe(false);
        expect(holds(R.Equal(R.Arg(0), R.Value([1, 2])), {args: [[1, 2]]})).toBe(true);
        expect(holds(R.Equal(R.Arg(0), R.Value([1, 2])), {args: [{0: 1, 1: 2, length: 2}]})).toBe(false);
        for (const args of [
            [1, 1],
            [1, 2],
            [NaN, NaN],
            [{x: 1}, {x: 1}],
        ]) {
            const b2 = {args};
            expect(holds(R.NotEqual(R.Arg(0), R.Arg(1)), b2)).toBe(!holds(R.Equal(R.Arg(0), R.Arg(1)), b2));
        }
    });

    it('compares only arrays and plain objects key-wise; Dates by time, others by identity (REVIEW-098 finding 2)', () => {
        const eq = (a: unknown, b: unknown) => holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [a, b]});
        const ne = (a: unknown, b: unknown) => holds(R.NotEqual(R.Arg(0), R.Arg(1)), {args: [a, b]});
        expect(eq(new Date(1), new Date(2))).toBe(false);
        expect(ne(new Date(1), new Date(2))).toBe(true);
        expect(eq(new Date(1), new Date(1))).toBe(true);
        const invalid = new Date(NaN);
        expect(eq(invalid, new Date(NaN))).toBe(false);
        expect(eq(invalid, invalid)).toBe(false); // like NaN, an invalid date equals nothing
        expect(eq(new Date(0), 0)).toBe(false);
        expect(eq(new Map([['a', 1]]), new Map([['b', 2]]))).toBe(false);
        expect(eq(new Set([1]), new Set([2]))).toBe(false);
        const map = new Map();
        expect(eq(map, map)).toBe(true);
        class P {
            constructor(readonly x: number) {}
        }
        expect(eq(new P(1), {x: 1})).toBe(false);
        expect(eq(new P(1), new P(1))).toBe(false);
        const bare = Object.assign(Object.create(null), {a: 1});
        expect(eq(bare, {a: 1})).toBe(true);
        expect(eq({when: new Date(5)}, {when: new Date(5)})).toBe(true);
    });

    it('is symmetric: Equal(a, b) === Equal(b, a) for asymmetric shapes', () => {
        const hidden = {a: 1};
        Object.defineProperty(hidden, 'b', {value: 2, enumerable: false});
        const pairs: Array<[unknown, unknown]> = [
            [hidden, {a: 1, b: 2}],
            [hidden, {a: 1}],
            [hidden, {b: 2}], // equal counts; `b` is own on `hidden` but not enumerable
            [Object.assign(new Error('x'), {code: 'E'}), {message: 'x', code: 'E'}],
            [{a: 1}, {a: 1, b: undefined}],
            [[1, 2], {0: 1, 1: 2}],
            [new Date(1), {}],
        ];
        for (const [a, b] of pairs) {
            const ab = holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [a, b]});
            const ba = holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [b, a]});
            expect(ab).toBe(ba);
        }
        expect(holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [{b: 2}, hidden]})).toBe(false);
        expect(holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [hidden, {a: 1}]})).toBe(true);
    });

    it('compares array holes, so Equal is symmetric on sparse arrays (RELEASE-REVIEW finding 6)', () => {
        // eslint-disable-next-line no-sparse-arrays
        const sparse = [, 1];
        const dense = [2, 1];
        const eq = (a: unknown, b: unknown) => holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [a, b]});
        expect(eq(sparse, dense)).toBe(false);
        expect(eq(dense, sparse)).toBe(false);
        expect(holds(R.NotEqual(R.Arg(0), R.Arg(1)), {args: [sparse, dense]})).toBe(true);
        // A hole reads undefined, as a reference to it does.
        expect(eq(sparse, [undefined, 1])).toBe(true);
        expect(eq([undefined, 1], sparse)).toBe(true);
    });

    it('refuses an unknown or inherited compare operator at rehydration (RELEASE-REVIEW finding 4)', () => {
        const raw = (op: unknown) => ({
            kind: 'generic',
            constraint: 'relation.compare',
            params: {op, left: {ref: ['args', 0]}, right: {value: 1}},
        });
        for (const op of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'bogus', 3]) {
            expect(() => constraintFromJSON(raw(op) as never)).toThrow(/relation\.compare: unknown operator/);
        }
        // The real operators still rehydrate and hold as built.
        expect(constraintFromJSON(raw('lt') as never).predicate({args: [0]})).toBe(true);
        expect(constraintFromJSON(raw('lt') as never).predicate({args: [999]})).toBe(false);
    });

    it('compares cyclic values without overflowing (REVIEW-098 finding 5)', () => {
        const cyclic = (n: number) => {
            const node: {n: number; self?: unknown; list?: unknown[]} = {n};
            node.self = node;
            node.list = [node];
            return node;
        };
        const eq = (a: unknown, b: unknown) => holds(R.Equal(R.Arg(0), R.Arg(1)), {args: [a, b]});
        expect(eq(cyclic(1), cyclic(1))).toBe(true);
        expect(eq(cyclic(1), cyclic(2))).toBe(false);
    });

    it('reads a class getter as undefined, since it is not an own property', () => {
        class Totals {
            get total() {
                return 5;
            }
        }
        expect(holds(R.LessThanEqual(R.Result('total'), 10), {result: new Totals(), args: []})).toBe(false);
        expect(
            holds(R.Equal(R.Result('total'), R.Arg(0, 'missing')), {result: new Totals(), args: [{}]}),
        ).toBe(true);
    });

    it('combines clauses with All, Any, Not, and Implies', () => {
        const inRange = R.All(R.GreaterThanEqual(R.Arg(0), 0), R.LessThanEqual(R.Arg(0), 10));
        expect(holds(inRange, {args: [5]})).toBe(true);
        expect(holds(inRange, {args: [11]})).toBe(false);
        expect(holds(R.Any(R.Equal(R.Arg(0), 'a'), R.Equal(R.Arg(0), 'b')), {args: ['b']})).toBe(true);
        expect(holds(R.Not(inRange), {args: [11]})).toBe(true);
        const strict = R.Implies(
            R.Equal(R.Arg(0), 'strict'),
            R.Satisfies(R.Result(), NumberContracts.Integer()),
        );
        expect(holds(strict, {result: 2.5, args: ['loose']})).toBe(true);
        expect(holds(strict, {result: 2.5, args: ['strict']})).toBe(false);
        expect(holds(strict, {result: 2, args: ['strict']})).toBe(true);
    });

    it('describes each clause the way it reads', () => {
        expect(R.LessThanEqual(R.Result('total'), R.Arg(0, 'limit')).describe()).toBe(
            'result.total <= args[0].limit',
        );
        expect(R.Equal(R.Arg(0, 'odd key'), 'x').describe()).toBe('args[0]["odd key"] == "x"');
        expect(
            R.Implies(
                R.All(R.GreaterThan(R.Arg(0), 0), R.LessThan(R.Arg(0), 9)),
                R.Not(R.Equal(R.Result(), null)),
            ).describe(),
        ).toBe('if (args[0] > 0 and args[0] < 9) then not (result == null)');
        expect(R.Satisfies(R.Result('id'), StringContracts.Uuid()).describe()).toMatch(/^result\.id is /);
    });

    it('round-trips through JSON and enforces the same thing after', () => {
        const clause = R.Implies(R.Equal(R.Arg(0), 'strict'), R.LessThanEqual(R.Result(), R.Arg(1)));
        const revived = constraintFromJSON(JSON.parse(JSON.stringify(clause)));
        expect(revived.describe()).toBe(clause.describe());
        for (const b of [
            {result: 3, args: ['strict', 2]},
            {result: 1, args: ['strict', 2]},
            {result: 3, args: ['loose', 2]},
        ]) {
            expect(revived.predicate(b)).toBe(clause.predicate(b));
        }
    });

    it('is the same vocabulary under the Contracts facade', () => {
        const r = Contracts.relation;
        expect(r.lessThan(r.arg(0), r.arg(1)).toJSON()).toEqual(R.LessThan(R.Arg(0), R.Arg(1)).toJSON());
    });

    it('refuses malformed clauses where they are written', () => {
        expect(() => R.Arg(-1)).toThrow(/non-negative integer/);
        expect(() => R.LessThan({ref: ['self', 'x']} as never, 1)).toThrow(/result, args, old/);
        expect(() => R.All()).toThrow(/at least one clause/);
        expect(() => R.Not((() => true) as never)).toThrow(/expected a descriptor/);
        expect(() => R.Equal(R.Arg(0), (() => 1) as never)).toThrow(/operand/);
    });
});

describe('contract() and contract.checked', () => {
    const transfer = (account: {balance: number}, amount: number) => account.balance - amount;

    it('enforces a relational precondition, with its id and its relation as the verdict facts', () => {
        const checked = contract.checked(
            {
                params: [Defined(), Defined()],
                requires: [{relation: R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')), id: 'covers'}],
            },
            transfer,
        );
        expect(sync(checked({balance: 10}, 5)).ok).toBe(true);
        const v = sync(checked({balance: 10}, 50));
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') {
            expect(v.band).toBe('requires');
            expect(v.id).toBe('covers');
            expect(v.facts.constraint).toBe('relation.compare');
            expect(v.facts.params).toEqual(R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')).params);
            expect(v.facts.expectation).toBe('args[1] <= args[0].balance');
            expect(v.message).toBe('Precondition not met (args[1] <= args[0].balance)');
        }
    });

    it('enforces a bare relational postcondition and throws its description', () => {
        const wrong = contract(
            {params: [Defined()], ensures: [R.LessThan(R.Result(), R.Arg(0, 'balance'))]},
            (a: {balance: number}) => a.balance + 1,
        );
        expect(() => wrong({balance: 1})).toThrow('Postcondition not met (result < args[0].balance)');
    });

    it('reads captured pre-state as old, so a mutating body cannot mask its violation', () => {
        const clampMutating = (box: {raw: number}) => {
            box.raw = Math.max(0, Math.min(10, box.raw));
            return box.raw;
        };
        const spec = {
            params: [Defined()],
            ensures: [
                {
                    relation: R.Implies(
                        R.All(R.GreaterThanEqual(R.Old('raw'), 0), R.LessThanEqual(R.Old('raw'), 10)),
                        R.Equal(R.Result(), R.Old('raw')),
                    ),
                    capture: (box: {raw: number}) => ({raw: box.raw}),
                    id: 'identity-in-range',
                },
            ],
        };
        expect(sync(contract.checked(spec, clampMutating)({raw: 5})).ok).toBe(true);
        expect(sync(contract.checked(spec, clampMutating)({raw: -1})).ok).toBe(true); // out of range: vacuous
        const broken = (box: {raw: number}) => {
            const out = box.raw + 1;
            box.raw = out; // would mask `result == args[0].raw`, not `result == old.raw`
            return out;
        };
        const v = sync(contract.checked(spec, broken)({raw: 5}));
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') expect(v.id).toBe('identity-in-range');
    });

    it('accepts a consumer-defined descriptor over the same bindings', () => {
        const doubled = defineConstraint<{factor: number}>({
            kind: 'generic',
            constraint: 'test.relations.scaled',
            derive:
                ({factor}) =>
                value => {
                    const {result, args} = value as EnsuresBindings;
                    return result === (args[0] as number) * factor;
                },
            describe: ({factor}) => `the result is ${factor} times the input`,
        });
        const f = contract.checked(
            {params: [Defined()], ensures: [{relation: doubled({factor: 2})}]},
            (n: number) => n * 3,
        );
        const v = sync(f(2));
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') {
            expect(v.facts.constraint).toBe('test.relations.scaled');
            expect(v.facts.expectation).toBe('the result is 2 times the input');
        }
        expect(
            sync(
                contract.checked(
                    {params: [Defined()], ensures: [{relation: doubled({factor: 3})}]},
                    (n: number) => n * 3,
                )(2),
            ).ok,
        ).toBe(true);
    });

    it('keeps a bare non-relation descriptor as the pre-DEC-098 {predicate} clause (REVIEW-098 finding 1)', () => {
        // Before DEC-098 a descriptor in `requires`/`ensures` matched `{predicate}` structurally: in ensures its
        // predicate is called as predicate(result, ...args), in requires as predicate(...args). Only a built-in
        // `relation.*` descriptor is a bare relation.
        const positive = NumberContracts.GreaterThan(0);
        expect(contract({ensures: [positive]}, () => 5)()).toBe(5);
        expect(() => contract({ensures: [positive]}, () => -5)()).toThrow(/Postcondition not met/);
        expect(contract({params: [Defined()], requires: [positive]}, (n: number) => n)(5)).toBe(5);
        expect(() => contract({params: [Defined()], requires: [positive]}, (n: number) => n)(-1)).toThrow(
            /Precondition not met/,
        );
        const v = sync(contract.checked({ensures: [positive]}, () => -5)());
        if (!v.ok && v.band !== 'body') expect(v.facts.constraint).toBe('_OTHER');
        else throw new Error('expected an ensures failure');
    });

    it('refuses a clause that reads what its band does not have', () => {
        expect(() => contract({requires: [R.Equal(R.Result(), 1)]}, () => 1)).toThrow(
            /can read args, not result/,
        );
        expect(() => contract({ensures: [R.Equal(R.Result(), R.Old('x'))]}, () => 1)).toThrow(
            /needs a `capture`/,
        );
        // Through every connective and Satisfies, too.
        expect(() =>
            contract(
                // eslint-disable-next-line adorn/relation-in-signature -- a malformed spec: the result-in-requires refusal is under test
                {requires: [R.Not(R.Any(R.Equal(R.Arg(0), 1), R.Satisfies(R.Result(), positiveNumber)))]},
                () => 1,
            ),
        ).toThrow(/can read args, not result/);
        expect(() =>
            // eslint-disable-next-line adorn/relation-in-signature -- a malformed spec: the missing-capture refusal is under test
            contract({ensures: [R.Implies(R.Equal(R.Arg(0), 1), R.All(R.Equal(R.Old(), 1)))]}, () => 1),
        ).toThrow(/needs a `capture`/);
    });

    it('does not read a Value literal or a foreign constraint as a reference (REVIEW-098 finding 3)', () => {
        const echo = contract(
            {params: [Defined()], requires: [R.Equal(R.Arg(0), R.Value({ref: ['result']}))]},
            (x: unknown) => x,
        );
        expect(echo({ref: ['result']})).toEqual({ref: ['result']});
        expect(() => echo({ref: ['args']})).toThrow(/Precondition not met/);
        expect(() =>
            contract({ensures: [R.Equal(R.Result(), R.Value({ref: ['old', 'x']}))]}, () => 1),
        ).not.toThrow();

        const selfRef = defineConstraint<{ref: string[]}>({
            kind: 'generic',
            constraint: 'test.relations.selfRef',
            derive: () => () => true,
            describe: () => 'always',
        });
        expect(() =>
            contract({requires: [{relation: selfRef({ref: ['self', 'x']})}]}, () => 1),
        ).not.toThrow();
        expect(() =>
            contract(
                {params: [Defined()], requires: [R.All(R.Equal(R.Arg(0), 1), selfRef({ref: ['self']}))]},
                (_x: unknown) => 1,
            ),
        ).not.toThrow();
    });

    it('refuses a number or string descriptor passed as {relation} at declaration (RELEASE-REVIEW finding 5)', () => {
        // It would be checked against the bindings record, which is never a number or a string, so it could
        // never hold (`{relation: Between(0, 10)}` refused a valid 5) and its facts read like a parameter's.
        const between = NumberContracts.Between(0, 10);
        expect(() => contract({requires: [{relation: between}]}, (n: number) => n)).toThrow(
            /"between" checks a single number.*Satisfies\(RelationContracts\.Arg\(i\), descriptor\)/,
        );
        expect(() => contract.checked({ensures: [{relation: between}]}, () => 5)).toThrow(
            /"between" checks a single number.*Satisfies\(RelationContracts\.Result\(\), descriptor\)/,
        );
        expect(() => contract({requires: [{relation: StringContracts.Uuid()}]}, (s: string) => s)).toThrow(
            /"uuid" checks a single string/,
        );
        expect(() => Ensures({relation: between})).toThrow(/@Ensures: "between" checks a single number/);
        expect(() => Requires({relation: between})).toThrow(/@Requires: "between" checks a single number/);
        // The recipe holds where the refused form never did.
        const f = contract.checked(
            {params: [Defined()], requires: [R.Satisfies(R.Arg(0), between)]},
            (n: number) => n,
        );
        expect(sync(f(5)).ok).toBe(true);
        expect(sync(f(50)).ok).toBe(false);
        // A generic descriptor (how a consumer's relation is defined) is still accepted.
        expect(() => contract({requires: [{relation: Contracts.bool()}]}, () => 1)).not.toThrow();
    });

    it('keeps closures exactly as before: no relation, _OTHER facts', () => {
        const v = sync(contract.checked({requires: [{predicate: () => false, id: 'c'}]}, () => 1)());
        if (!v.ok && v.band !== 'body') expect(v.facts.constraint).toBe('_OTHER');
    });
});

describe('@Requires and @Ensures', () => {
    it('enforce a relation and report its identity to the observation sink', () => {
        @Contract()
        class Booking {
            @Requires(R.LessThan(R.Arg(0), R.Arg(1)))
            @Ensures(R.Equal(R.Result(), R.Arg(1)))
            reserve(@DefinedParam() start: number, @DefinedParam() end: number): number {
                return start === 0 ? start : end;
            }
        }

        const events: ObservationEvent[] = [];
        const previous = getObservationSink();
        setObservationSink({record: e => events.push(e)});
        try {
            const booking = new Booking();
            expect(booking.reserve(1, 2)).toBe(2);
            expect(() => booking.reserve(2, 1)).toThrow(
                /did not satisfy the precondition "args\[0\] < args\[1\]"/,
            );
            expect(() => booking.reserve(0, 1)).toThrow(
                /did not satisfy the postcondition "result == args\[1\]"/,
            );
        } finally {
            setObservationSink(previous ?? null);
        }
        const violations = events.flatMap(e => (e.kind === 'violation' ? [e] : []));
        expect(
            violations.map(v => [v.violation.blame, v.violation.constraint, v.violation.expectation]),
        ).toEqual([
            ['caller', 'relation.compare', 'args[0] < args[1]'],
            ['callee', 'relation.compare', 'result == args[1]'],
        ]);
        expect(violations[0].error!.type).toBe('adorn.relation.compare');
    });

    it('keeps a bare non-relation descriptor on its pre-DEC-098 path (REVIEW-098 finding 1)', () => {
        // @Ensures: the options form, so its predicate is called as predicate(result, ...args).
        @Contract()
        class Signed {
            @Ensures(NumberContracts.GreaterThan(0))
            value(@DefinedParam() n: number): number {
                return n;
            }
        }
        expect(new Signed().value(5)).toBe(5);
        expect(() => new Signed().value(-5)).toThrow(/did not satisfy its postcondition/);

        // @Requires: still refused (it is not a function). A single-value descriptor is pointed at Satisfies (the
        // {relation} form would never hold for it); a generic one at the {relation} form.
        expect(() => Requires(NumberContracts.GreaterThan(0))).toThrow(
            /Satisfies\(RelationContracts\.Arg\(i\), descriptor\)/,
        );
        expect(() => Requires(Contracts.bool())).toThrow(/@Requires\(\{relation: descriptor\}\)/);

        const before = defineConstraint<{gap: number}>({
            kind: 'generic',
            constraint: 'test.relations.gap',
            derive:
                ({gap}) =>
                value => {
                    const [a, b] = (value as {args: number[]}).args;
                    return a + gap <= b;
                },
            describe: ({gap}) => `args[0] is at least ${gap} before args[1]`,
        });
        @Contract()
        class Spaced {
            @Requires({relation: before({gap: 2})})
            span(@DefinedParam() start: number, @DefinedParam() end: number): number {
                return end - start;
            }
        }
        expect(new Spaced().span(1, 3)).toBe(2);
        expect(() => new Spaced().span(1, 2)).toThrow(
            /did not satisfy the precondition "args\[0\] is at least 2/,
        );
    });

    it('takes a capture in the options form, and refuses Old without one', () => {
        @Contract()
        class Counter {
            @Ensures({
                relation: R.Equal(R.Result(), R.Old('n')),
                capture: (box: {n: number}) => ({n: box.n}),
                description: 'returns the count it was given',
            })
            take(@DefinedParam() box: {n: number}): number {
                const n = box.n;
                box.n = 0;
                return n;
            }
        }
        expect(new Counter().take({n: 3})).toBe(3);
        expect(() => Ensures(R.Equal(R.Result(), R.Old('n')))).toThrow(/needs a `capture`/);
    });
});

describe('the docs projection', () => {
    it('renders reified clauses and leaves closures out', () => {
        @Contract()
        class Ledger {
            @Requires(R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')))
            @Requires((a: unknown) => a !== null, 'an account is given')
            @Ensures(R.Equal(R.Result(), R.Arg(0, 'balance')), 'the balance is unchanged on a dry run')
            dryRun(@DefinedParam() account: {balance: number}, @DefinedParam() amount: number): number {
                return account.balance + 0 * amount;
            }
        }

        const doc = documentClass(Ledger);
        const method = doc.methods.find(m => m.name === 'dryRun')!;
        expect(method.pre.map(c => c.expectation)).toEqual(['args[1] <= args[0].balance']);
        expect(method.ensures!.map(c => [c.constraint, c.expectation])).toEqual([
            ['relation.compare', 'the balance is unchanged on a dry run'],
        ]);

        const markdown = renderMarkdown([doc]);
        expect(markdown).toContain('**Requires**\n\n- args[1] <= args[0].balance');
        expect(markdown).toContain('**Ensures**\n\n- the balance is unchanged on a dry run');
        expect(markdown).not.toContain('an account is given');
        expect(markdown).not.toContain('No parameter constraints recorded');
    });

    it('lists a relation-only method that was never installed, and says it is not enforced', () => {
        class Forgot {
            @Requires(R.LessThan(R.Arg(0), R.Arg(1)))
            // eslint-disable-next-line adorn/installer-present -- the uninstalled relation-only method is the case under test
            span(@DefinedParam() start: number, @DefinedParam() end: number): number {
                return end - start;
            }
        }

        const method = documentClass(Forgot).methods.find(m => m.name === 'span')!;
        expect(method.installed).toBe(false);
        expect(renderMarkdown([documentClass(Forgot)])).toContain('**Not enforced.**');
    });
});
