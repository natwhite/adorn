/**
 * Isolating a call that reaches no world (DEC-181; Hence DEC-660, GAP-655 (1)).
 *
 * A step whose contract declares `effects: []` promises that its outcome is a function of its arguments. Hence's
 * verifier checks the promise by calling the step again on its recorded arguments and comparing the outcome, as the
 * record encodes it, with the recorded one (DEC-177). What the encoding cannot see is identity: which object a result
 * is (a module constant, or an equal fresh copy), a private field stamped onto it from outside, a part shared within
 * it, an argument object the caller holds and the step stamped. Each can carry a bit of state from one call to the next
 * while every encoding agrees. So under isolation the call and its caller share no object:
 *
 * - the body runs on a fresh decode of the arguments as the record holds them, frozen as record mode freezes them
 *   (DEC-176), with no `this`;
 * - the caller receives a fresh decode of the outcome as the record holds it: the value, frozen (DEC-172), or a new
 *   error of the same built-in kind, with the recorded message and code.
 *
 * Fail-closed: where the record does not hold an argument or the outcome in full (a function, a class instance, an
 * object of `null` prototype, bytes, a member the encoding skips, an error of the step's own class or with a `cause`),
 * a copy would hand over less than was given, so the call is refused with a `TypeError` instead: an argument before
 * the body runs, an outcome in place of the one the caller would have received.
 *
 * What the caller receives is decided once, when the call settles, from the outcome as the record encodes it, and the
 * live outcome is not read again (DEC-182): a step's change to its own objects after that reaches no one. An outcome's
 * refusal has one text, and why it was refused is written into the record beside the outcome. And no call inside an
 * isolated call may write adorn's module state (DEC-183), which its caller could read back.
 */

import {types} from 'util';
import {contractSnapshot} from '../../introspection';
import type {CallOutcome} from '../../observe';
import {decode, freezePlain, type Json} from './encode';

const BAG_BRAND = Symbol.for('adorn.effects.bag.v1');
const isBag = (o: object): boolean => Object.getOwnPropertyDescriptor(o, BAG_BRAND)?.value === true;

const describe = Object.getOwnPropertyDescriptor;
const protoOf = Object.getPrototypeOf as (o: object) => object | null;
const ownKeys = Reflect.ownKeys;
const MAP_ENTRIES = describe(Map.prototype, 'entries')!.value as (
    this: Map<unknown, unknown>,
) => Iterable<[unknown, unknown]>;
const SET_VALUES = describe(Set.prototype, 'values')!.value as (this: Set<unknown>) => Iterable<unknown>;

/** The built-in error kinds a record names in full, by name: a subclass's own state is not read. */
const ERROR_KINDS = new Map<string, ErrorConstructor>(
    [Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError].map(c => [c.name, c]),
);
const ERROR_PROTOS = new Map<object, string>(
    [...ERROR_KINDS].map(([name, c]) => [c.prototype as object, name]),
);
/** The members of its own an error the record holds in full may have (`encodeError` keeps name, message, code). */
const ERROR_MEMBERS = ['message', 'stack', 'name', 'code'];
/** Every kind of object `node:util` tells apart: plain data is none of them but a date, a map and a set. */
const KINDS = Object.entries(types)
    .filter(([name, is]) => name.startsWith('is') && name !== 'isProxy' && typeof is === 'function')
    .map(([name, is]) => [name.slice(2), is as (v: unknown) => boolean] as const);

const noEffects = new WeakMap<object, boolean>();

/** Whether `fn` is a `contract()` function whose contract declares `effects: []`. */
export function declaresNoEffects(fn: unknown): boolean {
    if (typeof fn !== 'function') return false;
    const known = noEffects.get(fn);
    if (known !== undefined) return known;
    let none = false;
    try {
        const effects = (contractSnapshot(fn as never) as {effects?: unknown}).effects;
        none = Array.isArray(effects) && effects.length === 0;
    } catch {
        none = false;
    }
    noEffects.set(fn, none);
    return none;
}

/**
 * Why `value` is not plain data the record holds in full, or `undefined` when it is. Plain data: `undefined`, `null`, a
 * boolean, a number, a bigint, a string; an array of `Array.prototype` whose own members are its elements and `length`
 * alone, with no hole; an object of `Object.prototype`, of no kind `node:util` names, whose own members are enumerable
 * data members keyed by a string (not `__proto__`); a `Date`, `Map` or `Set` of its own prototype with no member of its
 * own; each part plain data, and none inside itself. A part reached on two paths is plain data: the record writes it
 * twice, and the copy holds two. With `bags`, a capability bag is taken too: it is written as a reference and decoded
 * to the same bag.
 */
export function notPlain(
    value: unknown,
    bags = false,
    at = '$',
    seen = new Set<object>(),
): string | undefined {
    switch (typeof value) {
        case 'undefined':
        case 'boolean':
        case 'number':
        case 'bigint':
        case 'string':
            return undefined;
        case 'symbol':
            return `${at} is a symbol, which the record holds by its description only`;
        case 'function':
            return `${at} is a function, which the record holds by its name only, not what it closes over`;
    }
    if (value === null) return undefined;
    const o = value as object;
    if (types.isProxy(o)) return `${at} is a proxy, whose members are answered by code`;
    if (isBag(o))
        return bags
            ? undefined
            : `${at} is a capability bag, which a step that reaches no world does not hand back`;
    if (seen.has(o)) return `${at} is inside itself (a cycle), which the record does not decode`;
    seen.add(o);
    try {
        return notPlainObject(o, bags, at, seen);
    } finally {
        seen.delete(o);
    }
}

function notPlainObject(o: object, bags: boolean, at: string, seen: Set<object>): string | undefined {
    const proto = protoOf(o);
    const keys = ownKeys(o);
    if (Array.isArray(o)) {
        if (proto !== Array.prototype) return `${at} is an array whose prototype is not Array.prototype`;
        const n = o.length;
        if (keys.length !== n + 1) return `${at} is an array with a hole or a member beyond its elements`;
        for (let i = 0; i < n; i++) {
            const d = describe(o, i);
            if (!d) return `${at}[${i}] is a hole`;
            if (!('value' in d)) return `${at}[${i}] is an accessor, which the record does not run`;
            const why = notPlain(d.value, bags, `${at}[${i}]`, seen);
            if (why) return why;
        }
        return undefined;
    }
    if (types.isDate(o) || types.isMap(o) || types.isSet(o)) {
        const own = types.isDate(o) ? Date.prototype : types.isMap(o) ? Map.prototype : Set.prototype;
        if (proto !== own || keys.length !== 0)
            return `${at} is a date, map or set with a prototype or members of its own, which the record does not hold`;
        let i = 0;
        if (types.isMap(o))
            for (const [k, v] of Reflect.apply(MAP_ENTRIES, o, []) as Iterable<[unknown, unknown]>) {
                const why =
                    notPlain(k, bags, `${at}<key ${i}>`, seen) ?? notPlain(v, bags, `${at}<${i}>`, seen);
                if (why) return why;
                i += 1;
            }
        else if (types.isSet(o))
            for (const v of Reflect.apply(SET_VALUES, o, []) as Iterable<unknown>) {
                const why = notPlain(v, bags, `${at}<${i}>`, seen);
                if (why) return why;
                i += 1;
            }
        return undefined;
    }
    for (const [kind, is] of KINDS)
        if (is(o)) return `${at} is a ${kind}, which the record does not hold in full`;
    if (proto !== Object.prototype)
        return proto === null
            ? `${at} is an object whose prototype is null, which the record holds as one of Object.prototype`
            : `${at} is an instance of a class (or an object of another prototype), whose private fields the record does not read`;
    for (const key of keys) {
        if (typeof key === 'symbol') return `${at} has a member keyed by a symbol`;
        if (key === '__proto__') return `${at} has a member named __proto__`;
        const d = describe(o, key)!;
        if (!d.enumerable) return `${at}.${key} is not enumerable, so the record skips it`;
        if (!('value' in d)) return `${at}.${key} is an accessor, which the record does not run`;
        const why = notPlain(d.value, bags, `${at}.${key}`, seen);
        if (why) return why;
    }
    return undefined;
}

/**
 * Why a thrown value is not an error the record holds in full, or `undefined` when it is: an error of a built-in kind
 * (not `AggregateError`), not a proxy, with no member of its own beyond `message`, `stack`, `name` and `code` (so no
 * `cause`): `message` text, `name` its kind's own, `code` text or a number. Its stack is not compared: the error the
 * caller receives is made anew, with a stack of its own.
 */
export function notWholeError(error: unknown): string | undefined {
    if (error === null || typeof error !== 'object' || types.isProxy(error) || !types.isNativeError(error))
        return 'it threw what is not an error, which the record holds only as text';
    const proto = protoOf(error);
    if (proto === null || !ERROR_PROTOS.has(proto))
        return 'it threw an error of its own class, or an AggregateError, whose own state the record does not hold';
    for (const key of ownKeys(error)) {
        if (typeof key === 'symbol' || !ERROR_MEMBERS.includes(key))
            return `the error it threw has a member of its own (${typeof key === 'symbol' ? 'keyed by a symbol' : key}) beyond message, stack, name and code`;
        if (key === 'stack') continue;
        const d = describe(error, key)!;
        if (!('value' in d)) return `the error's ${key} is an accessor`;
        if (key === 'name' && d.value !== ERROR_PROTOS.get(proto))
            return "the error's name of its own is not its kind's";
        if (
            key === 'code'
                ? typeof d.value !== 'string' && typeof d.value !== 'number'
                : typeof d.value !== 'string'
        )
            return `the error's ${key} is not ${key === 'code' ? 'text or a number' : 'text'}`;
    }
    return undefined;
}

/** A new error of the recorded kind, with the recorded message and code. */
export function freshError(facts: {readonly [key: string]: Json}): Error {
    const Kind = ERROR_KINDS.get(String(facts.name)) ?? Error;
    const error = new Kind(typeof facts.message === 'string' ? facts.message : '');
    if (typeof facts.code === 'string' || typeof facts.code === 'number')
        Object.assign(error, {code: facts.code});
    return error;
}

/**
 * What an isolated call's caller is handed, decided once, at settle (DEC-182): a fresh decode of the recorded value, a
 * new error from the recorded facts, or the refusal.
 */
type Handed =
    {readonly value: Json} | {readonly error: {readonly [key: string]: Json}} | {readonly refused: true};

/** What one isolated call needs between its `enter`, `handIn`, `settle` and `handOut`. */
interface Open {
    readonly step: string;
    readonly args: Json;
    handed?: Handed;
}

/** The refusal an isolated call's body is given in place of an argument the record does not hold. */
function refusal(step: string, what: string, why: string): TypeError {
    return new TypeError(
        `record mode isolates ${step}, whose contract declares effects: [], so it and its caller share no object ` +
            `(Adorn DEC-181): ${what} is not held in full by the record (${why}); return and take plain data, and throw built-in errors`,
    );
}

/**
 * The refusal an isolated call's caller is given in place of an outcome the record does not hold in full (DEC-182). Its
 * text is the same for every such outcome: why the outcome is not held (a path into it, which the step chose) is
 * written into the record, not handed to the caller.
 */
function outcomeRefusal(step: string): TypeError {
    return new TypeError(
        `record mode isolates ${step}, whose contract declares effects: [], so it and its caller share no object ` +
            '(Adorn DEC-181): its outcome is not held in full by the record, which says why (Adorn DEC-182); return ' +
            'plain data, and throw built-in errors',
    );
}

/**
 * The refusal of a write to adorn's module state inside an isolated call (DEC-183). Its text names the writer, which is
 * the code's choice of call, not a value.
 */
function writeRefusal(step: string, what: string): TypeError {
    return new TypeError(
        `record mode isolates ${step}, whose contract declares effects: [] (Adorn DEC-181): it, and every call inside ` +
            `it, may not write adorn's module state (${what}), which its caller could read back (Adorn DEC-183)`,
    );
}

/**
 * The isolation of a recorder (DEC-181): told what the recorder records of each call, it gives the core's `handIn` and
 * `handOut` (DEC-180) for the calls of steps declaring `effects: []`, and leaves every other call as it is.
 *
 * - **The hand-over is decided once, at settle** (DEC-182, Hence REVIEW-52 finding 1): `settled` is given the live
 *   outcome beside its encoding, judges it there, and keeps what the caller will be handed. `handOut` hands that over
 *   and never reads the live outcome again, so what the step does to its own objects after the record was written
 *   reaches no one. `settled` returns why, when the outcome is refused, for the recorder to write into the record.
 * - **A write to adorn's module state** inside an isolated call, or a call inside one, or a continuation one left
 *   (DEC-183, Hence REVIEW-52 finding 2), is refused by `writing`. Which call is current is the recorder's to say.
 */
export function isolation(bagOf: (id: string) => unknown): {
    enter(callId: number, step: string, contract: unknown, args: Json, parent: number | null): void;
    settled(
        callId: number,
        encoded: {readonly value: Json} | {readonly error: {readonly [key: string]: Json}},
        live: CallOutcome,
    ): string | undefined;
    handIn(
        callId: number,
        args: ReadonlyArray<unknown>,
        thisArg: unknown,
    ): ReadonlyArray<unknown> | undefined;
    handOut(callId: number, outcome: CallOutcome): CallOutcome;
    writing(current: number | null, what: string): void;
} {
    const open = new Map<number, Open>();
    // For each call that is an isolated step's or runs inside one, that step's name (DEC-183). Kept after the call
    // settles: a continuation the step left runs as that call.
    const inside = new Map<number, string>();
    return {
        enter(callId, step, contract, args, parent) {
            if (declaresNoEffects(contract)) {
                open.set(callId, {step, args});
                inside.set(callId, step);
            } else if (parent !== null && inside.has(parent)) inside.set(callId, inside.get(parent)!);
        },
        settled(callId, encoded, live) {
            const call = open.get(callId);
            if (!call) return undefined;
            // Judged on the live outcome now, as the encoding was made: plain data the record holds in full, or an
            // error it holds in full, is handed over as recorded; anything else is refused. Never read again.
            let why: string | undefined;
            try {
                why =
                    live.outcome === 'returned'
                        ? 'value' in encoded
                            ? notPlain(live.value)
                            : 'the record holds no return for it'
                        : 'error' in encoded
                          ? notWholeError(live.error)
                          : 'the record holds no throw for it';
            } catch (e) {
                why = `its outcome could not be read (${e instanceof Error ? e.name : typeof e})`;
            }
            call.handed = why === undefined ? encoded : {refused: true};
            return why === undefined
                ? undefined
                : `${live.outcome === 'returned' ? 'what it returned' : 'what it threw'}: ${why}`;
        },
        handIn(callId, args, thisArg) {
            const call = open.get(callId);
            if (!call) return undefined;
            if (thisArg !== undefined)
                throw refusal(call.step, 'its this', 'the record does not hold a this');
            for (let i = 0; i < args.length; i++) {
                const why = notPlain(args[i], true, `$args[${i}]`);
                if (why !== undefined) throw refusal(call.step, `its argument ${i}`, why);
            }
            const fresh = decode(call.args, bagOf) as unknown[];
            freezePlain(fresh);
            return fresh;
        },
        handOut(callId, outcome) {
            const call = open.get(callId);
            // Not an isolated call: the caller receives the call's own outcome. An isolated call's own outcome is
            // never read here (DEC-182): what the caller receives was decided at settle.
            if (!call) return outcome;
            open.delete(callId);
            const handed = call.handed;
            if (handed === undefined || 'refused' in handed)
                return {outcome: 'threw', error: outcomeRefusal(call.step)};
            if ('error' in handed) return {outcome: 'threw', error: freshError(handed.error)};
            const fresh = decode(handed.value, bagOf);
            freezePlain(fresh);
            return {outcome: 'returned', value: fresh};
        },
        writing(current, what) {
            if (current === null) return;
            const step = inside.get(current);
            if (step !== undefined) throw writeRefusal(step, what);
        },
    };
}
