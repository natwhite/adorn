/**
 * Generators for the named formats, literal text and time values (DEC-122).
 *
 * Soundness is asserted on the RAW builders in `formats.ts` (before the predicate guard `arbitraries.ts`
 * composes on top), so a builder that drifted from its definition fails here rather than being hidden by the
 * guard. The shared vectors (`test/vectors/rule-strings.json`, `rule-time.json`) are the oracle for reach: every
 * shape an accepted vector shows must come up among the generated values.
 */

import * as fc from 'fast-check';
import * as fs from 'fs';
import * as path from 'path';
import * as Strings from '../../src/Contracts/string';
import * as Time from '../../src/Contracts/time';
import {Arg} from '../../src/Contracts/relation';
import {relationalPrecondition} from '../../src/Core/relations';
import {ConstraintDescriptor} from '../../src/Core/Descriptor';
import {arbitraryForConstraint, arbitraryForParameter} from './arbitraries';
import {planBoundaries} from './boundaries';
import {
    dateArbitrary,
    dateTimeArbitrary,
    durationArbitrary,
    emailArbitrary,
    literalTextArbitrary,
    namedFormatArbitrary,
    timestampArbitrary,
    uuidArbitrary,
} from './formats';

const RUNS = 2000;
const VECTORS = path.resolve(__dirname, '..', '..', 'test', 'vectors');
const strings = JSON.parse(fs.readFileSync(path.join(VECTORS, 'rule-strings.json'), 'utf8')) as {
    isFormat: Array<{s: string; format: string; isFormat: boolean}>;
};
const time = JSON.parse(fs.readFileSync(path.join(VECTORS, 'rule-time.json'), 'utf8')) as {
    [k in 'date' | 'timestamp' | 'duration']: Array<{s: string; ms?: number}>;
};

/** Every value the raw arbitrary produces satisfies the descriptor's real predicate (fast-check property). */
function assertSound(arbitrary: fc.Arbitrary<unknown>, predicate: (v: unknown) => boolean, seed = 1): void {
    fc.assert(
        fc.property(arbitrary, v => predicate(v)),
        {numRuns: RUNS, seed},
    );
}

function raw(b: ReturnType<typeof namedFormatArbitrary>): fc.Arbitrary<unknown> {
    if (!b.ok) throw new Error(`expected a generator, got: ${b.reason}`);
    return b.arbitrary;
}

/** Every feature some accepted vector shows is shown by some generated value. */
function assertReaches(
    generated: ReadonlyArray<unknown>,
    accepted: ReadonlyArray<string>,
    features: (s: string) => string[],
): void {
    const want = new Set(accepted.flatMap(features));
    const got = new Set(generated.flatMap(v => features(String(v))));
    expect([...want].filter(f => !got.has(f))).toEqual([]);
}

const acceptedFormat = (format: string) =>
    strings.isFormat.filter(v => v.format === format && v.isFormat).map(v => v.s);

const NAMED = ['hex', 'lowercase-hex', 'digits', 'ascii-letters', 'iso-date', 'e164-phone', 'url-http'];

describe('named formats generate instead of declining (DEC-122)', () => {
    for (const name of NAMED) {
        it(`${name}: every raw value passes Format('${name}'), the vectors' accepted values pass too, and values vary`, () => {
            const descriptor = Strings.Format(name);
            assertSound(raw(namedFormatArbitrary(name)), descriptor.predicate);
            for (const v of acceptedFormat(name)) expect(descriptor.predicate(v)).toBe(true);
            const result = arbitraryForConstraint(descriptor);
            expect(result.strategy).toBe('parametric');
            const values = fc.sample(result.arbitrary!, {numRuns: 300, seed: 2});
            expect(values.every(descriptor.predicate)).toBe(true);
            expect(new Set(values).size).toBeGreaterThan(100);
        });
    }

    it('email, uuid and date-time builders are sound against Email(), Uuid() and DateTime()', () => {
        assertSound(emailArbitrary(), Strings.Email().predicate);
        assertSound(uuidArbitrary(), Strings.Uuid().predicate);
        assertSound(dateTimeArbitrary(), Strings.DateTime().predicate);
        expect(arbitraryForConstraint(Strings.Email()).strategy).toBe('parametric');
        expect(arbitraryForConstraint(Strings.DateTime()).strategy).toBe('parametric');
    });

    const sample = (arb: fc.Arbitrary<unknown>) => fc.sample(arb, {numRuns: 4000, seed: 5});

    const charFeatures = (s: string) => [
        ...(s.length === 1 ? ['one'] : []),
        ...(s.length >= 32 ? ['long'] : []),
        ...(/[a-z]/.test(s) && /[A-Z]/.test(s) ? ['mixed-case'] : []),
    ];
    for (const name of ['hex', 'lowercase-hex', 'digits', 'ascii-letters']) {
        it(`${name} reaches the vectors' shapes (one character, long values, mixed case)`, () => {
            assertReaches(sample(raw(namedFormatArbitrary(name))), acceptedFormat(name), charFeatures);
        });
    }

    it('e164-phone reaches the shortest and longest numbers', () => {
        const f = (s: string) => [`len-${s.length === 3 ? 'min' : s.length === 16 ? 'max' : 'mid'}`];
        assertReaches(sample(raw(namedFormatArbitrary('e164-phone'))), acceptedFormat('e164-phone'), f);
    });

    it('url-http reaches both schemes, IPv4 and named hosts, a port, a path, a query, a fragment, a %-escape', () => {
        const f = (s: string) => {
            const m = /^(https?):\/\/([^/?#:]+)(:[0-9]+)?(.*)$/.exec(s)!;
            return [
                m[1],
                /^[0-9.]+$/.test(m[2]) ? 'ipv4' : 'named',
                ...(m[2].split('.').some(l => /^[0-9]/.test(l)) && !/^[0-9.]+$/.test(m[2])
                    ? ['digit-label']
                    : []),
                ...(m[3] ? ['port'] : []),
                ...(m[4] ? [`rest-${m[4][0]}`] : []),
                ...(m[4].includes('%') ? ['percent'] : []),
            ];
        };
        assertReaches(sample(raw(namedFormatArbitrary('url-http'))), acceptedFormat('url-http'), f);
    });

    it('email reaches dotted and tagged local parts, a 64-character local part and a subdomain', () => {
        const f = (s: string) => {
            const [local, domain] = s.split('@');
            return [
                ...(local.includes('.') ? ['dot'] : []),
                ...(local.includes('+') ? ['plus'] : []),
                ...(local.length === 64 ? ['local-64'] : []),
                ...(domain.split('.').length >= 3 ? ['subdomain'] : []),
            ];
        };
        assertReaches(sample(emailArbitrary()), acceptedFormat('email'), f);
    });

    it('uuid reaches both cases and the nil and max UUIDs', () => {
        const f = (s: string) => [
            /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(s)
                ? 'nil'
                : /^f{8}-/.test(s) && /^[f-]+$/.test(s)
                  ? 'max'
                  : 'any',
            /[A-F]/.test(s) ? 'upper' : 'lower',
        ];
        assertReaches(sample(uuidArbitrary()), acceptedFormat('uuid'), f);
    });

    /** The spelling features of an RFC 3339 date-time (or a full-date). */
    const timeFeatures = (s: string) => {
        const out: string[] = [];
        if (/^0000-/.test(s)) out.push('year-0000');
        if (/^9999-/.test(s)) out.push('year-9999');
        if (/^[0-9]{4}-02-29/.test(s)) out.push('feb-29');
        const t = /^[0-9-]{10}([Tt])[0-9]{2}:[0-9]{2}:([0-9]{2})(\.[0-9]+)?(.*)$/.exec(s);
        if (t) {
            out.push(
                `sep-${t[1]}`,
                `zone-${/^[+-]/.test(t[4]) && !/^[+-]00:00$/.test(t[4]) ? t[4][0] : t[4]}`,
            );
            out.push(`fraction-${t[3] === undefined ? 0 : t[3].length - 1 <= 3 ? 'ms' : 'long'}`);
            if (t[2] === '60') out.push('leap-second');
        }
        return out;
    };

    it('date-time reaches every vector shape: t/z, ±00:00, offsets, long fractions, leap seconds, years 0000/9999', () => {
        assertReaches(sample(dateTimeArbitrary()), acceptedFormat('iso-datetime'), timeFeatures);
    });

    it('a generated leap second is always 23:59:60 once moved to UTC (DEC-102)', () => {
        const leaps = sample(dateTimeArbitrary())
            .map(String)
            .filter(s => /:60/.test(s));
        expect(leaps.length).toBeGreaterThan(100);
        for (const s of leaps) {
            const m = /T(\d{2}):(\d{2}):60(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/i.exec(s)!;
            const off = m[3] === undefined ? 0 : (m[3] === '-' ? -1 : 1) * (Number(m[4]) * 60 + Number(m[5]));
            expect((((Number(m[1]) * 60 + Number(m[2]) - off) % 1440) + 1440) % 1440).toBe(1439);
        }
    });
});

describe('literal text generates and composes with lengths (DEC-122)', () => {
    it('StartsWith, EndsWith and Contains each generate on their own', () => {
        for (const d of [Strings.StartsWith('ab'), Strings.EndsWith('.txt'), Strings.Contains('-')]) {
            const result = arbitraryForConstraint(d);
            expect(result.strategy).toBe('parametric');
            const values = fc.sample(result.arbitrary!, {numRuns: 300, seed: 3});
            expect(values.every(d.predicate)).toBe(true);
            expect(new Set(values).size).toBeGreaterThan(50);
        }
    });

    it('the composer is sound for any agreeing literals and lengths (property over random stacks)', () => {
        const lit = fc.string({unit: fc.constantFrom('a', 'b', 'é', '\u{1F600}'), maxLength: 3});
        fc.assert(
            fc.property(
                fc.array(lit, {maxLength: 2}),
                fc.array(lit, {maxLength: 2}),
                fc.array(lit, {maxLength: 3}),
                fc.option(fc.integer({min: 0, max: 12}), {nil: undefined}),
                fc.option(fc.integer({min: 0, max: 14}), {nil: undefined}),
                (prefixes, suffixes, parts, minLength, maxLength) => {
                    const built = literalTextArbitrary({prefixes, suffixes, parts}, {minLength, maxLength});
                    const stack: ConstraintDescriptor[] = [
                        ...prefixes.map(Strings.StartsWith),
                        ...suffixes.map(Strings.EndsWith),
                        ...parts.map(Strings.Contains),
                        ...(minLength === undefined ? [] : [Strings.MinLength(minLength)]),
                        ...(maxLength === undefined ? [] : [Strings.MaxLength(maxLength)]),
                    ];
                    if (!built.ok) {
                        // A decline names unsatisfiable literals or lengths, or literals too long to lay end to end.
                        expect(built.reason).toMatch(/unsatisfiable|not composed/);
                        return;
                    }
                    for (const v of fc.sample(built.arbitrary, {numRuns: 20, seed: 1})) {
                        expect(stack.every(d => d.predicate(v))).toBe(true);
                    }
                },
            ),
            {numRuns: 400, seed: 4},
        );
    });

    it('a stack of affixes, parts and lengths is generated exactly, with no filter', () => {
        const stack = [
            Strings.StartsWith('ab'),
            Strings.EndsWith('yz'),
            Strings.Contains('mm'),
            Strings.MinLength(8),
            Strings.MaxLength(12),
        ];
        const result = arbitraryForParameter(stack, 0);
        expect(result.declined).toBe(false);
        expect(result.filtered).toBe(false);
        expect(result.strategy).toBe('parametric');
        const values = fc.sample(result.arbitrary!, {numRuns: 500, seed: 6});
        expect(values.every(v => stack.every(d => d.predicate(v)))).toBe(true);
        const lengths = new Set(values.map(v => [...(v as string)].length));
        expect(lengths.has(8) && lengths.has(12)).toBe(true);
    });

    it('a stacked character-class format supplies the filler', () => {
        const stack = [Strings.Format('hex'), Strings.StartsWith('ff'), Strings.MaxLength(6)];
        const result = arbitraryForParameter(stack, 0);
        expect(result.declined).toBe(false);
        expect(result.starved).toBe(false);
        const values = fc.sample(result.arbitrary!, {numRuns: 300, seed: 7});
        expect(values.every(v => stack.every(d => d.predicate(v)))).toBe(true);
    });

    const declines: Array<[string, ConstraintDescriptor[], RegExp]> = [
        ['disagreeing prefixes', [Strings.StartsWith('ab'), Strings.StartsWith('ac')], /unsatisfiable/],
        ['disagreeing suffixes', [Strings.EndsWith('x'), Strings.EndsWith('y')], /unsatisfiable/],
        ['a prefix longer than maxLength', [Strings.StartsWith('abc'), Strings.MaxLength(2)], /not composed/],
        [
            'overlapping affixes under maxLength',
            [Strings.StartsWith('ab'), Strings.EndsWith('bc'), Strings.MaxLength(3)],
            /not composed.*overlapping/,
        ],
        [
            'a literal outside the stacked format',
            [Strings.Format('digits'), Strings.StartsWith('x')],
            /narrow/,
        ],
        [
            'formats sharing no character',
            [Strings.Format('digits'), Strings.Format('ascii-letters'), Strings.Contains('')],
            /no character/,
        ],
    ];
    for (const [label, stack, note] of declines) {
        it(`declines ${label}, saying why`, () => {
            const result = arbitraryForParameter(stack, 0);
            expect(result.declined).toBe(true);
            expect(result.arbitrary).toBeNull();
            expect(result.note).toMatch(note);
        });
    }

    it('a named format is built within stacked lengths, so a short bound does not starve', () => {
        const stack = [Strings.Format('digits'), Strings.MaxLength(2)];
        const result = arbitraryForParameter(stack, 0);
        expect(result.starved).toBe(false);
        expect(result.filtered).toBe(false);
        const values = fc.sample(result.arbitrary!, {numRuns: 200, seed: 8});
        expect(values.every(v => stack.every(d => d.predicate(v)))).toBe(true);
        // An iso-date is 10 characters: a MaxLength(9) stack has no value.
        expect(arbitraryForParameter([Strings.Format('iso-date'), Strings.MaxLength(9)], 0).declined).toBe(
            true,
        );
    });
});

describe('time values generate within exact millisecond bounds (DEC-122)', () => {
    const readMs = (read: (s: string) => Time.TimeRead, s: unknown) => {
        const r = read(String(s));
        if (!r.ok) throw new Error(`${String(s)}: ${r.reason}`);
        return r.ms;
    };

    const cases: Array<[string, ConstraintDescriptor, ReturnType<typeof dateArbitrary>]> = [
        ['Date()', Time.Date(), dateArbitrary()],
        [
            'Date({min, max})',
            Time.Date({min: '2024-02-28', max: '2024-03-01'}),
            dateArbitrary({min: '2024-02-28', max: '2024-03-01'}),
        ],
        ['Timestamp()', Time.Timestamp(), timestampArbitrary()],
        [
            'Timestamp({min, max}) with offsets',
            Time.Timestamp({min: '2026-01-01T00:00:00+01:00', max: '2026-01-01T00:00:00.002Z'}),
            timestampArbitrary({min: '2026-01-01T00:00:00+01:00', max: '2026-01-01T00:00:00.002Z'}),
        ],
        ['Duration()', Time.Duration(), durationArbitrary()],
        [
            'Duration({min, max})',
            Time.Duration({min: 'PT1S', max: 'PT1.002S'}),
            durationArbitrary({min: 'PT1S', max: 'PT1.002S'}),
        ],
    ];
    for (const [label, descriptor, builtArb] of cases) {
        it(`${label}: every raw value passes the descriptor, and it generates (not declines)`, () => {
            assertSound(raw(builtArb), descriptor.predicate);
            const result = arbitraryForConstraint(descriptor);
            expect(result.strategy).toBe('parametric');
            expect(fc.sample(result.arbitrary!, {numRuns: 200, seed: 9}).every(descriptor.predicate)).toBe(
                true,
            );
        });
    }

    it('reaches both ends of the bounds exactly, and the leap day between them', () => {
        const ts = fc.sample(
            raw(timestampArbitrary({min: '2026-01-01T00:00:00+01:00', max: '2026-01-01T00:00:00.002Z'})),
            {
                numRuns: 500,
                seed: 10,
            },
        );
        const ms = new Set(ts.map(s => readMs(Time.parseTimestamp, s)));
        const lo = readMs(Time.parseTimestamp, '2025-12-31T23:00:00Z');
        const hi = readMs(Time.parseTimestamp, '2026-01-01T00:00:00.002Z');
        expect(ms.has(lo) && ms.has(hi)).toBe(true);
        // The same instant is written in more than one spelling.
        expect(new Set(ts.filter(s => readMs(Time.parseTimestamp, s) === lo)).size).toBeGreaterThan(3);

        const days = fc.sample(raw(dateArbitrary({min: '2024-02-28', max: '2024-03-01'})), {
            numRuns: 200,
            seed: 11,
        });
        expect(new Set(days)).toEqual(new Set(['2024-02-28', '2024-02-29', '2024-03-01']));

        const lengths = fc.sample(raw(durationArbitrary({min: 'PT1S', max: 'PT1.002S'})), {
            numRuns: 300,
            seed: 12,
        });
        expect(new Set(lengths.map(s => readMs(Time.parseDuration, s)))).toEqual(new Set([1000, 1001, 1002]));
    });

    it('never writes a leap second or a sub-millisecond digit in a timestamp, both of which it refuses', () => {
        const values = fc.sample(raw(timestampArbitrary()), {numRuns: 4000, seed: 13}).map(String);
        expect(values.some(s => /:60/.test(s))).toBe(false);
        expect(values.some(s => /\.[0-9]{3}[0-9]*[1-9]/.test(s))).toBe(false);
    });

    const sample = (arb: fc.Arbitrary<unknown>) => fc.sample(arb, {numRuns: 4000, seed: 14}).map(String);
    const accepted = (k: 'date' | 'timestamp' | 'duration') =>
        time[k].filter(v => v.ms !== undefined).map(v => v.s);

    it('dates reach the vectors: leap days, 0000 and 9999', () => {
        const f = (s: string) => [
            ...(/^0000-/.test(s) ? ['0000'] : []),
            ...(/^9999-/.test(s) ? ['9999'] : []),
            ...(/-02-29$/.test(s) ? ['feb-29'] : []),
        ];
        assertReaches(sample(raw(dateArbitrary())), accepted('date'), f);
    });

    it('timestamps reach the vectors: t/z, ±00:00, offsets both ways, fractions with trailing zeros', () => {
        const f = (s: string) => {
            const m = /[Tt][0-9:]{8}(\.[0-9]+)?(.*)$/.exec(s)!;
            return [
                /t/.test(s) ? 't' : 'T',
                /^[+-]00:00$/.test(m[2]) ? m[2] : /^[+-]/.test(m[2]) ? `offset${m[2][0]}` : m[2],
                m[1] === undefined ? 'no-fraction' : m[1].length > 4 ? 'trailing-zeros' : 'fraction',
            ];
        };
        assertReaches(sample(raw(timestampArbitrary())), accepted('timestamp'), f);
    });

    it('durations reach every vector shape (designators, fractions, leading zeros, lengths near 2^53)', () => {
        const f = (s: string) => [
            s.replace(/[0-9]+/g, 'n'),
            ...(/[^0-9]0[0-9]/.test(s) ? ['leading-zero'] : []),
            ...(/\.[0-9]*0S$/.test(s) ? ['trailing-zero'] : []),
            ...(Time.parseDuration(s).ok && (Time.parseDuration(s) as {ms: number}).ms > 2 ** 52
                ? ['huge']
                : []),
        ];
        assertReaches(sample(raw(durationArbitrary())), accepted('duration'), f);
    });

    it('stacked time descriptors generate over the intersection of their bounds', () => {
        const stack = [
            Time.Timestamp({min: '2026-01-01T00:00:00Z'}),
            Time.Timestamp({max: '2026-01-02T00:00:00Z'}),
        ];
        const result = arbitraryForParameter(stack, 0);
        expect(result.declined).toBe(false);
        expect(result.filtered).toBe(false);
        expect(
            fc
                .sample(result.arbitrary!, {numRuns: 300, seed: 15})
                .every(v => stack.every(d => d.predicate(v))),
        ).toBe(true);
    });

    it('declines disjoint bounds and mixed kinds, saying why', () => {
        const disjoint = arbitraryForParameter(
            [Time.Date({max: '2000-01-01'}), Time.Date({min: '2001-01-01'})],
            0,
        );
        expect(disjoint.declined).toBe(true);
        expect(disjoint.note).toMatch(/do not overlap/);
        const mixed = arbitraryForParameter([Time.Date(), Time.Timestamp()], 0);
        expect(mixed.declined).toBe(true);
        expect(mixed.note).toMatch(/both a date and a timestamp/);
    });

    it('a time relation with a literal plans its neighbours as boundary candidates', () => {
        const pres = [
            relationalPrecondition(Time.LessThan('timestamp', Arg(0), '2026-01-01T00:00:00+01:00')),
            relationalPrecondition(Time.GreaterThanEqual('date', Arg(1), '2024-02-29')),
            relationalPrecondition(Time.LessThan('duration', Arg(2), 'PT0S')),
            relationalPrecondition(Time.Equal('timestamp', Arg(3), '2026-01-01T00:00:00Z')),
        ];
        const plans = planBoundaries(pres, [], [[Time.Timestamp()], [], [Time.Duration()], []]);
        expect(plans.map(p => p.values)).toEqual([
            ['2025-12-31T22:59:59.999Z', '2026-01-01T00:00:00+01:00', '2025-12-31T23:00:00.001Z'],
            ['2024-02-28', '2024-02-29', '2024-03-01'],
            ['PT0S', 'PT0.001S'],
            ['2026-01-01T00:00:00Z'],
        ]);
    });
});
