/**
 * P1.3 — parameter decorators **record**; they no longer install.
 *
 * ## What changed and why
 *
 * The previous implementation did everything in the parameter decorator: it stamped
 * `parameterDecorated` / `parameterDecorators` expandos onto the method object, built a wrapper,
 * assigned it with `target[propertyKey] = wrapper`, and then armed a one-shot global patch of
 * `Object.defineProperty` so that `__decorate`'s trailing write would not immediately undo the
 * assignment (DEC-005).
 *
 * That last step is the tell. A parameter decorator's return value is ignored by the language, so
 * it has no legitimate way to change what a method *is* — the patch was the only thing making it
 * appear to work, at the cost of monkey-patching a global.
 *
 * So the responsibility is split:
 *
 * - **here** — record the constraint against `(target, propertyKey, parameterIndex)`;
 * - **`ContractInstaller`** — a class-level `@Contract()` that runs *after* all member decoration
 *   and installs one wrapper per contracted method (P1.3 option A1).
 *
 * Nothing is written to the method object any more, so there is nothing for `__decorate` to clobber
 * and nothing to patch. That is what unblocks P1.4.
 *
 * ## Two recording paths, deliberately
 *
 * - {@link ParameterDecoratorFactory.CreateConstraintDecorator} takes a `ConstraintDescriptor` and
 *   records it in the `ContractRegistry`. This is the path that makes a contract **data** — it is
 *   what documentation, schema, and fuzzing projections read (DEC-006).
 * - {@link ParameterDecoratorFactory.CreateSimpleDecorator} takes a hand-written closure and is
 *   kept because it is the library's existing public authoring surface. A closure carries no
 *   identity and no params, so `ContractRegistry` rejects it by design (bare predicates are refused
 *   there explicitly). It is therefore staged in an adapter-local table instead.
 *
 *   **Consequence, stated rather than hidden:** a `CreateSimpleDecorator` constraint is enforced
 *   exactly as before, but it is *invisible to every projection*. That is not a gap to be plugged
 *   later; it is ISSUES.md Q-3 showing up in the API. Anything that wants to be documented or
 *   fuzzed must be authored as a descriptor.
 *
 * ## Signature capture — BUG-14
 *
 * Install time is also where parameter **names** and **types** are written to the registry. That is
 * not an arbitrary home for it: `planChecks` recovers the names in order to build violation messages,
 * so recording them from the same array is what makes the runtime error and the generated document
 * literally one source rather than two recoveries that happen to agree. Before this, the registry had
 * a writer (`setParameterMetadata`) that nothing in production ever called, so a single declaration
 * produced an error naming `sku` and a document naming `arg0`.
 *
 * See {@link captureSignature} for what is recorded, what is deliberately not guessed when the
 * toolchain supplies no types, and how much of Q-10's arity problem falls out of it.
 *
 * ## Evaluation order — SMELL-11, now settled deliberately
 *
 * `__decorate` applies its decorator array back-to-front, so decorators arrive here in **reverse**
 * declaration order: the last parameter registers first, and stacked decorators on one parameter
 * arrive bottom-up. The old design inherited that ordering implicitly into enforcement, so with
 * several arguments invalid it was the *highest-index* parameter that got reported.
 *
 * Both record sites therefore normalise to **declaration order** as they write — the registry via
 * `recordParameterConstraint(..., 'prepend')`, the staging table via `unshift`. That is the order a
 * reader of the signature expects, and it is the order documentation lists constraints in, so
 * enforcement and projection agree. This is a deliberate behavioural change, not an inherited
 * accident.
 *
 * **SMELL-13, and why normalisation moved from plan time to record time.** P1.3 originally reversed
 * at plan time inside {@link buildParameterEnforcement}, which fixed enforcement but left the stored
 * arrays backwards — so `@GreaterThanEqual(100) @LessThanEqual(1000)` enforced GTE-first while every
 * projection reading the registry documented LTE-first. Normalising as we record fixes both from one
 * place, and `__decorate`'s ordering stays known only to this adapter, exactly as DEC-015 requires.
 */

import {askToWrite, askedOnApply} from '../../Core/callRecorder';
import {ConstraintDescriptor, localizeRejection, redactInputKeys} from '../../Core/Descriptor';
import {
    assertDistinctParameterNames,
    assertNotInstalled,
    getAnnotatedParameterIndices,
    getContract,
    getEffectiveContract,
    getEffectiveParameterName,
    getEffectiveParameterOptional,
    getParameterSensitivity,
    getTypedParameterIndices,
    classOfConstructorHost,
    MethodContract,
    MethodKey,
    parameterSite,
    recordParameterConstraint,
    recordParsedParameterNames,
    setParameterMetadata,
} from '../../Core/ContractRegistry';
import {notePendingContract, reportDiagnostic} from './ContractDiagnostics';
import {ExtraArgs, passedCount, signatureFacts, signatureMessage} from '../../Core/signature';
import {
    DecoratorFactory,
    parseConstructorParameters,
    parseParameters,
    ParsedParameters,
} from '../../Core/common';
import {parameterNameOf} from '../../Core/parameterNames';
import {InvocationContext} from './MethodDecoratorFactory';
import {shouldDiscloseValue} from '../../Core/redaction';
import {ViolationError, ViolationFactsSource} from '../../Core/ViolationError';

/**
 * Object handed to a {@link ParamDeco} closure. Unchanged from the original design — this is public
 * authoring surface and the fields are load-bearing for existing error messages.
 */
export interface ParamObject<T> {
    objectName: string;
    funcName: string;
    paramName: string;
    value: T;
    signature: string;
}

/** A hand-written parameter check. Throws to signal a violation. */
export type ParamDeco<T = any> = (params: ParamObject<T>) => void;

/**
 * The legacy parameter-decorator signature. `propertyKey` is `undefined` on a constructor parameter (DEC-128), so
 * one decorator types a method parameter and a constructor parameter alike.
 */
export type AdornParameterDecoratorFn = (
    target: any,
    propertyKey: string | symbol | undefined,
    parameterIndex: number,
) => void;

// ---------------------------------------------------------------------------
// Adapter-local staging for hand-written closures
// ---------------------------------------------------------------------------

interface StagedCheck {
    readonly index: number;
    readonly decorator: ParamDeco;
}

interface StagedMethod {
    /** Declaration order — see {@link stageCheck}, which unshifts rather than pushes. */
    readonly checks: StagedCheck[];
    installed: boolean;
}

/**
 * Closures that cannot go in `ContractRegistry`, keyed the same way it is.
 *
 * A `WeakMap` of `Map`s rather than a flat `WeakMap`, because the installer needs to enumerate the
 * *method keys* of one target — which the inner `Map` supports and a `WeakMap` never could.
 */
const stagedByTarget = new WeakMap<object, Map<MethodKey, StagedMethod>>();

// ---------------------------------------------------------------------------
// Authoring surface
// ---------------------------------------------------------------------------

/**
 * Factory for parameter decorators.
 *
 * Retained as a class of statics purely for source compatibility — `CreateSimpleDecorator` is the
 * documented entry point and is referenced from README, tests, and user code.
 */
export class ParameterDecoratorFactory {
    /**
     * Build a parameter decorator from a hand-written check.
     *
     * The check runs on every call, receives a fully populated {@link ParamObject}, and signals a
     * violation by throwing. Behaviourally identical to the previous implementation; the difference
     * is that the constraint is now *recorded* and installed later by `@Contract()`, rather than
     * installing a wrapper on the spot.
     *
     * Prefer {@link CreateConstraintDecorator} for anything that should also be documented or
     * fuzzed — see the module note on why a closure cannot be.
     */
    static CreateSimpleDecorator<T>(decorator: ParamDeco<T>): AdornParameterDecoratorFn {
        if (typeof decorator !== 'function') {
            throw new TypeError('CreateSimpleDecorator: expected a (params: ParamObject) => void function');
        }

        return function (target: any, propertyKey: string | symbol | undefined, parameterIndex: number) {
            // A constructor parameter records on the class's constructor host (DEC-128).
            const site = parameterSite(target, propertyKey);
            stageCheck(site.target, site.key, parameterIndex, decorator as ParamDeco);
            notePendingContract(site.target, site.key);
        };
    }

    /**
     * Build a parameter decorator from a reified {@link ConstraintDescriptor}.
     *
     * This is the path DEC-006 cares about: the constraint's identity and params land in the
     * `ContractRegistry` as data, so validation, documentation, schema, and fuzzing can all descend
     * from the one declaration.
     */
    static CreateConstraintDecorator(constraint: ConstraintDescriptor): AdornParameterDecoratorFn {
        askToWrite('a parameter decorator');
        if (!constraint || typeof constraint.predicate !== 'function') {
            throw new TypeError(
                'CreateConstraintDecorator: expected a ConstraintDescriptor built by defineConstraint(). ' +
                    'Use CreateSimpleDecorator for a hand-written closure.',
            );
        }

        return askedOnApply(
            'a parameter decorator',
            function (target: any, propertyKey: string | symbol | undefined, parameterIndex: number) {
                // `'prepend'`, not the default append: decorators stacked on one parameter arrive here
                // bottom-up, so prepending each one lands them in declaration order in the registry.
                // That is SMELL-13 — the registry used to document `@GTE @LTE` as LTE-first while
                // enforcing GTE-first. Recording correctly is why `planChecks` no longer reverses.
                // A constructor parameter records on the class's constructor host (DEC-128).
                const site = parameterSite(target, propertyKey);
                recordParameterConstraint(site.target, site.key, parameterIndex, constraint, 'prepend');
                notePendingContract(site.target, site.key);
            },
        );
    }
}

// ---------------------------------------------------------------------------
// Installer support
// ---------------------------------------------------------------------------

/** Method keys on `target` that carry hand-written checks. Complements `getContracts(target)`. */
export function getStagedMethodKeys(target: object): MethodKey[] {
    const staged = stagedByTarget.get(target);
    if (!staged) return [];
    const keys: MethodKey[] = [];
    staged.forEach((_entry, key) => keys.push(key));
    return keys;
}

/**
 * Method keys carrying hand-written checks anywhere on `target`'s prototype chain, own-most level
 * first, deduplicated. Complements `getEffectiveContractKeys(target)`.
 *
 * DEC-022 applies to *every* authoring form, not only the one the registry can hold. A hand-written
 * `CreateSimpleDecorator` closure is staged here rather than in the registry (SMELL-14), so leaving
 * this band own-scoped would have left the Q-15 bug alive for exactly the authoring form that is
 * already invisible to every projection — the one where it is hardest to notice.
 */
export function getEffectiveStagedMethodKeys(target: object): MethodKey[] {
    if (!target || (typeof target !== 'object' && typeof target !== 'function')) return [];

    const keys: MethodKey[] = [];
    const seen = new Set<MethodKey>();

    for (let cursor: object | null = target; cursor !== null; cursor = Object.getPrototypeOf(cursor)) {
        const staged = stagedByTarget.get(cursor);
        if (!staged) continue;
        staged.forEach((_entry, key) => {
            if (seen.has(key)) return;
            seen.add(key);
            keys.push(key);
        });
    }

    return keys;
}

/**
 * Every staged check in force on `target[propertyKey]`, base-most level first — the staging table's
 * twin of `getEffectiveParameterConstraints` (DEC-022).
 *
 * A level that stages *no* checks and a level that stages an *empty* list are the same statement,
 * and neither displaces an ancestor's: the `length === 0` skip below is the staging-table half of
 * the distinction documented on `getEffectiveParameterConstraints`.
 */
function getEffectiveStagedChecks(target: object, propertyKey: MethodKey): ReadonlyArray<StagedCheck> {
    // Collected own-most first; reversed on the way out so the base-most class leads.
    let nearest: StagedCheck[] | undefined;
    let bands: StagedCheck[][] | undefined;

    for (let cursor: object | null = target; cursor !== null; cursor = Object.getPrototypeOf(cursor)) {
        const staged = stagedByTarget.get(cursor);
        const entry = staged && staged.get(propertyKey);
        if (!entry || entry.checks.length === 0) continue;

        if (!nearest) {
            nearest = entry.checks;
        } else {
            if (!bands) bands = [nearest];
            bands.push(entry.checks);
        }
    }

    if (!nearest) return NO_STAGED_CHECKS;
    // No staged ancestor — hand back the stored array rather than copying it.
    if (!bands) return nearest;

    const merged: StagedCheck[] = [];
    for (let level = bands.length - 1; level >= 0; level--) {
        const band = bands[level];
        for (let i = 0; i < band.length; i++) merged.push(band[i]);
    }
    return merged;
}

const NO_STAGED_CHECKS: ReadonlyArray<StagedCheck> = Object.freeze([]);

/** Mark hand-written checks on `target[propertyKey]` as installed. */
export function markStagedInstalled(target: object, propertyKey: MethodKey): void {
    const staged = stagedByTarget.get(target);
    const entry = staged && staged.get(propertyKey);
    if (entry) entry.installed = true;
}

/**
 * Whether `target[propertyKey]` carries any parameter check in force: a descriptor constraint or a staged
 * hand-written closure, inherited ones included. The installer's "is anything recorded here" test: the
 * signature check (DEC-115) alone never makes an otherwise undecorated method installable.
 */
export function hasParameterChecks(target: object, propertyKey: MethodKey): boolean {
    const contract = getEffectiveContract(target, propertyKey);
    if (contract && contract.params.some(p => p.constraints.length > 0)) return true;
    return getEffectiveStagedChecks(target, propertyKey).length > 0;
}

/**
 * Compile everything recorded for `target[propertyKey]` into a single enforcement function (`enforce`, or
 * `undefined` if there is nothing to check: no parameter check and, with `extraArgs: 'allow'`, no signature), and
 * the parameter facts the installer records (`plan`). Refuses an untyped parameter (DEC-119).
 *
 * Everything expensive happens **here, once at install time** — parameter-name recovery (which
 * parses `Function.prototype.toString`), owner-name lookup, and ordering. The returned function
 * does only the per-call work. The old design re-derived none of this per call either, but it did
 * emit `console.debug` on every single invocation (SMELL-3); those diagnostics are gone entirely.
 */
export function buildParameterEnforcement(
    target: object,
    propertyKey: MethodKey,
    original: Function,
    extraArgs: ExtraArgs = 'refuse',
): ParameterEnforcement {
    const {checks, plan} = planChecks(target, propertyKey, original, extraArgs);
    if (checks.length === 0) return {enforce: undefined, plan};

    const enforce = function enforceParameters(context: InvocationContext): void {
        try {
            for (let i = 0; i < checks.length; i++) {
                checks[i](context.args);
            }
        } catch (error) {
            // SMELL-2: cut the trace at the wrapper instead of counting frames, and never touch a
            // value that is not a stack-carrying Error — a thrown string now reaches the caller
            // exactly as thrown rather than being replaced by a TypeError from inside adorn.
            DecoratorFactory.attributeToCaller(error, context.wrapper);
            throw error;
        }
    };
    return {enforce, plan};
}

/** What {@link buildParameterEnforcement} planned: the per-call check, and the facts the installer records. */
export interface ParameterEnforcement {
    /** The per-call parameter and signature check, or `undefined` when there is nothing to check. */
    readonly enforce: ((context: InvocationContext) => void) | undefined;
    readonly plan: ParameterPlan;
}

/** The parameter facts of one installed method (DEC-113, DEC-115, DEC-119), recorded by the installer. */
export interface ParameterPlan {
    /** `Function.length` of the method wrapped: a typed position at or past it is skip-if-`undefined` (DEC-086). */
    readonly arity: number;
    readonly closureIndices: ReadonlyArray<number>;
    /** One past the highest typed position (DEC-119). */
    readonly signature: number;
    readonly extraArgs: ExtraArgs;
    /** The positions the plan skips for an `undefined` argument. */
    readonly optionalIndices: ReadonlyArray<number>;
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

type PlannedCheck = (args: any[]) => void;

function planChecks(
    target: object,
    propertyKey: MethodKey,
    original: Function,
    extraArgs: ExtraArgs,
): {checks: PlannedCheck[]; plan: ParameterPlan} {
    // **Effective**, not own-scoped (DEC-022). `target` is the object the wrapper is being installed
    // on, so for a subclass that overrides a contracted method this resolves the override's own
    // constraints *and* every ancestor's — which is what makes an inherited precondition impossible
    // to shed by overriding. An override declaring nothing has no own list, contributes no conjunct,
    // and is therefore checked against its parent's constraints unchanged.
    const contract = getEffectiveContract(target, propertyKey);
    const stagedChecks = getEffectiveStagedChecks(target, propertyKey);
    const closureIndices = Array.from(new Set(stagedChecks.map(check => check.index)));

    // The source text's parameter list (DEC-123): recorded as labels before any message is built, so the messages,
    // the registry and every projection read one resolution (`parameterNameOf`): the declared name, else this.
    // A constructor (DEC-128) reads the class's `constructor(...)` member, not the first `(` in the class source.
    const isConstructor = classOfConstructorHost(target) !== undefined;
    const parsed = isConstructor ? parseConstructorParameters(original) : parseParameters(original);
    recordParsedParameterNames(target, propertyKey, parsed.names);
    assertDistinctParameterNames(target, propertyKey);
    const objectName: string = DecoratorFactory.getObjectName(target);
    // A wrapper another library installed may be anonymous; the key still names the method. A constructor is
    // named `constructor`, its public spelling (DEC-128), not the class name.
    const funcName: string = isConstructor ? String(propertyKey) : original.name || String(propertyKey);
    const labelOf = (index: number): string | undefined => parameterNameOf(target, propertyKey, index)?.name;

    // The signature (DEC-115, DEC-119): the typed positions. A position is typed when a parameter decorator
    // states what it holds: a descriptor constraint (`@Defined()` for any value) or a hand-written check,
    // inherited ones included. `@Optional`/`@Default` and the annotation markers do not type it. Every
    // parameter must be typed, so the signature is one past the highest typed position; neither
    // `Function.length` nor the parsed names ever set it (a wrapping decorator reports a `length` of its own).
    const typed = new Set<number>([...getTypedParameterIndices(target, propertyKey), ...closureIndices]);
    const signature = typed.size > 0 ? Math.max(...typed) + 1 : 0;
    assertEveryParameterTyped(target, propertyKey, objectName, funcName, labelOf, typed, signature, original);

    // The method's parameter list as messages render it: every position the source or the signature counts,
    // each by its label, or `arg{i}` (an untrustworthy parse labels nothing, DEC-123).
    const listed = Math.max(signature, parsed.count, original.length);
    const joinedNames = [
        ...Array.from({length: listed}, (_unused, i) => labelOf(i) ?? `arg${i}`),
        ...(parsed.rest !== undefined && parsed.names.length > 0 ? [`...${parsed.rest}`] : []),
    ].join(', ');

    // DEC-086: a typed position the method's own `length` does not count is a default parameter (or trails
    // one), so it is skip-if-undefined like an `@Optional` one.
    const optionalIndices: number[] = [];
    for (let index = 0; index < signature; index++) {
        if (getEffectiveParameterOptional(target, propertyKey, index) || index >= original.length)
            optionalIndices.push(index);
    }
    // DEC-119, mirroring DEC-118's rule for contract(): a caller can omit only trailing arguments, so a required
    // typed position after an optional one could only ever be reached by passing `undefined` explicitly.
    const firstOptional = optionalIndices.length > 0 ? optionalIndices[0] : -1;
    if (firstOptional >= 0) {
        for (let index = firstOptional + 1; index < signature; index++) {
            if (optionalIndices.indexOf(index) !== -1) continue;
            const named = (i: number) => {
                const label = labelOf(i);
                return label !== undefined ? `'${label}' (index ${i})` : `#${i}`;
            };
            throw new TypeError(
                `adorn: ${objectName}.${funcName} parameter ${named(index)} is required but follows the optional ` +
                    `parameter ${named(firstOptional)}. A caller can omit only trailing arguments: move it before ` +
                    'the optional one, or mark it @Optional() as well (DEC-118, DEC-119).',
            );
        }
    }
    const plan: ParameterPlan = {
        arity: original.length,
        closureIndices,
        signature,
        extraArgs,
        optionalIndices,
    };

    const signatureCheck =
        extraArgs === 'refuse' ? planSignatureCheck(`${objectName}.${funcName}`, signature) : undefined;
    if (extraArgs === 'refuse')
        warnUnmarkedParameters(objectName, funcName, parsed, Math.max(signature, original.length));
    warnDecoratedRestParameter(target, propertyKey, objectName, funcName, parsed, typed, extraArgs);

    const hasDescriptors = !!contract && contract.params.length > 0;
    const hasStaged = stagedChecks.length > 0;
    if (!hasDescriptors && !hasStaged) return {checks: signatureCheck ? [signatureCheck] : [], plan};

    // BUG-14. The names just recovered are about to be baked into every violation message for this
    // method; record them so the registry — and therefore every projection — says the same thing.
    // Done here rather than in the decorator because *this* is the computation the messages use, so
    // there is literally one source rather than two that happen to agree today.
    //
    // Deliberately the **own** contract, not the effective one (DEC-022). Writes stay own-scoped, so
    // capturing against an inherited entry would either write metadata onto an ancestor — the one
    // thing a subclass must never be able to do — or conjure an own entry for a class that declares
    // nothing, which would make "declares no precondition" indistinguishable from "declares an empty
    // one" in `getContracts`. An override with no declarations of its own therefore stays absent from
    // the own-scoped read, which is the honest answer to "what does this class declare?", while
    // `getEffectiveContract` answers "what is in force here?". This mirrors the rule GAP-9 set for
    // the field band: installation must not conjure an empty contract into a document.
    const ownContract = getContract(target, propertyKey);
    if (ownContract) captureSignature(target, propertyKey, ownContract, parsed.names);

    // Reflected parameter types, resolved once here so `descriptorCheck` can carry `parameterType` on
    // the structured `ViolationError.facts` (O1b) without a per-call reflect read. Absent under
    // esbuild/Babel or for interface/union/generic types (DEC-004) — then the field is simply omitted,
    // never guessed, exactly as the doc projection renders it (plan §11.6).
    const paramTypes = designParamTypes(target, propertyKey);

    // Built lazily and identically to the previous implementation, so every existing violation
    // message is byte-for-byte unchanged.
    const signatureFor = (index: number) =>
        `${objectName}.${funcName}(${joinedNames}) parameter '${labelOf(index) ?? `arg${index}`}'`;

    const paramObjectFor = (index: number, args: any[]): ParamObject<any> => ({
        objectName,
        funcName,
        paramName: labelOf(index) ?? `arg${index}`,
        value: args[index],
        signature: signatureFor(index),
    });

    // --- declaration order (SMELL-11, SMELL-13) -----------------------------
    //
    // Both stores are now in declaration order *as recorded*, so this loop only has to interleave
    // them by index. It used to `.reverse()` both, because both were in arrival order — which
    // `__decorate`'s back-to-front application makes the reverse of declaration order.
    //
    // Reversing at plan time fixed enforcement but left the registry itself backwards, so a
    // generated document listed stacked constraints in the opposite order to the one enforced
    // (SMELL-13). Recording in the right order instead fixes both at once, and keeps the knowledge
    // of `__decorate`'s ordering where DEC-015 put it — in the adapter, at the two record sites
    // (`CreateConstraintDecorator` prepends; `stageCheck` unshifts) rather than in the core.

    const indices = new Set<number>();
    if (contract) contract.params.forEach(param => indices.add(param.index));
    stagedChecks.forEach(check => indices.add(check.index));

    const ordered = Array.from(indices).sort((a, b) => a - b);
    const checks: PlannedCheck[] = [];

    for (const index of ordered) {
        // `@Optional` (DEC-051), resolved once at install time from the SAME effective read the tool
        // schema's `required` uses (invariant 4 — they cannot drift). Hoisted ABOVE the `if (parameter)`
        // branch so it wraps a staged-only position too. The guard skips the position's checks **iff the
        // argument is `undefined`** — a present value, `null` included, runs every check. It wraps the
        // WHOLE position (descriptor + staged checks) together and only ever short-circuits its own
        // index, so it never changes which violation another position reports (M3).
        //
        // A TypeScript **default value** makes the position implicitly optional too (job-agent 2.1). A
        // default is compiled into the method BODY (`t = t === void 0 ? 30000 : t`), so this wrapper —
        // which validates BEFORE delegating to the body — sees `undefined` for an omitted defaulted
        // argument and would throw against a value the body is about to supply. `Function.length` counts
        // parameters up to the first default, so any index `>= original.length` is defaulted (or trails a
        // default) and is skip-if-undefined too: an omitted argument gets its default in JS, and a caller
        // who passes `undefined` explicitly gets the default as well, so accepting `undefined` matches the
        // language exactly (the guard still only skips on `undefined` — a present value is always checked).
        // `original` is the method being wrapped; adorn's own wrappers (`@Time`, `@Observe`, `@Log`) report the
        // method's `length` (DEC-119), so its `.length` is the declared arity. A third-party `(...args)` wrapper
        // reports 0, which makes every position skip-if-undefined; that is recorded in the install facts, so the
        // snapshot states it (computed above, as `optionalIndices`). Caveat: a REQUIRED parameter placed AFTER a defaulted one
        // (`f(a, b = 1, c)` → length 1) — a pathological signature TS lint discourages — would be skipped
        // only if a caller passes it `undefined` explicitly; see the README `@Default`/`@Optional` note.
        const optional = optionalIndices.indexOf(index) !== -1;
        const guard: (check: PlannedCheck) => PlannedCheck = optional
            ? check => (args: any[]) => {
                  if (args[index] === undefined) return; // absent ⇒ satisfied
                  check(args);
              }
            : check => check;

        // Both sources arrive base-most first (DEC-022), so a violation reports the most general
        // broken constraint first — matching how a reader scans a hierarchy top-down, and matching
        // the order DEC-021 chose for fields.
        const parameter = contract && contract.params.filter(p => p.index === index)[0];
        if (parameter) {
            // Resolved once at plan time (install time) — a `@Sensitive` marking is fixed after
            // decoration, so only the *global* disclosure switch needs reading per call. Redaction
            // itself is safe with no marking at all; this bit only ever strengthens it (DEC-PII-1).
            const sensitive = isParameterSensitive(target, propertyKey, index);
            const reflected = paramTypes && paramTypes[index];
            const typeName = typeof reflected === 'function' ? reflected.name : undefined;
            for (const constraint of parameter.constraints) {
                checks.push(
                    guard(
                        descriptorCheck(constraint, index, signatureFor, labelOf(index), sensitive, typeName),
                    ),
                );
            }
        }

        const atIndex = stagedChecks.filter(check => check.index === index);
        for (const check of atIndex) {
            checks.push(guard(args => check.decorator(paramObjectFor(index, args))));
        }
    }

    // The signature last, as the check of the first position past it (DEC-115), so a refused argument inside
    // the signature is reported before a surplus one, on every path.
    if (signatureCheck) checks.push(signatureCheck);
    return {checks, plan};
}

/**
 * Refuse, at install, a contracted method with an untyped parameter (DEC-119). Every parameter of a contracted
 * method carries a type-bearing parameter decorator, so the signature (the typed positions) is the method's whole
 * parameter list. An untyped parameter is found three ways, each from data rather than a source scan:
 *
 * - a position below the signature that nothing types (a hole between typed parameters);
 * - a position a marker names (`@Optional`, `@Default`, `@Sensitive`, `@Telemetry`, `@Describe`) that nothing
 *   types: those say a parameter exists, not what it holds;
 * - a position the method's own `Function.length` counts past the signature: the engine's count of the required
 *   parameters, which a wrapper can only lower (to 0 for `(...args)`), never raise.
 *
 * A defaulted or rest parameter `Function.length` does not count and no decorator names is invisible as data; the
 * name parse reports it as a development diagnostic only ({@link warnUnmarkedParameters}).
 */
function assertEveryParameterTyped(
    target: object,
    propertyKey: MethodKey,
    objectName: string,
    funcName: string,
    labelOf: (index: number) => string | undefined,
    typed: ReadonlySet<number>,
    signature: number,
    original: Function,
): void {
    const annotated = getAnnotatedParameterIndices(target, propertyKey);
    const untyped = new Set<number>();
    for (let index = 0; index < Math.max(signature, original.length); index++)
        if (!typed.has(index)) untyped.add(index);
    for (const index of annotated) if (!typed.has(index)) untyped.add(index);
    if (untyped.size === 0) return;

    const name = (index: number) => {
        const label = labelOf(index);
        return label !== undefined ? `'${label}' (index ${index})` : `#${index}`;
    };
    const list = Array.from(untyped)
        .sort((a, b) => a - b)
        .map(index => `${name(index)}${annotated.indexOf(index) !== -1 ? ' (marked, but not typed)' : ''}`)
        .join(', ');
    throw new TypeError(
        `adorn: ${objectName}.${funcName} has an untyped parameter: ${list}. Every parameter of a contracted method ` +
            'is typed (DEC-119): give it a constraint that states its type (such as @NotEmpty(), @Between(0, 10), ' +
            '@Shape(Dto) or @ArrayOf(...)), or @Defined() for a value adorn cannot type (any value except ' +
            'undefined). Add @Optional() as well if it may be absent. @Optional(), @Default(), @Sensitive(), ' +
            '@Describe(), @Name() and @Telemetry mark a parameter without typing it.',
    );
}

/**
 * The signature check (DEC-115): a call that passes more arguments than `max` (a trailing `undefined` not
 * counted) throws a caller-blamed violation with the shared value-free facts.
 */
function planSignatureCheck(name: string, max: number): PlannedCheck {
    const facts: ViolationFactsSource = signatureFacts(max);
    return function (args: any[]) {
        const passed = passedCount(args);
        if (passed > max) throw new ViolationError(signatureMessage(name, max, passed), facts);
    };
}

const DIAGNOSTIC_FOOTER =
    '  (adorn development-mode diagnostic; silenced in production / setContractDiagnosticsEnabled(false).)';

/**
 * A development diagnostic (DEC-115, DEC-119): the method's parameter list, as the name parse reads it, has more
 * parameters than the signature, so a call that passes the extra ones is refused. That is a parameter with a
 * default (or a rest parameter) and no type: `Function.length` does not count it and no decorator names it, so
 * the install-time refusal of an untyped parameter cannot see it. The parse is advisory here only: it never sets
 * the signature and never refuses, it only says where the signature and the source may disagree.
 */
function warnUnmarkedParameters(
    objectName: string,
    funcName: string,
    parsed: ParsedParameters,
    counted: number,
) {
    // The parse splits a trailing `...name` off as the rest parameter; the fixed names are empty when the parse
    // cannot vouch for them, and then none is quoted.
    const fixed = parsed.names;
    const rest = parsed.rest !== undefined ? `...${parsed.rest}` : undefined;
    const footer = DIAGNOSTIC_FOOTER;
    if (fixed.length > counted) {
        const unmarked = fixed
            .slice(counted)
            .map(name => `'${name}'`)
            .join(', ');
        reportDiagnostic(
            'ADN0001',
            `[adorn] ${objectName}.${funcName}: parameter ${unmarked} has no type, so it is past the method's ` +
                'signature (its typed parameters) and a call that passes it is refused (DEC-115, DEC-119).\n' +
                "  Fix — type it (a constraint, or @Defined() for any value; with @Optional() if it may be absent), or opt out with @Contract({extraArgs: 'allow'}).\n" +
                footer,
        );
    }
    // A rest parameter past the signature: every argument it collects is refused. A decorator on it would type
    // only its first argument's position, so the fix is to declare the positions, or to opt out.
    if (rest && parsed.count >= counted) {
        reportDiagnostic(
            'ADN0001',
            `[adorn] ${objectName}.${funcName}: rest parameter '${rest}' has no type, so the arguments it collects ` +
                "are past the method's signature (its typed parameters) and a call that passes one is refused " +
                '(DEC-115, DEC-119).\n' +
                "  Fix — declare the arguments it takes as typed parameters, or opt out with @Contract({extraArgs: 'allow'}).\n" +
                footer,
        );
    }
}

/**
 * A development diagnostic (DEC-119): a parameter decorator on a rest parameter types only the first argument the
 * rest parameter collects, its position in the signature. Under `extraArgs: 'refuse'` a call passing a second one is
 * refused at the signature; under `'allow'` the later ones pass unchecked. Either way the decorator reads as a type
 * for every collected argument and is one for the first only. Advisory, from the name parse: it never refuses.
 */
function warnDecoratedRestParameter(
    target: object,
    propertyKey: MethodKey,
    objectName: string,
    funcName: string,
    parsed: ParsedParameters,
    typed: ReadonlySet<number>,
    extraArgs: ExtraArgs,
) {
    if (parsed.rest === undefined) return;
    const at = parsed.count;
    const decorated = typed.has(at) || getAnnotatedParameterIndices(target, propertyKey).indexOf(at) !== -1;
    if (!decorated) return;
    const later =
        extraArgs === 'refuse'
            ? 'a call that passes a second one is refused at the signature (DEC-115)'
            : "the later ones pass unchecked (extraArgs: 'allow')";
    reportDiagnostic(
        'ADN0508',
        `[adorn] ${objectName}.${funcName}: rest parameter '...${parsed.rest}' carries a parameter decorator, which ` +
            `applies to one position (${at}), the first argument it collects; ${later}.\n` +
            '  Fix — declare each argument it takes as a typed parameter, or check the collected array in the method ' +
            'body (or with @Requires).\n' +
            DIAGNOSTIC_FOOTER,
    );
}

function descriptorCheck(
    constraint: ConstraintDescriptor,
    index: number,
    signatureFor: (index: number) => string,
    label: string | undefined,
    sensitive: boolean,
    typeName: string | undefined,
): PlannedCheck {
    // The value-free, reified facts of this constraint, fixed for the life of the wrapper. `params`
    // and `describe()` are already deep-frozen and JSON-serialisable (DEC-010); no value, no rendered
    // string — deny-by-default holds at the source (O1b, plan §6). `trust`/`blame` belong to the
    // enforcement site and are added there when it emits. `parameterName` is the label (DEC-123): the declared
    // name, else the parsed one, else absent.
    const facts: ViolationFactsSource = {
        constraint: constraint.constraint,
        kind: constraint.kind,
        params: constraint.params,
        expectation: constraint.describe(),
        parameterName: label,
        parameterIndex: index,
        parameterType: typeName,
    };

    return function (args: any[]) {
        const value = args[index];
        if (constraint.predicate(value)) return;
        // Message byte-for-byte identical to the pre-O1b `new Error(message)`; only the carrier changed.
        throw new ViolationError(
            constraint.message({
                value,
                signature: signatureFor(index),
                paramName: label ?? `arg${index}`,
                // Redaction is the default (BUG-19); `disclose` is `true` only when a developer
                // opted in via setValueDisclosure('all') AND this parameter is not `@Sensitive`.
                // Read live so a later disclosure change takes effect without reinstalling.
                disclose: shouldDiscloseValue(sensitive),
            }),
            withLocation(facts, constraint, value, shouldDiscloseValue(sensitive)),
        );
    };
}

/**
 * The fixed facts plus where a compositional descriptor refused (DEC-060) and which inner rule refused there
 * (DEC-099), computed only on the failure path — the same localization `Verify.check` reports, so a decorated
 * `@ArrayOf(Between(0, 10))` failure carries the `path`/`rejectedBy` a functional one does. `expectation` stays
 * the outer `describe()`; only the two location fields are added, and only when there is a sub-path. A path
 * segment that is a caller-supplied key is redacted unless `disclose` (DEC-121).
 */
function withLocation(
    facts: ViolationFactsSource,
    constraint: ConstraintDescriptor,
    value: unknown,
    disclose: boolean,
) {
    const {path, rejectedBy, inputKeys} = localizeRejection(constraint, value);
    if (!path) return facts;
    return {
        ...facts,
        path: redactInputKeys(path, inputKeys, disclose),
        ...(rejectedBy ? {rejectedBy} : {}),
    };
}

/**
 * Whether parameter `index` of `target[key]` carries a `@Sensitive` marking, walking the prototype
 * chain so an inherited marking on a base-class parameter is honoured for an override too (the
 * sensitivity band is own-scoped, like the constraint bands). Read-only consumption of the registry's
 * sensitivity band — defence-in-depth, never load-bearing: a miss only ever *under*-vetoes an
 * explicit disclosure opt-in, and the default with disclosure off is redacted regardless.
 */
function isParameterSensitive(target: object, key: MethodKey, index: number): boolean {
    for (let cursor: object | null = target; cursor !== null; cursor = Object.getPrototypeOf(cursor)) {
        if (getParameterSensitivity(cursor, key, index)) return true;
    }
    return false;
}

// ---------------------------------------------------------------------------
// Signature capture — BUG-14, and as much of Q-10 as honestly falls out
// ---------------------------------------------------------------------------

/**
 * Record the resolved names and reflected types against `target[propertyKey]`.
 *
 * ## Names (BUG-14, DEC-123)
 *
 * Each position gets the two install-time copies of the name bands: `name`, the declared name in force (`@Name`),
 * and `parsedName`, the trustworthy label the source text gives. They are what the violation messages above
 * quote, through the same resolver (`parameterNameOf`), so the error saying `parameter 'sku'` and the document
 * saying `sku` are one resolution. A parsed name stays a label: it is never written as `name`.
 *
 * ## Types
 *
 * `design:paramtypes` fills the documentation's Type column. It is available only when
 * `emitDecoratorMetadata` is on **and** `reflect-metadata` is loaded; esbuild ignores the former
 * permanently (DEC-004) and Babel drops legacy parameter decorators outright. When it is unavailable
 * the field is simply left unset — the doc renders `—`. Nothing is guessed from the runtime value,
 * because a type inferred from one observed argument would be a claim the compiler never made.
 *
 * ## Arity (Q-10)
 *
 * A trustworthy parse names *every* declared parameter, not only the decorated ones, so positions with no
 * constraints get an entry too. That is what lets a signature render as `Task.send(sku, count)` rather than
 * `Task.send(arg0, ...)` with the trailing parameter missing entirely. An untrustworthy parse names nothing
 * (`parseParameters`), so the registry never gains a position that does not exist.
 */
function captureSignature(
    target: object,
    propertyKey: MethodKey,
    contract: MethodContract,
    parsedNames: ReadonlyArray<string>,
): void {
    const types = designParamTypes(target, propertyKey);

    let highestDecorated = -1;
    contract.params.forEach(parameter => {
        if (parameter.index > highestDecorated) highestDecorated = parameter.index;
    });

    // Cover every position either source knows about: the parsed signature, and any decorated index beyond it.
    const limit = Math.max(parsedNames.length, highestDecorated + 1);

    for (let index = 0; index < limit; index++) {
        const name = getEffectiveParameterName(target, propertyKey, index);
        const parsedName = parsedNames[index];
        const type = types && types[index];
        setParameterMetadata(target, propertyKey, index, {
            name,
            parsedName,
            type: typeof type === 'function' ? type : undefined,
        });
    }
}

/**
 * `design:paramtypes` for `target[propertyKey]`, or `undefined` when the toolchain did not emit it.
 *
 * Everything about this read is adapter knowledge — `Reflect.getMetadata`, `target`, `propertyKey`,
 * and the legacy `emitDecoratorMetadata` protocol all stop at this layer, so `ContractRegistry` and
 * the projections stay decorator-agnostic (DEC-012). A standard-decorator adapter has no equivalent
 * to read (nothing in the TC39 model emits design-time types) and simply records no type.
 *
 * Feature-detected rather than assumed: `reflect-metadata` is what makes `__metadata` store anything,
 * and adorn does not require it. `getMetadata` — not `getOwnMetadata` — because a contract may be
 * installed against a subclass whose method is inherited, in which case the base's metadata is the
 * honest answer and matches the function the names were parsed from.
 */
function designParamTypes(target: object, propertyKey: MethodKey): Function[] | undefined {
    const reflect: any = typeof Reflect === 'object' ? Reflect : undefined;
    if (!reflect || typeof reflect.getMetadata !== 'function') return undefined;

    let types: unknown;
    try {
        // A constructor's parameter types are on the class itself, with no member key (DEC-128).
        const owner = classOfConstructorHost(target);
        types =
            owner !== undefined
                ? reflect.getMetadata('design:paramtypes', owner)
                : reflect.getMetadata('design:paramtypes', target, propertyKey);
    } catch (error) {
        // A metadata polyfill throwing must never take an installation down with it.
        return undefined;
    }

    return Array.isArray(types) ? (types as Function[]) : undefined;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function stageCheck(target: object, propertyKey: MethodKey, index: number, decorator: ParamDeco): void {
    if (!target || (typeof target !== 'object' && typeof target !== 'function')) {
        throw new TypeError('CreateSimpleDecorator: target must be a prototype or constructor');
    }
    if (typeof index !== 'number' || index < 0 || !isFinite(index) || Math.floor(index) !== index) {
        throw new TypeError(
            `CreateSimpleDecorator: parameter index must be a non-negative integer, received ${String(index)}`,
        );
    }
    assertNotInstalled(target, propertyKey, 'a hand-written parameter check');

    let staged = stagedByTarget.get(target);
    if (!staged) {
        staged = new Map<MethodKey, StagedMethod>();
        stagedByTarget.set(target, staged);
    }

    let entry = staged.get(propertyKey);
    if (!entry) {
        entry = {checks: [], installed: false};
        staged.set(propertyKey, entry);
    }

    // `unshift`, mirroring the registry's `'prepend'`: decorators arrive bottom-up, so pushing to
    // the front lands them in declaration order. Across parameters this is equally correct — the
    // whole method's decorator array is applied back-to-front, so reversing the arrival sequence
    // yields source order, and `planChecks` then filters by index without disturbing it.
    entry.checks.unshift({index, decorator});
}
