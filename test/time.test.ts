/**
 * Time-valued contracts (DEC-103, DEC-104): dates, timestamps and durations read as exact milliseconds, and
 * clauses that compare two of them as instants or lengths rather than as strings.
 *
 * The readers are checked against Axiform's shared vectors (`test/vectors/rule-time.json`, a byte-for-byte copy;
 * provenance in `rule-time.provenance.json`). adorn takes the `date`, `timestamp` and `duration` groups. The
 * `fields`, `units` and `expressions` groups exercise operators adorn deliberately does not have (calendar
 * fields, unit arithmetic, Axiform's rule-language text form); the scope test below names them, so a future copy
 * that adds a group fails until someone decides whether adorn takes it.
 */

import {createHash} from 'crypto';
import {readFileSync} from 'fs';
import {join} from 'path';

import {
    constraintFromJSON,
    contract,
    Contracts,
    Defined as DefinedParam,
    RelationContracts as R,
    StringContracts,
    TimeContracts as T,
    Verify,
} from '../index';
import type {ContractVerdict} from '../index';
import {normalise} from '../introspection';
import {numericBoundOf} from '../observe';
import {toolSchemaFrom} from '../schema';
import {Contract} from '../src/Adapters/legacy/ContractInstaller';
import {resetConfiguration} from '../src/Core/Configuration';
import {Defined} from '../src/Contracts/value';
import {resetRegistry} from '../src/Core/ContractRegistry';
import {Ensures} from '../src/MethodDecorators/Ensures';
import {Requires} from '../src/MethodDecorators/Requires';

beforeEach(resetConfiguration);

type Fault = 'not-a-time' | 'out-of-safe-range';
interface ReaderVector {
    s: string;
    ms?: number;
    fault?: Fault;
    why: string;
}

const VECTORS_DIR = join(__dirname, 'vectors');
const raw = readFileSync(join(VECTORS_DIR, 'rule-time.json'), 'utf8');
const vectors = JSON.parse(raw) as Record<string, unknown> & {
    date: ReaderVector[];
    timestamp: ReaderVector[];
    duration: ReaderVector[];
};
const provenance = JSON.parse(readFileSync(join(VECTORS_DIR, 'rule-time.provenance.json'), 'utf8')) as {
    sha256: string;
};

const READERS = {date: T.parseDate, timestamp: T.parseTimestamp, duration: T.parseDuration} as const;
const DESCRIPTORS = {date: T.Date(), timestamp: T.Timestamp(), duration: T.Duration()} as const;
type Kind = keyof typeof READERS;
const KINDS: Kind[] = ['date', 'timestamp', 'duration'];

const accepted = (kind: Kind) => vectors[kind].filter(v => v.fault === undefined);

function sync<V>(v: ContractVerdict<V> | Promise<ContractVerdict<V>>): ContractVerdict<V> {
    if (v instanceof Promise) throw new Error('expected a synchronous verdict');
    return v;
}

describe('the shared vectors (Axiform rule-time.json)', () => {
    it('is the recorded copy, unedited', () => {
        const hash = createHash('sha256').update(raw.replace(/\r\n/g, '\n')).digest('hex');
        expect(hash).toBe(provenance.sha256);
    });

    it('has exactly the groups this file scopes: three taken, three out of scope', () => {
        const groups = Object.keys(vectors).filter(k => Array.isArray(vectors[k]));
        expect(groups.sort()).toEqual(['date', 'duration', 'expressions', 'fields', 'timestamp', 'units']);
    });

    for (const kind of KINDS) {
        describe(kind, () => {
            it.each(vectors[kind].map(v => [JSON.stringify(v.s), v] as const))(
                '%s',
                (_label, v: ReaderVector) => {
                    const r = READERS[kind](v.s);
                    if (v.fault === undefined) {
                        expect(r).toEqual({ok: true, ms: v.ms});
                    } else {
                        expect(r.ok).toBe(false);
                        // adorn has no fault taxonomy, but the reader keeps Axiform's distinction.
                        if (!r.ok) expect(r.range === true).toBe(v.fault === 'out-of-safe-range');
                    }
                    // The descriptor accepts exactly what the reader reads.
                    expect(DESCRIPTORS[kind].predicate(v.s)).toBe(v.fault === undefined);
                },
            );
        });
    }
});

describe('duration length, exact at the 2^53−1 ms edge', () => {
    it('sums several parts exactly up to the limit and refuses one millisecond more', () => {
        // 104249991 days is 9007199222400000 ms; 32340.991 s more is exactly 2^53−1 ms.
        expect(T.parseDuration('P104249991DT32340.991S')).toEqual({ok: true, ms: Number.MAX_SAFE_INTEGER});
        expect(T.parseDuration('P104249991DT32340.992S')).toMatchObject({ok: false, range: true});
        expect(T.parseDuration('P104249991DT8H59M0.992S')).toMatchObject({ok: false, range: true});
        expect(T.parseDuration(`PT${'9'.repeat(400)}S`)).toMatchObject({ok: false, range: true});
    });
});

describe('no coercion', () => {
    it('refuses every non-string, including a Date and an epoch number', () => {
        for (const kind of KINDS) {
            for (const value of [0, 1795521600000, new Date(0), null, undefined, {}, ['1970-01-01']]) {
                expect(DESCRIPTORS[kind].predicate(value)).toBe(false);
            }
        }
    });
});

describe('the JSON Schema fragment never over-claims (DEC-029)', () => {
    it('date and timestamp emit their RFC 3339 formats', () => {
        expect(T.Date().schema!()).toEqual({type: 'string', format: 'date'});
        expect(T.Timestamp().schema!()).toEqual({type: 'string', format: 'date-time'});
        expect(T.Timestamp({min: '2026-01-01T00:00:00Z'}).schema!()).toEqual({
            type: 'string',
            format: 'date-time',
        });
    });

    it('every timestamp Timestamp() accepts is one StringContracts.DateTime() accepts, not the reverse', () => {
        const dateTime = StringContracts.DateTime();
        for (const v of accepted('timestamp')) expect(dateTime.predicate(v.s)).toBe(true);
        // The two deliberate differences: a leap second and a sub-millisecond fraction.
        for (const s of ['2026-11-24T23:59:60Z', '2026-11-24T12:00:00.1234Z']) {
            expect(dateTime.predicate(s)).toBe(true);
            expect(T.Timestamp().predicate(s)).toBe(false);
        }
    });

    it('duration emits its grammar as a pattern that every accepted duration matches', () => {
        const fragment = T.Duration().schema!();
        expect(Object.keys(fragment).sort()).toEqual(['pattern', 'type']);
        const pattern = new RegExp(fragment.pattern as string); // JSON Schema patterns are unflagged
        for (const v of accepted('duration')) expect(pattern.test(v.s)).toBe(true);
        // and it is not format:'duration', whose RFC 3339 grammar refuses these accepted strings
        for (const s of ['PT1.5S', 'PT1H5S']) expect(T.Duration().predicate(s)).toBe(true);
        // the pattern refuses every not-a-time vector (only the length bound is left to enforcement)
        for (const v of vectors.duration.filter(x => x.fault === 'not-a-time')) {
            expect(pattern.test(v.s)).toBe(false);
        }
    });
});

describe('bounds', () => {
    it('compare as instants and lengths, inclusively, on every pair of accepted vectors', () => {
        for (const kind of KINDS) {
            const factory = {date: T.Date, timestamp: T.Timestamp, duration: T.Duration}[kind];
            for (const bound of accepted(kind)) {
                const atLeast = factory({min: bound.s});
                const atMost = factory({max: bound.s});
                for (const v of accepted(kind)) {
                    expect(atLeast.predicate(v.s)).toBe(v.ms! >= bound.ms!);
                    expect(atMost.predicate(v.s)).toBe(v.ms! <= bound.ms!);
                }
            }
        }
    });

    it('treat offsets as the same instant', () => {
        const from2026 = T.Timestamp({min: '2026-01-01T00:00:00Z'});
        expect(from2026.predicate('2025-12-31T19:00:00-05:00')).toBe(true);
        expect(from2026.predicate('2026-01-01T00:30:00+01:00')).toBe(false);
        expect(T.Duration({max: 'PT1H'}).predicate('PT60M')).toBe(true);
        expect(T.Duration({max: 'PT1H'}).predicate('PT3600.001S')).toBe(false);
    });

    it('describe themselves', () => {
        expect(T.Timestamp().describe()).toBe('an RFC 3339 timestamp');
        expect(T.Date({min: '2026-01-01', max: '2026-12-31'}).describe()).toBe(
            'an RFC 3339 date no earlier than 2026-01-01 and no later than 2026-12-31',
        );
        expect(T.Duration({min: 'PT1M'}).describe()).toMatch(/^an ISO 8601 duration .* at least PT1M$/);
    });

    it('are refused at construction when malformed or empty', () => {
        expect(() => T.Timestamp({min: '2026-01-01'})).toThrow(/`min` is not a valid timestamp/);
        expect(() => T.Duration({max: 'P1M'})).toThrow(/`max` is not a valid duration/);
        expect(() => T.Date({min: 20260101 as never})).toThrow(TypeError);
        expect(() => T.Timestamp({min: '2026-01-01T01:00:00+00:00', max: '2026-01-01T00:30:00Z'})).toThrow(
            RangeError,
        );
        // min === max (as instants, through different offsets) pins the value
        const pinned = T.Timestamp({min: '2026-01-01T00:00:00Z', max: '2026-01-01T01:00:00+01:00'});
        expect(pinned.predicate('2025-12-31T23:00:00-01:00')).toBe(true);
    });

    it('round-trip through JSON and enforce the same thing after', () => {
        const d = T.Timestamp({min: '2026-01-01T00:00:00Z', max: '2026-12-31T23:59:59.999Z'});
        const revived = constraintFromJSON(JSON.parse(JSON.stringify(d)));
        expect(revived.describe()).toBe(d.describe());
        for (const v of accepted('timestamp')) expect(revived.predicate(v.s)).toBe(d.predicate(v.s));
        // A hand-edited wire form with a bad bound is refused on rehydration, not enforced as "no bound".
        expect(() =>
            constraintFromJSON({kind: 'string', constraint: 'time.timestamp', params: {min: 'yesterday'}}),
        ).toThrow(/not a valid timestamp/);
    });

    it('validate through Verify.check and project through toolSchemaFrom', () => {
        expect(Verify.check(T.Timestamp(), 'at', '2026-11-24T12:00:00Z').ok).toBe(true);
        expect(Verify.check(T.Timestamp(), 'at', '2026-11-24 12:00:00Z').ok).toBe(false);
        const schema = toolSchemaFrom({name: 'remind', params: {at: T.Timestamp(), every: T.Duration()}});
        const props = schema.properties as Record<string, Record<string, unknown>>;
        expect(props.at).toMatchObject({type: 'string', format: 'date-time'});
        expect(props.every).toMatchObject({type: 'string'});
        expect(typeof props.every.pattern).toBe('string');
    });
});

describe('comparing two time values in a clause (DEC-104)', () => {
    const OPS = [
        ['Equal', (a: number, b: number) => a === b],
        ['NotEqual', (a: number, b: number) => a !== b],
        ['LessThan', (a: number, b: number) => a < b],
        ['LessThanEqual', (a: number, b: number) => a <= b],
        ['GreaterThan', (a: number, b: number) => a > b],
        ['GreaterThanEqual', (a: number, b: number) => a >= b],
    ] as const;

    it('agrees with the milliseconds on every pair of accepted vectors, for every operator', () => {
        for (const kind of KINDS) {
            for (const [name, expected] of OPS) {
                const clause = T[name](kind, R.Arg(0), R.Arg(1));
                for (const a of accepted(kind)) {
                    for (const b of accepted(kind)) {
                        expect(clause.predicate({args: [a.s, b.s]})).toBe(expected(a.ms!, b.ms!));
                    }
                }
            }
        }
    });

    it('differs from RelationContracts, which orders the strings by code units', () => {
        const b = {args: ['2026-11-24T13:00:00+02:00', '2026-11-24T12:00:00Z']}; // 11:00Z, then 12:00Z
        expect(R.LessThan(R.Arg(0), R.Arg(1)).predicate(b)).toBe(false);
        expect(T.LessThan('timestamp', R.Arg(0), R.Arg(1)).predicate(b)).toBe(true);
        const same = {args: ['2026-11-24T07:00:00-05:00', '2026-11-24T12:00:00Z']};
        expect(R.Equal(R.Arg(0), R.Arg(1)).predicate(same)).toBe(false);
        expect(T.Equal('timestamp', R.Arg(0), R.Arg(1)).predicate(same)).toBe(true);
        expect(T.LessThan('duration', R.Arg(0), R.Arg(1)).predicate({args: ['PT90M', 'PT2H']})).toBe(true);
        expect(R.LessThan(R.Arg(0), R.Arg(1)).predicate({args: ['PT90M', 'PT2H']})).toBe(false);
    });

    it('fails on an unreadable operand whatever the operator, NotEqual included', () => {
        const bad = ['2026-11-24 12:00:00Z', '2026-11-24T23:59:60Z', 1795521600000, undefined, new Date(0)];
        for (const [name] of OPS) {
            const clause = T[name]('timestamp', R.Arg(0), R.Arg(1));
            for (const x of bad) {
                expect(clause.predicate({args: [x, '2026-11-24T12:00:00Z']})).toBe(false);
                expect(clause.predicate({args: ['2026-11-24T12:00:00Z', x]})).toBe(false);
            }
        }
        // so a negation holds there: require validity separately when it matters
        expect(R.Not(T.LessThan('timestamp', R.Arg(0), R.Arg(1))).predicate({args: ['x', 'y']})).toBe(true);
    });

    it('reads each operand as the named kind only', () => {
        // a date is not a timestamp, and a timestamp is not a date
        expect(
            T.LessThan('timestamp', R.Arg(0), R.Arg(1)).predicate({args: ['2026-01-01', '2027-01-01']}),
        ).toBe(false);
        expect(T.LessThan('date', R.Arg(0), R.Arg(1)).predicate({args: ['2026-01-01', '2027-01-01']})).toBe(
            true,
        );
    });

    it('takes literals, validated where they are written', () => {
        const clause = T.GreaterThanEqual('date', R.Arg(0, 'from'), '2026-01-01');
        expect(clause.predicate({args: [{from: '2026-01-01'}]})).toBe(true);
        expect(clause.predicate({args: [{from: '2025-12-31'}]})).toBe(false);
        expect(() => T.LessThan('date', R.Arg(0), '2026-02-30')).toThrow(/not a valid date/);
        expect(() => T.LessThan('date', R.Arg(0), 5)).toThrow(/not a valid date/);
        expect(() => T.LessThan('instant' as never, R.Arg(0), R.Arg(1))).toThrow(/date, timestamp, duration/);
    });

    it('describes, round-trips, and composes like any relation', () => {
        const clause = T.LessThanEqual('timestamp', R.Arg(0, 'start'), R.Arg(0, 'end'));
        expect(clause.describe()).toBe('args[0].start <= args[0].end, as timestamps');
        const revived = constraintFromJSON(JSON.parse(JSON.stringify(clause)));
        const b = {args: [{start: '2026-11-24T13:00:00+02:00', end: '2026-11-24T12:00:00Z'}]};
        expect(revived.predicate(b)).toBe(true);
        expect(revived.describe()).toBe(clause.describe());
        expect(() =>
            constraintFromJSON({
                kind: 'generic',
                constraint: 'relation.time',
                params: {...clause.params, op: 'constructor'},
            }),
        ).toThrow(/unknown operator/);
        const both = R.All(R.Satisfies(R.Arg(0, 'start'), T.Timestamp()), clause);
        expect(both.describe()).toMatch(/^args\[0\]\.start is an RFC 3339 timestamp and /);
    });

    it('is enforced by contract() and named in the verdict facts', () => {
        const book = (slot: {start: string; end: string}) => slot;
        const checked = contract.checked(
            {params: [Defined()], requires: [T.LessThan('timestamp', R.Arg(0, 'start'), R.Arg(0, 'end'))]},
            book,
        );
        expect(sync(checked({start: '2026-11-24T13:00:00+02:00', end: '2026-11-24T12:00:00Z'})).ok).toBe(
            true,
        );
        const v = sync(checked({start: '2026-11-24T12:00:00Z', end: '2026-11-24T13:00:00+02:00'}));
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') {
            expect(v.band).toBe('requires');
            expect(v.facts.constraint).toBe('relation.time');
            expect(v.message).toBe('Precondition not met (args[0].start < args[0].end, as timestamps)');
        }
        const late = contract(
            {params: [Defined()], ensures: [T.GreaterThan('timestamp', R.Result(), R.Arg(0))]},
            (at: string) => at.replace('Z', '+01:00'), // the same wall clock an hour EARLIER
        );
        expect(() => late('2026-11-24T12:00:00Z')).toThrow(/Postcondition not met/);
    });

    it('is a built-in relation bare in @Requires and @Ensures (INTEG-TIME)', () => {
        resetRegistry();
        @Contract()
        class Slot {
            @Requires(T.LessThan('timestamp', R.Arg(0), R.Arg(1)))
            @Ensures(T.Equal('timestamp', R.Result(), R.Arg(1)))
            end(@DefinedParam() start: string, @DefinedParam() end: string): string {
                return start.startsWith('2025') ? start : end;
            }
        }
        const slot = new Slot();
        expect(slot.end('2026-11-24T12:00:00Z', '2026-11-24T14:00:00+01:00')).toBe(
            '2026-11-24T14:00:00+01:00',
        );
        // 14:00+01:00 is 13:00Z: later as an instant, though not later as a string than 13:30Z
        expect(() => slot.end('2026-11-24T13:30:00Z', '2026-11-24T14:00:00+01:00')).toThrow(
            /did not satisfy the precondition "args\[0\] < args\[1\], as timestamps"/,
        );
        expect(() => slot.end('2025-11-24T12:00:00Z', '2026-11-24T12:00:00Z')).toThrow(
            /did not satisfy the postcondition "result == args\[1\], as timestamps"/,
        );
    });

    it('is refused at declaration when it reads a root the band cannot bind, like any relation', () => {
        const later = T.GreaterThan('timestamp', R.Result(), R.Old());
        expect(() => contract({ensures: [later]}, (at: string) => at)).toThrow(/needs a `capture`/);
        expect(() => Ensures(later)).toThrow(/needs a `capture`/);
        // eslint-disable-next-line adorn/relation-in-signature -- a malformed spec: the result-in-requires refusal is under test
        expect(() => contract({requires: [T.Equal('date', R.Result(), R.Arg(0))]}, () => 1)).toThrow(
            /can read args, not result/,
        );
        expect(() => Requires(T.Equal('date', R.Arg(0), R.Result()))).toThrow(/can read args, not result/);
        // with a capture, Old is bound and the clause holds or fails on the snapshot
        const bump = contract(
            {params: [Defined()], ensures: [{relation: later, capture: (at: string) => at}]},
            (at: string) => at.replace('12:', '13:'),
        );
        expect(bump('2026-11-24T12:00:00Z')).toBe('2026-11-24T13:00:00Z');
        // a time literal is data, never a reference
        const fixed = contract(
            {params: [Defined()], requires: [T.LessThan('date', R.Arg(0), '2027-01-01')]},
            (d: string) => d,
        );
        expect(fixed('2026-12-31')).toBe('2026-12-31');
        expect(() => fixed('2027-01-01')).toThrow(/Precondition not met/);
    });

    it('is opaque to the normaliser: a Not over it is not flipped to the converse ordering', () => {
        const lt = T.LessThan('timestamp', R.Arg(0), R.Arg(1));
        expect(JSON.stringify(normalise(lt))).toBe(JSON.stringify(lt));
        const negated = R.Not(lt);
        const n = normalise(negated);
        expect(JSON.stringify(n)).toBe(JSON.stringify(negated));
        // flipping would be unsound: an unreadable operand fails every ordering, so Not(lt) holds there
        expect(n.predicate({args: ['x', 'y']})).toBe(true);
        expect(T.GreaterThanEqual('timestamp', R.Arg(0), R.Arg(1)).predicate({args: ['x', 'y']})).toBe(false);
    });

    it('is not read as a numeric bound', () => {
        const v = sync(
            contract.checked(
                {params: [Defined()], requires: [T.GreaterThanEqual('duration', R.Arg(0), 'PT1M')]},
                (d: string) => d,
            )('PT30S'),
        );
        expect(v.ok).toBe(false);
        if (!v.ok && v.band !== 'body') {
            expect(v.facts.constraint).toBe('relation.time');
            expect(numericBoundOf(v.facts)).toBeUndefined();
        }
    });

    it('is the same vocabulary under the Contracts facade', () => {
        const t = Contracts.time;
        expect(t.lessThan('timestamp', R.Arg(0), R.Arg(1)).toJSON()).toEqual(
            T.LessThan('timestamp', R.Arg(0), R.Arg(1)).toJSON(),
        );
        expect(t.timestamp).toBe(T.Timestamp);
        expect(t.date).toBe(T.Date);
        expect(t.duration).toBe(T.Duration);
    });
});
