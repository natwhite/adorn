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
import {isMadeDescriptor} from './Descriptor';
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

/**
 * A descriptor rather than a closure or an options object: one this copy of adorn made (DEC-164). It used to be
 * known by its shape (a `constraint` string, a `predicate` and a `toJSON` function), so a copy of a real descriptor
 * with its `predicate` replaced was taken as the check while it described the real one (Hence REVIEW-46 finding 1).
 */
export function isDescriptor(value: unknown): value is ConstraintDescriptor<ConstraintParams, unknown> {
    return isMadeDescriptor(value);
}

/**
 * Whether `value` has a descriptor's shape (`constraint`, `predicate`, `toJSON`) without being one this copy of adorn
 * made (DEC-164): a copy, a hand-made object, or a descriptor of another loaded copy. Read by descriptor, running no
 * getter, so asking runs none of the value's code. Used only to word a refusal.
 */
export function looksLikeDescriptor(value: unknown): boolean {
    if (value === null || typeof value !== 'object' || isMadeDescriptor(value)) return false;
    const data = (key: string): unknown => {
        const d = Object.getOwnPropertyDescriptor(value, key);
        return d && 'value' in d ? d.value : undefined;
    };
    return typeof data('constraint') === 'string' && typeof data('predicate') === 'function';
}

/** The refusal for a value shaped like a descriptor that adorn did not make (DEC-164). */
export function notMadeHere(where: string): TypeError {
    return new TypeError(
        `${where} is shaped like a constraint descriptor but was not made by this copy of adorn (a copy or spread of ` +
            "one, a hand-made object, or another copy's descriptor). A descriptor is known by where it came from: make " +
            'it with a factory (NumberContracts.GreaterThanEqual(0)) or defineConstraint, or rebuild one with ' +
            'constraintFromJSON(d.toJSON()) (DEC-164).',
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

/** The reference an operand position holds (`{ref: [root, ...]}`); a `{value}` holds none. */
function operandRef(operand: JsonValue | undefined, onRef: (ref: ReadonlyArray<JsonValue>) => void): void {
    const ref = asRecord(operand)?.ref;
    if (Array.isArray(ref)) onRef(ref);
}

/**
 * Every reference a serialised clause holds. Only the operand and child-clause positions of the built-in
 * constraints are walked (`relation.compare` and `relation.time` left/right, `relation.satisfies` operand,
 * `relation.all`/`any` clauses, `relation.not` clause, `relation.implies` if/then), recursing through
 * serialised children. A `{value}` literal is data, never a reference, and a constraint adorn does not own
 * (a consumer's, or the value descriptor inside `Satisfies`) reports none: its params are its own.
 */
function walkRefs(clause: JsonValue | undefined, onRef: (ref: ReadonlyArray<JsonValue>) => void): void {
    const node = asRecord(clause);
    const params = asRecord(node?.params);
    if (!node || !params) return;
    switch (node.constraint) {
        case 'relation.compare':
        case 'relation.time':
            operandRef(params.left, onRef);
            operandRef(params.right, onRef);
            break;
        case 'relation.satisfies':
            operandRef(params.operand, onRef);
            break;
        case 'relation.all':
        case 'relation.any':
            if (Array.isArray(params.clauses)) params.clauses.forEach(c => walkRefs(c, onRef));
            break;
        case 'relation.not':
            walkRefs(params.clause, onRef);
            break;
        case 'relation.implies':
            walkRefs(params.if, onRef);
            walkRefs(params.then, onRef);
            break;
    }
}

/** The binding roots a serialised clause refers to. */
function rootsReferenced(clause: JsonValue | undefined, found: Set<string>): Set<string> {
    walkRefs(clause, ref => {
        if (typeof ref[0] === 'string') found.add(ref[0]);
    });
    return found;
}

/**
 * The argument positions a reified clause reads (`Arg(i)`, at any depth of the built-in vocabulary), ascending.
 * A consumer's relation reports none: its params are its own, so what it reads is not data adorn can see.
 */
export function argumentsReferenced(relation: ConstraintDescriptor<ConstraintParams, unknown>): number[] {
    const found = new Set<number>();
    const {constraint, params} = relation.toJSON();
    walkRefs({constraint, params}, ref => {
        if (ref[0] === 'args' && typeof ref[1] === 'number') found.add(ref[1]);
    });
    return [...found].sort((a, b) => a - b);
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
