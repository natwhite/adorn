/**
 * `contractDiff` and `contractSnapshot` (DEC-113): breaking-change detection between two versions of a contract.
 *
 * Input positions (`params[i]`, `requires[j]` of the new version) break when they refuse a call the old version
 * accepts; output positions (`returns`, `ensures[j]` of the old version) break when the new version no longer
 * guarantees them. Every `breaking` carries a witness that the real checks were run on; closures and `Old(...)`
 * clauses are never proved; a stored JSON snapshot diffs like the live one, except that its closures can no
 * longer be run.
 */

import 'reflect-metadata';
import {
    Contract,
    contract,
    defineConstraint,
    EnabledWhen,
    Ensures,
    GreaterThanEqual,
    NotEmpty,
    NullableContracts,
    NumberContracts as N,
    ObjectContracts,
    Optional,
    RelationContracts as R,
    Requires,
    Returns,
    setContractDiagnosticsEnabled,
    StringContracts as S,
} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';
import type {ContractDiff, ContractSnapshot, DiffPosition} from '../introspection';
import {ParameterDecoratorFactory} from '../src/Adapters/legacy/ParameterDecoratorFactory';
import {DecoratorFactory} from '../src/Core/common';

const at = (d: ContractDiff, position: string): DiffPosition => {
    const found = d.positions.find(p => p.position === position);
    if (!found)
        throw new Error(`no position ${position} in ${JSON.stringify(d.positions.map(p => p.position))}`);
    return found;
};
const stored = (s: ContractSnapshot): ContractSnapshot => JSON.parse(JSON.stringify(s));
const id = (x: unknown) => x;

describe('parameters', () => {
    const v1 = contract({params: [N.Between(0, 10)]}, (x: number) => x);

    it('widening an accepted range is compatible; narrowing it breaks, with the refused call', () => {
        expect(contractDiff(v1, contract({params: [N.Between(-5, 20)]}, id)).verdict).toBe('compatible');
        const d = contractDiff(v1, contract({params: [N.Between(0, 5)]}, id));
        expect(d.verdict).toBe('breaking');
        const p = at(d, 'params[0]');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'narrowed-input', band: 'params', index: 0});
        const [x] = p.witness!.args!;
        expect(N.Between(0, 10).predicate(x)).toBe(true);
        expect(N.Between(0, 5).predicate(x)).toBe(false);
    });

    it('an exclusive bound where an inclusive one was breaks on the edge', () => {
        const d = contractDiff(
            contract({params: [N.GreaterThanEqual(0)]}, id),
            contract({params: [N.GreaterThan(0)]}, id),
        );
        expect(at(d, 'params[0]').witness).toEqual({args: [0]});
    });

    it('a new required parameter breaks (an old caller does not pass it); a new unconstrained one does not', () => {
        const added = contractDiff(
            v1,
            contract({params: [N.Between(0, 10), S.Str()]}, (x: number, s: string) => s),
        );
        expect(at(added, 'params[1]')).toMatchObject({verdict: 'breaking', direction: 'narrowed-input'});
        expect(at(added, 'params[1]').witness!.args).toHaveLength(1);
        expect(
            contractDiff(
                v1,
                contract({params: [N.Between(0, 10), null]}, (x: number, s?: string) => s),
            ).verdict,
        ).toBe('compatible');
    });

    it('a parameter past the old arity reads as absent; one inside it reads as anything', () => {
        // The old function declares two parameters and checks one: an old caller may pass anything second.
        const twoArgs = contract({params: [N.Between(0, 10)]}, (x: number, y: unknown) => [x, y]);
        const next = contract({params: [N.Between(0, 10), NullableContracts.Nullable(S.Str())]}, id);
        const d = contractDiff(twoArgs, next);
        const w = at(d, 'params[1]').witness!.args!;
        expect(w).toHaveLength(2);
        expect(NullableContracts.Nullable(S.Str()).predicate(w[1])).toBe(false);
    });

    it('removing a parameter, or its constraint, is compatible', () => {
        const pair = contract({params: [N.Integer(), S.Str()]}, (a: number, b: string) => [a, b]);
        expect(contractDiff(pair, contract({params: [N.Integer()]}, id)).verdict).toBe('compatible');
        expect(contractDiff(pair, contract({params: [N.Integer(), null]}, id)).verdict).toBe('compatible');
    });
});

describe('requires', () => {
    const lt = contract({params: [N.Finite(), N.Finite()], requires: [R.LessThan(R.Arg(0), R.Arg(1))]}, id);

    it('a reworded clause with the same normal form is compatible (DEC-105)', () => {
        const reworded = contract(
            {params: [N.Finite(), N.Finite()], requires: [R.GreaterThan(R.Arg(1), R.Arg(0))]},
            id,
        );
        expect(contractDiff(lt, reworded).verdict).toBe('compatible');
    });

    it('a strict ordering implies the weak one; the weak one does not imply the strict one', () => {
        const le = contract(
            {params: [N.Finite(), N.Finite()], requires: [R.LessThanEqual(R.Arg(0), R.Arg(1))]},
            id,
        );
        expect(contractDiff(lt, le).verdict).toBe('compatible');
        const d = contractDiff(le, lt);
        expect(at(d, 'requires[0]')).toMatchObject({verdict: 'breaking', direction: 'narrowed-input'});
        const [a, b] = at(d, 'requires[0]').witness!.args!;
        expect(a).toBe(b);
    });

    it('a constraint moved from a parameter into a clause, or back, is compatible', () => {
        const param = contract({params: [N.Between(0, 10)]}, id);
        const clause = contract(
            {params: [N.Finite()], requires: [R.Satisfies(R.Arg(0), N.Between(0, 10))]},
            id,
        );
        expect(contractDiff(param, clause).verdict).toBe('compatible');
        expect(contractDiff(clause, param).verdict).toBe('compatible');
    });

    it('a clause comparing a reference with a literal is read as a bound', () => {
        const bounded = contract({params: [N.Integer()], requires: [R.LessThan(R.Arg(0), 100)]}, id);
        expect(contractDiff(bounded, contract({params: [N.Between(-1e9, 99)]}, id)).verdict).toBe('breaking');
        expect(contractDiff(contract({params: [N.Between(0, 99)]}, id), bounded).verdict).toBe('breaking');
        const both = contract(
            {
                params: [N.Integer()],
                requires: [R.All(R.GreaterThanEqual(R.Arg(0), 0), R.LessThan(R.Arg(0), 50))],
            },
            id,
        );
        expect(contractDiff(both, bounded).verdict).toBe('compatible');
    });

    it('a nested reference is read through Fields', () => {
        const {Fields} = ObjectContracts;
        const old = contract({params: [Fields({n: N.Between(0, 10)})]}, id);
        const next = contract(
            {params: [Fields({n: N.Finite()})], requires: [R.Satisfies(R.Arg(0, 'n'), N.Between(-1, 11))]},
            id,
        );
        expect(contractDiff(old, next).verdict).toBe('compatible');
        const narrower = contract(
            {params: [Fields({n: N.Finite()})], requires: [R.LessThan(R.Arg(0, 'n'), 5)]},
            id,
        );
        const d = contractDiff(old, narrower);
        expect(at(d, 'requires[0]').verdict).toBe('breaking');
        expect((at(d, 'requires[0]').witness!.args![0] as {n: number}).n).toBeGreaterThanOrEqual(5);
    });

    it('a closure is never proved: unknown when it refuses nothing found, breaking when it refuses an old call', () => {
        const base = contract({params: [N.Between(0, 10)]}, id);
        const lenient = contract({params: [N.Between(0, 10)], requires: [() => true]}, id);
        expect(at(contractDiff(base, lenient), 'requires[0]').verdict).toBe('unknown');
        const strict = contract({params: [N.Between(0, 10)], requires: [(x: number) => x > 0]}, id);
        expect(at(contractDiff(base, strict), 'requires[0]').witness).toEqual({args: [0]});
        // The same closure on both sides is still not proved.
        expect(contractDiff(strict, strict).verdict).toBe('unknown');
    });

    it('a bare value descriptor in requires checks the first argument, as Satisfies(Arg(0), d)', () => {
        const old = contract({params: [N.Finite()], requires: [N.Between(0, 10)]}, id);
        expect(contractDiff(old, contract({params: [N.Between(0, 10)]}, id)).verdict).toBe('compatible');
    });
});

describe('returns and ensures', () => {
    it('a narrowed return is compatible; a widened or dropped one breaks, with the result it now permits', () => {
        const v1 = contract({params: [N.Between(0, 10)], returns: N.Integer()}, id);
        // Between(0, 3) admits 0.5, so it is not inside Integer; the stack [Integer, Between(0, 3)] is.
        expect(
            contractDiff(v1, contract({params: [N.Between(0, 10)], returns: N.Between(0, 3)}, id)).verdict,
        ).toBe('breaking');
        const narrower = contract(
            {
                params: [N.Between(0, 10)],
                returns: N.Integer(),
                ensures: [R.Satisfies(R.Result(), N.Between(0, 3))],
            },
            id,
        );
        expect(contractDiff(v1, narrower).verdict).toBe('compatible');
        const wider = contractDiff(v1, contract({params: [N.Between(0, 10)], returns: N.Finite()}, id));
        expect(at(wider, 'returns')).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
        expect(Number.isInteger(at(wider, 'returns').witness!.result)).toBe(false);
        const dropped = contractDiff(v1, contract({params: [N.Between(0, 10)]}, id));
        expect(at(dropped, 'returns').witness).toEqual({result: undefined, args: [0]});
    });

    it('an ensures clause reworded, or implied by the new returns, is compatible; dropped, it breaks', () => {
        const e1 = contract({params: [N.Finite()], ensures: [R.GreaterThanEqual(R.Result(), R.Arg(0))]}, id);
        const e2 = contract({params: [N.Finite()], ensures: [R.LessThanEqual(R.Arg(0), R.Result())]}, id);
        expect(contractDiff(e1, e2).verdict).toBe('compatible');
        expect(at(contractDiff(e1, contract({params: [N.Finite()]}, id)), 'ensures[0]')).toMatchObject({
            verdict: 'breaking',
            direction: 'widened-output',
        });
        const ranged = contract(
            {params: [N.Finite()], ensures: [R.Satisfies(R.Result(), N.Between(0, 10))]},
            id,
        );
        expect(
            contractDiff(ranged, contract({params: [N.Finite()], returns: N.Between(2, 3)}, id)).verdict,
        ).toBe('compatible');
    });

    it('an Old(...) clause is never matched by its words: each version captures with its own closure', () => {
        const spec = {
            params: [N.Finite()],
            ensures: [{relation: R.Equal(R.Result(), R.Old('raw')), capture: (x: number) => ({raw: x})}],
        };
        const d = contractDiff(contract(spec, id), contract(spec, id));
        expect(at(d, 'ensures[0]').verdict).toBe('unknown');
        expect(at(d, 'ensures[0]').reason).toMatch(/Old/);
    });

    it('reads a precondition on an object argument as gone after the body (postconditions read post-state)', () => {
        const box = ObjectContracts.Fields({n: N.Between(0, 10)});
        const old = contract({params: [box], ensures: [R.Satisfies(R.Arg(0, 'n'), N.Between(0, 10))]}, id);
        // The new body may mutate the box; its entry range proves nothing about its state after the call.
        expect(contractDiff(old, contract({params: [box]}, id)).verdict).not.toBe('compatible');
        // A primitive argument cannot be mutated, so its entry range still holds after the call.
        const prim = contract(
            {params: [N.Between(0, 10)], ensures: [R.Satisfies(R.Arg(0), N.Between(0, 10))]},
            id,
        );
        expect(contractDiff(prim, contract({params: [N.Between(0, 10)]}, id)).verdict).toBe('compatible');
    });

    it('no call both versions accept: no old guarantee is relied on', () => {
        const old = contract({params: [N.Between(0, 1)], returns: N.Integer()}, id);
        const next = contract({params: [N.Between(5, 6)]}, id);
        const d = contractDiff(old, next);
        expect(at(d, 'params[0]').verdict).toBe('breaking');
        expect(at(d, 'returns').verdict).toBe('compatible');
    });
});

describe('stored snapshots (the semver use)', () => {
    it('a snapshot is plain JSON that round-trips and diffs like the live contract', () => {
        const v1 = contract(
            {params: [N.Between(0, 10), S.MaxLength(8)], returns: N.Integer()},
            (a: number, b: string) => a,
        );
        const snap = contractSnapshot(v1);
        expect(stored(snap)).toEqual(snap);
        expect(snap).toMatchObject({format: 'adorn.contract/1', arity: 2});
        const v2 = contract(
            {params: [N.Between(0, 10), S.MaxLength(4)], returns: N.Integer()},
            (a: number, b: string) => a,
        );
        expect(contractDiff(stored(snap), v2)).toEqual(contractDiff(v1, v2));
        expect(contractDiff(stored(snap), stored(contractSnapshot(v2))).verdict).toBe('breaking');
    });

    it('a stored closure is a marker only: a witness that needs it run becomes unknown', () => {
        const old = contract({params: [N.Between(0, 10)], requires: [(x: number) => x !== 3]}, id);
        const next = contract({params: [N.Between(0, 5)]}, id);
        expect(at(contractDiff(old, next), 'params[0]').verdict).toBe('breaking');
        const snap = stored(contractSnapshot(old));
        expect(snap.requires[0]).toEqual({closure: true});
        expect(at(contractDiff(snap, next), 'params[0]').verdict).toBe('unknown');
    });

    it('refuses a malformed snapshot', () => {
        expect(() =>
            contractSnapshot({format: 'adorn.contract/1', arity: -1, params: [], requires: [], ensures: []}),
        ).toThrow(/arity/);
        expect(() =>
            contractSnapshot({
                format: 'adorn.contract/1',
                arity: 0,
                params: [],
                requires: [{nope: 1}],
                ensures: [],
            }),
        ).toThrow(/requires\[0\]/);
    });

    it('reads a ContractSpec as contract() would, except that a spec has no function and so no arity', () => {
        const spec = {params: [N.Integer()], requires: [R.LessThan(R.Arg(0), 5)]};
        expect(contractSnapshot(spec)).toEqual({
            ...contractSnapshot(contract(spec, (x: number) => x)),
            arity: null,
        });
    });
});

describe('the declared arity (REVIEW-040 F1)', () => {
    // Absent or a non-negative number: a new optional parameter that still refuses some present values.
    const optNonNeg = defineConstraint<Record<string, never>>({
        kind: 'generic',
        constraint: 'test.optNonNeg',
        derive: () => (v: unknown) => v === undefined || (typeof v === 'number' && v >= 0),
        describe: () => 'absent or >= 0',
    })({});
    const throws = (f: () => unknown) => {
        try {
            f();
            return false;
        } catch {
            return true;
        }
    };

    it('counts defaulted parameters, which Function.length stops at', () => {
        const v1 = contract({params: [S.Str()]}, (a: string, b: number = 1) => [a, b]);
        expect(v1.length).toBe(1);
        expect(contractSnapshot(v1).arity).toBe(2);
        const v2 = contract({params: [S.Str(), optNonNeg]}, (a: string, b: number = 1) => [a, b]);
        const p = at(contractDiff(v1, v2), 'params[1]');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'narrowed-input'});
        const w = p.witness!.args!;
        expect(throws(() => (v1 as (...a: unknown[]) => unknown)(...w))).toBe(false);
        expect(throws(() => (v2 as (...a: unknown[]) => unknown)(...w))).toBe(true);
    });

    it('a contract() function with a default against a decorated method that now checks it breaks', () => {
        const v1 = contract({params: [S.NotEmpty()]}, (name: string, retries: number = 3) => [name, retries]);
        @Contract()
        class Api {
            call(@NotEmpty() name: string, @Optional() @GreaterThanEqual(0) retries: number = 3) {
                return [name, retries];
            }
        }
        const d = contractDiff(v1, contractSnapshot(Api.prototype, 'call'));
        expect(d.verdict).toBe('breaking');
        const w = at(d, 'params[1]').witness!.args!;
        expect(throws(() => (v1 as (...a: unknown[]) => unknown)(...w))).toBe(false);
        expect(throws(() => (new Api().call as (...a: unknown[]) => unknown)(...w))).toBe(true);
    });

    it('a rest parameter leaves the arity unknown: a later position may receive any value', () => {
        const v1 = contract({params: [S.Str()]}, (a: string, ...rest: unknown[]) => [a, rest]);
        const snap = contractSnapshot(v1);
        expect(snap.arity).toBeNull();
        expect(stored(snap)).toEqual(snap);
        const v2 = contract({params: [S.Str(), optNonNeg]}, (a: string, ...rest: unknown[]) => [a, rest]);
        const d = contractDiff(v1, v2);
        expect(d.verdict).not.toBe('compatible');
        expect(contractDiff(stored(snap), v2)).toEqual(d);
        const w = at(d, 'params[1]').witness!.args!;
        expect(throws(() => (v1 as (...a: unknown[]) => unknown)(...w))).toBe(false);
        expect(throws(() => (v2 as (...a: unknown[]) => unknown)(...w))).toBe(true);
    });

    it('a ContractSpec alone has no arity: a new optional parameter past its checks is not compatible', () => {
        const d = contractDiff({params: [S.Str()]}, contract({params: [S.Str(), optNonNeg]}, id));
        expect(at(d, 'params[1]').verdict).not.toBe('compatible');
        expect(stored(contractSnapshot({params: [S.Str()]})).arity).toBeNull();
    });

    it('the source scan: defaults with brackets, strings, templates and regexes; rest and arguments are unknown', () => {
        const arity = (f: Function) => DecoratorFactory.getDeclaredArity(f);
        expect(arity(() => 0)).toBe(0);
        expect(arity((a: unknown) => a)).toBe(1);
        expect(
            arity(function (a: unknown, b = 1) {
                return [a, b];
            }),
        ).toBe(2);
        expect(arity((a: unknown, b = () => 1, c?: unknown) => [a, b, c])).toBe(3);
        expect(arity((a = [1, 2], b = {x: ')'}, c = `,${'('}`, d = /[,)]/) => [a, b, c, d])).toBe(4);
        expect(arity((a: unknown, b = 'x,)', /* c, d */ e?: unknown) => [a, b, e])).toBe(3);
        expect(arity((a: unknown, ...rest: unknown[]) => [a, rest])).toBeNull();
        expect(
            arity(function (a: unknown) {
                // eslint-disable-next-line prefer-rest-params
                return [a, arguments];
            }),
        ).toBeNull();
        expect(arity(((a: unknown, b: unknown) => [a, b]).bind(null))).toBeNull();
        expect(arity(Math.max)).toBeNull();
        class K {
            m(a: unknown, b = 2) {
                return [a, b];
            }
            async n(a: unknown) {
                return a;
            }
        }
        expect(arity(K.prototype.m)).toBe(2);
        expect(arity(K.prototype.n)).toBe(1);
    });

    describe('a `/` is read only where its reading is certain; otherwise the arity is unknown (RE-REVIEW-040 F2)', () => {
        // Built from source text, so the scan sees exactly this source (no compiler in between).
        const fromSource = (src: string) => new Function(`return (${src});`)() as Function;
        const arity = (src: string) => DecoratorFactory.getDeclaredArity(fromSource(src));

        it.each([
            ["(a, b = typeof /'/, c, d = /'/) => 0", 4],
            ["(a, b = a in /'/, c, d = /'/) => 0", 4],
            ["(a, b = void /'/, c, d = /'/) => 0", 4],
            ['(a, b = a instanceof /,/, c) => 0', 3],
            ['(a, b = new /,/.constructor, c) => 0', 3],
            ['(a, b = a / 2, c = a / 3, d) => 0', 4],
            ['(a, b = 4 / 2, c = 1 / 2, d) => 0', 4],
            ['(a, b = 1e3/2/1, c) => 0', 3],
            ['(a, b = x[0] / 2, c) => 0', 3],
            ['(a, b = 2 /1/ 1, c) => 0', 3],
            ['(a, b = a /=/ 1/, c) => 0', 3],
            ['(a, b = x.return /2/ 1, c) => 0', 3],
            ['(a, b = x. return /2/ 1, c) => 0', 3],
            ['(a, b = "x"/2, c) => 0', 3],
            ['(a, b = 1 + +/,/.source.length, c) => 0', 3],
            ['(a, b = [...a, /,/], c) => 0', 3],
        ])('exact: %s', (src, expected) => {
            expect(arity(src)).toBe(expected);
        });

        it.each([
            '(a, b = a++ / 2, c = a / 3, d) => 0',
            '(a, b = a-- / 2, c = a / 3, d) => 0',
            '(a, b = a.x++ / 2, c = 1 / 3, d) => 0',
            '(a, b = ++/,/.lastIndex, c, d) => 0',
            '(a, b = {}/2, c = 1/ 3, d) => 0',
            '(a, b = (1) / 2, c = 1 / 3, d) => 0',
            '(a, b = await / 2, c = 1 / 3, d) => 0',
            'function f(a, b = arguments[2]) {}',
        ])('unknown: %s', src => {
            expect(arity(src)).toBeNull();
        });

        // A word the ASCII word rule cannot read whole (RE-REVIEW-2-040 F2): each of these once read as ending in
        // a keyword (`in`, `return`, ...), took the `/` for a regex and swallowed parameters.
        it.each([
            'function (a = Δin / 2, b, c = 1 / 2) {}',
            'function (a = éreturn / 2, b, c = 1 / 2) {}',
            `function (a = x${String.fromCharCode(0x200c)}in / 2, b, c = 1 / 2) {}`, // a zero-width non-joiner
            'function (a = \\u{e9}in / 2, b, c = 1 / 2) {}',
            'function (a = \\u00e9in / 2, b, c = 1 / 2) {}',
            'function (a = Δdo / 2, b, c = 1 / 2) {}',
            'function (a = Δnew / 2, b, c = 1 / 2) {}',
            'function (a = πcase / 2, b, c = 1 / 2) {}',
            '{m(a = Δin / 2, b, c = 1 / 2) {}}.m',
            ...[
                'typeof',
                'in',
                'do',
                'new',
                'return',
                'delete',
                'case',
                'else',
                'void',
                'throw',
                'instanceof',
            ].map(k => `class { #${k} = 4; m(a = this.#${k} / 2, b, c = 1 / 2) { return a; } }.prototype.m`),
            'function (a) { return \\u0061rguments[1]; }',
            'function (a) { return eval("argu" + "ments")[1]; }',
        ])('unknown: %s', src => {
            expect(arity(src)).toBeNull();
        });

        it.each([
            ['function (a = "Δin" / 2, b, c = 1 / 2) {}', 3],
            ['function (a = `Δin` / 2, b, c = /Δ,/) {}', 3],
            ['function (a /* Δin */, b, c = 1 / 2) {}', 3],
        ])('exact, non-ASCII inside a literal or comment: %s', (src, expected) => {
            expect(arity(src)).toBe(expected);
        });

        it('an old function the scan cannot count is never read as passing fewer arguments', () => {
            const oldFn = fromSource('function (a, b = a++ / 2, c = a / 3, d) { return d; }');
            expect(oldFn.length).toBe(1);
            const before = contract({params: [N.Finite()]}, oldFn as (a: number) => unknown);
            const after = contract(
                {params: [N.Finite(), null, null, optNonNeg]},
                oldFn as (a: number) => unknown,
            );
            const d = contractDiff(before, after);
            expect(d.verdict).not.toBe('compatible');
            expect(throws(() => (before as (...a: unknown[]) => unknown)(1, 1, 1, -5))).toBe(false);
            expect(throws(() => (after as (...a: unknown[]) => unknown)(1, 1, 1, -5))).toBe(true);
        });
    });
});

describe("the new version's arity never narrows what old callers pass (RE-REVIEW-040 F1)", () => {
    const call = (f: unknown, args: ReadonlyArray<unknown>) => (f as (...a: unknown[]) => unknown)(...args);
    const accepts = (f: unknown, args: ReadonlyArray<unknown>) => {
        try {
            call(f, args);
            return true;
        } catch {
            return false;
        }
    };
    const abs2 = (a: number, b: number) => Math.abs(a) + Math.abs(b);

    it('a dropped parameter still reaches the new body from an old caller: a dropped returns breaks', () => {
        const old = contract({params: [N.Finite(), N.Finite()], returns: N.GreaterThanEqual(0)}, abs2);
        const next = contract({params: [N.Finite()]}, (a: number) => a);
        // A real old call the new body breaks the old guarantee on.
        expect(call(old, [-1, 2])).toBe(3);
        expect(call(next, [-1, 2])).toBe(-1);
        const d = contractDiff(old, next);
        expect(d.verdict).toBe('breaking');
        const p = at(d, 'returns');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
        const w = p.witness!;
        expect(w.args).toHaveLength(2);
        expect(accepts(old, w.args!)).toBe(true);
        expect(accepts(next, w.args!)).toBe(true);
        expect(N.GreaterThanEqual(0).predicate(w.result)).toBe(false);
        // Kept, the guarantee is still compatible.
        const kept = contract({params: [N.Finite()], returns: N.GreaterThanEqual(0)}, (a: number) =>
            Math.abs(a),
        );
        expect(at(contractDiff(old, kept), 'returns').verdict).toBe('compatible');
    });

    it('an ensures clause on the dropped argument breaks, with a witness both wrappers accept', () => {
        const old = contract(
            {params: [N.Finite(), N.Finite()], ensures: [R.GreaterThanEqual(R.Result(), R.Arg(1))]},
            (a: number, b: number) => a + Math.abs(b),
        );
        const next = contract({params: [N.Finite()]}, (a: number) => a);
        const p = at(contractDiff(old, next), 'ensures[0]');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
        const w = p.witness!;
        expect(w.args).toHaveLength(2);
        expect(accepts(old, w.args!)).toBe(true);
        expect(accepts(next, w.args!)).toBe(true);
    });

    it('a decorated method that drops a parameter', () => {
        @Contract()
        class V1 {
            @Returns(N.GreaterThanEqual(0))
            run(@GreaterThanEqual(-100) a: number, @GreaterThanEqual(-100) b: number) {
                return abs2(a, b);
            }
        }
        @Contract()
        class V2 {
            run(@GreaterThanEqual(-100) a: number) {
                return a;
            }
        }
        const d = contractDiff(contractSnapshot(V1.prototype, 'run'), contractSnapshot(V2.prototype, 'run'));
        const p = at(d, 'returns');
        expect(p.verdict).toBe('breaking');
        expect(p.witness!.args).toHaveLength(2);
        expect(accepts(new V1().run.bind(new V1()), p.witness!.args!)).toBe(true);
        expect(accepts(new V2().run.bind(new V2()), p.witness!.args!)).toBe(true);
    });

    it('an old rest parameter checked past the new arity', () => {
        const old = contract(
            {params: [N.Finite(), N.Finite()], returns: N.GreaterThanEqual(0)},
            (a: number, ...rest: number[]) => Math.abs(a) + Math.abs(rest[0]),
        );
        expect(contractSnapshot(old).arity).toBeNull();
        const next = contract({params: [N.Finite()]}, (a: number) => a);
        const p = at(contractDiff(old, next), 'returns');
        expect(p.verdict).toBe('breaking');
        expect(accepts(old, p.witness!.args!)).toBe(true);
        expect(accepts(next, p.witness!.args!)).toBe(true);
    });
});

describe('a position the old contract reads is one old callers pass (RE-REVIEW-2-040 F1)', () => {
    beforeAll(() => setContractDiagnosticsEnabled(false));
    afterAll(() => setContractDiagnosticsEnabled(true));
    const accepts = (f: unknown, args: ReadonlyArray<unknown>) => {
        try {
            (f as (...a: unknown[]) => unknown)(...args);
            return true;
        } catch {
            return false;
        }
    };
    // Absent or negative: a new optional parameter that refuses what the old contract required there.
    const optNegative = defineConstraint<Record<string, never>>({
        kind: 'generic',
        constraint: 'test.optNegative',
        derive: () => (v: unknown) => v === undefined || (typeof v === 'number' && v < 0),
        describe: () => 'absent or < 0',
    })({});
    const expectBreaking = (d: ContractDiff, position: string, oldCall: unknown, newCall: unknown) => {
        const p = at(d, position);
        expect(p.verdict).toBe('breaking');
        expect(accepts(oldCall, p.witness!.args!)).toBe(true);
        expect(accepts(newCall, p.witness!.args!)).toBe(false);
    };

    it('a requires clause reading past the declared arity: a new check there breaks, stored snapshot too', () => {
        const old = contract({requires: [R.GreaterThan(R.Arg(1), 0)]}, (a: number) => a);
        expect(contractSnapshot(old).arity).toBe(1);
        expect(accepts(old, [1, 5])).toBe(true);
        const next = contract({params: [null, N.LessThan(0)]}, (a: number, b: number) => [a, b]);
        const d = contractDiff(old, next);
        expectBreaking(d, 'params[1]', old, next);
        expect(contractDiff(stored(contractSnapshot(old)), next).verdict).toBe('breaking');
        const optional = contract({params: [null, optNegative]}, (a: number, b?: number) => [a, b]);
        expectBreaking(contractDiff(old, optional), 'params[1]', old, optional);
    });

    it('the reading is through nested clauses (Any, Not, Implies)', () => {
        const nested = [
            R.Any(R.GreaterThan(R.Arg(2), 0), R.LessThan(R.Arg(0), -1000)),
            R.Not(R.LessThanEqual(R.Arg(2), 0)),
            R.Implies(R.GreaterThan(R.Arg(0), -1), R.GreaterThan(R.Arg(2), 0)),
        ];
        for (const clause of nested) {
            const old = contract({requires: [clause]}, (a: number) => a);
            const next = contract({params: [null, null, optNegative]}, (a: number) => a);
            expect(contractDiff(old, next).verdict).not.toBe('compatible');
            expect(contractDiff(stored(contractSnapshot(old)), next).verdict).not.toBe('compatible');
        }
    });

    it('a decorated method whose requires reads a position it does not declare', () => {
        @Contract()
        class V1 {
            @Requires(R.GreaterThan(R.Arg(1), 0))
            run(a: number) {
                return a;
            }
        }
        @Contract()
        class V2 {
            @Requires(R.GreaterThan(R.Arg(1), 100))
            run(a: number) {
                return a;
            }
        }
        const d = contractDiff(contractSnapshot(V1.prototype, 'run'), contractSnapshot(V2.prototype, 'run'));
        expectBreaking(d, 'requires[0]', new V1().run.bind(new V1()), new V2().run.bind(new V2()));
    });

    it('an output guarantee for calls that read past the arity is not vacuous', () => {
        const old = contract(
            {requires: [R.GreaterThan(R.Arg(1), 0)], returns: N.GreaterThan(0)},
            (_a: unknown) => 1,
        );
        const next = contract(
            {requires: [R.GreaterThan(R.Arg(1), 0)], returns: N.LessThan(0)},
            (_a: unknown) => -1,
        );
        const p = at(contractDiff(old, next), 'returns');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
        expect(accepts(old, p.witness!.args!)).toBe(true);
        expect(accepts(next, p.witness!.args!)).toBe(true);
    });

    it('a closure clause may read any position: a new optional check past the arity is not compatible', () => {
        @Contract()
        class Old {
            @Requires((_a: number, b: number) => b > 0)
            run(a: number) {
                return a;
            }
        }
        @Contract()
        class New {
            run(a: number, @Optional() @GreaterThanEqual(10) b?: number) {
                return [a, b];
            }
        }
        const snap = contractSnapshot(Old.prototype, 'run');
        const d = contractDiff(snap, contractSnapshot(New.prototype, 'run'));
        expectBreaking(d, 'params[1]', new Old().run.bind(new Old()), new New().run.bind(new New()));
        expect(contractDiff(stored(snap), contractSnapshot(New.prototype, 'run')).verdict).not.toBe(
            'compatible',
        );
    });

    it("a consumer's relation reads the whole {args} record: its reads are not bounded", () => {
        const secondPositive = defineConstraint<Record<string, never>>({
            kind: 'generic',
            constraint: 'test.secondPositive',
            derive: () => (b: unknown) => {
                const x = (b as {args: unknown[]}).args[1];
                return typeof x === 'number' && x > 0;
            },
            describe: () => 'args[1] > 0',
        })({});
        const old = contract({requires: [{relation: secondPositive}]}, (a: number) => a);
        const next = contract({params: [null, optNegative]}, (a: number) => a);
        expect(contractDiff(old, next).verdict).not.toBe('compatible');
        expect(contractDiff(stored(contractSnapshot(old)), next).verdict).not.toBe('compatible');
    });

    it('a new optional parameter at a position the old contract does not read stays compatible', () => {
        @Contract()
        class One {
            @Requires(R.GreaterThan(R.Arg(0), 0))
            @Returns(N.GreaterThan(0))
            run(n: number) {
                return n;
            }
        }
        @Contract()
        class Two {
            @Requires(R.GreaterThan(R.Arg(0), 0))
            @Returns(N.GreaterThan(0))
            run(n: number, @Optional() @NotEmpty() tag?: string) {
                return n + (tag ?? '').length;
            }
        }
        const d = contractDiff(
            contractSnapshot(One.prototype, 'run'),
            contractSnapshot(Two.prototype, 'run'),
        );
        expect(d.verdict).toBe('compatible');
    });
});

describe('decorated methods (the registry)', () => {
    // One class here is left uninstalled on purpose; its missing-@Contract() warning is expected.
    beforeAll(() => setContractDiagnosticsEnabled(false));
    afterAll(() => setContractDiagnosticsEnabled(true));

    it('reads parameters, optionality, clauses and returns from the registry as in force', () => {
        @Contract()
        class V1 {
            @Returns(N.Integer())
            @Requires(R.LessThan(R.Arg(0), 100))
            run(@GreaterThanEqual(0) n: number, @Optional() @NotEmpty() tag?: string) {
                return n + (tag ? 1 : 0);
            }
        }
        const snap = contractSnapshot(V1.prototype, 'run');
        expect(snap.arity).toBe(2);
        expect(snap.params[1]).toMatchObject({optional: true});
        expect(snap.requires[0]).toMatchObject({relation: {constraint: 'relation.compare'}});
        expect(snap.returns).toEqual([N.Integer().toJSON()]);

        @Contract()
        class V2 {
            @Returns(N.Integer())
            run(@GreaterThanEqual(0) n: number, @NotEmpty() tag: string) {
                return n + tag.length;
            }
        }
        const d = contractDiff(snap, contractSnapshot(V2.prototype, 'run'));
        expect(at(d, 'params[1]').witness).toEqual({args: [0]});
        expect(contractDiff(contractSnapshot(V2.prototype, 'run'), snap).verdict).toBe('breaking'); // requires added
    });

    it('a new optional parameter is compatible: an old caller leaves it absent', () => {
        @Contract()
        class One {
            run(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        @Contract()
        class Two {
            run(@GreaterThanEqual(0) n: number, @Optional() @NotEmpty() tag?: string) {
                return n + (tag ?? '').length;
            }
        }
        const d = contractDiff(
            contractSnapshot(One.prototype, 'run'),
            contractSnapshot(Two.prototype, 'run'),
        );
        expect(at(d, 'params[1]').verdict).toBe('compatible');
    });

    it('a default parameter is optional once installed, and unknown before', () => {
        @Contract()
        class Defaulted {
            run(@GreaterThanEqual(1000) timeoutMs = 30_000) {
                return timeoutMs;
            }
        }
        @Contract()
        class Required {
            run(@GreaterThanEqual(1000) timeoutMs: number) {
                return timeoutMs;
            }
        }
        expect(contractSnapshot(Defaulted.prototype, 'run').params[0]).toMatchObject({optional: true});
        expect(contractSnapshot(Required.prototype, 'run').params[0]).not.toHaveProperty('optional');
        const d = contractDiff(
            contractSnapshot(Defaulted.prototype, 'run'),
            contractSnapshot(Required.prototype, 'run'),
        );
        expect(at(d, 'params[0]').witness).toEqual({args: []});

        class NotInstalled {
            run(@GreaterThanEqual(1000) timeoutMs = 30_000) {
                return timeoutMs;
            }
        }
        expect(contractSnapshot(NotInstalled.prototype, 'run').params[0]).toMatchObject({
            optional: 'unknown',
        });
    });

    it('a hand-written parameter check is counted and never proved', () => {
        const Custom = () => ParameterDecoratorFactory.CreateSimpleDecorator(() => undefined);
        @Contract()
        class WithClosure {
            run(@Custom() @GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        const snap = contractSnapshot(WithClosure.prototype, 'run');
        expect(snap.params[0]).toMatchObject({closures: 1});
        expect(at(contractDiff(snap, snap), 'params[0]').verdict).toBe('unknown');
    });

    it('a new @EnabledWhen guard is unknown; ensures and closures from the registry are read', () => {
        @Contract()
        class Guarded {
            balance = 0;
            @EnabledWhen((self: Guarded) => self.balance > 0)
            @Ensures((r: number) => r >= 0)
            take(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        const snap = contractSnapshot(Guarded.prototype, 'take');
        expect(snap.enabledWhen).toBe(1);
        expect(snap.ensures[0]).toEqual({closure: true});
        expect(at(contractDiff(snap, snap), 'enabledWhen').verdict).toBe('unknown');
    });

    it('throws for a key with no method and no contract', () => {
        class Empty {}
        expect(() => contractSnapshot(Empty.prototype, 'missing')).toThrow(TypeError);
    });
});

describe('single descriptors, and the overall verdict', () => {
    it('compares a descriptor as an input by default, and as an output on request', () => {
        expect(contractDiff(N.Between(0, 10), N.Between(0, 5))).toMatchObject({
            verdict: 'breaking',
            positions: [{position: 'value', direction: 'narrowed-input', witness: {value: 10}}],
        });
        expect(contractDiff(N.Between(0, 10), N.Between(0, 5), {as: 'output'}).verdict).toBe('compatible');
        expect(contractDiff(N.Between(0, 5), N.Between(0, 10), {as: 'output'}).positions[0]).toMatchObject({
            direction: 'widened-output',
        });
        expect(contractDiff(N.Integer().toJSON() as never, [N.Finite()]).verdict).toBe('compatible');
    });

    it('refuses a descriptor diffed against a contract', () => {
        expect(() => contractDiff(N.Integer(), contract({}, id))).toThrow(TypeError);
    });

    it('breaking wins over unknown, and unknown over compatible', () => {
        const old = contract({params: [N.Between(0, 10), N.Finite()]}, id);
        const mixed = contract({params: [N.Between(0, 5), N.Finite()], requires: [() => true]}, id);
        const d = contractDiff(old, mixed);
        expect(d.positions.map(p => p.verdict).sort()).toEqual(['breaking', 'compatible', 'unknown']);
        expect(d.verdict).toBe('breaking');
        const unknownOnly = contractDiff(
            old,
            contract({params: [N.Between(0, 10), N.Finite()], requires: [() => true]}, id),
        );
        expect(unknownOnly.verdict).toBe('unknown');
    });
});
