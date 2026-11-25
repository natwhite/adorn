/**
 * Reified pre/postconditions: a descriptor checked against the call's bindings (DEC-098, axiform GAP-002).
 *
 * A relational clause (`Contracts/relation`, or a descriptor a consumer defines over the same record and
 * passes as `{relation: d}`) is stored in the EXISTING precondition/postcondition bands, not in a band of its own. It becomes a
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
 * A descriptor adorn owns as a relation: its `constraint` starts with `relation.` (the `Contracts/relation`
 * vocabulary, and the time comparison `relation.time` of DEC-104). Only these are taken as a clause when
 * passed BARE in `requires`/`ensures`; any other descriptor keeps its pre-DEC-098 meaning there, and is a
 * relation only when passed as `{relation: d}`.
 */
export function isBuiltInRelation(value: unknown): value is ConstraintDescriptor<ConstraintParams, unknown> {
    return isDescriptor(value) && value.constraint.startsWith('relation.');
}

type JsonRecord = {readonly [key: string]: JsonValue};

const asRecord = (value: JsonValue | undefined): JsonRecord | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : undefined;

/** The root of an operand position, when it holds a reference `{ref: [root, ...]}`; a `{value}` holds none. */
function operandRoot(operand: JsonValue | undefined, found: Set<string>): void {
    const ref = asRecord(operand)?.ref;
    if (Array.isArray(ref) && typeof ref[0] === 'string') found.add(ref[0]);
}

/**
 * The binding roots a serialised clause refers to. Only the operand and child-clause positions of the
 * built-in constraints are walked (`relation.compare` and `relation.time` left/right, `relation.satisfies` operand,
 * `relation.all`/`any` clauses, `relation.not` clause, `relation.implies` if/then), recursing through
 * serialised children. A `{value}` literal is data, never a reference, and a constraint adorn does not own
 * (a consumer's, or the value descriptor inside `Satisfies`) reports none: its params are its own.
 */
function rootsReferenced(clause: JsonValue | undefined, found: Set<string>): Set<string> {
    const node = asRecord(clause);
    const params = asRecord(node?.params);
    if (!node || !params) return found;
    switch (node.constraint) {
        case 'relation.compare':
        case 'relation.time':
            operandRoot(params.left, found);
            operandRoot(params.right, found);
            break;
        case 'relation.satisfies':
            operandRoot(params.operand, found);
            break;
        case 'relation.all':
        case 'relation.any':
            if (Array.isArray(params.clauses)) params.clauses.forEach(c => rootsReferenced(c, found));
            break;
        case 'relation.not':
            rootsReferenced(params.clause, found);
            break;
        case 'relation.implies':
            rootsReferenced(params.if, found);
            rootsReferenced(params.then, found);
            break;
    }
    return found;
}

function checkRoots(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    allowed: ReadonlyArray<string>,
    where: string,
): void {
    const {constraint, params} = relation.toJSON();
    for (const root of rootsReferenced({constraint, params}, new Set())) {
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

/**
 * Refuse a single-value descriptor of kind `number` or `string` passed as a relation. `kind` is the domain a
 * descriptor applies to, and a relation is checked against the bindings record, which is always an object, so
 * such a clause could never hold (`{relation: Between(0, 10)}` refuses every call), and its facts would read
 * like a parameter's (RELEASE-REVIEW finding 5). A consumer's relation is defined over that record, so it is
 * kind `generic` and never refused here. A `generic` value descriptor (`Nullable(...)`, `OneOf(...)`) cannot
 * be told apart from one, so it is not refused.
 */
function refuseValueKind(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    where: string,
    pre: boolean,
) {
    if (relation.kind !== 'number' && relation.kind !== 'string') return;
    const target = pre
        ? 'an argument, use RelationContracts.Satisfies(RelationContracts.Arg(i), descriptor) or a parameter constraint'
        : 'the result, use RelationContracts.Satisfies(RelationContracts.Result(), descriptor) or @Returns / ' +
          'contract({returns})';
    throw new TypeError(
        `${where}: "${relation.constraint}" checks a single ${relation.kind}, but a relation is checked against ` +
            `the call's bindings (${pre ? '{args}' : '{result, args}'}), so it could never hold. To check ${target}.`,
    );
}

/** Build the precondition record for a reified clause, checked against `{args}`. */
export function relationalPrecondition(
    relation: ConstraintDescriptor<ConstraintParams, unknown>,
    options: {readonly description?: string; readonly id?: string} = {},
    where = 'requires',
): Precondition {
    if (!isDescriptor(relation)) throw new TypeError(`${where}: expected a descriptor`);
    refuseValueKind(relation, where, true);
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
    refuseValueKind(relation, where, false);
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
