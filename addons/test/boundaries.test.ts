/**
 * Relation literals as boundary candidates (DEC-110, Axiform handoff C1).
 *
 * A relation's literals (`LessThan(Arg(0), 500)` gives 499, 500, 501) are mixed into the argument arbitraries,
 * and every candidate still passes the position's descriptors and the precondition filter, so generation stays
 * sound. DEC-108's premise counts are the measure: a premise that names a literal is now reached.
 * Classes are declared inside each test (SMELL-18).
 */

import * as fc from 'fast-check';
import {contract, NumberContracts, ObjectContracts} from '../../index';
import {Contract} from '../../src/Adapters/legacy/ContractInstaller';
import {Requires} from '../../src/MethodDecorators/Requires';
import {Between} from '../../src/ParameterDecorators/Constraints';
import {Arg, Equal, GreaterThanEqual, Implies, LessThan, Result} from '../../src/Contracts/relation';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {relationalPrecondition} from '../../src/Core/relations';
import {arbitraryForParameter} from './arbitraries';
import {planBoundaries} from './boundaries';
import {fuzzFunction, fuzzMethod} from './oracle';
import {formatFuzzReport} from './report';

beforeEach(resetConfiguration);

describe('boundary candidates from relation literals (DEC-110)', () => {
    it('reaches a premise the plain arbitrary practically never hits', () => {
        // The plain generator for Between(0, 100000) draws reals: exactly 777 essentially never comes up.
        const plain = fc.sample(arbitraryForParameter([NumberContracts.Between(0, 100000)], 0).arbitrary!, {
            numRuns: 1000,
            seed: 7,
        });
        expect(plain.filter(v => v === 777)).toHaveLength(0);

        const lookup = contract(
            {
                params: [NumberContracts.Between(0, 100000)],
                ensures: [Implies(Equal(Arg(0), 777), Equal(Result(), 'jackpot'))],
            },
            function lookup(n: number): string {
                return n === 777 ? 'jackpot' : 'miss';
            },
        );

        const result = fuzzFunction(lookup, {numRuns: 200, seed: 7});

        expect(result.passed).toBe(true);
        expect(result.boundaryCandidates).toEqual([{index: 0, path: [], values: [776, 777, 778]}]);
        expect(result.premises![0].held).toBeGreaterThan(0);
        expect(result.warnings.join('\n')).not.toMatch(/never exercised/);
    });

    it('finds a bug that sits exactly on the literal', () => {
        const fee = contract(
            {
                params: [NumberContracts.Between(0, 100000)],
                ensures: [Implies(GreaterThanEqual(Arg(0), 500), Equal(Result(), 5))],
            },
            function fee(amount: number): number {
                return amount > 500 ? 5 : 0; // off by one: 500 itself should pay the fee
            },
        );

        const result = fuzzFunction(fee, {numRuns: 300, seed: 8});

        expect(result.passed).toBe(false);
        expect(result.finding!.type).toBe('postcondition-violation');
        expect(result.finding!.counterexample).toEqual([500]);
    });

    it('reads a string literal, so an Equal(mode) premise is exercised', () => {
        const run = contract(
            {
                params: [Defined()],
                ensures: [Implies(Equal(Arg(0), 'strict'), Equal(Result(), true))],
            },
            function run(mode: unknown): boolean {
                return mode === 'strict';
            },
        );

        const result = fuzzFunction(run, {numRuns: 200, seed: 9, gapFill: fc.string()});

        expect(result.boundaryCandidates).toEqual([{index: 0, path: [], values: ['strict']}]);
        expect(result.premises![0].held).toBeGreaterThan(0);
    });

    it('stays sound: candidates outside the descriptors or the precondition never reach the body', () => {
        const seen: number[] = [];
        @Contract()
        class Limit {
            @Requires(LessThan(Arg(0), 500))
            take(@Between(0, 1000) n: number): number {
                seen.push(n);
                if (n >= 500) throw new Error('reached the body with a value the precondition refuses');
                return n;
            }
            @Requires(LessThan(Arg(0), 5000))
            small(@Between(0, 100) n: number): number {
                return n;
            }
        }

        const take = fuzzMethod({
            target: Limit,
            method: 'take',
            subject: () => new Limit(),
            numRuns: 300,
            seed: 10,
        });
        expect(take.passed).toBe(true);
        expect(take.boundaryCandidates).toEqual([{index: 0, path: [], values: [499, 500, 501]}]);
        expect(seen).toContain(499);

        // 4999, 5000 and 5001 all fail Between(0, 100), so no candidate is planned for that position.
        const small = fuzzMethod({target: Limit, method: 'small', subject: () => new Limit(), numRuns: 20});
        expect(small.boundaryCandidates).toEqual([]);
    });

    it('substitutes a candidate at a path into an argument, keeping only values the descriptor accepts', () => {
        const ship = contract(
            {
                // 778 is a candidate, but Between(0, 777.5) refuses it, so it must never be substituted.
                params: [ObjectContracts.Fields({weight: NumberContracts.Between(0, 777.5)})],
                ensures: [Implies(Equal(Arg(0, 'weight'), 777), Equal(Result(), 'freight'))],
            },
            function ship(parcel: {weight: number}): string {
                if (parcel.weight > 777.5) throw new Error('a substituted value broke the field descriptor');
                return parcel.weight === 777 ? 'freight' : 'post';
            },
        );

        const result = fuzzFunction(ship, {numRuns: 200, seed: 11});

        expect(result.passed).toBe(true);
        expect(result.boundaryCandidates).toEqual([{index: 0, path: ['weight'], values: [776, 777, 778]}]);
        expect(result.premises![0].held).toBeGreaterThan(0);
        expect(formatFuzzReport(result)).toMatch(
            /boundary candidates from relational clauses .*\[0\]\.weight 3 value/,
        );
    });

    it('straddles a non-integer literal with its adjacent doubles, and a string ordering with its neighbours', () => {
        const pres = [
            relationalPrecondition(LessThan(Arg(0), 0.5)),
            relationalPrecondition(LessThan(Arg(1), 'm')),
        ];

        const plans = planBoundaries(pres, [], [[], []]);

        expect(plans.map(p => p.values)).toEqual([
            [0.49999999999999994, 0.5, 0.5000000000000001],
            ['', 'm', 'm\u0000'],
        ]);
    });
});
