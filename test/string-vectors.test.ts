/**
 * Axiform's shared string vectors against adorn's string descriptors (DEC-101, DEC-102).
 *
 * `test/vectors/rule-strings.json` is a byte-for-byte copy of Axiform's `test/vectors/rule-strings.json`
 * (provenance: `test/vectors/PROVENANCE.md`). Each array maps onto a descriptor:
 *
 *   startsWith / endsWith / contains  ->  StartsWith / EndsWith / Contains  (UTF-16 code units)
 *   len                               ->  MinLength / MaxLength / NotEmpty  (Unicode code points)
 *   isFormat                          ->  Format(name)                      (the fixed named formats)
 *
 * The `expressions` array is Axiform rule-language text (canonical JSON and content hashes); adorn has no
 * rule language, so it is skipped here, explicitly.
 *
 * Beyond the verdicts, the same vectors check the DEC-029 rule on every emitted fragment: a `pattern` or
 * `minLength`/`maxLength` must accept every value the predicate accepts (never over-claim), and where the
 * fragment is documented as exact it must agree on rejection too.
 */

import {readFileSync} from 'fs';
import {join} from 'path';
import * as StringContracts from '../src/Contracts/string';
import * as RelationContracts from '../src/Contracts/relation';
import {Contracts} from '../src/Contracts/facade';
import {ConstraintDescriptor, constraintFromJSON} from '../src/Core/Descriptor';

interface Vectors {
    schema: string;
    subject: string;
    startsWith: Array<{s: string; prefix: string; startsWith: boolean; why: string}>;
    endsWith: Array<{s: string; suffix: string; endsWith: boolean; why: string}>;
    contains: Array<{s: string; part: string; contains: boolean; why: string}>;
    len: Array<{s: string; len: number; why: string}>;
    isFormat: Array<{s: string; format: string; isFormat: boolean; why: string}>;
    expressions: unknown[];
}

const vectors: Vectors = JSON.parse(readFileSync(join(__dirname, 'vectors', 'rule-strings.json'), 'utf8'));

/** Axiform's format list (its `FORMAT_NAMES`, DEC-1337). */
const AXIFORM_FORMATS = [
    'hex',
    'lowercase-hex',
    'digits',
    'ascii-letters',
    'uuid',
    'iso-date',
    'iso-datetime',
    'email',
    'e164-phone',
    'url-http',
];

/** JSON Schema's string length: code points (RFC 8259 characters); a lone surrogate counts as one. */
const jsonSchemaLength = (s: string) => Array.from(s).length;

/** Whether a fragment's `pattern`, read as ECMA-262 with or without `u`, accepts `s`. Absent = accepts. */
function patternAccepts(descriptor: ConstraintDescriptor, s: string, flags: '' | 'u'): boolean {
    const pattern = descriptor.schema!().pattern;
    return typeof pattern !== 'string' || new RegExp(pattern, flags).test(s);
}

const label = (s: string) => JSON.stringify(s);

describe('the copied fixture', () => {
    it('is the rule-strings vector file, with every array adorn reads', () => {
        expect(vectors.schema).toBe('axiform.test-vectors/0');
        expect(vectors.subject).toBe('rule-strings');
        expect(vectors.startsWith.length).toBeGreaterThan(0);
        expect(vectors.endsWith.length).toBeGreaterThan(0);
        expect(vectors.contains.length).toBeGreaterThan(0);
        expect(vectors.len.length).toBeGreaterThan(0);
        expect(vectors.isFormat.length).toBeGreaterThan(0);
    });

    it('skips `expressions`: rule-language text, which adorn does not have', () => {
        expect(Array.isArray(vectors.expressions)).toBe(true);
    });

    it('covers every Axiform format, each with a value it accepts and one it refuses', () => {
        expect([...new Set(vectors.isFormat.map(v => v.format))].sort()).toEqual([...AXIFORM_FORMATS].sort());
        for (const format of AXIFORM_FORMATS) {
            const cases = vectors.isFormat.filter(v => v.format === format);
            expect(cases.some(v => v.isFormat)).toBe(true);
            expect(cases.some(v => !v.isFormat)).toBe(true);
        }
    });
});

describe('startsWith vectors (UTF-16 code units)', () => {
    it.each(vectors.startsWith.map((v, i) => [i, label(v.s), label(v.prefix), v.startsWith, v.why] as const))(
        '#%i StartsWith(%s on %s) is %s: %s',
        i => {
            const v = vectors.startsWith[i]!;
            const d = StringContracts.StartsWith(v.prefix);
            expect(d.predicate(v.s)).toBe(v.startsWith);
            // Never over-claims, under either regex reading; without `u` it is exact.
            if (v.startsWith) {
                expect(patternAccepts(d, v.s, '')).toBe(true);
                expect(patternAccepts(d, v.s, 'u')).toBe(true);
            } else if (typeof d.schema!().pattern === 'string') {
                expect(patternAccepts(d, v.s, '')).toBe(false);
            }
        },
    );
});

describe('endsWith vectors (UTF-16 code units)', () => {
    it.each(vectors.endsWith.map((v, i) => [i, label(v.s), label(v.suffix), v.endsWith, v.why] as const))(
        '#%i EndsWith(%s on %s) is %s: %s',
        i => {
            const v = vectors.endsWith[i]!;
            const d = StringContracts.EndsWith(v.suffix);
            expect(d.predicate(v.s)).toBe(v.endsWith);
            if (v.endsWith) {
                expect(patternAccepts(d, v.s, '')).toBe(true);
                expect(patternAccepts(d, v.s, 'u')).toBe(true);
            } else if (typeof d.schema!().pattern === 'string') {
                expect(patternAccepts(d, v.s, '')).toBe(false);
            }
        },
    );
});

describe('contains vectors (UTF-16 code units)', () => {
    it.each(vectors.contains.map((v, i) => [i, label(v.s), label(v.part), v.contains, v.why] as const))(
        '#%i Contains(%s in %s) is %s: %s',
        i => {
            const v = vectors.contains[i]!;
            const d = StringContracts.Contains(v.part);
            expect(d.predicate(v.s)).toBe(v.contains);
            if (v.contains) {
                expect(patternAccepts(d, v.s, '')).toBe(true);
                expect(patternAccepts(d, v.s, 'u')).toBe(true);
            } else if (typeof d.schema!().pattern === 'string') {
                expect(patternAccepts(d, v.s, '')).toBe(false);
            }
        },
    );
});

describe('len vectors (Unicode code points) through MinLength / MaxLength / NotEmpty', () => {
    it.each(vectors.len.map((v, i) => [i, label(v.s), v.len, v.why] as const))(
        '#%i %s has length %i: %s',
        i => {
            const {s, len} = vectors.len[i]!;
            // The length is exactly `len`: both inclusive bounds hold at it and fail one past it.
            expect(StringContracts.MinLength(len).predicate(s)).toBe(true);
            expect(StringContracts.MinLength(len + 1).predicate(s)).toBe(false);
            expect(StringContracts.MaxLength(len).predicate(s)).toBe(true);
            if (len > 0) expect(StringContracts.MaxLength(len - 1).predicate(s)).toBe(false);
            expect(StringContracts.NotEmpty().predicate(s)).toBe(len > 0);

            // The predicate and its own fragment agree exactly, under JSON Schema's code-point count.
            expect(jsonSchemaLength(s)).toBe(len);
            for (const bound of [Math.max(0, len - 1), len, len + 1]) {
                const min = StringContracts.MinLength(bound);
                const max = StringContracts.MaxLength(bound);
                expect(min.predicate(s)).toBe(jsonSchemaLength(s) >= (min.schema!().minLength as number));
                expect(max.predicate(s)).toBe(jsonSchemaLength(s) <= (max.schema!().maxLength as number));
            }
        },
    );
});

describe('isFormat vectors through Format(name)', () => {
    /** Formats whose fragment is documented as an exact `pattern`. */
    const EXACT_PATTERN = new Set(['hex', 'lowercase-hex', 'digits', 'ascii-letters', 'e164-phone']);

    it.each(vectors.isFormat.map((v, i) => [i, v.format, label(v.s), v.isFormat, v.why] as const))(
        '#%i Format(%s) on %s is %s: %s',
        i => {
            const v = vectors.isFormat[i]!;
            const d = StringContracts.Format(v.format);
            expect(d.predicate(v.s)).toBe(v.isFormat);
            if (v.isFormat) {
                expect(patternAccepts(d, v.s, '')).toBe(true);
                expect(patternAccepts(d, v.s, 'u')).toBe(true);
            }
            if (EXACT_PATTERN.has(v.format)) expect(patternAccepts(d, v.s, '')).toBe(v.isFormat);
        },
    );

    it('reaches the existing descriptor where adorn already had the format: one email, one UUID, one date-time', () => {
        expect(StringContracts.Format('uuid').constraint).toBe('uuid');
        expect(StringContracts.Format('iso-datetime').constraint).toBe('dateTime');
        expect(StringContracts.Format('email').constraint).toBe('email');
        expect(JSON.stringify(StringContracts.Format('iso-datetime'))).toBe(
            JSON.stringify(StringContracts.DateTime()),
        );
        expect(JSON.stringify(StringContracts.Format('email'))).toBe(JSON.stringify(StringContracts.Email()));
        for (const name of AXIFORM_FORMATS) expect(StringContracts.SUPPORTED_FORMATS).toContain(name);
    });

    it('agrees with the same vectors after a JSON round trip', () => {
        for (const v of vectors.isFormat) {
            const revived = constraintFromJSON(JSON.parse(JSON.stringify(StringContracts.Format(v.format))));
            expect(revived.predicate(v.s)).toBe(v.isFormat);
        }
    });
});

// ---------------------------------------------------------------------------
// The new descriptors as descriptors
// ---------------------------------------------------------------------------

describe('StartsWith / EndsWith / Contains', () => {
    it('are total, refuse non-string literals at authoring time, and describe themselves', () => {
        for (const d of [
            StringContracts.StartsWith('a'),
            StringContracts.EndsWith('a'),
            StringContracts.Contains('a'),
        ]) {
            for (const value of [null, undefined, 1, ['a'], {}, true]) expect(d.predicate(value)).toBe(false);
        }
        expect(() => StringContracts.StartsWith(1 as unknown as string)).toThrow(/must be a string/);
        expect(() => StringContracts.EndsWith(undefined as unknown as string)).toThrow(/must be a string/);
        expect(() => StringContracts.Contains(null as unknown as string)).toThrow(/must be a string/);
        expect(StringContracts.StartsWith('https://').describe()).toBe('a string starting with "https://"');
        expect(StringContracts.EndsWith('.txt').describe()).toBe('a string ending with ".txt"');
        expect(StringContracts.Contains('@').describe()).toBe('a string containing "@"');
    });

    it('escape regex syntax in the emitted pattern, so the pattern means the literal', () => {
        expect(StringContracts.StartsWith('a.b*').schema!()).toEqual({type: 'string', pattern: '^a\\.b\\*'});
        expect(StringContracts.EndsWith('(x)').schema!()).toEqual({type: 'string', pattern: '\\(x\\)$'});
        const tricky = '^$\\.*+?()[]{}|/-';
        const d = StringContracts.Contains(tricky);
        for (const flags of ['', 'u'] as const) {
            const re = new RegExp(d.schema!().pattern as string, flags);
            expect(re.test(`x${tricky}y`)).toBe(true);
            expect(re.test('x^$y')).toBe(false);
        }
    });

    it('emit no pattern for a literal holding a surrogate, which a `u` validator would read as a code point', () => {
        // '😀' starts with the lone high surrogate by code units, but /^\ud83d/u does not match it.
        expect(new RegExp('^\\ud83d', 'u').test('😀')).toBe(false);
        expect(StringContracts.StartsWith('\ud83d').predicate('😀')).toBe(true);
        expect(StringContracts.StartsWith('\ud83d').schema!()).toEqual({type: 'string'});
        expect(StringContracts.EndsWith('😛').schema!()).toEqual({type: 'string'});
        expect(StringContracts.Contains('a😀').schema!()).toEqual({type: 'string'});
    });

    it('round-trip through JSON, lone surrogates included', () => {
        const d = StringContracts.StartsWith('\ud83d');
        const revived = constraintFromJSON(JSON.parse(JSON.stringify(d)));
        expect(revived.params).toEqual({prefix: '\ud83d'});
        expect(revived.predicate('😀')).toBe(true);
        expect(revived.predicate('\ude00')).toBe(false);
    });

    it('are on the facade as the same factories', () => {
        expect(Contracts.string.startsWith).toBe(StringContracts.StartsWith);
        expect(Contracts.string.endsWith).toBe(StringContracts.EndsWith);
        expect(Contracts.string.contains).toBe(StringContracts.Contains);
    });

    it('apply inside a relation through Satisfies', () => {
        const R = RelationContracts;
        const clause = R.Satisfies(R.Arg(0), StringContracts.StartsWith('https://'));
        expect(clause.predicate({args: ['https://example.test']})).toBe(true);
        expect(clause.predicate({args: ['http://example.test']})).toBe(false);
        const named = R.Satisfies(R.Result(), StringContracts.Format('lowercase-hex'));
        expect(named.predicate({result: 'deadbeef', args: []})).toBe(true);
        expect(named.predicate({result: 'deadBEEF', args: []})).toBe(false);
    });
});

describe('Format(name) for the named formats', () => {
    it('shares one `format` identity whose params name the format, and emits an honest fragment', () => {
        const hex = StringContracts.Format('lowercase-hex');
        expect(hex.constraint).toBe('format');
        expect(hex.params).toEqual({format: 'lowercase-hex'});
        expect(hex.describe()).toBe('a lower-case hexadecimal string');
        expect(hex.schema!()).toEqual({type: 'string', pattern: '^[0-9a-f]+$'});
        expect(StringContracts.Format('iso-date').schema!()).toEqual({type: 'string', format: 'date'});
        expect(StringContracts.Format('url-http').schema!()).toEqual({type: 'string', pattern: '^https?://'});
        expect(StringContracts.Format('e164-phone').schema!()).toEqual({
            type: 'string',
            pattern: '^\\+[1-9][0-9]{1,14}$',
        });
    });

    it('is total and still refuses an unknown name loudly', () => {
        for (const name of ['hex', 'iso-date', 'url-http', 'e164-phone']) {
            for (const value of [null, undefined, 0, {}, []]) {
                expect(StringContracts.Format(name).predicate(value)).toBe(false);
            }
        }
        expect(() => StringContracts.Format('sha')).toThrow(/unknown format 'sha'/);
    });
});

// ---------------------------------------------------------------------------
// The existing string constraints' semantics, stated (DEC-101, DEC-102)
// ---------------------------------------------------------------------------

describe('the existing string constraints, stated', () => {
    it('MinLength / MaxLength / NotEmpty count code points, so they agree with their own fragment', () => {
        // Before DEC-101 these counted UTF-16 code units: MinLength(2) accepted '😀' while its
        // {minLength: 2} fragment rejected it (an over-claim), and MaxLength(1) refused it.
        expect(StringContracts.MinLength(2).predicate('😀')).toBe(false);
        expect(StringContracts.MinLength(1).predicate('😀')).toBe(true);
        expect(StringContracts.MaxLength(1).predicate('😀')).toBe(true);
        expect(StringContracts.MaxLength(2).predicate('🐱😀😛')).toBe(false);
        expect(StringContracts.MaxLength(3).predicate('🐱😀😛')).toBe(true);
        // A lone surrogate is one code point, as JSON Schema validators count it.
        expect(StringContracts.MaxLength(1).predicate('\ud83d')).toBe(true);
        expect(StringContracts.MinLength(2).predicate('\ude00\ud83d')).toBe(true);
        expect(StringContracts.NotEmpty().predicate('\ud83d')).toBe(true);
        // Code points, not graphemes; no normalisation.
        expect(StringContracts.MaxLength(1).predicate('👍🏽')).toBe(false);
        expect(StringContracts.MaxLength(1).predicate('e\u0301')).toBe(false);
        expect(StringContracts.MaxLength(1).predicate('\u00e9')).toBe(true);
    });

    it("Matches is the author's regex as written: UTF-16 code units unless it carries the u flag", () => {
        expect(StringContracts.Matches(/^.$/).predicate('😀')).toBe(false);
        expect(StringContracts.Matches(/^.$/u).predicate('😀')).toBe(true);
    });

    it('Url parses (WHATWG URL) with a scheme allowlist; Format(url-http) is a strict written shape', () => {
        // Two different rules, documented as such: neither is a second spelling of the other.
        const url = StringContracts.Url();
        const httpShape = StringContracts.Format('url-http');
        for (const s of [
            'HTTPS://example.test',
            'https://user@example.test',
            'https://[::1]/',
            'https://example.test/a b',
        ]) {
            expect(url.predicate(s)).toBe(true);
            expect(httpShape.predicate(s)).toBe(false);
        }
        expect(StringContracts.Url(['ftp']).predicate('ftp://example.test')).toBe(true);
    });

    it('Ipv4 refuses a leading zero in an octet, as the JSON Schema ipv4 format does (DEC-102)', () => {
        const ipv4 = StringContracts.Ipv4();
        expect(ipv4.predicate('10.0.0.1')).toBe(true);
        expect(ipv4.predicate('0.0.0.0')).toBe(true);
        expect(ipv4.predicate('255.255.255.255')).toBe(true);
        expect(ipv4.predicate('010.0.0.1')).toBe(false);
        expect(ipv4.predicate('1.2.3.04')).toBe(false);
        expect(ipv4.predicate('00.0.0.0')).toBe(false);
        expect(ipv4.predicate('256.0.0.1')).toBe(false);
    });

    it('Uuid and DateTime are the definitions Axiform states for uuid and iso-datetime', () => {
        for (const v of vectors.isFormat.filter(x => x.format === 'uuid')) {
            expect(StringContracts.Uuid().predicate(v.s)).toBe(v.isFormat);
        }
        for (const v of vectors.isFormat.filter(x => x.format === 'iso-datetime')) {
            expect(StringContracts.DateTime().predicate(v.s)).toBe(v.isFormat);
        }
        for (const v of vectors.isFormat.filter(x => x.format === 'email')) {
            expect(StringContracts.Email().predicate(v.s)).toBe(v.isFormat);
        }
    });

    it('DateTime does not check where a leap second falls (as Axiform states); pinned so a change is deliberate', () => {
        // The JSON Schema test suite refuses a leap second outside 23:59:60 UTC, so format: 'date-time'
        // over-claims for this value. Recorded in DEC-102 as an open question for the owner.
        expect(StringContracts.DateTime().predicate('2020-06-15T12:30:60Z')).toBe(true);
    });
});
