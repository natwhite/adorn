/**
 * A normal form for relational clauses (DEC-105, DEC-106), so two clauses that say the same thing in different
 * words compare equal as data: `Not(Any(LessThan(Arg(0), 0), GreaterThan(Arg(0), 9)))` and
 * `All(Not(LessThan(Arg(0), 0)), Not(LessThan(9, Arg(0))))` have one normal form.
 *
 * It is a comparison tool, never a stored form: a clause is enforced, documented and reported as its author
 * wrote it. `normalise` returns an ordinary descriptor (enforceable, describable, serialisable) and
 * {@link sameNormalForm} compares two of them by their JSON. Equal normal forms mean the clauses hold on the
 * same bindings; different ones mean nothing (the rules below are not complete: `LessThan(Arg(0), 1)` and
 * `LessThanEqual(Arg(0), 0)` agree on integers and still differ here).
 *
 * ## The meaning it keeps (DEC-106)
 *
 * Every rewrite keeps `predicate(bindings)` for every bindings record that is **data**: each value a reference
 * reaches is a primitive, an array, or an object whose own properties are enumerable data properties (no
 * getter, proxy, or non-enumerable own property: a decoded JSON request, or a plain object built from one), and
 * every clause the normaliser cannot see into (a `Satisfies`, a consumer's descriptor) is pure and does not
 * throw. On data a relation is two-valued and total, which the reordering rules need. Off it one thing breaks,
 * pinned by a test: a throwing child makes `All`/`Any` order-sensitive (they short-circuit left to right), so
 * sorting and absorbing their children needs the domain. `Equal` is symmetric (the same set of own enumerable
 * keys on both sides, array holes compared), so sorting its operands, like every rule that does not reorder, is
 * exact on any bindings whose reads are pure and do not throw (no stateful getter or proxy trap on the path).
 *
 * ## The rules
 *
 * 1. `Implies(a, b)` → `Any(Not(a), b)`; `Not(Implies(a, b))` → `All(a, Not(b))`.
 * 2. `Not(Not(a))` → `a`; De Morgan: `Not(All(...))` → `Any(Not(...))` and `Not(Any(...))` → `All(Not(...))`.
 * 3. `Not(Equal(a, b))` → `NotEqual(a, b)` and `Not(NotEqual(a, b))` → `Equal(a, b)`.
 * 4. **A negated ordering keeps its `Not`.** `Not(LessThan(a, b))` is NOT `GreaterThanEqual(a, b)`: when the
 *    operands are incomparable (a number and a string, `NaN`, a missing value) every ordering fails, so the
 *    first holds and the second does not. A reference can read anything, so comparability is never known
 *    unless both operands are literals, and then rule 7 folds the comparison instead.
 * 5. `GreaterThan(a, b)` → `LessThan(b, a)` and `GreaterThanEqual(a, b)` → `LessThanEqual(b, a)`: ordering is
 *    antisymmetric on comparable pairs and the comparability test is symmetric.
 * 6. Operands are written canonically: object literals with sorted keys (equality is key-wise), `-0` as `0`
 *    (`-0 === 0`), and a path segment `"3"` as `3` (a property key is a string either way); `Equal` and
 *    `NotEqual` operands are sorted (data domain: equality is symmetric). Ordering operands are never sorted.
 * 7. A comparison of two literals is evaluated and folds to a constant, written as `Equal(true, true)` (always
 *    holds) or `Equal(false, true)` (never holds). adorn has no true/false clause, and a new identity would make
 *    a normal form unreadable to a process that imported only the vocabulary; these two are already in it, and
 *    each is its own normal form.
 * 8. `All`/`Any`: children normalised, nested ones of the same kind flattened, duplicates removed, sorted
 *    (data domain: the predicates are pure and total); a never-holds child makes `All` never hold and an
 *    always-holds one is dropped (dually for `Any`); one child left is that child, none is the constant.
 *
 * A `Satisfies`, a consumer-defined descriptor, or a built-in relation whose params are not the shape the
 * vocabulary builds is opaque: kept exactly as serialised (under a `Not` if one lands on it), and compared by its
 * JSON, which is how adorn identifies a descriptor (DEC-010: the wire form rehydrates to the enforceable one).
 */

import type {
    ConstraintDescriptor,
    ConstraintParams,
    JsonValue,
    SerializedConstraint,
} from '../Core/Descriptor';
import {constraintFromJSON} from '../Core/Descriptor';
import {compareRelation} from './relation';
import type {CompareOp, Operand} from './relation';

/** Anything with a descriptor's wire fields: a descriptor, or its `toJSON()`. */
export type ClauseLike = Pick<SerializedConstraint, 'kind' | 'constraint' | 'params'>;

type Node = SerializedConstraint;

const COMPARE = 'relation.compare';
const ALL = 'relation.all';
const ANY = 'relation.any';
const NOT = 'relation.not';
const IMPLIES = 'relation.implies';

const OPS: ReadonlyArray<CompareOp> = ['eq', 'ne', 'lt', 'le', 'gt', 'ge'];

const compareNode = (op: CompareOp, left: Operand, right: Operand): Node => ({
    kind: 'generic',
    constraint: COMPARE,
    params: {op, left, right},
});
const notNode = (clause: Node): Node => ({kind: 'generic', constraint: NOT, params: {clause}});
const junctionNode = (constraint: string, clauses: Node[]): Node => ({
    kind: 'generic',
    constraint,
    params: {clauses},
});

/** Always holds / never holds (rule 7). */
const TRUE = compareNode('eq', {value: true}, {value: true});
const FALSE = compareNode('eq', {value: false}, {value: true});

const key = (node: Node): string => JSON.stringify(node);
const TRUE_KEY = key(TRUE);
const FALSE_KEY = key(FALSE);

const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);

const isNode = (v: unknown): v is Node =>
    isObject(v) && typeof v.constraint === 'string' && typeof v.kind === 'string' && isObject(v.params);

/** Mirrors `evaluate` in `operand.ts`: an operand with `ref` is a reference, otherwise its `value` is read. */
function isOperand(v: unknown): v is Operand {
    if (!isObject(v)) return false;
    if ('ref' in v) {
        return Array.isArray(v.ref) && v.ref.every(s => typeof s === 'string' || typeof s === 'number');
    }
    return 'value' in v;
}

const INDEX = /^(0|[1-9]\d*)$/;

function canonicalSegment(segment: string | number): string | number {
    if (typeof segment === 'number') return segment === 0 ? 0 : segment; // -0 → 0: both are the key "0"
    return INDEX.test(segment) && Number.isSafeInteger(Number(segment)) ? Number(segment) : segment;
}

function canonicalValue(value: JsonValue): JsonValue {
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value !== null && typeof value === 'object') {
        const out: Record<string, JsonValue> = {};
        for (const k of Object.keys(value).sort()) out[k] = canonicalValue(value[k] as JsonValue);
        return out;
    }
    return value === 0 ? 0 : value;
}

function canonicalOperand(operand: Operand): Operand {
    if ('ref' in operand) {
        const [root, ...path] = operand.ref;
        return {ref: [root, ...path.map(canonicalSegment)]};
    }
    return {value: canonicalValue(operand.value)};
}

/** Rules 5, 6, 7: the normal form of one comparison. */
function comparison(op: CompareOp, left: Operand, right: Operand): Node {
    let l = canonicalOperand(left);
    let r = canonicalOperand(right);
    if (op === 'gt' || op === 'ge') {
        [l, r] = [r, l];
        op = op === 'gt' ? 'lt' : 'le';
    }
    if ((op === 'eq' || op === 'ne') && JSON.stringify(r) < JSON.stringify(l)) [l, r] = [r, l];
    if (!('ref' in l) && !('ref' in r)) {
        // Two literals read nothing from the bindings, so evaluating against an empty record is exact.
        return compareRelation({op, left: l, right: r}).predicate({}) ? TRUE : FALSE;
    }
    return compareNode(op, l, r);
}

function compareParts(node: Node): {op: CompareOp; left: Operand; right: Operand} | undefined {
    const {op, left, right} = node.params;
    return OPS.includes(op as CompareOp) && isOperand(left) && isOperand(right)
        ? {op: op as CompareOp, left, right}
        : undefined;
}

function clausesOf(node: Node): Node[] | undefined {
    const {clauses} = node.params;
    return Array.isArray(clauses) && clauses.every(isNode) ? clauses : undefined;
}

function norm(node: Node): Node {
    switch (node.constraint) {
        case COMPARE: {
            const parts = compareParts(node);
            return parts ? comparison(parts.op, parts.left, parts.right) : node;
        }
        case NOT:
            return isNode(node.params.clause) ? negate(node.params.clause) : node;
        case ALL:
        case ANY: {
            const clauses = clausesOf(node);
            return clauses ? junction(node.constraint, clauses) : node;
        }
        case IMPLIES: {
            const {if: antecedent, then: consequent} = node.params;
            return isNode(antecedent) && isNode(consequent)
                ? junction(ANY, [notNode(antecedent), consequent])
                : node;
        }
        default:
            return node;
    }
}

/** The normal form of `Not(node)` (rules 1–4). */
function negate(node: Node): Node {
    switch (node.constraint) {
        case COMPARE: {
            const parts = compareParts(node);
            if (!parts) break;
            if (parts.op === 'eq' || parts.op === 'ne') {
                return comparison(parts.op === 'eq' ? 'ne' : 'eq', parts.left, parts.right);
            }
            const inner = comparison(parts.op, parts.left, parts.right);
            if (inner === TRUE) return FALSE;
            if (inner === FALSE) return TRUE;
            return notNode(inner); // rule 4
        }
        case NOT:
            if (isNode(node.params.clause)) return norm(node.params.clause);
            break;
        case ALL:
        case ANY: {
            const clauses = clausesOf(node);
            if (clauses) return junction(node.constraint === ALL ? ANY : ALL, clauses.map(notNode));
            break;
        }
        case IMPLIES: {
            const {if: antecedent, then: consequent} = node.params;
            if (isNode(antecedent) && isNode(consequent))
                return junction(ALL, [antecedent, notNode(consequent)]);
            break;
        }
    }
    return notNode(node); // opaque, or a built-in identity with params the vocabulary does not build
}

/** Rule 8. */
function junction(constraint: string, children: Node[]): Node {
    const absorbing = constraint === ALL ? FALSE_KEY : TRUE_KEY;
    const neutral = constraint === ALL ? TRUE_KEY : FALSE_KEY;
    const flat: Node[] = [];
    for (const child of children.map(norm)) {
        if (child.constraint === constraint) flat.push(...(child.params.clauses as Node[]));
        else flat.push(child);
    }
    const unique = new Map<string, Node>();
    for (const child of flat) {
        const k = key(child);
        if (k === absorbing) return constraint === ALL ? FALSE : TRUE;
        if (k !== neutral) unique.set(k, child);
    }
    const sorted = [...unique.keys()].sort().map(k => unique.get(k) as Node);
    if (sorted.length === 0) return constraint === ALL ? TRUE : FALSE;
    if (sorted.length === 1) return sorted[0];
    return junctionNode(constraint, sorted);
}

/**
 * The normal form of a relational clause, as a descriptor that holds on exactly the data bindings the clause
 * holds on (see the module comment for the rules and the domain). Idempotent: a normal form is its own.
 * Throws as `constraintFromJSON` does when the clause names an identity that is not registered.
 */
export function normalise(clause: ClauseLike): ConstraintDescriptor<ConstraintParams, unknown> {
    if (!isNode(clause)) throw new TypeError('normalise: expected a descriptor or its serialised form');
    return constraintFromJSON(
        norm({kind: clause.kind, constraint: clause.constraint, params: clause.params}),
    );
}

/**
 * Whether two clauses have the same normal form. `true` means they hold on the same data bindings; `false`
 * shows nothing (the rules are sound, not complete).
 */
export function sameNormalForm(a: ClauseLike, b: ClauseLike): boolean {
    return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}
