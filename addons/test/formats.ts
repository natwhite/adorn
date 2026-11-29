/**
 * `adorn/test` — generators for the named string formats, literal text and time values (DEC-122).
 *
 * Each generator here is built from the definition the descriptor states in words (`src/Contracts/string.ts`,
 * `src/Contracts/time.ts`), so it targets the accepted set rather than filtering a broad string down to it. The
 * governing rule is unchanged (foundation §4.1, DEC-031): the caller composes the descriptor's own predicate on
 * top as a soundness guard, the same discipline as `multipleOf` and `matches`, so a generator that drifted from
 * its definition could only generate fewer values, never an unaccepted one. When no value can be built (bounds
 * that exclude every value, literals that disagree, lengths the literals cannot fit) the builder returns a
 * reason instead of an arbitrary, and the caller declines with it.
 *
 * Time values are generated as exact milliseconds inside the descriptor's bounds and then written out in one of
 * the spellings the reader accepts (`T`/`t`, `Z`/`z`/`+00:00`/`-00:00`/a numeric offset, fraction digits with
 * trailing zeros, leading zeros in a duration), so a generated value names an instant or length in range by
 * construction. `fc.integer` draws the bounds themselves early, which is where an off-by-one lives.
 */

import * as fc from 'fast-check';
import {parseDate, parseDuration, parseTimestamp, TimeType} from '../../src/Contracts/time';

type Arb = fc.Arbitrary<unknown>;

/** A generator, or why none can be built (the caller declines with the reason). */
export type Built =
    {readonly ok: true; readonly arbitrary: Arb} | {readonly ok: false; readonly reason: string};

const built = (arbitrary: Arb): Built => ({ok: true, arbitrary});
const none = (reason: string): Built => ({ok: false, reason});

/** Inclusive length bounds in Unicode code points (DEC-101), as `MinLength`/`MaxLength`/`NotEmpty` count. */
export interface LengthBounds {
    minLength?: number;
    maxLength?: number;
}

/** How much filler a literal-text value carries when no `maxLength` bounds it. */
const UNBOUNDED_FILLER = 16;

/** The longest character-class value drawn when no `maxLength` bounds it. */
const UNBOUNDED_CHARACTERS = 80;

// ---------------------------------------------------------------------------
// Calendar arithmetic (proleptic Gregorian, UTC; the same model as src/Contracts/time.ts)
// ---------------------------------------------------------------------------

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;
/** The largest offset RFC 3339 allows, `±23:59`, in minutes. */
const MAX_OFFSET_MINUTES = 23 * 60 + 59;

function isLeapYear(y: number): boolean {
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Days from 1970-01-01 to `y-m-d` (Howard Hinnant's `days_from_civil`), as `time.ts` computes it. */
function daysFromCivil(y: number, m: number, d: number): number {
    const yy = m <= 2 ? y - 1 : y;
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

/** The inverse, `civil_from_days`: the year, month and day `days` after 1970-01-01. */
function civilFromDays(days: number): [number, number, number] {
    const z = days + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor(
        (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
    );
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const m = mp < 10 ? mp + 3 : mp - 9;
    return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

/** The first and last day a four-digit year can write: 0000-01-01 and 9999-12-31. */
const FIRST_DAY = daysFromCivil(0, 1, 1);
const LAST_DAY = daysFromCivil(9999, 12, 31);
/** The first and last local millisecond a timestamp can write. */
const FIRST_LOCAL_MS = FIRST_DAY * MS_PER_DAY;
const LAST_LOCAL_MS = (LAST_DAY + 1) * MS_PER_DAY - 1;

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** `days` written as an RFC 3339 full-date. */
export function renderDate(days: number): string {
    const [y, m, d] = civilFromDays(days);
    return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

/** The fraction digits for `ms` (0-999) written with `length` digits: trailing zeros only, never rounding. */
function fractionDigits(ms: number, length: number): string {
    const three = pad(ms, 3);
    const significant = three.replace(/0+$/, '');
    const n = Math.max(length, significant.length);
    return n === 0 ? '' : three.padEnd(n, '0').slice(0, n);
}

/** An instant written in UTC with `Z` and only the fraction digits it needs: the canonical spelling. */
export function renderInstant(ms: number): string {
    const day = Math.floor(ms / MS_PER_DAY);
    const inDay = ms - day * MS_PER_DAY;
    const fraction = fractionDigits(inDay % MS_PER_SECOND, 0);
    return (
        `${renderDate(day)}T${pad(Math.floor(inDay / MS_PER_HOUR), 2)}:` +
        `${pad(Math.floor(inDay / MS_PER_MINUTE) % 60, 2)}:${pad(Math.floor(inDay / MS_PER_SECOND) % 60, 2)}` +
        `${fraction === '' ? '' : `.${fraction}`}Z`
    );
}

/** A length written as `PT<seconds>[.fff]S`: the canonical spelling (every length has one). */
export function renderLength(ms: number): string {
    const fraction = fractionDigits(ms % MS_PER_SECOND, 0);
    return `PT${Math.floor(ms / MS_PER_SECOND)}${fraction === '' ? '' : `.${fraction}`}S`;
}

// ---------------------------------------------------------------------------
// Time values (DEC-103): exact milliseconds within bounds, then a spelling
// ---------------------------------------------------------------------------

/** The inclusive bounds of a `time.*` descriptor, read with the descriptor's own reader. */
function readBounds(
    read: (s: string) => {ok: boolean; ms?: number},
    params: {min?: unknown; max?: unknown},
): {lo?: number; hi?: number} | undefined {
    const out: {lo?: number; hi?: number} = {};
    for (const [key, slot] of [
        ['min', 'lo'],
        ['max', 'hi'],
    ] as const) {
        const bound = params[key];
        if (bound === undefined) continue;
        const r = typeof bound === 'string' ? read(bound) : {ok: false};
        if (!r.ok || r.ms === undefined) return undefined;
        out[slot] = r.ms;
    }
    return out;
}

/**
 * An integer in `[lo, hi]`, and sometimes the same draw moved onto a round multiple of one of `units` that is
 * still in range, so whole days, hours and seconds come up as well as arbitrary milliseconds.
 */
function roundedInteger(lo: number, hi: number, units: ReadonlyArray<number>): fc.Arbitrary<number> {
    const raw = fc.integer({min: lo, max: hi});
    const snapped = fc.tuple(raw, fc.constantFrom(...units)).map(([n, unit]) => {
        const down = Math.floor(n / unit) * unit;
        if (down >= lo) return down;
        const up = down + unit;
        return up <= hi ? up : n;
    });
    return fc.oneof({arbitrary: raw, weight: 3}, {arbitrary: snapped, weight: 2});
}

/** A RFC 3339 full-date in `[lo, hi]` days, with leap days drawn on purpose (they are rare by chance). */
function dateDays(lo: number, hi: number): fc.Arbitrary<number> {
    const raw = fc.integer({min: lo, max: hi});
    const leapDay = raw.map(day => {
        const [y] = civilFromDays(day);
        for (let year = y - (y % 4); year <= 9999 && year <= y + 8; year += 4) {
            if (!isLeapYear(year)) continue;
            const candidate = daysFromCivil(year, 2, 29);
            if (candidate >= lo && candidate <= hi) return candidate;
        }
        return day;
    });
    return fc.oneof({arbitrary: raw, weight: 4}, {arbitrary: leapDay, weight: 1});
}

/** `time.date` (and the `iso-date` format, unbounded): a real calendar day inside the inclusive bounds. */
export function dateArbitrary(params: {min?: unknown; max?: unknown} = {}): Built {
    const bounds = readBounds(parseDate, params);
    if (!bounds) return none('a bound is not a valid date');
    const lo = Math.max(FIRST_DAY, bounds.lo === undefined ? FIRST_DAY : Math.ceil(bounds.lo / MS_PER_DAY));
    const hi = Math.min(LAST_DAY, bounds.hi === undefined ? LAST_DAY : Math.floor(bounds.hi / MS_PER_DAY));
    if (lo > hi) return none('no date lies within the bounds');
    return built(dateDays(lo, hi).map(renderDate));
}

/** The offset (minutes) choices that keep `utcMs + offset` writable as a four-digit-year local time. */
function offsetFor(utcMs: number): fc.Arbitrary<number> {
    const lo = Math.max(-MAX_OFFSET_MINUTES, Math.ceil((FIRST_LOCAL_MS - utcMs) / MS_PER_MINUTE));
    const hi = Math.min(MAX_OFFSET_MINUTES, Math.floor((LAST_LOCAL_MS - utcMs) / MS_PER_MINUTE));
    const any = fc.integer({min: lo, max: hi});
    return lo <= 0 && hi >= 0
        ? fc.oneof({arbitrary: fc.constant(0), weight: 2}, {arbitrary: any, weight: 3})
        : any;
}

/** How a time of day is spelled: the `T`, the zone for a zero offset, and the fraction. */
const spelling = fc.record({
    t: fc.constantFrom('T', 't'),
    zero: fc.constantFrom('Z', 'z', '+00:00', '-00:00'),
    fractionLength: fc.integer({min: 0, max: 9}),
    // Digits past the millisecond: `DateTime()` accepts any, `Timestamp()` only zeros (no sub-ms instant).
    subMillisecond: fc.string({unit: fc.constantFrom(...'0123456789'), minLength: 1, maxLength: 6}),
});

/**
 * Write the local time `localMs` (whose offset is `offset` minutes) with `seconds` as the seconds field, in
 * the drawn spelling. `anySubMillisecond` allows non-zero digits past the third (`DateTime()` only).
 */
function writeLocal(
    localMs: number,
    offset: number,
    s: {t: string; zero: string; fractionLength: number; subMillisecond: string},
    anySubMillisecond: boolean,
    seconds?: string,
): string {
    const day = Math.floor(localMs / MS_PER_DAY);
    const inDay = localMs - day * MS_PER_DAY;
    let fraction = fractionDigits(inDay % MS_PER_SECOND, Math.min(s.fractionLength, 3));
    if (s.fractionLength > 3) {
        fraction = fraction.padEnd(3, '0');
        fraction += anySubMillisecond ? s.subMillisecond : '0'.repeat(s.fractionLength - 3);
    }
    const sign = offset < 0 ? '-' : '+';
    const abs = Math.abs(offset);
    const zone = offset === 0 ? s.zero : `${sign}${pad(Math.floor(abs / 60), 2)}:${pad(abs % 60, 2)}`;
    const sec = seconds ?? pad(Math.floor(inDay / MS_PER_SECOND) % 60, 2);
    return (
        `${renderDate(day)}${s.t}${pad(Math.floor(inDay / MS_PER_HOUR), 2)}:` +
        `${pad(Math.floor(inDay / MS_PER_MINUTE) % 60, 2)}:${sec}${fraction === '' ? '' : `.${fraction}`}${zone}`
    );
}

/** Instants (UTC ms) in `[lo, hi]`, each with an offset that keeps the local date writable. */
function instants(lo: number, hi: number): fc.Arbitrary<{utc: number; offset: number}> {
    let utc: fc.Arbitrary<number> = roundedInteger(lo, hi, [
        MS_PER_SECOND,
        MS_PER_MINUTE,
        MS_PER_HOUR,
        MS_PER_DAY,
    ]);
    // Also a time on a drawn day (leap days included on purpose), clamped back into the bounds.
    const firstDay = Math.max(FIRST_DAY, Math.floor(lo / MS_PER_DAY));
    const lastDay = Math.min(LAST_DAY, Math.floor(hi / MS_PER_DAY));
    if (firstDay <= lastDay) {
        const onDay = fc
            .tuple(dateDays(firstDay, lastDay), fc.integer({min: 0, max: MS_PER_DAY - 1}))
            .map(([day, inDay]) => Math.min(hi, Math.max(lo, day * MS_PER_DAY + inDay)));
        utc = fc.oneof({arbitrary: utc, weight: 3}, {arbitrary: onDay, weight: 1});
    }
    return utc.chain(at => offsetFor(at).map(offset => ({utc: at, offset})));
}

/** The earliest and latest instants a timestamp can write (a four-digit local year, any offset). */
const FIRST_INSTANT = FIRST_LOCAL_MS - MAX_OFFSET_MINUTES * MS_PER_MINUTE;
const LAST_INSTANT = LAST_LOCAL_MS + MAX_OFFSET_MINUTES * MS_PER_MINUTE;

/**
 * `time.timestamp`: an instant inside the inclusive bounds, to the millisecond, written with any offset and
 * spelling the reader accepts. Never second 60 and never a non-zero digit past the millisecond: `Timestamp()`
 * refuses both (they name no exact instant, DEC-103).
 */
export function timestampArbitrary(params: {min?: unknown; max?: unknown} = {}): Built {
    const bounds = readBounds(parseTimestamp, params);
    if (!bounds) return none('a bound is not a valid timestamp');
    const lo = Math.max(FIRST_INSTANT, bounds.lo ?? FIRST_INSTANT);
    const hi = Math.min(LAST_INSTANT, bounds.hi ?? LAST_INSTANT);
    if (lo > hi) return none('no timestamp lies within the bounds');
    return built(
        fc
            .tuple(instants(lo, hi), spelling)
            .map(([{utc, offset}, s]) => writeLocal(utc + offset * MS_PER_MINUTE, offset, s, false)),
    );
}

/**
 * `StringContracts.DateTime()` (and `Format('date-time'|'iso-datetime')`): an RFC 3339 date-time in any
 * spelling, any number of fraction digits, and sometimes a leap second. Second 60 is written only where the
 * time, moved to UTC by its offset, is 23:59:60 (DEC-102): the UTC minute 23:59 of some day is drawn first, and
 * the offset moves it to the local minute that is written, so the local date may be the day before or after.
 */
export function dateTimeArbitrary(): Arb {
    const ordinary = fc
        .tuple(instants(FIRST_INSTANT, LAST_INSTANT), spelling)
        .map(([{utc, offset}, s]) => writeLocal(utc + offset * MS_PER_MINUTE, offset, s, true));
    const leapSecond = fc
        .tuple(
            fc
                .integer({min: FIRST_DAY - 1, max: LAST_DAY + 1})
                .map(day => day * MS_PER_DAY + 23 * MS_PER_HOUR + 59 * MS_PER_MINUTE)
                .filter(utc => utc + MAX_OFFSET_MINUTES * MS_PER_MINUTE >= FIRST_LOCAL_MS)
                .filter(utc => utc - MAX_OFFSET_MINUTES * MS_PER_MINUTE <= LAST_LOCAL_MS)
                .chain(utc => offsetFor(utc).map(offset => ({utc, offset}))),
            spelling,
            fc.integer({min: 0, max: 999}),
        )
        .map(([{utc, offset}, s, ms]) =>
            writeLocal(utc + offset * MS_PER_MINUTE + ms, offset, s, true, '60'),
        );
    return fc.oneof({arbitrary: ordinary, weight: 4}, {arbitrary: leapSecond, weight: 1});
}

/** How a duration is spelled: which designators carry it, leading zeros, and the fraction digits. */
interface DurationSpelling {
    weeks: boolean;
    days: boolean;
    hours: boolean;
    minutes: boolean;
    seconds: boolean;
    zeros: number;
    fractionLength: number;
}

const durationSpelling: fc.Arbitrary<DurationSpelling> = fc.record({
    weeks: fc.boolean(),
    days: fc.boolean(),
    hours: fc.boolean(),
    minutes: fc.boolean(),
    seconds: fc.boolean(),
    zeros: fc.integer({min: 0, max: 2}),
    fractionLength: fc.integer({min: 0, max: 5}),
});

/**
 * Write `ms` as a duration of the supported subset. The drawn designators carry it greedily from the largest;
 * when the smallest drawn one cannot carry the remainder exactly, seconds (which take a millisecond fraction)
 * are added, so the written length is always exactly `ms` (`PT90M`, `PT36H`, `P1DT2H` and `PT5400S` all arise).
 */
function writeDuration(ms: number, s: DurationSpelling): string {
    const zeros = '0'.repeat(s.zeros);
    if (s.weeks && ms % MS_PER_WEEK === 0) return `P${zeros}${ms / MS_PER_WEEK}W`;
    const units: Array<[number, string]> = [];
    if (s.days) units.push([MS_PER_DAY, 'D']);
    if (s.hours) units.push([MS_PER_HOUR, 'H']);
    if (s.minutes) units.push([MS_PER_MINUTE, 'M']);
    const smallest = units.length === 0 ? undefined : units[units.length - 1][0];
    const withSeconds = s.seconds || smallest === undefined || ms % smallest !== 0;
    let rest = ms;
    let date = '';
    let time = '';
    let first = true;
    const lead = () => {
        const z = first ? zeros : '';
        first = false;
        return z;
    };
    for (const [unit, designator] of units) {
        const q = Math.floor(rest / unit);
        rest -= q * unit;
        if (designator === 'D') date += `${lead()}${q}D`;
        else time += `${lead()}${q}${designator}`;
    }
    if (withSeconds) {
        const fraction = fractionDigits(rest % MS_PER_SECOND, s.fractionLength);
        time += `${lead()}${Math.floor(rest / MS_PER_SECOND)}${fraction === '' ? '' : `.${fraction}`}S`;
    }
    return `P${date}${time === '' ? '' : `T${time}`}`;
}

/** `time.duration`: a length inside the inclusive bounds (and at most 2^53−1 ms), in any supported spelling. */
export function durationArbitrary(params: {min?: unknown; max?: unknown} = {}): Built {
    const bounds = readBounds(parseDuration, params);
    if (!bounds) return none('a bound is not a valid duration');
    const lo = Math.max(0, bounds.lo ?? 0);
    const hi = Math.min(Number.MAX_SAFE_INTEGER, bounds.hi ?? Number.MAX_SAFE_INTEGER);
    if (lo > hi) return none('no duration lies within the bounds');
    const units = [MS_PER_SECOND, MS_PER_MINUTE, MS_PER_HOUR, MS_PER_DAY, MS_PER_WEEK];
    return built(
        fc.tuple(roundedInteger(lo, hi, units), durationSpelling).map(([ms, s]) => writeDuration(ms, s)),
    );
}

/** The time descriptor's generator, by kind. */
export function timeArbitrary(type: TimeType, params: {min?: unknown; max?: unknown}): Built {
    return type === 'date'
        ? dateArbitrary(params)
        : type === 'timestamp'
          ? timestampArbitrary(params)
          : durationArbitrary(params);
}

const READERS: {readonly [type: string]: (s: string) => {ok: boolean; ms?: number}} = {
    date: parseDate,
    timestamp: parseTimestamp,
    duration: parseDuration,
};

/**
 * Several `time.*` descriptors stacked on one position: one generator over the intersection of their bounds,
 * or why none exists. `undefined` when none is stacked. Two kinds never meet (a date has no `T`, a duration
 * begins with `P`), and bounds that do not overlap leave nothing; both are unsatisfiable.
 */
export function stackedTimeArbitrary(
    stack: ReadonlyArray<{readonly constraint: string; readonly params: unknown}>,
): Built | undefined {
    const times = stack.filter(c => c.constraint.startsWith('time.'));
    if (times.length === 0) return undefined;
    const kinds = Array.from(new Set(times.map(c => c.constraint)));
    if (kinds.length > 1)
        return none(`unsatisfiable: no string is both a ${kinds.map(k => k.slice(5)).join(' and a ')}`);
    const type = kinds[0].slice('time.'.length);
    const read = READERS[type];
    if (!read) return none(`no generator for ${kinds[0]}`);
    let min: {text: string; ms: number} | undefined;
    let max: {text: string; ms: number} | undefined;
    for (const c of times) {
        const p = c.params as {min?: unknown; max?: unknown};
        for (const key of ['min', 'max'] as const) {
            const text = p[key];
            if (typeof text !== 'string') continue;
            const r = read(text);
            if (!r.ok || r.ms === undefined) return none(`a ${key} bound is not a valid ${type}`);
            if (key === 'min' && (min === undefined || r.ms > min.ms)) min = {text, ms: r.ms};
            if (key === 'max' && (max === undefined || r.ms < max.ms)) max = {text, ms: r.ms};
        }
    }
    if (min && max && min.ms > max.ms) {
        return none(
            `unsatisfiable: the stacked bounds do not overlap (min ${min.text} is after max ${max.text})`,
        );
    }
    return timeArbitrary(type as TimeType, {min: min?.text, max: max?.text});
}

/**
 * Boundary candidates for a time literal under an ordering (DEC-110 extended to `relation.time`): the value one
 * unit below, the literal itself, and one unit above, the neighbours written canonically. A unit is a day for a
 * date and a millisecond otherwise. A neighbour outside what the kind can write (before 0000-01-01, a negative
 * duration) is left out; under `Equal`/`NotEqual` only the literal is given.
 */
export function timeNeighbours(type: string, op: string, literal: string): string[] {
    const read =
        type === 'date'
            ? parseDate
            : type === 'timestamp'
              ? parseTimestamp
              : type === 'duration'
                ? parseDuration
                : undefined;
    if (!read) return [];
    const r = read(literal);
    if (!r.ok) return [];
    if (op === 'eq' || op === 'ne') return [literal];
    const write = (ms: number): string[] => {
        if (type === 'date') {
            const day = ms / MS_PER_DAY;
            return day >= FIRST_DAY && day <= LAST_DAY ? [renderDate(day)] : [];
        }
        if (type === 'timestamp')
            return ms >= FIRST_LOCAL_MS && ms <= LAST_LOCAL_MS ? [renderInstant(ms)] : [];
        return ms >= 0 && ms <= Number.MAX_SAFE_INTEGER ? [renderLength(ms)] : [];
    };
    const step = type === 'date' ? MS_PER_DAY : 1;
    return [...write(r.ms - step), literal, ...write(r.ms + step)];
}

// ---------------------------------------------------------------------------
// Named formats (DEC-102)
// ---------------------------------------------------------------------------

const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();

/** The alphabet of each character-class format: a string of one or more of these, and nothing else. */
export const FORMAT_ALPHABETS: {readonly [format: string]: string} = {
    hex: `${DIGITS}abcdefABCDEF`,
    'lowercase-hex': `${DIGITS}abcdef`,
    digits: DIGITS,
    'ascii-letters': `${LOWER}${UPPER}`,
};

/** One or more characters of `alphabet`, within `lengths` (each is one code point). */
function charClass(alphabet: string, lengths: LengthBounds): Built {
    const min = Math.max(1, lengths.minLength ?? 1);
    const max = lengths.maxLength ?? min + UNBOUNDED_CHARACTERS;
    if (min > max)
        return none(`the format needs at least one character, and the length bounds allow ${min}..${max}`);
    const unit = fc.constantFrom(...alphabet);
    // fast-check keeps strings short by default; the `max`-size draw reaches long values (a 64-digit hash).
    return built(
        fc.oneof(
            {arbitrary: fc.string({unit, minLength: min, maxLength: max}), weight: 3},
            {arbitrary: fc.string({unit, minLength: min, maxLength: max, size: 'max'}), weight: 1},
        ),
    );
}

/** `+`, a digit 1-9, then 1-14 more digits: 3-16 characters, intersected with `lengths`. */
function e164(lengths: LengthBounds): Built {
    const min = Math.max(1, (lengths.minLength ?? 0) - 2);
    const max = Math.min(14, (lengths.maxLength ?? 16) - 2);
    if (min > max) return none('an E.164 number is 3-16 characters, which the length bounds exclude');
    const unit = fc.constantFrom(...DIGITS);
    const rest = fc.oneof(
        {arbitrary: fc.string({unit, minLength: min, maxLength: max}), weight: 3},
        {arbitrary: fc.string({unit, minLength: min, maxLength: max, size: 'max'}), weight: 1},
    );
    return built(fc.tuple(fc.constantFrom(...'123456789'), rest).map(([lead, tail]) => `+${lead}${tail}`));
}

/** A host label: 1-63 of `A-Z a-z 0-9 -`, no `-` first or last (kept short here). */
const LDH = `${LOWER}${UPPER}${DIGITS}`;
const label = fc
    .tuple(
        fc.constantFrom(...LDH),
        fc.string({unit: fc.constantFrom(...`${LDH}-`), maxLength: 8}),
        fc.constantFrom(...LDH),
        fc.boolean(),
    )
    .map(([a, middle, z, single]) => (single ? a : `${a}${middle}${z}`));
/** A last label that begins with a letter, so a host is never all digits and dots (which must be an IPv4). */
const letterLabel = fc
    .tuple(fc.constantFrom(...`${LOWER}${UPPER}`), label, fc.boolean())
    .map(([a, rest, alone]) => (alone ? a : `${a}${rest}`));

/** Printable ASCII other than space " < > \ ^ ` { | } — what `url-http` allows after the authority. */
const URL_REST_CHARS = Array.from({length: 0x7e - 0x21 + 1}, (_, i) => String.fromCharCode(0x21 + i))
    .filter(c => !'"<>\\^`{|}'.includes(c))
    .join('');

/** `url-http`: scheme, a host (IPv4 or labels), an optional port, an optional rest. */
function httpUrl(): Arb {
    const host = fc.oneof(
        fc.ipV4(),
        fc
            .tuple(fc.array(label, {maxLength: 3}), letterLabel)
            .map(([labels, last]) => [...labels, last].join('.')),
        fc.constant('localhost'),
    );
    const port = fc.option(
        fc
            .tuple(fc.integer({min: 0, max: 65535}), fc.integer({min: 0, max: 2}))
            .map(([n, zeros]) => `:${pad(n, Math.min(5, String(n).length + zeros))}`),
        {nil: ''},
    );
    const rest = fc.option(
        fc
            .tuple(
                fc.constantFrom('/', '?', '#'),
                fc.string({unit: fc.constantFrom(...URL_REST_CHARS), maxLength: 20}),
            )
            .map(([lead, tail]) => lead + tail),
        {nil: ''},
    );
    return fc
        .tuple(fc.constantFrom('http://', 'https://'), host, port, rest)
        .map(([scheme, h, p, r]) => `${scheme}${h}${p}${r}`);
}

/** RFC 5321 `atext`: the characters a dot-atom local part may hold. */
const ATEXT = `${LDH}!#$%&'*+/=?^_\`{|}~-`;

/**
 * `email` (its stated pattern): a dot-atom local part, two or more LDH labels and a letters-only last label.
 * A 64-character local part (the longest allowed) is drawn on purpose.
 */
export function emailArbitrary(): Arb {
    const atom = fc.string({unit: fc.constantFrom(...ATEXT), minLength: 1, maxLength: 10});
    const local = fc.oneof(
        {arbitrary: fc.array(atom, {minLength: 1, maxLength: 3}).map(atoms => atoms.join('.')), weight: 5},
        {arbitrary: fc.string({unit: fc.constantFrom(...ATEXT), minLength: 64, maxLength: 64}), weight: 1},
    );
    const tld = fc.string({unit: fc.constantFrom(...`${LOWER}${UPPER}`), minLength: 2, maxLength: 6});
    const domain = fc
        .tuple(fc.array(label, {minLength: 1, maxLength: 3}), tld)
        .map(([labels, last]) => [...labels, last].join('.'));
    return fc.tuple(local, domain).map(([l, d]) => `${l}@${d}`);
}

/** A UUID in either case, with the nil and max UUIDs drawn on purpose. */
export function uuidArbitrary(): Arb {
    return fc.oneof(
        {
            arbitrary: fc.tuple(fc.uuid(), fc.boolean()).map(([u, upper]) => (upper ? u.toUpperCase() : u)),
            weight: 8,
        },
        {
            arbitrary: fc.constantFrom(
                '00000000-0000-0000-0000-000000000000',
                'ffffffff-ffff-ffff-ffff-ffffffffffff',
            ),
            weight: 1,
        },
    );
}

/**
 * The generator for one named format (`format` identity, DEC-102), within the given length bounds where the
 * format's length is free (the character classes and `e164-phone`). `iso-date` is always ten characters.
 */
export function namedFormatArbitrary(format: string, lengths: LengthBounds = {}): Built {
    if (Object.prototype.hasOwnProperty.call(FORMAT_ALPHABETS, format))
        return charClass(FORMAT_ALPHABETS[format], lengths);
    switch (format) {
        case 'e164-phone':
            return e164(lengths);
        case 'iso-date':
            if ((lengths.minLength ?? 0) > 10 || (lengths.maxLength ?? 10) < 10) {
                return none('an iso-date is 10 characters, which the length bounds exclude');
            }
            return dateArbitrary();
        case 'url-http':
            return built(httpUrl());
        default:
            return none(`no generator for the format ${JSON.stringify(format)}`);
    }
}

// ---------------------------------------------------------------------------
// Literal text (DEC-102): StartsWith / EndsWith / Contains with length bounds
// ---------------------------------------------------------------------------

/** The number of code points in `s`, as `string.ts` counts them (a lone surrogate is one). */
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

/** The literal-text requirements a stack carries. */
export interface LiteralText {
    readonly prefixes: ReadonlyArray<string>;
    readonly suffixes: ReadonlyArray<string>;
    readonly parts: ReadonlyArray<string>;
}

/**
 * Compose literal-text requirements with length bounds: `prefix + filler + part + filler + … + suffix`. Laid
 * end to end, every literal holds by UTF-16 code units whatever the filler, so the value is accepted by
 * construction. The prefixes must agree (each a prefix of the longest), as must the suffixes; otherwise no
 * string satisfies them and the builder says so. A part already inside the prefix, the suffix or a longer part
 * is not laid down twice.
 *
 * Overlap is not composed: `StartsWith('ab') ∧ EndsWith('bc') ∧ MaxLength(3)` holds only for `'abc'`, where
 * the affixes share a `b`. When the literals laid end to end are longer than `maxLength`, the builder declines
 * (it does not search for overlapping placements). Filler is drawn from `alphabet` (printable ASCII by default,
 * one code point each), so a stacked character-class format can be satisfied by the same value. A lone
 * surrogate at a literal's edge could pair with its neighbour and shorten the count; the caller's predicate
 * guard catches that rare case.
 */
export function literalTextArbitrary(text: LiteralText, lengths: LengthBounds, alphabet?: string): Built {
    const longest = (xs: ReadonlyArray<string>) => xs.reduce((a, b) => (b.length > a.length ? b : a), '');
    const prefix = longest(text.prefixes);
    const disagreeingPrefix = text.prefixes.find(p => !prefix.startsWith(p));
    if (disagreeingPrefix !== undefined) {
        return none(
            `unsatisfiable: no string starts with both ${JSON.stringify(prefix)} and ${JSON.stringify(disagreeingPrefix)}`,
        );
    }
    const suffix = longest(text.suffixes);
    const disagreeingSuffix = text.suffixes.find(s => !suffix.endsWith(s));
    if (disagreeingSuffix !== undefined) {
        return none(
            `unsatisfiable: no string ends with both ${JSON.stringify(suffix)} and ${JSON.stringify(disagreeingSuffix)}`,
        );
    }
    const unique = Array.from(new Set(text.parts.filter(p => p !== '')));
    const parts = unique.filter(
        p => !prefix.includes(p) && !suffix.includes(p) && !unique.some(q => q !== p && q.includes(p)),
    );
    const fixed =
        codePointLength(prefix) + codePointLength(suffix) + parts.reduce((n, p) => n + codePointLength(p), 0);
    const minLength = lengths.minLength ?? 0;
    const maxLength = lengths.maxLength;
    if (maxLength !== undefined && minLength > maxLength) {
        return none(`unsatisfiable: minLength ${minLength} is above maxLength ${maxLength}`);
    }
    if (maxLength !== undefined && fixed > maxLength) {
        return none(
            `not composed: the literals laid end to end are ${fixed} code points and maxLength is ${maxLength}; ` +
                'overlapping placements are not searched',
        );
    }
    const fillMin = Math.max(0, minLength - fixed);
    const fillMax = maxLength === undefined ? fillMin + UNBOUNDED_FILLER : maxLength - fixed;
    const filler = alphabet
        ? fc.string({unit: fc.constantFrom(...alphabet), minLength: fillMin, maxLength: fillMax})
        : fc.string({minLength: fillMin, maxLength: fillMax});
    const order: fc.Arbitrary<string[]> =
        parts.length === 0
            ? fc.constant([])
            : fc.shuffledSubarray(parts, {minLength: parts.length, maxLength: parts.length});
    const cuts = fc.array(fc.nat(), {minLength: parts.length, maxLength: parts.length});
    return built(
        fc.tuple(order, filler, cuts).map(([ordered, fill, rawCuts]) => {
            // Split the filler at `parts.length` cut points (by code unit; the filler has no surrogates) and lay
            // each part between two pieces.
            const at = rawCuts.map(c => c % (fill.length + 1)).sort((a, b) => a - b);
            let out = prefix;
            let from = 0;
            ordered.forEach((part, i) => {
                out += fill.slice(from, at[i]) + part;
                from = at[i];
            });
            return out + fill.slice(from) + suffix;
        }),
    );
}
