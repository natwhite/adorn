/**
 * P1.3 — registry-driven installation.
 *
 * ## The one annotation that replaces the monkey-patch
 *
 * ```ts
 * @Contract()
 * class Task {
 *     test(@StringMinLength(10) message: string) { ... }
 * }
 * ```
 *
 * TypeScript emits member decorators before class decorators:
 *
 * ```js
 * __decorate([__param(0, StringMinLength(10))], Task.prototype, "test", null);
 * Task = __decorate([Contract()], Task);
 * ```
 *
 * By the time `Contract()` runs, two things are true and both matter:
 *
 * 1. **Every constraint on the class has been recorded.** Class decorators run last, so unlike a
 *    parameter decorator, an installer here sees complete metadata — for every method at once,
 *    which is what makes one annotation per class sufficient.
 * 2. **`__decorate`'s trailing `Object.defineProperty(target, key, r)` has already happened.** The
 *    write that used to clobber the wrapper is behind us, so installing with a plain
 *    `defineProperty` is safe and `OverrideObjectDefineProperty` has nothing left to protect
 *    (DEC-005 → P1.4).
 *
 * That second point is the entire justification for the sequencing. Removing the patch first would
 * have broken parameter decorators outright.
 *
 * ## Why class-level and not per-method (plan P1.3, option A1)
 *
 * A per-method `@Validate()` would work equally well mechanically, and is offered below for
 * fine-grained control. `@Contract()` is the recommended form because it does three jobs at once:
 * it installs, it is a marker that lets `getContractedClasses()` exist at all (a `WeakMap` cannot
 * be enumerated — DEC-011), and it is the same class-scoped topology a standard-decorator adapter
 * will need (DEC-003). One annotation, three responsibilities that would otherwise need three.
 *
 * The two differ in **scope, not visibility** — `@Validate()` enumerates its class as well (Q-12,
 * settled at its definition below).
 *
 * ## The cost, stated plainly
 *
 * This is a **breaking change**: `@StringMinLength(10)` alone no longer takes effect. Forgetting
 * `@Contract()` silently disables every contract on the class. The mandatory countermeasure lives
 * in `ContractDiagnostics` and is not optional — see the note there.
 *
 * ## Trust (P3.2 / DEC-008)
 *
 * Both annotations accept `{trust}`, classifying what they install as a `guard` (validates untrusted
 * input; survives production) or an `assert` (internal self-check; stripped in production). It
 * defaults to `guard`, and the gate is evaluated once per call at the top of the wrapper — see
 * {@link enforcementBehavior} and the header of `Configuration.ts` for why a single global boolean
 * was rejected.
 */

import {
    EnablednessGuard,
    getContract,
    getContracts,
    getEffectiveContract,
    getEffectiveContractKeys,
    getEffectiveEnablednessGuards,
    getEffectiveEnablednessKeys,
    getEffectivePostconditionKeys,
    getEffectivePostconditions,
    getEffectivePreconditionKeys,
    getEffectivePreconditions,
    getEffectiveParameterName,
    getEffectiveReturnConstraints,
    getEnablednessKeys,
    getPostconditionKeys,
    getPreconditionKeys,
    markInstalled,
    MethodKey,
    Postcondition,
    Precondition,
    recordParameterInstallFacts,
    registerContractedClass,
    sealMethod,
} from '../../Core/ContractRegistry';
import {ConstraintDescriptor, localizeRejection, redactInputKeys} from '../../Core/Descriptor';
import {detectUnsatisfiableStack} from '../../Core/unsatisfiable';
import {shouldDiscloseValue} from '../../Core/redaction';
import {evaluatePostconditions, postconditionMessage} from '../../Core/Postconditions';
import {captureOldState} from '../../Core/prestate';
import {argumentsReferenced, clauseIdentity} from '../../Core/relations';
import {evaluatePreconditions, preconditionMessage} from '../../Core/Preconditions';
import {evaluateEnabledness, enablednessMessage} from '../../Core/Enabledness';
import {
    applyViolationPolicy,
    ContractTrust,
    resolveTrust,
    shouldEnforce,
    TrustOptions,
    ViolationSite,
} from '../../Core/Configuration';
import {
    buildParameterEnforcement,
    getEffectiveStagedMethodKeys,
    getStagedMethodKeys,
    hasParameterChecks,
    markStagedInstalled,
    ParameterPlan,
} from './ParameterDecoratorFactory';
import {ExtraArgs, resolveExtraArgs} from '../../Core/signature';

/**
 * The options `@Contract()`, `installContracts` and `@Validate()` take: the trust level (DEC-008) and whether a
 * call may pass arguments past a method's signature (DEC-115; `'refuse'` by default).
 */
export interface ContractOptions extends TrustOptions {
    /**
     * `'refuse'` (the default) refuses a call that passes more arguments than the method's signature declares;
     * `'allow'` lets the extra arguments through unchecked.
     */
    readonly extraArgs?: ExtraArgs;
}
import {
    CreateMethodDecorator,
    findMethod,
    InvocationContext,
    installMethodWrapper,
    MethodBehavior,
} from './MethodDecoratorFactory';
import {dismissPendingContracts, noteContractInstalled, reportDiagnostic} from './ContractDiagnostics';
import {
    ErrorFacts,
    getObservationSink,
    nextCallId,
    NOOP_SINK,
    Observation,
    ObservationEvent,
    ObservationSink,
    ownsCompletion,
    RETURN_INDEX,
    ViolationFacts,
} from '../../Core/Observation';
import {ViolationError} from '../../Core/ViolationError';

/**
 * Class decorator that installs every contract recorded against the class, and registers it for
 * projection enumeration.
 *
 * Covers instance methods (recorded against `Class.prototype`) and static methods (recorded against
 * the constructor). Methods with no recorded contracts are left completely untouched — decorating a
 * class costs nothing for its undecorated members.
 *
 * Idempotent: installing twice is a no-op for already-installed methods, so re-applying it or
 * decorating a subclass whose parent is already contracted does not double-wrap.
 */
export function Contract(options?: ContractOptions): ClassDecorator {
    return function (constructor: Function) {
        installContracts(constructor, options);
        return constructor as any;
    } as ClassDecorator;
}

/**
 * The imperative form of {@link Contract}, for classes built without decorator syntax and for
 * tests. Same effect, no decorator involved.
 *
 * `options.trust` classifies every contract on the class (P3.2 / DEC-008). It defaults to `guard`,
 * so contracts survive production unless an author deliberately says they are internal self-checks.
 * `options.extraArgs` (DEC-115) says whether each installed method refuses a call past its signature.
 */
export function installContracts(constructor: Function, options?: ContractOptions): void {
    if (typeof constructor !== 'function') {
        throw new TypeError('@Contract() must be applied to a class');
    }

    const trust = resolveTrust(options);
    const extraArgs = resolveExtraArgs(options && options.extraArgs, '@Contract()');

    registerContractedClass(constructor);

    // Statics are recorded against the constructor itself, instance methods against the prototype. An install
    // error leaves no pending "not annotated with @Contract()" warning behind: the class is annotated, and the
    // error says what is wrong (FINAL2-B F5).
    try {
        installOn(constructor, trust, extraArgs);
        if (constructor.prototype) installOn(constructor.prototype, trust, extraArgs);
    } catch (error) {
        dismissPendingContracts(constructor);
        if (constructor.prototype) dismissPendingContracts(constructor.prototype);
        throw error;
    }
}

/**
 * Per-method opt-in (plan P1.3, option A2).
 *
 * Installs the contracts for exactly the method it is written on. Useful when a class should not be
 * wholesale-annotated, and it is the shape that composes with other method decorators.
 *
 * ## It registers its class for enumeration (Q-12, settled)
 *
 * It did not, originally: `@Contract()` was the sole enumeration marker, so `getContractedClasses()`
 * meant *"deliberately published"* and a class carrying only `@Validate()` was enforced yet absent
 * from documentation and fuzzing. That was defensible — but it made adorn enforce a guarantee it
 * would not admit to, and *silently missing from a generated artifact* is the failure the plan
 * singles out as worse than being unenforced, because nothing ever throws to reveal it (plan §8).
 * Anything adorn enforces must be describable.
 *
 * So **installation implies enumeration**, and `getContractedClasses()` now means "classes adorn has
 * installed enforcement on". The two annotations differ in *scope*, not in visibility: `@Contract()`
 * covers a class, `@Validate()` covers one method. A sibling method that `@Validate()` does not cover
 * still appears in the artifact — correctly flagged `installed: false`, which is a far more useful
 * document than one silently omitting the whole class.
 *
 * Suppressing a class from a generated artifact is a projection-level concern; an enforcement
 * decorator is the wrong lever for it.
 */
export function Validate(options?: ContractOptions): MethodDecorator {
    const trust = resolveTrust(options);
    const extraArgs = resolveExtraArgs(options && options.extraArgs, '@Validate()');

    return function (target: object, propertyKey: MethodKey, descriptor: PropertyDescriptor) {
        const original = descriptor && descriptor.value;
        if (typeof original !== 'function') {
            throw new TypeError(
                `@Validate() must be applied to a method; ${String(propertyKey)} is not one.`,
            );
        }

        // Q-12: registered whether or not anything is installed below, matching `@Contract()`,
        // which enumerates a constraint-free class too. Enumeration marks intent to be visible; a
        // method whose constraints have not been written yet should not make its class vanish.
        registerOwningClass(target);

        if (isInstalled(target, propertyKey)) return descriptor;

        // Both postcondition bands are read effectively (inheritance-aware): the `@Ensures` closure
        // band AND the reified `@Returns` descriptor band (DEC-033). Because `@Validate()` runs at
        // member-decoration time, it only sees clauses that recorded first — i.e. `@Ensures`/`@Returns`/
        // `@Requires`/`@EnabledWhen` must sit *below* `@Validate()` in source. One written above it is
        // refused when it records (DEC-120), never stated and left unenforced. Class-level `@Contract()`
        // runs last and has no such ordering rule.
        const pres = getEffectivePreconditions(target, propertyKey);
        const guards = getEffectiveEnablednessGuards(target, propertyKey);
        const posts = getEffectivePostconditions(target, propertyKey);
        const returns = getEffectiveReturnConstraints(target, propertyKey);
        if (
            !hasParameterChecks(target, propertyKey) &&
            pres.length === 0 &&
            guards.length === 0 &&
            posts.length === 0 &&
            returns.length === 0
        ) {
            // Nothing recorded. Returning the descriptor untouched keeps `@Validate()` harmless on
            // a method that has neither parameter constraints nor pre/postconditions/guards. It is sealed
            // (DEC-120): a clause recorded afterwards comes from a decorator written above `@Validate()`,
            // which this installer has already run past, so it is refused rather than left unenforced.
            sealMethod(target, propertyKey);
            return descriptor;
        }
        // The parameter checks and the signature (DEC-115), planned once, the wrapper built, and what is installed
        // recorded (DEC-120). Every step that can refuse is inside the `try`, the decoration included.
        let built: ReturnType<typeof buildParameterEnforcement>;
        let result: PropertyDescriptor;
        try {
            built = buildParameterEnforcement(target, propertyKey, original, extraArgs);
            refuseReadsPastSignature(target, propertyKey, built.plan, pres, posts);

            // If an INNER `@Observe` already owns the `{kind:'completed'}` emit, enforcement must not emit a
            // second one (plan §5). Detected here off the method being wrapped — zero per-call cost.
            const observed = ownsCompletion(original);
            const decorate = CreateMethodDecorator(
                enforcementBehavior(
                    built.enforce,
                    pres,
                    guards,
                    posts,
                    returns,
                    target,
                    propertyKey,
                    trust,
                    observed,
                ),
            );
            result = (decorate(target, propertyKey, descriptor as any) || descriptor) as PropertyDescriptor;
        } catch (error) {
            // `@Validate()` was written: the install error, not the missing-annotation warning, says what is wrong.
            dismissPendingContracts(target, propertyKey);
            throw error;
        }
        const {plan} = built;

        // What is installed, recorded once the wrapper is built (DEC-120, FINAL2-A F2).
        recordInstalled(target, propertyKey, plan, pres, guards, posts, returns, trust);
        noteInstalled(target, propertyKey);
        return result as any;
    } as MethodDecorator;
}

/**
 * Register the class owning a decorated member.
 *
 * A method decorator is handed the prototype for an instance method and the constructor itself for a
 * static — the same two key bands `getContractsForClass` exists to reconcile (Q-9). Enumeration keys
 * on the constructor in both cases.
 */
function registerOwningClass(target: object): void {
    const constructor =
        typeof target === 'function'
            ? (target as Function)
            : target && (target as {constructor?: Function}).constructor;

    if (typeof constructor === 'function') registerContractedClass(constructor);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * Install on one host object — a constructor (statics) or a prototype (instance methods).
 *
 * The set of methods to install is the union of two sources: the `ContractRegistry`, which holds
 * reified `ConstraintDescriptor`s, and the adapter's staging table, which holds hand-written
 * `CreateSimpleDecorator` closures the registry cannot represent. Both must be installed or the
 * legacy authoring form would silently stop working.
 *
 * ## Overrides that declare nothing (DEC-022, Q-15)
 *
 * Own-scoped enumeration is precisely how an override used to escape enforcement. A subclass that
 * overrides a contracted method **without decorating it** has no own entry in either source, so no
 * key was collected, nothing was installed, and the override — which shadows the base's wrapper —
 * ran unchecked. Overriding a contracted method was a silent way to delete its contract.
 *
 * So the chain is consulted as well, and a key found only on an ancestor is installed **when this
 * host owns the method**. That own-ness test is doing real work in both directions:
 *
 * - **Owned (an override).** The base's wrapper is shadowed and unreachable, so a wrapper must be
 *   installed here or the inherited constraints are lost. `planChecks` resolves them effectively,
 *   so this class is checked against its ancestors' constraints plus any of its own.
 * - **Not owned (plain inheritance).** The base's own wrapper is still what a call reaches through
 *   the prototype chain, so it is already enforced. Installing anyway would double-check every
 *   inherited constraint and — worse — conjure an own property onto a prototype that had none,
 *   changing `Object.getOwnPropertyNames` and re-attributing violation messages from the declaring
 *   class to the inheriting one. Enforcing an inherited implementation is the declaring class's job.
 *
 * A key that is owned but is not a plain method (an accessor, or a value that is not a function) is
 * skipped rather than throwing: the recorded constraint belongs to an ancestor, so the
 * "no such method" diagnostic below would blame a declaration the author of *this* class never
 * wrote. Own keys keep the existing throw, because there the blame is correct.
 */
function installOn(host: object, trust: ContractTrust, extraArgs: ExtraArgs): void {
    const own = new Set<MethodKey>();
    getContracts(host).forEach((_contract, key) => own.add(key));
    getStagedMethodKeys(host).forEach(key => own.add(key));
    getPostconditionKeys(host).forEach(key => own.add(key));
    getPreconditionKeys(host).forEach(key => own.add(key));
    getEnablednessKeys(host).forEach(key => own.add(key));

    const keys = new Set<MethodKey>(own);

    const inherited = new Set<MethodKey>();
    getEffectiveContractKeys(host).forEach(key => inherited.add(key));
    getEffectiveStagedMethodKeys(host).forEach(key => inherited.add(key));
    getEffectivePostconditionKeys(host).forEach(key => inherited.add(key));
    getEffectivePreconditionKeys(host).forEach(key => inherited.add(key));
    getEffectiveEnablednessKeys(host).forEach(key => inherited.add(key));

    inherited.forEach(key => {
        if (own.has(key)) return;
        if (!overridesMethod(host, key)) return;
        keys.add(key);
    });

    if (keys.size === 0) return;

    keys.forEach(key => installMethod(host, key, trust, extraArgs));
}

/** Whether `host` itself declares `key` as a plain method, shadowing anything inherited. */
function overridesMethod(host: object, key: MethodKey): boolean {
    const descriptor = Object.getOwnPropertyDescriptor(host, key);
    return !!descriptor && typeof descriptor.value === 'function';
}

function installMethod(host: object, key: MethodKey, trust: ContractTrust, extraArgs: ExtraArgs): void {
    if (isInstalled(host, key)) return;

    const original = findMethod(host, key);
    if (!original) {
        throw new TypeError(
            `adorn: @Contract() found constraints recorded for '${String(key)}' but no such method ` +
                'exists on the class. If this is an arrow-function class property it is an instance ' +
                'field and cannot be contracted (plan P1.6 / Tier 2).',
        );
    }

    const pres = getEffectivePreconditions(host, key);
    const guards = getEffectiveEnablednessGuards(host, key);
    const posts = getEffectivePostconditions(host, key);
    const returns = getEffectiveReturnConstraints(host, key);
    if (
        !hasParameterChecks(host, key) &&
        pres.length === 0 &&
        guards.length === 0 &&
        posts.length === 0 &&
        returns.length === 0
    )
        return;
    // The parameter checks and the signature (DEC-115), planned once; what is installed is recorded (DEC-120) only
    // once the wrapper is in place, so a failed install leaves no facts claiming enforcement (FINAL2-A F2).
    const {enforce, plan} = buildParameterEnforcement(host, key, original, extraArgs);
    refuseReadsPastSignature(host, key, plan, pres, posts);

    // GAP-20 (round-3 §3): warn at install if a parameter stacks a container constraint with an
    // `@OneOf`/`@Const` — an always-false, unsatisfiable conjunction that projects a plausible schema.
    warnUnsatisfiableStacks(host, key);

    // An inner `@Observe` (applied before the class decorator ran) already owns the completed emit;
    // enforcement then defers its own so the sink sees `completed` once (plan §5). Zero per-call cost.
    const observed = ownsCompletion(original);
    installMethodWrapper(
        host,
        key,
        enforcementBehavior(enforce, pres, guards, posts, returns, host, key, trust, observed),
    );
    recordInstalled(host, key, plan, pres, guards, posts, returns, trust);
    noteInstalled(host, key);
}

/**
 * Record what the wrapper just installed enforces (DEC-113, DEC-115, DEC-120): the parameter plan, and the stacks,
 * clauses, guards and trust it was built from. A contract snapshot reads this record, not the registry's later
 * state, so it states what was installed. Called only after the wrapper is in place (FINAL2-A F2): an install that
 * throws leaves no record, so nothing claims enforcement that is not there.
 */
function recordInstalled(
    host: object,
    key: MethodKey,
    plan: ParameterPlan,
    pres: ReadonlyArray<Precondition>,
    guards: ReadonlyArray<EnablednessGuard>,
    posts: ReadonlyArray<Postcondition>,
    returns: ReadonlyArray<ConstraintDescriptor>,
    trust: ContractTrust,
): void {
    const contract = getEffectiveContract(host, key);
    recordParameterInstallFacts(host, key, {
        arity: plan.arity,
        closureIndices: plan.closureIndices,
        signature: plan.signature,
        extraArgs: plan.extraArgs,
        installed: {
            // Each stack with the declared name in force at install (DEC-125): the snapshot keys names off this.
            params: contract
                ? contract.params
                      .filter(p => p.constraints.length > 0)
                      .map(p => ({...p, name: getEffectiveParameterName(host, key, p.index)}))
                : [],
            optionalIndices: plan.optionalIndices,
            pres,
            guards,
            posts,
            returns,
            inputTrust: trust,
            outputTrust: POSTCONDITION_TRUST,
        },
    });
}

/**
 * Refuse, at install, a reified `@Requires`/`@Ensures` relation that reads an argument past an exact signature
 * (DEC-119, mirroring DEC-118's rule for `contract()`). Under `extraArgs: 'refuse'` such an argument is `undefined`
 * in every accepted call, so the clause is decided by absence alone. A closure clause cannot be read, and a
 * consumer's relation reports no references, so only the built-in vocabulary is checked.
 */
function refuseReadsPastSignature(
    host: object,
    key: MethodKey,
    plan: ParameterPlan,
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
): void {
    if (plan.extraArgs !== 'refuse') return;
    const max = plan.signature;
    const bands: ReadonlyArray<[string, ReadonlyArray<Precondition | Postcondition>]> = [
        ['@Requires', pres],
        ['@Ensures', posts],
    ];
    for (const [band, clauses] of bands) {
        for (const clause of clauses) {
            if (!clause.relation) continue;
            const past = argumentsReferenced(clause.relation).find(i => i >= max);
            if (past === undefined) continue;
            const member = typeof key === 'symbol' ? key.toString() : String(key);
            throw new TypeError(
                `adorn: a ${band} clause on ${ownerNameOf(host)}.${member} reads Arg(${past}), but the method's signature ` +
                    `has ${max} typed parameter${max === 1 ? '' : 's'} and refuses extra arguments, so that argument is ` +
                    `undefined in every call it accepts (DEC-115, DEC-119). Type parameter ${past}, or opt out with ` +
                    "@Contract({extraArgs: 'allow'}).",
            );
        }
    }
}

/**
 * GAP-20 (round-3 §3) — warn, at install time, when a parameter stacks a **container** constraint
 * (`@ArrayOf`/`@Dictionary`/`@Shape`, projecting `type:'array'|'object'`) with an `@OneOf`/`@Const`
 * (projecting `enum`/`const` of JSON **primitives**). The conjunction is *always* unsatisfiable — no
 * value is both an array/object AND `===` a primitive member — so the parameter rejects 100% of inputs
 * (including `[]`), yet it compiles and projects a plausible `{type:'array', enum:[…], items:…}`. The
 * wrong spelling (two flat decorators) is the more natural one; the fix pushes the enum *inside* the
 * container: `@ArrayOf(EnumContracts.OneOf([...]))`.
 *
 * Report-only and dev-gated (via `reportDiagnostic`), and it reads only descriptor `schema()` fragments —
 * no decorator knowledge (DEC-012). Fires at install because the full per-parameter stack does not exist
 * until `@Contract()` runs (the same reason the missing-`@Contract` diagnostic is deferred).
 */
function warnUnsatisfiableStacks(host: object, key: MethodKey): void {
    const contract = getEffectiveContract(host, key);
    if (!contract) return;
    for (const parameter of contract.params) {
        const pair = detectUnsatisfiableStack(parameter.constraints);
        if (!pair) continue;
        const owner = ownerNameOf(host);
        const member = typeof key === 'symbol' ? key.toString() : String(key);
        const name = parameter.name ? `'${parameter.name}'` : `#${parameter.index}`;
        reportDiagnostic(
            'ADN0002',
            `[adorn] Unsatisfiable constraint stack on ${owner}.${member} parameter ${name}: ` +
                `\`${pair[0]}\` (a container) stacked with \`${pair[1]}\` (a primitive enum/const) can never ` +
                'be satisfied — the two are conjoined, so no value is both a container AND a member, and the ' +
                'parameter rejects every input (including []).\n' +
                `  Fix — put the enum INSIDE the container, e.g. @ArrayOf(EnumContracts.OneOf([...])).\n` +
                '  (adorn development-mode diagnostic; silenced in production / setContractDiagnosticsEnabled(false).)',
        );
    }
}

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
const POSTCONDITION_TRUST: ContractTrust = 'assert';

/**
 * The combined enforcement `MethodBehavior`: gate → check preconditions → `proceed()` → check
 * postconditions. Any part may be absent — a method may carry only parameter constraints, only
 * postconditions (of either band), or any mix.
 *
 * **Two postcondition bands run after `proceed()` (DEC-033):** the reified `@Returns` descriptor band
 * (`returns`) and the `@Ensures` closure band (`posts`). Both are checked against the *same* settled
 * value, under the *same* single {@link POSTCONDITION_TRUST} gate and the *same* callee-blamed
 * {@link ViolationSite} — no new trust machinery. **Cross-band ordering is pinned reified-first:** the
 * descriptor band is checked before the closure band, so when a call breaks both the more precise,
 * projectable, groupable guarantee is the one reported first (first-failure-wins across the two bands).
 *
 * **Each gate is evaluated once per call, not once per predicate** (plan P3.2). Preconditions run
 * under the method/class `trust`; postconditions run under {@link POSTCONDITION_TRUST}. They are
 * separate gates so that in production a default class keeps its `guard` preconditions while stripping
 * its `assert` postconditions — which is the whole point of the blame-sets-trust default.
 *
 * The two {@link ViolationSite}s are built here, at install time, because they are fixed for the life
 * of the wrapper; per-call name resolution would put string work on the hot path for something that
 * only matters when a violation fires. They differ only in `trust` and `blame`.
 *
 * `proceed()` stays **outside** every `try` — a failure thrown by the method itself is not adorn's,
 * must not be routed through the violation policy, and must not have its stack rewritten. A throw
 * therefore skips both postcondition bands entirely (there is no return value to check) and propagates
 * untouched; only the checks are guarded (plan §5).
 *
 * ## Observation emission is strictly additive (O1b, DEC-035/DEC-036)
 *
 * When — and only when — an {@link ObservationSink} is installed, this weave *also* emits structured
 * telemetry around the unchanged check flow: a value-free `{kind:'violation'}` event for a
 * precondition **and** both postcondition bands, and a `{kind:'completed'}` event when the call
 * settles. The emission is a non-authoritative **side-channel**: it fires *before and independent of*
 * `applyViolationPolicy` (a sink is not a `ViolationHandler` — it cannot influence control flow), fires
 * under `'warn'` and a suppressing handler alike, and a sink that throws is contained so it can never
 * become the method's failure. The uninstalled path is one `===` compare and byte-for-byte identical to
 * the pre-O1b flow — no `Observation` built, no allocation, no behaviour change. "Seeing ≠ emitting":
 * the reified `@Returns` band carries full {@link ViolationFacts} from its descriptor while an
 * `@Ensures` closure degrades to a low-fidelity `_OTHER` fact, and the emitted `error.message` is the
 * already-redacted-by-default violation message (DEC-030), never a raw value.
 */
function enforcementBehavior(
    enforce: ((context: InvocationContext) => void) | undefined,
    pres: ReadonlyArray<Precondition>,
    guards: ReadonlyArray<EnablednessGuard>,
    posts: ReadonlyArray<Postcondition>,
    returns: ReadonlyArray<ConstraintDescriptor>,
    host: object,
    key: MethodKey,
    trust: ContractTrust,
    observed: boolean = false,
): MethodBehavior {
    const owner = ownerNameOf(host);
    const member = typeof key === 'symbol' ? key.toString() : String(key);

    const callerSite: ViolationSite = {owner, member, trust, blame: 'caller'};
    const calleeSite: ViolationSite = {owner, member, trust: POSTCONDITION_TRUST, blame: 'callee'};

    // Built once at install time, like the sites: the structural facts of this method, fixed for the
    // life of the wrapper. `parameters` stays empty in O1b — the per-parameter disclosure resolver is
    // O1c; the violation event carries the offending parameter's facts directly on `ViolationFacts`.
    const siteObservation: Observation = {
        owner,
        member,
        name: `${owner}.${member}`,
        isStatic: typeof host === 'function',
        detail: 'always',
        kind: 'internal',
        parameters: [],
    };
    // Frozen so an event handed to a sink cannot mutate the shared, per-install facts.
    Object.freeze(siteObservation.parameters);
    Object.freeze(siteObservation);

    // The `@Requires` closure band makes the before-call cross-parameter stage live.
    const hasPreChecks = pres.length > 0;
    // The `@EnabledWhen` state-guard band makes the before-call enabledness stage live (DEC-089).
    const hasEnablednessChecks = guards.length > 0;
    // Either postcondition band makes the after-call stage live.
    const hasPostChecks = posts.length > 0 || returns.length > 0;

    return function (context, proceed) {
        // The one branch the uninstalled path pays — a single reference compare (plan §4a).
        const sink = getObservationSink();
        const observing = sink !== NOOP_SINK;
        // ONE correlation id per invocation (Q-27), minted only when observing so the uninstalled path
        // stays allocation-free. It is stamped on every event THIS wrapper emits — the violation(s) and,
        // when it owns the emit, the completion — so a sink can correlate them to this invocation. It is
        // deliberately NOT shared with an inner `@Observe`'s span: that is a different wrapper at a
        // different nesting level (a precondition throws before the span opens; a postcondition after it
        // settles), so cross-wrapper correlation is out of scope (DEC-046) and carries a distinct id.
        const callId = observing ? nextCallId() : 0;
        // Emitter for a postcondition-band violation, or `undefined` when unobserved so the check
        // functions run byte-for-byte as before. Allocated only when a sink is installed. Violations
        // always emit while observing — they are never suppressed by the completed-emit reconciliation.
        const observeViolation = observing
            ? (facts: ViolationFacts, error: unknown) =>
                  emitViolation(sink, siteObservation, facts, error, callId)
            : undefined;
        // Whether THIS wrapper owns the `{kind:'completed'}` emit. Suppressed when an inner `@Observe`
        // already owns it (plan §5) — the sole thing `observed` changes; checks and violations are
        // untouched, so contract semantics and the Fuzzing-Phase-B no-drift behaviour are preserved.
        const observeCompletions = observing && !observed;

        // --- preconditions ---------------------------------------------------
        // Reified per-position constraints AND cross-parameter `@Requires` both run here, before the
        // call, under the same caller-blaming `trust` gate (a precondition guards untrusted input).
        if ((enforce || hasPreChecks || hasEnablednessChecks) && shouldEnforce(trust)) {
            if (enforce) {
                try {
                    enforce(context);
                } catch (violation) {
                    // Side-channel: emitted before, and independent of, the policy. A reified precondition
                    // throws a ViolationError carrying facts; a hand-written closure (SMELL-14) is invisible
                    // here and emits nothing, exactly as it is invisible to every projection.
                    if (observing && violation instanceof ViolationError) {
                        emitViolation(
                            sink,
                            siteObservation,
                            {...violation.facts, trust, blame: 'caller'},
                            violation,
                            callId,
                        );
                    }
                    // Rethrows unless the configured policy suppresses it ('warn', or a handler that
                    // returns). Suppression falls through deliberately: 'warn' stages a contract over
                    // live traffic, so the call must still happen.
                    applyViolationPolicy(violation, callerSite);
                }
            }
            // Cross-parameter `@Requires` — checked after the per-position constraints so a specific
            // parameter violation is reported first. Same caller blame; low-fidelity facts (a closure
            // carries no identity, SMELL-14), so it degrades to `_OTHER` exactly as `@Ensures` does.
            if (hasPreChecks) checkPreconditions(pres, context.args, callerSite, observeViolation);
            // `@EnabledWhen` state guards (DEC-089) — run LAST in the pre-call gate, on already-validated
            // args, so a guard only ever sees well-formed input (fewer spurious guard throws) and the
            // ordering matches the driver model "generate arg-valid inputs, THEN check enabledness against
            // state". Reads the receiver (`context.thisArg`), the one thing a `@Requires` cannot.
            if (hasEnablednessChecks) {
                checkEnabledness(guards, context.thisArg, context.args, callerSite, observeViolation);
            }
        }

        // Nothing to check after the call, or postconditions are stripped in this build.
        if (!hasPostChecks || !shouldEnforce(POSTCONDITION_TRUST)) {
            if (!observeCompletions) return proceed();
            // proceed() stays outside every try; the completion is observed without altering the
            // returned value (a sync throw propagates untouched and is not a completed event here).
            const started = now();
            const result = proceed();
            return observeCompletion(sink, siteObservation, started, result, callId);
        }

        // Pre-state snapshot (axiform §9): capture BEFORE `proceed()` runs the body, so a postcondition's
        // `old` reflects entry-state even when the body mutates an argument. Captured here, after the
        // precondition gate (which does not mutate args) and before the call; threaded into both post paths.
        const olds = captureOldState(posts, context.args);

        const started = observeCompletions ? now() : 0;
        // Outside the try — see the header. A method throw skips postconditions and propagates.
        const result = proceed();

        if (isThenable(result)) {
            // Await the settled value, then check — mirroring `@Time`'s thenable handling. A REJECTED
            // promise is not caught here, so it skips both bands and propagates (the async twin of the
            // sync-throw rule); an async violation surfaces as a rejected Promise carrying the
            // postcondition Error, which is the correct shape.
            const checked = Promise.resolve(result).then(value => {
                // Reified band first (DEC-033), then the closure band — see the header.
                checkReturnConstraints(returns, value, calleeSite, observeViolation);
                checkPostconditions(posts, value, context.args, calleeSite, observeViolation, olds);
                return value;
            });
            // Observe the settled outcome of the checked promise without changing what is returned.
            if (observeCompletions) observeSettledPromise(sink, siteObservation, started, checked, callId);
            return checked;
        }

        // Observables and other non-thenable objects are checked as the raw value (rxjs is gone —
        // DEC-019; real settling is deferred, plan §5).
        checkReturnConstraints(returns, result, calleeSite, observeViolation);
        checkPostconditions(posts, result, context.args, calleeSite, observeViolation, olds);
        if (observeCompletions)
            emitCompleted(sink, siteObservation, now() - started, 'returned', true, callId);
        return result;
    };
}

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
function checkReturnConstraints(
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
function checkPreconditions(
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
function checkEnabledness(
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
function checkPostconditions(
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
const OTHER_CONSTRAINT = '_OTHER';

/**
 * Hand one event to the sink's `record`, guarded. A telemetry sink that throws must never become the
 * method's failure (plan §6): the throw is swallowed here, and `record` being absent is a no-op.
 */
function recordObservation(sink: ObservationSink, event: ObservationEvent): void {
    try {
        if (sink.record) sink.record(event);
    } catch {
        // Contained: enforcement is authoritative, observation is not.
    }
}

/** Emit one value-free `{kind:'violation'}` event, deriving `error.type` from the constraint identity. */
function emitViolation(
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
function emitCompleted(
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
function observeCompletion(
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
function observeSettledPromise(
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
function violationErrorFacts(error: unknown, constraint: string): ErrorFacts {
    const type = constraint && constraint !== OTHER_CONSTRAINT ? `adorn.${constraint}` : OTHER_CONSTRAINT;
    return {type, message: errorMessage(error), stack: errorStack(error)};
}

/** Structured facts for an arbitrary thrown value: its `name`, or `_OTHER` when it has none. */
function toErrorFacts(error: unknown): ErrorFacts {
    if (error && typeof error === 'object') {
        const named = (error as {name?: unknown}).name;
        const type = typeof named === 'string' && named ? named : OTHER_CONSTRAINT;
        return {type, message: errorMessage(error), stack: errorStack(error)};
    }
    return {type: OTHER_CONSTRAINT, message: String(error)};
}

function errorMessage(error: unknown): string | undefined {
    const message = error && (error as {message?: unknown}).message;
    return typeof message === 'string' ? message : undefined;
}

function errorStack(error: unknown): string | undefined {
    const stack = error && (error as {stack?: unknown}).stack;
    return typeof stack === 'string' ? stack : undefined;
}

/**
 * Highest-resolution monotonic clock available, for the `completed` event's `durationMs`. Matches the
 * clock `@Time`/`settle` read (`performance.now()` where available, `Date.now()` otherwise).
 */
function now(): number {
    const perf = typeof performance !== 'undefined' ? performance : undefined;
    if (perf && typeof perf.now === 'function') return perf.now();
    return Date.now();
}

/**
 * The same three-line duck-type `@Time` uses (`Time.ts`). A thenable is checked after it settles, not
 * as the Promise object — reading `result.id` off a Promise is "a number that looks like an answer".
 */
function isThenable(value: unknown): boolean {
    return (
        !!value &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof (value as {then?: unknown}).then === 'function'
    );
}

function ownerNameOf(host: object): string {
    if (typeof host === 'function') return (host as Function).name || '<anonymous class>';
    const constructor = host && (host as {constructor?: Function}).constructor;
    return (constructor && constructor.name) || '<anonymous class>';
}

/**
 * Which `(host, key)` pairs already carry a wrapper.
 *
 * Kept here rather than inferred from `MethodContract.installed`, because a method contracted only
 * through `CreateSimpleDecorator` closures has no registry entry at all — and creating a phantom,
 * parameter-less entry just to hold a boolean would put a method into `getContracts()` that a
 * documentation projection would then render as "contracted, no constraints". The registry should
 * describe contracts it can actually represent.
 */
const installedByHost = new WeakMap<object, Set<MethodKey>>();

function isInstalled(host: object, key: MethodKey): boolean {
    const keys = installedByHost.get(host);
    return !!keys && keys.has(key);
}

function noteInstalled(host: object, key: MethodKey): void {
    let keys = installedByHost.get(host);
    if (!keys) {
        keys = new Set<MethodKey>();
        installedByHost.set(host, keys);
    }
    keys.add(key);

    // Only flip the registry's flag where the registry actually holds this method; see above.
    if (getContract(host, key)) markInstalled(host, key);

    markStagedInstalled(host, key);
    noteContractInstalled(host, key);
}
