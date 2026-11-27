/**
 * `@adorn/test` — the opt-in determinism oracle (DEC-109, Axiform handoff F1).
 *
 * With `determinism: true`, every generated case whose contract check is clean is run a SECOND time, on a deep
 * clone of the same arguments (and, for an instance method, a fresh `subject()`), and the two results are
 * compared with the structural equality relations use (`Contracts/equality`, the one `Equal` is defined by). A
 * difference means the body depends on something other than its arguments: time, randomness, shared or static
 * state. It is a finding of its own kind (`nondeterministic-result`), never a contract finding, so DEC-034's
 * "the contract oracle flags an input exactly when the enforced wrapper throws" is unchanged.
 *
 * It compares only what it can compare honestly. An input that is not plain data (a class instance, a function,
 * a `Map`, a `Date` subclass, an object with a symbol key or an accessor property) cannot be cloned without
 * changing what the body sees, so that case is not run twice; a result that is
 * not plain data (a class instance compares by identity, `NaN` equals nothing) cannot be compared by value, so it
 * is counted as not comparable. Both are reported as counts, never as a pass.
 */

import {isPlainObject, same} from '../../src/Contracts/equality';

/** What a determinism-checked run reports: how many cases were compared, and how many could not be. */
export interface DeterminismReport {
    /** Cases whose two results were compared structurally. */
    readonly compared: number;
    /** Cases run twice whose results are not plain data (class instances, functions, `NaN`, ...): not compared. */
    readonly notComparable: number;
    /** Cases whose arguments are not plain data, so no faithful clone exists: not run twice. */
    readonly notCloneable: number;
}

/** The mutable tally a run carries; `live` turns off at the first failing case, as the premise tally does. */
export interface DeterminismTally {
    live: boolean;
    compared: number;
    notComparable: number;
    notCloneable: number;
}

export function determinismTally(): DeterminismTally {
    return {live: true, compared: 0, notComparable: 0, notCloneable: 0};
}

export function determinismReport(tally: DeterminismTally): DeterminismReport {
    const {compared, notComparable, notCloneable} = tally;
    return {compared, notComparable, notCloneable};
}

/** Returned by {@link cloneArgs} when the arguments are not plain data. */
export const NOT_CLONEABLE: unique symbol = Symbol('not cloneable');

/**
 * Plain data: a primitive other than a symbol, a plain array (prototype `Array.prototype`), a plain object
 * (prototype `Object.prototype` or `null`), or a `Date` (prototype exactly `Date.prototype`, no own properties),
 * all the way down, where every own property is an ordinary data property (string-keyed, enumerable, writable,
 * configurable; an array's `length` need only be writable) on an extensible object. That is exactly what {@link clone}
 * reproduces: a symbol key, an accessor, a non-enumerable or read-only property, a frozen or sealed object, or a
 * subclass prototype would be lost or changed by the copy, so an object with any of them is not plain data.
 * With `comparable`, `NaN` and an invalid `Date` are excluded too, since structural equality says neither
 * equals itself.
 */
function isPlainData(value: unknown, comparable: boolean, seen: Set<object> = new Set()): boolean {
    switch (typeof value) {
        case 'number':
            return !comparable || !Number.isNaN(value);
        case 'string':
        case 'boolean':
        case 'bigint':
        case 'undefined':
            return true;
        case 'object':
            break;
        default:
            return false; // function, symbol
    }
    if (value === null) return true;
    if (seen.has(value)) return true;
    const proto: unknown = Object.getPrototypeOf(value);
    if (value instanceof Date) {
        return (
            proto === Date.prototype &&
            Reflect.ownKeys(value).length === 0 &&
            Object.isExtensible(value) &&
            (!comparable || !Number.isNaN(value.getTime()))
        );
    }
    const array = Array.isArray(value);
    if (array ? proto !== Array.prototype : !isPlainObject(value)) return false;
    if (!Object.isExtensible(value)) return false;
    seen.add(value);
    return Reflect.ownKeys(value).every(key => {
        if (typeof key === 'symbol') return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        // An array's `length` is never enumerable or configurable; a read-only one the copy would not keep.
        if (array && key === 'length') return descriptor.writable === true;
        return (
            'value' in descriptor &&
            descriptor.enumerable === true &&
            descriptor.writable === true &&
            descriptor.configurable === true &&
            isPlainData(descriptor.value, comparable, seen)
        );
    });
}

/** Deep-clone plain data, keeping a `null` prototype, array holes, cycles, and aliasing (a `Date` included). */
function clone(value: unknown, copies: Map<object, unknown>): unknown {
    if (value === null || typeof value !== 'object') return value;
    const known = copies.get(value);
    if (known !== undefined) return known;
    if (value instanceof Date) {
        // Recorded like any object: the same Date reached twice stays one Date in the copy.
        const date = new Date(value.getTime());
        copies.set(value, date);
        return date;
    }
    const copy: Record<string, unknown> = Array.isArray(value)
        ? (new Array(value.length) as unknown as Record<string, unknown>)
        : Object.create(Object.getPrototypeOf(value));
    copies.set(value, copy);
    for (const key of Object.keys(value)) {
        // defineProperty, not assignment: an own `__proto__` key must stay a key, not set the prototype.
        Object.defineProperty(copy, key, {
            value: clone((value as Record<string, unknown>)[key], copies),
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return copy;
}

/**
 * A deep clone of the argument tuple, taken BEFORE the first run (which may mutate its arguments), or
 * {@link NOT_CLONEABLE} when an argument is not plain data.
 */
export function cloneArgs(args: ReadonlyArray<unknown>): unknown[] | typeof NOT_CLONEABLE {
    if (!isPlainData(args, false)) return NOT_CLONEABLE;
    return clone(args, new Map()) as unknown[];
}

/**
 * Compare the two runs' results. `undefined` when they are equal or cannot be compared (tallied); a message
 * when they differ. Values are never put in the message (DEC-030): the counterexample's seed replays it.
 */
export function compareRuns(tally: DeterminismTally, first: unknown, second: unknown): string | undefined {
    if (!isPlainData(first, true) || !isPlainData(second, true)) {
        if (tally.live) tally.notComparable++;
        return undefined;
    }
    if (tally.live) tally.compared++;
    if (same(first, second)) return undefined;
    return DIFFERENT;
}

const DIFFERENT =
    'two runs on equal arguments (the second on a deep clone, with a fresh subject for a method) returned ' +
    'structurally different results — the body depends on something other than its arguments (time, ' +
    'randomness, shared or static state). A determinism finding (opt-in, DEC-109), not a contract violation.';

/** The message when the second run threw (or rejected) where the first returned. */
export function secondRunThrew(error: unknown): string {
    return (
        'the second run, on a deep clone of the same arguments, threw where the first returned: ' +
        `${error instanceof Error ? error.message : String(error)} — the body depends on something other ` +
        'than its arguments. A determinism finding (opt-in, DEC-109), not a contract violation.'
    );
}

/** A warning when the opt-in check could compare nothing, so its silence says nothing. */
export function determinismWarnings(report: DeterminismReport): string[] {
    if (report.compared > 0) return [];
    return [
        `determinism: no case's results could be compared (${report.notComparable} not comparable, ` +
            `${report.notCloneable} with arguments that are not plain data), so the opt-in determinism check ` +
            'established nothing for this run (DEC-109).',
    ];
}
