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
import {declaresOwnConstructor} from '../../src/Adapters/legacy/FieldDecoratorFactory';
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

    it("a base class refusing the subclass's super(...) arguments is the class's bug, not a generator defect", () => {
        @Contract()
        class Base {
            @Enforce.greaterThanEqual(0) b: number;
            constructor(@GreaterThanEqual(0) b: number) {
                this.b = b;
            }
        }
        @Contract()
        class Sub extends Base {
            constructor(@Between(0, 100) x: number) {
                super(x - 50); // negative for x < 50
            }
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 100, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(false);
        expect(result.finding?.type).toBe('construction-crash');
        expect(result.finding?.message).toMatch(/^Sub\.constructor threw: .*Base\.constructor/);
        expect(result.finding?.message).toMatch(/Raised by the construction contract of Base \(params\)/);
        expect(result.finding?.message).not.toMatch(/defect in adorn\/test/);
        const sequence = fuzzSequence(Sub, {numRuns: 20, seed: 1});
        expect(sequence.passed).toBe(false);
        expect(sequence.finding?.type).toBe('construction-crash');
        expect(sequence.finding?.message).not.toMatch(/defect in adorn\/test/);
    });

    it('a nested contracted construction refusing its arguments is a construction-crash', () => {
        @Contract()
        class Child {
            constructor(@GreaterThanEqual(0) readonly n: number) {}
        }
        @Contract()
        class Parent {
            child: Child;
            constructor(@Between(0, 100) x: number) {
                this.child = new Child(x - 50);
            }
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Parent, method: 'get', numRuns: 100, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.finding?.type).toBe('construction-crash');
        expect(result.finding?.message).toMatch(/Raised by the construction contract of Child \(params\)/);
    });

    it('a nested refusal by a different class of the same name says so (N2)', () => {
        const makeNode = () => {
            @Contract()
            class Node {
                constructor(@GreaterThanEqual(0) readonly n: number) {}
            }
            return Node;
        };
        const InnerNode = makeNode();
        @Contract()
        class Node {
            inner: unknown;
            constructor(@Between(0, 100) x: number) {
                this.inner = new InnerNode(x - 50);
            }
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Node, method: 'get', numRuns: 100, seed: 1});
        expect(result.finding?.type).toBe('construction-crash');
        expect(result.finding?.message).toMatch(
            /Raised by the construction contract of a different class also named Node \(params\), not Node's own\./,
        );
    });

    it('a subclass with no constructor of its own is planned from the contracted base constructor (S1)', () => {
        @Contract()
        class Base {
            constructor(@GreaterThanEqual(0) readonly b: number) {}
        }
        @Contract()
        class Sub extends Base {
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 20, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        expect(result.constructorCoverage?.map(p => p.constraints)).toEqual([['min']]);
        const sequence = fuzzSequence(Sub, {numRuns: 20, seed: 1});
        expect(sequence.declined).toBe(false);
        expect(sequence.passed).toBe(true);

        // Through a plain class in between that takes no parameters of its own: still the base band.
        class Mid extends Base {}
        @Contract()
        class Leaf extends Mid {
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        expect(fuzzMethod({target: Leaf, method: 'get', numRuns: 20, seed: 1}).passed).toBe(true);
    });

    it('declines a subclass whose inherited constructor band cannot be read (S1)', () => {
        @Contract()
        class Opaque {
            @Enforce.greaterThanEqual(0) n = 0;
            constructor(readonly dependency: unknown) {}
        }
        @Contract()
        class Sub extends Opaque {
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const opaque = fuzzMethod({target: Sub, method: 'get', numRuns: 5, seed: 1});
        expect(opaque.declined).toBe(true);
        expect(opaque.reason).toMatch(
            /Sub inherits the constructor of Opaque, which takes parameters but is not/,
        );

        @Contract()
        class Base {
            constructor(@GreaterThanEqual(0) readonly b: number) {}
        }
        class Mid extends Base {
            constructor(scale: number) {
                super(scale * 2);
            }
        }
        @Contract()
        class Leaf extends Mid {
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const through = fuzzMethod({target: Leaf, method: 'get', numRuns: 5, seed: 1});
        expect(through.declined).toBe(true);
        expect(through.reason).toMatch(/Leaf inherits the contracted constructor of Base through Mid/);
    });

    it('a subclass with a zero-parameter constructor of its own does not inherit the base band (DEC-138)', () => {
        // `Sub.length` is 0, yet its constructor chooses the base's argument: the base @Ensures ties a field to
        // Arg(0), which only holds for the argument the base actually received (10), not a generated one.
        @Contract()
        @Ensures(R.Equal(R.Result('b'), R.Arg(0)))
        class Base {
            b: number;
            constructor(@Between(0, 100) b: number) {
                this.b = b;
            }
        }
        @Contract()
        class Sub extends Base {
            constructor() {
                super(10);
            }
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        expect(Sub.length).toBe(0);
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 30, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        expect(result.constructorCoverage).toEqual([]);
        expect(fuzzSequence(Sub, {numRuns: 20, seed: 1}).passed).toBe(true);

        // A plain class in between with its own `constructor() { super(42) }`: the leaf inherits nothing either.
        class Mid extends Base {
            constructor() {
                super(42);
            }
        }
        @Contract()
        class Leaf extends Mid {
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const through = fuzzMethod({target: Leaf, method: 'get', numRuns: 30, seed: 1});
        expect(through.declined).toBe(false);
        expect(through.passed).toBe(true);
        expect(through.constructorCoverage).toEqual([]);
    });

    it('a rest-parameter constructor passing the base a bad value is a construction-crash (DEC-138)', () => {
        @Contract()
        class Base {
            constructor(@Between(0, 100) readonly b: number) {}
        }
        @Contract()
        class Sub extends Base {
            constructor(...args: number[]) {
                super(args[0] - 10);
            }
            @Enforce.greaterThanEqual(0) extra: number = 1;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 30, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.finding?.type).toBe('construction-crash');
        expect(result.finding?.message).toMatch(/Raised by the construction contract of Base \(params\)/);
        expect(result.finding?.message).not.toMatch(/defect in adorn\/test/);
    });

    it('a constructor that only forwards its arguments still inherits the base band (DEC-138)', () => {
        @Contract()
        class Base {
            constructor(@GreaterThanEqual(0) readonly b: number) {}
        }
        // The form a compiler writes for field initializers when a class has no constructor of its own.
        @Contract()
        class Sub extends Base {
            constructor(...args: [number]) {
                super(...args);
                this.extra = 1;
            }
            @Enforce.greaterThanEqual(0) extra: number;
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 20, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.passed).toBe(true);
        expect(result.constructorCoverage?.map(p => p.constraints)).toEqual([['min']]);
    });

    it("a base class's @Ensures failing under a contracted subclass stays a postcondition-violation (S2)", () => {
        @Contract()
        @Ensures((self: {b: number}) => self.b < 50, 'b below 50')
        class Base {
            b: number;
            constructor(@Between(0, 100) b: number) {
                this.b = b;
            }
        }
        @Contract()
        class Sub extends Base {
            constructor(@Between(0, 100) x: number) {
                super(x);
            }
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Sub, method: 'get', numRuns: 100, seed: 1});
        expect(result.declined).toBe(false);
        expect(result.finding?.type).toBe('postcondition-violation');
        expect(result.finding?.message).toMatch(
            /Base\.constructor did not satisfy the postcondition "b below 50"/,
        );
        expect(result.finding?.message).not.toMatch(/Raised by the construction contract/);
    });

    it("the class's own wrapper refusing generated arguments still declines as a generator defect", () => {
        // A precondition that holds when the generator's filter reads it and fails when the wrapper does: the
        // wrapper of the class under test refuses arguments the generator vouched for.
        let reads = 0;
        @Contract()
        @Requires(() => reads++ % 2 === 0, 'flips')
        class Flaky {
            constructor(@Between(0, 1) readonly n: number) {}
            get(@Between(0, 1) k: number): number {
                return k;
            }
        }
        const result = fuzzMethod({target: Flaky, method: 'get', numRuns: 20, seed: 1});
        expect(result.declined).toBe(true);
        expect(result.reason).toMatch(/Flaky\.constructor refused generated arguments \(requires\)/);
        expect(result.reason).toMatch(/defect in adorn\/test/);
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

describe('declaresOwnConstructor (DEC-138)', () => {
    // Class sources built at run time, so their text is exactly what the scanner reads (no compiler in between).
    const classOf = (source: string): Function => new Function(`return (${source});`)() as Function;

    it.each([
        ['class A { constructor(x) { this.x = x; } }', true],
        ['class A extends Object { constructor() { super(10); } }', true],
        ['class A extends Object { constructor(...args) { super(args[0] - 10); } }', true],
        ['class A extends Object { constructor(x = 5) { super(x); } }', true],
        ["class A extends Object { 'constructor'() { super(1); } }", true],
        [
            'class A extends Object { constructor() { /* forward */ super(...arguments); this.x = 1; } }',
            false,
        ],
        ['class A extends Object { constructor(...rest) { super(...rest); this.x = 1; } }', false],
        ['class A { x = 1; constructorish() { return 1; } }', false],
        ['class A { static constructor() { return 1; } }', false],
        ["class A { ['constructor']() { return 1; } }", false],
        ['class A { m() { class B { constructor() {} } return B; } }', false],
        ["class A { s = 'constructor() {'; }", false],
    ])('%s -> %s', (source, expected) => {
        expect(declaresOwnConstructor(classOf(source))).toBe(expected);
    });

    it('cannot tell from a source that is not class syntax', () => {
        expect(
            declaresOwnConstructor(function Legacy(this: {x: number}) {
                this.x = 1;
            }),
        ).toBeUndefined();
        expect(declaresOwnConstructor(Map)).toBeUndefined();
    });

    // FIX050-13: a template literal nested inside a `${...}` substitution must not mislead the class-body
    // scanner. The old scanner skipped a template by running to the next backtick, so a nested template
    // returned its own text (a `}` or a quote) to the scanner — a `}` closed the method body early and made
    // the real `constructor()` read as absent, and a quote left the body unclosed so the run declined.
    it.each([
        // A nested template whose content is a `}`; the real `constructor() { super(10) }` is its own.
        [
            "class A extends Object { m() { return `${this.b > 1 ? `}` : ''}`; } constructor() { super(10); } }",
            true,
        ],
        // A nested template holding a quote, which used to leave the body unclosed → a wrong decline.
        ["class A extends Object { m() { return `${x ? `'` : ''}`; } constructor() { super(10); } }", true],
    ])('a template nested in ${...} does not mislead the scanner: %s -> %s', (source, expected) => {
        expect(declaresOwnConstructor(classOf(source))).toBe(expected);
    });
});
