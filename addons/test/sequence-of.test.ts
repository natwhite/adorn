/**
 * `fuzzSequenceOf` (DEC-192) — the stateful call-sequence tester for FREE FUNCTIONS whose state is a parameter.
 *
 * These pin the things that matter: a not-enabled call is SKIPPED, not false-positived (the payoff a naive
 * tester gets wrong), with the state passed where the class path passes the receiver; a genuine multi-step
 * interaction that breaks a postcondition is FOUND and shrunk, reproducibly under a fixed seed; a throwing
 * `enabledWhen` guard is an `enabledness-guard-throw` finding; per-position generators (L23) feed the state
 * position via `start` and other positions their own arbitraries; the async twin awaits each settled value;
 * and the class `fuzzSequence` path is reused, not duplicated (same oracle, same report).
 *
 * Contract functions are declared INSIDE each test where the state shape matters, mirroring the class
 * sequence suite. `resetConfiguration()` restores the default throw-on-violation enforcement.
 */

import * as fc from 'fast-check';
import {contract, NumberContracts} from '../../index';
import {Defined} from '../../src/Contracts/value';
import {resetConfiguration} from '../../src/Core/Configuration';
import {fuzzSequenceOf, fuzzSequenceOfAsync} from './sequence-of';
import {formatSequenceReport} from './report';

beforeEach(resetConfiguration);
afterEach(resetConfiguration);

interface Stack {
    items: number[];
}
interface Counter {
    remaining: number;
}

describe('the payoff — enabledness gating skips a not-enabled call instead of false-positiving (DEC-192)', () => {
    it('drives a push/pop stack over explicit state and never pops an empty stack', () => {
        const push = contract(
            {params: [Defined(), NumberContracts.Finite()]},
            function push(stack: Stack, x: number): void {
                stack.items.push(x);
            },
        );
        // pop takes ONLY the state (arity 1, statePosition 0): no args are generated, it is gated purely by
        // enabledWhen read against the evolving state. The canary throws if it is ever run on an empty stack.
        const pop = contract(
            {
                params: [Defined()],
                enabledWhen: [
                    {predicate: (self: Stack) => self.items.length > 0, description: 'stack is non-empty'},
                ],
                ensures: [
                    {predicate: (result: number) => typeof result === 'number', description: 'pops a number'},
                ],
            },
            function pop(stack: Stack): number {
                const v = stack.items.pop();
                if (v === undefined) throw new Error('pop on empty — enabledness gating failed');
                return v;
            },
        );

        const result = fuzzSequenceOf([push, pop], {
            start: (): Stack => ({items: []}),
            statePosition: 0,
            numRuns: 200,
            maxSteps: 12,
        });

        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        expect(result.finding).toBeUndefined();
        expect(result.commands.map(c => c.method).sort()).toEqual(['pop', 'push']);
        expect(result.commands.find(c => c.method === 'pop')!.enabledness).toBe(true);
    });
});

describe('finding — a genuine multi-step interaction that breaks a postcondition is found and shrunk (DEC-192)', () => {
    it('finds a sequence of takes that drives the state negative (needs ≥3 steps) and reproduces under the seed', () => {
        const take = contract(
            {
                params: [Defined(), NumberContracts.Between(1, 3)],
                ensures: [
                    {
                        predicate: (_result: unknown, counter: Counter) => counter.remaining >= 0,
                        description: 'remaining stays non-negative',
                    },
                ],
            },
            function take(counter: Counter, n: number): void {
                counter.remaining -= n;
            },
        );

        const result = fuzzSequenceOf([take], {
            start: (): Counter => ({remaining: 8}),
            statePosition: 0,
            numRuns: 300,
            maxSteps: 15,
            seed: 4,
        });

        expect(result.declined).toBe(false);
        expect(result.passed).toBe(false);
        expect(result.finding).toBeDefined();
        expect(result.finding!.type).toBe('postcondition-violation');
        // No single take from 8 can go negative (max step 3), so the counterexample is a real multi-step sequence.
        expect(result.finding!.steps.length).toBeGreaterThanOrEqual(3);
        expect(result.finding!.steps.every(s => s.method === 'take')).toBe(true);
        expect(typeof result.finding!.seed).toBe('number');

        // Re-running with the reported seed reproduces the finding (deterministic, replayable).
        const replay = fuzzSequenceOf([take], {
            start: (): Counter => ({remaining: 8}),
            numRuns: 300,
            maxSteps: 15,
            seed: result.finding!.seed,
        });
        expect(replay.passed).toBe(false);
        expect(replay.finding!.type).toBe('postcondition-violation');

        // The shared report machinery renders the Of result too (reuse, not a second reporter).
        expect(formatSequenceReport(result)).toContain('stateful-sequence');
    });
});

describe('finding — a throwing enabledWhen guard is a defect, not a skip or an unexpected-throw (DEC-192)', () => {
    it('classifies a guard that throws as enabledness-guard-throw', () => {
        interface Fragile {
            inner: {ready: boolean} | null;
        }
        const act = contract(
            {
                params: [Defined()],
                enabledWhen: [
                    {predicate: (self: Fragile) => self.inner!.ready, description: 'inner is ready'},
                ],
            },
            function act(self: Fragile): void {
                self.inner = null; // the NEXT act's guard dereferences null → the guard throws
            },
        );

        const result = fuzzSequenceOf([act], {
            start: (): Fragile => ({inner: {ready: true}}),
            numRuns: 200,
            maxSteps: 10,
        });

        expect(result.declined).toBe(false);
        expect(result.passed).toBe(false);
        expect(result.finding!.type).toBe('enabledness-guard-throw');
    });
});

describe('per-position generators — the state position is fed `start`, others their own generators (L23, DEC-192)', () => {
    interface Store {
        seen: string[];
    }
    const record = contract(
        {
            params: [Defined(), Defined()],
            ensures: [
                {
                    predicate: (_result: unknown, _store: Store, tag: unknown) =>
                        tag === 'x' || tag === 'y' || tag === 'z',
                    description: 'tag is one of x/y/z',
                },
            ],
        },
        function record(store: Store, tag: string): void {
            store.seen.push(tag);
        },
    );

    it('a caller arbitrary reaches its non-state position (reported `given`) and the run passes', () => {
        const result = fuzzSequenceOf(
            [{fn: record, arbitraries: [undefined, fc.constantFrom('x', 'y', 'z')]}],
            {
                start: (): Store => ({seen: []}),
                statePosition: 0,
                numRuns: 80,
                maxSteps: 8,
            },
        );

        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        const cmd = result.commands[0];
        // The non-state position (index 1) is reported `given`; the state position (0) is not generated at all.
        expect(cmd.coverage.map(c => c.index)).toEqual([1]);
        expect(cmd.coverage[0].strategy).toBe('given');
    });

    it('control: without the caller arbitrary, the Defined() position gap-fills and breaks the tag postcondition', () => {
        const result = fuzzSequenceOf([record], {
            start: (): Store => ({seen: []}),
            statePosition: 0,
            numRuns: 80,
            maxSteps: 8,
        });

        // The default gapFill (fc.anything(), undefined excluded) produces values other than x/y/z, so the
        // postcondition breaks — proving the per-position override, not the default, is what drove the pass above.
        expect(result.passed).toBe(false);
        expect(result.finding!.type).toBe('postcondition-violation');
    });
});

describe('async twin + declines (DEC-192)', () => {
    const asyncTake = contract(
        {
            params: [Defined(), NumberContracts.Between(1, 3)],
            ensures: [
                {
                    predicate: (_result: unknown, counter: Counter) => counter.remaining >= 0,
                    description: 'remaining stays non-negative',
                },
            ],
        },
        async function asyncTake(counter: Counter, n: number): Promise<void> {
            counter.remaining -= n;
        },
    );

    it('fuzzSequenceOfAsync awaits each settled value and finds the multi-step break', async () => {
        const result = await fuzzSequenceOfAsync([asyncTake], {
            start: (): Counter => ({remaining: 8}),
            numRuns: 300,
            maxSteps: 15,
            seed: 9,
        });
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(false);
        expect(result.finding!.type).toBe('postcondition-violation');
    });

    it('fuzzSequenceOf (sync) declines an async command, pointing at fuzzSequenceOfAsync', () => {
        const result = fuzzSequenceOf([asyncTake], {start: (): Counter => ({remaining: 8}), numRuns: 20});
        expect(result.declined).toBe(true);
        expect(result.reason).toMatch(/fuzzSequenceOfAsync/);
    });

    it('declines a command that is not a contract() function, naming why', () => {
        const plain = (store: Counter, n: number): void => {
            store.remaining -= n;
        };
        const result = fuzzSequenceOf([plain], {start: (): Counter => ({remaining: 8}), numRuns: 20});
        expect(result.declined).toBe(true);
        expect(result.reason).toMatch(/not a contract\(\) function/);
    });
});
