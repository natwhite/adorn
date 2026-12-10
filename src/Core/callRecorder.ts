/**
 * The call recorder seam (Hence DEC-404): a privileged, opt-in seam for a run recorder, separate from the telemetry
 * sink.
 *
 * ## Why a second seam
 *
 * The observation sink is value-free by design (DEC-036): `scope` is handed no arguments, and only violations are
 * emitted. A run recorder that a replay can serve and compare needs what the sink must never carry: the call's
 * arguments as they were passed, the outcome of every band that was evaluated (a band that held, not only one that
 * failed), each effect refusal where the guard made it, and one terminal outcome after the last band. Putting those on
 * the sink would make every telemetry sink a channel for raw values; so they go to this seam instead, which nothing
 * installs unless asked. It is meant for diagnostic records of runs on synthetic data (Hence's Adorn arm); a recorder
 * on real data would need redaction, which this seam does not do.
 *
 * ## What reaches it, and when (`contract()` only)
 *
 * For each call of a `contract()` function, in order:
 * 1. `enter`, before the first band, with the call's arguments as passed (capability bags not yet guarded);
 * 2. `within`, around everything from the first band to the last, so the recorder can know which call is current
 *    (Adorn's core imports no Node module, so it cannot track that itself across awaits);
 * 3. `band`, once per band evaluated, held or failed (a band not reached has no entry);
 * 4. `effect`, at each effects violation, with whether the use was refused;
 * 5. `settle`, once, after the last band: the value the caller receives, or the error it is thrown (a promise's
 *    settlement for an async call).
 *
 * And, to a recorder that has it, `checking` (DEC-163): the arguments just before the body, and the result before the
 * post bands; `handIn` (DEC-180), between `enter` and the first band, which may give the call other arguments to run
 * on; and `handOut` (DEC-180), after `settle`, which may give the caller another outcome than the call's own.
 *
 * The decorator weave (`@Contract`, `@Validate`) does not report to it.
 *
 * ## Guard probes
 *
 * The frame's guard asks the raw bag where a path lies (`locate`, `locateEntry`) and whether it exists, to judge a use.
 * Those are not the step's uses, but they reach the raw bag like the step's own. {@link guardProbing} tells a bag
 * whether the call it is answering is such a probe, and for which operation.
 */

import {globalSlot, lockSlot} from './singletons';
import type {ViolationFacts} from './Observation';
import type {EffectUse, EffectViolationReason} from './effects';

/** The bands of a `contract()` call, in the order they are evaluated. */
export type RecordedBand = 'params' | 'signature' | 'requires' | 'effects' | 'returns' | 'ensures';

/** One band's outcome: how many clauses it evaluated, and whether every one held. */
export interface BandOutcome {
    readonly band: RecordedBand;
    /** Clauses evaluated: parameters checked, preconditions, return descriptors, postconditions, declared effects. */
    readonly clauses: number;
    readonly held: boolean;
    /** The first failure's value-free facts, when the band failed. */
    readonly failed?: ViolationFacts;
    /** For the effects band: how many uses the guard checked in the call. */
    readonly uses?: number;
}

/** An effects violation as the guard met it. `refused` is whether the use was stopped (the policy threw). */
export interface RecordedEffect {
    readonly use: EffectUse;
    readonly reason: EffectViolationReason;
    readonly refused: boolean;
}

/** How a call ended, as its caller saw it. */
export type CallOutcome =
    | {readonly outcome: 'returned'; readonly value: unknown}
    | {readonly outcome: 'threw'; readonly error: unknown};

/** What a run recorder implements. Every member is called synchronously; a recorder must not throw. */
export interface CallRecorder {
    enter(call: {
        readonly callId: number;
        readonly name: string;
        readonly args: ReadonlyArray<unknown>;
        /**
         * The `contract()` function called (Hence DEC-410): `contractSnapshot(contract)` reads the contract the call
         * ran under, so a recorder can tell two runs of one step under different contracts apart.
         */
        readonly contract?: (...args: never[]) => unknown;
    }): void;
    within<T>(callId: number, run: () => T): T;
    band(callId: number, outcome: BandOutcome): void;
    effect(callId: number, effect: RecordedEffect): void;
    settle(callId: number, outcome: CallOutcome): void;
    /**
     * Optional (DEC-163): told the values the bands judge, at the two points where a clause the consumer wrote may have
     * run on them: `'args'` just before the body runs, with the same array `enter` was given (the preconditions and
     * `old` captures have run); `'result'` when the body has returned, before the effects, returns and ensures bands. A
     * recorder that compares them with what `enter` and `settle` are given can tell when a clause changed a value
     * after it was recorded or checked, so the record would describe a value the call did not run on or return.
     */
    checking?(callId: number, what: 'args' | 'result', value: unknown): void;
    /**
     * Optional (DEC-180): the arguments the call runs on. Called once, after `enter` and before the first band, with the
     * array `enter` was given and the call's `this`. Return `undefined` to run on them as given, or an array to run the
     * bands and the body on it in their place (a recorder that isolates a call hands it fresh copies of what it
     * recorded, so the body holds no object its caller holds). A throw here is the call's outcome: it is reported to
     * `settle` and thrown to the caller, and the body does not run.
     */
    handIn?(
        callId: number,
        args: ReadonlyArray<unknown>,
        thisArg: unknown,
    ): ReadonlyArray<unknown> | undefined;
    /**
     * Optional (DEC-180): what the caller receives. Called once, after `settle`, with the outcome `settle` was given;
     * the caller then receives the outcome returned, not the call's own: its value is returned (for an asynchronous
     * call, the promise the caller holds resolves to it), its error thrown (or rejected with). A recorder that isolates
     * a call hands back a fresh copy of what it recorded, so the caller holds no object the body made or kept. A result
     * the frame hands back before it settles (a stream) is given here as a returned value, the stream itself.
     */
    handOut?(callId: number, outcome: CallOutcome): CallOutcome;
    /**
     * Optional (DEC-183): asked before adorn writes its module state for the code (a decorator applied, a constraint
     * defined, a `contract()` made, the pending diagnostics flushed), with which writer it is (`'defineConstraint'`,
     * `'@Requires'`). The one member that may throw: a throw refuses the write, before anything is written, and reaches
     * the code that called the writer. A recorder that isolates a call (DEC-181) refuses a write made inside it, so a
     * step that reaches no world cannot leave in adorn's state what its caller reads back.
     */
    writing?(what: string): void;
}

const SLOT = globalSlot('callRecorder', () => ({
    recorder: null as CallRecorder | null,
    probing: undefined as string | undefined,
}));

/**
 * Install a run recorder, or remove it with `null`. Nothing is recorded until one is installed.
 *
 * With `{lock: true}` (Hence DEC-410) the recorder is installed for the rest of the process: the slot's binding is made
 * read-only, so a later `setCallRecorder`, or code writing the process-global slot directly, cannot remove, replace or
 * hide it. A trusted bootstrap locks before it loads the code it records. Locking does not stop code that reaches the
 * installed recorder from calling it: that is a static check's (`adorn/eslint` `no-escape-hatch`).
 */
export function setCallRecorder(next: CallRecorder | null, options: {readonly lock?: boolean} = {}): void {
    if (Object.getOwnPropertyDescriptor(SLOT, 'recorder')?.writable === false)
        throw new TypeError('setCallRecorder: the run recorder is locked for this process (Hence DEC-410)');
    if (next !== null) {
        const r = next as unknown as Record<string, unknown>;
        for (const m of ['enter', 'within', 'band', 'effect', 'settle']) {
            if (typeof r[m] !== 'function')
                throw new TypeError(`setCallRecorder: the recorder has no ${m}() (Hence DEC-404)`);
        }
    }
    if (options.lock) {
        if (next === null)
            throw new TypeError('setCallRecorder: there is no recorder to lock (Hence DEC-410)');
        Object.defineProperty(SLOT, 'recorder', {value: next, writable: false, configurable: false});
        lockSlot('callRecorder');
        return;
    }
    SLOT.recorder = next;
}

/** The installed run recorder, or `null`. */
export function getCallRecorder(): CallRecorder | null {
    return SLOT.recorder;
}

/**
 * Ask the installed recorder whether adorn's module state may be written now (DEC-183): a writer of the root surface
 * calls this first, before it reads or writes anything, so a refusal leaves no trace. With no recorder, or one without
 * `writing`, it does nothing.
 */
export function askToWrite(what: string): void {
    const recorder = SLOT.recorder;
    if (recorder !== null && typeof recorder.writing === 'function') recorder.writing(what);
}

/**
 * `decorate`, asking to write (DEC-183) each time it is applied, before it runs: a decorator made in one place may be
 * applied in another, so the factory's own ask does not cover its application.
 */
export function askedOnApply<F extends (...args: never[]) => unknown>(what: string, decorate: F): F {
    return function (this: unknown, ...args: unknown[]): unknown {
        askToWrite(what);
        return Reflect.apply(decorate as unknown as (...a: unknown[]) => unknown, this, args);
    } as unknown as F;
}

/**
 * While the frame's guard probes the raw bag to judge a use, the operation it is judging (`files.write`); otherwise
 * `undefined`. Probes are synchronous, so the answer is exact for the call a bag is answering.
 */
export function guardProbing(): string | undefined {
    return SLOT.probing;
}

/** Run a guard probe for `operation`. Internal to the frame. */
export function asGuardProbe<T>(operation: string, probe: () => T): T {
    const before = SLOT.probing;
    SLOT.probing = operation;
    try {
        return probe();
    } finally {
        SLOT.probing = before;
    }
}
