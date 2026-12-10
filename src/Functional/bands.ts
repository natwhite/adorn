/**
 * The band evaluator (DEC-169): one function per band of a `contract()` call, given the band's clauses and the values it
 * judges, returning the band's outcome as the run recorder is told it and the failures behind it.
 *
 * ## Why one module
 *
 * `contract()` judges a call's bands in the process that runs the code; the out-of-process verifier (Adorn DEC-168,
 * Hence DEC-469) judges them again from a record, in a process the code never touched. If the two computed a verdict
 * by different code they would drift, and a drift is a false fault or a false agreement. So both call these functions:
 * the enforcing wrapper hands them the arguments and result it holds, the verifier hands them freshly decoded copies
 * of the recorded ones (`adorn/record` `createVerifier`). The oracles inside are the ones every path already shares:
 * `Verify.check` for a descriptor, `evaluatePreconditions` and `evaluatePostconditions` for the clauses, `permits` for
 * a use (DEC-006: one classifier, so two consumers never disagree).
 *
 * Nothing here does I/O, reads a setting, emits, routes through the violation policy or keeps state: a band's outcome
 * is a function of its clauses and its values. A clause the consumer wrote (a closure) is run, which is the one thing
 * here that is not a function of data; the verifier's soundness for such a clause is conditional on it reading only its
 * parameters (`pure-clauses`, DEC-140).
 */

import {Verify, violationFromCheck} from '../Validation/Verify';
import type {CheckFailure} from '../Validation/Verify';
import {evaluatePreconditions, type PreconditionResult} from '../Core/Preconditions';
import {evaluatePostconditions, type PostconditionResult} from '../Core/Postconditions';
import {clauseIdentity} from '../Core/relations';
import type {Precondition, Postcondition} from '../Core/ContractRegistry';
import {RETURN_INDEX, type ViolationFacts} from '../Core/Observation';
import type {BandOutcome} from '../Core/callRecorder';
import {ExtraArgs, passedCount, signatureFacts, signatureMessage} from '../Core/signature';
import {
    effectFacts,
    effectMessage,
    permits,
    type EffectUse,
    type EffectViolation,
    type NormalEffect,
} from '../Core/effects';
import type {Slot, VerdictFailure} from './contract';

/**
 * Value-free facts for a `requires`/`ensures` failure: the relation's identity for a reified clause (DEC-098), the
 * `_OTHER` sentinel for a closure, which has no descriptor. A clause is not about one argument, so `parameterIndex` is
 * `RETURN_INDEX` on both bands, as the decorator weave reports it (DEC-111).
 */
export function clauseViolation(
    clause: Precondition | Postcondition,
    blame: 'caller' | 'callee',
): ViolationFacts {
    return {
        ...clauseIdentity(clause),
        parameterIndex: RETURN_INDEX,
        trust: 'guard',
        blame,
    };
}

/** The message a failed or throwing clause is reported with. */
export const closureMessage = (
    band: 'Precondition' | 'Postcondition',
    description: string | undefined,
    error: unknown,
): string => {
    const tail = description ? ` (${description})` : '';
    if (error !== undefined)
        return `${band} threw${tail}: ${String((error as {message?: unknown})?.message ?? error)}`;
    return `${band} not met${tail}`;
};

// ---------------------------------------------------------------------------
// The failure builders, shared by the enforcing path, `contract.checked` and the verifier, so a failure's facts,
// message, band, index and id are the same whichever of them found it.
// ---------------------------------------------------------------------------

export const paramFailure = (index: number, r: CheckFailure, name: string | undefined): VerdictFailure => ({
    band: 'params',
    index,
    // `parameterName` is the slot's declared name (DEC-123), absent when the slot states none.
    facts: violationFromCheck(r, {index, blame: 'caller', ...(name !== undefined ? {parameter: name} : {})}),
    message: r.message,
});

/** A call past the signature (DEC-115): the params band, at the first position past it, blaming the caller. */
export const signatureFailure = (max: number, received: number, name: string): VerdictFailure => ({
    band: 'params',
    index: max,
    facts: {...signatureFacts(max), trust: 'guard', blame: 'caller'},
    message: signatureMessage(name, max, received),
});

export const requiresFailure = (index: number, failed: Precondition, error: unknown): VerdictFailure => ({
    band: 'requires',
    index,
    ...(failed.id !== undefined ? {id: failed.id} : {}),
    facts: clauseViolation(failed, 'caller'),
    message: closureMessage('Precondition', failed.description, error),
});

/** An effects violation (DEC-139): the use's position in the call's violations, blamed on the callee. */
export const effectsFailure = (
    index: number,
    v: EffectViolation,
    declared: ReadonlyArray<NormalEffect>,
    site: string,
): VerdictFailure => ({
    band: 'effects',
    index,
    facts: effectFacts(v, declared),
    message: effectMessage(v, declared, site),
});

export const returnsFailure = (r: CheckFailure): VerdictFailure => ({
    band: 'returns',
    index: RETURN_INDEX,
    facts: violationFromCheck(r, {parameter: 'return', index: RETURN_INDEX, blame: 'callee'}),
    message: r.message,
});

export const ensuresFailure = (index: number, failed: Postcondition, error: unknown): VerdictFailure => ({
    band: 'ensures',
    index,
    ...(failed.id !== undefined ? {id: failed.id} : {}),
    facts: clauseViolation(failed, 'callee'),
    message: closureMessage('Postcondition', failed.description, error),
});

/**
 * The params band against one call's arguments: each slot's stack, left to right, an optional slot skipped for an
 * absent (`undefined`) argument (the rule `@Optional()` applies). `onFailure` is called for each failing position
 * with its first failing descriptor; it returns `false` to stop.
 */
export function checkSlots(
    slots: ReadonlyArray<Slot>,
    args: ReadonlyArray<unknown>,
    onFailure: (index: number, r: CheckFailure) => boolean,
): void {
    for (let i = 0; i < slots.length; i++) {
        const {stack, optional, name} = slots[i];
        if (optional && args[i] === undefined) continue;
        for (const descriptor of stack) {
            // The message labels the position by its declared name, else `arg{i}` (DEC-123).
            const r = Verify.check(descriptor, name ?? `arg${i}`, args[i]);
            if (!r.ok) {
                if (!onFailure(i, r)) return;
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// The band judges: a band's outcome, as the run recorder is told it, from its clauses and its values.
// ---------------------------------------------------------------------------

/** A band's outcome and the failures behind it, in the order they were found. */
export interface BandJudgement {
    readonly outcome: BandOutcome;
    /** Every failure found: one per failing position for `params`, at most one for every other band. */
    readonly failures: ReadonlyArray<VerdictFailure>;
}

const judged = (
    band: BandOutcome['band'],
    clauses: number,
    failures: ReadonlyArray<VerdictFailure>,
    extra: {readonly uses?: number} = {},
): BandJudgement => ({
    outcome: {
        band,
        clauses,
        held: failures.length === 0,
        ...extra,
        ...(failures.length ? {failed: failures[0].facts} : {}),
    },
    failures,
});

/** The params band (DEC-118): every slot checked; the outcome's `failed` is the first failing position's. */
export function judgeParams(slots: ReadonlyArray<Slot>, args: ReadonlyArray<unknown>): BandJudgement {
    const failures: VerdictFailure[] = [];
    checkSlots(slots, args, (i, r) => {
        failures.push(paramFailure(i, r, slots[i].name));
        return true;
    });
    return judged('params', slots.length, failures);
}

/**
 * The signature band (DEC-115): no argument past the signature. `undefined` when the signature allows extra arguments,
 * where there is no band to judge.
 */
export function judgeSignature(
    signature: {readonly max: number; readonly extraArgs: ExtraArgs},
    args: ReadonlyArray<unknown>,
    name: string,
): BandJudgement | undefined {
    if (signature.extraArgs !== 'refuse') return undefined;
    const passed = passedCount(args);
    return judged(
        'signature',
        1,
        passed > signature.max ? [signatureFailure(signature.max, passed, name)] : [],
    );
}

/** The requires band: the preconditions in order, the first failure wins, as `evaluatePreconditions` decides. */
export function judgeRequires(
    pres: ReadonlyArray<Precondition>,
    args: ReadonlyArray<unknown>,
): BandJudgement & {readonly result: PreconditionResult} {
    const result = evaluatePreconditions(pres, args);
    const failures = result.ok
        ? []
        : [requiresFailure(pres.indexOf(result.failed), result.failed, result.error)];
    return {...judged('requires', pres.length, failures), result};
}

/** The returns band: each return descriptor in turn (reified band first, DEC-033), stopping at the first failure. */
export function judgeReturns(returns: ReadonlyArray<ConstraintLike>, result: unknown): BandJudgement {
    for (const descriptor of returns) {
        const r = Verify.check(descriptor, 'return', result);
        if (!r.ok) return judged('returns', returns.length, [returnsFailure(r)]);
    }
    return judged('returns', returns.length, []);
}

/** A descriptor as `Verify.check` takes it. */
type ConstraintLike = Parameters<typeof Verify.check>[0];

/** The ensures band: the postconditions in order with their entry-captured `olds`, the first failure wins. */
export function judgeEnsures(
    posts: ReadonlyArray<Postcondition>,
    result: unknown,
    args: ReadonlyArray<unknown>,
    olds: ReadonlyArray<unknown> | undefined,
): BandJudgement & {readonly result: PostconditionResult} {
    const outcome = evaluatePostconditions(posts, result, args, olds);
    const failures = outcome.ok
        ? []
        : [ensuresFailure(posts.indexOf(outcome.failed), outcome.failed, outcome.error)];
    return {...judged('ensures', posts.length, failures), result: outcome};
}

/**
 * The effects band (DEC-139) from a call's uses and the violations found among them: `uses` is how many uses were
 * checked, `violations` the frame's (or the verifier's) in the order they happened.
 */
export function judgeEffects(
    declared: ReadonlyArray<NormalEffect>,
    uses: number,
    violations: ReadonlyArray<EffectViolation>,
    site: string,
): BandJudgement {
    return judged(
        'effects',
        declared.length,
        violations.map((v, i) => effectsFailure(i, v, declared, site)),
        {uses},
    );
}

/** Whether the declared set permits one use: the frame's own rule, `permits` (DEC-139). */
export function usePermitted(declared: ReadonlyArray<NormalEffect>, use: EffectUse): boolean {
    return permits(declared, use);
}
