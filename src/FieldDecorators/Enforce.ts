/**
 * P2.2 — field contracts, rebuilt on {@link CreateFieldDecorator} (BUG-1).
 *
 * ## What this replaces
 *
 * ```ts
 * private static generator(func: (v, k?, t?) => void) {
 *     return (target, key) => {
 *         Object.defineProperty(target, key, {configurable: false, set: v => func(v, key, target)});
 *     };
 * }
 * static positive = () => Enforce.generator((v, k) => Verify.positive(k, v));
 * ```
 *
 * No getter, no storage, prototype-shared, and non-configurable — so `@Enforce.positive()` validated
 * an assignment and then read back `undefined` forever. `generator` is gone entirely. The accessor
 * design that replaces it, and why the value lives in a per-instance own accessor rather than a
 * `WeakMap` side table, is documented on `Adapters/legacy/FieldDecoratorFactory`.
 *
 * ## The field band exposes exactly what the parameter band does
 *
 * Every entry below is the *same* `ConstraintDescriptor` the matching parameter decorator uses,
 * taken from `src/Contracts/`. Nothing here restates a boundary, so `@Enforce.greaterThan(0)` and
 * `@GreaterThan(0)` cannot disagree — the drift Q-4 exists to guard against — and each field
 * constraint carries the identity and params a projection reads (DEC-006).
 *
 * The set mirrors `src/ParameterDecorators/Constraints.ts` rather than being curated, so there is no
 * arbitrary "this one is available on parameters but not on fields" gap to explain. Adding a
 * constraint to `src/Contracts/` is what makes it available; both bands are one line of wiring.
 * Anything not listed can still be applied directly with
 * `@CreateFieldDecorator(MultipleOf(5))`.
 *
 * ## Semantics come from the descriptors, including the breaks
 *
 * `positive()`, `negative()`, `nonNegative()` and `nonPositive()` are **removed** (Q-1, DEC-020) —
 * use `greaterThan(0)`, `lessThan(0)`, `greaterThanEqual(0)` and `lessThanEqual(0)`. `NaN` violates
 * every numeric constraint (Q-7), and every predicate is total, so a `null` or wrong-typed
 * assignment is a contract violation rather than a bare `TypeError` (BUG-4). None of that is
 * decided here; it is inherited, which is the point — including the removal, which this file did
 * not get a vote on.
 *
 * ## No `@Contract()` needed
 *
 * Unlike parameter constraints, a field contract installs itself at decoration time — see the module
 * note on `Adapters/legacy/FieldDecoratorFactory` for why that is safe for a field and was not for a method.
 * There is consequently no silent-no-op failure mode here and nothing for the missing-`@Contract()`
 * diagnostic to warn about.
 */

import {CreateFieldDecorator} from '../Adapters/legacy/FieldDecoratorFactory';
import * as Numbers from '../Contracts/number';
import * as Strings from '../Contracts/string';
import * as Enums from '../Contracts/enum';
import * as Arrays from '../Contracts/array';
import * as Objects from '../Contracts/object';
import * as Nullables from '../Contracts/nullable';
import type {ConstraintDescriptor, JsonValue} from '../Core/Descriptor';

/**
 * The field-decorator surface: `@Enforce.<name>(...)` installs a validating accessor on a class field,
 * mirroring the parameter decorators one-for-one — `@Enforce.greaterThan(0)` is the field twin of
 * `@GreaterThan(0)`, `@Enforce.arrayOf(...)` of `@ArrayOf(...)`. Each static wraps the *same*
 * `ConstraintDescriptor` its parameter twin uses, so the two bands cannot drift (DEC-006). Unlike a
 * parameter constraint, a field contract installs itself at decoration time — no `@Contract()` needed.
 * Anything not listed here can be applied directly with `@CreateFieldDecorator(<descriptor>)`.
 */
export class Enforce {
    // --- numbers ------------------------------------------------------------

    /*
     * `positive`, `negative`, `nonNegative` and `nonPositive` were removed by DEC-020. Use
     * `greaterThan(0)`, `lessThan(0)`, `greaterThanEqual(0)` and `lessThanEqual(0)`.
     */

    /** Rejects values below `min`; `min` itself passes. */
    static greaterThanEqual = (min: number) => CreateFieldDecorator(Numbers.GreaterThanEqual(min));

    /** Rejects values above `max`; `max` itself passes. */
    static lessThanEqual = (max: number) => CreateFieldDecorator(Numbers.LessThanEqual(max));

    /**
     * Rejects values at or below `bound`.
     *
     * ```ts
     * class Basket {
     *     @Enforce.greaterThan(0)
     *     itemCount: number = 1;
     * }
     * ```
     */
    static greaterThan = (bound: number) => CreateFieldDecorator(Numbers.GreaterThan(bound));

    /** Rejects values at or above `bound`. */
    static lessThan = (bound: number) => CreateFieldDecorator(Numbers.LessThan(bound));

    /** Rejects values outside `[min, max]`. **Both bounds inclusive.** */
    static between = (min: number, max: number) => CreateFieldDecorator(Numbers.Between(min, max));

    /** Rejects non-integers, and any non-number. */
    static integer = () => CreateFieldDecorator(Numbers.Integer());

    /** Rejects values that are not an exact multiple of `divisor`. */
    static multipleOf = (divisor: number) => CreateFieldDecorator(Numbers.MultipleOf(divisor));

    // --- strings ------------------------------------------------------------

    /** Rejects strings shorter than `minLength`; a string of exactly `minLength` passes. */
    static minLength = (minLength: number) => CreateFieldDecorator(Strings.MinLength(minLength));

    /** Rejects strings longer than `maxLength`; a string of exactly `maxLength` passes. */
    static maxLength = (maxLength: number) => CreateFieldDecorator(Strings.MaxLength(maxLength));

    /** Rejects the empty string, and any non-string. */
    static notEmpty = () => CreateFieldDecorator(Strings.NotEmpty());

    /** Rejects strings the pattern does not match end to end. */
    static matches = (pattern: RegExp | string, flags?: string) =>
        CreateFieldDecorator(Strings.Matches(pattern, flags));

    /** Rejects strings that do not look like an email address. Approximate by design. */
    static email = () => CreateFieldDecorator(Strings.Email());

    /** Rejects strings that do not parse as a URL with an allowed protocol. */
    static url = (protocols?: string[]) => CreateFieldDecorator(Strings.Url(protocols));

    // --- membership & string formats (round-3 §7 / GAP-21 / DEC-062) --------

    /** Rejects any value not among `values`. Projects to `{enum: values}` (the `@OneOf` twin). */
    static oneOf = (values: JsonValue[]) => CreateFieldDecorator(Enums.OneOf(values));

    /** Rejects any value that is not exactly `value`. Projects to `{const: value}` (the `@Const` twin). */
    static const = (value: JsonValue) => CreateFieldDecorator(Enums.Const(value));

    /** Rejects any string that is not a canonical UUID. */
    static uuid = () => CreateFieldDecorator(Strings.Uuid());

    /** Rejects any string that is not a strict RFC 3339 date-time. */
    static dateTime = () => CreateFieldDecorator(Strings.DateTime());

    /** Rejects any string that is not a dotted-quad IPv4 address. */
    static ipv4 = () => CreateFieldDecorator(Strings.Ipv4());

    /** A keyed alias over the validating string formats — e.g. `@Enforce.format('uuid')`. */
    static format = (name: string) => CreateFieldDecorator(Strings.Format(name));

    // --- composition (round-3 §7 / GAP-21 / DEC-062) — the ergonomic `@Shape` field path -----------

    /** A list whose every element satisfies `item` (an inner descriptor). The `@ArrayOf` twin. */
    static arrayOf = (item: ConstraintDescriptor, options?: {minItems?: number; maxItems?: number}) =>
        CreateFieldDecorator(Arrays.ArrayOf(item, options));

    /** An open map (`Record<string, V>`) whose every value satisfies `value`. The `@Dictionary` twin. */
    static dictionary = (value: ConstraintDescriptor) => CreateFieldDecorator(Objects.Dictionary(value));

    /**
     * An exact DTO validated against `fieldClass`'s declared instance fields; `{extra: 'allow'}` lets
     * undeclared keys pass (DEC-116). The `@Shape` twin.
     */
    static shape = (fieldClass: Function, options?: Objects.FieldsOptions) =>
        CreateFieldDecorator(Objects.Shape(fieldClass, options));

    /** Widens `item` to also accept `null` (distinct from an absent field). The `@Nullable` twin. */
    static nullable = (item: ConstraintDescriptor) => CreateFieldDecorator(Nullables.Nullable(item));
}
