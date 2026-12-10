/**
 * A `contract()` wrapper's metadata is out of the code's reach (DEC-160; Hence REVIEW-45 findings 1 and 2). It used to
 * be a configurable symbol-keyed property of the wrapper: the code that made the wrapper could find it with
 * `Object.getOwnPropertySymbols`, splice the `returns` list the wrapper enforced (a looser descriptor, under the digest
 * of the stricter one), or swap `target` for a decoy the fuzzer then ran. It is now kept in a module-private store,
 * frozen through.
 */

import {contract, contractSpecOf} from '../index';
import {contractSnapshot} from '../introspection';
import {fuzzFunction} from '../addons/test';
import {contractDigest} from '../addons/record/recorder';
import {contractMetaOf} from '../src/Functional/contract';
import {GreaterThanEqual} from '../src/Contracts/number';
import {Defined} from '../src/Contracts/value';

const total = () =>
    contract(
        {params: [Defined()], returns: GreaterThanEqual(0), requires: [(xs: number[]) => Array.isArray(xs)]},
        function total(xs: number[]) {
            return xs.length ? xs.reduce((a, b) => a + b, 0) : -1;
        },
    );

describe('a contract() wrapper keeps its metadata out of reach (DEC-160)', () => {
    it('hangs nothing on the wrapper that code could find and rewrite', () => {
        const f = total();
        expect(Object.getOwnPropertySymbols(f)).toEqual([]);
        expect(Reflect.ownKeys(f).sort()).toEqual(['length', 'name', 'prototype'].sort());
    });

    it('freezes the metadata through, so the bands the wrapper enforces cannot be spliced (REVIEW-45 finding 1)', () => {
        const f = total();
        f([5]);
        const meta = contractMetaOf(f)!;
        for (const part of [
            meta,
            meta.pres,
            meta.posts,
            meta.returns,
            meta.slots,
            meta.signature,
            meta.entries,
        ]) {
            expect(Object.isFrozen(part)).toBe(true);
        }
        expect(Object.isFrozen(meta.entries.requires)).toBe(true);
        expect(Object.isFrozen(meta.pres[0])).toBe(true);
        expect(() => {
            (meta.returns as unknown[])[0] = GreaterThanEqual(-1e9);
        }).toThrow(TypeError);
        expect(() => {
            (meta.pres as unknown[]).splice(0, 1);
        }).toThrow(TypeError);
        expect(() => {
            (meta.pres[0] as {predicate: unknown}).predicate = () => true;
        }).toThrow(TypeError);
        // The wrapper still checks `>= 0`: the call that returns -1 is refused.
        expect(() => f([])).toThrow();
    });

    it('cannot have its target swapped for a decoy the fuzzer would run (REVIEW-45 finding 2)', () => {
        const f = total();
        const meta = contractMetaOf(f)!;
        expect(() => {
            (meta as {target: unknown}).target = function total() {
                return 0;
            };
        }).toThrow(TypeError);
        const result = fuzzFunction(f, {numRuns: 50, seed: 7});
        expect(result.passed).toBe(false);
    });

    it("keeps the caller's spec arrays the caller's, and a change to them after contract() changes neither the snapshot nor the digest", () => {
        const pred = (n: number) => typeof n === 'number';
        const spec = {params: [Defined()], requires: [pred as unknown]} as Parameters<typeof contract>[0];
        const f = contract(spec, function one(n: number) {
            return n;
        });
        const before = JSON.stringify(contractSnapshot(f));
        // A bare descriptor in place of the closure would read as a proved `Satisfies(Arg(0), …)` clause.
        (spec.requires as unknown[])[0] = GreaterThanEqual(0);
        (spec.requires as unknown[]).push(() => true);
        expect(JSON.stringify(contractSnapshot(f))).toBe(before);
        const fresh = contract({params: [Defined()], requires: [pred]}, function one(n: number) {
            return n;
        });
        expect(contractDigest(f)).toBe(contractDigest(fresh));
        expect(contractSpecOf(f)).toBe(spec); // the spec as written is still handed back
        expect(f(-3)).toBe(-3); // the enforced clause is the one given to contract()
    });

    it('freezes a composed meta too (a contract() around a contract() function)', () => {
        const inner = total();
        const outer = contract({params: [Defined()]}, inner);
        const meta = contractMetaOf(outer)!;
        expect(Object.isFrozen(meta)).toBe(true);
        expect(Object.isFrozen(meta.returns)).toBe(true);
        expect(Object.isFrozen(meta.pres)).toBe(true);
        expect(Object.getOwnPropertySymbols(outer)).toEqual([]);
    });
});
