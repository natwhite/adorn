/**
 * Reified pre/postconditions: a descriptor checked against the call's bindings (DEC-098, axiform GAP-002).
 *
 * A relational clause (`Contracts/relation`, or any descriptor a consumer defines over the same record) is
 * stored in the EXISTING precondition/postcondition bands, not in a band of its own. It becomes a
 * {@link Precondition}/{@link Postcondition} whose predicate is derived from the descriptor and whose
 * `relation` field keeps the descriptor itself. So the ordering, the `capture` snapshot (DEC-092), the
 * verdict `id`, the fuzz oracle, and the violation policy treat it exactly as they treat a closure — there is
 * one evaluator per band — while the projections and the violation facts can read what the clause checks.
 *
 * Bindings: `{args}` before the call; `{result, args}` after it, plus `old` when the clause has a `capture`.
 */

import type {ConstraintDescriptor, ConstraintKind, ConstraintParams, JsonValue} from './Descriptor';
import type {Postcondition, Precondition} from './ContractRegistry';

/** What a reified precondition is checked against. */
export interface RequiresBindings {
    readonly args: ReadonlyArray<unknown>;
}

/** What a reified postcondition is checked against. `old` is present only when the clause has a `capture`. */
export interface EnsuresBindings {
    readonly result: unknown;
    readonly args: ReadonlyArray<unknown>;
    readonly old?: unknown;
}

/** A descriptor rather than a closure or an options object: it carries identity, params, and `toJSON`. */
export function isDescriptor(value: unknown): value is ConstraintDescriptor<ConstraintParams, unknown> {
    return (
        !!value &&
        typeof value === 'object' &&
        typeof (value as {constraint?: unknown}).constraint === 'string' &&
        typeof (value as {predicate?: unknown}).predicate === 'function' &&
        typeof (value as {toJSON?: unknown}).toJSON === 'function'
    );
}

/**
 * The binding roots a descriptor's params refer to, found by walking the serialised params for the
 * reference shape `{ref: [root, ...]}` (the built-in vocabulary's operands). A consumer-defined descriptor
 * that reads the bindings another way simply reports none, and is not checked here.
 */
function rootsReferenced(value: JsonValue | undefined, found: Set<string>): Set<string> {
    if (Array.isArray(value)) {
        value.forEach(v => rootsReferenced(v, found));
    } else if (value !== null && typeof value === 'object') {
        const ref = value.ref;
        if (Array.isArray(ref) && typeof ref[0] === 'string') found.add(ref[0]);
        Object.keys(value).forEach(k => rootsReferenced(value[k], found));
    }
    return found;
}

function checkRoots(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    allowed: ReadonlyArray<string>,
    where: string,
): void {
    for (const root of rootsReferenced(relation.toJSON().params, new Set())) {
        if (!allowed.includes(root)) {
            throw new TypeError(
                root === 'old'
                    ? `${where}: the clause reads Old(...), so it needs a \`capture\` to say what to snapshot ` +
                          'at call entry (DEC-092)'
                    : `${where}: a clause here can read ${allowed.join(', ')}, not ${root}`,
            );
        }
    }
}

/** Build the precondition record for a reified clause, checked against `{args}`. */
export function relationalPrecondition(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    options: {readonly description?: string; readonly id?: string} = {},
    where = 'requires',
): Precondition {
    if (!isDescriptor(relation)) throw new TypeError(`${where}: expected a descriptor`);
    checkRoots(relation, ['args'], where);
    return {
        predicate: (...args: unknown[]) => relation.predicate({args} satisfies RequiresBindings),
        description: options.description ?? relation.describe(),
        ...(options.id !== undefined ? {id: options.id} : {}),
        relation,
    };
}

/** Build the postcondition record for a reified clause, checked against `{result, args, old?}`. */
export function relationalPostcondition(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    options: {
        readonly description?: string;
        readonly id?: string;
        readonly capture?: (...args: any[]) => unknown;
    } = {},
    where = 'ensures',
): Postcondition {
    if (!isDescriptor(relation)) throw new TypeError(`${where}: expected a descriptor`);
    const {capture} = options;
    if (capture !== undefined && typeof capture !== 'function') {
        throw new TypeError(`${where}: \`capture\` must be a (...args) => value function when provided`);
    }
    checkRoots(relation, capture ? ['result', 'args', 'old'] : ['result', 'args'], where);
    const base = {
        description: options.description ?? relation.describe(),
        ...(options.id !== undefined ? {id: options.id} : {}),
        relation,
    };
    return capture
        ? {
              ...base,
              capture,
              predicate: (result: unknown, old: unknown, ...args: unknown[]) =>
                  relation.predicate({result, args, old} satisfies EnsuresBindings),
          }
        : {
              ...base,
              predicate: (result: unknown, ...args: unknown[]) =>
                  relation.predicate({result, args} satisfies EnsuresBindings),
          };
}

/**
 * The identity half of a violation's facts for a pre/postcondition: the relation's own when the clause is
 * reified, the `_OTHER` sentinel with the author's description when it is a closure (SMELL-14).
 */
export function clauseIdentity(clause: Precondition | Postcondition): {
    readonly constraint: string;
    readonly kind: ConstraintKind;
    readonly params: ConstraintParams;
    readonly expectation: string;
} {
    const {relation} = clause;
    return relation
        ? {
              constraint: relation.constraint,
              kind: relation.kind,
              params: relation.params,
              expectation: clause.description ?? relation.describe(),
          }
        : {constraint: '_OTHER', kind: 'generic', params: {}, expectation: clause.description || ''};
}
