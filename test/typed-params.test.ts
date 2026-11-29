/**
 * Every parameter of a contracted method is typed (DEC-119): the signature is the typed positions, never
 * `Function.length`; an untyped parameter the installer can see as data is refused at install; adorn's own
 * wrappers report the original's `length`; `@Defined()` types a value adorn cannot type more precisely.
 */

/* eslint-disable adorn/typed-parameters, adorn/optional-matches-ts, adorn/relation-in-signature -- this file pins the DEC-119 install refusals of exactly these forms */
import 'reflect-metadata';
import {
    Contract,
    Defined,
    Describe,
    Ensures,
    GreaterThanEqual,
    NotEmpty,
    Optional,
    RelationContracts as R,
    Requires,
    Sensitive,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    flushContractDiagnostics,
    Time,
    Validate,
} from '../index';
import {getParameterInstallFacts} from '../src/Core/ContractRegistry';
import {setTimingSink} from '../src/MethodDecorators/Time';

const call = (o: object, key: string, ...args: unknown[]) =>
    (o as Record<string, (...a: unknown[]) => unknown>)[key](...args);

beforeAll(() => {
    setContractDiagnosticsEnabled(false);
    setTimingSink(() => undefined);
});
afterAll(() => {
    setContractDiagnosticsEnabled(true);
    setTimingSink(null);
});

describe('an untyped parameter is refused at install (DEC-119)', () => {
    it('a required parameter Function.length counts and nothing types', () => {
        expect(() => {
            @Contract()
            class Svc {
                run(@NotEmpty() a: string, b: number) {
                    return a + b;
                }
            }
            return Svc;
        }).toThrow(
            /Svc\.run has an untyped parameter: 'b' \(index 1\)\. Every parameter of a contracted method is typed/,
        );
    });

    it('a hole between typed positions', () => {
        expect(() => {
            class Svc {
                @Validate()
                run(a: string, @NotEmpty() b: string) {
                    return a + b;
                }
            }
            return Svc;
        }).toThrow(/untyped parameter: 'a' \(index 0\)/);
    });

    it('a parameter carrying only markers: @Optional, @Sensitive, @Describe do not type it', () => {
        for (const marker of [Optional(), Sensitive(), Describe('the tag')]) {
            expect(() => {
                @Contract()
                class Svc {
                    run(@NotEmpty() a: string, @(marker as ParameterDecorator) tag?: string) {
                        return a + (tag ?? '');
                    }
                }
                return Svc;
            }).toThrow(/untyped parameter: 'tag' \(index 1\) \(marked, but not typed\)/);
        }
    });

    it('a @Requires-only method with untyped parameters, and the message names the fix', () => {
        expect(() => {
            @Contract()
            class Range {
                @Requires((lo: number, hi: number) => lo <= hi)
                make(lo: number, hi: number) {
                    return [lo, hi];
                }
            }
            return Range;
        }).toThrow(/@Defined\(\) for a value adorn cannot type/);
    });

    it('typed with @Defined(), the same methods install and run', () => {
        @Contract()
        class Svc {
            run(@NotEmpty() a: string, @Defined() b: number) {
                return a + b;
            }
            tagged(@NotEmpty() a: string, @Optional() @Sensitive() @Defined() tag?: string) {
                return a + (tag ?? '');
            }
        }
        expect(new Svc().run('x', 2)).toBe('x2');
        expect(new Svc().tagged('x')).toBe('x');
        expect(() => call(new Svc(), 'run', 'x', undefined)).toThrow(/any value except undefined/);
        expect(() => call(new Svc(), 'run', 'x', 2, 3)).toThrow(/takes at most 2 arguments/);
    });
});

describe('the decorator twins of the DEC-118 declaration rules (DEC-119)', () => {
    it('a required typed parameter after an optional one is refused at install', () => {
        expect(() => {
            @Contract()
            class Svc {
                run(@Optional() @NotEmpty() a: string | undefined, @NotEmpty() b: string) {
                    return `${a}${b}`;
                }
            }
            return Svc;
        }).toThrow(
            /Svc\.run parameter 'b' \(index 1\) is required but follows the optional parameter 'a' \(index 0\)/,
        );
        @Contract()
        class Trailing {
            run(@NotEmpty() a: string, @Optional() @NotEmpty() b?: string) {
                return `${a}${b ?? ''}`;
            }
        }
        expect(new Trailing().run('x')).toBe('x');
    });

    it('a relation reading Arg(i) past an exact signature is refused at install', () => {
        expect(() => {
            @Contract()
            class Svc {
                @Requires(R.GreaterThan(R.Arg(1), 0))
                run(@Defined() a: number) {
                    return a;
                }
            }
            return Svc;
        }).toThrow(
            /a @Requires clause on Svc\.run reads Arg\(1\), but the method's signature has 1 typed parameter/,
        );
        expect(() => {
            class Svc {
                @Validate()
                @Ensures(R.GreaterThan(R.Result(), R.Arg(2)))
                run(@Defined() a: number) {
                    return a;
                }
            }
            return Svc;
        }).toThrow(/a @Ensures clause on Svc\.run reads Arg\(2\)/);
        // Opted out, an extra argument is passed through, so the clause reads a real argument.
        // adorn-allow: the opted-out signature is the case under test
        @Contract({extraArgs: 'allow'})
        class Open {
            @Requires(R.GreaterThan(R.Arg(1), 0))
            run(@Defined() a: number) {
                return a;
            }
        }
        expect(call(new Open(), 'run', 1, 5)).toBe(1);
        expect(() => call(new Open(), 'run', 1, -5)).toThrow(/Precondition failed|did not satisfy/);
    });
});

describe('the signature is the typed positions, never Function.length (DEC-119)', () => {
    it('a wrapping decorator stacked under @Validate() does not hide the parameters', () => {
        class Svc {
            @Validate()
            @Time()
            run(@NotEmpty() a: string, @Defined() b: number) {
                return a + b;
            }
        }
        expect(new Svc().run('x', 2)).toBe('x2');
        expect(getParameterInstallFacts(Svc.prototype, 'run')).toMatchObject({signature: 2, arity: 2});
    });

    it("adorn's own wrappers report the original's length, so DEC-086 does not read every position as defaulted", () => {
        @Contract()
        class Svc {
            @Time()
            run(@NotEmpty() a: string) {
                return a;
            }
        }
        expect(Svc.prototype.run.length).toBe(1);
        // Under a wrapper reporting 0, position 0 read as a default parameter and skipped `undefined`.
        expect(() => call(new Svc(), 'run', undefined)).toThrow(/received undefined/);
    });

    it('a third-party wrapper reporting length 0: the typed positions are still the signature', () => {
        const passThrough = (): MethodDecorator => (_t, _k, d: PropertyDescriptor) => {
            const inner = d.value;
            d.value = function (this: unknown, ...args: unknown[]) {
                return inner.apply(this, args);
            };
            return d;
        };
        @Contract()
        class Svc {
            @passThrough()
            run(@NotEmpty() a: string, @GreaterThanEqual(0) b: number) {
                return a + b;
            }
        }
        expect(new Svc().run('x', 2)).toBe('x2');
        expect(() => call(new Svc(), 'run', 'x', 2, 3)).toThrow(/Svc\.run takes at most 2 arguments/);
        expect(getParameterInstallFacts(Svc.prototype, 'run')).toMatchObject({signature: 2, arity: 0});
    });
});

describe('install diagnostics (FINAL2-B F4, F5)', () => {
    const withDiagnostics = (body: () => void): string[] => {
        const messages: string[] = [];
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink(m => messages.push(m));
        try {
            body();
            flushContractDiagnostics();
        } finally {
            setContractDiagnosticsSink(null);
            setContractDiagnosticsEnabled(false);
        }
        return messages;
    };

    it('an untyped rest parameter past the signature is reported, naming it', () => {
        const messages = withDiagnostics(() => {
            @Contract()
            class Svc {
                run(@NotEmpty() a: string, ...rest: number[]) {
                    return a + rest.length;
                }
            }
            expect(new Svc().run('x')).toBe('x0');
            expect(() => call(new Svc(), 'run', 'x', 1)).toThrow(/Svc\.run takes at most 1 argument/);
        });
        expect(messages.join('\n')).toMatch(/Svc\.run: rest parameter '\.\.\.rest' has no type/);
    });

    it('a decorated rest parameter is reported: the decorator types only its first argument', () => {
        // The NIT: a parameter decorator on `...rest` reads as a type for every collected argument, and is one for
        // the first only (its position in the signature). Under the default a second one is refused.
        const messages = withDiagnostics(() => {
            @Contract()
            class Svc {
                run(@NotEmpty() a: string, @Defined() ...rest: unknown[]) {
                    return a + rest.length;
                }
            }
            expect(new Svc().run('x', 1)).toBe('x1');
            expect(() => call(new Svc(), 'run', 'x', 1, 2)).toThrow(/Svc\.run takes at most 2 arguments/);
        });
        const text = messages.join('\n');
        expect(text).toMatch(
            /Svc\.run: rest parameter '\.\.\.rest' carries a parameter decorator, which applies to one position \(1\), the first argument it collects; a call that passes a second one is refused/,
        );
        expect(text).not.toMatch(/rest parameter '\.\.\.rest' has no type/);
    });

    it("a decorated rest parameter under extraArgs: 'allow' is reported: the later arguments pass unchecked", () => {
        const messages = withDiagnostics(() => {
            // adorn-allow: the later rest arguments passing unchecked is the case under test
            @Contract({extraArgs: 'allow'})
            class Svc {
                run(@NotEmpty() a: string, @GreaterThanEqual(0) ...rest: number[]) {
                    return a + rest.length;
                }
            }
            // The second collected argument is past the signature: allowed, and unchecked.
            expect(call(new Svc(), 'run', 'x', 1, -5)).toBe('x2');
        });
        expect(messages.join('\n')).toMatch(
            /rest parameter '\.\.\.rest' carries a parameter decorator, .*the later ones pass unchecked \(extraArgs: 'allow'\)/,
        );
    });

    it('an undecorated method with a rest parameter inside the signature is not reported', () => {
        const messages = withDiagnostics(() => {
            // adorn-allow: an untyped rest parameter past an allowing signature is the case under test
            @Contract({extraArgs: 'allow'})
            class Svc {
                run(@NotEmpty() a: string, ...rest: unknown[]) {
                    return a + rest.length;
                }
            }
            void Svc;
        });
        expect(messages.join('\n')).not.toMatch(/carries a parameter decorator/);
    });

    it('an install error leaves no "not annotated with @Contract()" warning behind', () => {
        const messages = withDiagnostics(() => {
            expect(() => {
                @Contract()
                class Broken {
                    run(@NotEmpty() a: string, b: number) {
                        return a + b;
                    }
                }
                return Broken;
            }).toThrow(/untyped parameter/);
            expect(() => {
                class BrokenToo {
                    @Validate()
                    run(@NotEmpty() a: string, b: number) {
                        return a + b;
                    }
                }
                return BrokenToo;
            }).toThrow(/untyped parameter/);
        });
        expect(messages.join('\n')).not.toMatch(/NOT being enforced/);
    });
});
