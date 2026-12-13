/**
 * Dates, timestamps and durations as contracts (DEC-103, DEC-104).
 *
 * A time value arrives as a string, and two strings that name the same instant need not be equal or even
 * ordered the way the instants are: `2026-11-24T07:00:00-05:00` and `2026-11-24T12:00:00Z` are one instant,
 * and `2026-11-24T13:00:00+02:00` is EARLIER than `2026-11-24T12:00:00Z` although it sorts after it. So
 * this module reads a time string into an exact number of milliseconds and checks and compares that number.
 * A string that is not a valid time of the expected kind is rejected; it is never coerced, rounded or
 * truncated (adorn validates, it does not normalise).
 *
 * ## The three kinds (the semantics of Axiform's LANG-TIME, its candidate C; shared vectors in
 * `test/vectors/rule-time.json`)
 *
 * Every value is a whole number of milliseconds, in the proleptic Gregorian calendar in UTC with no leap
 * seconds (every day is 86 400 000 ms):
 *
 * - **date** — an RFC 3339 `full-date` `YYYY-MM-DD` (a real calendar day, years 0000-9999), read as the
 *   instant 00:00:00 UTC of that day.
 * - **timestamp** — an RFC 3339 `date-time` `YYYY-MM-DDTHH:MM:SS[.f](Z|±HH:MM)` (`t`/`z` allowed), read as
 *   the instant it names, its offset applied. Two kinds of RFC 3339 string are refused because they have no
 *   exact instant here: second 60 (a leap second) and a fraction finer than a millisecond (a non-zero
 *   digit past the third). So `Timestamp()` accepts a strict subset of what `StringContracts.DateTime()`
 *   accepts; see DEC-103.
 * - **duration** — an ISO 8601 duration of the subset `PnW`, or `P[nD][T[nH][nM][n[.f]S]]` with at least one
 *   part: upper-case designators, unsigned whole numbers (leading zeros allowed), a fraction on the seconds
 *   only and no finer than a millisecond, a day exactly 24 hours, weeks only on their own. Years and months
 *   are refused (their length depends on the calendar). The length must be at most 2^53−1 ms.
 *
 * ## What is here
 *
 * - The readers {@link parseDate}, {@link parseTimestamp} and {@link parseDuration}: the one definition of
 *   each form, returning the milliseconds or the reason the text is not one.
 * - Single-value descriptors {@link Date}, {@link Timestamp} and {@link Duration}, each with optional
 *   inclusive `min`/`max` bounds written in the same text form (`Timestamp({min: '2026-01-01T00:00:00Z'})`
 *   is "a timestamp no earlier than that instant").
 * - Relational clauses over a call's bindings (DEC-098) that compare two time values as instants or lengths:
 *   {@link LessThan}`('timestamp', Arg(0), Arg(1))` and its five siblings (DEC-104). Use them where
 *   `RelationContracts.LessThan` would compare the strings by code units.
 *
 * Not here: arithmetic (`timestamp + duration`), calendar fields (year, month, day), unit conversion, time
 * zones, and reading a clock. DEC-098 excludes arithmetic until it has a stated overflow model; a consumer
 * that needs it defines its own descriptor over the bindings with `defineConstraint`.
 */

import {defineConstraint, JsonObject, Predicate} from '../Core/Descriptor';
import {evaluate, Operand, OperandInput, render, toOperand} from './operand';

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

/** The time kinds. */
export type TimeType = 'date' | 'timestamp' | 'duration';

const TIME_TYPES: ReadonlyArray<TimeType> = ['date', 'timestamp', 'duration'];

/** A text read as a time value: its milliseconds, or why it is not one. */
export type TimeRead =
    | {readonly ok: true; readonly ms: number}
    /** `range`: the text has the duration form, but its length is past 2^53−1 ms. */
    | {readonly ok: false; readonly reason: string; readonly range?: true};

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;

const fail = (reason: string): TimeRead => ({ok: false, reason});

const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Days from 1970-01-01 to `y-m-d` in the proleptic Gregorian calendar (Howard Hinnant's `days_from_civil`;
 * exact integer arithmetic, year 0 is 1 BC).
 */
function daysFromCivil(y: number, m: number, d: number): number {
    const yy = m <= 2 ? y - 1 : y;
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

// ASCII digits only (`[0-9]`, not `\d`), and anchored at both ends without the `m` flag, so a trailing
// newline or a full-width digit is refused.
const DATE_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const TIMESTAMP_RE =
    /^([0-9]{4}-[0-9]{2}-[0-9]{2})[Tt]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]+))?(?:[Zz]|([+-])([0-9]{2}):([0-9]{2}))$/;

function readDays(s: string): {ok: true; days: number} | {ok: false; reason: string} {
    const m = DATE_RE.exec(s);
    if (!m) return {ok: false, reason: 'not an RFC 3339 full-date YYYY-MM-DD'};
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (mo < 1 || mo > 12) return {ok: false, reason: `month ${m[2]} is not 01-12`};
    const last = mo === 2 && isLeapYear(y) ? 29 : DAYS_IN_MONTH[mo - 1]!;
    if (d < 1 || d > last) return {ok: false, reason: `day ${m[3]} is not in ${m[1]}-${m[2]}`};
    return {ok: true, days: daysFromCivil(y, mo, d)};
}

/** The milliseconds of a fraction's digits: the first three, provided every later digit is 0. */
function fractionMs(digits: string | undefined): number | undefined {
    if (digits === undefined) return 0;
    if (/[1-9]/.test(digits.slice(3))) return undefined;
    return Number(digits.slice(0, 3).padEnd(3, '0'));
}

/** Read an RFC 3339 `full-date` as the instant 00:00:00 UTC of that day. */
export function parseDate(s: string): TimeRead {
    if (typeof s !== 'string') return fail('not a string');
    const r = readDays(s);
    return r.ok ? {ok: true, ms: r.days * MS_PER_DAY} : fail(r.reason);
}

/** Read an RFC 3339 `date-time` as the instant it names, its offset applied, to the millisecond. */
export function parseTimestamp(s: string): TimeRead {
    if (typeof s !== 'string') return fail('not a string');
    const m = TIMESTAMP_RE.exec(s);
    if (!m) {
        return fail(
            'not an RFC 3339 date-time (YYYY-MM-DDTHH:MM:SS, an optional fraction, then Z or ±HH:MM)',
        );
    }
    const day = readDays(m[1]!);
    if (!day.ok) return fail(day.reason);
    const [h, min, sec] = [Number(m[2]), Number(m[3]), Number(m[4])];
    if (h > 23) return fail(`hour ${m[2]} is not 00-23`);
    if (min > 59) return fail(`minute ${m[3]} is not 00-59`);
    if (sec === 60) return fail('second 60 is a leap second, which has no instant in this calendar');
    if (sec > 59) return fail(`second ${m[4]} is not 00-59`);
    const ms = fractionMs(m[5]);
    if (ms === undefined) return fail(`the fraction .${m[5]} is finer than a millisecond`);
    let offset = 0;
    if (m[6] !== undefined) {
        const [oh, om] = [Number(m[7]), Number(m[8])];
        if (oh > 23 || om > 59) return fail(`offset ${m[6]}${m[7]}:${m[8]} is not ±00:00-±23:59`);
        offset = (m[6] === '-' ? -1 : 1) * (oh * MS_PER_HOUR + om * MS_PER_MINUTE);
    }
    return {
        ok: true,
        ms: day.days * MS_PER_DAY + h * MS_PER_HOUR + min * MS_PER_MINUTE + sec * MS_PER_SECOND + ms - offset,
    };
}

// The duration grammar as one expression, written without lookaround so the same source can be emitted as a
// JSON Schema `pattern` (DEC-103): `PnW`, or `P` then days and/or a `T` part, where the `T` part has at least
// one of hours, minutes, seconds in that order, and the seconds carry at most three significant fraction
// digits (trailing zeros past the third are allowed and add nothing). The 2^53−1 ms bound is checked after.
const SECONDS = '[0-9]+(?:\\.[0-9]{1,3}0*)?S';
const TIME_PART = `T(?:[0-9]+H(?:[0-9]+M)?(?:${SECONDS})?|[0-9]+M(?:${SECONDS})?|${SECONDS})`;
const DURATION_SOURCE = `^P(?:[0-9]+W|[0-9]+D(?:${TIME_PART})?|${TIME_PART})$`;
const DURATION_RE = new RegExp(DURATION_SOURCE);
// The parts, read once the whole string has matched DURATION_RE.
const DURATION_PARTS_RE =
    /^P(?:([0-9]+)W|(?:([0-9]+)D)?(?:T(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)(?:\.([0-9]+))?S)?)?)$/;

/**
 * Read an ISO 8601 duration of the subset in this module's header as a length in milliseconds. A length past
 * 2^53−1 ms is refused with `range: true`.
 *
 * Exact without BigInt (the build targets ES2019). Every term and partial sum is a non-negative integer, and
 * floating-point rounding is monotone with 2^53 representable. So when the true length is at most 2^53−1,
 * every digit string, product and partial sum is at most that and is computed exactly; when it is more, some
 * partial sum (or `Infinity`, for a huge digit string) rounds to at least 2^53, and the later additions of
 * non-negative terms keep it there, so the bound check below refuses it.
 */
export function parseDuration(s: string): TimeRead {
    if (typeof s !== 'string') return fail('not a string');
    if (!DURATION_RE.test(s)) {
        const datePart = s.startsWith('P') ? s.slice(1).split('T')[0]! : '';
        if (/[YM]/.test(datePart)) {
            return fail(
                'years and months (Y, and M before T) have no fixed length, so they are not supported',
            );
        }
        return fail(
            'not an ISO 8601 duration of the supported form (PnW, or P[nD][T[nH][nM][n[.f]S]] with at least one part)',
        );
    }
    const [, w, d, h, min, sec, frac] = DURATION_PARTS_RE.exec(s)!;
    const part = (digits: string | undefined, unit: number) =>
        digits === undefined ? 0 : Number(digits) * unit;
    const total =
        part(w, MS_PER_WEEK) +
        part(d, MS_PER_DAY) +
        part(h, MS_PER_HOUR) +
        part(min, MS_PER_MINUTE) +
        part(sec, MS_PER_SECOND) +
        fractionMs(frac)!; // DURATION_RE already refused a fraction finer than a millisecond
    if (total > Number.MAX_SAFE_INTEGER) {
        return {ok: false, reason: `${s} is longer than 2^53−1 milliseconds`, range: true};
    }
    return {ok: true, ms: total};
}

const READERS: Readonly<Record<TimeType, (s: string) => TimeRead>> = {
    date: parseDate,
    timestamp: parseTimestamp,
    duration: parseDuration,
};

function readerFor(type: unknown, where: string): (s: string) => TimeRead {
    if (!TIME_TYPES.includes(type as TimeType)) {
        throw new TypeError(`${where}: the time type must be one of ${TIME_TYPES.join(', ')}`);
    }
    return READERS[type as TimeType];
}

/** The milliseconds of `value` read as `type`, or `undefined` when it is not a string of that form. */
function msOf(read: (s: string) => TimeRead, value: unknown): number | undefined {
    if (typeof value !== 'string') return undefined;
    const r = read(value);
    return r.ok ? r.ms : undefined;
}

// ---------------------------------------------------------------------------
// Single-value descriptors
// ---------------------------------------------------------------------------

/** Inclusive bounds, in the kind's own text form. */
export interface TimeBounds {
    min?: string;
    max?: string;
}

/** Stored params: the bounds as given (validated at construction), each key absent when unbounded. */
export interface TimeBoundsParams extends JsonObject {
    min?: string;
    max?: string;
}

const NOUN: Readonly<Record<TimeType, string>> = {
    date: 'an RFC 3339 date',
    timestamp: 'an RFC 3339 timestamp',
    duration: 'an ISO 8601 duration (weeks, or days, hours, minutes and seconds)',
};
const BOUND_WORDS: Readonly<Record<TimeType, [string, string]>> = {
    date: ['no earlier than', 'no later than'],
    timestamp: ['no earlier than', 'no later than'],
    duration: ['at least', 'at most'],
};

function deriveBounded(type: TimeType) {
    return ({min, max}: Readonly<TimeBoundsParams>): Predicate => {
        const read = READERS[type];
        const lo = min === undefined ? undefined : msOf(read, min);
        const hi = max === undefined ? undefined : msOf(read, max);
        // A rehydrated params object is not validated by the factory, so refuse a bad bound here too.
        if ((min !== undefined && lo === undefined) || (max !== undefined && hi === undefined)) {
            throw new TypeError(`time.${type}: a bound is not a valid ${type}`);
        }
        return (value: unknown) => {
            const ms = msOf(read, value);
            return ms !== undefined && (lo === undefined || ms >= lo) && (hi === undefined || ms <= hi);
        };
    };
}

function describeBounded(type: TimeType) {
    return ({min, max}: Readonly<TimeBoundsParams>): string => {
        const [lower, upper] = BOUND_WORDS[type];
        const parts = [
            ...(min !== undefined ? [`${lower} ${min}`] : []),
            ...(max !== undefined ? [`${upper} ${max}`] : []),
        ];
        return parts.length === 0 ? NOUN[type] : `${NOUN[type]} ${parts.join(' and ')}`;
    };
}

/**
 * `format: 'date'` is exactly the RFC 3339 full-date, which is exactly what the predicate accepts (before
 * bounds). Bounds have no JSON Schema keyword, so a bounded descriptor's fragment under-claims (DEC-029).
 */
export const dateConstraint = defineConstraint<TimeBoundsParams, string>({
    kind: 'string',
    constraint: 'time.date',
    paramKeys: ['min', 'max'],
    derive: deriveBounded('date'),
    describe: describeBounded('date'),
    schema: () => ({type: 'string', format: 'date'}),
});

/**
 * `format: 'date-time'` accepts every RFC 3339 date-time; the predicate accepts a subset (no leap second, no
 * sub-millisecond fraction, then bounds), so the fragment under-claims and never over-claims (DEC-029).
 */
export const timestampConstraint = defineConstraint<TimeBoundsParams, string>({
    kind: 'string',
    constraint: 'time.timestamp',
    paramKeys: ['min', 'max'],
    derive: deriveBounded('timestamp'),
    describe: describeBounded('timestamp'),
    schema: () => ({type: 'string', format: 'date-time'}),
});

/**
 * Not `format: 'duration'`: that keyword is RFC 3339 Appendix A's grammar, which has no fraction of a second
 * and no `PT1H5S` (hours then seconds), both of which this subset accepts, so emitting it would over-claim
 * (DEC-029). The fragment is the grammar itself as a `pattern`; only the 2^53−1 ms bound and the `min`/`max`
 * bounds are left to enforcement (an under-claim).
 */
export const durationConstraint = defineConstraint<TimeBoundsParams, string>({
    kind: 'string',
    constraint: 'time.duration',
    paramKeys: ['min', 'max'],
    derive: deriveBounded('duration'),
    describe: describeBounded('duration'),
    schema: () => ({type: 'string', pattern: DURATION_SOURCE}),
});

function bounded(type: TimeType, where: string, bounds: TimeBounds): TimeBoundsParams {
    if (bounds === null || typeof bounds !== 'object') {
        throw new TypeError(`${where}: bounds must be an object {min?, max?}`);
    }
    const read = READERS[type];
    const params: TimeBoundsParams = {};
    let lo: number | undefined;
    let hi: number | undefined;
    for (const key of ['min', 'max'] as const) {
        const bound = bounds[key];
        if (bound === undefined) continue;
        const r = typeof bound === 'string' ? read(bound) : fail('not a string');
        if (!r.ok) throw new TypeError(`${where}: \`${key}\` is not a valid ${type} (${r.reason})`);
        params[key] = bound;
        if (key === 'min') lo = r.ms;
        else hi = r.ms;
    }
    if (lo !== undefined && hi !== undefined && lo > hi) {
        throw new RangeError(
            `${where}: \`min\` (${bounds.min}) is after \`max\` (${bounds.max}) — no value could satisfy it`,
        );
    }
    return params;
}

/**
 * An RFC 3339 full-date (`2026-11-24`), optionally within inclusive `min`/`max` dates. Exported as `Date`
 * (the namespace member `TimeContracts.Date`); the local name avoids shadowing the global inside this file.
 */
function dateContract(bounds: TimeBounds = {}) {
    return dateConstraint(bounded('date', 'Date', bounds));
}
export {dateContract as Date};

/**
 * An RFC 3339 timestamp with an offset (`2026-11-24T12:00:00Z`), exact to the millisecond, optionally within
 * inclusive `min`/`max` instants: `Timestamp({min: '2026-01-01T00:00:00Z'})` accepts
 * `2025-12-31T19:00:00-05:00` (the same instant) and refuses `2026-01-01T00:30:00+01:00` (earlier).
 */
export function Timestamp(bounds: TimeBounds = {}) {
    return timestampConstraint(bounded('timestamp', 'Timestamp', bounds));
}

/** An ISO 8601 duration (`PT15M`, `P1DT2H`, `P2W`), optionally within inclusive `min`/`max` lengths. */
export function Duration(bounds: TimeBounds = {}) {
    return durationConstraint(bounded('duration', 'Duration', bounds));
}

// ---------------------------------------------------------------------------
// Comparing two time values in a clause (DEC-104)
// ---------------------------------------------------------------------------

export type TimeCompareOp = 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';

export interface TimeCompareParams extends JsonObject {
    type: TimeType;
    op: TimeCompareOp;
    left: Operand;
    right: Operand;
}

const SYMBOL: Readonly<Record<TimeCompareOp, string>> = {
    eq: '==',
    ne: '!=',
    lt: '<',
    le: '<=',
    gt: '>',
    ge: '>=',
};

const HOLDS: Readonly<Record<TimeCompareOp, (a: number, b: number) => boolean>> = {
    eq: (a, b) => a === b,
    ne: (a, b) => a !== b,
    lt: (a, b) => a < b,
    le: (a, b) => a <= b,
    gt: (a, b) => a > b,
    ge: (a, b) => a >= b,
};

/**
 * Both operands are read as `type`; the clause holds when both read and their milliseconds satisfy `op`. An
 * operand that is not a string of that form fails the clause whatever `op` is (`NotEqual` included), so
 * `Not(LessThan(...))` is not `GreaterThanEqual(...)` when an operand is unreadable — the DEC-098 rule for
 * incomparable operands.
 */
export const timeCompareRelation = defineConstraint<TimeCompareParams>({
    kind: 'generic',
    constraint: 'relation.time',
    paramKeys: ['type', 'op', 'left', 'right'],
    derive: ({type, op, left, right}) => {
        const read = readerFor(type, 'relation.time');
        if (!Object.prototype.hasOwnProperty.call(HOLDS, op)) {
            throw new TypeError(`relation.time: unknown operator ${String(op)}`);
        }
        const holds = HOLDS[op];
        return bindings => {
            const a = msOf(read, evaluate(left, bindings));
            const b = msOf(read, evaluate(right, bindings));
            return a !== undefined && b !== undefined && holds(a, b);
        };
    },
    describe: ({type, op, left, right}) => `${render(left)} ${SYMBOL[op]} ${render(right)}, as ${type}s`,
});

function compare(op: TimeCompareOp, name: string, type: TimeType, left: OperandInput, right: OperandInput) {
    const read = readerFor(type, name);
    const operands = [toOperand(left, name), toOperand(right, name)] as const;
    for (const operand of operands) {
        // A literal is the author's own text, so a malformed one is an authoring error, refused here rather
        // than shipped as a clause that can never hold.
        if ('value' in operand && msOf(read, operand.value) === undefined) {
            throw new TypeError(
                `${name}: the literal ${JSON.stringify(operand.value)} is not a valid ${type}`,
            );
        }
    }
    return timeCompareRelation({type, op, left: operands[0], right: operands[1]});
}

/** `left` and `right` are the same instant (or length): `Equal('timestamp', Arg(0), Result('at'))`. */
export const Equal = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('eq', 'Equal', type, left, right);
/** `left` and `right` are both valid and not the same instant (or length). */
export const NotEqual = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('ne', 'NotEqual', type, left, right);
/** `left` is strictly earlier (or shorter) than `right`. */
export const LessThan = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('lt', 'LessThan', type, left, right);
/** `left` is no later (or no longer) than `right`. */
export const LessThanEqual = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('le', 'LessThanEqual', type, left, right);
/** `left` is strictly later (or longer) than `right`. */
export const GreaterThan = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('gt', 'GreaterThan', type, left, right);
/** `left` is no earlier (or no shorter) than `right`. */
export const GreaterThanEqual = (type: TimeType, left: OperandInput, right: OperandInput) =>
    compare('ge', 'GreaterThanEqual', type, left, right);
