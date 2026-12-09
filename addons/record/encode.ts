/**
 * Value snapshots for the run record (Hence DEC-405): a lossless JSON encoding of what a call was given and returned.
 *
 * Plain JSON loses distinctions a replay must keep: `undefined` against an absent member, `-0`, `NaN`, a `bigint`, a
 * `Map` against an object. Every value that JSON cannot say is written as a one-member object whose key starts with
 * `$`, and a plain object that has a key starting with `$` is itself wrapped (`{"$object": {...}}`), so the two never
 * collide. A capability bag is written as a reference (`{"$bag": "<id>"}`), never by its members. A cycle is written as
 * the path it returns to. Nothing here throws: a value that cannot be read is written as `{"$unreadable": "<why>"}`.
 */

/**
 * The brand every capability bag carries (`Symbol.for`, so it is the same in every loaded copy of adorn, DEC-095 and
 * DEC-142). Read here rather than through a core export: a snapshot only needs to know that a value is a bag.
 */
const BAG_BRAND = Symbol.for('adorn.effects.bag.v1');
const isCapabilities = (o: object): boolean => Object.getOwnPropertyDescriptor(o, BAG_BRAND)?.value === true;

/** A JSON value. */
export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};

/** How a bag is named in a snapshot: the id its recorder gave it, or `undefined` for one it did not make. */
export type BagNamer = (bag: object) => string | undefined;

/** Whether `v` is an error, from this realm or another (a Node built-in's error under a test runner's sandbox). */
function isError(v: unknown): v is Error {
    return v instanceof Error || Object.prototype.toString.call(v) === '[object Error]';
}

function errorFacts(error: unknown): {[key: string]: Json} {
    if (isError(error)) {
        const out: {[key: string]: Json} = {name: error.name, message: error.message};
        const code = (error as {code?: unknown}).code;
        if (typeof code === 'string' || typeof code === 'number') out.code = code;
        return out;
    }
    return {name: 'non-error', message: String(error)};
}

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
            case 'function':
                return {$function: (v as {name?: string}).name || 'anonymous'};
        }
        if (v === null) return null;
        const o = v as object;
        if (isCapabilities(o))
            return {$bag: nameBag(o) ?? '(a bag this recorder did not make, or a guarded copy)'};
        const back = seen.get(o);
        if (back !== undefined) return {$cycle: back};
        seen.set(o, at);
        try {
            if (Array.isArray(o)) {
                const items: Json[] = [];
                for (let i = 0; i < o.length; i++)
                    items.push(i in o ? walk(o[i], `${at}[${i}]`) : {$hole: true});
                return items;
            }
            if (o instanceof Date) return {$date: Number.isNaN(o.getTime()) ? 'invalid' : o.toISOString()};
            if (o instanceof Map)
                return {
                    $map: [...o].map(([k, x], i) => [walk(k, `${at}<key ${i}>`), walk(x, `${at}<${i}>`)]),
                };
            if (o instanceof Set) return {$set: [...o].map((x, i) => walk(x, `${at}<${i}>`))};
            if (ArrayBuffer.isView(o))
                return {$bytes: Buffer.from(o.buffer, o.byteOffset, o.byteLength).toString('base64')};
            if (o instanceof ArrayBuffer) return {$bytes: Buffer.from(o).toString('base64')};
            if (isError(o)) return {$error: errorFacts(o)};
            if (typeof (o as {then?: unknown}).then === 'function') return {$promise: true};
            const fields: {[key: string]: Json} = {};
            let dollar = false;
            for (const key of Object.keys(o)) {
                if (key.startsWith('$')) dollar = true;
                fields[key] = walk((o as Record<string, unknown>)[key], `${at}.${key}`);
            }
            const proto = Object.getPrototypeOf(o);
            if (proto !== Object.prototype && proto !== null) {
                const name = (proto?.constructor as {name?: string} | undefined)?.name || 'anonymous';
                return {$instance: name, fields};
            }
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
