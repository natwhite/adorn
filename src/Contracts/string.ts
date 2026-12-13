/**
 * String constraints, as descriptors (P1.0 / P3.3, plan §2).
 *
 * Decorator-agnostic (DEC-012) — see the note in `./number.ts`. Every predicate is **derived from
 * params** (DEC-010); there is no `predicate` input in this file.
 *
 * ---
 *
 * ## Predicates are total (ISSUES.md BUG-4 — fixed here)
 *
 * The P1.0 port reproduced the original closure verbatim, which dereferenced `.length` with no
 * guard: `MinLength(3).predicate(null)` raised a bare `TypeError` from inside adorn instead of
 * reporting a contract violation. Every derivation below now opens with `typeof value === 'string'`
 * and returns `false` for anything else.
 *
 * Two consequences worth separating, because only the first is about error messages:
 *
 * - a `null` argument now produces a proper violation naming the parameter and the expectation;
 * - the predicate is **total**, so a projection can evaluate it on arbitrary input without
 *   defending itself. That is what a fuzzer does, immediately, and it is why BUG-4 was raised to
 *   High rather than treated as a message-quality nit.
 *
 * The guard also closes a quieter hole: `.length` exists on arrays and functions, so before this
 * change `MinLength(3)` accepted `[1, 2, 3]`. A string constraint now means a string.
 *
 * `Url` additionally wraps `new URL()` in a `try`, since parsing failure is signalled by throwing —
 * a predicate that propagates that would be non-total in exactly the way this section forbids.
 *
 * ## Regex params are serialised, never live (P1.0)
 *
 * A `RegExp` instance is not JSON data and `Descriptor.normalizeParams` refuses it outright, so
 * `matches` carries `{pattern: {source, flags}}` and rebuilds the expression inside the derivation.
 * That is what lets a `matches` constraint round-trip through JSON and come back enforcing the same
 * thing.
 *
 * ## `schema()` may under-claim, never over-claim
 *
 * See `./number.ts`. The rule bites hardest here: `matches` with an `i` flag has no faithful JSON
 * Schema `pattern`, so the fragment degrades to `{type: 'string'}` rather than emitting a
 * case-sensitive pattern that would reject values the constraint accepts.
 *
 * ## `arbitrary` is still shape-only
 *
 * `fast-check` is not a dependency (ISSUES.md IDEA-3). Worth recording for whoever adds it: for
 * `minLength`/`maxLength`/`notEmpty` a generator is obvious, for `matches` it requires inverting an
 * arbitrary regex, and for `email`/`url` the honest answer is a curated sample set rather than a
 * pretence of full generality (P3.3).
 */

import {ConstraintDescriptor, defineConstraint, JsonObject, Predicate} from '../Core/Descriptor';

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

/** Inclusive minimum length. */
export interface MinLengthParams extends JsonObject {
    minLength: number;
}

/** Inclusive maximum length. */
export interface MaxLengthParams extends JsonObject {
    maxLength: number;
}

/**
 * A regular expression in serialisable form. A type alias rather than an interface so TypeScript
 * gives it an implicit index signature and it satisfies `JsonValue`.
 */
export type PatternSpec = {
    source: string;
    flags: string;
};

/** A pattern the whole value must match. */
export interface PatternParams extends JsonObject {
    pattern: PatternSpec;
}

/** Accepted URL protocols, normalised to include the trailing colon. */
export interface UrlParams extends JsonObject {
    protocols: string[];
}

/** The text a value must begin with (UTF-16 code units). */
export interface StartsWithParams extends JsonObject {
    prefix: string;
}

/** The text a value must end with (UTF-16 code units). */
export interface EndsWithParams extends JsonObject {
    suffix: string;
}

/** The text that must occur somewhere in a value (UTF-16 code units). */
export interface ContainsParams extends JsonObject {
    part: string;
}

/**
 * The named formats {@link Format} accepts beyond the three it keys to their own descriptors (`uuid`,
 * `date-time`/`iso-datetime`, `ipv4`, `email`). These share one identity, `format`, whose params name the
 * format (DEC-102).
 */
export type NamedFormat =
    'hex' | 'lowercase-hex' | 'digits' | 'ascii-letters' | 'iso-date' | 'e164-phone' | 'url-http';

/** Which named format a `format` descriptor checks. */
export interface FormatParams extends JsonObject {
    format: NamedFormat;
}

// ---------------------------------------------------------------------------
// Totality (BUG-4)
// ---------------------------------------------------------------------------

/** The single gate every string predicate passes through. */
function isText(value: unknown): value is string {
    return typeof value === 'string';
}

// ---------------------------------------------------------------------------
// What a "character" is (DEC-101)
// ---------------------------------------------------------------------------

/**
 * The number of Unicode code points in `s`: a surrogate pair counts as one, and a lone surrogate (which a
 * JavaScript string, and JSON, can carry) also counts as one. So it is the UTF-16 length less the number of
 * surrogate pairs, and the two agree on every string inside the Basic Multilingual Plane. It counts code
 * points, not graphemes (`'👍🏽'` is 2), and it does not normalise (`'é'` precomposed is 1, decomposed is 2).
 *
 * This is the count JSON Schema's `minLength`/`maxLength` use ("the number of its characters as defined by
 * RFC 8259"), which is why the length descriptors use it rather than `.length` (UTF-16 code units): with
 * `.length`, `MinLength(2)` accepted `'😀'` while its own `{minLength: 2}` fragment rejected it — an
 * over-claim (DEC-029) — and `MaxLength(1)` refused it while `{maxLength: 1}` accepted it (DEC-101).
 */
function codePointLength(s: string): number {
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

/** Whether `s` contains a UTF-16 surrogate code unit (paired or lone), i.e. any character outside the BMP. */
function hasSurrogate(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdfff) return true;
    }
    return false;
}

/**
 * `literal` as an ECMA-262 pattern that matches exactly that text. Only the syntax characters are escaped,
 * because `\` before any other character is an error under the `u` flag, which JSON Schema validators
 * commonly use; an escaped syntax character means itself with or without `u`.
 */
function escapePattern(literal: string): string {
    return literal.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Derivations — the single source each predicate comes from (DEC-010)
// ---------------------------------------------------------------------------

/**
 * `minLength` is inclusive: a string of exactly `minLength` code points passes ({@link codePointLength}).
 * Shared with `notEmpty`.
 */
const atLeastLength =
    (params: Readonly<MinLengthParams>): Predicate =>
    (value: unknown) =>
        isText(value) && codePointLength(value) >= params.minLength;

/** `maxLength` is inclusive: a string of exactly `maxLength` code points passes ({@link codePointLength}). */
const atMostLength =
    (params: Readonly<MaxLengthParams>): Predicate =>
    (value: unknown) =>
        isText(value) && codePointLength(value) <= params.maxLength;

/**
 * The three literal-text tests compare **UTF-16 code units**: case-sensitive, no normalisation, no locale,
 * no trimming, and the empty literal begins, ends and occurs in every string. `String.prototype.startsWith`/
 * `endsWith`/`includes` are exactly that comparison, lone surrogates included (`'😀'.startsWith('\ud83d')`
 * is `true`, where a code-point reading would say `false`) — the semantics Axiform's rule language states
 * (DEC-1336) and its shared vectors pin.
 */
const startsWithText =
    (params: Readonly<StartsWithParams>): Predicate =>
    (value: unknown) =>
        isText(value) && value.startsWith(params.prefix);

const endsWithText =
    (params: Readonly<EndsWithParams>): Predicate =>
    (value: unknown) =>
        isText(value) && value.endsWith(params.suffix);

const containsText =
    (params: Readonly<ContainsParams>): Predicate =>
    (value: unknown) =>
        isText(value) && value.includes(params.part);

/**
 * The fragment for a literal-text test: an ECMA-262 `pattern`, exact by UTF-16 code units **without** the `u`
 * flag. Under `u` (which many validators apply) a pattern matches by code points, so a literal holding a
 * surrogate — a lone one in particular, which can begin or end a pair — could reject a value enforcement
 * accepts. That would over-claim (DEC-029), so such a literal degrades to `{type: 'string'}`.
 */
const literalSchema = (literal: string, before: string, after: string): JsonObject =>
    hasSurrogate(literal)
        ? {type: 'string'}
        : {type: 'string', pattern: before + escapePattern(literal) + after};

/**
 * Whole-value match. Shared by `matches` and `email`, so the two cannot enforce differently.
 *
 * The expression is built **once**, when the predicate is derived, not per call. `g` and `y` are
 * refused at authoring time ({@link toPatternSpec}) because `RegExp.prototype.test` advances
 * `lastIndex` under those flags, which would make the predicate return different answers for the
 * same input on successive calls — a predicate that is not a function of its argument.
 */
const matchesPattern = (params: Readonly<PatternParams>): Predicate => {
    const expression = new RegExp(params.pattern.source, params.pattern.flags);
    return (value: unknown) => isText(value) && expression.test(value);
};

/**
 * Parses with the `URL` constructor rather than matching a regex.
 *
 * P3.3 calls URL-by-regex a well-known tar pit and prefers parsing, which is also what makes the
 * protocol allowlist expressible: `new URL('HTTP://x').protocol` is normalised to `'http:'`, so the
 * check is case-correct without a case-insensitive pattern.
 */
const isUrl = (params: Readonly<UrlParams>): Predicate => {
    const allowed = params.protocols;
    return (value: unknown) => {
        if (!isText(value) || value.length === 0) return false;
        let parsed: URL;
        try {
            parsed = new URL(value);
        } catch (error) {
            return false;
        }
        return allowed.indexOf(parsed.protocol.toLowerCase()) !== -1;
    };
};

// ---------------------------------------------------------------------------
// Built-in patterns
// ---------------------------------------------------------------------------

/**
 * A documented simple shape, **not** RFC 5322 — the same definition as Axiform's `email` format (DEC-1338),
 * so the two cannot disagree (DEC-102):
 *
 *   local@domain with exactly one `@`. The local part is 1-64 of `A-Z a-z 0-9` and
 *   ``!#$%&'*+/=?^_`{|}~-`` and `.`, with no `.` first, last or twice in a row (RFC 5321 dot-atom). The
 *   domain is two or more labels joined by `.`, each label 1-63 of `A-Z a-z 0-9 -` with no `-` first or
 *   last, and the last label is 2-63 letters. The domain is at most 253 characters and the whole at most
 *   254. ASCII only: no quoted local part, comment, IP-address domain or non-ASCII (an IDN domain must be
 *   in punycode).
 *
 * P3.3 still holds — no pattern proves an address deliverable; only sending does. What changed (DEC-102) is
 * that the shape is now stated exactly instead of "something, an `@`, something with a dot", which accepted
 * `..@..x` and `a@b.c`. Every address this accepts is an RFC 5321 `Mailbox`, so the `format: 'email'`
 * fragment under-claims, never over-claims.
 *
 * One expression with no flags, so the params state exactly what is enforced and round-trip through JSON.
 */
const EMAIL_PATTERN: PatternSpec = {
    source:
        "^(?=.{1,254}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*" +
        '@(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}$',
    flags: '',
};

/** Whether `pattern` is exactly {@link EMAIL_PATTERN}, the shape `format: 'email'` under-claims. */
function isCanonicalEmailPattern(pattern: Readonly<PatternSpec>): boolean {
    return pattern.source === EMAIL_PATTERN.source && (pattern.flags ?? '') === EMAIL_PATTERN.flags;
}

/** Web URLs only. `javascript:` and `data:` are excluded by default, which is usually the point. */
const DEFAULT_URL_PROTOCOLS = ['http:', 'https:'];

// ---------------------------------------------------------------------------
// String formats (IDEA-23) — VALIDATING, never annotate-only
// ---------------------------------------------------------------------------

/**
 * `@Uuid`/`@DateTime`/`@Ipv4` each emit `{type:'string', format:'<name>'}` **and** enforce a real,
 * strict predicate. The `format` keyword is a non-asserting annotation by default, so the fragment
 * under-claims (a `format`-ignoring validator accepts a superset) — the safe DEC-029 direction, the
 * exact `url → format:'uri'` precedent. The one direction DEC-029 forbids is *over*-claiming: emitting
 * a `format` whose keyword rejects a value enforcement accepts. So **each predicate is at least as
 * strict as its `format` keyword** (predicate-accepts ⊆ format-accepts):
 *
 *  - `date-time` uses a strict **RFC 3339** parse — NOT `Date.parse`, which accepts a superset
 *    (`'2020'`, `'Wed Jul 29 2026'`) and would reopen the over-claim; the components are range- and
 *    calendar-checked (real month/day, leap years), and second `60` (a leap second) only at 23:59:60 UTC
 *    once the offset is applied, as the `date-time` format requires (DEC-102).
 *  - `uuid` is the canonical 8-4-4-4-12 hex form.
 *  - `ipv4` is a dotted quad with every octet in `0..255`.
 *
 * `@Format(name)` is a keyed alias over these and the named formats (DEC-102); an unknown name throws loudly at decoration
 * (an unbacked `format` would be the over-claim). Annotate-only IANA formats are deferred for the same
 * reason. Every predicate is total (BUG-4): a non-string is `false`, never a thrown `TypeError`.
 */

/** Canonical UUID: 8-4-4-4-12 hex (case-insensitive). */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Strict RFC 3339 `date-time`: `full-date "T" full-time`, with a mandatory `Z`/numeric offset. Captures
 * the components so their ranges (and real calendar validity) can be checked — the regex alone would
 * accept `2020-13-40T25:61:99Z`, which `format:'date-time'` rejects.
 */
const RFC3339_DATE_TIME_RE =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * Dotted quad; octet ranges are checked numerically (the regex only bounds digit count). An octet has no
 * leading zero (`0` itself is fine): `010` is octal to some parsers, and the JSON Schema `ipv4` format
 * rejects it, so accepting it would over-claim (DEC-102).
 */
const IPV4_RE = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/** RFC 3339 `full-date`; the components are range- and calendar-checked by {@link isRealDate}. */
const RFC3339_FULL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days per month, index 0 = January. February's 29th day is gated on {@link isLeapYear}. */
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** A day that exists in the proleptic Gregorian calendar (year 0000 is a leap year). */
function isRealDate(year: number, month: number, day: number): boolean {
    if (month < 1 || month > 12) return false;
    const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
    return day >= 1 && day <= maxDay;
}

/** Total, strict RFC 3339 `full-date` predicate (`YYYY-MM-DD`, a real calendar day). */
const isRfc3339FullDate: Predicate = (value: unknown) => {
    if (!isText(value)) return false;
    const m = RFC3339_FULL_DATE_RE.exec(value);
    return m !== null && isRealDate(Number(m[1]), Number(m[2]), Number(m[3]));
};

/** Total, strict RFC 3339 `date-time` predicate — see {@link RFC3339_DATE_TIME_RE}. */
const isRfc3339DateTime: Predicate = (value: unknown) => {
    if (!isText(value)) return false;
    const m = RFC3339_DATE_TIME_RE.exec(value);
    if (!m) return false;
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    if (!isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))) return false;
    if (hour > 23) return false;
    if (minute > 59) return false;
    if (second > 60) return false;
    // A numeric offset (not `Z`) present — validate its own hour/minute ranges too.
    if (m[7] !== undefined && (Number(m[8]) > 23 || Number(m[9]) > 59)) return false;
    const offsetMinutes =
        m[7] === undefined ? 0 : (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
    // Second 60 is a leap second (RFC 3339 §5.6), which only ever falls at 23:59:60 UTC. Accept it only
    // when the time, moved to UTC by its offset, is 23:59 — on any date (no leap-second table), so
    // `2017-01-01T00:59:60+01:00` qualifies. A fraction (`23:59:60.5Z`) is within that second, so it
    // follows the whole second, as fractions do elsewhere. The JSON Schema `date-time` format refuses
    // a leap second at any other time, so without this check the fragment over-claimed (DEC-029, DEC-102).
    if (second === 60 && (((hour * 60 + minute - offsetMinutes) % 1440) + 1440) % 1440 !== 23 * 60 + 59) {
        return false;
    }
    return true;
};

/** Total, canonical UUID predicate. */
const isUuid: Predicate = (value: unknown) => isText(value) && UUID_RE.test(value);

/** Total, strict IPv4 dotted-quad predicate — every octet `0..255`. */
const isIpv4: Predicate = (value: unknown) => {
    if (!isText(value)) return false;
    const m = IPV4_RE.exec(value);
    if (!m) return false;
    for (let i = 1; i <= 4; i++) {
        if (Number(m[i]) > 255) return false;
    }
    return true;
};

// ---------------------------------------------------------------------------
// Named formats (DEC-102) — Axiform's fixed list, the same definitions in words and code
// ---------------------------------------------------------------------------

/**
 * Each named format reads the **whole** string (no substring match; a trailing newline is not ignored) and
 * accepts **ASCII only**, so for these values a code unit, a code point and a UTF-8 byte are the same thing.
 * There is no user regex: each is a fixed, linear-time test. The definitions are Axiform's
 * (`src/contracts/formats.ts`, DEC-1337/1338), and its shared vectors check them (`test/vectors/`).
 *
 *   hex            one or more of 0-9, a-f, A-F (no `0x`)
 *   lowercase-hex  one or more of 0-9, a-f
 *   digits         one or more of 0-9 (ASCII digits only; no sign, no point)
 *   ascii-letters  one or more of A-Z, a-z
 *   iso-date       RFC 3339 full-date YYYY-MM-DD, a day that exists (proleptic Gregorian)
 *   e164-phone     "+", a digit 1-9, then 1-14 more digits; no spaces or punctuation. Whether the number
 *                  exists is not checked.
 *   url-http       "http://" or "https://" (lower-case scheme), a host, an optional ":port" (1-5 digits,
 *                  0-65535), and an optional rest beginning "/", "?" or "#" of printable ASCII other than
 *                  space " < > \ ^ ` { | }. The host is an IPv4 address (as {@link IPV4_RE}), or one or more
 *                  labels (1-63 of A-Z a-z 0-9 "-", no "-" first or last) joined by ".", at most 253
 *                  characters; a host of only digits and dots must be an IPv4 address. No user info, no IPv6
 *                  literal; percent escapes are not decoded or checked.
 *
 * `uuid`, `iso-datetime` and `email` are not here: they are {@link Uuid}, {@link DateTime} and {@link Email},
 * whose definitions are already Axiform's, keyed by {@link Format}.
 */
const HEX_RE = /^[0-9A-Fa-f]+$/;
const LOWER_HEX_RE = /^[0-9a-f]+$/;
const DIGITS_RE = /^[0-9]+$/;
const ASCII_LETTERS_RE = /^[A-Za-z]+$/;
const E164_RE = /^\+[1-9][0-9]{1,14}$/;
const HOST_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const PORT_RE = /^[0-9]{1,5}$/;
// Printable ASCII (0x21-0x7E) less " < > \ ^ ` { | }, spelled by code so no engine reads a bracket as syntax.
const URL_REST_RE = /^[/?#][\x21\x23-\x3B\x3D\x3F-\x5B\x5D\x5F\x61-\x7A\x7E]*$/;

function isHttpUrl(s: string): boolean {
    const scheme = s.startsWith('http://') ? 7 : s.startsWith('https://') ? 8 : 0;
    if (scheme === 0) return false;
    const rest = s.slice(scheme);
    let end = rest.length;
    for (const c of ['/', '?', '#']) {
        const i = rest.indexOf(c);
        if (i >= 0 && i < end) end = i;
    }
    const authority = rest.slice(0, end);
    const tail = rest.slice(end);
    if (tail !== '' && !URL_REST_RE.test(tail)) return false;
    const colon = authority.indexOf(':');
    const host = colon >= 0 ? authority.slice(0, colon) : authority;
    if (colon >= 0) {
        const port = authority.slice(colon + 1);
        if (!PORT_RE.test(port) || Number(port) > 65535) return false;
    }
    if (host.length === 0 || host.length > 253) return false;
    if (/^[0-9.]+$/.test(host)) return isIpv4(host);
    return host.split('.').every(label => HOST_LABEL_RE.test(label));
}

/** Each named format's test, description and honest JSON Schema fragment. */
const NAMED_FORMATS: {
    readonly [F in NamedFormat]: {test: (s: string) => boolean; describe: string; schema: JsonObject};
} = {
    hex: {test: s => HEX_RE.test(s), describe: 'a hexadecimal string', schema: {pattern: HEX_RE.source}},
    'lowercase-hex': {
        test: s => LOWER_HEX_RE.test(s),
        describe: 'a lower-case hexadecimal string',
        schema: {pattern: LOWER_HEX_RE.source},
    },
    digits: {
        test: s => DIGITS_RE.test(s),
        describe: 'a string of ASCII digits',
        schema: {pattern: DIGITS_RE.source},
    },
    'ascii-letters': {
        test: s => ASCII_LETTERS_RE.test(s),
        describe: 'a string of ASCII letters',
        schema: {pattern: ASCII_LETTERS_RE.source},
    },
    // `format: 'date'` is RFC 3339 full-date, exactly this predicate.
    'iso-date': {
        test: s => isRfc3339FullDate(s),
        describe: 'an RFC 3339 full-date',
        schema: {format: 'date'},
    },
    'e164-phone': {
        test: s => E164_RE.test(s),
        describe: 'an E.164 phone number',
        schema: {pattern: E164_RE.source},
    },
    // `format: 'uri'` would over-claim: this accepts `%zz` and a second `#`, which RFC 3986 refuses. The
    // scheme prefix is the honest part of the shape a pattern can state simply; the rest under-claims.
    'url-http': {test: isHttpUrl, describe: 'an http or https URL', schema: {pattern: '^https?://'}},
};

/** The names the `format` identity takes, in Axiform's order. */
const NAMED_FORMAT_NAMES = Object.keys(NAMED_FORMATS) as NamedFormat[];

/**
 * The named format `params` names, by an own-property lookup, so a prototype name (`constructor`,
 * `toString`) is unknown rather than a function the predicate would call. An unknown name throws, at
 * construction and at rehydration alike, as {@link Format} does: a `format` descriptor that never holds, or
 * one whose predicate throws, would not state what it enforces.
 */
function namedFormat(params: Readonly<FormatParams>): (typeof NAMED_FORMATS)[NamedFormat] {
    const name: unknown = params.format;
    if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(NAMED_FORMATS, name)) {
        throw new TypeError(
            `Constraint 'format': unknown format ${JSON.stringify(name)}. ` +
                `Named formats are ${NAMED_FORMAT_NAMES.join(', ')}.`,
        );
    }
    return NAMED_FORMATS[name as NamedFormat];
}

const isNamedFormat = (params: Readonly<FormatParams>): Predicate => {
    const format = namedFormat(params);
    return (value: unknown) => isText(value) && format.test(value);
};

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

export const minLengthConstraint = defineConstraint<MinLengthParams, string>({
    kind: 'string',
    constraint: 'minLength',
    paramKeys: ['minLength'],
    derive: atLeastLength,
    // Inclusive, as the check is (`minLength(3)` accepts `'abc'`), and worded as `maxLength` below is. The 0.4.0
    // wording, "greater than", said the opposite of the boundary the predicate draws (DEC-137).
    describe: params => `a string of length greater than or equal to ${params.minLength}`,
    schema: params => ({type: 'string', minLength: params.minLength}),
});

export const maxLengthConstraint = defineConstraint<MaxLengthParams, string>({
    kind: 'string',
    constraint: 'maxLength',
    paramKeys: ['maxLength'],
    derive: atMostLength,
    describe: params => `a string of length less than or equal to ${params.maxLength}`,
    schema: params => ({type: 'string', maxLength: params.maxLength}),
});

/**
 * A distinct identity from `minLength`, despite sharing its derivation and params shape.
 *
 * Documentation says "a non-empty string"; a schema reads `{"minLength": 1}`. Both descend from the
 * one `atLeastLength` derivation, so `NotEmpty()` and `MinLength(1)` cannot come to disagree.
 *
 * This is the split DEC-020 removed from `./number.ts`, and it survives here for the reason the
 * numeric ones did not: "non-empty" is not a *boundary* dressed up as a word — there is exactly one
 * empty string, so `notEmpty` admits no ambiguity about where its edge falls. `positive` was
 * removed because "positive" genuinely does not say whether `0` is in or out; nobody has ever had
 * to ask that about "non-empty".
 */
export const notEmptyConstraint = defineConstraint<MinLengthParams, string>({
    kind: 'string',
    constraint: 'notEmpty',
    paramKeys: ['minLength'],
    derive: atLeastLength,
    describe: () => 'a non-empty string',
    schema: params => ({type: 'string', minLength: params.minLength}),
});

/**
 * The bare primitive-type rule: any string (axiform feedback 2026-10-18 §3). The sibling of
 * `NumberContracts.Finite` — "just a string", which every type-system mapping needs and had to author with
 * `defineConstraint`. No length or content claim: `''` passes. The `{type: 'string'}` fragment is truthful
 * because the predicate type-guards.
 */
export const stringConstraint = defineConstraint<JsonObject, string>({
    kind: 'string',
    constraint: 'string',
    paramKeys: [],
    derive: () => (value: unknown) => typeof value === 'string',
    describe: () => 'a string',
    schema: () => ({type: 'string'}),
});

export const matchesConstraint = defineConstraint<PatternParams, string>({
    kind: 'string',
    constraint: 'matches',
    paramKeys: ['pattern'],
    derive: matchesPattern,
    describe: params => `a string matching /${params.pattern.source}/${params.pattern.flags}`,
    /**
     * `pattern` is emitted only when the expression has no flags, because JSON Schema's `pattern`
     * is an unflagged ECMA-262 expression. Emitting the bare source for `/foo/i` would produce a
     * fragment that rejects `FOO` while enforcement accepts it — over-claiming, which the rule in
     * the module header forbids. The fragment degrades to `{type: 'string'}` instead.
     */
    schema: params =>
        params.pattern.flags === '' ? {type: 'string', pattern: params.pattern.source} : {type: 'string'},
});

/**
 * Its own identity, sharing `matchesPattern` with `matches`.
 *
 * The pattern lives in `params`, so the descriptor states exactly what it enforces rather than
 * hiding it behind the word "email" — a reader of the generated artifact can see the approximation
 * instead of assuming RFC 5322.
 */
export const emailConstraint = defineConstraint<PatternParams, string>({
    kind: 'string',
    constraint: 'email',
    paramKeys: ['pattern'],
    derive: matchesPattern,
    describe: () => 'an email address',
    /**
     * `format: 'email'`, not the `pattern` (DEC-102). The old loose pattern had to be emitted as a
     * `pattern` because an asserting `format` validator is stricter than it was. The stated shape
     * ({@link EMAIL_PATTERN}) only accepts RFC 5321 mailboxes, so `format: 'email'` now under-claims —
     * the safe direction — and it is the keyword LLM providers' strict schemas support, where the
     * pattern's lookaheads are not.
     *
     * Only for that pattern. The schema is derived from params (DEC-010) like the predicate, so an `email`
     * descriptor holding any other pattern — one serialised by 0.1.x with the old loose pattern, or built by
     * `emailConstraint({pattern})` — emits that pattern, as `matches` does (`{type: 'string'}` when it has
     * flags). `format: 'email'` would reject `a@b.c`, which the old pattern accepts: the DEC-029 over-claim.
     */
    schema: params =>
        isCanonicalEmailPattern(params.pattern)
            ? {type: 'string', format: 'email'}
            : (params.pattern.flags ?? '') === ''
              ? {type: 'string', pattern: params.pattern.source}
              : {type: 'string'},
});

/** A string that begins with `prefix`, by UTF-16 code units — see {@link startsWithText}. */
export const startsWithConstraint = defineConstraint<StartsWithParams, string>({
    kind: 'string',
    constraint: 'startsWith',
    paramKeys: ['prefix'],
    derive: startsWithText,
    describe: params => `a string starting with ${JSON.stringify(params.prefix)}`,
    schema: params => literalSchema(params.prefix, '^', ''),
});

/** A string that ends with `suffix`, by UTF-16 code units. `$` (no `m` flag) matches only at the very end. */
export const endsWithConstraint = defineConstraint<EndsWithParams, string>({
    kind: 'string',
    constraint: 'endsWith',
    paramKeys: ['suffix'],
    derive: endsWithText,
    describe: params => `a string ending with ${JSON.stringify(params.suffix)}`,
    schema: params => literalSchema(params.suffix, '', '$'),
});

/** A string in which `part` occurs, by UTF-16 code units. */
export const containsConstraint = defineConstraint<ContainsParams, string>({
    kind: 'string',
    constraint: 'contains',
    paramKeys: ['part'],
    derive: containsText,
    describe: params => `a string containing ${JSON.stringify(params.part)}`,
    schema: params => literalSchema(params.part, '', ''),
});

/**
 * One of the {@link NamedFormat}s, named in params (DEC-102). The fragment is exact where a simple
 * anchored pattern or a JSON Schema `format` says the same thing, and under-claims otherwise (`url-http`).
 */
export const formatConstraint = defineConstraint<FormatParams, string>({
    kind: 'string',
    constraint: 'format',
    paramKeys: ['format'],
    derive: isNamedFormat,
    // `derive` has already refused an unknown name, so these lookups always find one.
    describe: params => namedFormat(params).describe,
    schema: params => ({type: 'string', ...namedFormat(params).schema}),
});

export const urlConstraint = defineConstraint<UrlParams, string>({
    kind: 'string',
    constraint: 'url',
    paramKeys: ['protocols'],
    derive: isUrl,
    describe: params => `a URL using ${params.protocols.map(stripColon).join(' or ')}`,
    /**
     * `format: 'uri'` is an annotation in JSON Schema, not an assertion, and there is no keyword
     * for a protocol allowlist. The fragment therefore under-claims — a schema validator accepts
     * `ftp://…` where the constraint rejects it. That direction is the safe one: enforcement is
     * stricter than the published schema, so bad input is refused loudly at the boundary rather
     * than admitted silently.
     */
    schema: () => ({type: 'string', format: 'uri'}),
});

/**
 * A UUID. Validates the canonical 8-4-4-4-12 hex form; emits `{type:'string', format:'uuid'}`. No
 * `pattern` is emitted — `format:'uuid'` is the faithful hint, and the strict predicate is the backstop.
 */
export const uuidConstraint = defineConstraint<JsonObject, string>({
    kind: 'string',
    constraint: 'uuid',
    paramKeys: [],
    derive: () => isUuid,
    describe: () => 'a UUID',
    schema: () => ({type: 'string', format: 'uuid'}),
});

/**
 * An RFC 3339 `date-time`. The predicate is a **strict** RFC 3339 parse (not `Date.parse`, which accepts
 * a superset — the DEC-029 over-claim S3 forbids); emits `{type:'string', format:'date-time'}`.
 */
export const dateTimeConstraint = defineConstraint<JsonObject, string>({
    kind: 'string',
    constraint: 'dateTime',
    paramKeys: [],
    derive: () => isRfc3339DateTime,
    describe: () => 'an RFC 3339 date-time',
    schema: () => ({type: 'string', format: 'date-time'}),
});

/** An IPv4 address. Validates a dotted quad with each octet `0..255`; emits `{type:'string', format:'ipv4'}`. */
export const ipv4Constraint = defineConstraint<JsonObject, string>({
    kind: 'string',
    constraint: 'ipv4',
    paramKeys: [],
    derive: () => isIpv4,
    describe: () => 'an IPv4 address',
    schema: () => ({type: 'string', format: 'ipv4'}),
});

// ---------------------------------------------------------------------------
// Params validation
// ---------------------------------------------------------------------------

function requireLength(constraint: string, name: string, value: number): number {
    if (typeof value !== 'number' || !isFinite(value) || !Number.isInteger(value) || value < 0) {
        throw new TypeError(
            `${constraint}: \`${name}\` must be a non-negative integer, received ${String(value)}`,
        );
    }
    return value;
}

/**
 * Normalise a `RegExp` or pattern source into serialisable form, rejecting what cannot be enforced
 * deterministically.
 *
 * `g` and `y` are refused rather than silently stripped. Stripping would leave `params.flags`
 * disagreeing with the expression the predicate actually runs — documentation printing `/a/g` while
 * enforcement uses `/a/` — which is precisely the descriptor/predicate drift of Q-4, introduced by
 * a convenience.
 */
function toPatternSpec(pattern: RegExp | string, flags?: string): PatternSpec {
    let source: string;
    let resolved: string;

    if (pattern instanceof RegExp) {
        if (flags !== undefined) {
            throw new TypeError('Matches: pass flags on the RegExp itself or as a source string, not both');
        }
        source = pattern.source;
        resolved = pattern.flags;
    } else if (typeof pattern === 'string') {
        source = pattern;
        resolved = flags === undefined ? '' : flags;
    } else {
        throw new TypeError(`Matches: expected a RegExp or a pattern string, received ${typeof pattern}`);
    }

    if (/[gy]/.test(resolved)) {
        throw new TypeError(
            "Matches: the 'g' and 'y' flags are not supported — RegExp.test advances `lastIndex` " +
                'under them, so the same value would validate differently on successive calls. Remove ' +
                'them; they have no meaning for a whole-value check.',
        );
    }

    // Compile once here so an invalid pattern fails at decoration time with a clear origin, rather
    // than on the first call from inside a derived predicate.
    try {
        // tslint:disable-next-line no-unused-expression
        new RegExp(source, resolved);
    } catch (error) {
        throw new TypeError(`Matches: invalid regular expression /${source}/${resolved} — ${String(error)}`);
    }

    return {source, flags: resolved};
}

function normalizeProtocol(protocol: string): string {
    if (typeof protocol !== 'string' || protocol.length === 0) {
        throw new TypeError(`Url: each protocol must be a non-empty string, received ${String(protocol)}`);
    }
    const lower = protocol.toLowerCase();
    return lower.charAt(lower.length - 1) === ':' ? lower : `${lower}:`;
}

function stripColon(protocol: string): string {
    return protocol.charAt(protocol.length - 1) === ':' ? protocol.slice(0, -1) : protocol;
}

// ---------------------------------------------------------------------------
// Constraint factories — the authoring surface
// ---------------------------------------------------------------------------

/** Rejects strings shorter than `minLength`; a string of exactly `minLength` passes. */
export function MinLength(minLength: number) {
    return minLengthConstraint({minLength: requireLength('MinLength', 'minLength', minLength)});
}

/** Rejects strings longer than `maxLength`; a string of exactly `maxLength` passes. */
export function MaxLength(maxLength: number) {
    return maxLengthConstraint({maxLength: requireLength('MaxLength', 'maxLength', maxLength)});
}

/**
 * Rejects the empty string.
 *
 * Length-based, not content-based: `'   '` passes. Trimming would make the constraint's params
 * (`{minLength: 1}`) describe something other than what it enforces, and "not blank" is a different
 * rule that should carry its own identity if it is ever wanted.
 */
export function NotEmpty() {
    return notEmptyConstraint({minLength: 1});
}

/**
 * The bare string type: accepts any string (including `''`), rejects every non-string. The primitive a
 * type-system mapping wants (axiform feedback 2026-10-18 §3). Named `Str` — not `String` — because
 * `String` is the global this module calls for value rendering; a shadowing export would break that.
 */
export function Str() {
    return stringConstraint({});
}

/**
 * Rejects strings the pattern does not match.
 *
 * Anchoring is the author's business — `Matches(/^a+$/)` requires a whole-string match while
 * `Matches(/a+/)` requires a substring — because that is how a reader of the regex expects it to
 * behave. The `g` and `y` flags are rejected; see {@link toPatternSpec}.
 */
export function Matches(pattern: RegExp | string, flags?: string) {
    return matchesConstraint({pattern: toPatternSpec(pattern, flags)});
}

/** Rejects strings that do not look like an email address. **Approximate** — see {@link EMAIL_PATTERN}. */
export function Email() {
    return emailConstraint({pattern: EMAIL_PATTERN});
}

/**
 * Rejects strings that do not parse as an absolute URL with an accepted protocol.
 *
 * Defaults to `http`/`https`. Pass `protocols` to widen — `Url(['http', 'https', 'ftp'])` — with or
 * without the trailing colon; both forms normalise to the same params, so two spellings of the same
 * intent produce the same artifact.
 */
export function Url(protocols?: string[]) {
    if (protocols !== undefined && (!Array.isArray(protocols) || protocols.length === 0)) {
        throw new TypeError('Url: `protocols` must be a non-empty array of protocol names');
    }
    const resolved = (protocols || DEFAULT_URL_PROTOCOLS).map(normalizeProtocol);
    return urlConstraint({protocols: resolved});
}

/** Rejects any string that is not a canonical UUID (8-4-4-4-12 hex). */
export function Uuid() {
    return uuidConstraint({});
}

/**
 * Rejects any string that is not a strict RFC 3339 `date-time` (e.g. `2020-01-02T03:04:05Z`). A leap
 * second (`:60`) is accepted only at 23:59:60 UTC after applying the offset, on any date (DEC-102). Bare
 * `@Date` is avoided deliberately — it shadows the global `Date`; a date-only variant is deferred.
 */
export function DateTime() {
    return dateTimeConstraint({});
}

/**
 * Rejects any string that is not a dotted-quad IPv4 address with every octet `0..255` and no leading zero
 * (`0` itself is fine; `010` is refused).
 */
export function Ipv4() {
    return ipv4Constraint({});
}

function requireText(constraint: string, name: string, value: string): string {
    if (typeof value !== 'string') {
        throw new TypeError(`${constraint}: \`${name}\` must be a string, received ${typeof value}`);
    }
    return value;
}

/**
 * Rejects strings that do not begin with `prefix`. Compares UTF-16 code units: case-sensitive, no
 * normalisation or trimming; `StartsWith('')` accepts every string. Projects to `{pattern: '^<prefix>'}`.
 */
export function StartsWith(prefix: string) {
    return startsWithConstraint({prefix: requireText('StartsWith', 'prefix', prefix)});
}

/**
 * Rejects strings that do not end with `suffix`. Compares UTF-16 code units: case-sensitive, no
 * normalisation or trimming (`'a.txt\n'` does not end with `'.txt'`). Projects to `{pattern: '<suffix>$'}`.
 */
export function EndsWith(suffix: string) {
    return endsWithConstraint({suffix: requireText('EndsWith', 'suffix', suffix)});
}

/**
 * Rejects strings in which `part` does not occur as a run of UTF-16 code units: case-sensitive, no
 * normalisation; `Contains('')` accepts every string. Projects to `{pattern: '<part>'}`.
 */
export function Contains(part: string) {
    return containsConstraint({part: requireText('Contains', 'part', part)});
}

/**
 * The formats `@Format(name)` keys, mapped to their descriptor factories. Kept small and explicit: an
 * unknown name throws rather than emitting an unbacked `format` (the over-claim). Add a format here only
 * once it has a real validating predicate.
 *
 * The JSON Schema names (`uuid`, `date-time`, `ipv4`) and Axiform's names (DEC-102) both key here. Where the
 * two lists name the same thing they reach the **same** descriptor — `Format('iso-datetime')` is
 * `DateTime()`, `Format('email')` is `Email()` — so adorn has one email, one UUID and one date-time.
 */
const FORMAT_ALIASES: {readonly [name: string]: () => ConstraintDescriptor} = {
    uuid: Uuid,
    'date-time': DateTime,
    ipv4: Ipv4,
    'iso-datetime': DateTime,
    email: Email,
    ...NAMED_FORMAT_NAMES.reduce<{[name: string]: () => ConstraintDescriptor}>((aliases, format) => {
        aliases[format] = () => formatConstraint({format});
        return aliases;
    }, {}),
};

/** The names {@link Format} accepts, for the error message and for callers that want to enumerate them. */
export const SUPPORTED_FORMATS: ReadonlyArray<string> = Object.keys(FORMAT_ALIASES);

/**
 * A keyed alias over the validating format descriptors — `Format('uuid') ≡ Uuid()`. An unknown name is
 * refused **loudly at decoration time** with a `TypeError` listing the supported names (the `@Telemetry.
 * redact` precedent): emitting an unvalidated `format` would be the exact DEC-029 over-claim, so an
 * annotate-only / unbacked format is deferred, not silently produced.
 */
export function Format(name: string): ConstraintDescriptor {
    // Own property only: `Format('constructor')` must throw, not return `Object()`.
    const factory =
        typeof name === 'string' && Object.prototype.hasOwnProperty.call(FORMAT_ALIASES, name)
            ? FORMAT_ALIASES[name]
            : undefined;
    if (!factory) {
        throw new TypeError(
            `Format: unknown format '${String(name)}'. Supported formats are ${SUPPORTED_FORMATS.join(', ')}.`,
        );
    }
    return factory();
}

/**
 * Alias under the name the existing decorator uses, so the adapter layer has an unambiguous mapping.
 * `MinLength` is the canonical name in this layer — the module is already `string`.
 */
export const StringMinLength = MinLength;
