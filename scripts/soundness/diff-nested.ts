/**
 * contractDiff over `contract()` functions that are flat or nested (`contract()` around `contract()`, up to three
 * layers), with optional slots, descriptor stacks, `Defined()`/`Func()`, exact and open signatures, requires,
 * returns and ensures. The JSON round trip re-reads both sides and must give the same verdict. From the 0.4.0
 * review's `f2a-nested-fuzz` (the RFIX4 version). A version whose sampled calls are all refused ("dead") is counted
 * and its witnesses are not checked: no sampled call reaches it, so a witness cannot be confirmed by calling it.
 */
import {
    contract,
    NullableContracts as Nu,
    NumberContracts as N,
    ObjectContracts as O,
    RelationContracts as R,
    ValueContracts as V,
} from '../../index';
import {contractSnapshot} from '../../introspection';
import {bump, lcg, ok, RunConfig, RunResult, ser, tally} from './common';
import {checkPair} from './pair';

interface Layer {
    slots: any[];
    allow: boolean;
    requires: any[];
    returns?: any;
    ensures: any[];
}
interface Version {
    layers: Layer[];
    k: number;
    defaults: number;
}

const g = globalThis as any;
const fnv = () => 1;
const NUMS = [-1, 0, 0.5, 1, 2];
const OPS = ['LessThan', 'LessThanEqual', 'GreaterThan', 'GreaterThanEqual', 'Equal', 'NotEqual'];
const VALS: unknown[] = [undefined, null, NaN, -1, 0, 0.5, 1, 2, 'a', fnv, {v: 1}, {v: -1}, {v: 1, x: 0}, {}];
const RESULTS: unknown[] = [
    undefined,
    null,
    NaN,
    -1,
    0,
    0.5,
    1,
    2,
    1e9,
    'a',
    fnv,
    {v: 1},
    {v: -1},
    {v: 0.5, x: 1},
    {},
];
const SMALL: unknown[] = [undefined, null, -1, 0, 1, fnv, {v: 1}];

function generators(rnd: () => number) {
    const pick = <T>(xs: ReadonlyArray<T>): T => xs[Math.floor(rnd() * xs.length)];
    const numD = () =>
        pick([
            () => N.GreaterThanEqual(pick(NUMS)),
            () => N.LessThan(pick(NUMS)),
            () => N.Integer(),
            () => N.Finite(),
            () => N.Between(0, 1),
        ])();
    const leaf = (): any => {
        const r = rnd();
        if (r < 0.5) return numD();
        if (r < 0.64) return V.Defined();
        if (r < 0.7) return V.Func();
        if (r < 0.82) return Nu.Nullable(numD());
        return O.Fields(
            {v: rnd() < 0.5 ? numD() : {descriptor: numD(), optional: true}},
            rnd() < 0.5 ? {extra: 'allow'} : undefined,
        );
    };
    let refs = 1;
    const argRef = () => (rnd() < 0.85 ? R.Arg(Math.floor(rnd() * refs)) : R.Arg(0, 'v'));
    const cmp = (l: unknown, r: unknown) => (R as any)[pick(OPS)](l, r);
    const reqAtom = (): any => {
        const r = rnd();
        if (r < 0.4) return R.Satisfies(argRef(), leaf());
        if (r < 0.75) return cmp(argRef(), pick(NUMS));
        return cmp(argRef(), argRef());
    };
    const ensAtom = (): any => {
        const r = rnd();
        if (r < 0.4) return R.Satisfies(R.Result(), leaf());
        if (r < 0.7) return cmp(R.Result(), pick(NUMS));
        if (r < 0.85) return cmp(R.Result(), argRef());
        return R.Satisfies(argRef(), leaf());
    };
    const layer = (): Layer => {
        const n = Math.floor(rnd() * 4);
        const firstOpt = rnd() < 0.5 ? Math.floor(rnd() * (n + 1)) : n;
        const slots: any[] = [];
        for (let i = 0; i < n; i++) {
            const st = rnd() < 0.8 ? leaf() : [leaf(), leaf()];
            const opt = i >= firstOpt;
            slots.push(
                !opt && !Array.isArray(st) && rnd() < 0.6
                    ? st
                    : {descriptor: st, ...(opt ? {optional: true} : {})},
            );
        }
        // Mostly clauses inside the signature; sometimes one past it (refused at declaration when exact).
        refs = Math.max(1, rnd() < 0.85 ? n : n + 1);
        const noRef = n === 0 && rnd() < 0.8;
        return {
            slots,
            allow: rnd() < 0.45,
            requires: noRef ? [] : Array.from({length: Math.floor(rnd() * 1.5)}, reqAtom),
            returns: rnd() < 0.35 ? leaf() : undefined,
            ensures: Array.from({length: Math.floor(rnd() * 2.2)}, () =>
                noRef ? R.Satisfies(R.Result(), leaf()) : ensAtom(),
            ),
        };
    };
    const version = (): Version => {
        const depth = rnd() < 0.3 ? 1 : rnd() < 0.75 ? 2 : 3;
        return {
            layers: Array.from({length: depth}, layer),
            k: Math.floor(rnd() * 3),
            defaults: Math.floor(rnd() * 2),
        };
    };
    const calls = (): unknown[][] => {
        const out: unknown[][] = [];
        const rec = (p: unknown[]) => {
            out.push(p);
            if (p.length < 3) SMALL.forEach(x => rec([...p, x]));
        };
        rec([]);
        for (let i = 0; i < 250; i++) out.push(Array.from({length: Math.floor(rnd() * 5)}, () => pick(VALS)));
        return out;
    };
    return {layer, version, calls};
}

/** layers[0] is the innermost. */
function build(v: Version, inputOnly: boolean): any {
    const names = ['a', 'b', 'c', 'd']
        .slice(0, v.k)
        .map((x, i) => (i >= v.k - v.defaults ? `${x} = 1 / 2` : x));
    let f: any = new Function(
        `return function (${names.join(', ')}) { return globalThis.__adornSoundnessResult; }`,
    )();
    for (const L of v.layers) {
        const spec: any = {
            ...(L.slots.length ? {params: L.slots} : {}),
            ...(L.allow ? {extraArgs: 'allow'} : {}),
            ...(L.requires.length ? {requires: L.requires} : {}),
            ...(!inputOnly && L.returns ? {returns: L.returns} : {}),
            ...(!inputOnly && L.ensures.length ? {ensures: L.ensures} : {}),
        };
        f = contract(spec, f);
    }
    return f;
}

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
    const gen = generators(rnd);
    for (let i = 0; i < cfg.runs; i++) {
        const bv = gen.version();
        const av =
            rnd() < 0.4
                ? {...bv, layers: bv.layers.map(l => (rnd() < 0.5 ? l : gen.layer()))}
                : gen.version();
        let oF: any, oI: any, nF: any, nI: any, before: any, after: any;
        try {
            oF = build(bv, false);
            oI = build(bv, true);
            nF = build(av, false);
            nI = build(av, true);
            before = contractSnapshot(oF);
            after = contractSnapshot(nF);
        } catch {
            t.buildThrew++;
            continue;
        }
        if (bv.layers.length > 1) bump(t, 'nestedOld');
        if (av.layers.length > 1) bump(t, 'nestedNew');
        const calls = gen.calls();
        g.__adornSoundnessResult = undefined;
        const dead = !calls.some(c => ok(() => oI(...c))) || !calls.some(c => ok(() => nI(...c)));
        if (dead) bump(t, 'dead');
        const sub = dead ? tally([]) : t;
        const subFails: string[] = [];
        checkPair(
            {
                before: oF,
                after: nF,
                beforeSnapshot: before,
                afterSnapshot: after,
                oldFull: oF,
                oldIn: oI,
                newFull: nF,
                newIn: nI,
                calls,
                results: RESULTS,
                setResult: r => (g.__adornSoundnessResult = r),
                roundTripBoth: true,
                describe: () =>
                    `old=${ser(bv)} new=${ser(av)} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
            },
            sub,
            subFails,
        );
        if (dead) {
            // Everything but the witness check still counts for a dead pair.
            for (const [k, n] of Object.entries(sub)) {
                if (k === 'badWitness') bump(t, 'deadWitnessUnconfirmed', n);
                else bump(t, k, n);
            }
            fails.push(...subFails.filter(f => !f.startsWith('BAD ')));
        } else {
            fails.push(...subFails);
        }
    }
    return {counts: t, failures: fails};
}
