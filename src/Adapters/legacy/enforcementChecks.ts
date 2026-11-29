/**
 * The checks and the observation emission the method weave (`ContractInstaller.enforcementBehavior`) and the
 * construction wrapper (`ConstructionWrapper`, DEC-127) share: one evaluator per band, routed through the one
 * violation policy, so a method and a constructor report a clause alike.
 */

import {EnablednessGuard, Postcondition, Precondition} from '../../Core/ContractRegistry';
import {ConstraintDescriptor, localizeRejection, redactInputKeys} from '../../Core/Descriptor';
import {shouldDiscloseValue} from '../../Core/redaction';
import {evaluatePostconditions, postconditionMessage} from '../../Core/Postconditions';
import {clauseIdentity} from '../../Core/relations';
import {evaluatePreconditions, preconditionMessage} from '../../Core/Preconditions';
import {evaluateEnabledness, enablednessMessage} from '../../Core/Enabledness';
import {applyViolationPolicy, ContractTrust, ViolationSite} from '../../Core/Configuration';
import {
    ErrorFacts,
    Observation,
    ObservationEvent,
    ObservationSink,
    RETURN_INDEX,
    ViolationFacts,
} from '../../Core/Observation';

/**
 * The trust postconditions run under (plan A §5.2, adopted).
 *
 * A postcondition audits the method's **own output** against its **own promise** — the definitional
 * internal self-check, blaming the callee — so it defaults to `assert`: stripped in production, like a
 * C `assert`. That is the mirror of a precondition, which guards *untrusted input*, blames the caller,
 * and defaults to `guard` (survives production). The two directions of blame set the two trust
 * defaults, and both reuse the one `shouldEnforce` gate — no new machinery.
 *
 * Per-postcondition trust (plan A's `@Ensures({trust})`, e.g. opting a paranoid invariant back up to
 * `guard`) is deferred; v1 fixes postconditions at `assert`.
 */
export const POSTCONDITION_TRUST: ContractTrust = 'assert';

/**
 * Evaluate the reified `@Returns` descriptor band against one settled outcome (DEC-033) and route the
 * first failure through the same violation policy preconditions and the closure band use. Returns
 * normally when they hold OR when the policy suppresses (`'warn'`/handler), so the method's value is
 * still returned to the caller.
 *
 * Each descriptor is checked with its **own** `predicate` (DEC-010 — the same predicate parameter
 * enforcement runs and the fuzzer will call; never re-derived here), and its **own** `message` renders
 * the violation. A return carries no `@Sensitive` marking (Q-23), so disclosure follows the global
 * switch alone — `shouldDiscloseValue(false)` — and the value redacts by default (DEC-030), exactly as
 * `postconditionMessage` does for the closure band. First-failure-wins, mirroring
 * {@link evaluatePostconditions}.
 */
export function checkReturnConstraints(
    returns: ReadonlyArray<ConstraintDescriptor>,
    result: unknown,
    site: ViolationSite,
    observe?: (facts: ViolationFacts, error: unknown) => void,
): void {
    for (const descriptor of returns) {
        if (descriptor.predicate(result)) continue;

        const message = descriptor.message({
            value: result,
            paramName: 'return value',
            disclose: shouldDiscloseValue(false),
        });
        const error = new Error(message);
        // Full-fidelity facts: a `@Returns` is a reified descriptor (DEC-033), so the violation is as
        // groupable as a precondition's — the O1b payoff. Emitted before the policy, as a side-channel.
        if (observe) {
            // Where a compositional return refused, and which inner rule refused there (DEC-060, DEC-099).
            // A caller-supplied key on the path is redacted under the same switch as the value (DEC-121).
            const {path, rejectedBy, inputKeys} = localizeRejection(descriptor, result);
            observe(
                {
                    constraint: descriptor.constraint,
                    kind: descriptor.kind,
                    params: descriptor.params,
                    expectation: descriptor.describe(),
                    ...(path ? {path: redactInputKeys(path, inputKeys, shouldDiscloseValue(false))} : {}),
                    ...(path && rejectedBy ? {rejectedBy} : {}),
                    parameterName: 'return value',
                    parameterIndex: RETURN_INDEX,
                    trust: site.trust,
                    blame: site.blame,
                },
                error,
            );
        }
        applyViolationPolicy(error, site);
        return; // first-failure-wins, base-most first (getEffectiveContract().post orders it so)
    }
}

/**
 * Evaluate the `@Requires` cross-parameter preconditions against the call's arguments and route the
 * first failure through the same violation policy the reified precondition uses. Returns normally when
 * they hold OR when the policy suppresses (`'warn'`/handler), so the call still proceeds.
 *
 * Calls the exact {@link evaluatePreconditions} a fuzz driver calls to FILTER generated arguments — one
 * oracle, checked and enforced through the same function, so the fuzzer never mistakes a precondition it
 * itself violated for a method crash (no drift, DEC-006).
 */
export function checkPreconditions(
    pres: ReadonlyArray<Precondition>,
    args: ReadonlyArray<unknown>,
    site: ViolationSite,
    observe?: (facts: ViolationFacts, error: unknown) => void,
): void {
    const outcome = evaluatePreconditions(pres, args);
    if (outcome.ok || !outcome.failed) return;

    const message = preconditionMessage(site.owner, site.member, outcome.failed);
    const error = new Error(message);
    // A `@Requires` closure carries no identity or params (Q-3, SMELL-14), so it degrades to the `_OTHER`
    // fallback; a reified one (DEC-098) reports its relation's identity and params.
    if (observe) {
        observe(
            {
                ...clauseIdentity(outcome.failed),
                parameterIndex: RETURN_INDEX,
                trust: site.trust,
                blame: site.blame,
            },
            error,
        );
    }
    applyViolationPolicy(error, site);
}

/**
 * Evaluate the `@EnabledWhen` state guards against the LIVE receiver and the call's arguments, and route
 * the outcome (DEC-089). Calls the exact {@link evaluateEnabledness} the future stateful-sequence driver
 * calls to decide which commands are enabled — one oracle, checked and enforced through the same function
 * (no drift, DEC-006). Two outcomes, deliberately distinct:
 *
 * - **A guard cleanly returns `false`** → the call is legitimately *not enabled* in this state → a
 *   caller-blamed "Not enabled" error, routed through the same violation policy `@Requires` uses (so
 *   `'warn'`/handler can suppress and let the call proceed). Emits a low-fidelity `_OTHER` observation,
 *   exactly as a `@Requires`/`@Ensures` closure degrades.
 * - **A guard THROWS** → the guard itself is defective (guards must be total over reachable state, so a
 *   throw is an author bug, not the caller's fault). The original error propagates **unchanged** — not
 *   rewritten to caller-blame "not enabled", and NOT routed through the violation policy (a guard defect
 *   is not a contract violation to be suppressed). This diverges from `@Requires`, which caught-and-blamed
 *   a throwing predicate; the divergence keeps the throw-vs-false signal the driver classifies as a
 *   finding, and stops a broken guard from silently blaming callers.
 */
export function checkEnabledness(
    guards: ReadonlyArray<EnablednessGuard>,
    self: unknown,
    args: ReadonlyArray<unknown>,
    site: ViolationSite,
    observe?: (facts: ViolationFacts, error: unknown) => void,
): void {
    const outcome = evaluateEnabledness(guards, self, args);
    if (outcome.ok) return;

    if (outcome.error !== undefined) {
        // The guard threw — an author defect. Surface it as-is (a callee/author fault, like a bug in the
        // method body); do NOT rewrite blame or suppress it via the violation policy.
        throw outcome.error;
    }

    const message = enablednessMessage(site.owner, site.member, outcome.failed);
    const error = new Error(message);
    // Low-fidelity by nature: an `@EnabledWhen` closure carries no identity or params, so it degrades to
    // the `_OTHER` fallback — no `constraint` dimension. Stated, not hidden (SMELL-14, like `@Requires`).
    if (observe) {
        observe(
            {
                constraint: OTHER_CONSTRAINT,
                kind: 'generic',
                params: {},
                expectation: outcome.failed.description || '',
                parameterIndex: RETURN_INDEX,
                trust: site.trust,
                blame: site.blame,
            },
            error,
        );
    }
    applyViolationPolicy(error, site);
}

/**
 * Evaluate the postconditions against one settled outcome and route a failure through the same
 * violation policy preconditions use. Returns normally when they hold OR when the policy suppresses
 * (`'warn'`/handler), so the method's value is still returned to the caller.
 *
 * This calls the exact {@link evaluatePostconditions} the fuzz driver will call — one oracle, checked
 * and enforced through the same function (plan §8).
 */
export function checkPostconditions(
    posts: ReadonlyArray<Postcondition>,
    result: unknown,
    args: ReadonlyArray<unknown>,
    site: ViolationSite,
    observe?: (facts: ViolationFacts, error: unknown) => void,
    olds?: ReadonlyArray<unknown>,
): void {
    const outcome = evaluatePostconditions(posts, result, args, olds);
    if (outcome.ok || !outcome.failed) return;

    const message = postconditionMessage(site.owner, site.member, outcome.failed, result);
    const error = new Error(message);
    // An `@Ensures` closure carries no identity or serialisable params (Q-3, SMELL-14), so it degrades to the
    // `_OTHER` semconv fallback and `error.type` becomes `_OTHER`; a reified one (DEC-098) reports its
    // relation's identity, so `error.type` is `adorn.<constraint>`.
    if (observe) {
        observe(
            {
                ...clauseIdentity(outcome.failed),
                parameterIndex: RETURN_INDEX,
                trust: site.trust,
                blame: site.blame,
            },
            error,
        );
    }
    applyViolationPolicy(error, site);
}

// ---------------------------------------------------------------------------
// Observation emission (O1b) — strictly additive, side-channel only
// ---------------------------------------------------------------------------

/** The OpenTelemetry semconv fallback for an error/constraint with no reified identity. */
export const OTHER_CONSTRAINT = '_OTHER';

/**
 * Hand one event to the sink's `record`, guarded. A telemetry sink that throws must never become the
 * method's failure (plan §6): the throw is swallowed here, and `record` being absent is a no-op.
 */
export function recordObservation(sink: ObservationSink, event: ObservationEvent): void {
    try {
        if (sink.record) sink.record(event);
    } catch {
        // Contained: enforcement is authoritative, observation is not.
    }
}

/** Emit one value-free `{kind:'violation'}` event, deriving `error.type` from the constraint identity. */
export function emitViolation(
    sink: ObservationSink,
    observation: Observation,
    facts: ViolationFacts,
    error: unknown,
    callId: number,
): void {
    recordObservation(sink, {
        kind: 'violation',
        observation,
        callId,
        violation: facts,
        error: violationErrorFacts(error, facts.constraint),
    });
}

/**
 * Emit a `{kind:'completed'}` event. `error` is present iff the call settled by throwing — the around
 * seam sees the raw outcome (as `@Time` does), and the structured `ErrorFacts` is what an adapter needs
 * to `recordException`.
 */
export function emitCompleted(
    sink: ObservationSink,
    observation: Observation,
    durationMs: number,
    outcome: 'returned' | 'threw',
    settled: boolean,
    callId: number,
    error?: unknown,
): void {
    recordObservation(
        sink,
        outcome === 'threw'
            ? {
                  kind: 'completed',
                  observation,
                  callId,
                  durationMs,
                  outcome,
                  settled,
                  error: toErrorFacts(error),
              }
            : {kind: 'completed', observation, callId, durationMs, outcome, settled},
    );
}

/**
 * Observe a completion on the no-postcondition path without altering the returned value. A thenable is
 * observed through a passive `.then` on a `Promise.resolve` clone — the original value is returned to
 * the caller unchanged, so async/return identity is preserved exactly. Non-thenables (including
 * Observables, which enforcement treats as raw values) settle as a synchronous `'returned'`.
 */
export function observeCompletion(
    sink: ObservationSink,
    observation: Observation,
    started: number,
    result: any,
    callId: number,
): any {
    if (isThenable(result)) {
        Promise.resolve(result).then(
            () => emitCompleted(sink, observation, now() - started, 'returned', true, callId),
            (error: unknown) =>
                emitCompleted(sink, observation, now() - started, 'threw', true, callId, error),
        );
        return result;
    }
    emitCompleted(sink, observation, now() - started, 'returned', true, callId);
    return result;
}

/**
 * Observe the settled outcome of the already-checked promise on the postcondition path, without
 * changing what is returned. A postcondition throw makes `checked` reject, so it is reported as a
 * `'threw'` completion; the violation event itself was already emitted inside the check functions.
 */
export function observeSettledPromise(
    sink: ObservationSink,
    observation: Observation,
    started: number,
    checked: Promise<unknown>,
    callId: number,
): void {
    checked.then(
        () => emitCompleted(sink, observation, now() - started, 'returned', true, callId),
        (error: unknown) => emitCompleted(sink, observation, now() - started, 'threw', true, callId, error),
    );
}

/** Structured facts for a *violation* error: `adorn.<constraint>`, or `_OTHER` for a degraded closure. */
export function violationErrorFacts(error: unknown, constraint: string): ErrorFacts {
    const type = constraint && constraint !== OTHER_CONSTRAINT ? `adorn.${constraint}` : OTHER_CONSTRAINT;
    return {type, message: errorMessage(error), stack: errorStack(error)};
}

/** Structured facts for an arbitrary thrown value: its `name`, or `_OTHER` when it has none. */
export function toErrorFacts(error: unknown): ErrorFacts {
    if (error && typeof error === 'object') {
        const named = (error as {name?: unknown}).name;
        const type = typeof named === 'string' && named ? named : OTHER_CONSTRAINT;
        return {type, message: errorMessage(error), stack: errorStack(error)};
    }
    return {type: OTHER_CONSTRAINT, message: String(error)};
}

export function errorMessage(error: unknown): string | undefined {
    const message = error && (error as {message?: unknown}).message;
    return typeof message === 'string' ? message : undefined;
}

export function errorStack(error: unknown): string | undefined {
    const stack = error && (error as {stack?: unknown}).stack;
    return typeof stack === 'string' ? stack : undefined;
}

/**
 * Highest-resolution monotonic clock available, for the `completed` event's `durationMs`. Matches the
 * clock `@Time`/`settle` read (`performance.now()` where available, `Date.now()` otherwise).
 */
export function now(): number {
    const perf = typeof performance !== 'undefined' ? performance : undefined;
    if (perf && typeof perf.now === 'function') return perf.now();
    return Date.now();
}

/**
 * The same three-line duck-type `@Time` uses (`Time.ts`). A thenable is checked after it settles, not
 * as the Promise object — reading `result.id` off a Promise is "a number that looks like an answer".
 */
export function isThenable(value: unknown): boolean {
    return (
        !!value &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as {then?: unknown}).then === 'function'
    );
}

export function ownerNameOf(host: object): string {
    if (typeof host === 'function') return (host as Function).name || '<anonymous class>';
    const constructor = host && (host as {constructor?: Function}).constructor;
    return (constructor && constructor.name) || '<anonymous class>';
}
