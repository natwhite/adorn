/**
 * Value descriptors that type a value adorn cannot otherwise type (DEC-117).
 *
 * LOCAL STUB (lane TYPED-PARAMS): lane SLOTS adds this module with `Defined()` and `Func()`, their implication
 * readers, generators and facade entries. This file carries only `Defined()`, with the identity, params and
 * predicate that design states (`{kind: 'generic', constraint: 'defined', params: {}}`, `v !== undefined`), so the
 * `@Defined()` parameter decorator (DEC-119) can be built on it. At merge, SLOTS' module replaces this one.
 */

import {defineConstraint, JsonObject} from '../Core/Descriptor';

export const definedConstraint = defineConstraint<JsonObject, unknown>({
    kind: 'generic',
    constraint: 'defined',
    derive: () => (value: unknown) => value !== undefined,
    describe: () => 'any value except undefined',
    schema: () => ({}),
});

/** Accepts every value except `undefined`: the type of a value adorn cannot state more precisely. */
export function Defined() {
    return definedConstraint({});
}
