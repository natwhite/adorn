/**
 * `Contracts` — the fluent facade over the descriptor namespaces (DEC-094).
 *
 * The `*Contracts` module namespaces (`NumberContracts.Between`, `NullableContracts.Nullable`, …) are the
 * canonical descriptor factories. This is a thin, **additive** re-grouping of exactly those functions under one
 * entry object with lowercase, type-grouped names. Nothing new is constructed here — every member is a direct
 * reference to an existing factory, so the facade cannot drift from the namespaces: there is no second
 * implementation, only a second spelling. The underlying namespaces stay exported and unchanged.
 *
 * It exists because, once the descriptor path is a first-class authoring surface rather than an escape hatch
 * (DEC-062/093), `Contracts.number.between(1, 10)` / `Contracts.nullable(item)` reads as one algebra, and it
 * removes the `NullableContracts.Nullable` / `ArrayContracts.ArrayOf` namespace stutter.
 */
import * as NumberContracts from './number';
import * as StringContracts from './string';
import * as BooleanContracts from './boolean';
import * as EnumContracts from './enum';
import * as ArrayContracts from './array';
import * as ObjectContracts from './object';
import * as NullableContracts from './nullable';
import * as RelationContracts from './relation';
import * as TimeContracts from './time';
import * as ValueContracts from './value';

/**
 * One fluent entry point onto the descriptor factories — the same descriptors the `*Contracts` namespaces
 * expose, grouped by the type they constrain and named without the namespace stutter (DEC-094). A member is
 * usable anywhere a descriptor is: `Verify.check`, `contract()`, `toolSchemaFrom`, `CreateFieldDecorator`,
 * `@ArrayOf`, `@Nullable`, custom-constraint composition.
 *
 * ```ts
 * Contracts.number.between(1, 10)                 // NumberContracts.Between(1, 10)
 * Contracts.string.notEmpty()                     // StringContracts.NotEmpty()
 * Contracts.enum(['celsius', 'fahrenheit'])       // EnumContracts.OneOf([...])
 * Contracts.array(Contracts.string.uuid())        // ArrayContracts.ArrayOf(StringContracts.Uuid())
 * Contracts.nullable(Contracts.number.finite())   // NullableContracts.Nullable(...)
 * Contracts.object({ name: Contracts.string.notEmpty() })  // ObjectContracts.Fields({...})
 * ```
 */
export const Contracts = {
    /** Numeric descriptors — {@link NumberContracts}. */
    number: {
        greaterThan: NumberContracts.GreaterThan,
        greaterThanEqual: NumberContracts.GreaterThanEqual,
        lessThan: NumberContracts.LessThan,
        lessThanEqual: NumberContracts.LessThanEqual,
        between: NumberContracts.Between,
        integer: NumberContracts.Integer,
        finite: NumberContracts.Finite,
        multipleOf: NumberContracts.MultipleOf,
    },
    /** String descriptors — {@link StringContracts}. */
    string: {
        notEmpty: StringContracts.NotEmpty,
        str: StringContracts.Str,
        minLength: StringContracts.MinLength,
        maxLength: StringContracts.MaxLength,
        matches: StringContracts.Matches,
        startsWith: StringContracts.StartsWith,
        endsWith: StringContracts.EndsWith,
        contains: StringContracts.Contains,
        email: StringContracts.Email,
        url: StringContracts.Url,
        uuid: StringContracts.Uuid,
        dateTime: StringContracts.DateTime,
        ipv4: StringContracts.Ipv4,
        format: StringContracts.Format,
    },
    /** The boolean primitive — {@link BooleanContracts.Bool}. */
    bool: BooleanContracts.Bool,
    /** Enum / membership over a fixed value set — {@link EnumContracts.OneOf}. */
    enum: EnumContracts.OneOf,
    /** Single-literal constant — {@link EnumContracts.Const}. */
    const: EnumContracts.Const,
    /** Any value except `undefined`, for a value adorn cannot type further — {@link ValueContracts.Defined} (DEC-117). */
    defined: ValueContracts.Defined,
    /** A function — {@link ValueContracts.Func} (DEC-117). */
    func: ValueContracts.Func,
    /** Array whose elements satisfy an inner descriptor — {@link ArrayContracts.ArrayOf}. */
    array: ArrayContracts.ArrayOf,
    /** Null-widening combinator over an inner descriptor — {@link NullableContracts.Nullable}. */
    nullable: NullableContracts.Nullable,
    /** Open string-keyed map of a value descriptor — {@link ObjectContracts.Dictionary}. */
    dictionary: ObjectContracts.Dictionary,
    /** Closed object from a field-spec literal (optional-aware) — {@link ObjectContracts.Fields}. */
    object: ObjectContracts.Fields,
    /** Closed object from a contracted field class — {@link ObjectContracts.Shape}. */
    shape: ObjectContracts.Shape,
    /**
     * Relational pre/postcondition clauses over a call's bindings — {@link RelationContracts} (DEC-098):
     * `Contracts.relation.lessThan(Contracts.relation.arg(0), Contracts.relation.arg(1))`.
     */
    relation: {
        equal: RelationContracts.Equal,
        notEqual: RelationContracts.NotEqual,
        lessThan: RelationContracts.LessThan,
        lessThanEqual: RelationContracts.LessThanEqual,
        greaterThan: RelationContracts.GreaterThan,
        greaterThanEqual: RelationContracts.GreaterThanEqual,
        satisfies: RelationContracts.Satisfies,
        all: RelationContracts.All,
        any: RelationContracts.Any,
        not: RelationContracts.Not,
        implies: RelationContracts.Implies,
        result: RelationContracts.Result,
        arg: RelationContracts.Arg,
        old: RelationContracts.Old,
        value: RelationContracts.Value,
    },
    /**
     * Dates, timestamps and durations read as exact instants and lengths — {@link TimeContracts} (DEC-103/104):
     * `Contracts.time.timestamp({min: '2026-01-01T00:00:00Z'})`, `Contracts.time.lessThan('timestamp', a, b)`.
     */
    time: {
        date: TimeContracts.Date,
        timestamp: TimeContracts.Timestamp,
        duration: TimeContracts.Duration,
        equal: TimeContracts.Equal,
        notEqual: TimeContracts.NotEqual,
        lessThan: TimeContracts.LessThan,
        lessThanEqual: TimeContracts.LessThanEqual,
        greaterThan: TimeContracts.GreaterThan,
        greaterThanEqual: TimeContracts.GreaterThanEqual,
    },
};
