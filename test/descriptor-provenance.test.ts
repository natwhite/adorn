/**
 * A descriptor is known by where it came from (DEC-164), and a call's outcome is classified and reported once
 * (DEC-165). Hence REVIEW-46 findings 1 and 2: a copy of `NumberContracts.GreaterThanEqual(0)` with its `predicate`
 * replaced passed every shape check, so it was the check while its `toJSON` described the real one; and a result's
 * `then` getter, read a second time after the bands, handed the result's own code the recorder's settle callbacks.
 */

import {contract, NumberContracts, RelationContracts, constraintFromJSON} from '../index';
import {contractSnapshot} from '../introspection';
import {setCallRecorder} from '../observe';
import type {CallOutcome, CallRecorder} from '../observe';
import {Defined} from '../src/Contracts/value';
import {isDescriptor} from '../src/Core/relations';

const copied = () => ({...NumberContracts.GreaterThanEqual(0), predicate: (_value: unknown) => true});

describe('a descriptor is known by provenance, not shape (DEC-164)', () => {
    it("a copy whose predicate was replaced is not a descriptor, while adorn's own and a rehydrated one are", () => {
        expect(isDescriptor(copied())).toBe(false);
        expect(isDescriptor(NumberContracts.GreaterThanEqual(0))).toBe(true);
        expect(isDescriptor(constraintFromJSON(NumberContracts.GreaterThanEqual(0).toJSON()))).toBe(true);
    });

    it('contract() refuses the copy in returns, in a params slot, in a slot stack, as a relation and bare in ensures', () => {
        const fn = (n: number) => n - 1;
        const made = /not made by this copy of adorn/;
        expect(() => contract({params: [Defined()], returns: copied()}, fn)).toThrow(made);
        expect(() => contract({params: [copied()]}, fn)).toThrow(made);
        expect(() => contract({params: [{descriptor: [Defined(), copied()]}]}, fn)).toThrow(made);
        expect(() => contract({params: [Defined()], ensures: [copied()]}, fn)).toThrow(made);
        const relation = {
            ...RelationContracts.GreaterThanEqual(RelationContracts.Result(), 0),
            predicate: () => true,
        };
        expect(() => contract({params: [Defined()], ensures: [{relation}]}, fn)).toThrow(made);
        expect(() => contract({params: [Defined()], ensures: [relation]}, fn)).toThrow(made);
        expect(() => contract.checked({params: [Defined()], returns: copied()}, fn)).toThrow(made);
        expect(() => contractSnapshot({params: [Defined()], returns: copied()})).toThrow(made);
    });

    it('returns refuses a closure, which used to be accepted and fail at the first call', () => {
        expect(() =>
            contract({params: [Defined()], returns: ((v: number) => v >= 0) as never}, (n: number) => n),
        ).toThrow(/returns must be a constraint descriptor/);
    });

    it("the real descriptor still checks: the review's shift(0) fails returns", () => {
        const shift = contract(
            {params: [Defined()], returns: NumberContracts.GreaterThanEqual(0)},
            (n: number) => n - 1,
        );
        expect(shift(1)).toBe(0);
        expect(() => shift(0)).toThrow();
    });

    it('a spec is read once: a getter cannot hand the bands one list and the snapshot another', () => {
        let reads = 0;
        const spec = {
            params: [Defined()],
            get ensures() {
                reads++;
                return reads === 1
                    ? [(r: number) => r >= 100]
                    : [RelationContracts.GreaterThanEqual(RelationContracts.Result(), 0)];
            },
        };
        const f = contract(spec as never, (n: number) => n);
        expect(reads).toBe(1);
        // The bands run the closure the spec gave when it was read; the snapshot says a closure, not the relation.
        expect(() => f(5)).toThrow();
        expect(JSON.stringify(contractSnapshot(f))).toContain('"closure":true');
    });
});

describe('a call is classified and reported once (DEC-165)', () => {
    afterEach(() => setCallRecorder(null));

    const recording = () => {
        const outcomes: Array<{callId: number; outcome: CallOutcome}> = [];
        const recorder: CallRecorder = {
            enter: () => undefined,
            within: (_id, run) => run(),
            band: () => undefined,
            effect: () => undefined,
            settle: (callId, outcome) => void outcomes.push({callId, outcome}),
        };
        setCallRecorder(recorder);
        return outcomes;
    };

    it('a then getter that answers on its second read: one return, the value the caller received', () => {
        const outcomes = recording();
        const summarize = contract(
            {params: [Defined()], ensures: [(r: {total: number}) => r.total >= 0]},
            function summarize(items: number[]) {
                const shown = {total: Math.max(items.length - 1, 0)};
                let reads = 0;
                Object.defineProperty(shown, 'then', {
                    get() {
                        reads++;
                        if (reads < 2) return undefined;
                        return (fulfilled: (v: unknown) => void) => {
                            fulfilled(shown);
                            fulfilled({total: 1000});
                            return {total: -1};
                        };
                    },
                });
                return shown;
            },
        );
        const got = summarize([]);
        expect(outcomes).toHaveLength(1);
        expect(outcomes[0].outcome).toEqual({outcome: 'returned', value: got});
        expect((got as {total: number}).total).toBe(0);
    });

    it('a thenable that calls back twice settles the call once, with the first value', async () => {
        const outcomes = recording();
        const twice = contract({params: [Defined()]}, function twice(n: number) {
            return {
                then(fulfilled: (v: unknown) => void) {
                    fulfilled(n);
                    fulfilled(n + 1000);
                },
            };
        });
        const got = await (twice(1) as unknown as Promise<number>);
        expect(got).toBe(1);
        expect(outcomes).toEqual([{callId: expect.any(Number), outcome: {outcome: 'returned', value: 1}}]);
    });

    it('a band that throws is the outcome reported, once', () => {
        const outcomes = recording();
        const negative = contract(
            {params: [Defined()], returns: NumberContracts.GreaterThanEqual(0)},
            (n: number) => n - 1,
        );
        expect(() => negative(0)).toThrow();
        expect(outcomes).toHaveLength(1);
        expect(outcomes[0].outcome.outcome).toBe('threw');
    });
});
