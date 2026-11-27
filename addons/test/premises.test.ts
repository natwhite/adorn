/**
 * Implication premise counts (DEC-108, Axiform handoff C2).
 *
 * `Implies(p, q)` holds whenever `p` does not, so a run whose inputs never make `p` true checks nothing about
 * `q` and used to report clean with no hint of it. These pin that the oracle now counts, per implication, on how
 * many cases its premise held, warns when that is 0, and lists closures as not counted rather than guessing.
 * Classes are declared inside each test (SMELL-18).
 */

import {contract, NumberContracts} from '../../index';
import {Contract} from '../../src/Adapters/legacy/ContractInstaller';
import {Ensures} from '../../src/MethodDecorators/Ensures';
import {Requires} from '../../src/MethodDecorators/Requires';
import {EnabledWhen} from '../../src/MethodDecorators/EnabledWhen';
import {Between} from '../../src/ParameterDecorators/Constraints';
import {
    All,
    Any,
    Arg,
    GreaterThan,
    GreaterThanEqual,
    Implies,
    LessThan,
    Not,
    Result,
    Satisfies,
} from '../../src/Contracts/relation';
import {resetConfiguration} from '../../src/Core/Configuration';
import {fuzzFunction, fuzzFunctionAsync, fuzzMethod} from './oracle';
import {fuzzSequence} from './sequence';
import {formatFuzzReport, formatSequenceReport} from './report';

beforeEach(resetConfiguration);

describe('premise counts (DEC-108)', () => {
    it('reports an implication whose premise the inputs can never reach, instead of a bare clean', () => {
        // The verified false-clean from the Axiform evaluation: args[0] is generated in [0, 100], so the premise
        // args[0] > 1000 never holds and the consequent is never checked.
        const scale = contract(
            {
                params: [NumberContracts.Between(0, 100)],
                ensures: [Implies(GreaterThan(Arg(0), 1000), GreaterThan(Result(), 0))],
            },
            function scale(n: number): number {
                return -n; // would break the consequent, if the premise ever held
            },
        );

        const result = fuzzFunction(scale, {numRuns: 100, seed: 1});

        expect(result.passed).toBe(true);
        expect(result.premises).toEqual([
            {
                band: 'ensures',
                clause: 'if args[0] > 1000 then result > 0',
                premise: 'args[0] > 1000',
                held: 0,
                evaluated: 100,
            },
        ]);
        expect(result.warnings.join('\n')).toMatch(/premise "args\[0\] > 1000" held on 0 of 100 cases/);
        const report = formatFuzzReport(result);
        expect(report).toMatch(/\[ensures\] "args\[0\] > 1000" held on 0 of 100 — NEVER EXERCISED/);
    });

    it('counts a precondition premise on {args}, over exactly the cases run', () => {
        @Contract()
        class Pair {
            @Requires(Implies(GreaterThan(Arg(0), 50), LessThan(Arg(1), 50)))
            sum(@Between(0, 100) a: number, @Between(0, 100) b: number): number {
                return a + b;
            }
        }

        const result = fuzzMethod({
            target: Pair,
            method: 'sum',
            subject: () => new Pair(),
            numRuns: 200,
            seed: 3,
        });

        expect(result.passed).toBe(true);
        const [count] = result.premises!;
        expect(count.band).toBe('requires');
        expect(count.evaluated).toBe(200);
        expect(count.held).toBeGreaterThan(0);
        expect(count.held).toBeLessThan(200);
        expect(result.warnings.join('\n')).not.toMatch(/never exercised/);
    });

    it('finds an implication nested in a connective, and counts ensures only in postcondition mode', () => {
        const clamp = contract(
            {
                params: [NumberContracts.Between(-10, 10)],
                ensures: [
                    All(
                        GreaterThanEqual(Result(), 0),
                        Implies(GreaterThan(Arg(0), 0), GreaterThan(Result(), 0)),
                    ),
                ],
            },
            function clamp(n: number): number {
                return Math.max(0, n);
            },
        );

        const checked = fuzzFunction(clamp, {numRuns: 100, seed: 5});
        expect(checked.premises).toHaveLength(1);
        expect(checked.premises![0].premise).toBe('args[0] > 0');
        expect(checked.premises![0].clause).toBe('result >= 0 and (if args[0] > 0 then result > 0)');
        expect(checked.premises![0].held).toBeGreaterThan(0);

        // Forced weak-invariant: the postcondition band is not checked, so its implications are not counted.
        const weak = fuzzFunction(clamp, {numRuns: 50, seed: 5, oracle: 'weak-invariant'});
        expect(weak.premises).toEqual([]);
    });

    const q = () => Satisfies(Arg(0), NumberContracts.Finite());

    it('counts a nested implication only where its enclosing premise held (REVIEW-040 F5)', () => {
        // The outer premise never holds on [0, 10], so the inner implication is never reached.
        const nested = contract(
            {
                params: [NumberContracts.Between(0, 10)],
                requires: [Implies(GreaterThan(Arg(0), 100), Implies(GreaterThanEqual(Arg(0), 0), q()))],
            },
            function nested(x: number) {
                return x;
            },
        );
        const result = fuzzFunction(nested, {numRuns: 50, seed: 1});
        expect(result.premises!.map(c => [c.premise, c.held, c.evaluated])).toEqual([
            ['args[0] > 100', 0, 50],
            ['args[0] >= 0', 0, 0],
        ]);
        expect(result.warnings.join('\n')).toMatch(/premise "args\[0\] >= 0" was never reached/);
        expect(formatFuzzReport(result)).toMatch(/"args\[0\] >= 0" never reached — NEVER EXERCISED/);
    });

    it('counts an implication under Any only when the earlier disjuncts failed', () => {
        const either = contract(
            {
                params: [NumberContracts.Between(0, 10)],
                requires: [Any(GreaterThanEqual(Arg(0), 5), Implies(GreaterThanEqual(Arg(0), 0), q()))],
            },
            function either(x: number) {
                return x;
            },
        );
        const any = fuzzFunction(either, {numRuns: 80, seed: 2});
        const low = any.premises![0];
        expect(low.evaluated).toBeGreaterThan(0);
        expect(low.evaluated).toBeLessThan(80);
        expect(low.held).toBe(low.evaluated);
    });

    it('counts an implication under Not as reached, and marks its consequent as checked negated', () => {
        const negated = contract(
            {
                params: [NumberContracts.Between(0, 10)],
                requires: [Not(Implies(GreaterThanEqual(Arg(0), 0), LessThan(Arg(0), 0)))],
            },
            function negated(x: number) {
                return x;
            },
        );
        const not = fuzzFunction(negated, {numRuns: 20, seed: 3});
        expect(not.premises![0]).toMatchObject({held: 20, evaluated: 20, negated: true});
        expect(formatFuzzReport(not)).toMatch(/under not: its consequent is checked negated/);
    });

    it('does not count an ensures clause after the first one that failed on the case', () => {
        const wrong = contract(
            {
                params: [NumberContracts.Between(0, 10)],
                ensures: [
                    LessThan(Result(), 0),
                    Implies(GreaterThanEqual(Arg(0), 0), GreaterThan(Result(), 0)),
                ],
            },
            function wrong(x: number) {
                return x; // fails the first postcondition on every case
            },
        );
        const result = fuzzFunction(wrong, {numRuns: 20, seed: 4});
        expect(result.passed).toBe(false);
        expect(result.premises![0]).toMatchObject({held: 0, evaluated: 0});
    });

    it('lists a closure as not counted, and never guesses its premises', () => {
        @Contract()
        class Range {
            @Requires((lo: number, hi: number) => lo <= hi, 'lo is at most hi')
            width(@Between(0, 10) lo: number, @Between(0, 10) hi: number): number {
                return hi - lo;
            }
        }

        const result = fuzzMethod({target: Range, method: 'width', subject: () => new Range(), numRuns: 50});

        expect(result.premises).toEqual([]);
        expect(result.premisesNotCounted).toEqual(['requires: lo is at most hi']);
        expect(formatFuzzReport(result)).toMatch(/not counted \(opaque clause\): requires: lo is at most hi/);
    });

    it('stops counting at the first failing case, so shrinking is not counted', () => {
        const half = contract(
            {
                params: [NumberContracts.Between(0, 100)],
                ensures: [Implies(GreaterThan(Arg(0), 10), LessThan(Result(), Arg(0)))],
            },
            function half(n: number): number {
                return n > 60 ? n : n / 2; // wrong above 60
            },
        );

        const result = fuzzFunction(half, {numRuns: 500, seed: 9});

        expect(result.passed).toBe(false);
        expect(result.premises![0].evaluated).toBe(result.numRuns);
    });

    it('counts the async twin on the settled value', async () => {
        const later = contract(
            {
                params: [NumberContracts.Between(0, 100)],
                ensures: [Implies(GreaterThan(Arg(0), 1000), GreaterThan(Result(), 0))],
            },
            async function later(n: number): Promise<number> {
                return n;
            },
        );

        const result = await fuzzFunctionAsync(later, {numRuns: 40, seed: 2});

        expect(result.premises![0]).toMatchObject({held: 0, evaluated: 40});
    });

    it('counts premises per command in a call sequence, over enabled executions', () => {
        @Contract()
        class Counter {
            n = 0;
            @Ensures(Implies(GreaterThan(Arg(0), 1000), GreaterThan(Result(), 1000)))
            add(@Between(0, 5) k: number): number {
                this.n += k;
                return this.n;
            }
            @EnabledWhen((self: Counter) => self.n > 0)
            reset(): void {
                this.n = 0;
            }
        }

        const result = fuzzSequence(Counter, {subject: () => new Counter(), numRuns: 30, seed: 4});

        expect(result.passed).toBe(true);
        const add = result.commands.find(c => c.method === 'add')!;
        expect(add.premises).toHaveLength(1);
        expect(add.premises[0].held).toBe(0);
        expect(add.premises[0].evaluated).toBeGreaterThan(0);
        expect(result.warnings.join('\n')).toMatch(/add: implication in ensures/);
        expect(formatSequenceReport(result)).toMatch(/"args\[0\] > 1000" held on 0 of \d+ — NEVER EXERCISED/);
    });
});
