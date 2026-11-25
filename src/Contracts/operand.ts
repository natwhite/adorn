/**
 * The operands of a relational clause (DEC-098): how a clause names a value in the call's bindings, reads it,
 * and renders it. Internal — `RelationContracts` re-exports the types and builds the operands (`Result`,
 * `Arg`, `Old`, `Value`); this module exists so every clause family over the bindings (`RelationContracts`'s
 * comparisons, `TimeContracts`' time comparisons, DEC-103) reads a reference with one rule, not two copies.
 */

import {JsonPrimitive, JsonValue} from '../Core/Descriptor';

/** The roots a reference may start from. `old` exists only for a postcondition with a `capture`. */
export type BindingRoot = 'result' | 'args' | 'old';

/**
 * A path into the call's bindings, root first: `['args', 0, 'limit']`. Type aliases with mutable members, so
 * an operand is assignable to `JsonValue` and can ride in params (the `SerializedConstraint` precedent).
 */
export type ReferenceOperand = {ref: Array<string | number>};
/** A literal JSON value. */
export type ValueOperand = {value: JsonValue};
/** One side of a comparison, as stored in params. */
export type Operand = ReferenceOperand | ValueOperand;
/** What a comparison accepts: an operand, or a JSON primitive used as a literal. */
export type OperandInput = Operand | JsonPrimitive;

const ROOTS: ReadonlyArray<BindingRoot> = ['result', 'args', 'old'];

export const isIndex = (segment: unknown): segment is number =>
    typeof segment === 'number' && Number.isInteger(segment) && segment >= 0;

export function checkPath(path: ReadonlyArray<unknown>, where: string): void {
    path.forEach((segment, i) => {
        if (typeof segment !== 'string' && !isIndex(segment)) {
            throw new TypeError(
                `${where}: path segment ${i} must be a property name or a non-negative integer index`,
            );
        }
    });
}

/** Validate an operand input and copy it into its stored form. */
export function toOperand(input: OperandInput, where: string): Operand {
    if (input === null || typeof input !== 'object') {
        if (typeof input === 'function' || typeof input === 'symbol' || typeof input === 'bigint') {
            throw new TypeError(`${where}: an operand must be a reference, Value(...), or a JSON primitive`);
        }
        return {value: input};
    }
    if (Array.isArray((input as ReferenceOperand).ref)) {
        const ref = (input as ReferenceOperand).ref;
        if (!ROOTS.includes(ref[0] as BindingRoot)) {
            throw new TypeError(`${where}: a reference must start at one of ${ROOTS.join(', ')}`);
        }
        checkPath(ref.slice(1), where);
        if (ref[0] === 'args' && !isIndex(ref[1])) {
            throw new TypeError(`${where}: an args reference needs an argument index, e.g. Arg(0)`);
        }
        return {ref: [...ref]};
    }
    if ('value' in input) return {value: (input as ValueOperand).value};
    throw new TypeError(
        `${where}: an operand must be Result(...), Arg(...), Old(...), Value(...), or a JSON primitive`,
    );
}

/** Read a reference from the bindings; own properties only, `undefined` for a path that does not exist. */
function read(bindings: unknown, path: ReadonlyArray<string | number>): unknown {
    let current: unknown = bindings;
    for (const segment of path) {
        if (current === null || typeof current !== 'object') return undefined;
        if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
        current = (current as Record<string | number, unknown>)[segment];
    }
    return current;
}

/** The value an operand names in `bindings`. */
export const evaluate = (operand: Operand, bindings: unknown): unknown =>
    'ref' in operand ? read(bindings, operand.ref) : operand.value;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** An operand as a clause's text renders it: `args[0].limit`, `result`, `"2026-01-01"`. */
export function render(operand: Operand): string {
    if (!('ref' in operand)) return JSON.stringify(operand.value);
    const [root, ...path] = operand.ref;
    return (
        String(root) +
        path
            .map(s =>
                typeof s === 'number' ? `[${s}]` : IDENTIFIER.test(s) ? `.${s}` : `[${JSON.stringify(s)}]`,
            )
            .join('')
    );
}
