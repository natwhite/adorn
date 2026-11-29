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

import {ConstraintDescriptor, localizeRejection, redactInputKeys} from '../../Core/Descriptor';
import {
    getContract,
    getEffectiveContract,
    getEffectiveParameterOptional,
    getMarkedParameterCount,
    getParameterSensitivity,
    MethodContract,
    MethodKey,
    recordParameterConstraint,
    recordParameterInstallFacts,
    setParameterMetadata,
} from '../../Core/ContractRegistry';
import {notePendingContract, reportDiagnostic} from './ContractDiagnostics';
import {ExtraArgs, passedCount, signatureFacts, signatureMessage} from '../../Core/signature';
import {DecoratorFactory} from '../../Core/common';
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

/** The legacy-decorator signature, kept exactly as it was so existing call sites still type-check. */
export type AdornParameterDecoratorFn = (target: any, propertyKey: string, parameterIndex: number) => void;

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

        return function (target: any, propertyKey: string, parameterIndex: number) {
            stageCheck(target, propertyKey, parameterIndex, decorator as ParamDeco);
            notePendingContract(target, propertyKey);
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
        if (!constraint || typeof constraint.predicate !== 'function') {
            throw new TypeError(
                'CreateConstraintDecorator: expected a ConstraintDescriptor built by defineConstraint(). ' +
                    'Use CreateSimpleDecorator for a hand-written closure.',
            );
        }

        return function (target: any, propertyKey: string, parameterIndex: number) {
            // `'prepend'`, not the default append: decorators stacked on one parameter arrive here
            // bottom-up, so prepending each one lands them in declaration order in the registry.
            // That is SMELL-13 — the registry used to document `@GTE @LTE` as LTE-first while
            // enforcing GTE-first. Recording correctly is why `planChecks` no longer reverses.
            recordParameterConstraint(target, propertyKey, parameterIndex, constraint, 'prepend');
            notePendingContract(target, propertyKey);
        };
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
 * Compile everything recorded for `target[propertyKey]` into a single enforcement function, or
 * `undefined` if there is nothing to check: no parameter check and, with `extraArgs: 'allow'`, no signature.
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
): ((context: InvocationContext) => void) | undefined {
    const checks = planChecks(target, propertyKey, original, extraArgs);
    if (checks.length === 0) return undefined;

    return function enforceParameters(context: InvocationContext): void {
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
): PlannedCheck[] {
    // **Effective**, not own-scoped (DEC-022). `target` is the object the wrapper is being installed
    // on, so for a subclass that overrides a contracted method this resolves the override's own
    // constraints *and* every ancestor's — which is what makes an inherited precondition impossible
    // to shed by overriding. An override declaring nothing has no own list, contributes no conjunct,
    // and is therefore checked against its parent's constraints unchanged.
    const contract = getEffectiveContract(target, propertyKey);
    const stagedChecks = getEffectiveStagedChecks(target, propertyKey);
    const closureIndices = Array.from(new Set(stagedChecks.map(check => check.index)));

    // The signature (DEC-115): the parameters `Function.length` counts (those before the first default or
    // rest parameter, which the engine reports, not a source scan), and every position a parameter decorator
    // marks (a constraint, a hand-written check, `@Optional`/`@Default`), inherited marks included. An
    // override that declares fewer parameters keeps every position its ancestors constrain.
    const signature = Math.max(
        original.length,
        getMarkedParameterCount(target, propertyKey),
        ...closureIndices.map(index => index + 1),
    );

    // DEC-113, DEC-115: record what this plan reads but the registry does not hold, so a contract snapshot
    // states what enforcement does: the arity that makes a defaulted position skip-if-undefined (below), the
    // positions whose closure checks no descriptor states, and the signature with its mode.
    recordParameterInstallFacts(target, propertyKey, {
        arity: original.length,
        closureIndices,
        signature,
        extraArgs,
    });

    const paramNames: string[] = DecoratorFactory.getParamNames(original);
    const objectName: string = DecoratorFactory.getObjectName(target);
    const funcName: string = original.name;
    const joinedNames = paramNames.join(', ');

    const signatureCheck =
        extraArgs === 'refuse' ? planSignatureCheck(`${objectName}.${funcName}`, signature) : undefined;
    if (extraArgs === 'refuse') warnUnmarkedParameters(objectName, funcName, paramNames, signature);

    const hasDescriptors = !!contract && contract.params.length > 0;
    const hasStaged = stagedChecks.length > 0;
    if (!hasDescriptors && !hasStaged) return signatureCheck ? [signatureCheck] : [];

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
    if (ownContract) captureSignature(target, propertyKey, ownContract, paramNames);

    // Reflected parameter types, resolved once here so `descriptorCheck` can carry `parameterType` on
    // the structured `ViolationError.facts` (O1b) without a per-call reflect read. Absent under
    // esbuild/Babel or for interface/union/generic types (DEC-004) — then the field is simply omitted,
    // never guessed, exactly as the doc projection renders it (plan §11.6).
    const paramTypes = designParamTypes(target, propertyKey);

    // Built lazily and identically to the previous implementation, so every existing violation
    // message is byte-for-byte unchanged.
    const signatureFor = (index: number) =>
        `${objectName}.${funcName}(${joinedNames}) parameter '${paramNames[index]}'`;

    const paramObjectFor = (index: number, args: any[]): ParamObject<any> => ({
        objectName,
        funcName,
        paramName: paramNames[index],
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
    const plan: PlannedCheck[] = [];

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
        // `original` is the raw method (the same source `getParamNames` parses for the names above), so its
        // `.length` is the declared arity. Caveat: a REQUIRED parameter placed AFTER a defaulted one
        // (`f(a, b = 1, c)` → length 1) — a pathological signature TS lint discourages — would be skipped
        // only if a caller passes it `undefined` explicitly; see the README `@Default`/`@Optional` note.
        const optional =
            getEffectiveParameterOptional(target, propertyKey, index) || index >= original.length;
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
                plan.push(
                    guard(descriptorCheck(constraint, index, signatureFor, paramNames, sensitive, typeName)),
                );
            }
        }

        const atIndex = stagedChecks.filter(check => check.index === index);
        for (const check of atIndex) {
            plan.push(guard(args => check.decorator(paramObjectFor(index, args))));
        }
    }

    // The signature last, as the check of the first position past it (DEC-115), so a refused argument inside
    // the signature is reported before a surplus one, on every path.
    if (signatureCheck) plan.push(signatureCheck);
    return plan;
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

/**
 * A development diagnostic (DEC-115): the method's parameter list, as the name parse reads it, has more
 * parameters than the signature, so a call that passes the extra ones is refused. That is a parameter with a
 * default (or a rest parameter) and no parameter decorator. The parse is advisory here only: it never sets
 * the signature, it only says where the signature and the source may disagree.
 */
function warnUnmarkedParameters(
    objectName: string,
    funcName: string,
    paramNames: string[],
    signature: number,
) {
    if (!isTrustworthySignature(paramNames) || paramNames.length <= signature) return;
    const unmarked = paramNames
        .slice(signature)
        .map(name => `'${name}'`)
        .join(', ');
    reportDiagnostic(
        `[adorn] ${objectName}.${funcName}: parameter ${unmarked} is past the method's signature ` +
            `(${signature}: the parameters Function.length counts and those a parameter decorator marks), so a ` +
            'call that passes it is refused (DEC-115).\n' +
            "  Fix — mark it (@Optional(), @Default(value), or a constraint), or opt out with @Contract({extraArgs: 'allow'}).\n" +
            '  (adorn development-mode diagnostic; silenced in production / setContractDiagnosticsEnabled(false).)',
    );
}

function descriptorCheck(
    constraint: ConstraintDescriptor,
    index: number,
    signatureFor: (index: number) => string,
    paramNames: string[],
    sensitive: boolean,
    typeName: string | undefined,
): PlannedCheck {
    // The value-free, reified facts of this constraint, fixed for the life of the wrapper. `params`
    // and `describe()` are already deep-frozen and JSON-serialisable (DEC-010); no value, no rendered
    // string — deny-by-default holds at the source (O1b, plan §6). `trust`/`blame` belong to the
    // enforcement site and are added there when it emits.
    const name = paramNames[index];
    const facts: ViolationFactsSource = {
        constraint: constraint.constraint,
        kind: constraint.kind,
        params: constraint.params,
        expectation: constraint.describe(),
        parameterName: typeof name === 'string' ? name : undefined,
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
                paramName: paramNames[index],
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

const PLAIN_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Whether the recovered name list can be trusted as *the method's signature*, as opposed to merely
 * as the strings enforcement will quote.
 *
 * `getParamNames` regex-parses `Function.prototype.toString`, and that parse does not survive
 * destructuring or rest syntax: `test({a, b})` yields `['{a', 'b}']` — two "names" for one parameter,
 * and `test(a, ...rest)` yields a position that is not a fixed slot at all. Under either, the *count*
 * is wrong even though the individual strings may look fine.
 *
 * So the two uses are separated. Recording a name onto an **already-decorated** position is always
 * right: enforcement is quoting that identical string, so the registry and the violation message
 * continue to agree — which is the property BUG-14 is about, and it holds whether or not the string
 * is a good name. **Inventing a new position** is only right when the whole parse is coherent;
 * otherwise the registry would gain a parameter that exists nowhere and that no enforcement path
 * would ever contradict. One bad entry disqualifies the list, not just itself.
 */
function isTrustworthySignature(paramNames: string[]): boolean {
    if (paramNames.length === 0) return false;
    return paramNames.every(name => PLAIN_IDENTIFIER.test(name));
}

/**
 * Record real parameter names and reflected types against `target[propertyKey]`.
 *
 * ## Names (BUG-14)
 *
 * `paramNames` is the array the violation messages are built from, a few lines up. Writing it here
 * is what makes "one declaration, four artifacts" true for names: the error saying `parameter 'sku'`
 * and the document saying `sku` are now the same string, not two independent recoveries that agree
 * by luck. It carries SMELL-1's minification caveat along with it — but *consistently*, which is the
 * property that matters. A document that says `arg0` about a check that says `sku` is worse than one
 * that says `s` about a check that says `s`.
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
 * `getParamNames` returns *every* declared parameter, not only the decorated ones, so positions with
 * no constraints get an entry too. That is what lets a signature render as `Task.send(sku, count)`
 * rather than `Task.send(arg0, ...)` with the trailing parameter missing entirely. It is deliberately
 * limited to what the name parse can vouch for — see {@link PLAIN_IDENTIFIER} — so the registry never
 * gains a position that does not exist.
 */
function captureSignature(
    target: object,
    propertyKey: MethodKey,
    contract: MethodContract,
    paramNames: string[],
): void {
    const types = designParamTypes(target, propertyKey);
    const trustworthy = isTrustworthySignature(paramNames);

    const decorated = new Set<number>();
    let highestDecorated = -1;
    contract.params.forEach(parameter => {
        decorated.add(parameter.index);
        if (parameter.index > highestDecorated) highestDecorated = parameter.index;
    });

    // Cover every position either source knows about: the parsed signature, and any decorated index
    // beyond it (which happens when the name parse fails but the decorator did not).
    const limit = Math.max(paramNames.length, highestDecorated + 1);

    for (let index = 0; index < limit; index++) {
        // Never create a position the parse cannot vouch for; always keep an existing one in sync.
        if (!decorated.has(index) && !trustworthy) continue;

        const name = paramNames[index];
        const type = types && types[index];
        setParameterMetadata(target, propertyKey, index, {
            name: typeof name === 'string' ? name : undefined,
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
        types = reflect.getMetadata('design:paramtypes', target, propertyKey);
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
