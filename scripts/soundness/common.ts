/**
 * Shared pieces of the soundness harness: run configuration, the extraArgs modes, params padding for exact
 * signatures (DEC-115/118), the decorated-method typing plan (DEC-119), the tallies and the soundness keys the
 * runner fails on. Every fuzzer is deterministic for a given configuration: fast-check is seeded, and the few
 * hand-rolled draws use {@link lcg}, seeded from the same number.
 */
import {ValueContracts} from '../../index';
import {argumentsReferenced} from '../../src/Core/relations';

/** extraArgs per side: both default, both 'allow', old 'allow' only, new 'allow' only, or each side random. */
export type Mode = 'exact' | 'allow' | 'oldallow' | 'newallow' | 'mixed';
export const MODES: ReadonlyArray<Mode> = ['exact', 'allow', 'oldallow', 'newallow', 'mixed'];

export interface RunConfig {
    readonly seed: number;
    readonly runs: number;
    readonly mode: Mode;
    /** The new version is the old one with each field independently replaced (probability 1/2): many compatible pairs. */
    readonly related: boolean;
    /** Sampled calls have up to this many arguments. */
    readonly maxLen: number;
}

/** Counters, plus the repro lines of every unsound result found. */
export interface RunResult {
    readonly counts: Record<string, number>;
    readonly failures: string[];
}

/**
 * The keys that count a soundness failure: a `compatible` verdict (overall, or every input or output position)
 * contradicted by the real enforcing wrappers, an `implies` contradicted by a value, a diff or implication call
 * that threw, or a stored-snapshot round trip that changed a verdict or a descriptor.
 */
export const UNSOUND_KEYS: ReadonlyArray<string> = [
    'falseLive',
    'falseJson',
    'inFalseLive',
    'inFalseJson',
    'outFalseLive',
    'outFalseJson',
    'overallFalse',
    'falseImplies',
    'threw',
    'jsonDisagree',
    'jsonDrift',
];

/** A breaking verdict whose witness the real wrappers (or predicates) do not bear out: reported, not unsound. */
export const WITNESS_KEYS: ReadonlyArray<string> = ['badWitness'];

export function allowFor(mode: Mode, side: 'old' | 'new', coin: boolean): boolean {
    switch (mode) {
        case 'exact':
            return false;
        case 'allow':
            return true;
        case 'oldallow':
            return side === 'old';
        case 'newallow':
            return side === 'new';
        default:
            return coin;
    }
}

/** RELATED: each field of `other` replaced by `old`'s unless bit i of `bits` is set. */
export function relate<T extends Record<string, unknown>>(
    related: boolean,
    old: T,
    other: T,
    bits: number,
): T {
    if (!related) return other;
    const out: Record<string, unknown> = {};
    Object.keys(other).forEach((k, i) => (out[k] = (bits >> i) & 1 ? other[k] : old[k]));
    return out as T;
}

/** One past the highest `Arg(k)` a set of reified clauses reads (DEC-118/119 refuse a read past an exact signature). */
export function reach(clauses: ReadonlyArray<any>): number {
    let n = 0;
    for (const c of clauses) {
        try {
            const xs = argumentsReferenced((c && c.relation) || c);
            if (xs.length) n = Math.max(n, xs[xs.length - 1] + 1);
        } catch {
            // a closure clause reads nothing adorn can see
        }
    }
    return n;
}

/**
 * `contract()` slots (DEC-118: no null slots): pad to `n` and to every argument a clause reads. An empty slot is
 * any value, `{descriptor: Defined(), optional: true}` when only empty slots follow it, else `Defined()`.
 */
export function padParams(params: ReadonlyArray<any>, n: number, clauses: ReadonlyArray<any> = []): any[] {
    const out: any[] = [...params];
    while (out.length < Math.max(n, reach(clauses))) out.push(null);
    let last = -1;
    out.forEach((p, i) => {
        if (p) last = i;
    });
    return out.map((p, i) =>
        p ? p : i > last ? {descriptor: ValueContracts.Defined(), optional: true} : ValueContracts.Defined(),
    );
}

/**
 * A decorated method (DEC-119): the positions to type, which are optional, and which get `@Defined()` because the
 * version leaves them untyped. No required position follows an optional one.
 */
export function methodPlan(v: any, declared: number): {top: number; opt: boolean[]; fill: boolean[]} {
    const closures: boolean[] = v.closures ?? [];
    const top = Math.max(
        declared,
        v.params.length,
        closures.lastIndexOf(true) + 1,
        reach([...(v.requires ?? []), ...(v.ensures ?? [])]),
    );
    let fnLen = declared;
    for (let i = 0; i < declared; i++) {
        if (v.defaults && v.defaults[i]) {
            fnLen = i;
            break;
        }
    }
    const fill: boolean[] = [];
    const want: boolean[] = [];
    for (let i = 0; i < top; i++) {
        fill[i] = !v.params[i] && !closures[i];
        want[i] = v.params[i] ? !!(v.optional && v.optional[i]) : fill[i];
    }
    const opt: boolean[] = [];
    let after = true;
    for (let i = top - 1; i >= 0; i--) {
        opt[i] = want[i] && after;
        after = after && (opt[i] || i >= fnLen);
    }
    return {top, opt, fill};
}

/** A small deterministic generator for the draws a fuzzer makes outside fast-check. */
export function lcg(seed: number): () => number {
    let state = (seed * 7919 + 17) & 0x7fffffff;
    return () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/** Whether a call returns without throwing. */
export const ok = (f: () => unknown): boolean => {
    try {
        f();
        return true;
    } catch {
        return false;
    }
};

/** The input bands of a diff, and the output bands. A trust position belongs to its side. */
const INB = new Set(['params', 'signature', 'requires', 'enabledWhen']);
const OUTB = new Set(['returns', 'ensures']);
const inBand = (p: any) => INB.has(p.band) || p.position === 'trust.input';
const outBand = (p: any) => OUTB.has(p.band) || p.position === 'trust.output';

/** Every input position of a diff is compatible. */
export const inCompatible = (d: any): boolean =>
    d.positions.filter(inBand).every((p: any) => p.verdict === 'compatible');

/** The diff has an output position, and every output position is compatible. */
export const outCompatible = (d: any): boolean => {
    const outs = d.positions.filter(outBand);
    return outs.length > 0 && outs.every((p: any) => p.verdict === 'compatible');
};

/** A fresh tally with these keys at zero. */
export function tally(keys: ReadonlyArray<string>): Record<string, number> {
    const t: Record<string, number> = {};
    for (const k of keys) t[k] = 0;
    return t;
}

/** Add one to a counter that may not exist yet. */
export const bump = (t: Record<string, number>, key: string, by = 1): void => {
    t[key] = (t[key] ?? 0) + by;
};

/** JSON of a version for a repro line: descriptors as their stored form. */
export const ser = (x: unknown): string =>
    JSON.stringify(x, (_k, v) =>
        v && typeof v === 'object' && typeof v.toJSON === 'function' && 'constraint' in v ? v.toJSON() : v,
    );

/** A value for a repro line, readable for the values the pools hold (functions, undefined, NaN). */
export const show = (v: unknown): string =>
    typeof v === 'function'
        ? 'fn'
        : v === undefined
          ? 'undefined'
          : typeof v === 'number' && !Number.isFinite(v)
            ? String(v)
            : typeof v === 'bigint'
              ? `${v}n`
              : typeof v === 'symbol'
                ? String(v)
                : JSON.stringify(v);

export const showArgs = (args: ReadonlyArray<unknown>): string => `[${args.map(show).join(', ')}]`;

/** Every candidate call of up to 3 arguments over `small`, then `extra` random calls of 0..maxLen from `pool`. */
export function candidateCalls(
    rnd: () => number,
    small: ReadonlyArray<unknown>,
    pool: ReadonlyArray<unknown>,
    maxLen: number,
    extra: number,
): unknown[][] {
    const out: unknown[][] = [];
    const rec = (prefix: unknown[]) => {
        out.push(prefix);
        if (prefix.length < 3) small.forEach(x => rec([...prefix, x]));
    };
    rec([]);
    for (let k = 0; k < extra; k++) {
        const l = Math.floor(rnd() * (maxLen + 1));
        out.push(Array.from({length: l}, () => pool[Math.floor(rnd() * pool.length)]));
    }
    return out;
}
