/**
 * Relational clauses as descriptors (DEC-098, axiform GAP-002).
 *
 * A precondition that relates two arguments, or a postcondition that relates the result to the inputs, was
 * expressible only as a closure (`@Requires`/`@Ensures`): enforceable, but with no identity or params, so no
 * document, serialised contract, or violation fact could say what it checks (SMELL-14). This module makes
 * such a clause data. A relation is an ordinary {@link ConstraintDescriptor} whose value is the call's
 * **bindings** record:
 *
 * - before the call (`@Requires`, `contract({requires})`): `{args}`;
 * - after it (`@Ensures`, `contract({ensures})`): `{result, args, old}`, where `old` is what the clause's
 *   `capture` returned at call entry (absent without one — `Core/prestate`, DEC-092).
 *
 * Because it is a descriptor, everything descriptors already have applies unchanged: the predicate is derived
 * from params (DEC-010), `describe()` renders the clause for messages and docs, and `toJSON()` /
 * `constraintFromJSON` round-trip it. A consumer with its own rule language defines a descriptor with
 * `defineConstraint` over the same bindings and passes it as `{relation: d}`; the vocabulary here is the
 * built-in part, and only its `relation.*` clauses may also be passed bare:
 *
 * ```ts
 * import {RelationContracts as R} from 'adorn';
 * R.LessThan(R.Arg(0), R.Arg(1))                                  // args[0] < args[1]
 * R.LessThanEqual(R.Result('total'), R.Arg(0, 'limit'))           // result.total <= args[0].limit
 * R.Implies(R.Equal(R.Arg(0, 'mode'), 'strict'), R.Satisfies(R.Result(), NumberContracts.Integer()))
 * ```
 *
 * ## Semantics (two-valued, total)
 *
 * - A **reference** reads a path from the bindings, own properties only (an inherited name such as
 *   `constructor` is never read, and neither is a class getter: `Result('total')` on an instance whose
 *   `total` is a prototype accessor reads `undefined`). A path that does not exist reads `undefined`.
 * - `Equal`/`NotEqual` compare structurally: primitives by `===` (so `NaN` equals nothing), arrays
 *   element-wise, and plain objects (prototype `Object.prototype` or `null`) key-wise; a `Date` compares by
 *   `getTime()`, so an invalid date equals nothing; every other object (a `Map`, a `Set`, a class instance)
 *   compares by identity. A cyclic value is compared without recursing forever. `NotEqual` is exactly
 *   `Not(Equal)`.
 * - `LessThan` … `GreaterThanEqual` order two numbers (neither `NaN`) or two strings (UTF-16 code-unit order,
 *   JavaScript's own). Any other pair, a missing value included, does not satisfy any ordering, so
 *   `Not(LessThan(a, b))` is not `GreaterThanEqual(a, b)` when the operands are incomparable.
 * - `All`/`Any`/`Not`/`Implies` are the boolean connectives. A clause that throws fails, as every
 *   pre/postcondition predicate does.
 *
 * No arithmetic in v1: `result == args[0] * 2` needs a stated overflow and rounding model, and nothing in
 * adorn has needed it yet. The operand shape leaves room for it.
 */

import {
    ConstraintDescriptor,
    ConstraintParams,
    constraintFromJSON,
    defineConstraint,
    JsonObject,
    JsonValue,
    Predicate,
    SerializedConstraint,
} from '../Core/Descriptor';
import {
    checkPath,
    evaluate,
    isIndex,
    Operand,
    OperandInput,
    ReferenceOperand,
    render,
    toOperand,
    ValueOperand,
} from './operand';

export type {BindingRoot, ReferenceOperand, ValueOperand, Operand, OperandInput} from './operand';

// ---------------------------------------------------------------------------
// Operands (the shapes and the reading rule live in `./operand`, shared with `TimeContracts`)
// ---------------------------------------------------------------------------

/** The call's return value, or a path into it: `Result('total')` reads `result.total`. */
export function Result(...path: Array<string | number>): ReferenceOperand {
    checkPath(path, 'Result');
    return {ref: ['result', ...path]};
}

/** Argument `index`, or a path into it: `Arg(0, 'limit')` reads `args[0].limit`. */
export function Arg(index: number, ...path: Array<string | number>): ReferenceOperand {
    if (!isIndex(index)) throw new TypeError('Arg: `index` must be a non-negative integer');
    checkPath(path, 'Arg');
    return {ref: ['args', index, ...path]};
}

/**
 * The clause's captured pre-state, or a path into it. Valid only in a postcondition that declares a
 * `capture`: `Old('raw')` reads `old.raw`, where `old` is what `capture(...args)` returned at call entry.
 */
export function Old(...path: Array<string | number>): ReferenceOperand {
    checkPath(path, 'Old');
    return {ref: ['old', ...path]};
}

/** A literal value. Needed only for an object or array; a primitive can be passed to a comparison as is. */
export function Value(value: JsonValue): ValueOperand {
    return {value};
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export type CompareOp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';

export interface CompareParams extends JsonObject {
    op: CompareOp;
    left: Operand;
    right: Operand;
}

const SYMBOL: Readonly<Record<CompareOp, string>> = {
    eq: '==',
    ne: '!=',
    lt: '<',
    le: '<=',
    gt: '>',
    ge: '>=',
};

/** An object compared key by key: its prototype is `Object.prototype` or `null`. */
function isPlainObject(value: object): boolean {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/**
 * Structural equality. Arrays compare element-wise and plain objects key-wise; a `Date` compares by
 * `getTime()`, so an invalid date equals nothing (as `NaN`); every other object compares by identity.
 * `seen` holds the pairs already under comparison, so a cyclic pair is not walked again (it is assumed equal
 * while its other parts decide) and a cyclic value cannot overflow the stack.
 */
function same(a: unknown, b: unknown, seen: Map<object, Set<object>> = new Map()): boolean {
    if (a instanceof Date || b instanceof Date) {
        if (!(a instanceof Date && b instanceof Date)) return false;
        return a.getTime() === b.getTime();
    }
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const arrays = Array.isArray(a);
    if (arrays !== Array.isArray(b)) return false;
    if (!arrays && !(isPlainObject(a) && isPlainObject(b))) return false;

    let partners = seen.get(a);
    if (partners?.has(b)) return true;
    if (!partners) seen.set(a, (partners = new Set()));
    partners.add(b);

    if (arrays) {
        const left = a as unknown[];
        const right = b as unknown[];
        if (left.length !== right.length) return false;
        // An index loop, not `every`: `every` skips holes, so `[, 1]` equalled `[2, 1]` one way round and not
        // the other (RELEASE-REVIEW finding 6). A hole reads `undefined`, as a reference to it does.
        for (let i = 0; i < left.length; i++) {
            if (!same(left[i], right[i], seen)) return false;
        }
        return true;
    }
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    // The same set of own enumerable keys on both sides: equal counts, and every left key an own ENUMERABLE key
    // of the right (a non-enumerable own property on one side must not match, or Equal is not symmetric).
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every(k => Object.prototype.propertyIsEnumerable.call(right, k) && same(left[k], right[k], seen))
    );
}

/** -1/0/1 for two numbers (neither NaN) or two strings; `undefined` for any other pair. */
function order(a: unknown, b: unknown): number | undefined {
    const comparable =
        (typeof a === 'number' && typeof b === 'number' && !Number.isNaN(a) && !Number.isNaN(b)) ||
        (typeof a === 'string' && typeof b === 'string');
    if (!comparable) return undefined;
    return (a as number | string) < (b as number | string)
        ? -1
        : (a as number | string) > (b as number | string)
          ? 1
          : 0;
}

const HOLDS: Readonly<Record<CompareOp, (a: unknown, b: unknown) => boolean>> = {
    eq: (a, b) => same(a, b),
    ne: (a, b) => !same(a, b),
    lt: (a, b) => (order(a, b) ?? 0) < 0,
    le: (a, b) => {
        const o = order(a, b);
        return o !== undefined && o <= 0;
    },
    gt: (a, b) => (order(a, b) ?? 0) > 0,
    ge: (a, b) => {
        const o = order(a, b);
        return o !== undefined && o >= 0;
    },
};

export const compareRelation = defineConstraint<CompareParams>({
    kind: 'generic',
    constraint: 'relation.compare',
    // `op` is checked by an own-property lookup, at construction and at rehydration: an inherited name
    // (`constructor`, `toString`) would otherwise be called as the comparison and its truthy result make the
    // clause always hold, and an unknown one would throw on every call (RELEASE-REVIEW finding 4).
    derive: ({op, left, right}) => {
        if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(HOLDS, op)) {
            throw new TypeError(`relation.compare: unknown operator ${String(op)}`);
        }
        const holds = HOLDS[op];
        return bindings => holds(evaluate(left, bindings), evaluate(right, bindings));
    },
    describe: ({op, left, right}) => `${render(left)} ${SYMBOL[op]} ${render(right)}`,
});

function compare(op: CompareOp, name: string, left: OperandInput, right: OperandInput) {
    return compareRelation({op, left: toOperand(left, name), right: toOperand(right, name)});
}

/** `left == right`, structurally. */
export const Equal = (left: OperandInput, right: OperandInput) => compare('eq', 'Equal', left, right);
/** `left != right`, structurally — exactly `Not(Equal(left, right))`. */
export const NotEqual = (left: OperandInput, right: OperandInput) => compare('ne', 'NotEqual', left, right);
/** `left < right`, for two numbers or two strings. */
export const LessThan = (left: OperandInput, right: OperandInput) => compare('lt', 'LessThan', left, right);
/** `left <= right`, for two numbers or two strings. */
export const LessThanEqual = (left: OperandInput, right: OperandInput) =>
    compare('le', 'LessThanEqual', left, right);
/** `left > right`, for two numbers or two strings. */
export const GreaterThan = (left: OperandInput, right: OperandInput) =>
    compare('gt', 'GreaterThan', left, right);
/** `left >= right`, for two numbers or two strings. */
export const GreaterThanEqual = (left: OperandInput, right: OperandInput) =>
    compare('ge', 'GreaterThanEqual', left, right);

// ---------------------------------------------------------------------------
// A descriptor applied to one operand
// ---------------------------------------------------------------------------

export interface SatisfiesParams extends JsonObject {
    operand: Operand;
    descriptor: SerializedConstraint;
}

export const satisfiesRelation = defineConstraint<SatisfiesParams>({
    kind: 'generic',
    constraint: 'relation.satisfies',
    derive: ({operand, descriptor}) => {
        const predicate = constraintFromJSON(descriptor).predicate;
        return bindings => predicate(evaluate(operand, bindings));
    },
    describe: ({operand, descriptor}) => `${render(operand)} is ${constraintFromJSON(descriptor).describe()}`,
});

/**
 * `operand` satisfies a value descriptor: `Satisfies(Result('id'), StringContracts.Uuid())`. The bridge
 * from the single-value vocabulary to a clause, mostly useful under `Implies`.
 */
export function Satisfies(
    operand: OperandInput,
    descriptor: ConstraintDescriptor<ConstraintParams, unknown>,
) {
    return satisfiesRelation({
        operand: toOperand(operand, 'Satisfies'),
        descriptor: serialized(descriptor, 'Satisfies'),
    });
}

// ---------------------------------------------------------------------------
// Connectives
// ---------------------------------------------------------------------------

export interface ClausesParams extends JsonObject {
    clauses: SerializedConstraint[];
}
export interface NotParams extends JsonObject {
    clause: SerializedConstraint;
}
export interface ImpliesParams extends JsonObject {
    if: SerializedConstraint;
    then: SerializedConstraint;
}

const CONNECTIVES = new Set(['relation.all', 'relation.any', 'relation.implies']);

/** Describe a child clause, parenthesised when it is itself a connective so the reading stays unambiguous. */
function child(clause: SerializedConstraint): string {
    const text = constraintFromJSON(clause).describe();
    return CONNECTIVES.has(clause.constraint) ? `(${text})` : text;
}

const predicates = (clauses: ReadonlyArray<SerializedConstraint>): Predicate[] =>
    clauses.map(c => constraintFromJSON(c).predicate);

export const allRelation = defineConstraint<ClausesParams>({
    kind: 'generic',
    constraint: 'relation.all',
    derive: ({clauses}) => {
        const each = predicates(clauses);
        return bindings => each.every(p => p(bindings));
    },
    describe: ({clauses}) => clauses.map(child).join(' and '),
});

export const anyRelation = defineConstraint<ClausesParams>({
    kind: 'generic',
    constraint: 'relation.any',
    derive: ({clauses}) => {
        const each = predicates(clauses);
        return bindings => each.some(p => p(bindings));
    },
    describe: ({clauses}) => clauses.map(child).join(' or '),
});

export const notRelation = defineConstraint<NotParams>({
    kind: 'generic',
    constraint: 'relation.not',
    derive: ({clause}) => {
        const inner = constraintFromJSON(clause).predicate;
        return bindings => !inner(bindings);
    },
    describe: ({clause}) => `not (${constraintFromJSON(clause).describe()})`,
});

export const impliesRelation = defineConstraint<ImpliesParams>({
    kind: 'generic',
    constraint: 'relation.implies',
    derive: params => {
        const antecedent = constraintFromJSON(params.if).predicate;
        const consequent = constraintFromJSON(params.then).predicate;
        return bindings => !antecedent(bindings) || consequent(bindings);
    },
    describe: params => `if ${child(params.if)} then ${child(params.then)}`,
});

function serialized(
    clause: ConstraintDescriptor<ConstraintParams, unknown>,
    where: string,
): SerializedConstraint {
    if (!clause || typeof clause.toJSON !== 'function' || typeof clause.predicate !== 'function') {
        throw new TypeError(
            `${where}: expected a descriptor (e.g. RelationContracts.LessThan(...)). A closure carries no ` +
                'identity or params and cannot be composed (DEC-050).',
        );
    }
    return clause.toJSON();
}

function clauseList(clauses: ReadonlyArray<ConstraintDescriptor<ConstraintParams, unknown>>, where: string) {
    if (clauses.length === 0) {
        // An empty conjunction holds vacuously and an empty disjunction never does; both are almost always a
        // mistake, so refuse them rather than ship a clause that checks nothing (or everything).
        throw new TypeError(`${where}: needs at least one clause`);
    }
    return clauses.map(c => serialized(c, where));
}

/** Every clause holds. */
export function All(...clauses: Array<ConstraintDescriptor<ConstraintParams, unknown>>) {
    return allRelation({clauses: clauseList(clauses, 'All')});
}

/** At least one clause holds. */
export function Any(...clauses: Array<ConstraintDescriptor<ConstraintParams, unknown>>) {
    return anyRelation({clauses: clauseList(clauses, 'Any')});
}

/** The clause does not hold. */
export function Not(clause: ConstraintDescriptor<ConstraintParams, unknown>) {
    return notRelation({clause: serialized(clause, 'Not')});
}

/** When `antecedent` holds, `consequent` must too; when it does not, the clause holds. */
export function Implies(
    antecedent: ConstraintDescriptor<ConstraintParams, unknown>,
    consequent: ConstraintDescriptor<ConstraintParams, unknown>,
) {
    return impliesRelation({if: serialized(antecedent, 'Implies'), then: serialized(consequent, 'Implies')});
}
