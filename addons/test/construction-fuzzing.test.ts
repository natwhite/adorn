/**
 * The start state from the constructor contract (DEC-130): with no `subject`, `fuzzMethod`, `fuzzClass` and
 * `fuzzSequence` build each receiver as `new Class(...generated arguments)` through the construction wrapper, and the
 * constructor arguments join the counterexample and shrink with it.
 */

import {
    Between,
    Contract,
    Enforce,
    Ensures,
    GreaterThanEqual,
    Optional,
    RelationContracts as R,
    Requires,
} from '../../index';
import {fuzzClass, fuzzMethod, fuzzSequence} from './index';

describe('fuzzMethod without a subject (DEC-130)', () => {
    it('constructs each receiver from generated constructor arguments', () => {
        @Contract()
        class Counter {
            @Enforce.greaterThanEqual(0) count: number;
            constructor(@Between(0, 10) start: number) {
                this.count = start;
            }
            add(@Between(1, 5) n: number): number {
                this.count += n;
                return this.count;
            }
        }
        const result = fuzzMethod({target: Counter, method: 'add', numRuns: 50, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        expect(result.constructorCoverage?.map(p => p.constraints)).toEqual([['between']]);
    });

    it('reports the shrunk constructor arguments with a finding', () => {
        @Contract()
        class Fragile {
            limit: number;
            constructor(@Between(0, 100) limit: number) {
                this.limit = limit;
            }
            run(@Between(0, 10) n: number): number {
                if (this.limit > 40 && n > 3) throw new Error('boom');
                return n;
            }
        }
        const result = fuzzMethod({target: Fragile, method: 'run', numRuns: 200, seed: 7});
        expect(result.passed).toBe(false);
        expect(result.finding?.type).toBe('unexpected-throw');
        // Shrunk to just past each threshold (the generator draws reals, so not to an integer).
        const [limit] = result.finding?.constructorArgs as number[];
        const [n] = result.finding?.counterexample as number[];
        expect(limit).toBeGreaterThan(40);
        expect(limit).toBeLessThan(41);
        expect(n).toBeGreaterThan(3);
        expect(n).toBeLessThan(4);
    });

    it('a construction that leaves a field unestablished is a construction-invariant-violation', () => {
        @Contract()
        class Lazy {
            @Enforce.minLength(1) name!: string;
            constructor(@Between(0, 100) n: number) {
                if (n < 50) this.name = 'set';
            }
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Lazy, method: 'get', numRuns: 200, seed: 3});
        expect(result.finding?.type).toBe('construction-invariant-violation');
        expect(result.finding?.field).toBe('name');
        expect(result.finding?.constructorArgs).toEqual([50]);
        expect(result.finding?.message).toMatch(/Lazy\.constructor did not establish field 'name'/);
    });

    it('checks the invariant itself in postcondition mode, where the wrapper post-checks are suppressed', () => {
        @Contract()
        class Lazy {
            @Enforce.minLength(1) name!: string;
            constructor(@Between(0, 100) n: number) {
                if (n < 50) this.name = 'set';
            }
            @Ensures((r: number) => r >= 0)
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Lazy, method: 'get', numRuns: 200, seed: 3});
        expect(result.oracle).toBe('postcondition');
        expect(result.finding?.type).toBe('construction-invariant-violation');
    });

    it('a constructor body that throws is a construction-crash', () => {
        @Contract()
        class Picky {
            constructor(@Between(0, 100) n: number) {
                if (n === 0) throw new Error('zero');
            }
            ok(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Picky, method: 'ok', numRuns: 300, seed: 2});
        expect(result.finding?.type).toBe('construction-crash');
        expect(result.finding?.message).toMatch(/Picky\.constructor threw: zero/);
    });

    it('generates within the construction @Requires', () => {
        const seen: number[][] = [];
        @Contract()
        @Requires(R.LessThan(R.Arg(0), R.Arg(1)))
        class Range {
            constructor(
                @Between(0, 10) readonly lo: number,
                @Between(0, 10) readonly hi: number,
            ) {
                seen.push([lo, hi]);
            }
            width(@Optional() @GreaterThanEqual(0) scale?: number): number {
                return (this.hi - this.lo) * (scale ?? 1);
            }
        }
        const result = fuzzMethod({target: Range, method: 'width', numRuns: 50, seed: 4});
        expect(result.passed).toBe(true);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every(([lo, hi]) => lo < hi)).toBe(true);
    });

    it('still declines a class whose constructor adorn cannot drive', () => {
        @Contract()
        class Opaque {
            @Enforce.greaterThanEqual(0) n = 0;
            constructor(readonly dependency: unknown) {}
            inc(@Between(1, 2) k: number): number {
                return (this.n += k);
            }
        }
        const result = fuzzMethod({target: Opaque, method: 'inc'});
        expect(result.declined).toBe(true);
        expect(result.reason).toMatch(/pass `subject: \(\) => new Opaque\(\.\.\.\)`/);
    });

    it('a subject overrides the constructor', () => {
        @Contract()
        class Counter {
            constructor(@Between(0, 10) readonly start: number) {}
            add(@Between(1, 5) n: number): number {
                return this.start + n;
            }
        }
        const result = fuzzMethod({
            target: Counter,
            method: 'add',
            subject: () => new Counter(3),
            numRuns: 10,
        });
        expect(result.passed).toBe(true);
        expect(result.constructorCoverage).toBeUndefined();
    });

    it('fuzzClass drives instance methods through the constructor', () => {
        @Contract()
        class Box {
            constructor(@Between(0, 10) readonly size: number) {}
            fit(@Between(0, 10) n: number): boolean {
                return n <= this.size;
            }
        }
        const results = fuzzClass(Box, {numRuns: 20, seed: 5});
        expect(results.map(r => [r.method, r.declined, r.passed])).toEqual([['fit', false, true]]);
    });
});

describe('fuzzSequence without a subject (DEC-130)', () => {
    it('starts each sequence from generated constructor arguments, reported with the finding', () => {
        @Contract()
        class Account {
            @Enforce.greaterThanEqual(0) balance: number;
            constructor(@Between(0, 20) opening: number) {
                this.balance = opening;
            }
            withdraw(@Between(1, 5) n: number): void {
                // Bug: no overdraft check, so the field accessor refuses a negative balance.
                this.balance -= n;
            }
        }
        const result = fuzzSequence(Account, {numRuns: 200, seed: 9, maxSteps: 6});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(false);
        expect(result.finding?.constructorArgs).toEqual([0]);
    });
});
