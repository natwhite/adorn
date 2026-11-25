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

beforeEach(resetConfiguration);

function sync<V>(v: ContractVerdict<V> | Promise<ContractVerdict<V>>): ContractVerdict<V> {
    if (v instanceof Promise) throw new Error('expected a synchronous verdict');
    return v;
}

const holds = (relation: {predicate: (v: unknown) => boolean}, bindings: object) =>
    relation.predicate(bindings);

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
            {requires: [{relation: R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')), id: 'covers'}]},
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
            {ensures: [R.LessThan(R.Result(), R.Arg(0, 'balance'))]},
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
        const f = contract.checked({ensures: [doubled({factor: 2})]}, (n: number) => n * 3);
        const v = sync(f(2));
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') {
            expect(v.facts.constraint).toBe('test.relations.scaled');
            expect(v.facts.expectation).toBe('the result is 2 times the input');
        }
    });

    it('refuses a clause that reads what its band does not have', () => {
        expect(() => contract({requires: [R.Equal(R.Result(), 1)]}, () => 1)).toThrow(
            /can read args, not result/,
        );
        expect(() => contract({ensures: [R.Equal(R.Result(), R.Old('x'))]}, () => 1)).toThrow(
            /needs a `capture`/,
        );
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
            reserve(start: number, end: number): number {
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

    it('takes a capture in the options form, and refuses Old without one', () => {
        @Contract()
        class Counter {
            @Ensures({
                relation: R.Equal(R.Result(), R.Old('n')),
                capture: (box: {n: number}) => ({n: box.n}),
                description: 'returns the count it was given',
            })
            take(box: {n: number}): number {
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
            dryRun(account: {balance: number}, amount: number): number {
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
            span(start: number, end: number): number {
                return end - start;
            }
        }

        const method = documentClass(Forgot).methods.find(m => m.name === 'span')!;
        expect(method.installed).toBe(false);
        expect(renderMarkdown([documentClass(Forgot)])).toContain('**Not enforced.**');
    });
});
