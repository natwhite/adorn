/**
 * The oracle every contractDiff fuzzer shares: one old/new pair, diffed live and with the old snapshot's JSON
 * round-tripped, then held against the REAL enforcing wrappers.
 *
 * - Input side: when every input position is `compatible`, every sampled call the old input-only wrapper accepts
 *   must be accepted by the new one. A refusal is a false compatible (`inFalseLive` / `inFalseJson`).
 * - Output side: when every output position is `compatible`, every (call, result) the new full wrapper accepts,
 *   on a call both input sides accept, must be accepted by the old full wrapper (`outFalseLive` / `outFalseJson`).
 * - `overallFalse` counts either of those when the overall verdict was `compatible`.
 * - A breaking position's witness is run through the wrappers: a narrowed input must pass old and fail new; a
 *   widened output must pass both input sides and the new full wrapper and fail the old one (`badWitness`).
 *
 * The input-only twin of a version is the same installation without `returns`/`ensures`, so acceptance of the
 * arguments is read without the result. The body returns whatever {@link PairInput.setResult} last set.
 */
import {contractDiff} from '../../introspection';
import {setEnforcementMode} from '../../src/Core/Configuration';
import {bump, inCompatible, ok, outCompatible, showArgs, show} from './common';

type Call = (...args: unknown[]) => unknown;

export interface PairInput {
    /** What `contractDiff` reads for each side live: a contract function, a spec, or a snapshot. */
    readonly before: unknown;
    readonly after: unknown;
    /** The old side's snapshot, for the JSON round trip and the signature size. */
    readonly beforeSnapshot: any;
    readonly afterSnapshot: any;
    readonly oldFull: Call;
    readonly oldIn: Call;
    readonly newFull: Call;
    readonly newIn: Call;
    readonly calls: ReadonlyArray<ReadonlyArray<unknown>>;
    /** Results tried for each call, besides the call's own arguments. */
    readonly results: ReadonlyArray<unknown>;
    readonly setResult: (r: unknown) => void;
    /** Whether the old input side accepts a call; defaults to running `oldIn`. */
    readonly oldAccepts?: (args: ReadonlyArray<unknown>) => boolean;
    /** The JSON round trip also re-reads the new side (the nested fuzzer's form). */
    readonly roundTripBoth?: boolean;
    /** A repro description of the pair, built only on a failure. */
    readonly describe: () => string;
}

/** Check one pair into `t`, pushing a repro line for every unsound result. Returns the live diff. */
export function checkPair(input: PairInput, t: Record<string, number>, fails: string[]): any {
    const {oldFull, oldIn, newFull, newIn, setResult} = input;
    const oldAccepts = input.oldAccepts ?? ((args: ReadonlyArray<unknown>) => ok(() => oldIn(...args)));
    let dl: any;
    let dj: any;
    try {
        dl = contractDiff(input.before as any, input.after as any);
        const after = input.roundTripBoth ? JSON.parse(JSON.stringify(input.afterSnapshot)) : input.after;
        dj = contractDiff(JSON.parse(JSON.stringify(input.beforeSnapshot)), after as any);
    } catch (e) {
        bump(t, 'threw');
        fails.push(`DIFF THREW ${String(e)} ${input.describe()}`);
        return undefined;
    }
    bump(t, 'pairs');
    for (const [d, tag] of [
        [dl, 'Live'],
        [dj, 'Json'],
    ] as const) {
        bump(t, `${d.verdict}${tag}`);
    }
    if (dl.verdict !== dj.verdict) {
        bump(t, 'jsonDisagree');
        fails.push(`JSON ROUND TRIP CHANGED THE VERDICT ${dl.verdict} -> ${dj.verdict} ${input.describe()}`);
    }

    for (const d of [dl, dj]) {
        for (const p of d.positions) {
            if (p.verdict !== 'breaking' || !p.witness) continue;
            bump(t, 'witnesses');
            const args = [...(p.witness.args ?? [])];
            // DEC-120: a trust witness holds in production, where 'assert' checks are stripped.
            setEnforcementMode(p.band === 'trust' ? 'production' : 'auto');
            try {
                if (p.direction === 'narrowed-input') {
                    if (!(ok(() => oldIn(...args)) && !ok(() => newIn(...args)))) {
                        bump(t, 'badWitness');
                        fails.push(`BAD INPUT WITNESS ${p.position} ${showArgs(args)} ${input.describe()}`);
                    }
                } else {
                    setResult(p.witness.result);
                    const good =
                        ok(() => oldIn(...args)) &&
                        ok(() => newIn(...args)) &&
                        ok(() => newFull(...args)) &&
                        !ok(() => oldFull(...args));
                    if (!good) {
                        bump(t, 'badWitness');
                        fails.push(
                            `BAD OUTPUT WITNESS ${p.position} args=${showArgs(args)} result=${show(p.witness.result)} ${input.describe()}`,
                        );
                    }
                }
            } finally {
                setEnforcementMode('auto');
            }
        }
    }

    const overall = dl.verdict === 'compatible' || dj.verdict === 'compatible';
    const sigMax = Math.max(input.beforeSnapshot.arity ?? 0, input.afterSnapshot.arity ?? 0);
    const icL = inCompatible(dl);
    const icJ = inCompatible(dj);
    if (icL) bump(t, 'inCompatLive');
    if (icJ) bump(t, 'inCompatJson');
    if (icL || icJ) {
        setResult(undefined);
        for (const args of input.calls) {
            if (!oldAccepts(args)) continue;
            bump(t, 'inChecked');
            if (args.length > sigMax) bump(t, 'inCheckedExtra');
            if (!ok(() => newIn(...args))) {
                if (icL) bump(t, 'inFalseLive');
                if (icJ) bump(t, 'inFalseJson');
                if (overall) bump(t, 'overallFalse');
                fails.push(`FALSE COMPATIBLE INPUT args=${showArgs(args)} ${input.describe()}`);
                break;
            }
        }
    }

    const ocL = outCompatible(dl);
    const ocJ = outCompatible(dj);
    if (ocL) bump(t, 'outCompatLive');
    if (ocJ) bump(t, 'outCompatJson');
    if (ocL || ocJ) {
        let bad = false;
        for (const args of input.calls) {
            if (bad) break;
            setResult(undefined);
            if (!oldAccepts(args) || !ok(() => oldIn(...args)) || !ok(() => newIn(...args))) continue;
            for (const r of [...input.results, ...args]) {
                setResult(r);
                if (!ok(() => newFull(...args))) continue;
                bump(t, 'outChecked');
                if (!ok(() => oldFull(...args))) {
                    if (ocL) bump(t, 'outFalseLive');
                    if (ocJ) bump(t, 'outFalseJson');
                    if (overall) bump(t, 'overallFalse');
                    fails.push(
                        `FALSE COMPATIBLE OUTPUT args=${showArgs(args)} result=${show(r)} ${input.describe()}`,
                    );
                    bad = true;
                    break;
                }
            }
        }
    }
    return dl;
}
