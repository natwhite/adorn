/**
 * A reified relational postcondition (DEC-098) is a fuzz oracle like any other: it lives in the postcondition
 * band with a predicate derived from the relation, so the fuzzer checks exactly what enforcement checks.
 * Classes are declared inside each test (SMELL-18).
 */

import {Contract} from '../../src/Adapters/legacy/ContractInstaller';
import {Ensures} from '../../src/MethodDecorators/Ensures';
import {Requires} from '../../src/MethodDecorators/Requires';
import {Between} from '../../src/ParameterDecorators/Constraints';
import {Arg, LessThan, LessThanEqual, Result, All, GreaterThanEqual} from '../../src/Contracts/relation';
import {resetConfiguration} from '../../src/Core/Configuration';
import {fuzzClass, fuzzMethod} from './oracle';

beforeEach(resetConfiguration);

describe('relational postconditions as the fuzz oracle', () => {
    it('finds the input that breaks result <= args[0], and names the clause', () => {
        @Contract()
        class Clamp {
            @Ensures(All(LessThanEqual(Result(), Arg(0)), GreaterThanEqual(Result(), 0)))
            floor(@Between(-50, 50) n: number): number {
                return Math.max(0, n) + (n === 7 ? 1 : 0); // wrong at 7, and above n for negatives
            }
        }

        const result = fuzzMethod({target: Clamp, method: 'floor', subject: () => new Clamp(), numRuns: 500});

        expect(result.oracle).toBe('postcondition');
        expect(result.passed).toBe(false);
        expect(result.finding!.type).toBe('postcondition-violation');
        expect(result.finding!.postconditionDescription).toBe('result <= args[0] and result >= 0');
    });

    it('filters generated inputs through a relational precondition', () => {
        @Contract()
        class Range {
            @Requires(LessThanEqual(Arg(0), Arg(1)))
            @Ensures(All(GreaterThanEqual(Result(), Arg(0)), LessThanEqual(Result(), Arg(1))))
            mid(@Between(0, 20) lo: number, @Between(0, 20) hi: number): number {
                return (lo + hi) / 2;
            }
        }

        const result = fuzzMethod({target: Range, method: 'mid', subject: () => new Range(), numRuns: 300});

        expect(result.passed).toBe(true);
    });

    it('fuzzes a relation-only method over its typed parameters (REVIEW-098 finding 4, DEC-119)', () => {
        // A relation gives its method a registry entry, so fuzzClass now visits a method a closure left out. Every
        // parameter is typed (DEC-119), so its arity is the typed positions and the relation filters the tuples.
        @Contract()
        class Rel {
            @Requires(LessThan(Arg(0), Arg(1)))
            span(@Between(-100, 100) start: number, @Between(-100, 100) end: number): number {
                return end - start;
            }
        }

        const span = fuzzClass(Rel, {subject: () => new Rel(), numRuns: 50}).find(r => r.method === 'span');

        expect(span?.declined).toBe(false);
        expect(span?.passed).toBe(true);
    });

    it('fuzzes an @Ensures-only relation method over its typed parameter, never with zero arguments', () => {
        // RELEASE-REVIEW finding 2: the decline checked preconditions only, so this method was fuzzed with `[]`,
        // `Math.abs(undefined)` is NaN, and the run blamed the callee with counterexample [].
        @Contract()
        class Reified {
            @Ensures(GreaterThanEqual(Result(), 0))
            abs(@Between(-100, 100) a: number): number {
                return Math.abs(a);
            }
        }

        const abs = fuzzClass(Reified, {subject: () => new Reified(), numRuns: 50}).find(
            r => r.method === 'abs',
        );

        // Typed (DEC-119), so it is fuzzed over real arguments and never with `[]`.
        expect(abs?.declined).toBe(false);
        expect(abs?.finding).toBeUndefined();
        expect(abs?.passed).toBe(true);
    });
});
