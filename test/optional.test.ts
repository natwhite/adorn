/**
 * `@Optional` (enforcement-aware) + `@Default` — DEC-051, resolving Q-28.
 *
 * `@Optional` makes an **absent** (`undefined`) argument satisfy a position and drops it from the tool
 * schema's `required`; `@Default` annotates a JSON default (`{default}`) and implies `@Optional`. Both
 * effects — enforcement and the schema — derive from the SAME effective read
 * (`getEffectiveParameterOptional`), so they cannot drift (DEC-006).
 *
 * ## The load-bearing property these pin: inheritance is REQUIRED-WINS (S2 / DEC-016 / DEC-022)
 *
 * `@Optional` is a precondition *weakening*, so a subclass must never be able to silently weaken a value
 * its base genuinely constrains. The four invariants below are the spec; each is pinned.
 *
 * Classes are declared *inside* each test (SMELL-18 convention) so the suite is independent of registry
 * accumulation order; no `resetRegistry` is needed (each class is a fresh constructor).
 */

/* eslint-disable adorn/optional-matches-ts -- this file pins DEC-086: a TypeScript default is honoured without @Default() */
import {Contract} from '../src/Adapters/legacy/ContractInstaller';
import {Name} from '../src/Markers/Name';
import {
    ArrayOf,
    Defined,
    GreaterThanEqual,
    LessThanEqual,
    NotEmpty,
} from '../src/ParameterDecorators/Constraints';
import {Optional} from '../src/Markers/Optional';
import {Default} from '../src/Markers/Default';
import {schemaForClass, toolSchemaForMethod} from '../src/Projections/schema';
import {getEffectiveParameterOptional} from '../src/Core/ContractRegistry';
import * as StringContracts from '../src/Contracts/string';
import {JsonObject} from '../src/Core/Descriptor';

// ---------------------------------------------------------------------------
// Enforcement — "absent, OR satisfies the constraint when present"
// ---------------------------------------------------------------------------

describe('@Optional enforcement (DEC-051)', () => {
    it('lets an absent (undefined) argument pass, still throws on a present-but-invalid one', () => {
        @Contract()
        class Scheduler {
            schedule(@Name('days') @Optional() @GreaterThanEqual(1) days?: number): string {
                return days === undefined ? 'default' : `in ${days} days`;
            }
        }
        const s = new Scheduler();

        // Absent — both the explicit `undefined` and the omitted-argument forms.
        expect(s.schedule(undefined as unknown as number)).toBe('default');
        expect((s.schedule as () => string)()).toBe('default');
        // Present and valid.
        expect(s.schedule(5)).toBe('in 5 days');
        // Present and invalid still throws — @Optional does not weaken a present value.
        expect(() => s.schedule(0)).toThrow();
    });

    it('treats null as PRESENT, not absent — a present null runs the checks and is rejected', () => {
        @Contract()
        class Scheduler {
            schedule(@Name('days') @Optional() @GreaterThanEqual(1) days?: number): string {
                return `in ${days} days`;
            }
        }
        // null is a present value; the total numeric predicate rejects it (null ≠ absent).
        expect(() => new Scheduler().schedule(null as unknown as number)).toThrow();
    });

    it('skips ALL stacked constraints when absent, checks ALL of them when present', () => {
        @Contract()
        class Ranged {
            take(@Name('n') @Optional() @GreaterThanEqual(1) @LessThanEqual(10) n?: number): string {
                return n === undefined ? 'absent' : `n=${n}`;
            }
        }
        const r = new Ranged();

        expect(r.take(undefined as unknown as number)).toBe('absent'); // whole position skipped
        expect(r.take(5)).toBe('n=5'); // present valid → both bounds checked and hold
        expect(() => r.take(0)).toThrow(); // present → lower bound bites
        expect(() => r.take(11)).toThrow(); // present → upper bound bites
    });

    it('does not change which violation OTHER positions report', () => {
        @Contract()
        class Two {
            act(
                @Name('label') @NotEmpty() label: string,
                @Name('n') @Optional() @GreaterThanEqual(1) n?: number,
            ): string {
                return `${label}:${n}`;
            }
        }
        // `n` absent, but `label` still enforced normally — the guard only short-circuits its own index.
        expect(() => new Two().act('', undefined as unknown as number)).toThrow(/length|empty|NotEmpty/i);
    });
});

// ---------------------------------------------------------------------------
// A TypeScript default value makes a decorated parameter implicitly optional (job-agent 2.1)
// ---------------------------------------------------------------------------

describe('a TypeScript default value is implicitly optional (job-agent 2.1)', () => {
    it('an omitted defaulted argument uses its default instead of throwing on `undefined`', () => {
        @Contract()
        class Auth {
            // The exact repro shape: a decorated parameter with a TS default and NO @Default/@Optional.
            detect(
                @Name('host') @Defined() host: string,
                @GreaterThanEqual(1000) timeoutMs = 30_000,
            ): string {
                return `${host}@${timeoutMs}`;
            }
        }
        const a = new Auth();

        // Omitted — before the fix this threw "expected >= 1000 but received undefined", because the
        // wrapper validates before the body applies the default. Now the default is used.
        expect((a.detect as (h: string) => string)('indeed')).toBe('indeed@30000');
        // An explicit `undefined` gets the default too, matching JS.
        expect(a.detect('indeed', undefined as unknown as number)).toBe('indeed@30000');
        // A PRESENT value is still checked — the constraint bites a bad one.
        expect(a.detect('indeed', 5000)).toBe('indeed@5000');
        expect(() => a.detect('indeed', 500)).toThrow(/greater than or equal to 1000/);
    });

    it('only positions at/after the first default are inferred optional — earlier ones stay required', () => {
        @Contract()
        class Auth {
            // `host` is required (index 0 < arity 1); `timeoutMs` is defaulted (index 1 >= arity 1).
            detect(
                @Name('host') @NotEmpty() host: string,
                @GreaterThanEqual(1000) timeoutMs = 30_000,
            ): string {
                return `${host}@${timeoutMs}`;
            }
        }
        const a = new Auth();

        expect(() => a.detect('', 5000)).toThrow(); // required host still enforced
        expect(a.detect('x')).toBe('x@30000'); // defaulted timeout still optional
    });

    it('the tool schema leaves an inferred-optional position out of `required` (FINAL2-B F3)', () => {
        @Contract()
        class D {
            n(@Name('a') @GreaterThanEqual(0) a: number, @Name('b') @GreaterThanEqual(0) b = 3): number {
                return a + b;
            }
        }
        // Enforcement skips an `undefined` `b` (DEC-086), so the schema must not require it (DEC-029).
        expect(new D().n(1)).toBe(4);
        expect(toolSchemaForMethod(D, 'n').required).toEqual(['a']);
    });

    it('a required argument passed `undefined` still throws — and the message says so (2.1 + 2.4)', () => {
        @Contract()
        class Svc {
            run(@Name('n') @GreaterThanEqual(1) n: number): string {
                return `n=${n}`;
            }
        }
        // `n` is required (no default, index 0), so undefined is genuinely wrong and still throws — and the
        // message renders "undefined" literally now, so "absent" is not mistaken for a bad value (2.4).
        expect(() => new Svc().run(undefined as unknown as number)).toThrow(/received undefined/);
    });
});

// ---------------------------------------------------------------------------
// The four inheritance invariants — each pinned (S2, the safety fix)
// ---------------------------------------------------------------------------

describe('@Optional inheritance is required-wins (S2 / DEC-016 / DEC-022)', () => {
    it('INVARIANT 1: @Optional on a class, required by no class on the chain → OPTIONAL', () => {
        @Contract()
        class One {
            m(@Name('x') @Optional() @GreaterThanEqual(1) x?: number): string {
                return x === undefined ? 'absent' : `x=${x}`;
            }
        }

        expect(getEffectiveParameterOptional(One.prototype, 'm', 0)).toBe(true);
        // Absent passes; present-invalid still throws.
        expect(new One().m(undefined as unknown as number)).toBe('absent');
        expect(() => new One().m(0)).toThrow();
        // Schema agrees: in properties, absent from required.
        const schema = toolSchemaForMethod(One, 'm');
        expect(schema.properties).toHaveProperty('x');
        expect(schema.required).toEqual([]);
    });

    it('INVARIANT 2 (safety): constrained-required BASE, @Optional subclass override → REQUIRED', () => {
        @Contract()
        class Base {
            handle(@Name('n') @GreaterThanEqual(1) n: number): string {
                return `base:${n}`;
            }
        }
        @Contract()
        class Sub extends Base {
            handle(@Name('n') @Optional() n: number): string {
                return `sub:${n}`;
            }
        }

        // The subclass CANNOT silently weaken: the position stays required.
        expect(getEffectiveParameterOptional(Sub.prototype, 'handle', 0)).toBe(false);
        expect(() => (new Sub().handle as () => string)()).toThrow(); // absent → still rejected
        expect(() => new Sub().handle(0)).toThrow(); // present invalid → rejected
        expect(new Sub().handle(5)).toBe('sub:5');
        expect(toolSchemaForMethod(Sub, 'handle').required).toEqual(['n']);
    });

    it('INVARIANT 3: @Optional BASE, constrained-without-@Optional subclass override → REQUIRED', () => {
        @Contract()
        class Base {
            act(@Name('name') @Optional() @NotEmpty() name?: string): string {
                return name === undefined ? 'base:absent' : `base:${name}`;
            }
        }
        @Contract()
        class Sub extends Base {
            act(@Name('name') @NotEmpty() name: string): string {
                return `sub:${name}`;
            }
        }

        // The base is optional for its own calls.
        expect(getEffectiveParameterOptional(Base.prototype, 'act', 0)).toBe(true);
        expect(new Base().act(undefined as unknown as string)).toBe('base:absent');
        expect(() => new Base().act('')).toThrow();

        // The subclass strengthened (added a constraint, no @Optional) → required again.
        expect(getEffectiveParameterOptional(Sub.prototype, 'act', 0)).toBe(false);
        expect(() => (new Sub().act as () => string)()).toThrow(); // absent → rejected
        expect(() => new Sub().act('')).toThrow();
        expect(new Sub().act('hi')).toBe('sub:hi');
        expect(toolSchemaForMethod(Sub, 'act').required).toEqual(['name']);
    });

    it('INVARIANT 4: enforcement and the tool-schema required derive from the SAME read', () => {
        @Contract()
        class Api {
            call(
                @Name('url') @NotEmpty() url: string,
                @Name('retries') @Optional() @GreaterThanEqual(1) retries?: number,
            ): string {
                return `${url}#${retries}`;
            }
        }
        const api = new Api();
        const schema = toolSchemaForMethod(Api, 'call');

        // The schema-omittable position (retries) is EXACTLY the one enforcement accepts absent…
        expect(schema.required).not.toContain('retries');
        expect(api.call('u', undefined as unknown as number)).toBe('u#undefined');
        // …and the schema-required position (url) is EXACTLY the one enforcement rejects absent.
        expect(schema.required).toContain('url');
        expect(() => api.call(undefined as unknown as string, 3)).toThrow();
    });
});

// ---------------------------------------------------------------------------
// Tool schema — optionality reflected in `required`
// ---------------------------------------------------------------------------

describe('toolSchemaForMethod reflects @Optional in required (DEC-051)', () => {
    it('keeps an @Optional constrained param in properties but drops it from required', () => {
        @Contract()
        class Api {
            fetch(
                @Name('url') @NotEmpty() url: string,
                @Name('retries') @Optional() @GreaterThanEqual(1) retries?: number,
            ): string {
                return `${url}#${retries}`;
            }
        }
        const schema = toolSchemaForMethod(Api, 'fetch');

        expect(schema.properties).toEqual({
            url: {type: 'string', minLength: 1},
            retries: {type: 'number', minimum: 1}, // still fully in properties, constraint intact
        });
        expect(schema.required).toEqual(['url']); // retries dropped
    });

    it('drops an @ArrayOf + @Optional param from required while keeping its array fragment', () => {
        @Contract()
        class Tagger {
            tag(
                @Name('tags') @ArrayOf(StringContracts.NotEmpty(), {minItems: 1}) @Optional() tags?: string[],
            ): void {
                void tags;
            }
        }
        const schema = toolSchemaForMethod(Tagger, 'tag');

        expect((schema.properties as Record<string, JsonObject>).tags).toEqual({
            type: 'array',
            items: {type: 'string', minLength: 1},
            minItems: 1,
        });
        expect(schema.required).toEqual([]); // optional → absent from required
    });

    it('schemaForClass (descriptive) is UNCHANGED by @Optional — an explicit no-op', () => {
        @Contract()
        class Api {
            fetch(
                @Name('url') @NotEmpty() url: string,
                @Name('retries') @Optional() @GreaterThanEqual(1) retries?: number,
            ): string {
                return `${url}#${retries}`;
            }
        }
        const classSchema = schemaForClass(Api);

        // The root instance schema never emits required/additionalProperties (DEC-029), optional or not.
        expect(classSchema.required).toBeUndefined();
        expect(classSchema.additionalProperties).toBeUndefined();
        // The method's positional tuple still carries the retries constraint fragment, unchanged.
        const method = (classSchema.methods as Record<string, JsonObject>).fetch;
        expect((method.prefixItems as JsonObject[])[1]).toEqual({type: 'number', minimum: 1});
    });
});

// ---------------------------------------------------------------------------
// @Default — annotate, imply optional, never inject
// ---------------------------------------------------------------------------

describe('@Default (DEC-051)', () => {
    it('emits {default} into the tool schema and drops the param from required (implies @Optional)', () => {
        @Contract()
        class Query {
            run(
                @Name('sql') @NotEmpty() sql: string,
                @Name('limit') @Default(10) @Defined() limit?: number,
            ): string {
                return `${sql} limit ${limit}`;
            }
        }
        const schema = toolSchemaForMethod(Query, 'run');

        expect((schema.properties as Record<string, JsonObject>).limit.default).toBe(10);
        // @Default implies @Optional, so limit is dropped from required (its only type is @Defined(), any value).
        expect(schema.required).toEqual(['sql']);
        expect(getEffectiveParameterOptional(Query.prototype, 'run', 1)).toBe(true);
    });

    it('emits {default} alongside a real constraint fragment (canonical order: default last)', () => {
        @Contract()
        class Paged {
            list(@Name('limit') @Default(20) @GreaterThanEqual(1) limit?: number): void {
                void limit;
            }
        }
        const props = toolSchemaForMethod(Paged, 'list').properties as Record<string, JsonObject>;
        // Fragment carries both the bound and the annotation; @Default also drops it from required.
        expect(props.limit).toEqual({type: 'number', minimum: 1, default: 20});
        expect(toolSchemaForMethod(Paged, 'list').required).toEqual([]);
    });

    it('does NOT inject the default at runtime — even on a @Contract-wrapped method', () => {
        let seen: unknown = 'unset';
        @Contract()
        class Sink {
            take(
                @Name('label') @NotEmpty() label: string,
                @Name('n') @Default(42) @Defined() n?: number,
            ): void {
                seen = n;
            }
        }
        // Omit `n`: the wrapped method body sees `undefined`, NOT the annotated default 42.
        new Sink().take('x', undefined as unknown as number);
        expect(seen).toBeUndefined();
        // A present value flows through untouched.
        new Sink().take('y', 7);
        expect(seen).toBe(7);
    });

    it('serialises a null / array / object default faithfully', () => {
        @Contract()
        class Cfg {
            set(
                @Name('key') @NotEmpty() key: string,
                @Name('fallback') @Default(null) @Defined() fallback: unknown,
            ): void {
                void key;
                void fallback;
            }
        }
        const props = toolSchemaForMethod(Cfg, 'set').properties as Record<string, JsonObject>;
        // A null default is a real, distinct value — not "no default".
        expect('default' in props.fallback).toBe(true);
        expect(props.fallback.default).toBeNull();
    });

    it('rejects a non-JSON-serialisable default at authoring time', () => {
        expect(() => Default((() => 0) as unknown as number)).toThrow(/JSON-serialisable/);
        expect(() => Default(undefined as unknown as number)).toThrow(/JSON-serialisable/);
        expect(() => Default(NaN as unknown as number)).toThrow(/JSON-serialisable/);
        expect(() => Default(Symbol('x') as unknown as number)).toThrow(/JSON-serialisable/);
        // Valid JSON values are accepted.
        expect(() => Default(null)).not.toThrow();
        expect(() => Default([1, 'a', true])).not.toThrow();
        expect(() => Default({a: 1, b: [2, 3]})).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// Misuse — both markers must land on a parameter
// ---------------------------------------------------------------------------

describe('@Optional / @Default reject non-parameter placement', () => {
    it('@Optional throws on a method (descriptor third argument) or a class (no key)', () => {
        // A field is a valid placement since DEC-116 (see shape-exact.test.ts); a method decorator receives its
        // property descriptor as the third argument, and a class decorator no key.
        const method = Optional() as unknown as (t: object, k: string, d: PropertyDescriptor) => void;
        expect(() => method({}, 'method', {value: () => undefined})).toThrow(
            /must be applied to a parameter or a field/,
        );
        expect(() => (Optional() as unknown as (t: object) => void)(class {})).toThrow(
            /must be applied to a parameter or a field/,
        );
    });

    it('@Default throws when not applied to a parameter', () => {
        expect(() => (Default(1) as (t: object, k?: string) => void)({}, 'method')).toThrow(
            /must be applied to a parameter/,
        );
    });
});
