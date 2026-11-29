/**
 * DEC-099 — a refusal by a declared numeric bound is machine-readable: which rule refused (`rejectedBy`, the
 * innermost descriptor a composite names at `path`), with its params, on `Verify.check`, on
 * `violationFromCheck`, on a `contract.checked` verdict, and on the decorator weave's violation facts; and
 * `numericBoundOf` reads those facts as `{path, lower?, upper?}` or `undefined`, without parsing a message.
 */

import {
    ArrayContracts,
    contract,
    EnumContracts,
    NullableContracts,
    NumberContracts as N,
    ObjectContracts,
    RelationContracts as R,
    setObservationSink,
    StringContracts,
    Verify,
} from '../index';
import {numericBoundOf, violationFromCheck} from '../observe';
import type {CheckFailure, ContractVerdict} from '../index';
import type {ObservationEvent, ViolationFacts} from '../observe';
import {Contract} from '../src/Adapters/legacy/ContractInstaller';
import {ArrayOf as ArrayOfParam} from '../src/ParameterDecorators/Constraints';
import {Returns} from '../src/MethodDecorators/Returns';
import {resetRegistry} from '../src/Core/ContractRegistry';
import {resetConfiguration} from '../src/Core/Configuration';
import {Defined} from '../src/Contracts/value';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function fail(r: ReturnType<typeof Verify.check>): CheckFailure {
    if (r.ok) throw new Error('expected a failure');
    return r;
}
function facts<R>(v: ContractVerdict<R> | Promise<ContractVerdict<R>>): ViolationFacts {
    if (v instanceof Promise || v.ok || v.band === 'body') throw new Error('expected a contract failure');
    return v.facts;
}

/** The Price-a-call shape: one record argument whose counters are integers bounded to 0..10^9. */
const counted = () =>
    contract.checked(
        {
            params: [
                ObjectContracts.Fields({
                    inputTokens: [N.Integer(), N.Between(0, 1e9)],
                    responses: [N.Integer(), N.GreaterThanEqual(0)],
                    label: StringContracts.Str(),
                }),
            ],
        },
        (usage: {inputTokens: number; responses: number}) => usage.inputTokens + usage.responses,
    );

describe('the rejecting rule is data (rejectedBy, params)', () => {
    it('Verify.check carries the descriptor params at the top level', () => {
        expect(fail(Verify.check(N.Between(0, 10), 'n', 11)).params).toEqual({min: 0, max: 10});
    });

    it('a Fields failure names the inner rule that refused, not only the outer fields rule', () => {
        const body = ObjectContracts.Fields({n: [N.Integer(), N.Between(0, 10)]});
        const outOfRange = fail(Verify.check(body, 'body', {n: 11}));
        expect(outOfRange.constraint).toBe('fields');
        expect(outOfRange.path).toEqual(['n']);
        expect(outOfRange.rejectedBy).toEqual({
            kind: 'number',
            constraint: 'between',
            params: {min: 0, max: 10},
        });

        // The stack is walked in order, so a non-integer is refused by `integer`, not the bound.
        expect(fail(Verify.check(body, 'body', {n: 1.5})).rejectedBy).toMatchObject({constraint: 'integer'});
        // A missing required field has a path but no single rejecting rule.
        const missing = fail(Verify.check(body, 'body', {}));
        expect(missing.path).toEqual(['n']);
        expect(missing).not.toHaveProperty('rejectedBy');
    });

    it('nested composites forward the innermost rule (ArrayOf, Dictionary, Fields)', () => {
        const nested = ArrayContracts.ArrayOf(
            ObjectContracts.Fields({scores: ObjectContracts.Dictionary(N.LessThan(100))}),
        );
        const r = fail(Verify.check(nested, 'rows', [{scores: {a: 1}}, {scores: {a: 2, b: 100}}]));
        expect(r.path).toEqual([1, 'scores', 'b']);
        expect(r.rejectedBy).toEqual({kind: 'number', constraint: 'lessThan', params: {exclusiveMax: 100}});
    });

    it('a container-level failure carries neither path nor rejectedBy', () => {
        const r = fail(Verify.check(ArrayContracts.ArrayOf(N.Between(0, 1)), 'xs', 'nope'));
        expect(r).not.toHaveProperty('path');
        expect(r).not.toHaveProperty('rejectedBy');
    });

    it('violationFromCheck forwards params and rejectedBy (params was always {})', () => {
        const top = violationFromCheck(fail(Verify.check(N.GreaterThan(0), 'n', 0)));
        expect(top.params).toEqual({exclusiveMin: 0});
        const inner = violationFromCheck(
            fail(Verify.check(ObjectContracts.Fields({n: N.LessThanEqual(5)}), 'b', {n: 6})),
        );
        expect(inner.rejectedBy).toEqual({kind: 'number', constraint: 'max', params: {max: 5}});
    });
});

describe('numericBoundOf over contract.checked verdicts', () => {
    it('reads a range refusal inside the record argument: where, and which bound', () => {
        const v = counted()({inputTokens: MAX_SAFE, responses: 0, label: 'x'} as never);
        expect(numericBoundOf(facts(v))).toEqual({
            path: ['args', 0, 'inputTokens'],
            lower: {limit: 0, inclusive: true},
            upper: {limit: 1e9, inclusive: true},
        });
        expect(
            numericBoundOf(facts(counted()({inputTokens: 1, responses: -1, label: 'x'} as never))),
        ).toEqual({
            path: ['args', 0, 'responses'],
            lower: {limit: 0, inclusive: true},
        });
    });

    it('is undefined for every other refusal and for a body throw', () => {
        const call = counted();
        // the type rule refused (1.5 is not an integer), a missing field, a wrong-type sibling field
        expect(
            numericBoundOf(facts(call({inputTokens: 1.5, responses: 0, label: 'x'} as never))),
        ).toBeUndefined();
        expect(numericBoundOf(facts(call({responses: 0, label: 'x'} as never)))).toBeUndefined();
        expect(
            numericBoundOf(facts(call({inputTokens: 1, responses: 0, label: 3} as never))),
        ).toBeUndefined();
        // a closure precondition is `_OTHER`
        const closure = contract.checked(
            {params: [Defined()], requires: [(n: number) => n < 5]},
            (n: number) => n,
        );
        expect(numericBoundOf(facts(closure(9)))).toBeUndefined();
        // a membership rule is not a bound
        const oneOf = contract.checked({params: [EnumContracts.OneOf([1, 2])]}, (n: number) => n);
        expect(numericBoundOf(facts(oneOf(3)))).toBeUndefined();
    });

    it('reads a top-level parameter bound and a return bound, exclusive sides included', () => {
        const f = contract.checked(
            {params: [Defined(), N.LessThan(10)], returns: N.GreaterThan(0)},
            (_a: number, b: number) => b - 20,
        );
        expect(numericBoundOf(facts(f(0, 10)))).toEqual({
            path: ['args', 1],
            upper: {limit: 10, inclusive: false},
        });
        expect(numericBoundOf(facts(f(0, 5)))).toEqual({
            path: ['result'],
            lower: {limit: 0, inclusive: false},
        });
    });

    it('sees through Nullable', () => {
        const f = contract.checked(
            {params: [ObjectContracts.Fields({n: NullableContracts.Nullable(N.LessThanEqual(3))})]},
            (o: {n: number | null}) => o.n,
        );
        expect(numericBoundOf(facts(f({n: 4})))).toEqual({
            path: ['args', 0, 'n'],
            upper: {limit: 3, inclusive: true},
        });
    });

    it('reads reified requires clauses that bound one reference by a number', () => {
        const run = (clause: Parameters<typeof contract.checked>[0]['requires']) =>
            facts(
                contract.checked({params: [Defined()], requires: clause}, (o: {n: number}) => o.n)({n: 50}),
            );

        expect(numericBoundOf(run([R.Satisfies(R.Arg(0, 'n'), N.Between(0, 10))]))).toEqual({
            path: ['args', 0, 'n'],
            lower: {limit: 0, inclusive: true},
            upper: {limit: 10, inclusive: true},
        });
        expect(numericBoundOf(run([R.LessThanEqual(R.Arg(0, 'n'), 10)]))).toEqual({
            path: ['args', 0, 'n'],
            upper: {limit: 10, inclusive: true},
        });
        // literal on the left reads as the mirror: 60 < n  ≡  n > 60
        expect(numericBoundOf(run([R.LessThan(60, R.Arg(0, 'n'))]))).toEqual({
            path: ['args', 0, 'n'],
            lower: {limit: 60, inclusive: false},
        });
        // two references, an equality, and a connective are not single bounds
        expect(numericBoundOf(run([R.LessThan(R.Arg(0, 'n'), R.Arg(0, 'm'))]))).toBeUndefined();
        expect(numericBoundOf(run([R.Equal(R.Arg(0, 'n'), 1)]))).toBeUndefined();
        expect(
            numericBoundOf(
                run([R.All(R.GreaterThanEqual(R.Arg(0, 'n'), 0), R.LessThanEqual(R.Arg(0, 'n'), 10))]),
            ),
        ).toBeUndefined();
    });
});

describe('the decorator weave and the observed functional path carry the same facts', () => {
    let events: ObservationEvent[];
    beforeEach(() => {
        resetRegistry();
        resetConfiguration();
        events = [];
        setObservationSink({record: e => events.push(e)});
    });
    afterEach(() => setObservationSink(null));
    const violation = (): ViolationFacts => {
        const found = events.find(e => e.kind === 'violation');
        if (!found || found.kind !== 'violation') throw new Error('no violation emitted');
        return found.violation;
    };

    it('a decorated composite parameter localizes and names the rejecting rule', () => {
        @Contract()
        class Meter {
            record(@ArrayOfParam(N.Between(0, 10)) readings: number[]): number {
                return readings.length;
            }
        }
        expect(() => new Meter().record([1, 11])).toThrow();
        const v = violation();
        expect(v).toMatchObject({constraint: 'arrayOf', path: [1], parameterIndex: 0});
        expect(v.rejectedBy).toEqual({kind: 'number', constraint: 'between', params: {min: 0, max: 10}});
        expect(numericBoundOf(v)).toEqual({
            path: ['args', 0, 1],
            lower: {limit: 0, inclusive: true},
            upper: {limit: 10, inclusive: true},
        });
    });

    it('a decorated composite return localizes too', () => {
        @Contract()
        class Meter {
            @Returns(ArrayContracts.ArrayOf(N.GreaterThanEqual(1)))
            read(): number[] {
                return [1, 0];
            }
        }
        expect(() => new Meter().read()).toThrow();
        expect(numericBoundOf(violation())).toEqual({
            path: ['result', 1],
            lower: {limit: 1, inclusive: true},
        });
    });

    it('contract() with observe emits the same bound facts the verdict carries', () => {
        const spec = {params: [ObjectContracts.Fields({n: N.Between(0, 10)})], observe: {}};
        const enforced = contract(spec, (o: {n: number}) => o.n);
        expect(() => enforced({n: 11})).toThrow();
        const emitted = violation();
        expect(emitted).toEqual(facts(contract.checked(spec, (o: {n: number}) => o.n)({n: 11})));
        expect(numericBoundOf(emitted)?.path).toEqual(['args', 0, 'n']);
    });

    it('stays value-free: the refused value is nowhere in the facts', () => {
        @Contract()
        class Meter {
            record(@ArrayOfParam(N.Between(0, 10)) readings: number[]): number {
                return readings.length;
            }
        }
        expect(() => new Meter().record([424242])).toThrow();
        expect(JSON.stringify(violation())).not.toContain('424242');
    });
});
