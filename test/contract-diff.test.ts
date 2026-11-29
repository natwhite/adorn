/**
 * `contractDiff` and `contractSnapshot` (DEC-113): breaking-change detection between two versions of a contract.
 *
 * Input positions (`params[i]`, `requires[j]` of the new version) break when they refuse a call the old version
 * accepts; output positions (`returns`, `ensures[j]` of the old version) break when the new version no longer
 * guarantees them. Every `breaking` carries a witness that the real checks were run on; closures and `Old(...)`
 * clauses are never proved; a stored JSON snapshot diffs like the live one, except that its closures can no
 * longer be run.
 */

/* eslint-disable adorn/justify-opt-out, adorn/contract-spec-shape, adorn/installer-present, adorn/optional-matches-ts, adorn/relation-in-signature -- the diff cases build opted-out, mismatched and uninstalled versions on purpose, to diff them */
import 'reflect-metadata';
import {
    Contract,
    contract,
    defineConstraint,
    Defined as DefinedParam,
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
import {Defined} from '../src/Contracts/value';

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

    it('a new required parameter breaks (an old caller does not pass it); a new optional one does not', () => {
        const added = contractDiff(
            v1,
            contract({params: [N.Between(0, 10), S.Str()]}, (x: number, s: string) => s),
        );
        expect(at(added, 'params[1]')).toMatchObject({verdict: 'breaking', direction: 'narrowed-input'});
        expect(at(added, 'params[1]').witness!.args).toHaveLength(1);
        expect(
            contractDiff(
                v1,
                contract(
                    {params: [N.Between(0, 10), {descriptor: Defined(), optional: true}]},
                    (x: number, s?: string) => s,
                ),
            ).verdict,
        ).toBe('compatible');
    });

    it('a parameter past the old signature reads as absent; an untyped one inside it reads as anything', () => {
        // The old signature has two parameters and checks one: an old caller may pass anything second.
        const twoArgs = contract({params: [N.Between(0, 10), Defined()]}, (x: number, y: unknown) => [x, y]);
        const next = contract({params: [N.Between(0, 10), NullableContracts.Nullable(S.Str())]}, id);
        const w = at(contractDiff(twoArgs, next), 'params[1]').witness!.args!;
        expect(w).toHaveLength(2);
        expect(NullableContracts.Nullable(S.Str()).predicate(w[1])).toBe(false);
        // One parameter: the second is absent from every old call.
        const absent = at(contractDiff(v1, next), 'params[1]');
        expect(absent.verdict).toBe('breaking');
        expect(absent.witness!.args).toHaveLength(1);
    });

    it('removing a constraint is compatible; removing a parameter breaks at the new signature', () => {
        const pair = contract({params: [N.Integer(), S.Str()]}, (a: number, b: string) => [a, b]);
        expect(contractDiff(pair, contract({params: [N.Integer(), Defined()]}, id)).verdict).toBe(
            'compatible',
        );
        const d = contractDiff(pair, contract({params: [N.Integer()]}, id));
        expect(at(d, 'signature')).toMatchObject({
            verdict: 'breaking',
            direction: 'narrowed-input',
            index: 1,
        });
        expect(at(d, 'signature').witness!.args).toHaveLength(2);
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
        const base = {
            format: 'adorn.contract/1',
            arity: 0,
            extraArgs: 'refuse',
            params: [],
            requires: [],
            ensures: [],
        };
        expect(() => contractSnapshot({...base, arity: -1})).toThrow(/arity/);
        expect(() => contractSnapshot({...base, arity: null})).toThrow(/arity/);
        expect(() => contractSnapshot({...base, extraArgs: undefined})).toThrow(/extraArgs/);
        expect(() => contractSnapshot({...base, params: [null]})).toThrow(/params past arity/);
        expect(() => contractSnapshot({...base, requires: [{nope: 1}]})).toThrow(/requires\[0\]/);
    });

    it('reads a ContractSpec exactly as contract() reads it: the spec states the whole signature', () => {
        const spec = {params: [N.Integer()], requires: [R.LessThan(R.Arg(0), 5)]};
        expect(contractSnapshot(spec)).toEqual(contractSnapshot(contract(spec, (x: number) => x)));
    });
});

describe('the signature (DEC-115): what an old caller passes is what the old enforcement let through', () => {
    beforeAll(() => setContractDiagnosticsEnabled(false));
    afterAll(() => setContractDiagnosticsEnabled(true));
    const call = (f: unknown, args: ReadonlyArray<unknown>) => (f as (...a: unknown[]) => unknown)(...args);
    const accepts = (f: unknown, args: ReadonlyArray<unknown>) => {
        try {
            call(f, args);
            return true;
        } catch {
            return false;
        }
    };
    const method = (C: new () => object, key: string) => {
        const self = new C() as Record<string, (...a: unknown[]) => unknown>;
        return (...args: unknown[]) => self[key](...args);
    };
    /** `breaking` at `position`, with a witness the old version accepts and the new one refuses. */
    const expectNarrowed = (d: ContractDiff, position: string, oldCall: unknown, newCall: unknown) => {
        const p = at(d, position);
        expect(p).toMatchObject({verdict: 'breaking', direction: 'narrowed-input'});
        expect(accepts(oldCall, p.witness!.args!)).toBe(true);
        expect(accepts(newCall, p.witness!.args!)).toBe(false);
    };
    // Absent or a non-negative number: a new optional parameter that still refuses some present values.
    const optNonNeg = defineConstraint<Record<string, never>>({
        kind: 'generic',
        constraint: 'test.optNonNeg',
        derive: () => (v: unknown) => v === undefined || (typeof v === 'number' && v >= 0),
        describe: () => 'absent or >= 0',
    })({});
    // Absent or negative.
    const optNegative = defineConstraint<Record<string, never>>({
        kind: 'generic',
        constraint: 'test.optNegative',
        derive: () => (v: unknown) => v === undefined || (typeof v === 'number' && v < 0),
        describe: () => 'absent or < 0',
    })({});

    it('a snapshot records the signature and its mode, and they round-trip', () => {
        const exact = contractSnapshot(
            contract({params: [S.Str(), Defined()]}, (a: string, b: unknown) => [a, b]),
        );
        expect(exact).toMatchObject({arity: 2, extraArgs: 'refuse'});
        const open = contractSnapshot(contract({params: [S.Str()], extraArgs: 'allow'}, (a: string) => a));
        expect(open).toMatchObject({arity: 1, extraArgs: 'allow'});
        expect(stored(open)).toEqual(open);
        expect(contractSnapshot({params: [S.Str()]})).toMatchObject({arity: 1, extraArgs: 'refuse'});
    });

    it('a default parameter the old contract does not type was refused, so a new optional check there is compatible', () => {
        // REVIEW-040 F1, r1: the old function has a default the scan once had to count.
        const v1 = contract({params: [S.Str()]}, (a: string, b: number = 1) => [a, b]);
        const v2 = contract({params: [S.Str(), optNonNeg]}, (a: string, b: number = 1) => [a, b]);
        expect(accepts(v1, ['x', -3])).toBe(false); // the distinguishing call never reached the old body
        expect(contractDiff(v1, v2).verdict).toBe('compatible');
        // Opted out, the old version let ('x', -3) through: breaking.
        const open = contract({params: [S.Str()], extraArgs: 'allow'}, (a: string, b: number = 1) => [a, b]);
        expectNarrowed(contractDiff(open, v2), 'params[1]', open, v2);
        expect(contractDiff(stored(contractSnapshot(open)), v2).verdict).toBe('breaking');
    });

    it('a contract() function against a decorated method that now checks the default (r7)', () => {
        @Contract()
        class Api {
            call(@NotEmpty() name: string, @Optional() @GreaterThanEqual(0) retries: number = 3) {
                return [name, retries];
            }
        }
        const next = contractSnapshot(Api.prototype, 'call');
        expect(next).toMatchObject({arity: 2, extraArgs: 'refuse'});
        const v1 = contract({params: [S.NotEmpty()]}, (name: string, retries: number = 3) => [name, retries]);
        expect(accepts(v1, ['x', -1])).toBe(false);
        expect(contractDiff(v1, next).verdict).toBe('compatible');
        const open = contract({params: [S.NotEmpty()], extraArgs: 'allow'}, (name: string) => name);
        expectNarrowed(contractDiff(open, next), 'params[1]', open, method(Api, 'call'));
    });

    it('a rest parameter needs the opt-out to receive more; then a later position may hold anything', () => {
        const exact = contract({params: [S.Str()]}, (a: string, ...rest: unknown[]) => [a, rest]);
        expect(accepts(exact, ['x', 1])).toBe(false);
        const v2 = contract({params: [S.Str(), optNonNeg]}, (a: string, ...rest: unknown[]) => [a, rest]);
        expect(contractDiff(exact, v2).verdict).toBe('compatible');
        const open = contract({params: [S.Str()], extraArgs: 'allow'}, (a: string, ...rest: unknown[]) => [
            a,
            rest,
        ]);
        expectNarrowed(contractDiff(open, v2), 'params[1]', open, v2);
    });

    it('dropping a parameter breaks at the new signature: an old caller still passes it', () => {
        const pair = contract({params: [N.Integer(), S.Str()]}, (a: number, b: string) => [a, b]);
        const one = contract({params: [N.Integer()]}, (a: number) => a);
        const d = contractDiff(pair, one);
        expectNarrowed(d, 'signature', pair, one);
        expect(at(d, 'signature')).toMatchObject({band: 'signature', index: 1});
        // A new version that opts out still accepts the old call.
        const open = contract({params: [N.Integer()], extraArgs: 'allow'}, (a: number) => a);
        expect(contractDiff(pair, open).verdict).toBe('compatible');
    });

    it('a dropped parameter that reaches the new body breaks the old guarantee (RE-REVIEW-040 F1)', () => {
        const abs2 = (a: number, b: number) => Math.abs(a) + Math.abs(b);
        const old = contract({params: [N.Finite(), N.Finite()], returns: N.GreaterThanEqual(0)}, abs2);
        // Refusing the old call, the new version is breaking at its signature; no old call reaches its body.
        const exact = contractDiff(
            old,
            contract({params: [N.Finite()]}, (a: number) => a),
        );
        expect(at(exact, 'signature').verdict).toBe('breaking');
        expect(at(exact, 'returns').verdict).toBe('compatible');
        // Accepting it, the new body runs on (-1, 2) and returns -1.
        const next = contract({params: [N.Finite()], extraArgs: 'allow'}, (a: number) => a);
        const p = at(contractDiff(old, next), 'returns');
        expect(p).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
        expect(p.witness!.args).toHaveLength(2);
        expect(accepts(old, p.witness!.args!)).toBe(true);
        expect(accepts(next, p.witness!.args!)).toBe(true);
        expect(N.GreaterThanEqual(0).predicate(p.witness!.result)).toBe(false);
        // Through an ensures clause on the dropped argument, too.
        const e1 = contract(
            {params: [N.Finite(), N.Finite()], ensures: [R.GreaterThanEqual(R.Result(), R.Arg(1))]},
            (a: number, b: number) => a + Math.abs(b),
        );
        const q = at(contractDiff(e1, next), 'ensures[0]');
        expect(q.verdict).toBe('breaking');
        expect(accepts(e1, q.witness!.args!)).toBe(true);
        expect(accepts(next, q.witness!.args!)).toBe(true);
    });

    it('a decorated method that drops a parameter', () => {
        @Contract()
        class V1 {
            @Returns(N.GreaterThanEqual(0))
            run(@GreaterThanEqual(-100) a: number, @GreaterThanEqual(-100) b: number) {
                return Math.abs(a) + Math.abs(b);
            }
        }
        @Contract()
        class V2 {
            run(@GreaterThanEqual(-100) a: number) {
                return a;
            }
        }
        @Contract({extraArgs: 'allow'})
        class V2Open {
            run(@GreaterThanEqual(-100) a: number) {
                return a;
            }
        }
        const before = contractSnapshot(V1.prototype, 'run');
        expectNarrowed(
            contractDiff(before, contractSnapshot(V2.prototype, 'run')),
            'signature',
            method(V1, 'run'),
            method(V2, 'run'),
        );
        expect(contractSnapshot(V2Open.prototype, 'run')).toMatchObject({arity: 1, extraArgs: 'allow'});
        const p = at(contractDiff(before, contractSnapshot(V2Open.prototype, 'run')), 'returns');
        expect(p.verdict).toBe('breaking');
        expect(accepts(method(V1, 'run'), p.witness!.args!)).toBe(true);
        expect(accepts(method(V2Open, 'run'), p.witness!.args!)).toBe(true);
    });

    it('an old version that allowed extra arguments, against one that refuses them, breaks at the signature', () => {
        const open = contract({params: [N.Integer()], extraArgs: 'allow'}, (a: number) => a);
        const exact = contract({params: [N.Integer()]}, (a: number) => a);
        expectNarrowed(contractDiff(open, exact), 'signature', open, exact);
        expect(contractDiff(exact, open).verdict).toBe('compatible');
    });

    it('an opted-out old version may pass an argument past every position it reads or names', () => {
        // Each old position the diff examines reads only undefined, yet the old version accepts a later argument.
        const onlyAbsent = defineConstraint<Record<string, never>>({
            kind: 'generic',
            constraint: 'test.onlyAbsent',
            derive: () => (v: unknown) => v === undefined,
            describe: () => 'absent',
        })({});
        const exact = contract({params: [N.Integer()]}, (a: number) => a);
        const typed = contract({params: [N.Integer(), onlyAbsent], extraArgs: 'allow'}, (a: number) => a);
        expectNarrowed(contractDiff(typed, exact), 'signature', typed, exact);
        const named = contract(
            {params: [N.Integer()], requires: [R.Satisfies(R.Arg(1), onlyAbsent)], extraArgs: 'allow'},
            (a: number) => a,
        );
        expectNarrowed(contractDiff(named, exact), 'signature', named, exact);
    });

    it('adding a typed optional parameter to an exact signature is compatible', () => {
        const v1 = contract({params: [N.Integer()]}, (a: number) => a);
        const v2 = contract({params: [N.Integer(), optNonNeg]}, (a: number, b?: number) => [a, b]);
        expect(contractDiff(v1, v2).verdict).toBe('compatible');
        @Contract()
        class One {
            @Requires(R.GreaterThan(R.Arg(0), 0))
            @Returns(N.GreaterThan(0))
            run(@DefinedParam() n: number) {
                return n;
            }
        }
        @Contract()
        class Two {
            @Requires(R.GreaterThan(R.Arg(0), 0))
            @Returns(N.GreaterThan(0))
            run(@DefinedParam() n: number, @Optional() @NotEmpty() tag?: string) {
                return n + (tag ?? '').length;
            }
        }
        expect(
            contractDiff(contractSnapshot(One.prototype, 'run'), contractSnapshot(Two.prototype, 'run'))
                .verdict,
        ).toBe('compatible');
    });

    describe('a clause that reads past the old signature (RE-REVIEW-2-040 F1)', () => {
        // Such a contract() is refused at declaration since DEC-118 (FINAL-REVIEW-B F4b); a stored snapshot of the
        // exact form (one taken before, or written by hand) is still read soundly.
        const exactly = (s: ContractSnapshot): ContractSnapshot => ({...stored(s), extraArgs: 'refuse'});

        it('a requires clause: under the exact default no old call passes that position; opted out, one does', () => {
            expect(() =>
                contract({params: [Defined()], requires: [R.GreaterThan(R.Arg(1), 0)]}, (a: number) => a),
            ).toThrow(/requires\[0\] reads Arg\(1\), but the signature has 1 parameter/);
            const open = contract(
                {params: [Defined()], requires: [R.GreaterThan(R.Arg(1), 0)], extraArgs: 'allow'},
                (a: number) => a,
            );
            const old = exactly(contractSnapshot(open));
            const next = contract({params: [Defined(), N.LessThan(0)]}, (a: number, b: number) => [a, b]);
            // The exact old contract accepted no call at all: (1, 5) failed its signature, (1) its requires.
            expect(contractDiff(old, next).verdict).toBe('compatible');
            expectNarrowed(contractDiff(open, next), 'params[1]', open, next);
            expect(contractDiff(stored(contractSnapshot(open)), next).verdict).toBe('breaking');
        });

        it('through nested clauses (Any, Not, Implies), opted out', () => {
            for (const clause of [
                R.Any(R.GreaterThan(R.Arg(2), 0), R.LessThan(R.Arg(0), -1000)),
                R.Not(R.LessThanEqual(R.Arg(2), 0)),
                R.Implies(R.GreaterThan(R.Arg(0), -1), R.GreaterThan(R.Arg(2), 0)),
            ]) {
                expect(() => contract({params: [Defined()], requires: [clause]}, (a: number) => a)).toThrow(
                    /reads Arg\(2\)/,
                );
                const open = contract(
                    {params: [Defined()], requires: [clause], extraArgs: 'allow'},
                    (a: number) => a,
                );
                const exact = exactly(contractSnapshot(open));
                const next = contract(
                    {
                        params: [
                            {descriptor: Defined(), optional: true},
                            {descriptor: Defined(), optional: true},
                            {descriptor: optNegative, optional: true},
                        ],
                    },
                    (a: number) => a,
                );
                expect(contractDiff(exact, next).verdict).toBe('compatible');
                expect(contractDiff(open, next).verdict).not.toBe('compatible');
                expect(contractDiff(stored(contractSnapshot(open)), next).verdict).not.toBe('compatible');
            }
        });

        it('a decorated method whose requires reads a position it does not declare (rr2-r2 A)', () => {
            // Under the exact default such a clause is refused at install (DEC-119, the twin of DEC-118 F4b): the
            // argument it reads is undefined in every call the method accepts.
            expect(() => {
                @Contract()
                class V1 {
                    @Requires(R.GreaterThan(R.Arg(1), 0))
                    run(@DefinedParam() a: number) {
                        return a;
                    }
                }
                return V1;
            }).toThrow(/reads Arg\(1\)/);
            @Contract()
            class V2 {
                @Requires(R.GreaterThan(R.Arg(1), 100))
                run(@DefinedParam() a: number, @DefinedParam() b: number) {
                    return a + b;
                }
            }
            @Contract({extraArgs: 'allow'})
            class V1Open {
                @Requires(R.GreaterThan(R.Arg(1), 0))
                run(@DefinedParam() a: number) {
                    return a;
                }
            }
            const next = contractSnapshot(V2.prototype, 'run');
            expectNarrowed(
                contractDiff(contractSnapshot(V1Open.prototype, 'run'), next),
                'requires[0]',
                method(V1Open, 'run'),
                method(V2, 'run'),
            );
        });

        it('an output guarantee for calls that pass more is not vacuous when the old version allowed them', () => {
            const old = contract(
                {
                    params: [Defined()],
                    requires: [R.GreaterThan(R.Arg(1), 0)],
                    returns: N.GreaterThan(0),
                    extraArgs: 'allow',
                },
                (_a: unknown) => 1,
            );
            const next = contract(
                {
                    params: [Defined()],
                    requires: [R.GreaterThan(R.Arg(1), 0)],
                    returns: N.LessThan(0),
                    extraArgs: 'allow',
                },
                (_a: unknown) => -1,
            );
            const p = at(contractDiff(old, next), 'returns');
            expect(p).toMatchObject({verdict: 'breaking', direction: 'widened-output'});
            expect(accepts(old, p.witness!.args!)).toBe(true);
            expect(accepts(next, p.witness!.args!)).toBe(true);
        });

        it('a closure clause (rr2-r4) and a consumer relation over {args}', () => {
            @Contract()
            class Old {
                @Requires((_a: number, b: number) => b > 0)
                run(@DefinedParam() a: number) {
                    return a;
                }
            }
            @Contract({extraArgs: 'allow'})
            class OldOpen {
                @Requires((_a: number, b: number) => b > 0)
                run(@DefinedParam() a: number) {
                    return a;
                }
            }
            @Contract()
            class New {
                run(@DefinedParam() a: number, @Optional() @GreaterThanEqual(10) b?: number) {
                    return [a, b];
                }
            }
            const next = contractSnapshot(New.prototype, 'run');
            expect(accepts(method(Old, 'run'), [1, 5])).toBe(false);
            expect(contractDiff(contractSnapshot(Old.prototype, 'run'), next).verdict).toBe('compatible');
            expectNarrowed(
                contractDiff(contractSnapshot(OldOpen.prototype, 'run'), next),
                'params[1]',
                method(OldOpen, 'run'),
                method(New, 'run'),
            );
            expect(contractDiff(stored(contractSnapshot(OldOpen.prototype, 'run')), next).verdict).not.toBe(
                'compatible',
            );

            const secondPositive = defineConstraint<Record<string, never>>({
                kind: 'generic',
                constraint: 'test.secondPositive',
                derive: () => (b: unknown) => {
                    const x = (b as {args: unknown[]}).args[1];
                    return typeof x === 'number' && x > 0;
                },
                describe: () => 'args[1] > 0',
            })({});
            const after = contract({params: [Defined(), optNegative]}, (a: number) => a);
            const exact = contract(
                {params: [Defined()], requires: [{relation: secondPositive}]},
                (a: number) => a,
            );
            expect(contractDiff(exact, after).verdict).toBe('compatible');
            const open = contract(
                {params: [Defined()], requires: [{relation: secondPositive}], extraArgs: 'allow'},
                (a: number) => a,
            );
            expect(contractDiff(open, after).verdict).not.toBe('compatible');
        });
    });

    it('an @EnabledWhen guard and a subclass override never widen the old signature (RE-REVIEW-3-040)', () => {
        @Contract()
        class Guarded {
            @EnabledWhen((_self: unknown, _a: unknown, b: unknown) => b === 'ok')
            run(@DefinedParam() a: unknown) {
                return a;
            }
        }
        const Finite = () => ParameterDecoratorFactory.CreateConstraintDecorator(N.Finite());
        @Contract()
        class Next {
            run(@DefinedParam() a: unknown, @Optional() @Finite() b?: number) {
                return [a, b];
            }
        }
        expect(accepts(method(Guarded, 'run'), [1, 'ok'])).toBe(false);
        expect(
            contractDiff(contractSnapshot(Guarded.prototype, 'run'), contractSnapshot(Next.prototype, 'run'))
                .verdict,
        ).toBe('compatible');

        class Base {
            run(a: unknown, b: unknown) {
                return [a, b];
            }
        }
        @Contract()
        class Sub extends Base {
            run(@GreaterThanEqual(0) a: number) {
                return [a];
            }
        }
        expect(contractSnapshot(Sub.prototype, 'run')).toMatchObject({arity: 1, extraArgs: 'refuse'});
        expect(accepts(method(Sub, 'run'), [1, 'x'])).toBe(false);
    });

    it('a bare consumer descriptor in requires is read as Satisfies(Arg(0), d) only on a one-parameter exact signature (rr3-r2 A)', () => {
        const thirdOk = defineConstraint<Record<string, never>>({
            kind: 'generic',
            constraint: 'test.thirdOk',
            derive: () =>
                ((...xs: unknown[]) => xs[0] !== undefined && xs[2] === 'ok') as (v: unknown) => boolean,
            describe: () => 'third is ok',
        })({});
        const one = contractSnapshot(contract({params: [Defined()], requires: [thirdOk]}, (a: unknown) => a));
        expect(one.requires[0]).toMatchObject({relation: {constraint: 'relation.satisfies'}});
        const three = contract(
            {params: [Defined(), Defined(), Defined()], requires: [thirdOk]},
            (a: unknown) => a,
        );
        expect(stored(contractSnapshot(three)).requires[0]).toEqual({closure: true});
        const next = contract({params: [thirdOk, Defined(), Defined()]}, (a: unknown) => a);
        expect(accepts(three, [1, 0, 'ok'])).toBe(true);
        expect(accepts(next, [1, 0, 'ok'])).toBe(false);
        expect(contractDiff(three, next).verdict).not.toBe('compatible');
    });

    it('a method that was never installed enforces nothing: its extraArgs is unknown, read as any value', () => {
        class NotInstalled {
            run(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        const snap = contractSnapshot(NotInstalled.prototype, 'run');
        expect(snap).toMatchObject({arity: 1, extraArgs: 'unknown'});
        const next = contract({params: [N.GreaterThanEqual(0), optNonNeg]}, (n: number) => n);
        expect(contractDiff(snap, next).verdict).not.toBe('compatible');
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
        expect(() => contractDiff(N.Integer(), contract({params: [Defined()]}, id))).toThrow(TypeError);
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
