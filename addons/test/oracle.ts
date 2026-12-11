/**
 * `@adorn/test` — the contract oracle (Fuzzing Phase B), built on Phase A's weak invariant floor.
 *
 * Phase A shipped a **weak invariant oracle** (foundation §5.3): generate precondition-valid inputs,
 * run the method, assert it does not throw and that every field invariant still holds. It could not
 * ask "was the answer right?" because no postcondition existed to compare against.
 *
 * Phase B (DEC-034) adds the missing half. For every generated, accepted input it now also checks the
 * method's **postconditions**, consuming BOTH postcondition bands exactly as the runtime wrapper does
 * (`ContractInstaller.enforcementBehavior`), through the SAME functions enforcement runs — so the
 * oracle the fuzzer *checks* is byte-for-byte the oracle enforcement *enforces* (DEC-032, no drift):
 *
 *   - **Reified `@Returns` descriptor band** (DEC-033): `getEffectiveContract(target, key).post` →
 *     `descriptor.predicate(result)` per descriptor, the reified band checked **first** (mirroring the
 *     wrapper's cross-band order). A `false` is a counterexample; the descriptor's own `message()`
 *     describes it.
 *   - **`@Ensures` closure band** (DEC-032): `getEffectivePostconditions(target, key)` →
 *     `evaluatePostconditions(posts, result, args)` — the exact evaluator the wrapper calls. `!ok` is a
 *     counterexample. A postcondition that *throws* is reported as an oracle bug, not mistaken for the
 *     method bug it hunts (foundation §5.2 pt 1) — `evaluatePostconditions` already carries the throw.
 *
 * These three functions are imported from **`adorn` (the package root)**, not reached out of `src/`,
 * so the add-on consumes the public surface exactly as a real downstream consumer would.
 *
 * ## How the settled value is obtained (the one subtlety)
 *
 * The fuzzer runs the REAL, `@Contract()`-installed method. Under the default policy the installed
 * wrapper *itself* throws on a postcondition violation — which would deny the driver the return value
 * it needs to check independently, and would surface a postcondition break as an opaque throw. So in
 * postcondition mode the driver suppresses **assert-trust** enforcement for the duration of the run
 * (`setAssertEnforcement(false)` — postconditions are fixed at `assert`, `POSTCONDITION_TRUST`), which
 * makes the wrapper return the raw settled value un-post-checked, and the driver then evaluates BOTH
 * bands itself on that value. Precondition **guard** enforcement is untouched, so a generation-soundness
 * surprise still surfaces as a `contract-violation` (the Phase A floor is preserved verbatim). This is
 * why "a throw skips postconditions" holds here exactly as in the wrapper: a throw during a suppressed
 * run is a genuine method crash, never a post-check throw. Weak-invariant-mode runs suppress nothing —
 * Phase A behaviour is bit-for-bit unchanged for methods with no postcondition.
 *
 * ## The floor still stands (IDEA-4 / Q-3)
 *
 * A method with NO postconditions of either band still gets Phase A's generation + doesn't-throw +
 * field-invariant re-check, and nothing more. Auto oracle-mode keys purely on "any effective
 * postcondition (either band) present". Phase B *adds* the postcondition oracle; it does not replace
 * the floor, and it does not — per scope — attempt cross-parameter constraint generation (IDEA-6).
 *
 * ## What it still does NOT do (foundation §7, §8)
 *
 * It samples; it does not prove. It runs the **real** method, side effects and all — no sandbox, no cap
 * (foundation §7.3, DEC-025). A green postcondition run means "the checked postconditions held over N
 * sampled inputs", which is why {@link FuzzResult.oraclesChecked} names *what* was checked — a green
 * result that cannot say what it verified over-claims (foundation §5.2 pt 3). These limits are surfaced
 * by {@link module:report}, never hidden.
 */

import * as fc from 'fast-check';
import {ConstraintDescriptor} from '../../src/Core/Descriptor';
import {
    ClassFieldContract,
    ClassMethodContract,
    getContractsForClass,
    getEffectiveFieldKeys,
    getEffectiveParameterOptional,
    getFieldContractsForClass,
    getParameterInstallFacts,
    ParameterInstallFacts,
    Postcondition,
    Precondition,
    CONSTRUCTOR_KEY,
    findConstructorHost,
    isConstructionWrapper,
} from '../../src/Core/ContractRegistry';
// The postcondition oracle — consumed from adorn's PUBLIC surface (the package root), so the add-on
// checks postconditions through the SAME functions the runtime wrapper runs (DEC-032/DEC-034 no drift):
// the `@Ensures` closure band via getEffectivePostconditions + evaluatePostconditions, and the reified
// `@Returns` descriptor band via getEffectiveContract().post. Reaching into `src/` for these would make
// the add-on a privileged consumer; it is not — it depends on exactly what a downstream package sees.
import {
    evaluatePostconditions,
    evaluatePreconditions,
    getEffectiveContract,
    getEffectivePostconditions,
    getEffectivePreconditions,
} from '../../introspection';
// The same disclosure discipline core uses for its own emissions (DEC-030) — imported, not
// re-implemented, so a fuzz report redacts by exactly the rule enforcement redacts by. Not on the root
// surface (Q-6 keeps it internal), so read from its module, as the add-on already does for descriptors.
import {REDACTED, shouldDiscloseValue} from '../../src/Core/redaction';
// Pre-state capture (axiform §9) — the SAME function enforcement runs, so the fuzzer snapshots a
// postcondition's `old` exactly as the wrapper does (no drift). Captured BEFORE the method runs, since
// makeCall may mutate the arguments. Internal, like the redaction primitives above.
import {captureOldState} from '../../src/Core/prestate';
import {declaresOwnConstructor} from '../../src/Adapters/legacy/FieldDecoratorFactory';
import {parameterNameOf} from '../../src/Core/parameterNames';
// The class invariant (DEC-129): the one checker the construction wrapper and both fuzz drivers run.
import {checkInstanceInvariant, constructionBandOf, constructionRaiserOf} from '../../src/Core/invariants';
// The assert-trust gate — read/restored around a postcondition-mode run so the driver can obtain the
// settled return value to check it independently. See the header note ("How the settled value ...").
import {getAssertEnforcement, setAssertEnforcement} from '../../src/Core/Configuration';
import {
    arbitraryForParameter,
    Arbitrary,
    measureAcceptance,
    ParameterArbitrary,
    plainAnything,
    STARVATION_THRESHOLD,
    withPlainObjects,
} from './arbitraries';
// `contract()`'s self-description (voice-agent L19), read the same way the postcondition reads above are:
// from the module, not re-derived. `contractMetaOf` recovers the spec + raw target + normalised bands a
// `contract()` wrapper now hangs off itself, so a free function can be fuzzed as a method is — the spec is
// no longer closure-captured and unreadable. The RAW target is run (not the wrapper) so the oracle stays
// independent of the wrapper's own enforcement (see `prepareFunctionRun`).
import {contractMetaOf} from '../../src/Functional/contract';
// Implication premise counts (DEC-108): read from the relational clauses as data, tallied on the bindings the
// oracle already builds. Add-on-internal; only the reported shape (`PremiseCount`) is public.
import {
    countEnsures,
    countRequires,
    PremiseCount,
    premiseCounts,
    PremiseTally,
    premiseTally,
    premiseWarnings,
} from './premises';
// The opt-in determinism oracle (DEC-109): a second run on a deep clone, compared structurally.
import {
    cloneArgs,
    compareRuns,
    DeterminismReport,
    determinismReport,
    DeterminismTally,
    determinismTally,
    determinismWarnings,
    NOT_CLONEABLE,
    secondRunThrew,
} from './determinism';
// Relation literals as boundary candidates (DEC-110).
import {
    BoundaryCandidates,
    boundaryCandidates,
    BoundaryPlan,
    planBoundaries,
    withBoundaries,
} from './boundaries';

/**
 * The oracle in force for a run.
 *
 * - `'weak-invariant'` — Phase A: doesn't-throw + field-invariant preservation (the floor, IDEA-4).
 * - `'postcondition'` — Phase B: the floor PLUS both postcondition bands (DEC-034).
 */
export type OracleMode = 'weak-invariant' | 'postcondition';

export type FindingType =
    | 'unexpected-throw'
    | 'contract-violation'
    | 'invariant-violation'
    | 'postcondition-violation'
    // A `@EnabledWhen` guard that THREW while being evaluated during a sequence run (DEC-090) — a defect
    // in the guard (guards must be total over reachable state), distinct from a clean not-enabled skip.
    | 'enabledness-guard-throw'
    // The opt-in determinism oracle (DEC-109): a second run on a deep clone of the same arguments (a fresh
    // subject for a method) returned a structurally different result, or threw. Not a contract finding: it
    // appears only with `determinism: true`, and only after the contract oracle passed the case.
    | 'nondeterministic-result'
    // Building the receiver from generated constructor arguments (DEC-130): the constructor body threw, or the
    // construction left a field breaking the class invariant (DEC-129).
    | 'construction-crash'
    | 'construction-invariant-violation';

/** A reproducible counterexample. The seed is the whole point — a finding you cannot replay is noise. */
export interface FuzzFinding {
    readonly type: FindingType;
    readonly message: string;
    /** The (shrunk) argument tuple that triggered it. Kept raw for programmatic replay; the *report*
     *  redacts it by default (DEC-030) — see {@link module:report}. */
    readonly counterexample: ReadonlyArray<unknown>;
    /** fast-check's seed — replay with `fuzzMethod({..., seed})` to reproduce exactly. */
    readonly seed: number;
    readonly numShrinks: number;
    /** fast-check's shrink path — the value-free replay coordinate the redacted report prints instead
     *  of the raw counterexample (`fc.check({..., path})` reproduces the exact case). */
    readonly path?: string;
    /** For an `invariant-violation`: which field, and which constraint on it, broke. */
    readonly field?: string;
    readonly constraint?: string;
    /** For a `postcondition-violation`: the broken guarantee, named — a reified descriptor's
     *  `describe()` or a closure's `description` (or a placeholder for an anonymous closure). */
    readonly postconditionDescription?: string;
    /**
     * The (shrunk) constructor arguments the receiver was built from, when the run constructed receivers from the
     * constructor contract (DEC-130). Raw for replay; the report redacts it by default (DEC-030).
     */
    readonly constructorArgs?: ReadonlyArray<unknown>;
}

export interface FuzzResult {
    readonly target: string;
    readonly method: string;
    readonly isStatic: boolean;
    /**
     * True when the subject is a free function fuzzed by {@link fuzzFunction}, not a class method — so a
     * report names it `target()` rather than `target.method` and skips the field-invariant line a class
     * would print (voice-agent L19). Absent/false for a method.
     */
    readonly free?: boolean;
    readonly oracle: OracleMode;
    /** True when the method could not be fuzzed at all — see {@link reason}. */
    readonly declined: boolean;
    readonly reason?: string;
    readonly numRuns: number;
    /** The seed used, so a clean run is reproducible too. */
    readonly seed?: number;
    /** Per-parameter coverage — what was generated for, how, and what was gap-filled or declined. */
    readonly coverage: ReadonlyArray<ParameterArbitrary>;
    /** The field contracts re-checked as invariants after each call. */
    readonly invariantsChecked: ReadonlyArray<string>;
    /**
     * The postcondition guarantees this run exercised — reified `@Returns` `describe()`s and `@Ensures`
     * descriptions. The honest "what I checked" a green postcondition result needs so it does not
     * over-claim (foundation §5.2 pt 3). Empty in weak-invariant mode.
     */
    readonly oraclesChecked: ReadonlyArray<string>;
    /**
     * Per implication (`relation.implies` node) in the effective pre- and postconditions: on how many of
     * the run's cases the clause's evaluation reached it, and on how many of those its premise held (DEC-108).
     * A premise that held on 0 cases also raises a warning: the
     * implication was never exercised. Postcondition implications are counted only in postcondition mode,
     * where that band is checked. A count describes the generated inputs, never correctness. Absent on a
     * declined result.
     */
    readonly premises?: ReadonlyArray<PremiseCount>;
    /** The clauses whose implications cannot be read and so were not counted: closures (opaque, Q-3) and
     *  consumer-defined relation descriptors. Never guessed at. Absent on a declined result. */
    readonly premisesNotCounted?: ReadonlyArray<string>;
    /** With `determinism: true` (DEC-109): how many cases had their two runs' results compared, and how many
     *  could not be. Absent when the option is off, and on a declined result. */
    readonly determinism?: DeterminismReport;
    /**
     * The boundary candidates read from relational clauses and mixed into the argument arbitraries (DEC-110):
     * for an argument (or a path into it) compared with a literal, the literal and its neighbours. Every
     * candidate still passes the position's descriptors and the precondition filter. Absent on a declined result.
     */
    readonly boundaryCandidates?: ReadonlyArray<BoundaryCandidates>;
    /**
     * Per-parameter coverage of the constructor, when no `subject` was given and each receiver was built from
     * generated constructor arguments (DEC-130). Absent otherwise.
     */
    readonly constructorCoverage?: ReadonlyArray<ParameterArbitrary>;
    /** True when the oracle ran and found nothing. Distinct from `declined` (never ran). */
    readonly passed: boolean;
    readonly finding?: FuzzFinding;
    /** Everything the developer cannot see: starvation, side effects, "fuzzed ≠ proved". */
    readonly warnings: ReadonlyArray<string>;
}

export interface FuzzOptions {
    /** The contracted class. */
    readonly target: Function;
    /** The method to fuzz. */
    readonly method: string | symbol;
    /**
     * A factory for a fresh receiver instance, called once per generated case so state never leaks
     * between runs. For an instance method it may be omitted when `@Contract()` wraps the class and its
     * constructor is contracted (or takes no parameters): each receiver is then built from generated constructor
     * arguments, which join the counterexample (DEC-130). Otherwise an instance method without one is declined.
     * Given, it overrides the constructor.
     */
    readonly subject?: () => object;
    /** Cases to run. Defaults to 100. Not a nanny cap — raise it freely (foundation §7.3). */
    readonly numRuns?: number;
    /** Fix the seed to reproduce a run exactly. Omitted, fast-check picks one and it is reported. */
    readonly seed?: number;
    /**
     * The arbitrary for undecorated positions, and (without `undefined`) for a position whose only constraint is
     * `@Defined()`. Defaults to `fc.anything()` — broad by design (§8).
     */
    readonly gapFill?: Arbitrary<unknown>;
    /**
     * Override the oracle. Default is **auto**: `'postcondition'` when the method has any effective
     * postcondition (closure band non-empty OR reified `post` band non-empty), else `'weak-invariant'`.
     * Auto keeps Phase A behaviour for methods with no oracle and upgrades automatically once a
     * postcondition exists. Force `'weak-invariant'` to skip the postcondition oracle deliberately.
     */
    readonly oracle?: OracleMode;
    /**
     * Opt in to the determinism oracle (DEC-109). Each case the contract oracle passes is run a second time,
     * on a deep clone of its arguments and a fresh `subject()`, and the two results are compared structurally;
     * a difference (or a throw on the second run) is a `nondeterministic-result` finding, reported apart from
     * contract findings. Doubles the calls, side effects included. Default `false`.
     */
    readonly determinism?: boolean;
    /**
     * Told of every case the run makes, as {@link FuzzFunctionOptions.onCase} is (DEC-171, DEC-184): called with the
     * method's arguments once its receiver is built and just before the method runs, and with the case's
     * {@link FuzzMethodCase} (the receiver, and the generated constructor arguments when adorn built it); the reporter
     * it returns is told how the call settled and the oracle's finding. A receiver whose construction throws makes no
     * case: the method never ran.
     */
    readonly onCase?: (args: ReadonlyArray<unknown>, context: FuzzMethodCase) => FuzzCaseReporter | undefined;
}

/** What a method case's {@link FuzzOptions.onCase} is told beside its arguments (DEC-184). */
export interface FuzzMethodCase {
    /** The receiver the method runs on: the class itself for a static method. */
    readonly receiver: object;
    /** Whether the method is static. */
    readonly isStatic: boolean;
    /** The constructor arguments adorn generated for the receiver (DEC-130), when it built one. */
    readonly constructorArgs?: ReadonlyArray<unknown>;
}

/**
 * Options for {@link fuzzFunction} — {@link FuzzOptions} minus the class-only fields. A free function
 * has no `target`/`method` to name (the function IS the target) and no `subject` (nothing to construct
 * a receiver for), so those are gone; everything else — run count, seed, gap-fill, oracle override —
 * carries over unchanged (voice-agent L19).
 */
export interface FuzzFunctionOptions {
    /** Cases to run. Defaults to 100. Not a nanny cap — raise it freely (foundation §7.3). */
    readonly numRuns?: number;
    /** Fix the seed to reproduce a run exactly. Omitted, fast-check picks one and it is reported. */
    readonly seed?: number;
    /**
     * The arbitrary for unconstrained positions. Defaults to `fc.anything()` — broad by design (§8). For a
     * `contract()` function, positions are **declared** (`spec.params`) or **inferred from the function's arity**
     * (`Function.length`, under `extraArgs: 'allow'`) — they are NOT discovered the way the method path discovers
     * undecorated parameters. A slot typed only `Contracts.defined()` (a value adorn cannot type, DEC-118) and a
     * position within the arity that the spec does not describe are filled with this arbitrary (`undefined`
     * excluded for the first); a rest-parameter function whose true arity `length` cannot see should declare
     * `params` explicitly (voice-agent L22).
     */
    readonly gapFill?: Arbitrary<unknown>;
    /** Override the oracle. Default is auto: `'postcondition'` when the spec has a `returns` or any
     *  `ensures`, else the `'weak-invariant'` floor (doesn't-throw). */
    readonly oracle?: OracleMode;
    /** Opt in to the determinism oracle (DEC-109): each clean case is run again on a deep clone of its
     *  arguments and the results compared structurally. See {@link FuzzOptions.determinism}. Default `false`. */
    readonly determinism?: boolean;
    /**
     * Told of every case the run makes (DEC-171; Hence DEC-531): a verifier in another process judges each case
     * again from what it is told, so the run's own oracle is not the only one. Called with the arguments just before
     * the raw function runs (encode them then: the function may change them); the reporter it returns is told how the
     * call settled (a thenable's settled value or rejection) and the oracle's finding for the case (`null` when
     * clean). Shrink attempts and the classifying re-run are cases too, and so is a determinism second run.
     */
    readonly onCase?: (args: ReadonlyArray<unknown>) => FuzzCaseReporter | undefined;
    /**
     * Make plain objects only (DEC-186): every dictionary and object literal adorn generates for the run has
     * `Object.prototype` and no member named `__proto__`, a `Defined()` inside a composite draws plain values, and
     * the default `gapFill` is the same plain arbitrary. For a caller that writes each case down and decodes it again,
     * which cannot hold an object of `null` prototype. Default `false`: fast-check's own objects, half of them of
     * `null` prototype, which is what finds a step that reads a dictionary through its prototype.
     */
    readonly plainObjects?: boolean;
    /**
     * An arbitrary per position, given by the caller in place of the one adorn would build (DEC-186): for a value a
     * contract cannot describe, such as a capability bag (typed `Defined()`) faked by the caller. A position with
     * none here is planned as before. A given position is reported as `given`, and is not wrapped for absence.
     */
    readonly arbitraries?: ReadonlyArray<Arbitrary<unknown> | undefined>;
}

/** What {@link FuzzFunctionOptions.onCase} is told of one case after it is made (DEC-171). */
export interface FuzzCaseReporter {
    settled(
        outcome:
            | {readonly kind: 'return'; readonly value: unknown}
            | {readonly kind: 'throw'; readonly error: unknown},
    ): void;
    judged?(finding: {readonly type: string; readonly message: string} | null): void;
}

/** The standing disclaimers every run carries — the warn-vs-trust line drawn in plain words (§7). */
const STANDING_WARNINGS: ReadonlyArray<string> = [
    'Fuzzing runs the REAL method with generated inputs, many times. If it sends email, charges a ' +
        'card, or writes to a database, those effects are real and irreversible (foundation §7.2).',
    'A clean run means "no generated input crashed it, broke a field invariant, or broke a checked ' +
        'postcondition" — NOT "correct" and NOT "proved". Property-based testing samples; it does not ' +
        'verify (foundation §7.1).',
];

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Fuzz one contracted method with the contract oracle (postcondition oracle when a postcondition
 * exists, weak-invariant floor otherwise — {@link FuzzOptions.oracle}).
 *
 * Synchronous. If the method returns a thenable it is **declined** with a clear "use fuzzMethodAsync"
 * message rather than silently checking the Promise object as if it were the answer (the
 * number-that-looks-like-an-answer trap `@Time`/DEC-032 guard against). Never throws for an un-fuzzable
 * method: it returns a `declined` result naming why, so "declined" and "clean" stay distinguishable (§3).
 */
export function fuzzMethod(options: FuzzOptions): FuzzResult {
    const p = prepareRun(options);
    if (p.declined) return p.declined;
    // A method runs its INSTALLED weave, so the assert gate is probed (post-checks suppressed for the run).
    return runSyncCheck(p, true);
}

/**
 * The async twin of {@link fuzzMethod} — for a method that returns a Promise (or any thenable).
 *
 * Uses `fc.asyncProperty` and awaits the settled value before the oracle, mirroring the installer's
 * `isThenable` branch: a rejected Promise skips both postcondition bands and is reported as a
 * robustness finding (the async twin of a sync throw), never a false postcondition pass. It also
 * handles a synchronous return, so it is a safe superset of `fuzzMethod` for a method whose synchrony
 * is unknown; `fuzzMethod` stays the sync entry that declines an async method loudly.
 */
export async function fuzzMethodAsync(options: FuzzOptions): Promise<FuzzResult> {
    const p = prepareRun(options);
    if (p.declined) return p.declined;
    return runAsyncCheck(p, true);
}

/**
 * Fuzz every contracted method of a class (both key bands, inheritance included —
 * {@link getContractsForClass}). Instance methods are skipped-as-declined unless a `subject` factory is
 * supplied. Each method picks its own oracle by auto-mode.
 */
export function fuzzClass(
    target: Function,
    options: Omit<FuzzOptions, 'target' | 'method'> = {},
): FuzzResult[] {
    return getContractsForClass(target).map(entry => fuzzMethod({...options, target, method: entry.key}));
}

/**
 * The async twin of {@link fuzzClass}. Awaits each method **sequentially** rather than with
 * `Promise.all`: a postcondition-mode run toggles the process-wide assert gate for its duration, so
 * overlapping runs would race that global — sequential keeps each run's suppression window its own.
 */
export async function fuzzClassAsync(
    target: Function,
    options: Omit<FuzzOptions, 'target' | 'method'> = {},
): Promise<FuzzResult[]> {
    const results: FuzzResult[] = [];
    for (const entry of getContractsForClass(target)) {
        results.push(await fuzzMethodAsync({...options, target, method: entry.key}));
    }
    return results;
}

/**
 * Fuzz a {@link contract}-wrapped **free function** with the same contract oracle {@link fuzzMethod} runs
 * on a class method — the entry point a zero-class consumer needs (voice-agent L19). Everything the oracle
 * wants already lives in the `ContractSpec` the wrapper now exposes (`contractSpecOf`): `params` →
 * per-position generators, `returns` → the reified band, `ensures` → the closure band, `requires` → the
 * whole-tuple precondition gate. A free function has no fields, so the weak-invariant floor is
 * doesn't-throw alone (the field-invariant clause simply has nothing to check).
 *
 * The RAW underlying function is run and both postcondition bands are checked independently — not the
 * wrapper, whose own enforcement would throw on the first violation and defeat the independent oracle
 * (DEC-034). So no assert-gate suppression is needed: there is no installed weave to suppress.
 *
 * Synchronous. A thenable return is **declined** with a "use fuzzFunctionAsync" message rather than
 * checking the Promise object as if it were the answer. A function not produced by `contract()` is
 * declined (its spec cannot be read), never silently skipped — "declined" and "clean" stay distinct (§3).
 */
export function fuzzFunction(fn: Function, options: FuzzFunctionOptions = {}): FuzzResult {
    const p = prepareFunctionRun(fn, options);
    if (p.declined) return p.declined;
    // The raw target carries no enforcement, so nothing to probe/suppress.
    return runSyncCheck(p, false);
}

/**
 * The async twin of {@link fuzzFunction} — for a `contract()` function that returns a Promise (or any
 * thenable). Awaits the settled value before the oracle; a rejected Promise is a robustness finding (the
 * async twin of a sync throw), never a false postcondition pass. Also handles a synchronous return, so it
 * is a safe superset; `fuzzFunction` stays the sync entry that declines an async function loudly.
 */
export async function fuzzFunctionAsync(
    fn: Function,
    options: FuzzFunctionOptions = {},
): Promise<FuzzResult> {
    const p = prepareFunctionRun(fn, options);
    if (p.declined) return p.declined;
    return runAsyncCheck(p, false);
}

// ---------------------------------------------------------------------------
// Run preparation (shared by the sync and async entry points)
// ---------------------------------------------------------------------------

/**
 * Everything a run needs, or a `declined` result to return immediately. A discriminated union on
 * `declined`: after `if (p.declined) return p.declined`, `p` narrows to {@link RunPlan} and every run
 * field is present — no per-field `| undefined` (the flat shape this replaced predated `strict`, which
 * now narrows a boolean-discriminant union; DEC-079).
 */
type PreparedRun = {readonly declined: FuzzResult} | RunPlan;

/** The good-to-go arm of {@link PreparedRun} — a run with every field resolved. */
interface RunPlan {
    readonly declined?: undefined;
    readonly ctx: OracleContext;
    readonly coverage: ParameterArbitrary[];
    readonly argsArbitrary: Arbitrary<unknown[]>;
    readonly mode: OracleMode;
    readonly oraclesChecked: string[];
    readonly className: string;
    readonly methodName: string;
    readonly isStatic: boolean;
    /** True for a free-function run ({@link fuzzFunction}); shapes the result's naming (voice-agent L19). */
    readonly free?: boolean;
    readonly invariantsChecked: string[];
    readonly seed?: number;
    readonly numRuns: number;
    /** `@Requires` generate-and-filter starvation warnings, merged into the run's warnings (DEC-057 fuzzing). */
    readonly preconditionWarnings?: string[];
    /** The implication premise tally (DEC-108), also on `ctx.premises` where the oracle body updates it. */
    readonly premises: PremiseTally;
    /** The determinism tally (DEC-109) when the option is on, also on `ctx.determinism`. */
    readonly determinism?: DeterminismTally;
    /** The boundary candidates mixed into the argument arbitraries (DEC-110). */
    readonly boundaries: ReadonlyArray<BoundaryPlan>;
    /** The constructor's coverage when the run builds receivers from the constructor contract (DEC-130). */
    readonly constructorCoverage?: ReadonlyArray<ParameterArbitrary>;
}

function prepareRun(options: FuzzOptions): PreparedRun {
    const {target, method, subject, numRuns = 100, seed, gapFill = fc.anything(), oracle} = options;
    const determinism = options.determinism ? determinismTally() : undefined;
    const className = target.name || '(anonymous class)';
    const methodName = String(method);

    const entry = findMethodEntry(target, method);
    // A method carrying ONLY a cross-parameter `@Requires` or `@Ensures` (no per-position constraint) has no
    // recorded parameters: a closure records nothing in the contract band `getContractsForClass` reads, and a
    // relation (DEC-098) gives the method an entry whose `params` is empty. It IS contracted — but its argument
    // arity is unrecoverable without a per-position decorator (Q-10), so it cannot be fuzzed. Say so accurately
    // rather than the misleading "no contract recorded" (the DEC-057 review, finding F), "the accepted set is
    // too narrow" (REVIEW-098 finding 4: a zero-argument tuple never satisfies a relation over args), or a
    // postcondition violation with counterexample `[]` (RELEASE-REVIEW finding 2: a relational `@Ensures` run
    // on zero arguments blames the callee for inputs no caller supplies).
    const relationWithoutParams =
        !!entry &&
        entry.contract.params.length === 0 &&
        (getEffectivePreconditions(entry.target, method).some(p => p.relation !== undefined) ||
            getEffectivePostconditions(entry.target, method).some(p => p.relation !== undefined));
    if (!entry || relationWithoutParams) {
        const reason = relationWithoutParams
            ? `${className}.${methodName} declares a cross-parameter relation but no per-position ` +
              'constraint, so its argument arity cannot be recovered to generate inputs (Q-10). Add a ' +
              'per-position decorator to make it fuzzable; the contract is still enforced at runtime.'
            : methodHasPreconditions(target, method)
              ? `${className}.${methodName} declares a cross-parameter @Requires but no per-position ` +
                'constraint, so its argument arity cannot be recovered to generate inputs (Q-10). Add a ' +
                'per-position decorator to make it fuzzable; the precondition is still enforced at runtime.'
              : `no contract recorded for ${className}.${methodName}`;
        return {
            declined: declinedResult(className, methodName, false, [], reason, [], 'weak-invariant'),
        };
    }

    const isStatic = entry.isStatic;
    // Without a `subject`, an instance method's receiver is built from the constructor contract (DEC-130).
    let construction: ConstructionPlan | undefined;
    if (!isStatic && !subject) {
        const planned = planConstruction(target, gapFill);
        if (!planned || !planned.plan) {
            return {
                declined: declinedResult(
                    className,
                    methodName,
                    isStatic,
                    buildCoverage(entry, gapFill),
                    planned?.reason ??
                        `${className}.${methodName} is an instance method — pass \`subject: () => new ${className}(...)\`, ` +
                            'or contract its constructor under @Contract() so adorn can construct one (DEC-130)',
                    [],
                    'weak-invariant',
                ),
            };
        }
        construction = planned.plan;
    }

    const coverage = buildCoverage(entry, gapFill);

    // A declined position means we cannot produce precondition-valid inputs for the whole tuple.
    const declinedPosition = coverage.find(plan => plan.declined);
    if (declinedPosition) {
        return {
            declined: declinedResult(
                className,
                methodName,
                isStatic,
                coverage,
                `parameter ${declinedPosition.index}` +
                    `${declinedPosition.name ? ` ('${declinedPosition.name}')` : ''} could not be generated: ` +
                    (declinedPosition.note || 'no sound generator'),
                [],
                'weak-invariant',
            ),
        };
    }

    // Both postcondition bands, read effectively (inheritance-unioned) — exactly what enforcement plans
    // from. `entry.contract.post` is the reified `@Returns` band `getEffectiveContract` already unioned
    // base-most-first; the closure band is read the same way enforcement does.
    const returns = entry.contract.post;
    const posts = getEffectivePostconditions(entry.target, method);

    // Auto oracle-mode: postcondition when either band is present, else the weak-invariant floor.
    const mode: OracleMode =
        oracle ?? (posts.length > 0 || returns.length > 0 ? 'postcondition' : 'weak-invariant');
    const oraclesChecked = describeOracles(posts, returns);

    // Cross-parameter `@Requires` (DEC-057): filter the composed tuple to the precondition-valid set, so the
    // fuzzer tests the method ONLY on tuples the installed guard accepts — never mistaking a precondition it
    // itself violated for a method crash (the deferred false positive DEC-057 named). `entry.target` +
    // `evaluatePreconditions`/`getEffectivePreconditions` are the EXACT read+oracle enforcement runs
    // (ContractInstaller.checkPreconditions), consumed from the public root like the postcondition reads above.
    const pres = getEffectivePreconditions(entry.target, method);
    // Relation literals as boundary candidates (DEC-110), mixed into the per-position arbitraries BEFORE the
    // precondition gate, so every candidate tuple still passes the same filter.
    const boundaries = planBoundaries(pres, posts, positionDescriptors(entry, coverage.length));
    const baseArgs = buildArgsArbitrary(coverage, gapFill, boundaries);
    const gate = preconditionGate(baseArgs, pres);
    if (gate.declined) {
        return {
            declined: declinedResult(
                className,
                methodName,
                isStatic,
                coverage,
                gate.reason!,
                oraclesChecked,
                mode,
            ),
        };
    }
    // Constructor arguments ride on the tuple, so they join the counterexample and shrink with it (DEC-130).
    const argsArbitrary = construction
        ? fc.tuple(construction.arbitrary, gate.arbitrary!).map(([c, m]) => withConstructorArgs(m, c))
        : gate.arbitrary!;

    const fieldContracts = isStatic ? [] : instanceFieldContracts(target);
    const invariantsChecked = fieldContracts.map(f => String(f.key));
    const premises = premiseTally(pres, posts, mode === 'postcondition');

    const ctx: OracleContext = {
        // Instance method: a fresh receiver per case (state never leaks); static: the class itself. The
        // installed weave is what runs — precondition guards stay live, post-checks are suppressed for
        // the run (see the module header) so the driver reads the settled value and checks both bands.
        makeCall: (args: unknown[]): CallResult => {
            const constructorArgs = isStatic || subject ? undefined : (constructorArgsOf(args) ?? []);
            const receiver: object = isStatic
                ? target
                : subject
                  ? subject()
                  : construction!.construct(constructorArgs!);
            if (!options.onCase) return {receiver, result: invoke(receiver, method, args)};
            // DEC-184: the case told once its receiver is built, as a function's is (DEC-171).
            const reporter = options.onCase(args, {
                receiver,
                isStatic,
                ...(constructorArgs !== undefined ? {constructorArgs} : {}),
            });
            ctx.lastCase = reporter;
            return {receiver, result: reportedOutcome(reporter, () => invoke(receiver, method, args))};
        },
        fieldContracts,
        mode,
        posts,
        returns,
        sawThenable: false,
        premises,
        determinism,
    };

    return {
        ctx,
        coverage,
        argsArbitrary,
        mode,
        oraclesChecked,
        className,
        methodName,
        isStatic,
        invariantsChecked,
        seed,
        numRuns,
        preconditionWarnings: [...(gate.warnings ?? []), ...(construction ? construction.warnings : [])],
        premises,
        determinism,
        boundaries,
        ...(construction ? {constructorCoverage: construction.coverage} : {}),
    };
}

/** The descriptors each argument position carries, as `buildCoverage` reads them (DEC-110's soundness check). */
export function positionDescriptors(
    entry: ClassMethodContract,
    arity: number,
): ReadonlyArray<ReadonlyArray<ConstraintDescriptor>> {
    const out: Array<ReadonlyArray<ConstraintDescriptor>> = [];
    for (let index = 0; index < arity; index++) {
        const match = entry.contract.params.filter(p => p.index === index)[0];
        out.push(match ? match.constraints : []);
    }
    return out;
}

/**
 * The free-function twin of {@link prepareRun} — sources the run from a `contract()` wrapper's exposed
 * `ContractSpec` instead of the class registry (voice-agent L19). It produces the SAME {@link RunPlan}
 * the method path does, so the shared run-core drives both identically; the only differences are where
 * the pieces come from and that there is no receiver, no field invariant, and no assert-gate probe.
 */
function prepareFunctionRun(fn: Function, options: FuzzFunctionOptions): PreparedRun {
    // DEC-186: the arbitraries are built with the plain-objects mode the caller asked for, and the mode is restored.
    return withPlainObjects(options.plainObjects === true, () => planFunctionRun(fn, options));
}

function planFunctionRun(fn: Function, options: FuzzFunctionOptions): PreparedRun {
    const {numRuns = 100, seed, oracle} = options;
    const gapFill = options.gapFill ?? (options.plainObjects === true ? plainAnything() : fc.anything());
    const determinism = options.determinism ? determinismTally() : undefined;
    const name = (typeof fn === 'function' && fn.name) || '(anonymous function)';

    const meta = contractMetaOf(fn);
    if (!meta) {
        // Not a `contract()` function: its spec cannot be read, so there is nothing to fuzz against. Decline
        // accurately (the honest floor) rather than fuzzing a bare function against no contract at all.
        const reason =
            typeof fn === 'function'
                ? `${name} is not a contract() function — wrap it with contract({...}, fn) so its spec can ` +
                  'be read and fuzzed (voice-agent L19)'
                : 'fuzzFunction expects a function produced by contract()';
        return {declined: declinedResult(name, '', false, [], reason, [], 'weak-invariant', true)};
    }

    // How many positions to generate. `spec.params` is OPTIONAL (every `ContractSpec` field is), so a spec
    // that declares only `ensures`/`returns` — the first thing a consumer writes — describes no positions,
    // yet the function still takes arguments. Deriving the count from `spec.params` alone would then
    // generate ZERO positions and call the function with no arguments, misattributing the resulting throw
    // to the function (a false positive — voice-agent L22). So arity is the WIDER of what the spec declares
    // and the raw function's own `length`: a declared position keeps its descriptor, an undeclared one below
    // the arity gap-fills, exactly as the method path gap-fills an undecorated position (`buildCoverage`).
    // (A `length` of 0 with no `params` is a genuinely nullary function — run it with no arguments; a
    // rest-parameter function whose real arity `length` cannot see should declare `params`, per `gapFill`.)
    //
    // The slots are read as `contract()` normalised them (DEC-118). A slot whose stack is only `Defined()` (a value
    // adorn cannot type) takes `gapFill`, without `undefined`: the caller says what such a value looks like. An
    // optional slot sometimes generates absence, as an `@Optional` position does on the method path.
    const declared = meta.slots;
    const arity = Math.max(declared.length, meta.target.length);
    const coverage: ParameterArbitrary[] = [];
    for (let index = 0; index < arity; index++) {
        const slot = declared[index];
        // DEC-186: a position the caller gives an arbitrary for takes it, whatever the slot says.
        const given = options.arbitraries?.[index];
        if (given) {
            coverage.push({
                ...arbitraryForParameter([], index),
                strategy: 'given',
                arbitrary: given,
                constraints: slot ? slot.stack.map(d => d.constraint) : [],
                note: 'given by the caller (DEC-186)',
            });
            continue;
        }
        if (!slot) {
            coverage.push(arbitraryForParameter([], index));
            continue;
        }
        const plan = planForPosition(slot.stack, index, gapFill);
        coverage.push(slot.optional ? makeOptional(plan) : plan);
    }

    const declinedPosition = coverage.find(plan => plan.declined);
    if (declinedPosition) {
        return {
            declined: declinedResult(
                name,
                '',
                false,
                coverage,
                `parameter ${declinedPosition.index}` +
                    `${declinedPosition.name ? ` ('${declinedPosition.name}')` : ''} could not be generated: ` +
                    (declinedPosition.note || 'no sound generator'),
                [],
                'weak-invariant',
                true,
            ),
        };
    }

    // Both postcondition bands, exactly as the wrapper enforces them: the reified `returns` descriptor and
    // the normalised `ensures` closures the meta already carries (no re-derivation, no drift).
    const returns = meta.returns;
    const posts = meta.posts;
    const mode: OracleMode =
        oracle ?? (posts.length > 0 || returns.length > 0 ? 'postcondition' : 'weak-invariant');
    const oraclesChecked = describeOracles(posts, returns);

    // Cross-parameter `requires`, gated whole-tuple exactly as the method path gates `@Requires` (DEC-057), with
    // the relation literals mixed in as boundary candidates first (DEC-110).
    const boundaries = planBoundaries(
        meta.pres,
        posts,
        coverage.map((_, index) => declared[index]?.stack ?? []),
    );
    const baseArgs = buildArgsArbitrary(coverage, gapFill, boundaries);
    const gate = preconditionGate(baseArgs, meta.pres);
    if (gate.declined) {
        return {
            declined: declinedResult(name, '', false, coverage, gate.reason!, oraclesChecked, mode, true),
        };
    }
    const argsArbitrary = gate.arbitrary!;

    const target = meta.target;
    const premises = premiseTally(meta.pres, posts, mode === 'postcondition');
    const onCase = options.onCase;
    // DEC-171: each case reported, when asked; the reporter of the case being judged is kept for its finding.
    const reported = (args: unknown[]): CallResult => {
        const reporter = onCase!(args);
        ctx.lastCase = reporter;
        return {receiver: null, result: reportedOutcome(reporter, () => target(...args))};
    };
    const ctx: OracleContext = {
        // Run the RAW function — no receiver, no field invariants, no enforcement to suppress.
        makeCall: onCase
            ? reported
            : (args: unknown[]): CallResult => ({receiver: null, result: target(...args)}),
        fieldContracts: [],
        mode,
        posts,
        returns,
        sawThenable: false,
        premises,
        determinism,
    };

    return {
        ctx,
        coverage,
        argsArbitrary,
        mode,
        oraclesChecked,
        className: name,
        methodName: '',
        isStatic: false,
        free: true,
        invariantsChecked: [],
        seed,
        numRuns,
        preconditionWarnings: gate.warnings,
        premises,
        determinism,
        boundaries,
    };
}

/**
 * Drive fast-check over the prepared run, synchronously, and assemble the result. Shared by
 * {@link fuzzMethod} (a class method — `probe` on, so its installed weave's post-checks are suppressed
 * for the run and the driver reads the settled value) and {@link fuzzFunction} (a free function — `probe`
 * off, the raw target has no enforcement to suppress). Everything else — generation, the oracle, shrink,
 * classification — is identical, which is the whole point of the target-agnostic {@link OracleContext}
 * (voice-agent L19).
 */
function runSyncCheck(p: RunPlan, probe: boolean): FuzzResult {
    const active = probe && p.mode === 'postcondition';
    const failed: FailureRecord = {};
    let details: fc.RunDetails<[unknown[]]>;
    try {
        details = withPostconditionProbe(active, () =>
            fc.check(
                fc.property(p.argsArbitrary, (args: unknown[]) =>
                    settle(
                        p,
                        judgedCase(p.ctx, () => oracleOutcomeSync(args, p.ctx)),
                        failed,
                    ),
                ),
                p.seed === undefined ? {numRuns: p.numRuns} : {numRuns: p.numRuns, seed: p.seed},
            ),
        );
    } catch (error) {
        // fast-check can throw during generation (an internal generator error, or an `fc.pre()` retry cap).
        // NOTE: a `.filter()` does NOT throw on starvation — it loops unboundedly — so filter starvation is
        // caught up-front by the 0%-acceptance decline (per-position in `arbitraries.ts`, whole-tuple in
        // `preconditionGate`), not here. This catch is the honest fallback for any *other* generation failure.
        return generationStarvedResult(p, error);
    }

    if (p.ctx.sawThenable) return asyncDeclineResult(p);
    if (p.ctx.constructionRefused !== undefined) return constructionRefusedResult(p);
    if (!details.failed) return assemblePassed(p, details);

    // Re-run the oracle once on the shrunk counterexample to classify the finding deterministically,
    // under the same suppression so a postcondition break yields its value rather than a wrapper throw.
    const counterexampleArgs = (details.counterexample ? details.counterexample[0] : []) as unknown[];
    const outcome = withPostconditionProbe(active, () =>
        judgedCase(p.ctx, () => oracleOutcomeSync(counterexampleArgs, p.ctx)),
    );
    return assembleFinding(p, details, classified(outcome, failed), counterexampleArgs);
}

/** The async twin of {@link runSyncCheck} — `fc.asyncProperty`, awaiting the settled value before the oracle. */
async function runAsyncCheck(p: RunPlan, probe: boolean): Promise<FuzzResult> {
    const active = probe && p.mode === 'postcondition';
    const failed: FailureRecord = {};
    let details: fc.RunDetails<[unknown[]]>;
    try {
        details = await withPostconditionProbeAsync(active, () =>
            fc.check(
                fc.asyncProperty(p.argsArbitrary, async (args: unknown[]) =>
                    settle(p, await judgedCaseAsync(p.ctx, () => oracleOutcomeAsync(args, p.ctx)), failed),
                ),
                p.seed === undefined ? {numRuns: p.numRuns} : {numRuns: p.numRuns, seed: p.seed},
            ),
        );
    } catch (error) {
        return generationStarvedResult(p, error);
    }

    if (p.ctx.constructionRefused !== undefined) return constructionRefusedResult(p);
    if (!details.failed) return assemblePassed(p, details);

    const counterexampleArgs = (details.counterexample ? details.counterexample[0] : []) as unknown[];
    const outcome = await withPostconditionProbeAsync(active, () =>
        judgedCaseAsync(p.ctx, () => oracleOutcomeAsync(counterexampleArgs, p.ctx)),
    );
    return assembleFinding(p, details, classified(outcome, failed), counterexampleArgs);
}

/**
 * Run one reported case's call and tell its reporter how it settled (DEC-171): a throw, a thenable's settled value or
 * rejection, or a plain return. Returns what the call returned (a thenable is chained), throwing what it threw.
 */
function reportedOutcome(reporter: FuzzCaseReporter | undefined, call: () => unknown): unknown {
    let result: unknown;
    try {
        result = call();
    } catch (error) {
        reporter?.settled({kind: 'throw', error});
        throw error;
    }
    if (!isThenable(result)) {
        reporter?.settled({kind: 'return', value: result});
        return result;
    }
    return Promise.resolve(result).then(
        value => {
            reporter?.settled({kind: 'return', value});
            return value;
        },
        (error: unknown) => {
            reporter?.settled({kind: 'throw', error});
            throw error;
        },
    );
}

/** One case's oracle outcome, told to its reporter when cases are reported (DEC-171). */
function judgedCase(ctx: OracleContext, run: () => OracleOutcome | null): OracleOutcome | null {
    ctx.lastCase = undefined;
    const outcome = run();
    // Set by makeCall while `run` ran: read again, not narrowed to the `undefined` written above.
    (ctx.lastCase as FuzzCaseReporter | undefined)?.judged?.(
        outcome ? {type: outcome.type, message: outcome.message} : null,
    );
    ctx.lastCase = undefined;
    return outcome;
}

/** The async twin of {@link judgedCase}. */
async function judgedCaseAsync(
    ctx: OracleContext,
    run: () => Promise<OracleOutcome | null>,
): Promise<OracleOutcome | null> {
    ctx.lastCase = undefined;
    const outcome = await run();
    // Set by makeCall while `run` ran: read again, not narrowed to the `undefined` written above.
    (ctx.lastCase as FuzzCaseReporter | undefined)?.judged?.(
        outcome ? {type: outcome.type, message: outcome.message} : null,
    );
    ctx.lastCase = undefined;
    return outcome;
}

/** The outcome of the last failing property evaluation, which is the one fast-check reports as the counterexample. */
interface FailureRecord {
    last?: OracleOutcome;
}

/**
 * The property's verdict for one case. The first failing case stops the premise tally, so fast-check's
 * shrink attempts and the classifying re-run are not counted (DEC-108): the counts stay over the cases run.
 * Every failing outcome is recorded: fast-check moves to each failing shrink candidate, so the last one recorded
 * is the reported counterexample's.
 */
function settle(p: RunPlan, outcome: OracleOutcome | null, failed: FailureRecord): boolean {
    if (outcome) {
        failed.last = outcome;
        p.premises.live = false;
        if (p.determinism) p.determinism.live = false;
    }
    return outcome === null;
}

/**
 * The finding's outcome: the classifying re-run's when it reproduced a failure. A determinism failure need not
 * reproduce (a body that differs only on some calls can agree on the re-run's two calls), and its not
 * reproducing is more of the same evidence, so the recorded `nondeterministic-result` stands (DEC-109). Any
 * other non-reproducing failure stays `null`, which {@link describeFinding} reports as such.
 */
function classified(rerun: OracleOutcome | null, failed: FailureRecord): OracleOutcome | null {
    if (rerun || failed.last?.type !== 'nondeterministic-result') return rerun;
    return {
        type: 'nondeterministic-result',
        message:
            `${failed.last.message} It did not reproduce when the shrunk case was re-run to classify it, which ` +
            'is itself evidence that the body is nondeterministic.',
    };
}

/** fast-check threw during generation (not filter starvation — that is a measured up-front decline). §7.2. */
function generationStarvedResult(p: RunPlan, error: unknown): FuzzResult {
    return declinedResult(
        p.className,
        p.methodName,
        p.isStatic,
        p.coverage,
        `generation starved: ${error instanceof Error ? error.message : String(error)}`,
        p.oraclesChecked,
        p.mode,
        p.free,
    );
}

/** A construction refused generated arguments (DEC-130): decline loudly, it is a generator defect. */
function constructionRefusedResult(p: RunPlan): FuzzResult {
    return declinedResult(
        p.className,
        p.methodName,
        p.isStatic,
        p.coverage,
        p.ctx.constructionRefused as string,
        p.oraclesChecked,
        p.mode,
        p.free,
    );
}

/** A sync run saw a thenable return — decline, pointing at the matching async twin. */
function asyncDeclineResult(p: RunPlan): FuzzResult {
    const noun = p.free ? 'function' : 'method';
    const twin = p.free ? 'fuzzFunctionAsync()' : 'fuzzMethodAsync()';
    return declinedResult(
        p.className,
        p.methodName,
        p.isStatic,
        p.coverage,
        `${noun} returns a thenable — it is async; use ${twin} to await and check the settled value`,
        p.oraclesChecked,
        p.mode,
        p.free,
    );
}

function assemblePassed(p: RunPlan, details: fc.RunDetails<[unknown[]]>): FuzzResult {
    return {
        target: p.className,
        method: p.methodName,
        isStatic: p.isStatic,
        free: p.free,
        oracle: p.mode,
        declined: false,
        numRuns: details.numRuns,
        seed: details.seed,
        coverage: p.coverage,
        invariantsChecked: p.invariantsChecked,
        oraclesChecked: p.oraclesChecked,
        ...evidenceFields(p),
        ...(p.constructorCoverage ? {constructorCoverage: p.constructorCoverage} : {}),
        passed: true,
        warnings: runWarnings(p),
    };
}

function assembleFinding(
    p: RunPlan,
    details: fc.RunDetails<[unknown[]]>,
    outcome: OracleOutcome | null,
    counterexampleArgs: unknown[],
): FuzzResult {
    return {
        target: p.className,
        method: p.methodName,
        isStatic: p.isStatic,
        free: p.free,
        oracle: p.mode,
        declined: false,
        numRuns: details.numRuns,
        seed: details.seed,
        coverage: p.coverage,
        invariantsChecked: p.invariantsChecked,
        oraclesChecked: p.oraclesChecked,
        ...evidenceFields(p),
        ...(p.constructorCoverage ? {constructorCoverage: p.constructorCoverage} : {}),
        passed: false,
        finding: describeFinding(outcome, counterexampleArgs, details),
        warnings: runWarnings(p),
    };
}

/** The evidence fields of a run's result: premise counts (DEC-108) and the determinism tally (DEC-109). */
function evidenceFields(
    p: RunPlan,
): Pick<FuzzResult, 'premises' | 'premisesNotCounted' | 'determinism' | 'boundaryCandidates'> {
    return {
        premises: premiseCounts(p.premises),
        premisesNotCounted: p.premises.notCounted,
        boundaryCandidates: boundaryCandidates(p.boundaries),
        ...(p.determinism ? {determinism: determinismReport(p.determinism)} : {}),
    };
}

/** Standing + coverage + precondition-starvation warnings, then the evidence warnings (DEC-108, DEC-109). */
function runWarnings(p: RunPlan): string[] {
    return collectWarnings(p.coverage, [
        ...(p.preconditionWarnings ?? []),
        ...premiseWarnings(premiseCounts(p.premises)),
        ...(p.determinism ? determinismWarnings(determinismReport(p.determinism)) : []),
    ]);
}

// ---------------------------------------------------------------------------
// The oracle body
// ---------------------------------------------------------------------------

/** What one call produced: the settled `result`, and the `receiver` whose field invariants to re-check
 *  (the fresh instance for an instance method; `null` for a static method or a free function). */
export interface CallResult {
    readonly receiver: object | null;
    readonly result: unknown;
}

/**
 * The immutable facts of a run, plus the one mutable async-detection flag (`sawThenable`). `makeCall`
 * is the single point that knows HOW to call the thing under test — `receiver[method](...args)` for a
 * class method, `fn(...args)` for a free function (voice-agent L19) — so the oracle body below is
 * target-agnostic: everything past the call (field invariants, both postcondition bands, throw
 * classification) is identical whether a method or a function produced the value.
 */
export interface OracleContext {
    /** Invoke the thing under test once. May throw (a method/function crash) — the caller classifies it. */
    readonly makeCall: (args: unknown[]) => CallResult;
    readonly fieldContracts: ReadonlyArray<ClassFieldContract>;
    readonly mode: OracleMode;
    readonly posts: ReadonlyArray<Postcondition>;
    readonly returns: ReadonlyArray<ConstraintDescriptor>;
    /** Set by the sync oracle when it observes a thenable return — the run then declines as async. */
    sawThenable: boolean;
    /**
     * Set when a construction refused generated constructor arguments (DEC-130): a generator defect, so the run
     * declines with this message rather than reporting a finding about the class.
     */
    constructionRefused?: string;
    /** The implication premise tally this context's calls update (DEC-108). Absent: nothing is counted. */
    readonly premises?: PremiseTally;
    /** Present when the opt-in determinism oracle is on (DEC-109): each clean case is run a second time. */
    readonly determinism?: DeterminismTally;
    /** The reporter of the case being judged, when cases are reported (DEC-171). */
    lastCase?: FuzzCaseReporter | undefined;
}

export interface OracleOutcome {
    readonly type: FindingType;
    readonly message: string;
    readonly field?: string;
    readonly constraint?: string;
    readonly postconditionDescription?: string;
}

/**
 * Run the method once, synchronously, and evaluate the oracle. Returns `null` when the call is clean,
 * or a structured outcome describing the first violation found. A thenable return cannot be settled
 * synchronously, so it flags the context (the run declines with a "use fuzzMethodAsync" message) rather
 * than checking the Promise object as if it were the value.
 */
export function oracleOutcomeSync(args: unknown[], ctx: OracleContext): OracleOutcome | null {
    // Snapshot postcondition pre-state BEFORE the call — makeCall runs the real method, which may mutate args.
    const olds = captureOldState(ctx.posts, args);
    countRequires(ctx.premises, args);
    // The determinism twin's arguments, cloned before the first run can mutate them (DEC-109).
    const twin = ctx.determinism ? cloneTuple(args) : NOT_CLONEABLE;
    let call: CallResult;
    try {
        call = ctx.makeCall(args);
    } catch (error) {
        return failureOutcome(error, ctx);
    }

    if (isThenable(call.result)) {
        ctx.sawThenable = true;
        return null;
    }

    const outcome = checkSettled(call.receiver, call.result, args, ctx, olds);
    if (outcome || !ctx.determinism) return outcome;
    return secondRunSync(ctx, ctx.determinism, twin, call.result);
}

/**
 * The determinism oracle's second run (DEC-109), after a clean contract check: the same call on the cloned
 * arguments (`makeCall` builds a fresh receiver), compared with the first result. Contract findings always come
 * first, so this never masks one.
 */
function secondRunSync(
    ctx: OracleContext,
    tally: DeterminismTally,
    twin: unknown[] | typeof NOT_CLONEABLE,
    first: unknown,
): OracleOutcome | null {
    if (twin === NOT_CLONEABLE) {
        if (tally.live) tally.notCloneable++;
        return null;
    }
    let second: unknown;
    try {
        second = ctx.makeCall(twin).result;
    } catch (error) {
        return nondeterministic(secondRunThrew(error));
    }
    // The first run settled synchronously; a thenable from the second is itself a different result.
    if (isThenable(second)) return nondeterministic(DIFFERENT_SETTLING);
    return nondeterministicOrNull(compareRuns(tally, first, second));
}

/** The async twin of {@link secondRunSync}: awaits the second run when it returns a thenable. */
async function secondRunAsync(
    ctx: OracleContext,
    tally: DeterminismTally,
    twin: unknown[] | typeof NOT_CLONEABLE,
    first: unknown,
): Promise<OracleOutcome | null> {
    if (twin === NOT_CLONEABLE) {
        if (tally.live) tally.notCloneable++;
        return null;
    }
    let second: unknown;
    try {
        second = ctx.makeCall(twin).result;
        if (isThenable(second)) second = await Promise.resolve(second);
    } catch (error) {
        return nondeterministic(secondRunThrew(error));
    }
    return nondeterministicOrNull(compareRuns(tally, first, second));
}

const DIFFERENT_SETTLING =
    'the first run returned a value and the second, on a deep clone of the same arguments, returned a ' +
    'thenable (DEC-109).';

function nondeterministic(message: string): OracleOutcome {
    return {type: 'nondeterministic-result', message};
}

function nondeterministicOrNull(message: string | undefined): OracleOutcome | null {
    return message === undefined ? null : nondeterministic(message);
}

/**
 * The async twin of {@link oracleOutcomeSync}: awaits a thenable return before checking, mirroring the
 * installer's `isThenable` branch. A rejected Promise skips both postcondition bands and is reported as
 * a robustness finding (the async twin of a sync throw). A synchronous return is checked directly.
 */
export async function oracleOutcomeAsync(args: unknown[], ctx: OracleContext): Promise<OracleOutcome | null> {
    // Snapshot postcondition pre-state BEFORE the call (see the sync twin).
    const olds = captureOldState(ctx.posts, args);
    countRequires(ctx.premises, args);
    const twin = ctx.determinism ? cloneTuple(args) : NOT_CLONEABLE;
    let call: CallResult;
    try {
        call = ctx.makeCall(args);
    } catch (error) {
        return failureOutcome(error, ctx);
    }

    let settled: unknown = call.result;
    if (isThenable(call.result)) {
        try {
            settled = await Promise.resolve(call.result);
        } catch (error) {
            return classifyThrow(error);
        }
    }

    const outcome = checkSettled(call.receiver, settled, args, ctx, olds);
    if (outcome || !ctx.determinism) return outcome;
    return secondRunAsync(ctx, ctx.determinism, twin, settled);
}

/**
 * Check a settled (non-thenable) outcome: the weak-invariant floor (field invariants, both modes), then
 * — only in postcondition mode — the postcondition oracle. This is where "layering, not replacement"
 * lives: the postcondition oracle is the floor PLUS the two bands, checked only on a non-throwing run,
 * exactly as enforcement checks postconditions only after a clean `proceed()`.
 */
function checkSettled(
    receiver: object | null,
    result: unknown,
    args: unknown[],
    ctx: OracleContext,
    olds?: ReadonlyArray<unknown>,
): OracleOutcome | null {
    // Field invariants apply only to an instance method — the sole case with a receiver AND field
    // contracts (a static method and a free function both have none). Gating on `fieldContracts` rather
    // than an `isStatic` flag keeps this correct for all three, function included (voice-agent L19).
    if (receiver && ctx.fieldContracts.length > 0) {
        const invariant = checkFieldInvariants(receiver, ctx.fieldContracts);
        if (invariant) return invariant;
    }

    if (ctx.mode === 'postcondition') {
        const {outcome, reached} = checkPostconditionBands(result, args, ctx, olds);
        // Counted after the bands, so a clause the band never reached (past its first failure) is not counted.
        countEnsures(ctx.premises, result, args, olds, reached);
        return outcome;
    }

    return null;
}

/**
 * The Phase A field-invariant re-check, factored out so both modes share it. An `@Optional` field (DEC-116) is
 * satisfied by `undefined`, as the field accessor's own check is: the same required-wins read, from the
 * receiver's own prototype, so a subclass that constrains the field without the marker makes it required.
 */
function checkFieldInvariants(
    receiver: object,
    fieldContracts: ReadonlyArray<ClassFieldContract>,
): OracleOutcome | null {
    // The shared checker the construction wrapper runs (DEC-129), so the oracle and enforcement read one invariant:
    // the receiver's own effective fields, an `@Optional` field satisfied by `undefined` (DEC-116). A receiver
    // whose prototype holds none of the listed fields (a plain object from `subject`) is read against the class's.
    const own: object | null = Object.getPrototypeOf(receiver);
    const owner =
        own !== null && getEffectiveFieldKeys(own).length > 0
            ? own
            : (fieldContracts[0]?.target ?? own ?? receiver);
    const failure = checkInstanceInvariant(receiver, owner);
    if (!failure) return null;
    const field = String(failure.field);
    return {
        type: 'invariant-violation',
        message:
            `field '${field}' violates ${failure.constraint.constraint} after the call ` +
            `(${failure.constraint.describe()})`,
        field,
        constraint: failure.constraint.constraint,
    };
}

/**
 * The Phase B postcondition oracle — BOTH bands, consumed exactly as
 * `ContractInstaller.enforcementBehavior` does, on the same settled value (DEC-034 no drift):
 *
 *   1. reified `@Returns` descriptor band FIRST (DEC-033) — the same `descriptor.predicate` the wrapper
 *      runs (DEC-010), the same base-most-first order, the descriptor's own redaction-by-default message;
 *   2. `@Ensures` closure band SECOND — via the EXACT {@link evaluatePostconditions} the wrapper calls.
 *
 * First-failure-wins across the two bands, reified first, so the most structured broken guarantee is
 * reported. A postcondition that *threw* is surfaced as a postcondition-violation naming the thrown
 * value, so a buggy oracle is not mistaken for the bug it hunts (foundation §5.2 pt 1).
 *
 * `reached` is how many `@Ensures` clauses were evaluated (all of them, up to and including the first that
 * failed, or none when a `@Returns` descriptor failed first), for the premise counts (DEC-108).
 */
function checkPostconditionBands(
    result: unknown,
    args: unknown[],
    ctx: OracleContext,
    olds?: ReadonlyArray<unknown>,
): {readonly outcome: OracleOutcome | null; readonly reached: number} {
    for (const descriptor of ctx.returns) {
        if (descriptor.predicate(result)) continue;
        const failed: OracleOutcome = {
            type: 'postcondition-violation',
            message: descriptor.message({
                value: result,
                paramName: 'return value',
                disclose: shouldDiscloseValue(false),
            }),
            postconditionDescription: descriptor.describe(),
        };
        return {outcome: failed, reached: 0};
    }

    const outcome = evaluatePostconditions(ctx.posts, result, args, olds);
    if (outcome.ok || !outcome.failed) return {outcome: null, reached: ctx.posts.length};
    const reached = ctx.posts.indexOf(outcome.failed) + 1;

    const description = outcome.failed.description || '(anonymous closure postcondition)';
    const message =
        outcome.error !== undefined
            ? `postcondition "${description}" THREW while being evaluated: ` +
              `${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)} ` +
              '— a bug in the postcondition itself, not necessarily in the method'
            : `postcondition "${description}" did not hold; returned ${renderReturned(result)}`;

    return {
        outcome: {type: 'postcondition-violation', message, postconditionDescription: description},
        reached,
    };
}

/**
 * The outcome of a throw from `makeCall`: a construction failure (DEC-130) is its own finding, or, when the
 * construction refused generated arguments, a generator defect noted on the context (the run then declines); any
 * other throw is classified as before.
 */
function failureOutcome(error: unknown, ctx: OracleContext): OracleOutcome | null {
    if (error instanceof ConstructionFailure) {
        if (!error.refused) return error.outcome;
        if (ctx.constructionRefused === undefined) ctx.constructionRefused = error.outcome.message;
        return null;
    }
    return classifyThrow(error);
}

/** A deep clone of a generated tuple for the determinism twin, its constructor arguments included (DEC-130). */
function cloneTuple(args: unknown[]): unknown[] | typeof NOT_CLONEABLE {
    const copy = cloneArgs(args);
    const constructorArgs = constructorArgsOf(args);
    if (copy === NOT_CLONEABLE || constructorArgs === undefined) return copy;
    const ctorCopy = cloneArgs(constructorArgs);
    return ctorCopy === NOT_CLONEABLE ? NOT_CLONEABLE : withConstructorArgs(copy, ctorCopy);
}

/** Classify a thrown value: an adorn contract violation vs an error from the method body. */
function classifyThrow(error: unknown): OracleOutcome {
    return {
        type: isAdornViolation(error) ? 'contract-violation' : 'unexpected-throw',
        message: error instanceof Error ? error.message : String(error),
    };
}

/** Render a returned value for a message, redacted by default (DEC-030) — the same rule the wrapper uses. */
function renderReturned(result: unknown): string {
    return shouldDiscloseValue(false) ? String(result) : REDACTED;
}

function describeFinding(
    outcome: OracleOutcome | null,
    counterexample: unknown[],
    details: fc.RunDetails<[unknown[]]>,
): FuzzFinding {
    const path = counterexamplePathOf(details);
    // The constructor arguments the receiver was built from (DEC-130) ride on the tuple: reported apart.
    const constructorArgs = constructorArgsOf(counterexample);
    const constructed = constructorArgs !== undefined ? {constructorArgs} : {};
    counterexample = [...counterexample];

    // `outcome` can be null only if the method is nondeterministic and the failure did not reproduce.
    if (!outcome) {
        return {
            type: 'unexpected-throw',
            message:
                'a failure was found but did not reproduce on re-run — the method is likely ' +
                'nondeterministic (state, time, randomness). Fix the method to be deterministic to shrink it.',
            counterexample,
            ...constructed,
            seed: details.seed,
            numShrinks: details.numShrinks,
            path,
        };
    }
    return {
        type: outcome.type,
        message: outcome.message,
        counterexample,
        ...constructed,
        seed: details.seed,
        numShrinks: details.numShrinks,
        path,
        field: outcome.field,
        constraint: outcome.constraint,
        postconditionDescription: outcome.postconditionDescription,
    };
}

// ---------------------------------------------------------------------------
// Assert-gate suppression (so a postcondition-mode run can read the settled value)
// ---------------------------------------------------------------------------

/**
 * Run `run` with **assert-trust** enforcement suppressed when in postcondition mode, restoring the
 * prior gate afterwards. Postconditions are fixed at `assert` (`POSTCONDITION_TRUST`), so this makes the
 * installed wrapper hand back the raw settled value un-post-checked, letting the driver evaluate both
 * bands itself. Precondition **guard** enforcement is untouched. A weak-invariant run suppresses nothing.
 */
export function withPostconditionProbe<T>(active: boolean, run: () => T): T {
    if (!active) return run();
    const previous = getAssertEnforcement();
    setAssertEnforcement(false);
    try {
        return run();
    } finally {
        setAssertEnforcement(previous);
    }
}

/** The async twin of {@link withPostconditionProbe}, holding the gate off across the awaited run. */
export async function withPostconditionProbeAsync<T>(active: boolean, run: () => Promise<T>): Promise<T> {
    if (!active) return run();
    const previous = getAssertEnforcement();
    setAssertEnforcement(false);
    try {
        return await run();
    } finally {
        setAssertEnforcement(previous);
    }
}

// ---------------------------------------------------------------------------
// Coverage & argument tuple construction
// ---------------------------------------------------------------------------

/**
 * Build the per-position coverage plan for a method. `entry.contract.params` describes every position
 * the registry knows — including undecorated ones the adapter named (BUG-14/Q-10) — so a position with
 * no constraints becomes a `gap-fill`, and one the registry never saw at all is filled positionally. A
 * position whose stack is only `@Defined()` takes `gapFill` without `undefined` ({@link planForPosition}).
 */
export function buildCoverage(entry: ClassMethodContract, gapFill: Arbitrary<unknown>): ParameterArbitrary[] {
    const params = entry.contract.params;
    let highest = -1;
    params.forEach(p => {
        if (p.index > highest) highest = p.index;
    });
    // Never past the signature the installed wrapper enforces (DEC-115): a position the registry holds only a
    // parsed name for (a defaulted parameter no decorator marks) is one a call may not pass.
    const facts = getParameterInstallFacts(entry.target, entry.key);
    if (facts && facts.extraArgs === 'refuse') highest = Math.min(highest, facts.signature - 1);

    const coverage: ParameterArbitrary[] = [];
    for (let index = 0; index <= highest; index++) {
        const match = params.filter(p => p.index === index)[0];
        const constraints: ReadonlyArray<ConstraintDescriptor> = match ? match.constraints : [];
        // The label (DEC-123): the declared @Name, else the name the source gives.
        const plan = planForPosition(
            constraints,
            index,
            gapFill,
            parameterNameOf(entry.target, entry.key, index)?.name,
        );
        // `@Optional` (DEC-051): an effective-optional position is satisfied by an ABSENT (`undefined`)
        // argument, so the generator must sometimes produce absence to exercise the optional path — and
        // the installed wrapper's guard (which this run's real method carries) simply skips an absent
        // optional position, so the oracle never mistakes that absence for a violation. The optional flag
        // is read from the registry band (kept off adorn's root surface, so imported from src like the
        // other reads this add-on consumes).
        coverage.push(
            getEffectiveParameterOptional(entry.target, entry.key, index) ? makeOptional(plan) : plan,
        );
    }
    return coverage;
}

/**
 * One position's generation plan, the same on the method, sequence and function paths. A non-empty stack that
 * is only `Defined()` (a value adorn cannot type) takes `gapFill`, without `undefined`: the caller says what
 * such a value looks like. Any other stack generates from its descriptors.
 */
export function planForPosition(
    stack: ReadonlyArray<ConstraintDescriptor>,
    index: number,
    gapFill: Arbitrary<unknown>,
    name?: string,
): ParameterArbitrary {
    const definedOnly = stack.length > 0 && stack.every(d => d.constraint === 'defined');
    if (!definedOnly) return arbitraryForParameter(stack, index, name);
    return {
        ...arbitraryForParameter([], index, name),
        arbitrary: gapFill.filter(v => v !== undefined),
        constraints: stack.map(d => d.constraint),
        note: 'Defined(): gap-filled, undefined excluded',
    };
}

/**
 * Wrap one position's plan so it sometimes generates absence (`undefined`) — the generation twin of the
 * installer's absent-arg guard (M2).
 *
 *   - A generatable present-value plan is wrapped `fc.option(arb, {nil: undefined})`: sometimes a sound
 *     present value, sometimes `undefined`. Both satisfy an optional position, so generation stays sound.
 *   - A *declined* plan is rescued rather than declining the whole method: an optional position needs no
 *     present-value generator, so it generates absence only (`fc.constant(undefined)`).
 *   - A `gap-fill` plan (no registry-visible constraint, `arbitrary === null`) is left untouched: the
 *     method composer supplies a broad arbitrary, and with no constraint to skip an absent argument is
 *     enforcement-equivalent to a present one.
 */
function makeOptional(plan: ParameterArbitrary): ParameterArbitrary {
    if (plan.declined) {
        return {
            ...plan,
            strategy: 'parametric',
            arbitrary: fc.constant(undefined),
            filtered: false,
            starved: false,
            declined: false,
            note: 'optional position whose present-value generator declined — generating absence (undefined) only',
        };
    }
    if (!plan.arbitrary) return plan; // gap-fill: nothing to wrap
    return {
        ...plan,
        arbitrary: fc.option(plan.arbitrary, {nil: undefined}),
        note: plan.note
            ? `${plan.note}; optional (sometimes absent/undefined)`
            : 'optional (sometimes absent/undefined)',
    };
}

/**
 * Compose the per-position arbitraries into the argument tuple, gap-filling positions with no generator, and
 * mixing in each position's relation-literal boundary candidates (DEC-110).
 */
export function buildArgsArbitrary(
    coverage: ReadonlyArray<ParameterArbitrary>,
    gapFill: Arbitrary<unknown>,
    boundaries: ReadonlyArray<BoundaryPlan> = [],
): Arbitrary<unknown[]> {
    if (coverage.length === 0) return fc.constant([] as unknown[]);
    const positions = coverage.map(plan =>
        withBoundaries(
            plan.arbitrary ?? gapFill,
            boundaries.filter(b => b.index === plan.index),
        ),
    );
    return fc.tuple(...positions);
}

/** The verdict of {@link preconditionGate}: a usable (possibly filtered) tuple arbitrary, or a decline. */
export interface PreconditionGate {
    declined?: boolean;
    reason?: string;
    arbitrary?: Arbitrary<unknown[]>;
    warnings?: string[];
}

/**
 * Filter the composed argument tuple to the `@Requires`-satisfying set (DEC-057 fuzzer integration).
 *
 * A precondition relates MULTIPLE parameters, so this is a whole-tuple gate — it cannot live in a
 * per-parameter arbitrary. Generate-and-filter is the only sound option: a `@Requires` closure is a black
 * box (Q-3), so it cannot be inverted to generate satisfying tuples directly — the same wall the
 * per-position filters hit (`arbitraries.ts`). It reuses that discipline, not a new one:
 *
 * - **No `@Requires` → zero overhead.** `pres.length === 0` returns `baseArgs` untouched — no measurement,
 *   no wrapping, byte-for-byte the pre-DEC-057 run.
 * - **0% acceptance → decline honestly** (DEC-024/DEC-031, "never cover nothing"). `.filter()` is an
 *   *unbounded* loop with no starvation throw, so this measured decline — not any fast-check backstop — is
 *   the sole guard against an infinite draw (the DEC-057 review, finding C).
 * - **Otherwise filter, and warn if starving.** `.filter()` is the hard soundness guarantee: fast-check
 *   re-applies it during generation AND shrinking, so every tuple that reaches the method — and every
 *   shrunk counterexample — is precondition-valid. A cross-parameter precondition starves *combinatorially*
 *   faster than a per-position filter, so a low-but-nonzero rate is surfaced as a warning (it terminates,
 *   just covers less); warn-only matches the shipped per-position discipline.
 *
 * The predicate is `evaluatePreconditions(pres, args)` — the EXACT function enforcement runs — so
 * filter-admits(x) ⟺ enforcement-accepts(x): a passing tuple can never trip the installed guard.
 */
export function preconditionGate(
    baseArgs: Arbitrary<unknown[]>,
    pres: ReadonlyArray<Precondition>,
): PreconditionGate {
    if (pres.length === 0) return {arbitrary: baseArgs, warnings: []};

    const predicate = (value: unknown) => evaluatePreconditions(pres, value as unknown[]).ok;
    const acceptanceRate = measureAcceptance(baseArgs, predicate);

    if (acceptanceRate === 0) {
        const named = pres[0].description ? ` ("${pres[0].description}")` : '';
        return {
            declined: true,
            reason:
                `no generated argument tuple satisfies the effective @Requires precondition${named} — the ` +
                'accepted set is too narrow over the generated domain to fuzz (foundation §7.2).',
        };
    }

    return {
        arbitrary: baseArgs.filter(predicate),
        warnings:
            acceptanceRate < STARVATION_THRESHOLD
                ? [preconditionStarvationWarning(acceptanceRate, pres)]
                : [],
    };
}

function preconditionStarvationWarning(rate: number, pres: ReadonlyArray<Precondition>): string {
    const named = pres[0].description ? ` ("${pres[0].description}")` : '';
    return (
        `@Requires generate-and-filter${named} accepts only ${Math.round(rate * 100)}% of candidate tuples — ` +
        'the run may cover far fewer distinct valid tuples than its case count suggests, and a ' +
        'cross-parameter precondition starves faster than a per-position filter (foundation §7.2).'
    );
}

/** Name each postcondition guarantee this run will exercise — the honest `oraclesChecked` (§5.2 pt 3). */
export function describeOracles(
    posts: ReadonlyArray<Postcondition>,
    returns: ReadonlyArray<ConstraintDescriptor>,
): string[] {
    const out: string[] = [];
    for (const descriptor of returns) out.push(`@Returns ${descriptor.constraint}: ${descriptor.describe()}`);
    for (const post of posts)
        out.push(`@Ensures: ${post.description || '(anonymous closure postcondition)'}`);
    return out;
}

// ---------------------------------------------------------------------------
// The start state from the constructor contract (DEC-130)
// ---------------------------------------------------------------------------

/** How a run builds its receiver when no `subject` is given: generated constructor arguments, through `new`. */
export interface ConstructionPlan {
    /** The constructor argument tuples, generated per position and filtered by the construction `@Requires`. */
    readonly arbitrary: Arbitrary<unknown[]>;
    /** Per-position coverage of the constructor's parameters. */
    readonly coverage: ParameterArbitrary[];
    /** Construct an instance through the class adorn installed, or throw a {@link ConstructionFailure}. */
    readonly construct: (args: unknown[]) => object;
    /** Starvation warnings of the constructor's arguments. */
    readonly warnings: string[];
}

/**
 * A construction that failed during a run (DEC-130): `refused` when the construction refused generated arguments
 * (a generator defect: the run declines), otherwise the finding.
 */
export class ConstructionFailure {
    constructor(
        readonly refused: boolean,
        readonly outcome: OracleOutcome,
    ) {}
}

/**
 * The construction plan for `target`'s instance methods when no `subject` is given (DEC-130), or `undefined` when
 * its constructor cannot be driven: the class is not a construction wrapper (`@Contract()` kept it, so `new` checks
 * nothing and adorn cannot tell what it takes), or it is one with an uncontracted constructor that takes parameters.
 * A wrapper whose constructor takes none is constructed as `new Class()`, unless a contracted ancestor's
 * constructor band governs it: a class with no constructor member of its own forwards its arguments to that
 * ancestor, so the run plans from the ancestor's band, the constructor that actually runs. A `length` of 0 does not
 * say so (`constructor() { super(10) }`, `constructor(...args)` and `constructor(x = 5)` all have it): the class
 * source does. A position that cannot be generated, or an ancestor band that cannot be read, gives a `reason`.
 */
export function planConstruction(
    target: Function,
    gapFill: Arbitrary<unknown>,
): {readonly plan?: ConstructionPlan; readonly reason?: string} | undefined {
    if (!isConstructionWrapper(target)) return undefined;
    const className = target.name || '(anonymous class)';
    let host = findConstructorHost(target);
    let facts = host ? getParameterInstallFacts(host, CONSTRUCTOR_KEY) : undefined;
    // The wrapper whose constructor band the arguments are planned from: a refusal it raises is a generator defect.
    let planned: Function = target;
    if (!facts && target.length === 0) {
        const inherited = inheritedConstructorBand(target, className);
        if (inherited && 'reason' in inherited) return {reason: inherited.reason};
        if (inherited) {
            host = inherited.host;
            facts = inherited.facts;
            planned = inherited.wrapper;
        }
    }
    const contract = host ? getEffectiveContract(host, CONSTRUCTOR_KEY) : undefined;
    let coverage: ParameterArbitrary[] = [];
    let pres: ReadonlyArray<Precondition> = [];
    let posts: ReadonlyArray<Postcondition> = [];
    if (facts && host) {
        const entry: ClassMethodContract = {
            key: CONSTRUCTOR_KEY,
            contract: contract ?? {params: [], pre: [], post: [], installed: true},
            isStatic: true,
            target: host,
        };
        coverage = buildCoverage(entry, gapFill).slice(0, facts.signature);
        while (coverage.length < facts.signature)
            coverage.push(planForPosition([], coverage.length, gapFill));
        pres = getEffectivePreconditions(host, CONSTRUCTOR_KEY);
        posts = getEffectivePostconditions(host, CONSTRUCTOR_KEY);
    } else if (target.length > 0) {
        return undefined;
    }
    const declined = coverage.find(plan => plan.declined);
    if (declined) {
        return {
            reason:
                `${className}.constructor parameter ${declined.index}` +
                `${declined.name ? ` ('${declined.name}')` : ''} could not be generated: ` +
                (declined.note || 'no sound generator'),
        };
    }
    const gate = preconditionGate(buildArgsArbitrary(coverage, gapFill), pres);
    if (gate.declined) return {reason: `${className}.constructor: ${gate.reason}`};
    const ctor = target as new (...args: unknown[]) => object;
    const owner: object = target.prototype;
    const construct = (args: unknown[]): object => {
        const olds = captureOldState(posts, args);
        let instance: object;
        try {
            instance = new ctor(...args);
        } catch (error) {
            throw constructionFailureOf(planned, className, error);
        }
        // The oracle's own check (DEC-034): a postcondition-mode run suppresses the wrapper's assert checks.
        const failure = checkInstanceInvariant(instance, owner);
        if (failure) {
            const field = String(failure.field);
            throw new ConstructionFailure(false, {
                type: 'construction-invariant-violation',
                message:
                    `${className}.constructor left field '${field}' violating ${failure.constraint.constraint} ` +
                    `(${failure.constraint.describe()})`,
                field,
                constraint: failure.constraint.constraint,
            });
        }
        const outcome = evaluatePostconditions(posts, instance, args, olds);
        if (!outcome.ok && outcome.failed) {
            const description = outcome.failed.description || '(anonymous closure postcondition)';
            throw new ConstructionFailure(false, {
                type: 'postcondition-violation',
                message: `construction postcondition "${description}" of ${className} did not hold`,
                postconditionDescription: description,
            });
        }
        return instance;
    };
    return {
        plan: {
            arbitrary: gate.arbitrary!,
            coverage,
            construct,
            warnings: collectWarnings(coverage, gate.warnings).slice(STANDING_WARNINGS.length),
        },
    };
}

/**
 * The constructor band a wrapper with no band of its own inherits (DEC-138): the nearest ancestor construction
 * wrapper with a contracted constructor, which is the constructor its forwarded arguments reach. It inherits only
 * when its original class, and every plain class between it and that ancestor, is a class with no constructor member
 * of its own (read from the class source), so the arguments arrive as they came. `undefined` when no ancestor
 * wrapper has one, or a class on the way declares a constructor that takes no parameters (the class is constructed
 * as `new Class()`); a `reason` when the ancestor band cannot be read: an ancestor wrapper with an uncontracted
 * constructor that takes parameters, a plain class between the two whose own constructor takes parameters and so
 * may not forward them as they came, or a class whose source cannot say whether it declares a constructor (a native
 * class, a class downlevelled to an ES5 function): the run declines rather than guess.
 */
function inheritedConstructorBand(
    target: Function,
    className: string,
):
    | {readonly wrapper: Function; readonly host: object; readonly facts: ParameterInstallFacts}
    | {readonly reason: string}
    | undefined {
    // The first plain class on the way up (the target's original class first) that may not forward its arguments:
    // one with a constructor member of its own that takes parameters (`opaque`), or one whose source cannot say
    // (`unread`). One with a constructor of its own that takes none ends the walk: its body chooses what reaches the
    // ancestor (`constructor() { super(10) }`, `constructor(...args)`), so the target keeps its own empty band.
    let opaque: Function | undefined;
    let unread: Function | undefined;
    for (
        let c: unknown = Object.getPrototypeOf(target);
        typeof c === 'function' && c !== Function.prototype;
        c = Object.getPrototypeOf(c)
    ) {
        if (!isConstructionWrapper(c)) {
            if (opaque !== undefined || unread !== undefined) continue;
            const own = declaresOwnConstructor(c);
            if (own === undefined) unread = c;
            else if (own && c.length === 0) return undefined;
            else if (own) opaque = c;
            continue;
        }
        const host = findConstructorHost(c);
        const facts = host ? getParameterInstallFacts(host, CONSTRUCTOR_KEY) : undefined;
        const name = c.name || '(anonymous class)';
        if (host && facts) {
            if (unread !== undefined) {
                return {
                    reason:
                        `${className} may inherit the contracted constructor of ${name}, but adorn cannot read ` +
                        `whether ${unread.name || '(anonymous class)'} declares a constructor of its own (its ` +
                        `source is not class syntax): pass a subject, or contract ${className}'s constructor`,
                };
            }
            if (opaque === undefined) return {wrapper: c, host, facts};
            return {
                reason:
                    `${className} inherits the contracted constructor of ${name} through ` +
                    `${opaque.name || '(anonymous class)'}, whose constructor takes parameters adorn cannot map to ` +
                    `${name}'s: pass a subject, or contract ${className}'s constructor`,
            };
        }
        if (c.length > 0) {
            return {
                reason:
                    `${className} inherits the constructor of ${name}, which takes parameters but is not ` +
                    `contracted: pass a subject, or contract ${name}'s constructor`,
            };
        }
    }
    return undefined;
}

/**
 * Classify a throw from `new` (DEC-130) by the band the construction wrapper raised it in. Only the `planned`
 * wrapper (the one whose constructor band the arguments were generated from) refusing them is a generator defect: a
 * refusal another wrapper raised in its params or requires band (a base class refusing the arguments the subclass
 * passes to `super(...)`, a contracted class the body constructs) is the class's own bug, reported as a
 * `construction-crash`. An ensures or invariant refusal keeps its own finding type, whichever wrapper raised it.
 */
function constructionFailureOf(planned: Function, className: string, error: unknown): ConstructionFailure {
    const band = constructionBandOf(error);
    const message = error instanceof Error ? error.message : String(error);
    const raisedBy = constructionRaiserOf(error);
    if ((band === 'params' || band === 'requires') && raisedBy !== undefined && raisedBy !== planned) {
        const raiserName = raisedBy.name || '(anonymous class)';
        const raiser = raiserName === className ? `a different class also named ${className}` : raiserName;
        return new ConstructionFailure(false, {
            type: 'construction-crash',
            message:
                `${className}.constructor threw: ${message}. Raised by the construction contract of ` +
                `${raiser} (${band}), not ${className}'s own.`,
        });
    }
    if (band === 'params' || band === 'requires') {
        return new ConstructionFailure(true, {
            type: 'construction-crash',
            message:
                `${className}.constructor refused generated arguments (${band}): ${message}. The generator ` +
                'produced arguments its own contract refuses, a defect in adorn/test, not in the class.',
        });
    }
    if (band === 'invariant') {
        // The wrapper's own invariant refusal carries the field and the constraint as facts (DEC-129).
        const facts = (error as {facts?: {field?: string; constraint?: string}}).facts;
        return new ConstructionFailure(false, {
            type: 'construction-invariant-violation',
            message,
            ...(facts?.field !== undefined ? {field: facts.field} : {}),
            ...(facts?.constraint !== undefined ? {constraint: facts.constraint} : {}),
        });
    }
    if (band === 'ensures') {
        return new ConstructionFailure(false, {type: 'postcondition-violation', message});
    }
    return new ConstructionFailure(false, {
        type: 'construction-crash',
        message: `${className}.constructor threw: ${message}`,
    });
}

/** Where generated constructor arguments ride on a generated argument tuple (DEC-130), out of its elements. */
const CONSTRUCTOR_ARGS = Symbol('adorn.test.constructorArgs');

/** A copy of `values` carrying `constructorArgs`, so they shrink with the tuple and reach the receiver factory. */
export function withConstructorArgs<T extends unknown[]>(values: T, constructorArgs: unknown[]): T {
    const copy = [...values] as T;
    Object.defineProperty(copy, CONSTRUCTOR_ARGS, {value: constructorArgs, enumerable: false});
    return copy;
}

/** The constructor arguments a generated tuple carries, or `undefined`. */
export function constructorArgsOf(values: ReadonlyArray<unknown>): unknown[] | undefined {
    return (values as unknown as Record<symbol, unknown[] | undefined>)[CONSTRUCTOR_ARGS];
}

// ---------------------------------------------------------------------------
// Registry lookups
// ---------------------------------------------------------------------------

function findMethodEntry(target: Function, method: string | symbol): ClassMethodContract | undefined {
    return getContractsForClass(target).filter(e => e.key === method)[0];
}

/**
 * Whether `target[method]` carries a cross-parameter `@Requires` on either key band (instance on the
 * prototype, static on the constructor) — used only to give an accurate decline reason for a method that
 * is contracted by a precondition but has no per-position constraint to recover arity from (finding F).
 */
function methodHasPreconditions(target: Function, method: string | symbol): boolean {
    const proto = target.prototype;
    return (
        (proto ? getEffectivePreconditions(proto, method).length > 0 : false) ||
        getEffectivePreconditions(target, method).length > 0
    );
}

export function instanceFieldContracts(target: Function): ClassFieldContract[] {
    return getFieldContractsForClass(target).filter(f => !f.isStatic);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Invoke the method, returning its result so the postcondition oracle can check it (Phase B). */
export function invoke(receiver: object, method: string | symbol, args: unknown[]): unknown {
    return (receiver as Record<string | symbol, (...a: unknown[]) => unknown>)[method](...args);
}

/** The same three-line duck-type `@Time` and the installer use — a thenable is settled, not read raw. */
function isThenable(value: unknown): boolean {
    return (
        !!value &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as {then?: unknown}).then === 'function'
    );
}

/** fast-check's shrink path for the failing case, when present — the value-free replay coordinate. */
export function counterexamplePathOf(details: fc.RunDetails<[unknown[]]>): string | undefined {
    const path = (details as {counterexamplePath?: string | null}).counterexamplePath;
    return path ? String(path) : undefined;
}

/**
 * Whether a thrown value is an adorn contract violation, as opposed to an error from the method body.
 * adorn's enforcement throws `new Error('Value Error: …')` (`Descriptor.formatMessage`), so the prefix
 * is the tell. Heuristic and tied to that message shape — noted here so it travels if the shape changes.
 * (In postcondition mode the wrapper's own post-check is suppressed, so a throw here is a real method
 * crash or a still-live precondition guard, never a post-check throw — see the module header.)
 */
function isAdornViolation(error: unknown): boolean {
    return (
        error instanceof Error &&
        typeof error.message === 'string' &&
        error.message.startsWith('Value Error:')
    );
}

export function collectWarnings(
    coverage: ReadonlyArray<ParameterArbitrary>,
    extra: ReadonlyArray<string> = [],
): string[] {
    const warnings: string[] = [...STANDING_WARNINGS];
    for (const plan of coverage) {
        if (plan.starved) {
            warnings.push(
                `parameter ${plan.index}${plan.name ? ` ('${plan.name}')` : ''}: generate-and-filter ` +
                    `accepts only ${Math.round((plan.acceptanceRate ?? 0) * 100)}% of candidates — the run ` +
                    'may cover far fewer distinct values than its case count suggests (foundation §7.2).',
            );
        }
    }
    warnings.push(...extra);
    return warnings;
}

function declinedResult(
    target: string,
    method: string,
    isStatic: boolean,
    coverage: ReadonlyArray<ParameterArbitrary>,
    reason: string,
    oraclesChecked: ReadonlyArray<string>,
    oracle: OracleMode,
    free = false,
): FuzzResult {
    return {
        target,
        method,
        isStatic,
        free,
        oracle,
        declined: true,
        reason,
        numRuns: 0,
        coverage,
        invariantsChecked: [],
        oraclesChecked,
        passed: false,
        warnings: [],
    };
}
