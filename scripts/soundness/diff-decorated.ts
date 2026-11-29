/**
 * contractDiff across every way a contract is declared: `contract()` functions (real parameter lists, defaults,
 * rest), `ContractSpec`s, a forwarding `(...xs)` body, and decorated methods (instance, static, inherited under a
 * subclass `@Contract` with the other extraArgs mode, a subclass over an installed base, an override of an installed
 * base). Methods carry `@Optional`, stacked descriptors, `@EnabledWhen` guards and `CreateSimpleDecorator`
 * closures; descriptors include Nullable, exact and open `Fields`, and `@Shape`. The old side may be declared
 * `trust: 'assert'`, whose acceptance is then read in production (DEC-120). From the 0.4.0 review's `rr3-fuzz` and
 * `fa-ext` (which subsumed `rr2-fuzz`).
 */
import 'reflect-metadata';
import fc from 'fast-check';
import {__decorate, __param} from 'tslib';
import {
    Contract,
    contract,
    CreateFieldDecorator,
    Defined,
    EnabledWhen,
    Ensures,
    NullableContracts,
    NumberContracts as N,
    ObjectContracts as O,
    Optional,
    Requires,
    Returns,
} from '../../index';
import {contractSnapshot} from '../../introspection';
import {ParameterDecoratorFactory} from '../../src/Adapters/legacy/ParameterDecoratorFactory';
import {setEnforcementMode} from '../../src/Core/Configuration';
import {
    allowFor,
    candidateCalls,
    lcg,
    methodPlan,
    ok,
    padParams,
    relate,
    RunConfig,
    RunResult,
    ser,
    tally,
} from './common';
import {decoratedClauses, numericDescriptor, sometimes} from './gen';
import {checkPair} from './pair';

const numDesc = numericDescriptor([-1, 0, 0.5, 1, 2, 3]);

/** A class whose declared fields are `v` (numeric) and, optionally, an optional integer `w`. */
function shapeClass(vd: any, withW: boolean): new () => unknown {
    const C = new Function('return class { }')();
    __decorate([CreateFieldDecorator(vd)], C.prototype, 'v', undefined);
    if (withW) __decorate([CreateFieldDecorator(N.Integer()), Optional()], C.prototype, 'w', undefined);
    return C;
}
let SHAPES: Array<new () => unknown> | undefined;
const shapes = () =>
    (SHAPES ??= [
        shapeClass(N.GreaterThanEqual(0), false),
        shapeClass(N.Integer(), true),
        shapeClass(N.LessThan(2), true),
    ]);
const objDesc: fc.Arbitrary<any> = fc.oneof(
    fc.tuple(numDesc, fc.boolean(), fc.boolean(), fc.boolean()).map(([d, optW, open, optV]) =>
        O.Fields(
            {
                v: optV ? {descriptor: d, optional: true} : d,
                ...(optW ? {w: {descriptor: N.Integer(), optional: true}} : {}),
            },
            open ? {extra: 'allow'} : undefined,
        ),
    ),
    fc
        .tuple(fc.constantFrom(0, 1, 2), fc.boolean())
        .map(([i, open]) => O.Shape(shapes()[i], open ? {extra: 'allow'} : undefined)),
);
const desc: fc.Arbitrary<any> = fc.oneof(
    {weight: 3, arbitrary: numDesc},
    {weight: 1, arbitrary: numDesc.map(d => NullableContracts.Nullable(d))},
    {weight: 2, arbitrary: objDesc},
);
const {req, ens} = decoratedClauses(desc);

type Kind = 'fn' | 'spec' | 'fwd' | 'method' | 'static' | 'inh' | 'sub' | 'subov';
const METHODS: ReadonlyArray<Kind> = ['method', 'static', 'inh', 'sub', 'subov'];
const isMethod = (k: Kind) => METHODS.includes(k);

interface V {
    kind: Kind;
    arity: number | 'rest';
    defaults: boolean[];
    params: Array<any | null>;
    /** A second descriptor stacked on a method position (it may contradict the first). */
    stack2: Array<any | null>;
    optional: boolean[];
    requires: any[];
    returns: any | undefined;
    ensures: any[];
    /** `@EnabledWhen` reading args[guard] (methods). */
    guard: number | null;
    /** A `CreateSimpleDecorator` closure at the position (methods). */
    closures: boolean[];
    allow: boolean;
    /** The old side declared `trust: 'assert'` (methods). */
    assert: boolean;
    pad: number;
    baseArity: number;
    baseParam: any | null;
}

const four = (a: fc.Arbitrary<boolean>) => fc.array(a, {minLength: 4, maxLength: 4});
const version: fc.Arbitrary<V> = fc
    .tuple(
        fc.constantFrom<Kind>('fn', 'spec', 'fwd', 'method', 'static', 'inh', 'sub', 'subov'),
        fc.constantFrom<number | 'rest'>(0, 1, 2, 3, 'rest'),
    )
    .chain(([kind, arity]) => {
        const m = isMethod(kind);
        const max = arity === 'rest' || kind === 'spec' ? 3 : arity;
        return fc.record({
            kind: fc.constant(kind),
            arity: fc.constant(kind === 'spec' || kind === 'fwd' ? ('rest' as const) : arity),
            defaults: four(sometimes(0.15)),
            params: fc.array(fc.option(desc, {nil: null, freq: 3}), {maxLength: max}),
            stack2: m
                ? fc.array(fc.option(desc, {nil: null, freq: 4}), {minLength: 4, maxLength: 4})
                : fc.constant([]),
            optional: four(m ? sometimes(0.2) : fc.constant(false)),
            requires: fc.array(req, {maxLength: 2}),
            returns: fc.option(desc, {nil: undefined, freq: 2}),
            ensures: fc.array(ens, {maxLength: 2}),
            guard: m ? fc.option(fc.constantFrom(0, 1, 2, 3), {nil: null, freq: 2}) : fc.constant(null),
            closures: four(m ? sometimes(0.12) : fc.constant(false)),
            allow: fc.boolean(),
            assert: m ? sometimes(0.2) : fc.constant(false),
            pad: fc.constantFrom(0, 0, 0, 1, 2),
            baseArity:
                kind === 'sub'
                    ? fc.constantFrom(1, 2, 3, 4)
                    : kind === 'subov'
                      ? fc.constantFrom(0, 1, 2, 3)
                      : fc.constant(0),
            baseParam: kind === 'subov' ? fc.option(desc, {nil: null, freq: 2}) : fc.constant(null),
        });
    });

const g = globalThis as any;
g.__adornSoundnessResult = undefined;
const declaredArity = (v: V, ar: number | 'rest') => (ar === 'rest' ? Math.min(v.params.length, 2) : ar);
function source(v: V, head: string, arityOverride?: number): string {
    const ar = arityOverride ?? v.arity;
    const list = ['a', 'b', 'c', 'd']
        .slice(0, declaredArity(v, ar))
        .map((x, i) => (v.defaults[i] ? `${x} = 1 / 2` : x));
    if (ar === 'rest') list.push('...rest');
    return `${head}(${list.join(', ')}) { return globalThis.__adornSoundnessResult; }`;
}

function decorate(v: V, host: any, inputOnly: boolean): void {
    const decs: any[] = [];
    if (v.guard !== null) {
        const k = v.guard;
        decs.push(EnabledWhen((_s: any, ...a: any[]) => a[k] !== 'a'));
    }
    v.closures.forEach((cl, i) => {
        if (cl) {
            decs.push(
                __param(
                    i,
                    ParameterDecoratorFactory.CreateSimpleDecorator((po: any) => {
                        if (po.value === 2) throw new Error('closure');
                    }),
                ),
            );
        }
    });
    if (!inputOnly) {
        if (v.returns) decs.push(Returns(v.returns));
        v.ensures.forEach(e => decs.push(Ensures(e)));
    } else if (v.returns || v.ensures.length) {
        decs.push(Ensures(() => true)); // stay installed like the full twin
    }
    v.requires.forEach(r => decs.push(Requires(r)));
    const plan = methodPlan(v, declaredArity(v, v.arity));
    v.params.forEach((p, i) => {
        if (!p) return;
        decs.push(__param(i, ParameterDecoratorFactory.CreateConstraintDecorator(p)));
        if (v.stack2[i])
            decs.push(__param(i, ParameterDecoratorFactory.CreateConstraintDecorator(v.stack2[i])));
        if (plan.opt[i]) decs.push(__param(i, Optional()));
    });
    // DEC-119: every parameter of a contracted method is typed; an untyped one gets @Defined() (and @Optional()).
    if (decs.length || v.kind === 'subov') {
        for (let i = 0; i < plan.top; i++) {
            if (plan.fill[i])
                decs.push(__param(i, Defined()), ...(plan.opt[i] ? [__param(i, Optional())] : []));
        }
    }
    if (decs.length) __decorate(decs, host, 'run', null);
}

interface Built {
    readonly call: (...args: unknown[]) => unknown;
    readonly snapshot: () => any;
    readonly live: () => unknown;
}

function build(v: V, inputOnly: boolean, side: 'old' | 'new'): Built {
    if (isMethod(v.kind)) {
        const trust = side === 'old' && v.assert ? {trust: 'assert'} : {};
        const opts = {...(v.allow ? {extraArgs: 'allow'} : {}), ...trust} as any;
        const other = {...(!v.allow ? {extraArgs: 'allow'} : {}), ...trust} as any;
        const instance = (K: any): Built => {
            const inst = new K();
            const snap = () => contractSnapshot(K.prototype, 'run');
            return {call: (...args) => inst.run(...args), snapshot: snap, live: snap};
        };
        if (v.kind === 'static') {
            const C = new Function(`return class { static ${source(v, 'run')} }`)();
            decorate(v, C, inputOnly);
            const K = __decorate([Contract(opts)], C);
            const snap = () => contractSnapshot(K, 'run');
            return {call: (...args) => K.run(...args), snapshot: snap, live: snap};
        }
        if (v.kind === 'inh') {
            const B = new Function(`return class { ${source(v, 'run')} }`)();
            decorate(v, B.prototype, inputOnly);
            const KB = __decorate([Contract(opts)], B);
            const S = new Function('B', 'return class extends B { }')(KB);
            return instance(__decorate([Contract(other)], S));
        }
        if (v.kind === 'sub') {
            const bl = ['a', 'b', 'c', 'd'].slice(0, v.baseArity).join(', ');
            const Base = __decorate(
                [Contract()],
                new Function(`return class { run(${bl}) { return globalThis.__adornSoundnessResult; } }`)(),
            );
            const C = new Function('B', `return class extends B { ${source(v, 'run')} }`)(Base);
            decorate(v, C.prototype, inputOnly);
            return instance(__decorate([Contract(opts)], C));
        }
        if (v.kind === 'subov') {
            const B = new Function(`return class { ${source(v, 'run', v.baseArity)} }`)();
            const typed: any[] = [];
            for (let i = v.baseParam ? 1 : 0; i < v.baseArity; i++)
                typed.push(__param(i, Defined()), __param(i, Optional()));
            if (v.baseParam) {
                __decorate(
                    [__param(0, ParameterDecoratorFactory.CreateConstraintDecorator(v.baseParam)), ...typed],
                    B.prototype,
                    'run',
                    null,
                );
            } else {
                __decorate([Ensures(() => true), ...typed], B.prototype, 'run', null);
            }
            const KB = __decorate([Contract(other)], B);
            const S = new Function('B', `return class extends B { ${source(v, 'run')} }`)(KB);
            decorate(v, S.prototype, inputOnly);
            return instance(__decorate([Contract(opts)], S));
        }
        const C = new Function(`return class { ${source(v, 'run')} }`)();
        decorate(v, C.prototype, inputOnly);
        return instance(__decorate([Contract(opts)], C));
    }
    const inner =
        v.kind === 'fwd' ? new Function(`return ${source({...v, arity: 2}, 'function')}`)() : undefined;
    const fn =
        v.kind === 'spec'
            ? (..._a: unknown[]) => g.__adornSoundnessResult
            : v.kind === 'fwd'
              ? (...xs: unknown[]) => inner(...xs)
              : new Function(`return ${source(v, 'function')}`)();
    const params = padParams(v.params, Math.max(v.allow ? 0 : fn.length, v.params.length + v.pad), [
        ...v.requires,
        ...v.ensures,
    ]);
    const spec: any = {
        ...(params.length ? {params} : {}),
        ...(v.requires.length ? {requires: v.requires} : {}),
        ...(!inputOnly && v.returns ? {returns: v.returns} : {}),
        ...(!inputOnly && v.ensures.length ? {ensures: v.ensures} : {}),
        ...(v.allow ? {extraArgs: 'allow'} : {}),
    };
    const w = contract(spec, fn);
    return v.kind === 'spec'
        ? {call: w as any, snapshot: () => contractSnapshot(spec), live: () => spec}
        : {call: w as any, snapshot: () => contractSnapshot(w), live: () => w};
}

const VALS: unknown[] = [
    undefined,
    null,
    NaN,
    -1,
    0,
    0.5,
    1,
    2,
    3,
    'a',
    {v: 1},
    {v: -1},
    {v: 1, w: 2},
    {v: 1, x: 0},
    {},
    {v: 0.5, w: undefined},
];
const RESULTS: unknown[] = [
    undefined,
    null,
    NaN,
    -1,
    0,
    0.5,
    1,
    2,
    3,
    1e9,
    'a',
    {v: 1},
    {v: -1},
    {v: 1, w: 2},
    {v: 1, w: 0.5},
    {v: 1, x: 0},
    {},
];
const SMALL: unknown[] = [undefined, null, -1, 0, 1, 2, {v: 1}, {v: 1, x: 0}];

export function run(cfg: RunConfig): RunResult {
    const t = tally([
        'pairs',
        'buildThrew',
        'inChecked',
        'outChecked',
        'inFalseLive',
        'outFalseLive',
        'overallFalse',
    ]);
    const fails: string[] = [];
    const rnd = lcg(cfg.seed);
    fc.assert(
        fc.property(version, version, fc.integer({min: 0, max: 1 << 20}), (bv0, av1, bits) => {
            const av0 = relate(cfg.related, bv0 as any, av1 as any, bits) as V;
            const bv = {...bv0, allow: allowFor(cfg.mode, 'old', bv0.allow)};
            const av = {...av0, allow: allowFor(cfg.mode, 'new', av0.allow)};
            t[`old_${bv.kind}`] = (t[`old_${bv.kind}`] ?? 0) + 1;
            let oldFull: Built, oldIn: Built, newFull: Built, newIn: Built, before: any, after: any;
            try {
                oldFull = build(bv, false, 'old');
                oldIn = build(bv, true, 'old');
                newFull = build(av, false, 'new');
                newIn = build(av, true, 'new');
                before = oldFull.snapshot();
                after = newFull.snapshot();
            } catch {
                t.buildThrew++;
                return;
            }
            const oldAssert = isMethod(bv.kind) && bv.assert;
            checkPair(
                {
                    before: oldFull.live(),
                    after: newFull.live(),
                    beforeSnapshot: before,
                    afterSnapshot: after,
                    oldFull: oldFull.call,
                    oldIn: oldIn.call,
                    newFull: newFull.call,
                    newIn: newIn.call,
                    calls: candidateCalls(rnd, SMALL, VALS, cfg.maxLen, 300),
                    results: RESULTS,
                    setResult: r => (g.__adornSoundnessResult = r),
                    // An old 'assert' side accepts what production lets through (DEC-120).
                    oldAccepts: oldAssert
                        ? args => {
                              setEnforcementMode('production');
                              try {
                                  return ok(() => oldIn.call(...args));
                              } finally {
                                  setEnforcementMode('auto');
                              }
                          }
                        : undefined,
                    describe: () => ser({old: bv, new: av, before, after}),
                },
                t,
                fails,
            );
        }),
        {numRuns: cfg.runs, seed: cfg.seed},
    );
    return {counts: t, failures: fails};
}
