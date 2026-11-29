/**
 * Descriptor implication, decided where it can be (DEC-112): does every value one descriptor (or stack)
 * accepts also satisfy another? `fragmentImplies(a, b)` answers with three values:
 *
 * - `implies`: proved from the descriptors' params. Never because nothing said otherwise: a descriptor this
 *   module has no reader for is an opaque atom, and an atom on the consumer side (`b`) is satisfied only by the
 *   same atom (the same serialised form) on the producer side (`a`).
 * - `does-not-imply`, with a `witness`: a value `a` accepts and `b` rejects, found from the readings and then
 *   CHECKED by running both real predicates before it is returned. The witness is synthetic (built by this
 *   module from the params), never a user's data.
 * - `unknown`, with a `reason`: neither could be shown. Every candidate that fails the real predicates, every
 *   descriptor that cannot be rehydrated, and every consumer atom the producer does not carry ends here.
 *
 * ## The reading (an abstract domain over JavaScript values)
 *
 * A reading ({@link Dom}) splits the values into disjoint kinds: `undefined`, `null`, `true`, `false`, `NaN`,
 * the other numbers, strings, arrays, non-array objects, and everything else (functions, symbols, bigints).
 * Each kind is absent (no value of it is accepted) or present with a set and a list of atoms:
 *
 * - numbers: a finite set of points, or an interval over the extended reals (each end inclusive or not,
 *   `Infinity` included when the end is) with an `integer` flag. `NaN` is its own kind: every numeric
 *   descriptor refuses it (Q-7), and no `OneOf` can hold it.
 * - strings: a finite set of points, or a length range in code points (DEC-101) with literal prefixes,
 *   suffixes and parts (UTF-16 code units, DEC-102).
 * - arrays: an item reading and an item-count range (`ArrayOf`; a hole is skipped, as `every` skips it).
 * - objects: per-field readings with presence (`required`, `optional`, `absent`) and, for an exact `Fields`
 *   (the default since DEC-114; DEC-107), the key set an object may hold.
 * - an atom is a descriptor read only by identity: its serialised form is its key (DEC-010: the wire form is
 *   the descriptor), and its rehydrated predicate, when there is one, filters finite sets exactly.
 *
 * Every built-in reader is exact for the current definitions: a reading accepts exactly what the predicate
 * accepts (an atom keeps the reading exact symbolically). So `subset(read(a), read(b))` is a proof. The proof
 * is sound but not complete: it is decided over the reals, so a float gap (`(0, Number.MIN_VALUE)` holds no
 * double) can only make it fail to prove, and a failed proof goes on to the witness search, never to `implies`.
 *
 * Both sides are read under the definitions loaded in this process. A change to a definition's code between
 * two releases (a consumer's `derive`, or adorn's own, as DEC-101 changed `minLength` without changing its
 * params) is not in the data and is not seen.
 */

import {
    ConstraintDescriptor,
    ConstraintParams,
    constraintFromJSON,
    JsonValue,
    Predicate,
    SerializedConstraint,
} from './Descriptor';

// ---------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------

/** A descriptor read only by identity. `check` is its rehydrated predicate, absent when it cannot be built. */
export interface Atom {
    readonly key: string;
    readonly label: string;
    readonly check?: Predicate;
}

/** A conjunction of atoms a kind's values must also satisfy. `[]` means none. */
type Cond = ReadonlyArray<Atom>;

export interface NumRange {
    readonly lo: number;
    readonly loInc: boolean;
    readonly hi: number;
    readonly hiInc: boolean;
    readonly int: boolean;
}

type NumSet = {readonly points: ReadonlyArray<number>} | {readonly range: NumRange};

interface NumPart {
    readonly set: NumSet;
    readonly atoms: Cond;
}

interface StrCons {
    readonly minLen: number;
    readonly maxLen: number;
    readonly prefixes: ReadonlyArray<string>;
    readonly suffixes: ReadonlyArray<string>;
    readonly contains: ReadonlyArray<string>;
}

type StrSet = {readonly points: ReadonlyArray<string>} | {readonly cons: StrCons};

interface StrPart {
    readonly set: StrSet;
    readonly atoms: Cond;
}

interface ArrPart {
    readonly item: Dom;
    readonly minItems: number;
    readonly maxItems: number;
    readonly atoms: Cond;
}

export type Presence = 'required' | 'optional' | 'absent';

export interface FieldModel {
    /** The values the field may hold when present (never `undefined`: present means own and not `undefined`). */
    readonly dom: Dom;
    readonly presence: Presence;
}

interface ObjPart {
    readonly fields: ReadonlyMap<string, FieldModel>;
    /** The own enumerable keys an object may have (an exact `Fields`), or `null` when any key may appear. */
    readonly exactKeys: ReadonlyArray<string> | null;
    readonly atoms: Cond;
}

/** A set of JavaScript values, kind by kind. An absent member is a kind with no accepted value. */
export interface Dom {
    readonly undef?: Cond;
    readonly nul?: Cond;
    readonly t?: Cond;
    readonly f?: Cond;
    readonly nan?: Cond;
    readonly num?: NumPart;
    readonly str?: StrPart;
    readonly arr?: ArrPart;
    readonly obj?: ObjPart;
    readonly other?: Cond;
}

type Mutable<T> = {-readonly [K in keyof T]: T[K]};

const NONE: Cond = [];
const FULL_RANGE: NumRange = {lo: -Infinity, loInc: true, hi: Infinity, hiInc: true, int: false};
const STR_TOP: StrCons = {minLen: 0, maxLen: Infinity, prefixes: [], suffixes: [], contains: []};

/** Every value. Its array item is itself, so the reading is a cycle; every walk below checks `=== TOP` first. */
export const TOP: Dom = (() => {
    const top: Mutable<Dom> = {
        undef: NONE,
        nul: NONE,
        t: NONE,
        f: NONE,
        nan: NONE,
        num: {set: {range: FULL_RANGE}, atoms: NONE},
        str: {set: {cons: STR_TOP}, atoms: NONE},
        obj: {fields: new Map(), exactKeys: null, atoms: NONE},
        other: NONE,
    };
    top.arr = {item: top, minItems: 0, maxItems: Infinity, atoms: NONE};
    return Object.freeze(top);
})();

/** Every value except `undefined`: what a present field may hold. */
export const DEFINED: Dom = Object.freeze(withoutUndefined(TOP));

/** No value. */
export const EMPTY: Dom = Object.freeze({});

export function withoutUndefined(dom: Dom): Dom {
    if (!dom.undef) return dom;
    const out: Mutable<Dom> = {...dom};
    delete out.undef;
    return out;
}

export function withUndefined(dom: Dom): Dom {
    return dom.undef && dom.undef.length === 0 ? dom : {...dom, undef: NONE};
}

/** The reading of one primitive value (`Const`), or of `undefined`. */
export function pointDom(value: unknown): Dom | undefined {
    if (value === undefined) return {undef: NONE};
    if (value === null) return {nul: NONE};
    if (value === true) return {t: NONE};
    if (value === false) return {f: NONE};
    if (typeof value === 'number') {
        return Number.isNaN(value) ? EMPTY : {num: {set: {points: [value]}, atoms: NONE}};
    }
    if (typeof value === 'string') return {str: {set: {points: [value]}, atoms: NONE}};
    return undefined;
}

export function rangeDom(range: NumRange): Dom {
    return {num: {set: {range}, atoms: NONE}};
}

// ---------------------------------------------------------------------------
// Reading descriptors
// ---------------------------------------------------------------------------

const STRING_ATOMS = new Set([
    'matches',
    'email',
    'url',
    'uuid',
    'dateTime',
    'ipv4',
    'format',
    'time.date',
    'time.timestamp',
    'time.duration',
]);
// `Shape(FieldClass)` builds a `fields` descriptor (DEC-116), read by `readFields`; there is no 'shape' identity.
const OBJECT_ATOMS = new Set(['dictionary']);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is {[key: string]: JsonValue | undefined} =>
    v !== null && typeof v === 'object' && !Array.isArray(v);
const isSerialized = (v: unknown): v is SerializedConstraint =>
    isObj(v) && typeof v.constraint === 'string' && typeof v.kind === 'string' && isObj(v.params);

function makeAtom(s: SerializedConstraint): Atom {
    let check: Predicate | undefined;
    try {
        check = constraintFromJSON(s).predicate;
    } catch {
        check = undefined;
    }
    return {key: JSON.stringify(s), label: s.constraint, ...(check ? {check} : {})};
}

/** The atom on every kind (a descriptor whose domain is not known). Singleton kinds are decided now when they can be. */
function atomEverywhere(atom: Atom): Dom {
    return simplify({
        undef: [atom],
        nul: [atom],
        t: [atom],
        f: [atom],
        nan: [atom],
        num: {set: {range: FULL_RANGE}, atoms: [atom]},
        str: {set: {cons: STR_TOP}, atoms: [atom]},
        arr: {item: TOP, minItems: 0, maxItems: Infinity, atoms: [atom]},
        obj: {fields: new Map(), exactKeys: null, atoms: [atom]},
        other: [atom],
    });
}

function strCons(partial: Partial<StrCons>): Dom {
    return {str: {set: {cons: {...STR_TOP, ...partial}}, atoms: NONE}};
}

function points(values: ReadonlyArray<JsonValue>): Dom | undefined {
    let dom: Dom = EMPTY;
    for (const value of values) {
        const one = pointDom(value);
        if (!one || (typeof value === 'number' && !Number.isFinite(value))) return undefined;
        dom = join(dom, one);
    }
    return dom;
}

/** Read one serialised descriptor. Exact: the reading accepts what the predicate accepts (atoms included). */
export function readDescriptor(s: SerializedConstraint): Dom {
    const p = s.params;
    switch (s.constraint) {
        case 'min':
            if (isNum(p.min)) return rangeDom({...FULL_RANGE, lo: p.min});
            break;
        case 'max':
            if (isNum(p.max)) return rangeDom({...FULL_RANGE, hi: p.max});
            break;
        case 'greaterThan':
            if (isNum(p.exclusiveMin)) return rangeDom({...FULL_RANGE, lo: p.exclusiveMin, loInc: false});
            break;
        case 'lessThan':
            if (isNum(p.exclusiveMax)) return rangeDom({...FULL_RANGE, hi: p.exclusiveMax, hiInc: false});
            break;
        case 'between':
            if (isNum(p.min) && isNum(p.max)) return rangeDom({...FULL_RANGE, lo: p.min, hi: p.max});
            break;
        case 'integer':
            return rangeDom({lo: -Infinity, loInc: false, hi: Infinity, hiInc: false, int: true});
        case 'finite':
            return rangeDom({lo: -Infinity, loInc: false, hi: Infinity, hiInc: false, int: false});
        case 'string':
            return strCons({});
        case 'minLength':
        case 'notEmpty':
            if (isNum(p.minLength)) return strCons({minLen: Math.max(0, Math.ceil(p.minLength))});
            break;
        case 'maxLength':
            if (isNum(p.maxLength)) return strCons({maxLen: Math.floor(p.maxLength)});
            break;
        case 'startsWith':
            if (typeof p.prefix === 'string') return strCons({prefixes: [p.prefix]});
            break;
        case 'endsWith':
            if (typeof p.suffix === 'string') return strCons({suffixes: [p.suffix]});
            break;
        case 'contains':
            if (typeof p.part === 'string') return strCons({contains: [p.part]});
            break;
        case 'boolean':
            return {t: NONE, f: NONE};
        case 'oneOf':
            if (Array.isArray(p.values)) {
                const dom = points(p.values);
                if (dom) return dom;
            }
            break;
        case 'const':
            if (Object.prototype.hasOwnProperty.call(p, 'value')) {
                const dom = points([p.value as JsonValue]);
                if (dom) return dom;
            }
            break;
        case 'nullable':
            if (isSerialized(p.item)) return join(readDescriptor(p.item), {nul: NONE});
            break;
        case 'arrayOf':
            if (isSerialized(p.item)) {
                const min = p.minItems === undefined ? 0 : isNum(p.minItems) ? Math.ceil(p.minItems) : NaN;
                const max =
                    p.maxItems === undefined ? Infinity : isNum(p.maxItems) ? Math.floor(p.maxItems) : NaN;
                if (!Number.isNaN(min) && !Number.isNaN(max)) {
                    return {
                        arr: {
                            item: readDescriptor(p.item),
                            minItems: Math.max(0, min),
                            maxItems: max,
                            atoms: NONE,
                        },
                    };
                }
            }
            break;
        case 'fields': {
            const dom = readFields(p);
            if (dom) return dom;
            break;
        }
        case 'defined':
            // Any value except `undefined` (DEC-117).
            return DEFINED;
        case 'function':
            // A function (DEC-117): an atom on the kind functions belong to, decided by its own predicate.
            return {other: [makeAtom(s)]};
        default:
            break;
    }
    const atom = makeAtom(s);
    if (STRING_ATOMS.has(s.constraint)) return {str: {set: {cons: STR_TOP}, atoms: [atom]}};
    if (s.constraint === 'multipleOf') {
        return {num: {set: {range: FULL_RANGE}, atoms: [atom]}};
    }
    if (OBJECT_ATOMS.has(s.constraint)) return {obj: {fields: new Map(), exactKeys: null, atoms: [atom]}};
    return atomEverywhere(atom);
}

function readFields(p: ConstraintParams): Dom | undefined {
    const fields = p.fields;
    if (!isObj(fields)) return undefined;
    // An omitted `extra` is an EXACT object (DEC-114); a stored `'allow'` is an open one. Any other stored mode
    // (the 0.3.0 `'reject'` included) is refused by the definition, so it stays opaque here.
    const open = Object.prototype.hasOwnProperty.call(p, 'extra');
    if (open && p.extra !== 'allow') return undefined;
    const models = new Map<string, FieldModel>();
    for (const name of Object.keys(fields)) {
        const field = fields[name];
        if (!isObj(field) || !Array.isArray(field.stack) || !field.stack.every(isSerialized))
            return undefined;
        const dom = withoutUndefined(readStack(field.stack as SerializedConstraint[]));
        models.set(name, {dom, presence: field.optional === true ? 'optional' : 'required'});
    }
    return {obj: {fields: models, exactKeys: open ? null : Object.keys(fields), atoms: NONE}};
}

/** A stack is a conjunction: the meet of its readings. An empty stack accepts every value. */
export function readStack(stack: ReadonlyArray<SerializedConstraint>): Dom {
    return stack.reduce<Dom>((dom, s) => meet(dom, readDescriptor(s)), TOP);
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** The next double after `x` towards `dir` (+1 or -1). */
export function nextAfter(x: number, dir: 1 | -1): number {
    if (Number.isNaN(x) || x === dir * Infinity) return x;
    if (x === 0) return dir * Number.MIN_VALUE;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    let hi = view.getUint32(0);
    let lo = view.getUint32(4);
    if (x > 0 === dir > 0) {
        lo = (lo + 1) >>> 0;
        if (lo === 0) hi = (hi + 1) >>> 0;
    } else {
        if (lo === 0) hi = (hi - 1) >>> 0;
        lo = (lo - 1) >>> 0;
    }
    view.setUint32(0, hi);
    view.setUint32(4, lo);
    return view.getFloat64(0);
}

/** The smallest integer above `x` (an integer `x` itself excluded), exact past 2^53 too. */
function intAbove(x: number): number {
    if (!Number.isInteger(x)) return Math.ceil(x);
    const next = x + 1;
    return next === x ? nextAfter(x, 1) : next;
}

function intBelow(x: number): number {
    if (!Number.isInteger(x)) return Math.floor(x);
    const next = x - 1;
    return next === x ? nextAfter(x, -1) : next;
}

/** An integer range with inclusive integer ends (or open infinite ones), so its ends are its extreme members. */
function normaliseRange(r: NumRange): NumRange {
    if (!r.int) return r;
    const lo = r.lo === -Infinity ? -Infinity : r.loInc ? Math.ceil(r.lo) : intAbove(r.lo);
    const hi = r.hi === Infinity ? Infinity : r.hiInc ? Math.floor(r.hi) : intBelow(r.hi);
    return {lo, loInc: lo !== -Infinity, hi, hiInc: hi !== Infinity, int: true};
}

function rangeEmpty(r: NumRange): boolean {
    const n = normaliseRange(r);
    if (n.lo > n.hi) return true;
    return n.lo === n.hi && !(n.loInc && n.hiInc);
}

function inRange(r: NumRange, v: number): boolean {
    if (Number.isNaN(v)) return false;
    if (r.int && !Number.isInteger(v)) return false;
    const aboveLo = v > r.lo || (v === r.lo && r.loInc);
    const belowHi = v < r.hi || (v === r.hi && r.hiInc);
    return aboveLo && belowHi;
}

function meetRange(a: NumRange, b: NumRange): NumRange {
    const lo = a.lo > b.lo ? a : b.lo > a.lo ? b : {lo: a.lo, loInc: a.loInc && b.loInc};
    const hi = a.hi < b.hi ? a : b.hi < a.hi ? b : {hi: a.hi, hiInc: a.hiInc && b.hiInc};
    return {lo: lo.lo, loInc: lo.loInc, hi: hi.hi, hiInc: hi.hiInc, int: a.int || b.int};
}

/** A ⊆ B over the reals (sound for doubles: every double is a real, and membership is the same comparison). */
function rangeSubset(a0: NumRange, b0: NumRange): boolean {
    if (rangeEmpty(a0)) return true;
    const a = normaliseRange(a0);
    const b = normaliseRange(b0);
    if (b.int && !a.int) {
        return a.lo === a.hi && a.loInc && a.hiInc && inRange(b, a.lo);
    }
    const loOk = a.lo > b.lo || (a.lo === b.lo && (b.loInc || !a.loInc));
    const hiOk = a.hi < b.hi || (a.hi === b.hi && (b.hiInc || !a.hiInc));
    return loOk && hiOk;
}

/**
 * The members of a range when it is a small finite set (a pinned real, or a short run of integers). A run is
 * enumerated only between safe integers: past `2 ** 53` the doubles are spaced more than 1 apart, so `v + 1`
 * can equal `v` and the run is not the integers between its ends; it is left not enumerable (the caller then
 * answers without a proof), never walked.
 */
function rangeMembers(r0: NumRange, limit: number): number[] | undefined {
    if (rangeEmpty(r0)) return [];
    const r = normaliseRange(r0);
    if (r.lo === r.hi) return [r.lo];
    if (!r.int || !Number.isSafeInteger(r.lo) || !Number.isSafeInteger(r.hi) || r.hi - r.lo >= limit)
        return undefined;
    const out: number[] = [];
    for (let v = r.lo; v <= r.hi; v++) out.push(v);
    return out;
}

// ---------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------

/** Code points, as DEC-101 counts them (a lone surrogate is one). */
export function codePointLength(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++, n++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) i++;
        }
    }
    return n;
}

function inStrCons(c: StrCons, s: string): boolean {
    const n = codePointLength(s);
    return (
        n >= c.minLen &&
        n <= c.maxLen &&
        c.prefixes.every(p => s.startsWith(p)) &&
        c.suffixes.every(x => s.endsWith(x)) &&
        c.contains.every(x => s.includes(x))
    );
}

const uniq = <T>(xs: ReadonlyArray<T>): T[] => Array.from(new Set(xs));

function meetStrCons(a: StrCons, b: StrCons): StrCons {
    return {
        minLen: Math.max(a.minLen, b.minLen),
        maxLen: Math.min(a.maxLen, b.maxLen),
        prefixes: uniq([...a.prefixes, ...b.prefixes]),
        suffixes: uniq([...a.suffixes, ...b.suffixes]),
        contains: uniq([...a.contains, ...b.contains]),
    };
}

/**
 * A literal of `c` that is longer than the length allows, or two prefixes (or suffixes) that cannot both hold,
 * makes it empty. A string is at least as long, in code points, as any literal it starts with, ends with or
 * contains (a surrogate pair split across the boundary still needs a unit on the other side).
 */
function strConsEmpty(c: StrCons): boolean {
    if (c.minLen > c.maxLen) return true;
    const literals = [...c.prefixes, ...c.suffixes, ...c.contains];
    if (literals.some(l => codePointLength(l) > c.maxLen)) return true;
    const clash = (xs: ReadonlyArray<string>, fits: (x: string, y: string) => boolean) =>
        xs.some(x => xs.some(y => !fits(x, y) && !fits(y, x)));
    return clash(c.prefixes, (x, y) => x.startsWith(y)) || clash(c.suffixes, (x, y) => x.endsWith(y));
}

function strConsSubset(a: StrCons, b: StrCons): boolean {
    if (strConsEmpty(a)) return true;
    if (a.minLen < b.minLen || a.maxLen > b.maxLen) return false;
    const literals = [...a.prefixes, ...a.suffixes, ...a.contains];
    return (
        b.prefixes.every(p => p === '' || a.prefixes.some(q => q.startsWith(p))) &&
        b.suffixes.every(x => x === '' || a.suffixes.some(q => q.endsWith(x))) &&
        b.contains.every(x => x === '' || literals.some(q => q.includes(x)))
    );
}

// ---------------------------------------------------------------------------
// Atoms
// ---------------------------------------------------------------------------

function mergeAtoms(a: Cond, b: Cond): Cond {
    if (b.length === 0) return a;
    if (a.length === 0) return b;
    const keys = new Set(a.map(x => x.key));
    return [...a, ...b.filter(x => !keys.has(x.key))];
}

/** `true`/`false` when every atom's check decides `v`, `undefined` when one cannot (no check, or it threw). */
function atomsHold(atoms: Cond, v: unknown): boolean | undefined {
    let decided = true;
    for (const atom of atoms) {
        if (!atom.check) {
            decided = false;
            continue;
        }
        let ok: boolean;
        try {
            ok = atom.check(v) === true;
        } catch {
            decided = false;
            continue;
        }
        if (!ok) return false;
    }
    return decided ? true : undefined;
}

/** Atoms with no check, or whose check threw, for `v`: what is left undecided on a point. */
function undecided(atoms: Cond, v: unknown): Cond {
    return atoms.filter(atom => {
        if (!atom.check) return true;
        try {
            atom.check(v);
            return false;
        } catch {
            return true;
        }
    });
}

function condSubset(a: Cond, b: Cond): boolean {
    const keys = new Set(a.map(x => x.key));
    return b.every(x => keys.has(x.key));
}

// ---------------------------------------------------------------------------
// Meet (intersection), join (union of disjoint or nested readings), simplification
// ---------------------------------------------------------------------------

const SINGLETONS = ['undef', 'nul', 't', 'f', 'nan', 'other'] as const;
type Singleton = (typeof SINGLETONS)[number];

const SINGLETON_VALUE: Readonly<Record<Exclude<Singleton, 'other'>, unknown>> = {
    undef: undefined,
    nul: null,
    t: true,
    f: false,
    nan: NaN,
};

/** Decide the atoms that can be decided: on a singleton kind, and on each point of a finite set. */
function simplify(dom: Mutable<Dom>): Dom {
    for (const k of SINGLETONS) {
        const cond = dom[k];
        if (!cond || cond.length === 0 || k === 'other') continue;
        const v = SINGLETON_VALUE[k];
        const held = atomsHold(cond, v);
        if (held === false) delete dom[k];
        else dom[k] = undecided(cond, v);
    }
    if (dom.num && 'points' in dom.num.set && dom.num.atoms.length > 0) {
        const kept = dom.num.set.points.filter(v => atomsHold(dom.num!.atoms, v) !== false);
        const left = uniq(kept.flatMap(v => undecided(dom.num!.atoms, v)));
        dom.num = {set: {points: kept}, atoms: left};
    }
    if (dom.str && 'points' in dom.str.set && dom.str.atoms.length > 0) {
        const kept = dom.str.set.points.filter(v => atomsHold(dom.str!.atoms, v) !== false);
        const left = uniq(kept.flatMap(v => undecided(dom.str!.atoms, v)));
        dom.str = {set: {points: kept}, atoms: left};
    }
    return dom;
}

function meetNum(a: NumPart, b: NumPart): NumPart {
    const atoms = mergeAtoms(a.atoms, b.atoms);
    if ('points' in a.set && 'points' in b.set) {
        const bs = b.set.points;
        return {set: {points: a.set.points.filter(v => bs.some(w => w === v))}, atoms};
    }
    if ('points' in a.set) {
        const r = (b.set as {range: NumRange}).range;
        return {set: {points: a.set.points.filter(v => inRange(r, v))}, atoms};
    }
    if ('points' in b.set) return meetNum(b, a);
    return {set: {range: meetRange(a.set.range, (b.set as {range: NumRange}).range)}, atoms};
}

function meetStr(a: StrPart, b: StrPart): StrPart {
    const atoms = mergeAtoms(a.atoms, b.atoms);
    if ('points' in a.set && 'points' in b.set) {
        const bs = b.set.points;
        return {set: {points: a.set.points.filter(v => bs.includes(v))}, atoms};
    }
    if ('points' in a.set) {
        const c = (b.set as {cons: StrCons}).cons;
        return {set: {points: a.set.points.filter(v => inStrCons(c, v))}, atoms};
    }
    if ('points' in b.set) return meetStr(b, a);
    return {set: {cons: meetStrCons(a.set.cons, (b.set as {cons: StrCons}).cons)}, atoms};
}

/** How `part` reads `name`: its own field model, `absent` for an exact object that does not declare it, or anything. */
export function fieldOf(part: ObjPart, name: string): FieldModel {
    const own = part.fields.get(name);
    if (own) return own;
    if (part.exactKeys && !part.exactKeys.includes(name)) return {dom: EMPTY, presence: 'absent'};
    return {dom: DEFINED, presence: 'optional'};
}

function meetObj(a: ObjPart, b: ObjPart): ObjPart | undefined {
    const exactKeys =
        a.exactKeys && b.exactKeys
            ? a.exactKeys.filter(k => b.exactKeys!.includes(k))
            : (a.exactKeys ?? b.exactKeys);
    const fields = new Map<string, FieldModel>();
    for (const name of uniq([...a.fields.keys(), ...b.fields.keys()])) {
        const fa = fieldOf(a, name);
        const fb = fieldOf(b, name);
        let presence: Presence;
        if (fa.presence === 'absent' || fb.presence === 'absent') {
            if (fa.presence === 'required' || fb.presence === 'required') return undefined;
            presence = 'absent';
        } else {
            presence = fa.presence === 'required' || fb.presence === 'required' ? 'required' : 'optional';
        }
        if (presence === 'required' && exactKeys && !exactKeys.includes(name)) return undefined;
        fields.set(name, {dom: presence === 'absent' ? EMPTY : meet(fa.dom, fb.dom), presence});
    }
    return {fields, exactKeys, atoms: mergeAtoms(a.atoms, b.atoms)};
}

/** The intersection. Exact when both readings are. */
export function meet(a: Dom, b: Dom): Dom {
    if (a === TOP) return b;
    if (b === TOP || a === b) return a;
    const out: Mutable<Dom> = {};
    for (const k of SINGLETONS) {
        const x = a[k];
        const y = b[k];
        if (x && y) out[k] = mergeAtoms(x, y);
    }
    if (a.num && b.num) out.num = meetNum(a.num, b.num);
    if (a.str && b.str) out.str = meetStr(a.str, b.str);
    if (a.arr && b.arr) {
        out.arr = {
            item: meet(a.arr.item, b.arr.item),
            minItems: Math.max(a.arr.minItems, b.arr.minItems),
            maxItems: Math.min(a.arr.maxItems, b.arr.maxItems),
            atoms: mergeAtoms(a.arr.atoms, b.arr.atoms),
        };
    }
    if (a.obj && b.obj) {
        const obj = meetObj(a.obj, b.obj);
        if (obj) out.obj = obj;
    }
    return simplify(out);
}

/**
 * A union that is exact when, kind by kind, at most one side is present or one side contains the other (what
 * `Nullable` and `OneOf` build). Otherwise the kind widens to its top: an over-approximation, so `join` is
 * used only where a superset is safe (the producer side) or the kinds are disjoint.
 */
export function join(a: Dom, b: Dom): Dom {
    if (a === TOP || b === TOP) return TOP;
    const out: Mutable<Dom> = {};
    for (const k of SINGLETONS) {
        const x = a[k];
        const y = b[k];
        if (x && y) out[k] = condSubset(x, y) ? y : condSubset(y, x) ? x : NONE;
        else if (x || y) out[k] = x ?? y;
    }
    const pick = <P>(x: P | undefined, y: P | undefined, kind: keyof Dom, widen: () => P): P | undefined => {
        if (!x || !y) return x ?? y;
        if (subset({[kind]: x} as Dom, {[kind]: y} as Dom)) return y;
        if (subset({[kind]: y} as Dom, {[kind]: x} as Dom)) return x;
        return widen();
    };
    const num = (() => {
        if (a.num && b.num && 'points' in a.num.set && 'points' in b.num.set) {
            const atoms = condSubset(a.num.atoms, b.num.atoms)
                ? b.num.atoms
                : condSubset(b.num.atoms, a.num.atoms)
                  ? a.num.atoms
                  : NONE;
            return {set: {points: uniq([...a.num.set.points, ...b.num.set.points])}, atoms};
        }
        return pick(a.num, b.num, 'num', () => TOP.num!);
    })();
    const str = (() => {
        if (a.str && b.str && 'points' in a.str.set && 'points' in b.str.set) {
            const atoms = condSubset(a.str.atoms, b.str.atoms)
                ? b.str.atoms
                : condSubset(b.str.atoms, a.str.atoms)
                  ? a.str.atoms
                  : NONE;
            return {set: {points: uniq([...a.str.set.points, ...b.str.set.points])}, atoms};
        }
        return pick(a.str, b.str, 'str', () => TOP.str!);
    })();
    if (num) out.num = num;
    if (str) out.str = str;
    const arr = pick(a.arr, b.arr, 'arr', () => TOP.arr!);
    if (arr) out.arr = arr;
    const obj = pick(a.obj, b.obj, 'obj', () => TOP.obj!);
    if (obj) out.obj = obj;
    return out;
}

// ---------------------------------------------------------------------------
// Emptiness and inclusion (the proof)
// ---------------------------------------------------------------------------

/** Provably empty. `false` means only "not shown empty". */
export function isEmpty(dom: Dom, depth = 0): boolean {
    if (dom === TOP) return false;
    if (depth > 32) return false;
    for (const k of SINGLETONS) if (dom[k]) return false;
    if (dom.num && !numEmpty(dom.num)) return false;
    if (dom.str && !strEmpty(dom.str)) return false;
    if (dom.arr && !arrEmpty(dom.arr, depth)) return false;
    if (dom.obj && !objEmpty(dom.obj, depth)) return false;
    return true;
}

const numEmpty = (n: NumPart): boolean =>
    'points' in n.set ? n.set.points.length === 0 : rangeEmpty(n.set.range);
const strEmpty = (s: StrPart): boolean =>
    'points' in s.set ? s.set.points.length === 0 : strConsEmpty(s.set.cons);
const arrEmpty = (a: ArrPart, depth: number): boolean =>
    a.minItems > a.maxItems || (a.minItems >= 1 && isEmpty(a.item, depth + 1));
const objEmpty = (o: ObjPart, depth: number): boolean =>
    [...o.fields.values()].some(f => f.presence === 'required' && isEmpty(f.dom, depth + 1));

function numSubset(a: NumPart, b: NumPart): boolean {
    if (numEmpty(a)) return true;
    if ('points' in a.set) {
        return a.set.points.every(v => {
            const inSet = 'points' in b.set ? b.set.points.some(w => w === v) : inRange(b.set.range, v);
            if (!inSet) return false;
            const held = atomsHold(b.atoms, v);
            return held === true || (held === undefined && condSubset(a.atoms, undecided(b.atoms, v)));
        });
    }
    if (!condSubset(a.atoms, b.atoms)) return false;
    if ('points' in b.set) {
        const members = rangeMembers(a.set.range, 4096);
        return !!members && numSubset({set: {points: members}, atoms: a.atoms}, b);
    }
    return rangeSubset(a.set.range, b.set.range);
}

function strSubset(a: StrPart, b: StrPart): boolean {
    if (strEmpty(a)) return true;
    if ('points' in a.set) {
        return a.set.points.every(v => {
            const inSet = 'points' in b.set ? b.set.points.includes(v) : inStrCons(b.set.cons, v);
            if (!inSet) return false;
            const held = atomsHold(b.atoms, v);
            return held === true || (held === undefined && condSubset(a.atoms, undecided(b.atoms, v)));
        });
    }
    if (!condSubset(a.atoms, b.atoms)) return false;
    if ('points' in b.set) return false; // an infinite set (strings of a shape) is never inside a finite one
    return strConsSubset(a.set.cons, b.set.cons);
}

function arrSubset(a: ArrPart, b: ArrPart, depth: number): boolean {
    if (arrEmpty(a, depth)) return true;
    if (!condSubset(a.atoms, b.atoms)) return false;
    const maxItems = isEmpty(a.item, depth + 1) ? 0 : a.maxItems;
    if (a.minItems < b.minItems || maxItems > b.maxItems) return false;
    return maxItems === 0 || subset(a.item, b.item, depth + 1);
}

function objSubset(a: ObjPart, b: ObjPart, depth: number): boolean {
    if (objEmpty(a, depth)) return true;
    if (!condSubset(a.atoms, b.atoms)) return false;
    if (b.exactKeys) {
        if (!a.exactKeys || !a.exactKeys.every(k => b.exactKeys!.includes(k))) return false;
    }
    for (const name of uniq([...a.fields.keys(), ...b.fields.keys()])) {
        const fa = fieldOf(a, name);
        const fb = fieldOf(b, name);
        if (fb.presence === 'required') {
            if (fa.presence !== 'required' || !subset(fa.dom, fb.dom, depth + 1)) return false;
        } else if (fb.presence === 'optional') {
            if (fa.presence !== 'absent' && !subset(fa.dom, fb.dom, depth + 1)) return false;
        } else if (fa.presence !== 'absent') {
            return false;
        }
    }
    return true;
}

/** A ⊆ B, proved from the readings. `false` means only "not proved". */
export function subset(a: Dom, b: Dom, depth = 0): boolean {
    if (b === TOP || a === b) return true;
    if (depth > 32) return false;
    if (a === TOP) return isTopLike(b);
    for (const k of SINGLETONS) {
        const x = a[k];
        if (!x) continue;
        const y = b[k];
        if (!y || !condSubset(x, y)) return false;
    }
    if (a.num && !numEmpty(a.num) && !(b.num && numSubset(a.num, b.num))) return false;
    if (a.str && !strEmpty(a.str) && !(b.str && strSubset(a.str, b.str))) return false;
    if (a.arr && !arrEmpty(a.arr, depth) && !(b.arr && arrSubset(a.arr, b.arr, depth))) return false;
    if (a.obj && !objEmpty(a.obj, depth) && !(b.obj && objSubset(a.obj, b.obj, depth))) return false;
    return true;
}

/** Whether `b` contains every value: only a reading equal to {@link TOP} in every kind does. */
function isTopLike(b: Dom): boolean {
    for (const k of SINGLETONS) if (!b[k] || b[k]!.length > 0) return false;
    if (
        !b.num ||
        b.num.atoms.length > 0 ||
        'points' in b.num.set ||
        !rangeSubset(FULL_RANGE, b.num.set.range)
    ) {
        return false;
    }
    if (
        !b.str ||
        b.str.atoms.length > 0 ||
        'points' in b.str.set ||
        !strConsSubset(STR_TOP, b.str.set.cons)
    ) {
        return false;
    }
    if (!b.arr || b.arr.atoms.length > 0 || b.arr.minItems > 0 || b.arr.maxItems < Infinity) return false;
    if (b.arr.item !== TOP && !isTopLike(b.arr.item)) return false;
    if (!b.obj || b.obj.atoms.length > 0 || b.obj.exactKeys) return false;
    return [...b.obj.fields.values()].every(f => f.presence === 'optional' && subset(DEFINED, f.dom));
}

// ---------------------------------------------------------------------------
// Membership in a reading (orders candidates; the real predicates decide)
// ---------------------------------------------------------------------------

/** `true`/`false` by the reading, `undefined` when an atom cannot decide. */
export function contains(dom: Dom, v: unknown, depth = 0): boolean | undefined {
    if (dom === TOP) return true;
    if (depth > 32) return undefined;
    const cond = (c: Cond | undefined): boolean | undefined => (c ? atomsHold(c, v) : false);
    if (v === undefined) return cond(dom.undef);
    if (v === null) return cond(dom.nul);
    if (v === true) return cond(dom.t);
    if (v === false) return cond(dom.f);
    if (typeof v === 'number') {
        if (Number.isNaN(v)) return cond(dom.nan);
        const n = dom.num;
        if (!n) return false;
        const inSet = 'points' in n.set ? n.set.points.some(w => w === v) : inRange(n.set.range, v);
        return inSet ? atomsHold(n.atoms, v) : false;
    }
    if (typeof v === 'string') {
        const s = dom.str;
        if (!s) return false;
        const inSet = 'points' in s.set ? s.set.points.includes(v) : inStrCons(s.set.cons, v);
        return inSet ? atomsHold(s.atoms, v) : false;
    }
    if (Array.isArray(v)) {
        const a = dom.arr;
        if (!a) return false;
        if (v.length < a.minItems || v.length > a.maxItems) return false;
        let result: boolean | undefined = atomsHold(a.atoms, v);
        if (result === false) return false;
        for (let i = 0; i < v.length; i++) {
            if (!(i in v)) continue;
            const r = contains(a.item, v[i], depth + 1);
            if (r === false) return false;
            if (r === undefined) result = undefined;
        }
        return result;
    }
    if (typeof v === 'object') {
        const o = dom.obj;
        if (!o) return false;
        const record = v as Record<string, unknown>;
        if (o.exactKeys && Object.keys(record).some(k => !o.exactKeys!.includes(k))) return false;
        let result: boolean | undefined = atomsHold(o.atoms, v);
        if (result === false) return false;
        for (const [name, field] of o.fields) {
            const present = Object.prototype.hasOwnProperty.call(record, name) && record[name] !== undefined;
            if (!present) {
                if (field.presence === 'required') return false;
                continue;
            }
            if (field.presence === 'absent') return false;
            const r = contains(field.dom, record[name], depth + 1);
            if (r === false) return false;
            if (r === undefined) result = undefined;
        }
        return result;
    }
    return cond(dom.other);
}

// ---------------------------------------------------------------------------
// Paths (what a relation's reference reads)
// ---------------------------------------------------------------------------

/**
 * The values `read(value, [segment])` can give for a value in `dom` (own properties only, `undefined` below a
 * primitive or for a missing key, as `Contracts/operand` reads). An over-approximation.
 */
export function project(dom: Dom, segment: string | number): Dom {
    if (dom === TOP) return TOP;
    let out: Dom = EMPTY;
    const below = SINGLETONS.some(k => !!dom[k]) || !!dom.num || !!dom.str;
    if (below) out = join(out, {undef: NONE});
    if (dom.arr) {
        if (typeof segment === 'number') out = join(out, withUndefined(dom.arr.item));
        else if (segment === 'length') {
            out = join(
                out,
                rangeDom({lo: dom.arr.minItems, loInc: true, hi: dom.arr.maxItems, hiInc: true, int: true}),
            );
        } else out = TOP;
    }
    if (dom.obj && out !== TOP) {
        if (dom.obj.atoms.length > 0) return TOP;
        const field = fieldOf(dom.obj, String(segment));
        if (field.presence === 'required') out = join(out, field.dom);
        else if (field.presence === 'optional') out = join(out, withUndefined(field.dom));
        else out = join(out, {undef: NONE});
    }
    return out;
}

export function projectPath(dom: Dom, path: ReadonlyArray<string | number>): Dom {
    return path.reduce<Dom>((d, segment) => project(d, segment), dom);
}

/**
 * The values whose `read(value, path)` lies in `dom`. An over-approximation (a superset), so it is used only to
 * add facts on the producer side.
 */
export function liftPath(path: ReadonlyArray<string | number>, dom: Dom): Dom {
    if (path.length === 0) return dom;
    if (dom === TOP) return TOP;
    const [head, ...rest] = path;
    const inner = liftPath(rest, dom);
    const readsUndefined = !!inner.undef;
    const field: FieldModel = {
        dom: withoutUndefined(inner),
        presence: readsUndefined ? 'optional' : 'required',
    };
    const obj: ObjPart = {fields: new Map([[String(head), field]]), exactKeys: null, atoms: NONE};
    const out: Mutable<Dom> = {obj, arr: TOP.arr};
    if (readsUndefined) {
        for (const k of SINGLETONS) out[k] = NONE;
        out.num = TOP.num;
        out.str = TOP.str;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Candidates (values a reading holds, preferring ones outside another)
// ---------------------------------------------------------------------------

const SAMPLE_NUMBERS = [
    0,
    1,
    -1,
    0.5,
    -0.5,
    2,
    10,
    100,
    -100,
    1e9,
    -1e9,
    Number.MAX_SAFE_INTEGER,
    Infinity,
    -Infinity,
];
const FILLERS = ['a', 'Z', '0', ' ', 'é', '😀'];
const MAX_CANDIDATES = 400;
const FORMAT_SEEDS = [
    '00000000-0000-4000-8000-000000000000',
    'a@example.com',
    'https://example.com',
    '2020-01-01T00:00:00Z',
    '2020-01-01',
    'PT1S',
    '127.0.0.1',
    '+15551234567',
    '0a',
];

function numCandidates(n: NumPart, hint?: NumPart): number[] {
    if ('points' in n.set) return [...n.set.points];
    const r = n.set.range;
    const seeds: number[] = [...SAMPLE_NUMBERS];
    const around = (x: number) => {
        if (!Number.isFinite(x)) {
            seeds.push(x, x > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE);
            return;
        }
        seeds.push(
            x,
            nextAfter(x, 1),
            nextAfter(x, -1),
            x + 1,
            x - 1,
            x + 0.5,
            x - 0.5,
            Math.floor(x),
            Math.ceil(x),
        );
    };
    around(r.lo);
    around(r.hi);
    if (Number.isFinite(r.lo) && Number.isFinite(r.hi))
        seeds.push((r.lo + r.hi) / 2, Math.round((r.lo + r.hi) / 2));
    if (hint) {
        if ('points' in hint.set) hint.set.points.forEach(around);
        else {
            around(hint.set.range.lo);
            around(hint.set.range.hi);
        }
    }
    return uniq(seeds.filter(v => inRange(r, v)));
}

/** The shortest string of `c` built around `filler` with at least `length` code points. */
function assemble(c: StrCons, length: number, filler: string): string {
    const longest = (xs: ReadonlyArray<string>) => xs.reduce((m, x) => (x.length > m.length ? x : m), '');
    const prefix = longest(c.prefixes);
    const suffix = longest(c.suffixes);
    const middle = c.contains.filter(x => !prefix.includes(x) && !suffix.includes(x)).join('');
    let s = prefix + middle;
    while (codePointLength(s + suffix) < length) s += filler;
    return s + suffix;
}

function strCandidates(s: StrPart, hint?: StrPart): string[] {
    if ('points' in s.set) return [...s.set.points];
    const c = s.set.cons;
    const lengths = [c.minLen, c.minLen + 1, c.maxLen, c.maxLen - 1, 0, 1, 2, 5];
    if (hint && 'cons' in hint.set) {
        const h = hint.set.cons;
        lengths.push(h.minLen - 1, h.minLen, h.maxLen, h.maxLen + 1);
    }
    const out: string[] = [];
    if (hint && 'points' in hint.set) out.push(...hint.set.points.map(p => `${p}x`));
    for (const length of uniq(lengths.filter(l => Number.isFinite(l) && l >= 0 && l <= 10000))) {
        for (const filler of FILLERS) out.push(assemble(c, length, filler));
    }
    // A string read only by identity (a format, a pattern) rarely holds a filler string: offer one sample of each
    // built-in format. They are candidates like any other, kept only where the atoms' own predicates accept them.
    if (s.atoms.length > 0) out.push(...FORMAT_SEEDS);
    return uniq(out.filter(v => inStrCons(c, v)));
}

function arrCandidates(a: ArrPart, hint: ArrPart | undefined, depth: number): unknown[][] {
    if (depth > 4) return [];
    const lengths = [a.minItems, a.minItems + 1, 0, 1, 2];
    if (Number.isFinite(a.maxItems)) lengths.push(a.maxItems);
    if (hint) lengths.push(hint.minItems - 1, hint.maxItems + 1);
    const members = candidates(a.item, undefined, depth + 1).slice(0, 3);
    const outside = hint ? candidates(a.item, hint.item, depth + 1).slice(0, 8) : [];
    const out: unknown[][] = [];
    for (const length of uniq(
        lengths.filter(l => Number.isFinite(l) && l >= a.minItems && l <= a.maxItems && l <= 64),
    )) {
        if (length === 0) {
            out.push([]);
            continue;
        }
        if (members.length === 0) continue;
        const fill = members[0];
        out.push(Array.from({length}, () => fill));
        for (const w of [...outside, ...members.slice(1)])
            out.push([w, ...Array.from({length: length - 1}, () => fill)]);
    }
    return out;
}

function setKey(record: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(record, key, {value, enumerable: true, writable: true, configurable: true});
}

function objCandidates(o: ObjPart, hint: ObjPart | undefined, depth: number): object[] {
    if (depth > 4) return [];
    const base: Record<string, unknown> = {};
    const optional: Array<[string, Dom]> = [];
    for (const [name, field] of o.fields) {
        if (field.presence === 'required') {
            const sample = candidates(field.dom, undefined, depth + 1)[0];
            if (sample === undefined) return [];
            setKey(base, name, sample);
        } else if (field.presence === 'optional') optional.push([name, field.dom]);
    }
    const out: object[] = [base];
    const variant = (edit: (r: Record<string, unknown>) => void) => {
        const r: Record<string, unknown> = {};
        Object.keys(base).forEach(k => setKey(r, k, base[k]));
        edit(r);
        out.push(r);
    };
    for (const [name, dom] of optional) {
        const sample = candidates(dom, undefined, depth + 1)[0];
        if (sample !== undefined) variant(r => setKey(r, name, sample));
    }
    const names = uniq([...o.fields.keys(), ...(hint ? hint.fields.keys() : [])]);
    for (const name of names) {
        const fa = fieldOf(o, name);
        if (fa.presence === 'absent') continue;
        const fb = hint ? fieldOf(hint, name) : undefined;
        for (const w of candidates(fa.dom, fb?.dom, depth + 1).slice(0, 8)) variant(r => setKey(r, name, w));
        if (fa.presence === 'optional') variant(r => delete r[name]);
    }
    if (!o.exactKeys) {
        const taken = new Set([...names, ...(o.exactKeys ?? [])]);
        let extra = 'witness';
        while (taken.has(extra)) extra += '_';
        variant(r => setKey(r, extra, 0));
    }
    return out;
}

/**
 * Values the reading `dom` holds (by its sets; its atoms are left to the real predicates), the ones likely
 * outside `outside` first. Deterministic and bounded.
 */
export function candidates(dom: Dom, outside?: Dom, depth = 0): unknown[] {
    const raw: unknown[] = [];
    if (dom.undef) raw.push(undefined);
    if (dom.nul) raw.push(null);
    if (dom.t) raw.push(true);
    if (dom.f) raw.push(false);
    if (dom.num) raw.push(...numCandidates(dom.num, outside?.num));
    if (dom.str) raw.push(...strCandidates(dom.str, outside?.str));
    if (dom.arr) raw.push(...arrCandidates(dom.arr, outside?.arr, depth));
    if (dom.obj) raw.push(...objCandidates(dom.obj, outside?.obj, depth));
    if (dom.nan) raw.push(NaN);
    if (dom.other) raw.push(witnessFunction);
    const kept = raw.filter(v => contains(dom, v, depth) !== false);
    if (!outside) return kept.slice(0, MAX_CANDIDATES);
    const out = kept.filter(v => contains(outside, v, depth) === false);
    const maybe = kept.filter(v => contains(outside, v, depth) === undefined);
    return [...out, ...maybe].slice(0, MAX_CANDIDATES);
}

function witnessFunction(): undefined {
    return undefined;
}

// ---------------------------------------------------------------------------
// The public answer
// ---------------------------------------------------------------------------

/** One descriptor, its serialised form, or a stack of either (a conjunction, as a parameter's stack is). */
export type FragmentLike =
    | ConstraintDescriptor<ConstraintParams, unknown>
    | SerializedConstraint
    | ReadonlyArray<ConstraintDescriptor<ConstraintParams, unknown> | SerializedConstraint>;

/** The answer of {@link fragmentImplies}. */
export type ImplicationAnswer =
    | {readonly verdict: 'implies'}
    | {readonly verdict: 'does-not-imply'; readonly witness: unknown}
    | {readonly verdict: 'unknown'; readonly reason: string};

/** A stack's serialised members. Throws on anything that is not a descriptor or its JSON. */
export function toStack(input: FragmentLike, where = 'fragmentImplies'): SerializedConstraint[] {
    const list = Array.isArray(input) ? input : [input];
    return list.map((d, i) => {
        const s =
            d && typeof (d as {toJSON?: unknown}).toJSON === 'function'
                ? (d as ConstraintDescriptor).toJSON()
                : d;
        if (!isSerialized(s)) {
            throw new TypeError(
                `${where}: entry ${i} is not a descriptor or its serialised form (a closure carries nothing to read)`,
            );
        }
        return {kind: s.kind, constraint: s.constraint, params: s.params};
    });
}

/** The conjunction of a stack's rehydrated predicates, or `undefined` when one identity cannot be rehydrated. */
export function stackPredicate(stack: ReadonlyArray<SerializedConstraint>): Predicate | undefined {
    try {
        const predicates = stack.map(s => constraintFromJSON(s).predicate);
        return v => predicates.every(p => p(v));
    } catch {
        return undefined;
    }
}

/** `true`/`false`, or `undefined` when the predicate threw (it then decides nothing). */
export function run(predicate: Predicate, v: unknown): boolean | undefined {
    try {
        return predicate(v) === true;
    } catch {
        return undefined;
    }
}

/** The identities in `b` read only by identity and not carried by `a`: why a proof could not close. */
export function unmatchedAtoms(a: Dom, b: Dom): string[] {
    const have = new Set<string>();
    const want = new Set<string>();
    collectAtoms(a, have, new Set());
    collectAtoms(b, want, new Set());
    const out: string[] = [];
    for (const key of want)
        if (!have.has(key)) out.push((JSON.parse(key) as SerializedConstraint).constraint);
    return uniq(out);
}

function collectAtoms(dom: Dom, into: Set<string>, visited: Set<Dom>): void {
    if (dom === TOP || visited.has(dom)) return;
    visited.add(dom);
    const add = (c?: Cond) => c?.forEach(a => into.add(a.key));
    SINGLETONS.forEach(k => add(dom[k]));
    add(dom.num?.atoms);
    add(dom.str?.atoms);
    if (dom.arr) {
        add(dom.arr.atoms);
        collectAtoms(dom.arr.item, into, visited);
    }
    if (dom.obj) {
        add(dom.obj.atoms);
        dom.obj.fields.forEach(f => collectAtoms(f.dom, into, visited));
    }
}

/**
 * Whether every value `a` accepts also satisfies `b` (`a ⊨ b`), for single-value descriptors: `b`'s set
 * contains `a`'s. Each side is one descriptor, its `toJSON()`, or a stack (a conjunction) of them. See the
 * module comment for what is read; a witness is always a value both real predicates were run on.
 */
export function fragmentImplies(a: FragmentLike, b: FragmentLike): ImplicationAnswer {
    const sa = toStack(a);
    const sb = toStack(b);
    const da = readStack(sa);
    const db = readStack(sb);
    if (isEmpty(da) || subset(da, db)) return {verdict: 'implies'};
    const pa = stackPredicate(sa);
    const pb = stackPredicate(sb);
    if (!pa || !pb) {
        return {
            verdict: 'unknown',
            reason: 'a descriptor could not be rehydrated (its identity is not registered), so no witness can be checked',
        };
    }
    for (const v of candidates(da, db)) {
        if (run(pa, v) === true && run(pb, v) === false) return {verdict: 'does-not-imply', witness: v};
    }
    return {verdict: 'unknown', reason: unknownReason(da, db)};
}

export function unknownReason(a: Dom, b: Dom): string {
    const unmatched = unmatchedAtoms(a, b);
    return unmatched.length > 0
        ? `not proved: ${unmatched.join(', ')} on the consumer side is read only by identity, and the producer side does not carry the same descriptor; no candidate witness passed both real predicates`
        : 'not proved, and no candidate witness passed both real predicates (a reading the real predicates refuse, or a gap between doubles)';
}
