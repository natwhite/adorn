/**
 * `numericBoundOf` — was this refusal a declared numeric bound, and which one (DEC-099)?
 *
 * A pure reading of {@link ViolationFacts}: no new outcome kind, no new state. The facts already name the
 * refusing rule by identity and params (DEC-010), and since DEC-099 they also name the innermost rule a
 * composite refused at `path` (`rejectedBy`). A refusal is a numeric bound when that rule is one of the
 * built-in bound identities — `min`, `max`, `greaterThan`, `lessThan`, `between` (`Contracts/number`) — seen
 * through a transparent `nullable`, or a reified clause (DEC-098) that bounds one reference by a number
 * literal: `relation.compare` with one reference and one finite number, or `relation.satisfies` over a bound
 * descriptor. Everything else — a type rule, a closure (`_OTHER`), a missing field, a relation between two
 * references, a connective (`All`/`Any`, which does not report which conjunct failed) — reads `undefined`.
 *
 * ## What the answer carries
 *
 * - `path` — WHERE, root first in the bindings vocabulary of DEC-098: `['args', 0, 'inputTokens']` for a
 *   parameter (its index, then the localized path inside it), `['result', 'total']` for the return value, or
 *   the relation's own reference.
 * - `lower` / `upper` — WHICH bound: each side the rule declares, with its `limit` and whether it is
 *   `inclusive`. `Between` declares both; it does not say which side the value crossed, because the facts
 *   are value-free (DEC-035).
 *
 * ## What it cannot say: the value
 *
 * The facts never carry the received value, so a bound rule that refused a NON-number (`'abc'`, `NaN` — every
 * built-in bound type-guards) reads as a bound refusal too. Put the type rule first in the stack —
 * `[NumberContracts.Integer(), NumberContracts.Between(0, 1e9)]` — and a non-number is refused by `integer`
 * instead, so a bound answer then means "a number outside the range". The value itself is the caller's:
 * a `contract.checked` verdict for `params`/`requires` is pre-call, so the caller still holds the arguments,
 * and `path` says where to read it.
 *
 * A bare value bound in `requires`/`ensures` (`requires: [Between(0, 10)]`) is a `{predicate}` clause
 * (DEC-098), called with the arguments or the result, so it is enforced as written; its facts are `_OTHER`,
 * so this reads `undefined`. The same bound passed as a relation, `{relation: Between(0, 10)}`, would be
 * checked against the bindings record, which is never a number, so it is refused at declaration (a `number`
 * or `string` descriptor cannot be a relation). One shape it cannot tell apart: a `generic` value descriptor
 * wrapping a bound and passed as a relation, `{relation: Nullable(Between(0, 10))}`, is not refused (adorn
 * cannot tell it from a consumer's relation), never holds on the bindings record, and this reads its facts as
 * a bound on an argument or the result (`['args', 0]` or `['result']`), which it is not. Bound a reference instead:
 * `R.Satisfies(R.Arg(0, 'n'), Between(0, 10))`.
 */

import type {ConstraintParams, JsonValue, SerializedConstraint} from '../Core/Descriptor';
import {RETURN_INDEX, type ViolationFacts} from '../Core/Observation';

/** One side of a declared numeric bound. */
export interface BoundSide {
    readonly limit: number;
    readonly inclusive: boolean;
}

/** A refusal by a declared numeric bound: where, and the side(s) the refusing rule declares. */
export interface NumericBound {
    /** Root-first location in the call's bindings: `['args', 0, 'inputTokens']`, `['result']`, `['old', 'n']`. */
    readonly path: ReadonlyArray<string | number>;
    /** The declared lower bound, when the rule has one. */
    readonly lower?: BoundSide;
    /** The declared upper bound, when the rule has one. */
    readonly upper?: BoundSide;
}

type Sides = {readonly lower?: BoundSide; readonly upper?: BoundSide};

const finite = (v: JsonValue | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** The sides a value descriptor declares, or `undefined` when it is not a numeric bound. */
function sidesOf(constraint: string, params: ConstraintParams): Sides | undefined {
    switch (constraint) {
        case 'min':
            return finite(params.min) ? {lower: {limit: params.min, inclusive: true}} : undefined;
        case 'max':
            return finite(params.max) ? {upper: {limit: params.max, inclusive: true}} : undefined;
        case 'greaterThan':
            return finite(params.exclusiveMin)
                ? {lower: {limit: params.exclusiveMin, inclusive: false}}
                : undefined;
        case 'lessThan':
            return finite(params.exclusiveMax)
                ? {upper: {limit: params.exclusiveMax, inclusive: false}}
                : undefined;
        case 'between':
            return finite(params.min) && finite(params.max)
                ? {lower: {limit: params.min, inclusive: true}, upper: {limit: params.max, inclusive: true}}
                : undefined;
        case 'nullable': {
            // Transparent: a nullable refuses a non-null value exactly when its item does.
            const item = params.item as SerializedConstraint | undefined;
            return item && typeof item === 'object' ? sidesOf(item.constraint, item.params ?? {}) : undefined;
        }
        default:
            return undefined;
    }
}

const isRef = (operand: unknown): operand is {ref: Array<string | number>} =>
    !!operand && typeof operand === 'object' && Array.isArray((operand as {ref?: unknown}).ref);

const literal = (operand: unknown): number | undefined => {
    if (!operand || typeof operand !== 'object' || !('value' in operand)) return undefined;
    const value = (operand as {value: JsonValue}).value;
    return finite(value) ? value : undefined;
};

/** `ref op n` as a bound; `n op ref` is read as its mirror. `eq`/`ne` and two references are not bounds. */
function compareBound(params: ConstraintParams): NumericBound | undefined {
    const {op, left, right} = params as {op?: string; left?: unknown; right?: unknown};
    let ref: Array<string | number>;
    let limit: number | undefined;
    let mirrored: string | undefined = op;
    if (isRef(left) && (limit = literal(right)) !== undefined) {
        ref = left.ref;
    } else if (isRef(right) && (limit = literal(left)) !== undefined) {
        ref = right.ref;
        mirrored = {lt: 'gt', le: 'ge', gt: 'lt', ge: 'le'}[op ?? ''];
    } else {
        return undefined;
    }
    switch (mirrored) {
        case 'ge':
            return {path: ref, lower: {limit, inclusive: true}};
        case 'gt':
            return {path: ref, lower: {limit, inclusive: false}};
        case 'le':
            return {path: ref, upper: {limit, inclusive: true}};
        case 'lt':
            return {path: ref, upper: {limit, inclusive: false}};
        default:
            return undefined;
    }
}

/**
 * The declared numeric bound that refused, read from a violation's facts — a `contract.checked` verdict's
 * `facts`, a `violation` observation event's `violation`, or {@link violationFromCheck}'s output — or
 * `undefined` when the refusal was anything else. See the module note for what it can and cannot say.
 */
export function numericBoundOf(facts: ViolationFacts): NumericBound | undefined {
    if (facts.constraint === 'relation.compare') return compareBound(facts.params);
    if (facts.constraint === 'relation.satisfies') {
        const {operand, descriptor} = facts.params as {operand?: unknown; descriptor?: SerializedConstraint};
        if (!isRef(operand) || !descriptor || typeof descriptor !== 'object') return undefined;
        const sides = sidesOf(descriptor.constraint, descriptor.params ?? {});
        return sides ? {path: operand.ref, ...sides} : undefined;
    }

    // A value descriptor: the innermost rule a composite named, else the rule itself. A sub-path with no
    // `rejectedBy` (a missing required field) is the composite's own refusal, never a bound.
    const inner = facts.path && facts.path.length > 0 ? facts.rejectedBy : undefined;
    if (facts.path && facts.path.length > 0 && !inner) return undefined;
    const sides = inner
        ? sidesOf(inner.constraint, inner.params ?? {})
        : sidesOf(facts.constraint, facts.params);
    if (!sides) return undefined;
    const root: Array<string | number> =
        facts.parameterIndex === RETURN_INDEX ? ['result'] : ['args', facts.parameterIndex];
    return {path: [...root, ...(facts.path ?? [])], ...sides};
}
