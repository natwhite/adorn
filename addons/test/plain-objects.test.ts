/**
 * `fuzzFunction(Async)`'s `plainObjects` and `arbitraries` (DEC-186; Hence ADORN-FUZZ-2, Hence DEC-956, DEC-957).
 *
 * - `plainObjects`: fast-check makes about half its dictionaries and records with a `null` prototype, and now and then
 *   an object with an own member named `__proto__`. A caller that writes each case down and decodes it again cannot
 *   hold either; with the option, every object adorn generates for the run is plain. Fails on `929dcf4`, where the
 *   option is not read: the dictionaries, records and `Defined()` values below are made as before.
 * - `arbitraries`: an arbitrary per position, given by the caller (a faked capability bag, which a contract types
 *   `Defined()`). Fails on `929dcf4`, where the position draws from `gapFill`.
 */

import * as fc from 'fast-check';
import {contract, Contracts, NumberContracts} from '../../index';
import {fuzzFunction, fuzzFunctionAsync} from './index';
import {plainAnything, withPlainObjects} from './arbitraries';

/** Why `value` is not a plain object tree (a member named `__proto__`, or an object whose prototype is not Object's). */
function notPlain(value: unknown, at = '$'): string | undefined {
    if (value === null || typeof value !== 'object') return undefined;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const why = notPlain(value[i], `${at}[${i}]`);
            if (why) return why;
        }
        return undefined;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) return `${at} has another prototype`;
    for (const key of Reflect.ownKeys(value)) {
        if (key === '__proto__') return `${at} has a member named __proto__`;
        const why = notPlain((value as Record<PropertyKey, unknown>)[key], `${at}.${String(key)}`);
        if (why) return why;
    }
    return undefined;
}

const echo = contract({params: [Contracts.defined()], effects: []}, function echo(x: unknown): unknown {
    return x;
});
const total = contract(
    {params: [Contracts.dictionary(NumberContracts.Integer())], effects: []},
    function total(counts: Record<string, number>): number {
        return Object.keys(counts).reduce((a, k) => a + counts[k], 0);
    },
);
const pair = contract(
    {params: [Contracts.object({a: NumberContracts.Integer(), b: Contracts.defined()})], effects: []},
    function pair(p: {a: number; b: unknown}): number {
        return p.a;
    },
);
const nested = contract(
    {params: [Contracts.array(Contracts.dictionary(Contracts.defined()))], effects: []},
    function nested(rows: ReadonlyArray<Record<string, unknown>>): number {
        return rows.length;
    },
);

/** The arguments of every case of `fn` fuzzed with `options`, and how many were not plain. */
function cases(fn: Function, options: object): {seen: number; notPlain: string[]} {
    const out: string[] = [];
    let seen = 0;
    fuzzFunction(fn, {
        ...options,
        onCase: args => {
            seen += 1;
            const why = notPlain([...args]);
            if (why) out.push(why);
            return undefined;
        },
    });
    return {seen, notPlain: out};
}

describe('plainObjects (DEC-186)', () => {
    it.each([
        ['a dictionary', total],
        ['an object literal (fields)', pair],
        ['a dictionary of Defined() in an array', nested],
    ] as const)('control: without it, %s is often made with a null prototype', (_name, fn) => {
        const {seen, notPlain: bad} = cases(fn, {seed: 7, numRuns: 200});
        expect(seen).toBeGreaterThan(0);
        expect(bad.length).toBeGreaterThan(0);
    });

    it.each([
        ['Defined()', echo],
        ['a dictionary', total],
        ['an object literal (fields)', pair],
        ['a dictionary of Defined() in an array', nested],
    ] as const)('with it, %s is always plain, over four seeds', (_name, fn) => {
        for (const seed of [7, 20261211, 1, 2]) {
            const {seen, notPlain: bad} = cases(fn, {seed, numRuns: 300, plainObjects: true});
            expect(seen).toBeGreaterThan(0);
            expect(bad).toEqual([]);
        }
    });

    it('plainAnything() makes no member named __proto__ and no null prototype, where fc.anything() does', () => {
        const runs = {numRuns: 5000, seed: 7};
        const broad = fc
            .sample(fc.object({key: fc.constantFrom('__proto__', 'a')}), runs)
            .filter(v => notPlain(v));
        expect(broad.length).toBeGreaterThan(0);
        const plain = fc.sample(plainAnything(), runs).filter(v => notPlain(v));
        expect(plain).toEqual([]);
    });

    it('withPlainObjects restores the mode it found, after a throw too', () => {
        expect(() =>
            withPlainObjects(true, () => {
                throw new Error('x');
            }),
        ).toThrow('x');
        // Back to fast-check's own objects: the control above sees null prototypes again.
        const {notPlain: bad} = cases(total, {seed: 7, numRuns: 200});
        expect(bad.length).toBeGreaterThan(0);
    });
});

describe('arbitraries (DEC-186)', () => {
    const marker = Object.freeze({bag: true});
    const write = contract(
        {params: [Contracts.defined(), Contracts.defined()], effects: []},
        function write(world: unknown, text: unknown): boolean {
            return world === marker && text !== marker;
        },
    );

    it('a position given an arbitrary takes it in every case; the others are planned as before; the report says given', async () => {
        let seen = 0;
        let given = 0;
        const result = await fuzzFunctionAsync(write, {
            seed: 7,
            numRuns: 50,
            arbitraries: [fc.constant(marker)],
            onCase: args => {
                seen += 1;
                if (args[0] === marker && args[1] !== marker) given += 1;
                return undefined;
            },
        });
        expect(seen).toBeGreaterThan(0);
        expect(given).toBe(seen);
        expect(result.coverage[0].strategy).toBe('given');
        expect(result.coverage[1].strategy).not.toBe('given');
    });

    it('control: without it, the position draws from gapFill', () => {
        let marked = 0;
        fuzzFunction(write, {
            seed: 7,
            numRuns: 50,
            onCase: args => {
                if (args[0] === marker) marked += 1;
                return undefined;
            },
        });
        expect(marked).toBe(0);
    });
});
