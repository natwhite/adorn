/**
 * fragmentImplies (DEC-112) held against the predicates. `implies` must hold on every value of a pool built to
 * reach the rules' edges; a `does-not-imply` witness must be accepted by the producer stack and refused by the
 * consumer stack; each descriptor's JSON round trip must accept the same pool values.
 *
 * - `implies-stacks`: random stacks including `Defined()`/`Func()`, nested in Nullable/ArrayOf/Dictionary/Fields,
 *   read live or as JSON, and a consumer-defined rule (from the 0.4.0 review's `f2a-impl`).
 * - `implies-fields`: every pair of a fixed set of `Fields`/`@Shape` descriptors (both modes, optional keys,
 *   nesting, prototype key names); exhaustive, so the seed does not change it (from `fa-fields-brute`).
 */
import 'reflect-metadata';
import {__decorate} from 'tslib';
import {
    ArrayContracts as A,
    BooleanContracts as B,
    CreateFieldDecorator,
    EnumContracts as E,
    NullableContracts as Nu,
    NumberContracts as N,
    ObjectContracts as O,
    Optional,
    StringContracts as S,
    ValueContracts as V,
} from '../../index';
import {fragmentImplies} from '../../introspection';
import {constraintFromJSON, defineConstraint} from '../../src/Core/Descriptor';
import {lcg, RunConfig, RunResult, show, tally} from './common';

const truthy = defineConstraint<Record<string, never>>({
    kind: 'generic',
    constraint: 'soundness.truthy',
    derive: () => (v: unknown) => !!v,
    describe: () => 'truthy',
    schema: () => ({}),
});
const fnVal = () => 1;
class K {}
const sym = Symbol('s');
const leaves = (): any[] => [
    V.Defined(),
    V.Func(),
    N.GreaterThanEqual(0),
    N.Integer(),
    S.Str(),
    B.Bool(),
    E.OneOf([1, 'a', null as any]),
    E.Const(0),
    truthy({}),
];
const atoms: unknown[] = [
    undefined,
    null,
    0,
    1,
    -1,
    0.5,
    NaN,
    'a',
    '',
    true,
    false,
    fnVal,
    K,
    sym,
    BigInt(10),
    new Date(0),
    {},
    [],
];
const POOL: unknown[] = [...atoms];
for (const x of atoms)
    POOL.push([x], {a: x}, {a: x, b: x}, {b: x}, {a: x, c: 1}, {a: [x]}, [x, 1], {a: {a: x}});
POOL.push({a: undefined}, {a: 1, b: undefined}, Object.create(null), [[fnVal]], {a: fnVal, b: fnVal});

const accepts = (stack: ReadonlyArray<any>, v: unknown) =>
    stack.every(d => {
        try {
            return d.predicate(v) === true;
        } catch {
            return false;
        }
    });
const json = (stack: ReadonlyArray<any>) => JSON.stringify(stack.map(d => d.toJSON()));

export function runStacks(cfg: RunConfig): RunResult {
    const t = tally([
        'pairs',
        'implies',
        'doesNotImply',
        'unknown',
        'falseImplies',
        'badWitness',
        'jsonDrift',
        'threw',
    ]);
    const fails: string[] = [];
    const rnd = lcg(cfg.seed);
    const pick = <T>(xs: ReadonlyArray<T>): T => xs[Math.floor(rnd() * xs.length)];
    const desc = (depth: number): any => {
        const r = rnd();
        if (depth <= 0 || r < 0.45) return pick(leaves());
        if (r < 0.6) return Nu.Nullable(desc(depth - 1));
        if (r < 0.72) return A.ArrayOf(desc(depth - 1));
        if (r < 0.8) return O.Dictionary(desc(depth - 1));
        const f: any = {a: rnd() < 0.5 ? desc(depth - 1) : {descriptor: desc(depth - 1), optional: true}};
        if (rnd() < 0.5) f.b = {descriptor: desc(depth - 1), optional: rnd() < 0.5};
        return O.Fields(f, rnd() < 0.5 ? {extra: 'allow'} : undefined);
    };
    const stack = () => (rnd() < 0.75 ? [desc(2)] : [desc(2), desc(1)]);
    for (let k = 0; k < cfg.runs; k++) {
        const a = stack();
        const b = stack();
        t.pairs++;
        for (const d of [...a, ...b]) {
            if (d.constraint === 'soundness.truthy') continue; // a local rule: not in the registry a rehydration reads
            try {
                const back = constraintFromJSON(JSON.parse(JSON.stringify(d.toJSON())));
                const drift = POOL.find(v => accepts([d], v) !== accepts([back], v));
                if (drift !== undefined) {
                    t.jsonDrift++;
                    fails.push(`JSON DRIFT on ${show(drift)}: ${JSON.stringify(d.toJSON())}`);
                }
            } catch (e) {
                t.jsonDrift++;
                fails.push(`JSON REHYDRATION THREW ${String(e)}: ${JSON.stringify(d.toJSON())}`);
            }
        }
        let answer: any;
        try {
            answer = fragmentImplies(
                rnd() < 0.5 ? a : a.map(d => d.toJSON()),
                rnd() < 0.5 ? b : b.map(d => d.toJSON()),
            );
        } catch (e) {
            t.threw++;
            fails.push(`IMPLIES THREW ${String(e)} a=${json(a)} b=${json(b)}`);
            continue;
        }
        if (answer.verdict === 'implies') {
            t.implies++;
            const i = POOL.findIndex(v => accepts(a, v) && !accepts(b, v));
            if (i >= 0) {
                t.falseImplies++;
                fails.push(`FALSE IMPLIES on ${show(POOL[i])} a=${json(a)} b=${json(b)}`);
            }
        } else if (answer.verdict === 'does-not-imply') {
            t.doesNotImply++;
            if (!(accepts(a, answer.witness) && !accepts(b, answer.witness))) {
                t.badWitness++;
                fails.push(`BAD WITNESS ${show(answer.witness)} a=${json(a)} b=${json(b)}`);
            }
        } else {
            t.unknown++;
        }
    }
    return {counts: t, failures: fails};
}

export function runFields(_cfg: RunConfig): RunResult {
    const t = tally(['pairs', 'implies', 'doesNotImply', 'unknown', 'falseImplies', 'badWitness']);
    const fails: string[] = [];
    const keys = ['v', 'constructor', 'toString'];
    const leaf = [N.GreaterThanEqual(0), N.Integer(), N.LessThan(2), Nu.Nullable(N.Integer())];
    const descs: any[] = [];
    for (const k of keys) {
        for (const d of leaf) {
            for (const opt of [false, true]) {
                for (const open of [false, true]) {
                    const field = opt ? {descriptor: d, optional: true} : d;
                    const options = open ? ({extra: 'allow'} as const) : undefined;
                    descs.push(O.Fields({[k]: field}, options));
                    descs.push(O.Fields({[k]: field, w: {descriptor: N.Integer(), optional: true}}, options));
                }
            }
        }
    }
    for (const open of [false, true]) {
        for (const inner of [false, true]) {
            descs.push(
                O.Fields(
                    {v: O.Fields({x: N.Integer()}, inner ? {extra: 'allow'} : undefined)},
                    open ? {extra: 'allow'} : undefined,
                ),
            );
        }
    }
    const Sh = new Function('return class {}')();
    __decorate([CreateFieldDecorator(N.Integer())], Sh.prototype, 'v', undefined);
    __decorate([CreateFieldDecorator(N.Integer()), Optional()], Sh.prototype, 'w', undefined);
    descs.push(O.Shape(Sh), O.Shape(Sh, {extra: 'allow'}));

    const items = [undefined, null, -1, 0, 0.5, 1, 2, 'a', {x: 1}, {x: 1, y: 2}, {}];
    const vals: unknown[] = [undefined, null, 1, [], {}];
    for (const a of items) for (const k of ['v', 'constructor', 'toString', 'w', 'z']) vals.push({[k]: a});
    for (const a of items) {
        for (const b of items) vals.push({v: a, w: b}, {constructor: a, w: b}, {v: a, z: b});
    }
    vals.push(
        Object.create({v: 1}),
        JSON.parse('{"__proto__": 1, "v": 1}'),
        Object.assign(Object.create(null), {v: 1}),
        new Date(),
        {v: 1, w: undefined, z: undefined},
    );
    for (const a of descs) {
        for (const b of descs) {
            t.pairs++;
            const r: any = fragmentImplies(a, b);
            if (r.verdict === 'implies') {
                t.implies++;
                const i = vals.findIndex(x => a.predicate(x) && !b.predicate(x));
                if (i >= 0) {
                    t.falseImplies++;
                    fails.push(
                        `FALSE IMPLIES ${JSON.stringify(a.toJSON())} => ${JSON.stringify(b.toJSON())} on ${show(vals[i])}`,
                    );
                }
            } else if (r.verdict === 'does-not-imply') {
                t.doesNotImply++;
                if (!(a.predicate(r.witness) && !b.predicate(r.witness))) {
                    t.badWitness++;
                    fails.push(
                        `BAD WITNESS ${show(r.witness)} ${JSON.stringify(a.toJSON())} => ${JSON.stringify(b.toJSON())}`,
                    );
                }
            } else {
                t.unknown++;
            }
        }
    }
    return {counts: t, failures: fails};
}
