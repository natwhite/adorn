/**
 * `@adorn/test` — boundary candidates read from relational clauses (DEC-110, Axiform handoff C1).
 *
 * A per-position descriptor hands its bounds to the generator (parametric generation, DEC-031), but a relation
 * such as `LessThan(Arg(0, 'x'), 500)` is only ever FILTERED (DEC-058), so the values next to its literal are
 * drawn only by chance. A relation is data (DEC-098), so its literals can be read: `500` gives 499, 500 and 501,
 * and `Equal(Arg(0), 'strict')` gives `'strict'`. They are mixed into the position's arbitrary as a weighted
 * `constantFrom`, which finds edge failures sooner and lets an implication whose premise names a literal be
 * exercised at all (DEC-108's counts show it). A time comparison (`relation.time`, DEC-104) gives its literal and
 * the values one unit either side, read and written as the relation's kind (DEC-122).
 *
 * Soundness is unchanged. A candidate is used only when the value it produces passes every per-position
 * descriptor predicate the position carries (the same predicates enforcement runs, DEC-010); otherwise the base
 * value is kept. The composed tuple then passes through the same `evaluatePreconditions` filter as before
 * (`preconditionGate`), so a candidate that breaks a precondition never reaches the body.
 */

import * as fc from 'fast-check';
import {ConstraintDescriptor, JsonValue} from '../../src/Core/Descriptor';
import {Postcondition, Precondition} from '../../src/Core/ContractRegistry';
import {Arbitrary} from './arbitraries';
import {timeNeighbours} from './formats';

type Literal = string | number | boolean | null;

/** The candidates read for one argument position, or one path into it. */
export interface BoundaryCandidates {
    /** The argument position. */
    readonly index: number;
    /** The path into the argument the relation reads (`[]` for the argument itself). */
    readonly path: ReadonlyArray<string | number>;
    /** The candidate values: the literal and its neighbours. Contract literals, not generated data. */
    readonly values: ReadonlyArray<Literal>;
}

/** A position's candidates plus the predicate a substituted value must pass (internal). */
export interface BoundaryPlan extends BoundaryCandidates {
    readonly accepts: (value: unknown) => boolean;
}

/** One in four draws at a position with candidates takes a candidate; the base keeps the rest. */
const BASE_WEIGHT = 3;
const CANDIDATE_WEIGHT = 1;

const asRecord = (value: JsonValue | undefined): Record<string, JsonValue> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, JsonValue>)
        : undefined;

/** The argument a reference operand reads (`{ref: ['args', i, ...path]}`), or `undefined`. */
function argReference(
    operand: JsonValue | undefined,
): {index: number; path: Array<string | number>} | undefined {
    const ref = asRecord(operand)?.ref;
    if (!Array.isArray(ref) || ref[0] !== 'args') return undefined;
    const index = ref[1];
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return undefined;
    const path = ref.slice(2);
    return path.every(s => typeof s === 'string' || typeof s === 'number')
        ? {index, path: path as Array<string | number>}
        : undefined;
}

function literalOf(operand: JsonValue | undefined): {value: Literal} | undefined {
    const node = asRecord(operand);
    if (!node || !('value' in node)) return undefined;
    const value = node.value;
    return value === null || ['string', 'number', 'boolean'].includes(typeof value)
        ? {value: value as Literal}
        : undefined;
}

/** The adjacent doubles of a non-integer, so a real-valued boundary is straddled exactly. */
function adjacent(x: number, direction: 1 | -1): number {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    const bits = view.getBigUint64(0);
    // For a finite non-zero x, stepping the bit pattern moves away from zero when it grows, so the sign decides.
    const away = x > 0 === (direction === 1);
    view.setBigUint64(0, away ? bits + BigInt(1) : bits - BigInt(1));
    return view.getFloat64(0);
}

/** The literal and its neighbours, by type and operator. */
function neighbours(op: string, value: Literal): Literal[] {
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return [value];
        if (Number.isInteger(value)) return [value - 1, value, value + 1];
        return [adjacent(value, -1), value, adjacent(value, 1)];
    }
    if (typeof value === 'string' && op !== 'eq' && op !== 'ne') {
        // In UTF-16 code-unit order a proper prefix is below the literal and appending U+0000 is just above it.
        return value.length > 0 ? [value.slice(0, -1), value, `${value}\u0000`] : [value, '\u0000'];
    }
    return [value];
}

/** Collect the candidates of one serialised clause, walking the built-in connectives. */
function collect(
    clause: JsonValue | undefined,
    out: Map<string, {index: number; path: Array<string | number>; values: Literal[]}>,
) {
    const node = asRecord(clause);
    const params = asRecord(node?.params);
    if (!node || !params) return;
    switch (node.constraint) {
        case 'relation.compare': {
            const op = String(params.op);
            const pairs: Array<[JsonValue | undefined, JsonValue | undefined]> = [
                [params.left, params.right],
                [params.right, params.left],
            ];
            for (const [refSide, literalSide] of pairs) {
                const ref = argReference(refSide);
                const literal = literalOf(literalSide);
                if (!ref || !literal) continue;
                const key = JSON.stringify([ref.index, ref.path]);
                const entry = out.get(key) ?? {...ref, values: []};
                for (const v of neighbours(op, literal.value)) {
                    if (!entry.values.some(e => Object.is(e, v))) entry.values.push(v);
                }
                out.set(key, entry);
            }
            break;
        }
        case 'relation.time': {
            // A time comparison with a literal (DEC-122): the literal and the values one unit either side of it,
            // read and written as the relation's own kind (a day for a date, a millisecond otherwise).
            const type = String(params.type);
            const op = String(params.op);
            const pairs: Array<[JsonValue | undefined, JsonValue | undefined]> = [
                [params.left, params.right],
                [params.right, params.left],
            ];
            for (const [refSide, literalSide] of pairs) {
                const ref = argReference(refSide);
                const literal = literalOf(literalSide);
                if (!ref || !literal || typeof literal.value !== 'string') continue;
                const key = JSON.stringify([ref.index, ref.path]);
                const entry = out.get(key) ?? {...ref, values: []};
                for (const v of timeNeighbours(type, op, literal.value)) {
                    if (!entry.values.some(e => Object.is(e, v))) entry.values.push(v);
                }
                out.set(key, entry);
            }
            break;
        }
        case 'relation.all':
        case 'relation.any':
            if (Array.isArray(params.clauses)) params.clauses.forEach(c => collect(c, out));
            break;
        case 'relation.not':
            collect(params.clause, out);
            break;
        case 'relation.implies':
            collect(params.if, out);
            collect(params.then, out);
            break;
    }
}

/**
 * Plan the boundary candidates for a unit. `positions[i]` is the descriptors position `i` carries (empty for a
 * gap-filled position). Literals are read from relational pre- AND postconditions, wherever they compare an
 * argument with a literal: an `@Ensures` premise over the arguments names an input boundary too. A whole-argument
 * candidate that no position predicate accepts is dropped here; a path candidate is checked per draw.
 */
export function planBoundaries(
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
    positions: ReadonlyArray<ReadonlyArray<ConstraintDescriptor>>,
): BoundaryPlan[] {
    const found = new Map<string, {index: number; path: Array<string | number>; values: Literal[]}>();
    for (const clause of [...pres, ...posts]) {
        if (!clause.relation || !clause.relation.constraint.startsWith('relation.')) continue;
        const {constraint, params} = clause.relation.toJSON();
        collect({constraint, params} as unknown as JsonValue, found);
    }
    const plans: BoundaryPlan[] = [];
    for (const {index, path, values} of found.values()) {
        if (index >= positions.length) continue;
        const descriptors = positions[index];
        const accepts = (value: unknown) => descriptors.every(d => predicateHolds(d, value));
        const kept = path.length === 0 ? values.filter(v => accepts(v)) : values;
        if (kept.length > 0) plans.push({index, path, values: kept, accepts});
    }
    return plans;
}

function predicateHolds(descriptor: ConstraintDescriptor, value: unknown): boolean {
    try {
        return descriptor.predicate(value) === true;
    } catch {
        return false;
    }
}

/**
 * Replace the value at `path` inside `base` with `candidate`, copying the containers along the path so the
 * base value is not mutated. `undefined` when the path's parent is not a plain object or array in `base`.
 */
function substitute(base: unknown, path: ReadonlyArray<string | number>, candidate: Literal): unknown {
    if (path.length === 0) return candidate;
    if (base === null || typeof base !== 'object') return undefined;
    const proto = Object.getPrototypeOf(base);
    const isArray = Array.isArray(base);
    if (!isArray && proto !== Object.prototype && proto !== null) return undefined;
    const [head, ...rest] = path;
    const inner = substitute((base as Record<string | number, unknown>)[head], rest, candidate);
    if (inner === undefined && rest.length > 0) return undefined;
    const copy: object = isArray ? [...(base as unknown[])] : Object.create(proto);
    // defineProperty, not assignment: an own `__proto__` key must stay a key, not set the prototype.
    const define = (key: string | number, value: unknown) =>
        Object.defineProperty(copy, key, {value, enumerable: true, writable: true, configurable: true});
    if (!isArray) for (const key of Object.keys(base)) define(key, (base as Record<string, unknown>)[key]);
    define(head, inner);
    return copy;
}

/**
 * Mix a position's candidates into its arbitrary. A whole-argument candidate list was already filtered by the
 * position's predicates; a path candidate is substituted into a base draw and kept only if the result passes them.
 */
export function withBoundaries(
    base: Arbitrary<unknown>,
    plans: ReadonlyArray<BoundaryPlan>,
): Arbitrary<unknown> {
    if (plans.length === 0) return base;
    const variants = plans.map(plan =>
        plan.path.length === 0
            ? fc.constantFrom(...plan.values)
            : fc.tuple(base, fc.constantFrom(...plan.values)).map(([value, candidate]) => {
                  let replaced: unknown;
                  try {
                      replaced = substitute(value, plan.path, candidate);
                  } catch {
                      return value; // e.g. a path to an array's non-configurable `length`: keep the base draw
                  }
                  return replaced !== undefined && plan.accepts(replaced) ? replaced : value;
              }),
    );
    return fc.oneof(
        {arbitrary: base, weight: BASE_WEIGHT * variants.length},
        ...variants.map(arbitrary => ({arbitrary, weight: CANDIDATE_WEIGHT})),
    );
}

/** The plans as a result reports them (without the predicate). */
export function boundaryCandidates(plans: ReadonlyArray<BoundaryPlan>): BoundaryCandidates[] {
    return plans.map(({index, path, values}) => ({index, path, values}));
}
