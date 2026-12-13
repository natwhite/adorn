/**
 * `@adorn/test` — `fuzzSequenceOf`, the stateful call-sequence tester for FREE FUNCTIONS whose state is a
 * PARAMETER (DEC-192), the free-function twin of {@link fuzzSequence} (DEC-090).
 *
 * `fuzzSequence` drives a contracted CLASS: its command alphabet is the class's instance methods, its start
 * state is a `subject()` instance, and enabledness reads the receiver (`self`). Both real adorn consumers
 * (the voice-agent, Dossier) have NO receiver — their state is an explicit argument: a write is
 * `(store, args) => Promise<WriteResult>` with a fresh fixture per case (L24, DEC-192). `fuzzSequenceOf`
 * reaches that shape: the command alphabet is a given set of `contract()`-wrapped free functions, the start
 * state is a `start()` factory, and `statePosition` (default 0) names which argument carries the evolving
 * state. The class path is the `statePosition: 'this'` case of the same idea.
 *
 * ## Reuse, not a second engine (DEC-192)
 *
 * This is NOT a second oracle, nor a second generation/shrink engine. Each enabled step runs through the EXACT
 * {@link oracleOutcomeSync}/{@link oracleOutcomeAsync} body `fuzzMethod`/`fuzzSequence` use, over the SAME
 * target-agnostic {@link OracleContext.makeCall}; generation and shrinking are fast-check's (`fc.record` command,
 * `fc.array` sequence) exactly as the class path; enabledness is the SAME {@link evaluateEnabledness} the
 * installed wrapper and `@EnabledWhen` run (no drift, DEC-006/DEC-089). The class `fuzzSequence` path is left
 * completely unchanged — this is an additive sibling entry.
 *
 * ## The three bindings (DEC-192)
 *
 *   - **make a start state** — `options.start()`, called once per generated sequence so state never leaks.
 *   - **read enabledness against it** — `evaluateEnabledness(guards, state, nonStateArgs)`: the evolving state
 *     value is handed where the evaluator expects `self`; the remaining (non-state) arguments follow, exactly
 *     the symmetric twin of the class path's `evaluateEnabledness(guards, instance, methodArgs)`.
 *   - **apply a command to it** — the step's generated non-state arguments are spliced with the current state
 *     at `statePosition`, and the RAW contract target is run on the full tuple (both postcondition bands checked
 *     independently, DEC-034). The function evolves the state by mutating it in place, as a method mutates its
 *     receiver.
 *
 * ## Per-position generators (L23, DEC-192)
 *
 * The state position is fed the `start` factory; every other position is generated from its own `params` slot
 * descriptor (via {@link planForPosition}), or from a caller-supplied per-position arbitrary ({@link
 * SequenceCommandSpec.arbitraries}) — the sequence twin of `fuzzFunction`'s `arbitraries` (DEC-186), for a value
 * a contract cannot describe (a capability bag typed `Defined()`). A functional `requires` band is NOT used as a
 * generation-time gate here: it is `(...fullArgs) => boolean` and may read the evolving state, which does not
 * exist at generation time — the state-reading precondition for a sequence is `enabledWhen`, resolved at run
 * time (just as the class path gates only the arg-only `@Requires` and checks `@EnabledWhen` at run time).
 */

import * as fc from 'fast-check';
import {ConstraintDescriptor} from '../../src/Core/Descriptor';
import {EnablednessGuard, Postcondition} from '../../src/Core/ContractRegistry';
import {contractMetaOf} from '../../src/Functional/contract';
// `evaluateEnabledness` from adorn's PUBLIC surface — the SAME function the installed wrapper and `@EnabledWhen`
// run (DEC-089/DEC-192), so this driver's enabledness check is byte-for-byte the enforced one (no drift, DEC-006).
import {evaluateEnabledness} from '../../introspection';
import {arbitraryForParameter, Arbitrary, ParameterArbitrary} from './arbitraries';
// The oracle body and its coverage/argument helpers, reused verbatim (exported for the driver, NOT re-exported
// from `index.ts`, so they stay add-on-internal). An enabled step is checked by the exact machinery a
// single-method run uses.
import {
    buildArgsArbitrary,
    collectWarnings,
    counterexamplePathOf,
    describeOracles,
    FindingType,
    OracleContext,
    OracleMode,
    OracleOutcome,
    oracleOutcomeAsync,
    oracleOutcomeSync,
    planForPosition,
} from './oracle';
// The result/finding shapes are shared with the class path, so `formatSequenceReport` renders both unchanged.
import {SequenceCommandReport, SequenceFinding, SequenceResult, SequenceStep} from './sequence';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One command: a `contract()`-wrapped free function, optionally with per-position argument generators. */
export interface SequenceCommandSpec {
    /** The `contract()`-wrapped free function whose state is a parameter. */
    readonly fn: Function;
    /**
     * An arbitrary per position (by the function's own argument index), given in place of the one adorn would
     * build from the slot — the sequence twin of `fuzzFunction`'s `arbitraries` (DEC-186, L23). The entry at
     * `statePosition` is ignored (that position is driven by `start`). A position with none is generated from its
     * slot. A given position is reported with the `given` strategy and is not wrapped for absence.
     */
    readonly arbitraries?: ReadonlyArray<Arbitrary<unknown> | undefined>;
}

export interface SequenceOfOptions {
    /** A fresh start state, called once per generated sequence so state never leaks between sequences. */
    readonly start: () => unknown;
    /** Which argument carries the evolving state (the `self` of the class path). Defaults to `0`. */
    readonly statePosition?: number;
    /** Maximum sequence length (`fc.array` maxLength). Defaults to 20. Not a nanny cap — raise it freely. */
    readonly maxSteps?: number;
    /** Sequences to generate. Defaults to 100. Not a nanny cap (foundation §7.3). */
    readonly numRuns?: number;
    /** Fix the seed to reproduce a run exactly. Omitted, fast-check picks one and it is reported. */
    readonly seed?: number;
    /**
     * The arbitrary for a non-state position whose only constraint is `Defined()` (a value adorn cannot type),
     * and for a position the spec does not describe. Defaults to `fc.anything()` (broad by design, §8).
     */
    readonly gapFill?: Arbitrary<unknown>;
    /** Override the oracle for every command. Default is auto per command (postcondition when it has one). */
    readonly oracle?: OracleMode;
}

/** A command alphabet entry: the function alone, or `{fn, arbitraries?}`. */
export type SequenceCommandInput = Function | SequenceCommandSpec;

type AnyFn = (...args: unknown[]) => unknown;

// ---------------------------------------------------------------------------
// Internal plan
// ---------------------------------------------------------------------------

/** One prepared command in the sequence alphabet. */
interface CommandOf {
    readonly index: number;
    readonly name: string;
    readonly target: AnyFn;
    readonly arity: number;
    readonly statePosition: number;
    /** The function's argument indices, ascending, excluding `statePosition` — the generated-tuple layout. */
    readonly nonStateIndices: number[];
    readonly coverage: ParameterArbitrary[];
    readonly argsArbitrary: Arbitrary<unknown[]>;
    readonly guards: ReadonlyArray<EnablednessGuard>;
    readonly posts: ReadonlyArray<Postcondition>;
    readonly returns: ReadonlyArray<ConstraintDescriptor>;
    readonly mode: OracleMode;
    readonly oraclesChecked: string[];
}

type PreparedSequenceOf = {readonly declined: SequenceResult} | SequenceOfPlan;

interface SequenceOfPlan {
    readonly declined?: undefined;
    readonly target: string;
    readonly start: () => unknown;
    readonly commands: CommandOf[];
    readonly maxSteps: number;
    readonly numRuns: number;
    readonly seed?: number;
}

/** A generated step: which command (by index) and its non-state argument tuple. */
interface GeneratedStep {
    readonly key: number;
    readonly args: unknown[];
}

/** One step that actually ran (was enabled) during a sequence. */
interface ExecutedStep {
    readonly method: string;
    readonly args: unknown[];
}

interface SequenceRunResult {
    readonly outcome: OracleOutcome | null;
    readonly executed: ExecutedStep[];
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Sequence-test a set of `contract()`-wrapped free functions over explicit state (DEC-192): drive generated
 * sequences of ENABLED calls against one evolving `start()` state and check that each function's postconditions
 * (and `returns`) survive every transition. A not-enabled call is skipped (not a false positive); a throwing
 * `enabledWhen` guard is a finding.
 *
 * Synchronous. A command that returns a thenable makes the whole run DECLINE with a "use fuzzSequenceOfAsync"
 * message rather than checking a Promise object as if it were the settled value.
 */
export function fuzzSequenceOf(
    commands: ReadonlyArray<SequenceCommandInput>,
    options: SequenceOfOptions,
): SequenceResult {
    const p = prepareSequenceOf(commands, options);
    if (p.declined) return p.declined;
    return runSequenceOfSync(p);
}

/**
 * The async twin of {@link fuzzSequenceOf} — for commands that return Promises. Awaits each enabled step's
 * settled value before the oracle; a rejected Promise during an enabled step is a finding (the async twin of a
 * throw), a not-enabled step still skips.
 */
export async function fuzzSequenceOfAsync(
    commands: ReadonlyArray<SequenceCommandInput>,
    options: SequenceOfOptions,
): Promise<SequenceResult> {
    const p = prepareSequenceOf(commands, options);
    if (p.declined) return p.declined;
    return runSequenceOfAsync(p);
}

// ---------------------------------------------------------------------------
// Preparation
// ---------------------------------------------------------------------------

function prepareSequenceOf(
    commands: ReadonlyArray<SequenceCommandInput>,
    options: SequenceOfOptions,
): PreparedSequenceOf {
    const {
        start,
        statePosition = 0,
        maxSteps = 20,
        numRuns = 100,
        seed,
        gapFill = fc.anything(),
        oracle,
    } = options;
    if (typeof start !== 'function') {
        throw new TypeError('fuzzSequenceOf: options.start must be a () => State factory (DEC-192)');
    }
    if (!Number.isInteger(statePosition) || statePosition < 0) {
        throw new TypeError(
            `fuzzSequenceOf: statePosition must be a non-negative integer, received ${String(statePosition)}`,
        );
    }

    const built: CommandOf[] = [];
    const excluded: string[] = [];
    commands.forEach((input, index) => {
        const result = buildCommandOf(input, index, statePosition, gapFill, oracle);
        if (result.excluded) excluded.push(result.reason);
        else built.push(result.command);
    });

    const target = built.length ? `{${built.map(c => c.name).join(', ')}}` : '(free-function sequence)';

    if (built.length === 0) {
        const reason =
            commands.length === 0
                ? 'fuzzSequenceOf needs at least one contract() function as a command'
                : `no fuzzable command remained: ${excluded.join('; ')}`;
        return {declined: declinedSequence(target, reason, maxSteps)};
    }

    return {target, start, commands: built, maxSteps, numRuns, seed};
}

type BuiltCommandOf =
    | {readonly excluded: true; readonly reason: string}
    | {readonly excluded?: false; readonly command: CommandOf};

function buildCommandOf(
    input: SequenceCommandInput,
    index: number,
    statePosition: number,
    gapFill: Arbitrary<unknown>,
    oracleOverride: OracleMode | undefined,
): BuiltCommandOf {
    const fn = typeof input === 'function' ? input : input.fn;
    const overrides = typeof input === 'function' ? undefined : input.arbitraries;
    const name = (typeof fn === 'function' && fn.name) || `command #${index}`;

    const meta = contractMetaOf(fn);
    if (!meta) {
        return {
            excluded: true,
            reason:
                `${name} is not a contract() function — wrap it with contract({...}, fn) so its spec, ` +
                'enabledWhen guards and postconditions can be read (DEC-192)',
        };
    }

    // The state position must exist in the signature: arity is the WIDER of what the spec declares, the raw
    // function's own `length`, and one past `statePosition` (so a state-only command still has its slot).
    const arity = Math.max(meta.slots.length, meta.target.length, statePosition + 1);
    const nonStateIndices: number[] = [];
    for (let i = 0; i < arity; i++) if (i !== statePosition) nonStateIndices.push(i);

    const coverage: ParameterArbitrary[] = [];
    for (const i of nonStateIndices) {
        const slot = meta.slots[i];
        const given = overrides?.[i];
        if (given) {
            coverage.push({
                ...arbitraryForParameter([], i),
                strategy: 'given',
                arbitrary: given,
                constraints: slot ? slot.stack.map(d => d.constraint) : [],
                note: 'given by the caller (DEC-192 / L23)',
            });
            continue;
        }
        coverage.push(slot ? planForPosition(slot.stack, i, gapFill) : arbitraryForParameter([], i));
    }

    const declinedPosition = coverage.find(plan => plan.declined);
    if (declinedPosition) {
        return {
            excluded: true,
            reason:
                `${name} parameter ${declinedPosition.index}` +
                `${declinedPosition.name ? ` ('${declinedPosition.name}')` : ''} could not be generated (` +
                (declinedPosition.note || 'no sound generator') +
                ')',
        };
    }

    const posts = meta.posts;
    const returns = meta.returns as ReadonlyArray<ConstraintDescriptor>;
    const mode: OracleMode =
        oracleOverride ?? (posts.length > 0 || returns.length > 0 ? 'postcondition' : 'weak-invariant');

    return {
        command: {
            index,
            name,
            target: meta.target as AnyFn,
            arity,
            statePosition,
            nonStateIndices,
            coverage,
            argsArbitrary: buildArgsArbitrary(coverage, gapFill),
            guards: meta.guards,
            posts,
            returns,
            mode,
            oraclesChecked: describeOracles(posts, returns),
        },
    };
}

// ---------------------------------------------------------------------------
// Run — sync
// ---------------------------------------------------------------------------

function runSequenceOfSync(p: SequenceOfPlan): SequenceResult {
    const flags = {sawThenable: false};
    const executions = new Map<number, number>();
    const sequenceArb = buildSequenceOfArbitrary(p);

    let details: fc.RunDetails<[GeneratedStep[]]>;
    try {
        details = fc.check(
            fc.property(
                sequenceArb,
                (steps: GeneratedStep[]) => runStepsSync(steps, p, flags, executions).outcome === null,
            ),
            p.seed === undefined ? {numRuns: p.numRuns} : {numRuns: p.numRuns, seed: p.seed},
        );
    } catch (error) {
        return generationStarvedSequence(p, error);
    }

    if (flags.sawThenable) return asyncDeclineSequence(p);
    if (!details.failed) return assemblePassed(p, details, executions);

    const steps = counterexampleStepsOf(details);
    const run = runStepsSync(steps, p, {sawThenable: false}, executions);
    return assembleFound(p, details, run, executions);
}

function runStepsSync(
    steps: ReadonlyArray<GeneratedStep>,
    p: SequenceOfPlan,
    flags: {sawThenable: boolean},
    executions: Map<number, number>,
): SequenceRunResult {
    // A start() failure is an author/setup defect — it propagates, never a sequence finding.
    const state = p.start();
    const executed: ExecutedStep[] = [];

    for (const step of steps) {
        const cmd = p.commands[step.key];
        if (!cmd) continue;

        const enabled = evaluateEnabledness(cmd.guards, state, step.args);
        if (!enabled.ok) {
            if (enabled.error !== undefined) {
                executed.push({method: cmd.name, args: step.args});
                return {outcome: guardThrewOutcome(cmd, enabled.error), executed};
            }
            continue; // clean false → not enabled in this state now → SKIP (never a finding)
        }

        tally(executions, step.key);
        const ctx = commandContext(cmd);
        const outcome = oracleOutcomeSync(spliceState(step.args, state, cmd), ctx);
        executed.push({method: cmd.name, args: step.args});
        if (ctx.sawThenable) flags.sawThenable = true;
        if (outcome) return {outcome, executed};
    }

    return {outcome: null, executed};
}

// ---------------------------------------------------------------------------
// Run — async
// ---------------------------------------------------------------------------

async function runSequenceOfAsync(p: SequenceOfPlan): Promise<SequenceResult> {
    const executions = new Map<number, number>();
    const sequenceArb = buildSequenceOfArbitrary(p);

    let details: fc.RunDetails<[GeneratedStep[]]>;
    try {
        details = await fc.check(
            fc.asyncProperty(
                sequenceArb,
                async (steps: GeneratedStep[]) =>
                    (await runStepsAsync(steps, p, executions)).outcome === null,
            ),
            p.seed === undefined ? {numRuns: p.numRuns} : {numRuns: p.numRuns, seed: p.seed},
        );
    } catch (error) {
        return generationStarvedSequence(p, error);
    }

    if (!details.failed) return assemblePassed(p, details, executions);

    const steps = counterexampleStepsOf(details);
    const run = await runStepsAsync(steps, p, executions);
    return assembleFound(p, details, run, executions);
}

async function runStepsAsync(
    steps: ReadonlyArray<GeneratedStep>,
    p: SequenceOfPlan,
    executions: Map<number, number>,
): Promise<SequenceRunResult> {
    const state = p.start();
    const executed: ExecutedStep[] = [];

    for (const step of steps) {
        const cmd = p.commands[step.key];
        if (!cmd) continue;

        const enabled = evaluateEnabledness(cmd.guards, state, step.args);
        if (!enabled.ok) {
            if (enabled.error !== undefined) {
                executed.push({method: cmd.name, args: step.args});
                return {outcome: guardThrewOutcome(cmd, enabled.error), executed};
            }
            continue;
        }

        tally(executions, step.key);
        const ctx = commandContext(cmd);
        const outcome = await oracleOutcomeAsync(spliceState(step.args, state, cmd), ctx);
        executed.push({method: cmd.name, args: step.args});
        if (outcome) return {outcome, executed};
    }

    return {outcome: null, executed};
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Rebuild the function's full argument tuple: the current state at `statePosition`, the generated args elsewhere. */
function spliceState(nonStateArgs: ReadonlyArray<unknown>, state: unknown, cmd: CommandOf): unknown[] {
    const full: unknown[] = [];
    let g = 0;
    for (let i = 0; i < cmd.arity; i++) {
        full[i] = i === cmd.statePosition ? state : nonStateArgs[g++];
    }
    return full;
}

/**
 * The per-step oracle context: the RAW contract target is run (no enforcement to defeat the independent oracle,
 * DEC-034); a free function has no receiver and no field invariants, so `receiver` is `null` and the
 * weak-invariant floor is doesn't-throw alone.
 */
function commandContext(cmd: CommandOf): OracleContext {
    return {
        makeCall: (args: unknown[]) => ({receiver: null, result: cmd.target(...args)}),
        fieldContracts: [],
        mode: cmd.mode,
        posts: cmd.posts,
        returns: cmd.returns,
        sawThenable: false,
    };
}

function tally(executions: Map<number, number>, key: number): void {
    executions.set(key, (executions.get(key) ?? 0) + 1);
}

/** The `enabledness-guard-throw` outcome — a guard must be total over reachable state (DEC-089/DEC-192). */
function guardThrewOutcome(cmd: CommandOf, error: unknown): OracleOutcome {
    const guard = cmd.guards.find(g => g.description) ?? cmd.guards[0];
    const described = guard && guard.description ? `"${guard.description}"` : `on ${cmd.name}`;
    return {
        type: 'enabledness-guard-throw' as FindingType,
        message:
            `the enabledWhen guard ${described} THREW while being evaluated: ` +
            `${error instanceof Error ? error.message : String(error)} ` +
            '— a bug in the guard itself; a guard must be total over reachable state (DEC-089/DEC-192)',
    };
}

function counterexampleStepsOf(details: fc.RunDetails<[GeneratedStep[]]>): GeneratedStep[] {
    return (details.counterexample ? details.counterexample[0] : []) as GeneratedStep[];
}

// ---------------------------------------------------------------------------
// Result assembly
// ---------------------------------------------------------------------------

function commandReports(p: SequenceOfPlan): SequenceCommandReport[] {
    return p.commands.map(cmd => ({
        method: cmd.name,
        coverage: cmd.coverage,
        oracle: cmd.mode,
        oraclesChecked: cmd.oraclesChecked,
        enabledness: cmd.guards.length > 0,
        premises: [],
        premisesNotCounted: [],
        boundaryCandidates: [],
    }));
}

function sequenceWarnings(p: SequenceOfPlan, executions: Map<number, number>): string[] {
    const perCommand = p.commands.flatMap(cmd => collectWarnings(cmd.coverage, []).slice(2));
    const dead = p.commands
        .filter(cmd => !(executions.get(cmd.index) ?? 0))
        .map(
            cmd =>
                `command '${cmd.name}' was never enabled in any generated sequence — it may be dead in this ` +
                'state space, or its enabledWhen guard/args need widening (foundation §7.2).',
        );
    return collectWarnings([], [...perCommand, ...dead]);
}

function assemblePassed(
    p: SequenceOfPlan,
    details: fc.RunDetails<[GeneratedStep[]]>,
    executions: Map<number, number>,
): SequenceResult {
    return {
        target: p.target,
        declined: false,
        numRuns: details.numRuns,
        seed: details.seed,
        maxSteps: p.maxSteps,
        commands: commandReports(p),
        invariantsChecked: [],
        passed: true,
        warnings: sequenceWarnings(p, executions),
    };
}

function assembleFound(
    p: SequenceOfPlan,
    details: fc.RunDetails<[GeneratedStep[]]>,
    run: SequenceRunResult,
    executions: Map<number, number>,
): SequenceResult {
    return {
        target: p.target,
        declined: false,
        numRuns: details.numRuns,
        seed: details.seed,
        maxSteps: p.maxSteps,
        commands: commandReports(p),
        invariantsChecked: [],
        passed: false,
        finding: describeFinding(run, details),
        warnings: sequenceWarnings(p, executions),
    };
}

function describeFinding(run: SequenceRunResult, details: fc.RunDetails<[GeneratedStep[]]>): SequenceFinding {
    const steps: SequenceStep[] = run.executed.map(s => ({method: s.method, counterexample: s.args}));
    const path = counterexamplePathOf(details as unknown as fc.RunDetails<[unknown[]]>);

    if (!run.outcome) {
        return {
            type: 'unexpected-throw' as FindingType,
            message:
                'a failing sequence was found but did not reproduce on re-run — the functions are likely ' +
                'nondeterministic (time, randomness, external state). Make them deterministic to shrink it.',
            steps,
            seed: details.seed,
            numShrinks: details.numShrinks,
            path,
        };
    }

    return {
        type: run.outcome.type,
        message: run.outcome.message,
        steps,
        seed: details.seed,
        numShrinks: details.numShrinks,
        path,
        field: run.outcome.field,
        constraint: run.outcome.constraint,
        postconditionDescription: run.outcome.postconditionDescription,
    };
}

function buildSequenceOfArbitrary(p: SequenceOfPlan): Arbitrary<GeneratedStep[]> {
    const commandArbs = p.commands.map(cmd =>
        fc.record({key: fc.constant(cmd.index), args: cmd.argsArbitrary}),
    );
    return fc.array(fc.oneof(...commandArbs), {maxLength: p.maxSteps});
}

function declinedSequence(target: string, reason: string, maxSteps: number): SequenceResult {
    return {
        target,
        declined: true,
        reason,
        numRuns: 0,
        maxSteps,
        commands: [],
        invariantsChecked: [],
        passed: false,
        warnings: [],
    };
}

function generationStarvedSequence(p: SequenceOfPlan, error: unknown): SequenceResult {
    return declinedSequence(
        p.target,
        `generation starved: ${error instanceof Error ? error.message : String(error)}`,
        p.maxSteps,
    );
}

function asyncDeclineSequence(p: SequenceOfPlan): SequenceResult {
    return declinedSequence(
        p.target,
        'a command returns a thenable — the functions are async; use fuzzSequenceOfAsync() to await and ' +
            'check each settled value',
        p.maxSteps,
    );
}
