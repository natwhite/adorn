/**
 * Every parameter of a contracted method is typed (DEC-119): the signature is the typed positions, never
 * `Function.length`; an untyped parameter the installer can see as data is refused at install; adorn's own
 * wrappers report the original's `length`; `@Defined()` types a value adorn cannot type more precisely.
 */

import 'reflect-metadata';
import {
    Contract,
    Defined,
    Describe,
    GreaterThanEqual,
    NotEmpty,
    Optional,
    Requires,
    Sensitive,
    setContractDiagnosticsEnabled,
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
