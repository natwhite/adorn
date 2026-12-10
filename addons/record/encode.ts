/**
 * Value snapshots for the run record (Hence DEC-405): a lossless JSON encoding of what a call was given and returned.
 *
 * Plain JSON loses distinctions a replay must keep: `undefined` against an absent member, `-0`, `NaN`, a `bigint`, a
 * `Map` against an object. Every value that JSON cannot say is written as a one-member object whose key starts with
 * `$`, and a plain object that has a key starting with `$` is itself wrapped (`{"$object": {...}}`), so the two never
 * collide. A capability bag is written as a reference (`{"$bag": "<id>"}`), never by its members. A cycle is written as
 * the path it returns to. Nothing here throws: a value that cannot be read is written as `{"$unreadable": "<why>"}`.
 *
 * An object's own enumerable members are read by descriptor (Hence DEC-411): members keyed by a symbol are kept (in
 * `symbols`), and an accessor is written as `{"$accessor": "get"}` and never run. A class instance is
 * `{"$instance": <class>, fields, symbols?, accessors?, opaque}`: its private fields cannot be read and its inherited
 * accessors are named, not run, and `opaque` says so, so a replay reports a match of instances as partly compared.
 */

/**
 * The brand every capability bag carries (`Symbol.for`, so it is the same in every loaded copy of adorn, DEC-095 and
 * DEC-142). Read here rather than through a core export: a snapshot only needs to know that a value is a bag.
 */
import {types} from 'util';

const BAG_BRAND = Symbol.for('adorn.effects.bag.v1');
const isCapabilities = (o: object): boolean => Object.getOwnPropertyDescriptor(o, BAG_BRAND)?.value === true;

/**
 * Freeze each member object of a bag the record addon makes, and each of its operations (DEC-161, Hence REVIEW-45
 * finding 3). `capabilities()` freezes the bag, not its members, and a member is the code's to hold: a `files` whose
 * `read` the code had replaced would answer the guard's own probe and the step's read without asking the host, so
 * the record would say a use held that never happened. Returns `out`.
 */
export function freezeMembers<T extends Record<string, unknown>>(out: T): T {
    for (const member of Object.values(out)) {
        if (!member || typeof member !== 'object') continue;
        for (const op of Object.values(member)) if (typeof op === 'function') Object.freeze(op);
        Object.freeze(member);
    }
    return out;
}

/** A JSON value. */
export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};

/** How a bag is named in a snapshot: the id its recorder gave it, or `undefined` for one it did not make. */
export type BagNamer = (bag: object) => string | undefined;

/**
 * Reading a value runs none of its code (DEC-163). A snapshot is taken twice of a call's result, before its bands and
 * at its settlement, and compared; a getter, a proxy trap, an own `then`, `toString` or `message` accessor, or an own
 * property shadowing a built-in's getter (a typed array's `buffer`) could answer the snapshot one thing and the bands
 * another. So a member is read by its descriptor and an accessor is never run, a proxy is not read at all, and a
 * built-in's internal state is read through the intrinsic captured here when this module loads.
 */
const intrinsic = <T>(proto: object, key: string): T => {
    const d = Object.getOwnPropertyDescriptor(proto, key)!;
    return (d.get ?? d.value) as T;
};
const TYPED_ARRAY = Object.getPrototypeOf(Uint8Array.prototype) as object;
const TA_BUFFER = intrinsic<() => ArrayBufferLike>(TYPED_ARRAY, 'buffer');
const TA_OFFSET = intrinsic<() => number>(TYPED_ARRAY, 'byteOffset');
const TA_LENGTH = intrinsic<() => number>(TYPED_ARRAY, 'byteLength');
const DV_BUFFER = intrinsic<() => ArrayBufferLike>(DataView.prototype, 'buffer');
const DV_OFFSET = intrinsic<() => number>(DataView.prototype, 'byteOffset');
const DV_LENGTH = intrinsic<() => number>(DataView.prototype, 'byteLength');
const DATE_TIME = intrinsic<() => number>(Date.prototype, 'getTime');
const DATE_ISO = intrinsic<() => string>(Date.prototype, 'toISOString');
const MAP_ENTRIES = intrinsic<() => IterableIterator<[unknown, unknown]>>(Map.prototype, 'entries');
const SET_VALUES = intrinsic<() => IterableIterator<unknown>>(Set.prototype, 'values');
const call = <T>(f: (...a: never[]) => T, self: unknown): T => Reflect.apply(f, self, []);

/** A data member's value found on `o` or its prototype chain; `undefined` for an accessor (not run) or none. */
function dataOf(o: object, key: PropertyKey): unknown {
    for (let p: object | null = o; p !== null; p = Object.getPrototypeOf(p)) {
        const d = Object.getOwnPropertyDescriptor(p, key);
        if (d) return 'value' in d ? d.value : undefined;
    }
    return undefined;
}

/**
 * The built-in error classes' names, by prototype, captured when this module loads. A host may make a frozen
 * prototype's `name` an accessor (Hence DEC-457's realm freeze turns a writable `name` into one, so code can still
 * set its own), which a snapshot does not run; the class's own name is known without it.
 */
const ERROR_NAMES = new Map<object, string>(
    [
        Error,
        TypeError,
        RangeError,
        SyntaxError,
        ReferenceError,
        EvalError,
        URIError,
        (globalThis as {AggregateError?: ErrorConstructor}).AggregateError,
    ]
        .filter((c): c is ErrorConstructor => typeof c === 'function')
        .map(c => [c.prototype, c.name] as [object, string]),
);

/** An error's name: an own data `name`, else the nearest built-in error class's, else a data `name` up the chain. */
function errorName(o: object): unknown {
    for (let p: object | null = o; p !== null; p = Object.getPrototypeOf(p)) {
        const d = Object.getOwnPropertyDescriptor(p, 'name');
        if (d && 'value' in d) return d.value;
        const known = ERROR_NAMES.get(p);
        if (known !== undefined) return known;
        if (d) return undefined;
    }
    return undefined;
}

/** Whether `v` is an error, from this realm or another (a Node built-in's error under a test runner's sandbox). */
function isError(v: unknown): v is Error {
    return (
        typeof v === 'object' &&
        v !== null &&
        !types.isProxy(v) &&
        (v instanceof Error || types.isNativeError(v))
    );
}

function errorFacts(error: unknown): {[key: string]: Json} {
    if (isError(error)) {
        const text = (v: unknown, none: string): string => (typeof v === 'string' ? v : none);
        const out: {[key: string]: Json} = {
            name: text(errorName(error), 'Error'),
            message: text(dataOf(error, 'message'), '(not read: the message is not text)'),
        };
        const code = dataOf(error, 'code');
        if (typeof code === 'string' || typeof code === 'number') out.code = code;
        return out;
    }
    if (error === null || (typeof error !== 'object' && typeof error !== 'function'))
        return {name: 'non-error', message: String(error)};
    return {name: 'non-error', message: '(an object that is not an error: not read)'};
}

/** What an accessor member has: `get`, `set` or `get,set`. */
function accessorKind(d: PropertyDescriptor): string {
    return [d.get ? 'get' : '', d.set ? 'set' : ''].filter(Boolean).join(',') || 'none';
}

/** The names of the accessors a prototype chain defines, below `Object.prototype`, sorted; none is run. */
function inheritedAccessors(proto: object): Json[] {
    const names = new Set<string>();
    for (let p: object | null = proto; p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
        for (const key of Reflect.ownKeys(p)) {
            const d = Object.getOwnPropertyDescriptor(p, key);
            if (d && (d.get || d.set))
                names.add(typeof key === 'symbol' ? `[${key.description ?? ''}]` : key);
        }
    }
    return [...names].sort();
}

/**
 * Whether a snapshot holds a class instance (`$instance`), whose private fields and inherited accessors it does not
 * read: two such snapshots that are equal may stand for values that differ there (Hence DEC-411).
 */
export function holdsOpaque(json: unknown): boolean {
    if (json === null || typeof json !== 'object') return false;
    if (Array.isArray(json)) return json.some(holdsOpaque);
    if (Object.prototype.hasOwnProperty.call(json, '$instance')) return true;
    return Object.values(json).some(holdsOpaque);
}

/** What a snapshot writes for a proxy, whose every member is answered by code (DEC-163). */
const PROXY = 'a proxy: its members are answered by code, so it is not read';

/** The snapshot of `value`. */
export function encode(value: unknown, nameBag: BagNamer = () => undefined): Json {
    const seen = new Map<object, string>();
    const walk = (v: unknown, at: string): Json => {
        switch (typeof v) {
            case 'undefined':
                return {$undefined: true};
            case 'boolean':
            case 'string':
                return v;
            case 'number':
                if (Number.isNaN(v)) return {$number: 'NaN'};
                if (v === Infinity) return {$number: 'Infinity'};
                if (v === -Infinity) return {$number: '-Infinity'};
                if (Object.is(v, -0)) return {$number: '-0'};
                return v;
            case 'bigint':
                return {$bigint: v.toString()};
            case 'symbol':
                return {$symbol: v.description ?? ''};
            case 'function': {
                if (types.isProxy(v)) return {$unreadable: PROXY};
                const name = Object.getOwnPropertyDescriptor(v, 'name');
                return {$function: (name && typeof name.value === 'string' && name.value) || 'anonymous'};
            }
        }
        if (v === null) return null;
        const o = v as object;
        if (types.isProxy(o)) return {$unreadable: PROXY};
        if (isCapabilities(o))
            return {$bag: nameBag(o) ?? '(a bag this recorder did not make, or a guarded copy)'};
        const back = seen.get(o);
        if (back !== undefined) return {$cycle: back};
        seen.set(o, at);
        try {
            if (Array.isArray(o)) {
                // By descriptor, as an object's members are: an element with a getter is named, not run (DEC-163).
                const items: Json[] = [];
                for (let i = 0; i < o.length; i++) {
                    const d = Object.getOwnPropertyDescriptor(o, i);
                    items.push(
                        !d
                            ? {$hole: true}
                            : 'value' in d
                              ? walk(d.value, `${at}[${i}]`)
                              : {$accessor: accessorKind(d)},
                    );
                }
                return items;
            }
            if (types.isDate(o)) {
                const time = call(DATE_TIME, o);
                return {$date: Number.isNaN(time) ? 'invalid' : call(DATE_ISO, o)};
            }
            if (types.isMap(o))
                return {
                    $map: [...call(MAP_ENTRIES, o)].map(([k, x], i) => [
                        walk(k, `${at}<key ${i}>`),
                        walk(x, `${at}<${i}>`),
                    ]),
                };
            if (types.isSet(o)) return {$set: [...call(SET_VALUES, o)].map((x, i) => walk(x, `${at}<${i}>`))};
            if (types.isTypedArray(o))
                return {
                    $bytes: Buffer.from(
                        new Uint8Array(call(TA_BUFFER, o), call(TA_OFFSET, o), call(TA_LENGTH, o)),
                    ).toString('base64'),
                };
            if (types.isDataView(o))
                return {
                    $bytes: Buffer.from(
                        new Uint8Array(call(DV_BUFFER, o), call(DV_OFFSET, o), call(DV_LENGTH, o)),
                    ).toString('base64'),
                };
            if (types.isAnyArrayBuffer(o)) return {$bytes: Buffer.from(new Uint8Array(o)).toString('base64')};
            if (isError(o)) return {$error: errorFacts(o)};
            if (typeof dataOf(o, 'then') === 'function') return {$promise: true};
            // Own enumerable members, read by descriptor (Hence DEC-411): a data member's value; an accessor is
            // written as what it is and never run, since running a getter is the snapshot doing something; a member
            // keyed by a symbol goes in `symbols`, by its description.
            const fields: {[key: string]: Json} = {};
            const symbols: Json[] = [];
            let dollar = false;
            for (const key of Reflect.ownKeys(o)) {
                const d = Object.getOwnPropertyDescriptor(o, key);
                if (!d || !d.enumerable) continue;
                const shown = typeof key === 'symbol' ? `[${key.description ?? ''}]` : `.${key}`;
                const value: Json =
                    'value' in d ? walk(d.value, `${at}${shown}`) : {$accessor: accessorKind(d)};
                if (typeof key === 'symbol') symbols.push([{$symbol: key.description ?? ''}, value]);
                else {
                    if (key.startsWith('$')) dollar = true;
                    fields[key] = value;
                }
            }
            const proto = Object.getPrototypeOf(o);
            if (proto !== Object.prototype && proto !== null) {
                // A class instance: what it keeps in private (`#`) fields cannot be read by any reflection, and what
                // its prototype's accessors would answer is not run. The snapshot says so (`opaque`), and names the
                // inherited accessors, so a replay can say a match of two instances was partly compared.
                const ctor = dataOf(proto, 'constructor');
                const named =
                    typeof ctor === 'function' ? Object.getOwnPropertyDescriptor(ctor, 'name') : undefined;
                const name = (named && typeof named.value === 'string' && named.value) || 'anonymous';
                const inherited = inheritedAccessors(proto);
                return {
                    $instance: name,
                    fields,
                    ...(symbols.length ? {symbols} : {}),
                    ...(inherited.length ? {accessors: inherited} : {}),
                    opaque: 'private fields and inherited accessors are not read',
                };
            }
            if (symbols.length) return {$object: fields, symbols};
            return dollar ? {$object: fields} : fields;
        } catch (error) {
            return {$unreadable: errorFacts(error).message as string};
        } finally {
            seen.delete(o);
        }
    };
    return walk(value, '$');
}

/** An error as the record holds it: its name, message and code, never its stack. */
export function encodeError(error: unknown): {[key: string]: Json} {
    return errorFacts(error);
}

/**
 * The value a snapshot stands for, for the kinds a replay serves (strings, numbers, booleans, `undefined`, plain data).
 * A reference (`$bag`, `$function`, `$promise`) has no value to give back and is returned as written.
 */
export function decode(json: Json): unknown {
    if (json === null || typeof json !== 'object') return json;
    if (Array.isArray(json)) {
        const items: unknown[] = new Array(json.length);
        json.forEach((item, i) => {
            const hole =
                item !== null &&
                typeof item === 'object' &&
                !Array.isArray(item) &&
                Object.keys(item).length === 1 &&
                (item as {$hole?: unknown}).$hole === true;
            if (!hole) items[i] = decode(item);
        });
        return items;
    }
    const keys = Object.keys(json);
    if (keys.length >= 1 && keys[0].startsWith('$')) {
        const tag = keys[0];
        const body = json[tag];
        switch (tag) {
            case '$undefined':
                return undefined;
            case '$number':
                return Number(body === '-0' ? -0 : body);
            case '$bigint':
                return BigInt(body as string);
            case '$date':
                return new Date(body === 'invalid' ? NaN : (body as string));
            case '$map':
                return new Map((body as Json[][]).map(([k, v]) => [decode(k), decode(v)]));
            case '$set':
                return new Set((body as Json[]).map(decode));
            case '$bytes':
                return new Uint8Array(Buffer.from(body as string, 'base64'));
            case '$object':
                return Object.fromEntries(
                    Object.entries(body as object).map(([k, v]) => [k, decode(v as Json)]),
                );
        }
        return json;
    }
    return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, decode(v)]));
}

/** JSON with every object's keys sorted: two snapshots are the same value exactly when these are equal. */
export function canonical(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
}
