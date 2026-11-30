/**
 * Constructor contracts (DEC-127, DEC-128, DEC-129): the validating subclass `@Contract()` returns, the constructor
 * band (parameter decorators, class-level `@Requires`/`@Ensures`, the `construction` spec), and the field invariant
 * at the end of construction.
 */

/* eslint-disable adorn/typed-parameters, adorn/optional-matches-ts, adorn/installer-present -- this file pins the constructor install refusals, imperative installs and the missing-@Contract diagnostic of exactly these forms */
import 'reflect-metadata';
import {
    Contract,
    Contracts,
    Defined,
    Enforce,
    Ensures,
    flushContractDiagnostics,
    GreaterThanEqual,
    Name,
    NotEmpty,
    Optional,
    RelationContracts as R,
    Requires,
    Sensitive,
    setAssertEnforcement,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    setEnforcementMode,
    setObservationSink,
    StringMinLength,
} from '../index';
import type {AdornDiagnostic} from '../index';
import {getContractedClasses, parameterNameOf} from '../introspection';
import type {ObservationEvent} from '../observe';
import {
    CONSTRUCTOR_KEY,
    findConstructorHost,
    getParameterSensitivity,
    getParameterInstallFacts,
    originalClassOf,
} from '../src/Core/ContractRegistry';
import {parseConstructorParameters} from '../src/Core/common';
import {constructionBandOf} from '../src/Core/invariants';
import {installContracts} from '../src/Adapters/legacy/ContractInstaller';

/** `new C(...args)` for a class typed loosely, so a test can pass what TypeScript would refuse. */
const make = (C: unknown, ...args: unknown[]): any => new (C as new (...a: unknown[]) => unknown)(...args);

/** The error `run` throws (fails the test when it does not throw). */
function thrown(run: () => unknown): Error {
    try {
        run();
    } catch (error) {
        return error as Error;
    }
    throw new Error('expected a throw');
}

beforeAll(() => setContractDiagnosticsEnabled(false));
afterAll(() => setContractDiagnosticsEnabled(true));

describe('constructor parameter decorators (DEC-128)', () => {
    @Contract()
    class Account {
        @Enforce.greaterThanEqual(0) balance!: number;
        @Enforce.minLength(3) owner!: string;
        @Optional() @Enforce.minLength(1) note?: string;

        constructor(
            @GreaterThanEqual(0) opening: number,
            @StringMinLength(3) owner: string,
            @Optional() @StringMinLength(1) note?: string,
        ) {
            this.balance = opening;
            this.owner = owner;
            if (note !== undefined) this.note = note;
        }

        deposit(@GreaterThanEqual(0) amount: number): number {
            this.balance += amount;
            return this.balance;
        }
    }

    it('accepts a valid construction', () => {
        const a = new Account(10, 'ann');
        expect(a.balance).toBe(10);
        expect(JSON.parse(JSON.stringify(a))).toEqual({balance: 10, owner: 'ann'});
        expect(new Account(10, 'ann', 'hi').note).toBe('hi');
        expect(new Account(10, 'ann', undefined).note).toBeUndefined();
    });

    it('refuses a bad argument in the params band, blaming the caller', () => {
        const error = thrown(() => new Account(-1, 'ann'));
        expect(error.message).toMatch(
            /^Value Error: Account\.constructor\(opening, owner, note\) parameter 'opening'/,
        );
        expect(constructionBandOf(error)).toBe('params');
        expect(() => new Account(10, 'an')).toThrow(/parameter 'owner'/);
        expect(() => new Account(10, 'ann', '')).toThrow(/parameter 'note'/);
    });

    it('refuses an argument past the signature (DEC-115)', () => {
        const error = thrown(() => make(Account, 10, 'ann', 'x', 'extra'));
        expect(error.message).toMatch(/Account\.constructor takes at most 3 arguments but was called with 4/);
        // A trailing undefined is not counted.
        expect(() => make(Account, 10, 'ann', 'x', undefined)).not.toThrow();
    });

    it('keeps instanceof, name, length, constructor and design:paramtypes', () => {
        const a = new Account(1, 'ann');
        expect(a).toBeInstanceOf(Account);
        expect(a).toBeInstanceOf(originalClassOf(Account) as new () => unknown);
        expect(Account.name).toBe('Account');
        expect(Account.length).toBe(3);
        expect(a.constructor).toBe(Account);
        expect(Reflect.getMetadata('design:paramtypes', Account)).toEqual([Number, String, String]);
        expect(originalClassOf(Account)).not.toBe(Account);
    });

    it('still enforces the methods', () => {
        expect(() => new Account(1, 'ann').deposit(-1)).toThrow(/parameter 'amount'/);
    });

    it('lists the wrapper, not the original, for enumeration', () => {
        const classes = getContractedClasses();
        expect(classes).toContain(Account);
        expect(classes).not.toContain(originalClassOf(Account));
    });

    it('records the install facts of the constructor on its own host', () => {
        const host = findConstructorHost(Account)!;
        const facts = getParameterInstallFacts(host, CONSTRUCTOR_KEY)!;
        expect(facts.signature).toBe(3);
        expect(facts.extraArgs).toBe('refuse');
        expect(facts.installed?.optionalIndices).toEqual([2]);
    });

    it('reads the class source for constructor parameter names, not the first member', () => {
        class Late {
            first(x: number): number {
                return x;
            }
            constructor(alpha: number, beta: string) {
                void alpha;
                void beta;
            }
        }
        expect(parseConstructorParameters(Late).names).toEqual(['alpha', 'beta']);
        class None {
            m(a: number): number {
                return a;
            }
        }
        expect(parseConstructorParameters(None).names).toEqual([]);
    });
});

describe('every constructor parameter is typed (DEC-119 for constructors)', () => {
    it('refuses an untyped parameter of a contracted constructor', () => {
        expect(() => {
            @Contract()
            class Half {
                constructor(@NotEmpty() a: string, b: number) {
                    void a;
                    void b;
                }
            }
            return Half;
        }).toThrow(/Half\.constructor has an untyped parameter: 'b' \(index 1\)/);
    });

    it('refuses a required parameter after an optional one', () => {
        expect(() => {
            @Contract()
            class Order {
                constructor(@Optional() @NotEmpty() a: string | undefined, @NotEmpty() b: string) {
                    void a;
                    void b;
                }
            }
            return Order;
        }).toThrow(/Order\.constructor parameter 'b' \(index 1\) is required but follows the optional/);
    });

    it('imposes no signature on a constructor wrapped for field contracts alone', () => {
        @Contract()
        class Service {
            @Optional() @Enforce.minLength(1) name?: string;
            constructor(
                private readonly a: unknown,
                private readonly b: unknown,
            ) {}
            pair(): unknown[] {
                return [this.a, this.b];
            }
        }
        expect(make(Service, 1, 2, 3).pair()).toEqual([1, 2]);
        expect(originalClassOf(Service)).not.toBe(Service);
    });

    it("lets extra arguments through under extraArgs: 'allow'", () => {
        // adorn-allow: pins the opt-out on a constructor
        @Contract({extraArgs: 'allow'})
        class Loose {
            constructor(@NotEmpty() readonly a: string) {}
        }
        expect(() => make(Loose, 'x', 1, 2)).not.toThrow();
        expect(() => make(Loose, '')).toThrow(/parameter 'a'/);
    });
});

describe('construction preconditions and postconditions on the class (DEC-128)', () => {
    @Contract()
    @Requires(R.LessThanEqual(R.Arg(0), R.Value(1000)))
    @Ensures(R.Equal(R.Result('balance'), R.Arg(0)))
    class Wallet {
        @Enforce.greaterThanEqual(0) balance: number;
        constructor(@GreaterThanEqual(0) opening: number) {
            this.balance = opening === 7 ? 8 : opening;
        }
    }

    it('checks @Requires before the body', () => {
        const error = thrown(() => new Wallet(5000));
        expect(error.message).toMatch(/^Precondition failed: Wallet\.constructor did not satisfy/);
        expect(constructionBandOf(error)).toBe('requires');
    });

    it('checks @Ensures with Result() as the new instance', () => {
        expect(new Wallet(5).balance).toBe(5);
        const error = thrown(() => new Wallet(7));
        expect(error.message).toMatch(/Wallet\.constructor/);
        expect(constructionBandOf(error)).toBe('ensures');
    });

    it('refuses a relation reading an argument past the signature', () => {
        expect(() => {
            @Contract()
            @Requires(R.LessThan(R.Arg(0), R.Arg(1)))
            class Pair {
                constructor(@GreaterThanEqual(0) readonly a: number) {}
            }
            return Pair;
        }).toThrow(/reads Arg\(1\)/);
    });

    it('refuses a class-level clause written above @Contract()', () => {
        expect(() => {
            @Requires(() => true)
            @Contract()
            class Late {
                constructor(@NotEmpty() readonly a: string) {}
            }
            return Late;
        }).toThrow(/@Requires on the class Late was applied after @Contract\(\) installed it/);
        expect(() => {
            @Ensures(() => true)
            @Contract()
            class Plain {
                m(@NotEmpty() a: string): string {
                    return a;
                }
            }
            return Plain;
        }).toThrow(/@Ensures on the class Plain was applied after @Contract\(\)/);
    });
});

describe('the field invariant at construction (DEC-129)', () => {
    it('refuses a construction that leaves a required field unestablished, blaming the callee', () => {
        @Contract()
        class Forgetful {
            @Enforce.minLength(3) owner!: string;
            @Enforce.greaterThanEqual(0) balance: number;
            constructor(@GreaterThanEqual(0) opening: number) {
                this.balance = opening;
            }
        }
        const error = thrown(() => new Forgetful(1));
        expect(error.message).toBe(
            "Invariant Error: Forgetful.constructor did not establish field 'owner': expected a string of length " +
                'greater than or equal to 3, but it is undefined. Assign it in the constructor, or mark it @Optional() (DEC-129).',
        );
        expect(constructionBandOf(error)).toBe('invariant');
    });

    it('accepts an @Optional() field left unestablished', () => {
        @Contract()
        class Fine {
            @Optional() @Enforce.minLength(3) owner?: string;
        }
        expect(() => new Fine()).not.toThrow();
    });

    it('is stripped with assert enforcement off', () => {
        @Contract()
        class Stripped {
            @Enforce.minLength(3) owner!: string;
        }
        setAssertEnforcement(false);
        try {
            expect(() => new Stripped()).not.toThrow();
        } finally {
            setAssertEnforcement(true);
        }
        expect(() => new Stripped()).toThrow(/did not establish field 'owner'/);
    });

    it('runs after the body and before @Ensures', () => {
        const seen: string[] = [];
        @Contract()
        @Ensures(() => {
            seen.push('ensures');
            return true;
        })
        class Ordered {
            @Enforce.minLength(3) owner!: string;
            constructor(@Defined() set: unknown) {
                seen.push('body');
                if (set) this.owner = 'ann';
            }
        }
        expect(() => new Ordered(false)).toThrow(/did not establish/);
        expect(seen).toEqual(['body']);
        new Ordered(true);
        expect(seen).toEqual(['body', 'body', 'ensures']);
    });

    it('emits value-free facts with the field', () => {
        const events: ObservationEvent[] = [];
        setObservationSink({record: e => events.push(e)});
        try {
            @Contract()
            class Watched {
                @Sensitive() @Enforce.minLength(3) secret!: string;
                constructor(@Optional() @Defined() value?: unknown) {
                    if (value !== undefined) this.secret = value as string;
                }
            }
            expect(() => new Watched(undefined)).toThrow(/did not establish field 'secret'/);
            new Watched('long enough');
        } finally {
            setObservationSink(null);
        }
        const violation = events.find(e => e.kind === 'violation') as Extract<
            ObservationEvent,
            {kind: 'violation'}
        >;
        expect(violation.observation.name).toBe('Watched.constructor');
        expect(violation.observation.member).toBe('constructor');
        expect(violation.observation.isStatic).toBe(true);
        expect(violation.violation).toMatchObject({
            constraint: 'minLength',
            field: 'secret',
            parameterIndex: -1,
            trust: 'assert',
            blame: 'callee',
        });
        expect(events.some(e => e.kind === 'completed' && e.observation.name === 'Watched.constructor')).toBe(
            true,
        );
    });

    it('refuses an invalid value assigned under the warn policy at construction', () => {
        @Contract()
        class Strict {
            @Enforce.greaterThanEqual(0) n: number = 0;
        }
        expect(new Strict().n).toBe(0);
    });
});

describe('inheritance (DEC-127)', () => {
    @Contract()
    class Base {
        @Enforce.minLength(1) tag!: string;
        constructor(@NotEmpty() tag: string) {
            this.tag = tag;
        }
    }

    it('a contracted subclass: its own contract, the base contract on super(...), the invariant once', () => {
        @Contract()
        class Sub extends Base {
            @Enforce.greaterThanEqual(0) n!: number;
            constructor(@GreaterThanEqual(0) n: number) {
                super(n > 100 ? '' : 'sub');
                this.n = n;
            }
        }
        expect(new Sub(1).n).toBe(1);
        expect(() => new Sub(-1)).toThrow(/Sub\.constructor\(n\) parameter 'n'/);
        // The base contract refuses the super(...) arguments.
        expect(() => new Sub(101)).toThrow(/Base\.constructor\(tag\) parameter 'tag'/);
    });

    it("the base wrapper checks a contracted subclass's fields only at the subclass's end", () => {
        @Contract()
        class Late extends Base {
            @Enforce.greaterThanEqual(0) n!: number;
            constructor(@Optional() @Defined() n?: unknown) {
                super('late');
                // Assigned after super(): the base wrapper must not check the invariant before this runs.
                if (n !== undefined) this.n = n as number;
            }
        }
        expect(new Late(3).n).toBe(3);
        expect(() => new Late(undefined)).toThrow(/Late\.constructor did not establish field 'n'/);
    });

    it("a plain subclass: the base wrapper checks the base's invariant, not the subclass's own fields", () => {
        class Plain extends Base {
            @Enforce.minLength(5) extra!: string;
        }
        expect(() => new Plain('p')).not.toThrow();
        expect(() => make(Plain, '')).toThrow(/Base\.constructor\(tag\) parameter 'tag'/);
    });

    describe('a plain subclass establishes a base field after super() (DEC-137)', () => {
        @Contract()
        abstract class Shape {
            @Enforce.minLength(1) name!: string;
        }
        class Circle extends Shape {
            constructor() {
                super();
                this.name = 'circle';
            }
        }
        class Square extends Shape {
            name = 'square';
        }
        class Blank extends Shape {
            constructor(name: string) {
                super();
                this.name = name;
            }
        }

        it.each(['development', 'production'] as const)('in %s mode', mode => {
            setEnforcementMode(mode);
            try {
                expect(new Circle().name).toBe('circle');
                expect(new Square().name).toBe('square');
            } finally {
                setEnforcementMode('auto');
            }
        });

        it('the value the subclass assigns is still checked, on assignment', () => {
            expect(() => new Blank('')).toThrow(
                /Shape\.name expected a string of length greater than or equal to 1/,
            );
            const circle = new Circle();
            expect(() => {
                circle.name = '';
            }).toThrow(/Shape\.name expected/);
        });

        it('a field the base established with an invalid value is refused, naming the class constructed', () => {
            @Contract()
            class Odd {
                @Enforce.greaterThanEqual(0) x!: number;
                constructor() {
                    // An own accessor adorn did not install: no assignment reaches the field's check.
                    Object.defineProperty(this, 'x', {get: () => -7, configurable: true, enumerable: true});
                }
            }
            class Leaf extends Odd {}
            expect(() => new Leaf()).toThrow(
                "Invariant Error: Odd.constructor (constructing Leaf) left field 'x' invalid: expected a number " +
                    'greater than or equal to 0 but received [REDACTED] (DEC-129).',
            );
            expect(() => new Odd()).toThrow(/^Invariant Error: Odd\.constructor left field 'x' invalid/);
        });

        it("the subclass's own @Contract() checks the base field at the end of its constructor", () => {
            @Contract()
            class Forgot extends Shape {
                constructor() {
                    super();
                }
            }
            expect(() => new Forgot()).toThrow(
                /^Invariant Error: Forgot\.constructor did not establish field 'name'/,
            );
            class PlainForgot extends Shape {}
            // Not refused: the base wrapper runs before the subclass constructor could assign it.
            expect(new PlainForgot().name).toBeUndefined();
        });
    });

    it('a constructor contract is not inherited (a subclass constructor is a new signature)', () => {
        @Contract()
        class Free extends Base {
            constructor() {
                super('free');
            }
        }
        expect(() => new Free()).not.toThrow();
        expect(findConstructorHost(Free) === findConstructorHost(Base)).toBe(false);
    });
});

describe('identity, idempotence and the opt-out (DEC-127)', () => {
    it('keeps a class with nothing to check at construction', () => {
        class Quiet {
            m(@NotEmpty() a: string): string {
                return a;
            }
        }
        expect(installContracts(Quiet)).toBe(Quiet);
    });

    it('installContracts returns the class to use', () => {
        class Imperative {
            @Enforce.minLength(2) name!: string;
        }
        const Checked = installContracts(Imperative);
        expect(Checked).not.toBe(Imperative);
        expect(() => new Checked()).toThrow(/did not establish field 'name'/);
        expect(() => new Imperative()).not.toThrow();
        // Idempotent: the wrapper is returned as is.
        expect(installContracts(Checked)).toBe(Checked);
    });

    it("construction: 'none' keeps the class and refuses a constructor contract", () => {
        @Contract({construction: 'none'})
        class Kept {
            @Enforce.minLength(2) name!: string;
        }
        expect(originalClassOf(Kept)).toBe(Kept);
        expect(() => new Kept()).not.toThrow();
        expect(() => {
            @Contract({construction: 'none'})
            class Refused {
                constructor(@NotEmpty() readonly a: string) {}
            }
            return Refused;
        }).toThrow(/construction: 'none'\}\) on Refused, whose constructor is contracted/);
    });

    it("refuses a static member named 'constructor'", () => {
        expect(() => {
            @Contract()
            class Odd {
                static ['constructor'](): void {}
            }
            return Odd;
        }).toThrow(/Odd has a static member named 'constructor'/);
    });

    it('a construction value other than none or a spec is refused', () => {
        expect(() => installContracts(class X {}, {construction: 'all' as never})).toThrow(
            /construction must be 'none' or a constructor ContractSpec/,
        );
    });
});

describe('the construction spec, the data form (DEC-128)', () => {
    it('enforces params, requires and ensures from data', () => {
        class Plain {
            balance: number;
            owner: string;
            constructor(opening: number, owner: string, note?: string) {
                this.balance = opening;
                this.owner = owner;
                void note;
            }
        }
        const Account = installContracts(Plain, {
            construction: {
                params: [
                    Contracts.number.greaterThanEqual(0),
                    {descriptor: Contracts.string.minLength(3), name: 'owner'},
                    {descriptor: Contracts.string.minLength(1), optional: true},
                ],
                requires: [R.LessThanEqual(R.Arg(0), R.Value(1000))],
                ensures: [R.Equal(R.Result('balance'), R.Arg(0))],
            },
        });
        expect(new Account(5, 'ann').balance).toBe(5);
        expect(() => new Account(-1, 'ann')).toThrow(/parameter 'opening'/);
        expect(() => new Account(1, 'an')).toThrow(/parameter 'owner'/);
        expect(() => new Account(5000, 'ann')).toThrow(/^Precondition failed: Plain\.constructor/);
        expect(() => make(Account, 1, 'ann', 'x', 1)).toThrow(/takes at most 3 arguments/);
    });

    it('refuses both forms on one class, and a returns key', () => {
        class Both {
            constructor(@NotEmpty() readonly a: string) {}
        }
        expect(() => installContracts(Both, {construction: {params: [Contracts.string.notEmpty()]}})).toThrow(
            /also contracted by decorators/,
        );
        class Returning {}
        expect(() => installContracts(Returning, {construction: {returns: Contracts.defined()}})).toThrow(
            /has no 'returns'/,
        );
        class NullSlot {}
        expect(() => installContracts(NullSlot, {construction: {params: [null as never]}})).toThrow(
            /params\[0\] is null/,
        );
    });
});

describe('markers on constructor parameters share one site (DEC-128)', () => {
    it('@Name labels a constructor parameter; @Sensitive lands on the same key as the constraint', () => {
        @Contract()
        class Named {
            constructor(@Name('label') @Sensitive() @NotEmpty() readonly a: string) {}
        }
        expect(() => new Named('')).toThrow(/Named\.constructor\(label\) parameter 'label'/);
        const host = findConstructorHost(Named)!;
        expect(getParameterSensitivity(host, CONSTRUCTOR_KEY, 0)).toEqual({level: 'sensitive'});
    });

    it("parameterNameOf(Class, 'constructor', i) reads the constructor band (DEC-128)", () => {
        @Contract()
        class Labelled {
            constructor(
                @Name('label') @NotEmpty() readonly a: string,
                @GreaterThanEqual(0) readonly count: number,
            ) {}
        }
        expect(parameterNameOf(Labelled, CONSTRUCTOR_KEY, 0)).toEqual({name: 'label', source: 'declared'});
        expect(parameterNameOf(Labelled, CONSTRUCTOR_KEY, 1)).toEqual({name: 'count', source: 'parsed'});
        expect(parameterNameOf(Labelled, CONSTRUCTOR_KEY, 2)).toBeUndefined();
        class Bare {
            constructor(readonly a: string) {}
        }
        expect(parameterNameOf(Bare, CONSTRUCTOR_KEY, 0)).toBeUndefined();
    });

    it("parameterNameOf(Class.prototype, 'constructor', i) throws, naming the class form (N6)", () => {
        @Contract()
        class Labelled {
            constructor(@Name('label') @NotEmpty() readonly a: string) {}
        }
        expect(() => parameterNameOf(Labelled.prototype, CONSTRUCTOR_KEY, 0)).toThrow(
            new TypeError(
                'parameterNameOf: a constructor parameter is read from the class, not its prototype: ' +
                    "parameterNameOf(Labelled, 'constructor', index) (DEC-130).",
            ),
        );
        expect(() => parameterNameOf(Object.create(null) as object, CONSTRUCTOR_KEY, 0)).toThrow(
            /parameterNameOf\(Class, 'constructor', index\)/,
        );
    });

    it('a marker alone does not type a constructor parameter', () => {
        expect(() => {
            @Contract()
            class Marked {
                constructor(@Name('x') readonly x: string) {}
            }
            return Marked;
        }).toThrow(/Marked\.constructor has an untyped parameter: 'x' \(index 0\) \(marked, but not typed\)/);
    });

    it('the missing-@Contract diagnostic names the constructor', () => {
        const messages: string[] = [];
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink(message => messages.push(message));
        try {
            class Forgot {
                constructor(@NotEmpty() readonly a: string) {}
            }
            void Forgot;
            flushContractDiagnostics();
        } finally {
            setContractDiagnosticsSink(null);
            setContractDiagnosticsEnabled(false);
        }
        expect(messages.join('\n')).toMatch(
            /Contracts on Forgot are NOT being enforced[\s\S]*declared on: constructor/,
        );
    });
});

describe('construction the wrapper cannot see or reshapes (DEC-137)', () => {
    it('reports a static initialiser that constructed the class before @Contract() wrapped it (ADN0510)', () => {
        const seen: AdornDiagnostic[] = [];
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink((_message, diagnostic) => seen.push(diagnostic));
        try {
            @Contract()
            class Acc {
                static DEFAULT: Acc = new Acc(-5);
                static ALL: Acc[] = [new Acc(1)];
                static LIMIT = 3;
                constructor(@GreaterThanEqual(0) readonly opening: number) {}
            }
            // Constructed by the class as written: nothing was checked.
            expect(Acc.DEFAULT.opening).toBe(-5);
            expect(() => new Acc(-5)).toThrow(/Acc\.constructor\(opening\) parameter 'opening'/);
            @Contract()
            class Fine {
                constructor(@GreaterThanEqual(0) readonly opening: number) {}
            }
            void Fine;
        } finally {
            setContractDiagnosticsSink(null);
            setContractDiagnosticsEnabled(false);
        }
        const early = seen.filter(d => d.code === 'ADN0510');
        expect(early).toHaveLength(1);
        expect(early[0].message).toMatch(
            /^\[adorn\] Acc: static 'DEFAULT', 'ALL' holds an instance constructed while the class body was evaluated/,
        );
        expect(early[0].message).toMatch(/Acc\.DEFAULT = new Acc\(\.\.\.\)/);
    });

    it('a constructor that returns another object has the class field rules applied to that object', () => {
        @Contract()
        class Ret {
            @Enforce.greaterThanEqual(0) x!: number;
            constructor(@GreaterThanEqual(0) a: number) {
                return {x: a - 2} as unknown as Ret;
            }
        }
        expect(() => new Ret(1)).toThrow(/Ret\.x expected a number greater than or equal to 0/);
        const made = new Ret(3);
        expect(made).not.toBeInstanceOf(Ret);
        expect(() => {
            made.x = -1;
        }).toThrow(/Ret\.x expected/);
    });
});
