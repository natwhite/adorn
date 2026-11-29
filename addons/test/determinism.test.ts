/**
 * The opt-in determinism oracle (DEC-109, Axiform handoff F1).
 *
 * With `determinism: true` each case the contract oracle passes is run again on a deep clone of its arguments
 * (a fresh subject for a method) and the results are compared structurally. A difference is a
 * `nondeterministic-result` finding, never a contract finding. Classes are declared inside each test (SMELL-18).
 */

import * as fc from 'fast-check';
import {contract, NumberContracts} from '../../index';
import {Contract} from '../../src/Adapters/legacy/ContractInstaller';
import {Ensures} from '../../src/MethodDecorators/Ensures';
import {Between} from '../../src/ParameterDecorators/Constraints';
import {resetConfiguration} from '../../src/Core/Configuration';
import {Defined} from '../../src/Contracts/value';
import {fuzzFunction, fuzzFunctionAsync, fuzzMethod} from './oracle';
import {formatFuzzReport} from './report';

beforeEach(resetConfiguration);

describe('determinism oracle (DEC-109)', () => {
    it('finds a body that depends on shared state, only when opted in', () => {
        let calls = 0;
        const stamp = contract(
            {params: [NumberContracts.Between(0, 100)], returns: NumberContracts.GreaterThanEqual(0)},
            function stamp(n: number): number {
                calls++;
                return n + (calls % 2); // the contract holds; the answer depends on call history
            },
        );

        const plain = fuzzFunction(stamp, {numRuns: 50, seed: 1});
        expect(plain.passed).toBe(true);
        expect(plain.determinism).toBeUndefined();

        const checked = fuzzFunction(stamp, {numRuns: 50, seed: 1, determinism: true});
        expect(checked.passed).toBe(false);
        expect(checked.finding!.type).toBe('nondeterministic-result');
        expect(checked.finding!.message).toMatch(/not a contract violation/);
        expect(formatFuzzReport(checked)).toMatch(/FOUND \(nondeterministic-result\)/);
    });

    it('passes a pure function and says how many cases it compared', () => {
        const double = contract({params: [NumberContracts.Between(-50, 50)]}, function double(n: number) {
            return {value: n * 2, parts: [n, n]};
        });

        const result = fuzzFunction(double, {numRuns: 60, seed: 2, determinism: true});

        expect(result.passed).toBe(true);
        expect(result.determinism).toEqual({compared: 60, notComparable: 0, notCloneable: 0});
        expect(formatFuzzReport(result)).toMatch(
            /determinism \(opt-in, second run on a deep clone\): 60 case/,
        );
    });

    it('clones the arguments before the first run, so a body that mutates them is still deterministic', () => {
        const push = contract(
            {params: [NumberContracts.Between(0, 10), Defined()]},
            function push(n: number, into: unknown[]): number {
                into.push(n);
                return into.length;
            },
        );

        const result = fuzzFunction(push, {
            numRuns: 40,
            seed: 3,
            determinism: true,
            gapFill: fc.array(fc.integer(), {maxLength: 4}),
        });

        expect(result.passed).toBe(true);
        expect(result.determinism!.compared).toBe(40);
    });

    it('gives a method a fresh subject, and finds shared static state', () => {
        @Contract()
        class Tally {
            static total = 0;
            own = 0;
            @Ensures((r: number) => r >= 0)
            bump(@Between(0, 5) k: number): number {
                this.own += k;
                return this.own; // fresh subject: the same every time
            }
            @Ensures((r: number) => r >= 0)
            bumpShared(@Between(1, 5) k: number): number {
                Tally.total += k;
                return Tally.total; // static state: grows across runs
            }
        }

        const own = fuzzMethod({
            target: Tally,
            method: 'bump',
            subject: () => new Tally(),
            numRuns: 40,
            determinism: true,
        });
        expect(own.passed).toBe(true);

        const shared = fuzzMethod({
            target: Tally,
            method: 'bumpShared',
            subject: () => new Tally(),
            numRuns: 40,
            determinism: true,
        });
        expect(shared.passed).toBe(false);
        expect(shared.finding!.type).toBe('nondeterministic-result');
    });

    it('reports a contract finding first, never masked by a determinism one', () => {
        const wrong = contract(
            {params: [NumberContracts.Between(1, 100)], returns: NumberContracts.LessThan(0)},
            function wrong(n: number): number {
                return n + Math.random(); // breaks the contract AND is nondeterministic
            },
        );

        const result = fuzzFunction(wrong, {numRuns: 30, seed: 4, determinism: true});

        expect(result.finding!.type).toBe('postcondition-violation');
    });

    it('counts results it cannot compare by value, and warns when it compared nothing', () => {
        class Box {
            constructor(readonly n: number) {}
        }
        const box = contract({params: [NumberContracts.Between(0, 9)]}, function box(n: number) {
            return new Box(n); // a class instance compares by identity, so two runs cannot be compared by value
        });

        const result = fuzzFunction(box, {numRuns: 25, seed: 5, determinism: true});

        expect(result.passed).toBe(true);
        expect(result.determinism).toEqual({compared: 0, notComparable: 25, notCloneable: 0});
        expect(result.warnings.join('\n')).toMatch(/determinism check established nothing/);
    });

    it('does not run twice on arguments that are not plain data', () => {
        const size = contract({params: [Defined()]}, function size(m: Map<unknown, unknown>) {
            return m.size;
        });

        const result = fuzzFunction(size, {numRuns: 20, determinism: true, gapFill: fc.constant(new Map())});

        expect(result.determinism).toEqual({compared: 0, notComparable: 0, notCloneable: 20});
    });

    it('reports a determinism failure as nondeterministic-result even when the classifying re-run agrees', () => {
        // Different only on every third call: the shrunk case's re-run (two calls) usually agrees, which used to
        // be reported as an unexpected-throw "did not reproduce" (REVIEW-040 F4).
        let calls = 0;
        const sometimes = contract({params: [NumberContracts.Between(0, 10)]}, function sometimes(x: number) {
            return ++calls % 3 === 0 ? -1 : x;
        });

        for (let seed = 1; seed <= 20; seed++) {
            calls = 0;
            const result = fuzzFunction(sometimes, {numRuns: 50, seed, determinism: true});
            expect(result.finding!.type).toBe('nondeterministic-result');
        }
        calls = 0;
        const one = fuzzFunction(sometimes, {numRuns: 50, seed: 1, determinism: true});
        expect(one.finding!.message).toMatch(/structurally different results/);
        expect(one.finding!.message).toMatch(/did not reproduce when the shrunk case was re-run/);
    });

    it('does not run twice on arguments a clone would change: symbol keys, accessors, Date subclasses', () => {
        const id = contract({params: [Defined()]}, function id(v: unknown) {
            return typeof v;
        });
        class Stamp extends Date {}
        const tagged = {n: 1, [Symbol('tag')]: 2};
        const computed = Object.defineProperty({}, 'n', {get: () => 1, enumerable: true});
        const hidden = Object.defineProperty({}, 'n', {value: 1, enumerable: false});
        const frozen = Object.freeze({n: 1});

        const values = [tagged, computed, new Stamp(0), hidden, frozen, [tagged]];
        const counts = values.map(
            value =>
                fuzzFunction(id, {numRuns: 5, determinism: true, gapFill: fc.constant(value)}).determinism,
        );
        expect(counts).toEqual(values.map(() => ({compared: 0, notComparable: 0, notCloneable: 5})));

        // Plain data (a plain Date and a null-prototype object included) is still cloned and compared.
        const plain = Object.assign(Object.create(null), {d: new Date(0), xs: [1, 2]});
        const result = fuzzFunction(id, {numRuns: 5, determinism: true, gapFill: fc.constant(plain)});
        expect(result.determinism).toEqual({compared: 5, notComparable: 0, notCloneable: 0});
    });

    it('keeps a Date reached twice one Date in the clone (RE-REVIEW-040 F3)', () => {
        const d = new Date(0);
        const sameDate = contract(
            {params: [Defined(), Defined()]},
            function sameDate(x: unknown, y: unknown) {
                return x === y;
            },
        );
        const two = fuzzFunction(sameDate, {numRuns: 5, determinism: true, gapFill: fc.constant(d)});
        expect(two.finding).toBeUndefined();
        expect(two.determinism).toEqual({compared: 5, notComparable: 0, notCloneable: 0});

        const inner = contract({params: [Defined()]}, function inner(o: {a: Date; b: Date}) {
            return o.a === o.b;
        });
        const held = fuzzFunction(inner, {numRuns: 5, determinism: true, gapFill: fc.constant({a: d, b: d})});
        expect(held.finding).toBeUndefined();
        expect(held.determinism).toEqual({compared: 5, notComparable: 0, notCloneable: 0});
    });

    it('does not run twice on an array whose length is read-only (RE-REVIEW-040 F3)', () => {
        const fixed: unknown[] = [1, 2];
        Object.defineProperty(fixed, 'length', {writable: false});
        const push = contract({params: [Defined()]}, function push(a: unknown[]) {
            try {
                a.push(3);
                return 'pushed';
            } catch {
                return 'refused';
            }
        });
        const r = fuzzFunction(push, {numRuns: 5, determinism: true, gapFill: fc.constant(fixed)});
        expect(r.finding).toBeUndefined();
        expect(r.determinism).toEqual({compared: 0, notComparable: 0, notCloneable: 5});
    });

    it('compares the awaited results of an async body', async () => {
        const roll = contract({params: [NumberContracts.Between(0, 1)]}, async function roll(n: number) {
            return n + Math.random();
        });

        const result = await fuzzFunctionAsync(roll, {numRuns: 20, seed: 6, determinism: true});

        expect(result.finding!.type).toBe('nondeterministic-result');
    });
});
