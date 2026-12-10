/**
 * `@Requires` — a cross-parameter precondition on a method (IDEA-26 / DEC-057).
 *
 * The input-side twin of `@Ensures`. It records a closure `(...args) => boolean` into
 * `ContractRegistry`'s precondition band and returns the method untouched; the class-level `@Contract()`
 * (or per-method `@Validate()`) installs enforcement, which runs the closure **before** the method,
 * under the method's `trust` and blaming the **caller** — exactly where a per-position parameter
 * constraint runs. Like `@Ensures`, it is a closure: enforceable and fuzzable but **not** projectable
 * (it relates several parameters and carries no identity/params), so a `@Requires`-only method emits
 * nothing into docs or schema — the accepted `@Ensures`/SMELL-14 trade, applied to the input side.
 *
 * ```ts
 * @Contract()
 * class Booking {
 *     @Requires((start, end) => start < end, 'start is before end')
 *     reserve(start: number, end: number) { ... }
 * }
 * ```
 *
 * The predicate receives the method's arguments in order. Same decorator-ordering caveat as `@Ensures`:
 * with the per-method `@Validate()`, `@Requires` must sit **below** it (applied first) to be seen; the
 * class-level `@Contract()` runs last and is order-safe. Forgetting `@Contract()`/`@Validate()` leaves
 * the precondition recorded-but-unenforced and fires the standard development-mode warning.
 *
 * The clause may instead be a **relation** (DEC-098) — a descriptor checked against `{args}` — which is
 * enforced the same way and, unlike a closure, appears in generated docs and in violation facts:
 *
 * ```ts
 * @Requires(RelationContracts.LessThan(RelationContracts.Arg(0), RelationContracts.Arg(1)))
 * reserve(start: number, end: number) { ... }
 * ```
 */

import {askToWrite, askedOnApply} from '../Core/callRecorder';
import {ConstraintDescriptor, ConstraintParams} from '../Core/Descriptor';
import {
    CONSTRUCTOR_KEY,
    constructorClauseHost,
    MethodKey,
    Precondition,
    PreconditionPredicate,
    recordPrecondition,
} from '../Core/ContractRegistry';
import {isBuiltInRelation, isDescriptor, relationalPrecondition} from '../Core/relations';
import {notePendingContract} from '../Adapters/legacy/ContractDiagnostics';

type Relation = ConstraintDescriptor<ConstraintParams, unknown>;

/**
 * The options form of {@link Requires} for a relation (DEC-098): any descriptor checked against `{args}`, a
 * consumer-defined one included. A built-in `RelationContracts` clause may also be passed bare.
 */
export interface RequiresRelationOptions {
    readonly relation: Relation;
    readonly description?: string;
}

/**
 * Record a cross-parameter precondition on the decorated method.
 *
 * @param predicate   `(...args) => boolean` returning `true` when the call's arguments are acceptable; a
 *                    built-in `RelationContracts` clause over `{args}` (DEC-098); or `{relation, description?}`
 *                    for any relation descriptor, a consumer-defined one included.
 * @param description optional human phrase used in the violation message, e.g. "start is before end". A
 *                    relation defaults to its own `describe()`.
 */
export function Requires(
    predicate: PreconditionPredicate | Relation | RequiresRelationOptions,
    description?: string,
): MethodDecorator & ClassDecorator {
    askToWrite('@Requires');
    let clause: Precondition;
    if (typeof predicate === 'function') {
        clause = {predicate, description};
    } else if (isBuiltInRelation(predicate)) {
        clause = relationalPrecondition(predicate, {description}, '@Requires');
    } else if (isDescriptor(predicate)) {
        // Refused before DEC-098 too (it is not a function); a consumer's relation is passed as an option. A
        // single-value descriptor (kind number/string) would never hold as a relation, so it is pointed at
        // Satisfies instead (RELEASE-REVIEW finding 5).
        throw new TypeError(
            `@Requires: the descriptor "${predicate.constraint}" is not a built-in relation (RelationContracts). ` +
                (predicate.kind === 'number' || predicate.kind === 'string'
                    ? 'It checks a single value: to check an argument, use ' +
                      '@Requires(RelationContracts.Satisfies(RelationContracts.Arg(i), descriptor)) or a parameter constraint.'
                    : 'To check it against {args}, pass it as @Requires({relation: descriptor}).'),
        );
    } else if (predicate && typeof predicate === 'object' && 'relation' in predicate) {
        clause = relationalPrecondition(
            predicate.relation,
            {description: predicate.description ?? description},
            '@Requires',
        );
    } else {
        throw new TypeError(
            '@Requires: expected a (...args) => boolean predicate, a RelationContracts clause, or {relation}',
        );
    }

    return askedOnApply(
        '@Requires',
        function (target: object, propertyKey?: MethodKey, descriptor?: PropertyDescriptor) {
            // On a class (DEC-128): a construction precondition over the constructor's arguments. `@Contract()`, written
            // above it, installs it; one written below it would run after the install, and is refused.
            if (propertyKey === undefined && descriptor === undefined && typeof target === 'function') {
                const host = constructorClauseHost(target, '@Requires');
                recordPrecondition(host, CONSTRUCTOR_KEY, clause, 'prepend');
                notePendingContract(host, CONSTRUCTOR_KEY);
                return undefined;
            }
            if (!descriptor || typeof descriptor.value !== 'function') {
                throw new TypeError(
                    `@Requires must be applied to a method or a class; ${String(propertyKey)} is not a method.`,
                );
            }

            // 'prepend' — method decorators stack bottom-up under __decorate, so prepending lands multiple
            // @Requires on one method in declaration order (DEC-015/DEC-017), matching @Ensures.
            recordPrecondition(target, propertyKey as MethodKey, clause, 'prepend');
            notePendingContract(target, propertyKey as MethodKey);

            return descriptor; // unchanged — recording only, no wrapper installed here
        },
    ) as MethodDecorator & ClassDecorator;
}
