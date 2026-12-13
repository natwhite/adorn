/**
 * Value descriptors that state a type no other namespace covers (DEC-117): any value except `undefined`, and a
 * function.
 *
 * `Defined()` is the declared type of a parameter adorn cannot type further: a store, a framework object, a
 * pass-through payload, a value of a union adorn has no descriptor for. It is a descriptor, so it is stored,
 * diffed, rehydrated, generated and greppable, and it refuses an absent argument: "may be absent" is said by the
 * slot (`{descriptor, optional: true}`, DEC-118), never by the value. Prefer a real type where one exists.
 *
 * `Func()` is a function, the commonest parameter adorn could not type before (a callback).
 *
 * `kind` is `'generic'` for both (`ConstraintKind` has no function or top domain). Both predicates are derived
 * from their (empty) params, so they round-trip through `toJSON()`/`constraintFromJSON` like every built-in. Both
 * schema fragments are exact over JSON instances (DEC-029): every JSON value is defined, so `Defined()` projects
 * to `{}`; no JSON value is a function, so `Func()` projects to `{not: {}}`, which accepts none.
 */

import {defineConstraint, JsonObject} from '../Core/Descriptor';

export const definedConstraint = defineConstraint<JsonObject, NonNullable<unknown> | null>({
    kind: 'generic',
    constraint: 'defined',
    paramKeys: [],
    derive: () => (value: unknown) => value !== undefined,
    describe: () => 'any value except undefined',
    // Exact over JSON instances: every JSON value is defined.
    schema: () => ({}),
});

/** Any value except `undefined` (DEC-117): the declared type of a value adorn cannot type further. */
export function Defined() {
    return definedConstraint({});
}

export const functionConstraint = defineConstraint<JsonObject, (...args: never[]) => unknown>({
    kind: 'generic',
    constraint: 'function',
    paramKeys: [],
    derive: () => (value: unknown) => typeof value === 'function',
    describe: () => 'a function',
    // Exact over JSON instances: no JSON value is a function, so the fragment accepts none.
    schema: () => ({not: {}}),
});

/** A function (DEC-117): `typeof value === 'function'`, a class included. */
export function Func() {
    return functionConstraint({});
}
