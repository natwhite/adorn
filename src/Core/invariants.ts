/**
 * The class invariant (DEC-021, DEC-129): an instance's effective field contracts, checked as a whole. One checker
 * for the three places that ask whether an instance is well formed: the construction wrapper at the end of
 * construction, the `fuzzMethod`/`fuzzClass` oracle after each call, and `fuzzSequence` after each step (DEC-006,
 * DEC-034), so the three cannot disagree on a field.
 *
 * A field is checked against every constraint on its chain (DEC-021). An `@Optional()` field (DEC-116) holding
 * `undefined` is satisfied, as its accessor's own check is; any other value, `undefined` included, must pass every
 * constraint. So a required field nothing assigned fails on its first constraint that refuses `undefined`.
 *
 * Layering (DEC-012): Core. It reads the registry's field band and knows no decorator.
 */

import type {ConstraintDescriptor} from './Descriptor';
import {
    FieldKey,
    getEffectiveFieldConstraints,
    getEffectiveFieldKeys,
    getEffectiveFieldOptional,
    getEffectiveFieldSensitivity,
} from './ContractRegistry';

/** One field the invariant refused: the field, the constraint that refused its value, and the value. */
export interface InvariantFailure {
    readonly field: FieldKey;
    readonly constraint: ConstraintDescriptor;
    /** The value read; never put in facts or a message unless disclosure allows it (DEC-030). */
    readonly value: unknown;
    /** `true` when the field holds `undefined`: nothing established it. */
    readonly unestablished: boolean;
    /** Whether the field is `@Sensitive` (on the field or its class), for the disclosure decision. */
    readonly sensitive: boolean;
}

/** The band of a construction a refusal came from (DEC-127): what the fuzzer reads to tell a refusal from a defect. */
export type ConstructionBand = 'params' | 'requires' | 'invariant' | 'ensures';

interface ConstructionTag {
    readonly band: ConstructionBand;
    /** The construction wrapper that raised the error. */
    readonly raisedBy: Function;
}

const tagOfError = new WeakMap<object, ConstructionTag>();

/**
 * Tag an error the construction wrapper `raisedBy` raised with its band (DEC-127). Package-internal. The first tag
 * stands: an error a nested construction raised keeps the wrapper that raised it as it passes through another.
 */
export function markConstructionBand(error: unknown, band: ConstructionBand, raisedBy: Function): void {
    if (error !== null && typeof error === 'object' && !tagOfError.has(error)) {
        tagOfError.set(error, {band, raisedBy});
    }
}

/**
 * The construction band an error was raised in, or `undefined` for any other error (the constructor body's own
 * throw included). Package-internal: `adorn/test` reads it to classify a construction failure.
 */
export function constructionBandOf(error: unknown): ConstructionBand | undefined {
    return error !== null && typeof error === 'object' ? tagOfError.get(error)?.band : undefined;
}

/**
 * The construction wrapper that raised `error`, or `undefined` when no wrapper did. Package-internal: `adorn/test`
 * reads it so a refusal raised by another class's wrapper (a base class refusing `super(...)` arguments, a nested
 * `new Child(...)` in the body) is a finding against the class, not a generator defect.
 */
export function constructionRaiserOf(error: unknown): Function | undefined {
    return error !== null && typeof error === 'object' ? tagOfError.get(error)?.raisedBy : undefined;
}

/**
 * The first field of `instance` that breaks the invariant read from `owner` (a prototype: the class whose effective
 * field contracts apply), or `undefined` when every one holds. Fields are visited in the registry's order (the
 * class's own first, then inherited ones), each against its constraints base-most first.
 *
 * With `establishedOnly`, a field holding `undefined` is passed over: the base wrapper of a plain subclass checks
 * only what is established when `super(...)` returns, because the subclass's constructor has yet to run (DEC-137).
 */
export function checkInstanceInvariant(
    instance: object,
    owner: object,
    options?: {readonly establishedOnly?: boolean},
): InvariantFailure | undefined {
    const establishedOnly = options?.establishedOnly === true;
    for (const field of getEffectiveFieldKeys(owner)) {
        const value = (instance as Record<FieldKey, unknown>)[field];
        if (value === undefined && (establishedOnly || getEffectiveFieldOptional(owner, field))) continue;
        for (const constraint of getEffectiveFieldConstraints(owner, field)) {
            if (constraint.predicate(value)) continue;
            return {
                field,
                constraint,
                value,
                unestablished: value === undefined,
                sensitive: !!getEffectiveFieldSensitivity(owner, field),
            };
        }
    }
    return undefined;
}
