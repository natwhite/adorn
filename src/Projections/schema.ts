/**
 * The JSON Schema projection — the second of the artifacts DEC-006 promises from one contract
 * declaration, after documentation (`./docs.ts`).
 *
 * Documentation proved the architecture end to end at the lowest available risk (ISSUES.md IDEA-7).
 * Schema is the next renderer over the *same extraction*: it answers "what contracts exist, on what,
 * with what params" exactly as documentation does, and diverges only in what it reads off each
 * descriptor — `schema()` instead of `describe()`.
 *
 * ## Layering (DEC-012, plan §2)
 *
 * This module imports from `Core/` only, exactly as `./docs.ts` does. It must never reach into a
 * decorator adapter — not `target`/`propertyKey`, not a stage-3 context, not `__decorate`. A
 * projection that binds to an adapter turns "many artifacts from one declaration" into "many
 * artifacts from the *legacy* syntax", stranding every consumer on standard decorators — the reach
 * problem DEC-003/DEC-012 exist to prevent. The mechanical guard is a test that reads this module's
 * own imports (see `schema.test.ts`), the twin of the one over `docs.ts`.
 *
 * ## Reusing the docs seam — but not the docs *model*
 *
 * `documentClass` produces a plain-data model (`ClassDoc`/`MethodDoc`/…) by walking the registry's
 * two bands, and its module header names step 1 (extraction) as the shared seam for the other
 * projections. This module reuses that seam at the level that matters: the **registry read API**
 * `getContractsForClass` / `getFieldContractsForClass`, which own the two-key-band walk (DEC-018)
 * and the inheritance union (DEC-021 fields, DEC-022 methods). Nothing here re-derives that walk.
 *
 * It does **not** consume `ClassDoc`. The docs model deliberately flattens each descriptor to a
 * `ConstraintDoc` carrying `constraint` + `kind` + `params` + `describe()` output, and drops the
 * `schema()` hook (docs.ts header, DEC-006's consumer table). Schema needs the fragment `schema()`
 * returns, and that fragment cannot be reconstructed from `params`: the under-claim logic lives
 * *inside* each descriptor's `schema()` — `matches` with flags degrades to `{type: 'string'}`, `url`
 * to `format: 'uri'` (`Contracts/string.ts`) — so rebuilding it from `params` would fork that logic
 * and reopen exactly the descriptor/projection drift DEC-010 exists to close (Q-4). So this module is
 * a **parallel extractor sharing the docs registry reads**, and it reads `descriptor.schema()`
 * directly off the descriptors those reads hand back. That is the path the task's "note it and read
 * the descriptor's `schema()` directly" calls for; `ConstraintDoc` carrying `params` is what a schema
 * projection *would* read if the fragment logic lived in the projection, and it deliberately does not.
 *
 * ## Under-claim, never over-claim (the whole ethic)
 *
 * A JSON Schema is validated *against* by a consumer, so a schema that over-claims — one that would
 * reject a value enforcement accepts — is worse than no schema: it turns a generated artifact into a
 * source of false rejections. Every degradation here is therefore toward the **weaker true
 * statement** (a necessary, not always sufficient, condition):
 *
 * - A constraint whose descriptor supplies no `schema()` hook contributes **nothing** — its position
 *   degrades to `{}` (accept anything) rather than a guessed bound. `{}` never rejects.
 * - `additionalProperties` and `required` are **never emitted** on a class's object schema. A field
 *   constraint bounds a field's *value when assigned*; it does not assert the property is always
 *   present, nor that no other properties exist. Emitting either would reject objects enforcement
 *   accepts (a partial DTO; an object with extra fields).
 * - Method argument tuples set no `minItems`/`maxItems` and no `items: false`: arity is not reliably
 *   recoverable (docs.ts, Q-10), and a variadic or trailing-optional call must not be rejected.
 * - The individual fragment degradations (`matches`+flags, `url`, `email`) are the descriptors' own,
 *   inherited unchanged — this module never re-tightens what a descriptor deliberately loosened.
 *
 * The direction is always: the emitted schema accepts **at least** everything enforcement accepts.
 *
 * ## Merging several constraints on one position (justified in DEC — see the proposed entry)
 *
 * `@GreaterThanEqual(1) @LessThanEqual(100)` on one parameter is two descriptors; their schema is one
 * object, `{type: 'number', minimum: 1, maximum: 100}`, not two. Stacked constraints are a
 * **conjunction** (every one must hold — the same logical AND the enforcement wrapper applies, and
 * the same union DEC-021/DEC-022 resolve down a prototype chain), so the merge must mean AND:
 *
 * - **Disjoint keywords coexist.** `minimum` and `maxLength` from different constraints simply sit
 *   side by side; a JSON Schema keyword only bites on an instance of its relevant type, so their
 *   conjunction is faithful with no reconciliation.
 * - **A repeated bound takes the tighter value** — `max` of the `minimum`/`exclusiveMinimum`/
 *   `minLength` family, `min` of the `maximum`/`exclusiveMaximum`/`maxLength` family. Two lower
 *   bounds AND-ed is the higher one; that is exactly the set enforcement checks, so it neither over-
 *   nor under-claims.
 * - **`type` resolves to the narrower** when it is `integer` vs `number` (`integer ⊂ number`, and the
 *   conjunction is `integer`). `Integer()` ∧ `GreaterThanEqual(1)` is `{type: 'integer', minimum: 1}`.
 * - **Anything that cannot be combined in place falls back to `allOf`** of the raw fragments — two
 *   distinct `pattern`s, two distinct `multipleOf`s, a genuine `type` contradiction. `allOf` *is*
 *   conjunction in JSON Schema, so it is always exact and can never over-claim; the flat merge above
 *   is only a readability optimisation for the common, combinable case.
 *
 * ## The emitted shape
 *
 * `schemaForClass(C)` returns one draft-2020-12 document. Its **root validates an instance of `C`**:
 * `{type: 'object', properties: {<instance fields>}}` — the strongest honest claim available, since a
 * field constraint is a class invariant (DEC-021) that guards every instance. Method argument tuples
 * and static members are carried under annotation keywords (`methods`, `staticMethods`,
 * `staticProperties`) that a validator ignores for instance validation but a tool can read; each is
 * itself a well-formed subschema (a method is `{type: 'array', prefixItems: [...]}`, an argument
 * list). Nothing is forced into `properties` that does not describe an instance, so the root never
 * over-claims.
 *
 * ## Installed-state is out of scope, deliberately
 *
 * The docs renderer flags a recorded-but-uninstalled contract loudly. A machine schema has no such
 * banner, and the schema is a projection of the **declaration** (what is contracted), matching the
 * docs *model*, which carries every recorded constraint regardless of `installed`. Whether a contract
 * is currently enforced at runtime is a separate fact the docs projection surfaces; it is not encoded
 * here, so the schema describes the intended contract rather than the current wiring state.
 *
 * ## Deliberately not built here
 *
 * No OpenAPI document, no `$ref` graph across classes, no arbitraries, no validation runtime. One
 * class → one self-contained schema, plus a registry-walk bundle.
 */

import {ConstraintDescriptor, JsonObject, JsonValue} from '../Core/Descriptor';
import {detectUnsatisfiableStack} from '../Core/unsatisfiable';
import {reportDiagnostic} from '../Core/diagnostics';
import {assertParameterName} from '../Core/parameterNames';
import {parseParameters} from '../Core/common';
import {
    assertDistinctParameterNames,
    ClassMethodContract,
    CONSTRUCTOR_KEY,
    ContractTarget,
    findConstructorHost,
    getEffectiveContract,
    getContractedClasses,
    getEffectiveParameterNames,
    getParsedParameterName,
    getContractsForClass,
    getDescriptionMethodKeysForClass,
    getDescriptionParameterIndices,
    getEffectiveMethodDescription,
    getEffectiveParameterDefault,
    getEffectiveParameterDescription,
    getEffectiveParameterOptional,
    getFieldContractsForClass,
    getParameterInstallFacts,
    MethodKey,
    ParameterContract,
} from '../Core/ContractRegistry';

// ---------------------------------------------------------------------------
// Public shape
// ---------------------------------------------------------------------------

/**
 * A JSON Schema document for one class. It *is* plain JSON data (a {@link JsonObject}) — unlike the
 * docs projection's `ClassDoc`, the schema projection's model and its output are the same thing,
 * because the artifact this projection produces is itself a schema.
 */
export type ClassSchema = JsonObject;

/**
 * The prescriptive tool-call schema {@link toolSchemaForMethod} / {@link toolSchemaFrom} emit for one
 * contracted method (DEC-048). Its posture is the opposite of `ClassSchema`'s: `ClassSchema` describes an
 * instance and under-claims (never `required`, never `additionalProperties`), while a `ToolSchema` specifies
 * the argument object a producer (an LLM) must send and is deliberately tight.
 *
 * Unlike `ClassSchema` (an *arbitrary* JSON document, hence `JsonObject`), a tool schema's shape is the
 * library's own guarantee — always exactly these keys — so it is typed structurally (DEC-072, voice-agent L3).
 * A `JsonObject` alias forced consumers back to hand-building `properties`/`required` (a `JsonValue | undefined`
 * property has no spread, a `readonly []` cannot satisfy a mutable index): the type defeated the single-source
 * thesis it was meant to serve. `readonly` throughout, because the stated audience is `strict`, readonly-first
 * codebases. Every value adorn emits here is a schema fragment (`properties`), a name (`required`), or a scalar.
 */
export interface ToolSchema {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, JsonValue>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
    readonly title?: string;
    readonly description?: string;
}

export interface SchemaOptions {
    /** Spaces per indent level for {@link serializeSchema}. Defaults to 2 (JSON house style). */
    readonly indent?: number;
}

/**
 * An LLM provider whose tool-schema compatibility profile adorn can target. Only `'openai'` has a strict
 * profile today (DEC-069/071/093); the type exists so that "strictness" is named as what it actually is — a
 * specific provider's compatibility rules — rather than a provider-independent boolean, and so further
 * providers slot in without overloading one flag.
 */
export type ToolSchemaProvider = 'openai';

/**
 * Target an LLM provider's tool-schema compatibility profile (DEC-093). What was originally the single boolean
 * `providerStrict` is really a (provider, strict) pair: strict mode is not provider-independent — it is
 * OpenAI's requirement that EVERY property sit in `required` with `additionalProperties:false` at every object
 * level. Both tool-schema entries ({@link toolSchemaForMethod}, {@link toolSchemaFrom}) accept these.
 */
export interface ProviderProfileOptions {
    /**
     * The provider whose compatibility profile to apply. Defaults to `'openai'` (the only profile today) when
     * {@link strict} is set. An explicitly unsupported provider is a loud build-time error — never a silent
     * fallback to OpenAI's rules — because naming the provider is the whole point: the profile is not generic.
     */
    readonly provider?: ToolSchemaProvider;
    /**
     * Apply the provider's strict-mode profile. For OpenAI, strict mode requires that EVERY property appear in
     * `required` and `additionalProperties:false` be set at EVERY object level — not only the root. When set,
     * one recursive pass promotes each field into `required` at its own level; a field that is not already
     * required must ADMIT NULL — declared nullable — so the model sends `null` and the validator accepts it
     * with no drift (nullability-in-the-declaration). A bare non-nullable optional, or an open map strict
     * cannot express, is refused at build time with an actionable message rather than deferred to a 400.
     */
    readonly strict?: boolean;
    /**
     * @deprecated Use `{ provider: 'openai', strict: true }`. Kept as a back-compatible alias for the original
     * boolean (DEC-071): `providerStrict: true` is exactly `{ provider: 'openai', strict: true }`.
     */
    readonly providerStrict?: boolean;
}

export interface ToolSchemaOptions extends ProviderProfileOptions {
    /**
     * Natural-language description of the tool, emitted as the schema's `description`. This is the
     * tool-level meaning ("look up a weather forecast") the model reads — distinct from each
     * parameter's own `describe()` bound, which the fragments already carry. Omitted when absent
     * (adorn is runtime-introspection only, so JSDoc is not a source — DEC-007).
     */
    readonly description?: string;
}

/** The dialect every document declares. draft 2020-12 is what `prefixItems`/`exclusiveMinimum:number` assume. */
const DIALECT = 'https://json-schema.org/draft/2020-12/schema';

const DEFAULT_INDENT = 2;

/** Sentinel: two fragments disagree on a keyword in a way the flat merge cannot combine. */
const CONFLICT = Symbol('schema-merge-conflict');

/**
 * Resolve a {@link ProviderProfileOptions} to the single question the strict pass asks — "apply OpenAI strict
 * mode?" (DEC-093). `strict` and the deprecated `providerStrict` alias each request it; `provider` defaults to
 * `'openai'`, the only profile today, so a bare `{ strict: true }` still means OpenAI. An explicitly
 * unsupported provider throws, rather than silently applying OpenAI's rules — the profile is named precisely
 * because it is provider-specific.
 */
function resolveProviderStrict(options: ProviderProfileOptions | undefined): boolean {
    if (!options) return false;
    if (options.provider !== undefined && options.provider !== 'openai') {
        throw new TypeError(
            `tool schema: provider '${String(options.provider)}' has no compatibility profile — only 'openai' ` +
                'is supported today. Omit `provider`, or pass `openai`.',
        );
    }
    return options.strict === true || options.providerStrict === true;
}

// ---------------------------------------------------------------------------
// Extraction — the plain schema object (mirrors documentClass)
// ---------------------------------------------------------------------------

/**
 * Build the JSON Schema for one class, across **both** contract bands and honouring inheritance.
 *
 * The two-key-band walk (instance members on the prototype, statics on the constructor) and the
 * inheritance union both live in `getContractsForClass` / `getFieldContractsForClass` (DEC-018,
 * DEC-021, DEC-022) — this reads them exactly as `documentClass` does, so an inherited constraint
 * appears in a subclass schema because the registry already resolved it, not because this module
 * re-walked the chain.
 *
 * Returns a document with an empty `properties` (and no method/static keywords) when nothing is
 * recorded — the empty case is a valid "an instance is an object with no contracted fields" schema,
 * not a failure.
 */
export function schemaForClass(constructor: Function): ClassSchema {
    if (typeof constructor !== 'function') {
        throw new TypeError('schemaForClass: expected a constructor function');
    }

    const name = constructor.name || '(anonymous class)';

    const properties: JsonObject = {};
    const staticProperties: JsonObject = {};
    getFieldContractsForClass(constructor).forEach(entry => {
        const fragment = mergeFragments(schemaFragmentsOf(entry.contract.constraints));
        (entry.isStatic ? staticProperties : properties)[String(entry.key)] = fragment;
    });

    const methods: JsonObject = {};
    const staticMethods: JsonObject = {};
    getContractsForClass(constructor).forEach(entry => {
        const schema = methodSchema(name, entry);
        (entry.isStatic ? staticMethods : methods)[String(entry.key)] = schema;
    });

    const document: JsonObject = {
        $schema: DIALECT,
        title: name,
        type: 'object',
        // Always present, possibly empty. `additionalProperties` and `required` are deliberately
        // absent — see the under-claim note in the module header.
        properties,
    };
    // Static members and method argument tuples are carried under annotation keywords a validator
    // ignores when validating an instance, so the root stays an honest instance schema.
    if (hasKeys(staticProperties)) {
        document.staticProperties = {type: 'object', properties: staticProperties};
    }
    if (hasKeys(methods)) document.methods = methods;
    if (hasKeys(staticMethods)) document.staticMethods = staticMethods;
    // The constructor's argument tuple (DEC-130), an annotation keyword like `methods`: a validator ignores it when
    // validating an instance, so the root stays an honest instance schema.
    const construction = constructorEntry(constructor);
    if (construction && construction.contract.params.some(p => p.constraints.length > 0)) {
        document[CONSTRUCTOR_KEY] = methodSchema(name, construction);
    }

    return canonicalize(document) as ClassSchema;
}

/**
 * Build a schema for every class in the enumerable registry (DEC-011) — the whole-registry walk a
 * generation run takes, mirroring `documentContracts`.
 *
 * Same runtime-introspection limitation as documentation (DEC-007): only classes whose module has
 * been imported and evaluated are visible, so a generation run needs an entry point that imports the
 * modules to be projected.
 */
export function schemaForContracts(): ClassSchema[] {
    return getContractedClasses().map(schemaForClass);
}

// ---------------------------------------------------------------------------
// The tool-call schema — a PRESCRIPTIVE sibling of schemaForClass (DEC-048)
// ---------------------------------------------------------------------------

/**
 * Project one contracted method to the tight, params-as-object schema an LLM tool-calling API wants
 * (IDEA-20 / DEC-048).
 *
 * ## A sibling of `schemaForClass`, not a flag on it — because the posture is opposite
 *
 * `schemaForClass` is **descriptive**: it validates an *instance*, under-claims on purpose, and never
 * emits `required` or `additionalProperties` (see the module header). A tool schema is
 * **prescriptive**: its root is a *method's parameters*, and it is the target a producer (the model)
 * is obligated to hit — so it emits `required` and `additionalProperties: false` and is tight enough
 * to steer the model and reject a hallucinated or missing argument. These are not in conflict; they
 * answer different questions for different consumers (a validator checking existing data vs a
 * generator being steered), which is exactly why they are two functions. `schemaForClass` is
 * untouched.
 *
 * ## It reuses the same merge internals — no fork (DEC-010)
 *
 * The per-parameter fragment is `mergeFragments(schemaFragmentsOf(...))`, the *same* extraction and
 * DEC-029 conjunction merge `methodSchema` runs (so `@GreaterThanEqual(1) @LessThanEqual(7)` is one
 * `{minimum:1, maximum:7}`, and a `@OneOf([...])` is one `{enum:[...]}`). Re-implementing the merge
 * would reopen the descriptor/projection drift DEC-010 closes. Layering is unchanged (DEC-012): it
 * reads `getContractsForClass` and `descriptor.schema()`, Core + Contracts only.
 *
 * ## The emitted shape
 *
 * ```
 * {
 *   title: "Class.method",
 *   description?: <options.description>,   // only when supplied
 *   type: "object",
 *   properties: { "<paramName>": <merged fragment>, … },
 *   required: [ <every param carrying ≥1 constraint> ],
 *   additionalProperties: false
 * }
 * ```
 *
 * - **Property names are the declared names (`@Name`, DEC-124).** A projected parameter with no declared
 *   name is refused with a `TypeError` naming each position and the fix: a name read from the method's
 *   source is renamed by a minifier, so it never keys a property (no `arg{index}` fallback either). The
 *   same class projects the same keys minified or not.
 * - **`required` = "carries ≥1 constraint"** (DEC-048). This is not a guess about TS optionality —
 *   `?`/defaults are unrecoverable at runtime (Q-10/Q-28) — it is backed by enforcement: the built-in
 *   predicates are total (BUG-4) and reject a missing argument (Q-7), so a constrained param already
 *   throws when absent. A described or named but unconstrained position is present in `properties` (as
 *   `{}`, accept-anything) and **not** required, a faithful subset.
 * - **`additionalProperties: false` always.** A method's parameter set is closed; this is the one
 *   keyword the tool schema asserts that runtime enforcement does not check — a producer-steering
 *   assertion, emitted honestly as prescriptive rather than as a claim about adorn's runtime.
 *
 * A method with contracted params carrying no expressible constraint, or one with none at all, yields
 * `{title, type:'object', properties:{}, required:[], additionalProperties:false}` — valid, not an
 * error. A method that does not exist on the class throws.
 *
 * Inherited contracts are included: `getContractsForClass` resolves the DEC-021/DEC-022 union, so a
 * subclass's inherited method parameters project exactly as its own would.
 *
 * ## The marker bands are UNIONED, not pivoted on the contract band (S1)
 *
 * `@Tool`/`@Describe` are recorded in their own bands, keyed independently of the contract band exactly
 * as the telemetry/sensitivity markers are. Pivoting solely on `getContractsForClass` would (a) NPE on a
 * `@Tool`-only method with no constrained params (no contract entry to read a marker off), and (b)
 * silently drop a `@Describe` on an *unconstrained* parameter. So the read target is resolved from the
 * class and the marker bands' method keys / parameter indices are unioned with the contract band —
 * mirroring `getTelemetryMethodKeysForClass`/`getTelemetryParameterIndices`. Consequences that hold:
 * a `@Tool('…') now(){}` projects to an empty-property schema *carrying its description*, and a
 * `@Describe`d unconstrained parameter surfaces in `properties` as `{description:'…'}`.
 */
export function toolSchemaForMethod(
    constructor: Function,
    method: string | symbol,
    options?: ToolSchemaOptions,
): ToolSchema {
    if (typeof constructor !== 'function') {
        throw new TypeError('toolSchemaForMethod: expected a constructor function');
    }

    const className = constructor.name || '(anonymous class)';
    // `'constructor'` is the constructor band (DEC-130): a "create" tool over its parameters.
    const entry =
        method === CONSTRUCTOR_KEY
            ? constructorEntry(constructor)
            : getContractsForClass(constructor).filter(candidate => candidate.key === method)[0];

    // S1: resolve the marker-read target from the class, unioning the description bands with the contract
    // band. A method may carry ONLY marker bands (@Tool / @Describe) and no constraint, in which case
    // `entry` is undefined but the method still projects.
    const site = resolveMethodSite(constructor, method, entry);

    // A projectable case is a contract entry, a marker site, or a real-but-uncontracted method (an empty
    // tool schema is the honest answer). Anything else is a typo and throws.
    if (!site && !methodIsDeclared(constructor, method)) {
        throw new Error(
            `toolSchemaForMethod: ${className} has no method '${String(method)}'. Pass the name of a ` +
                'method declared on the class (contracted or not).',
        );
    }

    const properties: JsonObject = {};
    const required: string[] = [];

    if (site) {
        const target = site.target;
        const paramByIndex = new Map<number, ParameterContract>();
        (site.params || []).forEach(parameter => paramByIndex.set(parameter.index, parameter));

        // The projected positions: every constrained one, unioned with the @Describe- and @Name-marked indices (S1
        // Failure B), so a described-but-unconstrained parameter is not dropped. A position the registry knows only
        // from the source text (a name parse, no declaration) is not part of the contract and is not projected.
        // Sorted so `required` stays in parameter-index order.
        const declaredNames = getEffectiveParameterNames(target, method);
        const indices = new Set<number>();
        (site.params || []).forEach(parameter => {
            if (parameter.constraints.length > 0) indices.add(parameter.index);
        });
        getDescriptionParameterIndices(target, method).forEach(index => indices.add(index));
        declaredNames.forEach((_name, index) => indices.add(index));

        // DEC-124: a tool schema keys each parameter by its DECLARED name. A name read from the method's source is
        // renamed by a minifier (differently in two builds), so a projected position without `@Name` is refused,
        // never keyed `arg{i}` or by a parsed letter. Distinct names are checked across the hierarchy too.
        const unnamed = Array.from(indices)
            .sort((a, b) => a - b)
            .filter(index => !declaredNames.has(index));
        if (unnamed.length > 0) refuseUnnamedToolParameters(className, method, target, unnamed);
        assertDistinctParameterNames(target, method);

        // The positions the installed wrapper skips when `undefined` (DEC-120): `@Optional`/`@Default` AND a typed
        // position at or past the wrapped method's `Function.length` (a default parameter, DEC-086). Read when the
        // method was installed, so `required` is what enforcement refuses to miss (DEC-029); the registry's marker
        // read covers a method never installed.
        const installed = getParameterInstallFacts(target, method)?.installed;

        Array.from(indices)
            .sort((a, b) => a - b)
            .forEach(index => {
                const parameter = paramByIndex.get(index);
                const constraints = parameter ? parameter.constraints : [];
                const name = declaredNames.get(index) as string;
                const fragment = mergeFragments(schemaFragmentsOf(constraints));

                // `@Describe` (S1): the property's `description`, the SOLE source of one — the tool schema
                // deliberately does not fall back to the constraint's `describe()` prose (plan §4.3).
                const desc = getEffectiveParameterDescription(target, method, index);
                if (typeof desc === 'string') fragment.description = desc;

                // `@Default` (DEC-051): emit `{default}` as a non-asserting annotation — safe in either
                // schema posture (a validator ignores it), so it can never over-claim (M1).
                const def = getEffectiveParameterDefault(target, method, index);
                if (def !== undefined) fragment.default = def;

                // Prescriptive recursive tightening (DEC-055): a `@Shape` fragment is closed here (only in
                // the tool schema, never in `schemaForClass`). A no-op for every non-object fragment.
                properties[name] = tightenObjects(fragment);

                // `@Optional` (DEC-051): an effective-optional parameter stays in `properties` but is
                // dropped from `required`. Derived from what the installer's absent-arg guard skips (above),
                // so the schema and enforcement cannot drift (invariant 4). `required` still means
                // "carries ≥1 constraint" (DEC-048) for every non-optional position.
                const optional = installed
                    ? installed.optionalIndices.indexOf(index) !== -1
                    : getEffectiveParameterOptional(target, method, index);
                if (constraints.length > 0 && !optional) required.push(name);
            });
    }

    let document: JsonObject = {
        title: `${className}.${String(method)}`,
        type: 'object',
        properties,
        required,
        additionalProperties: false,
    };

    // Tool-level description: the call-site option wins (an override point); `@Tool('…')` is the
    // co-located declarative default. Emitted only when one is present (adorn is runtime-only — no
    // JSDoc source, DEC-007).
    const toolDesc =
        options && typeof options.description === 'string'
            ? options.description
            : site
              ? getEffectiveMethodDescription(site.target, method)
              : undefined;
    if (typeof toolDesc === 'string') document.description = toolDesc;

    // OpenAI strict mode (DEC-071): the SAME recursive pass `toolSchemaFrom` runs, applied to the method's
    // document — promote every property into `required` at each object level (nullable-if-not-already), or
    // refuse a bare non-nullable optional / open map. Runs before `canonicalize` so promotions get ordered;
    // decorator-flavored diagnostics via STRICT_CTX_METHOD.
    if (resolveProviderStrict(options)) {
        document = strictifyForProvider(document, '', STRICT_CTX_METHOD) as JsonObject;
    }

    // `document` was assembled as exactly the ToolSchema shape; canonicalize only reorders keys. The
    // structured ToolSchema (DEC-072) no longer overlaps JsonValue enough for a direct cast, so go via unknown.
    return canonicalize(document) as unknown as ToolSchema;
}

/**
 * The DEC-124 refusal: a tool schema keys each parameter by name, so every projected position needs a declared
 * one. Names each position (with the label its source gives, when there is one) and the fix.
 */
function refuseUnnamedToolParameters(
    className: string,
    method: string | symbol,
    target: ContractTarget,
    unnamed: ReadonlyArray<number>,
): never {
    // Labels for the message only: the recorded parse, else a parse of the method itself (a method no adorn wrapper
    // was built over, such as a `@Tool`/`@Describe`-only one, has none recorded).
    let source: ReadonlyArray<string> | undefined;
    const labelOf = (index: number): string | undefined => {
        const recorded = getParsedParameterName(target, method, index);
        if (recorded !== undefined) return recorded;
        if (!source) {
            let found: unknown;
            for (
                let cursor: object | null = target;
                cursor && found === undefined;
                cursor = Object.getPrototypeOf(cursor)
            )
                found = Object.getOwnPropertyDescriptor(cursor, method)?.value;
            source = typeof found === 'function' ? parseParameters(found).names : [];
        }
        return source[index];
    };
    const labels = unnamed.map(index => {
        const parsed = labelOf(index);
        return parsed !== undefined ? `${index} ('${parsed}')` : String(index);
    });
    const example = unnamed.map(labelOf).find(Boolean) ?? 'location';
    throw new TypeError(
        `toolSchemaForMethod: ${className}.${String(method)} has ${unnamed.length === 1 ? 'a parameter' : 'parameters'} ` +
            `with no declared name: ${labels.join(', ')}. A tool schema keys each parameter by name, and a name read ` +
            "from the method's source is renamed by a minifier (DEC-124). Fix: add @Name('...') to each, e.g. " +
            `@Name('${example}') @NotEmpty() ${example}: string.`,
    );
}

/**
 * One parameter of a descriptor-first tool schema (DEC-061) — the inline equivalents of the `@Optional`
 * `/@Describe`/`@Default` markers the method version reads from the registry.
 */
export interface ToolParamSpec {
    /** One descriptor, or a stack conjoined exactly as stacked param decorators are (`mergeFragments`). */
    readonly descriptor: ConstraintDescriptor | ReadonlyArray<ConstraintDescriptor>;
    /**
     * The parameter's name, the slot key `contract()` reads (DEC-123). When present it must equal the key the spec
     * is listed under (DEC-124), so one named slot literal can be shared between `contract()` and `toolSchemaFrom`.
     */
    readonly name?: string;
    /** `@Optional` equivalent — drops the param from `required`; it stays in `properties`. */
    readonly optional?: boolean;
    /** `@Describe` equivalent — the property's `description`. */
    readonly description?: string;
    /** `@Default` equivalent — a non-asserting `{default}` annotation. */
    readonly default?: JsonValue;
}

/** Input to {@link toolSchemaFrom}: named descriptors (or {@link ToolParamSpec}s), no class required. */
export interface ToolSchemaFromInput {
    /** Emitted as the schema's `title` when present. */
    readonly name?: string;
    /** Emitted as the top-level `description` when present. */
    readonly description?: string;
    readonly params: {readonly [paramName: string]: ConstraintDescriptor | ToolParamSpec};
}

/**
 * The **descriptor-first** sibling of {@link toolSchemaForMethod} (DEC-061 / IDEA-30) — builds the same
 * prescriptive `{type:'object', properties, required, additionalProperties:false}` envelope from named
 * *descriptors* rather than from a decorated method. This is what makes a **per-session** enum expressible
 * in the projection: `toolSchemaForMethod` reads the decorator registry (fixed at module load), whereas
 * `ArrayContracts.ArrayOf(EnumContracts.OneOf([...roster]))` is just a function call, so a schema whose
 * members are known only at session start projects here without a class — one declaration, per session,
 * feeding both the tool definition (`.schema()`) and the model's-reply validator (`Verify.check`).
 *
 * It **reuses** `schemaFragmentsOf`/`mergeFragments`/`tightenObjects`/`canonicalize` unchanged (living in
 * this module to reach them), so the DEC-029 merge is not forked (the only thing DEC-010 forbids) and a
 * `@Shape`/`@ArrayOf` param is recursively tightened identically to the method version. `required` mirrors
 * the DEC-048 rule ("carries a constraint and is not `optional`"); every listed param has ≥1 descriptor by
 * construction, so `optional` is the only way to drop one.
 */
export function toolSchemaFrom(input: ToolSchemaFromInput, options?: ProviderProfileOptions): ToolSchema {
    if (!input || typeof input !== 'object' || !input.params || typeof input.params !== 'object') {
        throw new TypeError('toolSchemaFrom: expected `{ params: { <name>: descriptor | spec } }`');
    }
    const providerStrict = resolveProviderStrict(options);

    const properties: JsonObject = {};
    const required: string[] = [];

    for (const paramName of Object.keys(input.params)) {
        // DEC-124: a key is a declared parameter name, so it takes the same rule `@Name` does. An own `__proto__` key
        // (from `JSON.parse`, or `defineProperty`) would otherwise land in `required` and set the prototype of
        // `properties` instead of adding a property: a schema no argument object can satisfy.
        assertParameterName(paramName, `toolSchemaFrom: params key '${paramName}'`);
        const raw = input.params[paramName];
        const spec: ToolParamSpec = isToolParamSpec(raw) ? raw : {descriptor: raw};
        if (spec.name !== undefined && spec.name !== paramName) {
            throw new TypeError(
                `toolSchemaFrom: params['${paramName}'] carries name '${String(spec.name)}'. A spec's name is the key ` +
                    'it is listed under (DEC-124): list it as that key, or drop the name.',
            );
        }
        const descriptors = Array.isArray(spec.descriptor) ? spec.descriptor : [spec.descriptor];

        // GAP-20 (round-4 §2.3): the same unsatisfiable-stack diagnostic the installer runs at `@Contract()`
        // time, now on the descriptor-first path the README recommends. A `[ArrayOf(...), OneOf([...])]` stack
        // projects a plausible-but-always-false schema; report it rather than emit it silently. Report-only,
        // dev-gated, reads only `schema()` — no decorator knowledge (DEC-012), shared with the installer (DEC-010).
        const unsat = detectUnsatisfiableStack(descriptors);
        if (unsat) {
            reportDiagnostic(
                'ADN0002',
                `[adorn] toolSchemaFrom: parameter '${paramName}' stacks \`${unsat[0]}\` (a container) with ` +
                    `\`${unsat[1]}\` (a primitive enum/const) — an always-false conjunction, so the emitted schema ` +
                    'is unsatisfiable (the parameter would reject every value, including []).\n' +
                    '  Fix — put the enum INSIDE the container, e.g. ArrayContracts.ArrayOf(EnumContracts.OneOf([...])).\n' +
                    '  (adorn development-mode diagnostic; silenced in production / setContractDiagnosticsEnabled(false).)',
            );
        }

        const fragment = mergeFragments(schemaFragmentsOf(descriptors));
        if (typeof spec.description === 'string') fragment.description = spec.description;
        if (spec.default !== undefined) fragment.default = spec.default;

        properties[paramName] = tightenObjects(fragment);
        if (!spec.optional) required.push(paramName);
    }

    let document: JsonObject = {type: 'object', properties, required, additionalProperties: false};
    if (typeof input.name === 'string') document.title = input.name;
    if (typeof input.description === 'string') document.description = input.description;
    // OpenAI strict mode requires every property in `required` AND `additionalProperties:false` at EVERY object
    // level, not just the root (Q-32b, DEC-069). One recursive pass promotes each null-admitting optional into
    // `required` — a `Nullable(...)`-declared field, so schema and validator both accept the model's `null` (no
    // drift) — and refuses a bare non-nullable optional or an open map. Runs before `canonicalize` so promotions
    // get ordered; subsumes the top-level per-param handling (a top-level optional param is just the root object's).
    if (providerStrict) document = strictifyForProvider(document, '', STRICT_CTX_FROM) as JsonObject;
    // `document` was assembled as exactly the ToolSchema shape; canonicalize only reorders keys. The
    // structured ToolSchema (DEC-072) no longer overlaps JsonValue enough for a direct cast, so go via unknown.
    return canonicalize(document) as unknown as ToolSchema;
}

/** A bare `ConstraintDescriptor` never carries a `descriptor` key; a {@link ToolParamSpec} always does. */
function isToolParamSpec(raw: ConstraintDescriptor | ToolParamSpec): raw is ToolParamSpec {
    return 'descriptor' in raw;
}

/** Where a method's markers are read from — the contract target, or the marker-band target when the
 * method has no contract but carries a `@Tool`/`@Describe`. `params` is present only for a contracted
 * method (the marker-only case has no parameter contracts to carry). */
interface MethodSite {
    readonly isStatic: boolean;
    readonly target: ContractTarget;
    readonly params?: ReadonlyArray<ParameterContract>;
}

/**
 * Resolve the marker-read site for `method`: the contract entry when there is one, else the description
 * band's site (a `@Tool`/`@Describe`-only method), else `undefined` (a real-but-unmarked method → empty
 * schema, or a typo caught by the caller). Mirrors the telemetry projection's `collectSites` union,
 * narrowed to one method.
 */
function resolveMethodSite(
    constructor: Function,
    method: MethodKey,
    entry: ClassMethodContract | undefined,
): MethodSite | undefined {
    if (entry) return {isStatic: entry.isStatic, target: entry.target, params: entry.contract.params};
    if (method === CONSTRUCTOR_KEY) {
        // A constructor carrying only markers (`@Describe`, `@Name`) projects from its host, as a method does.
        const host = findConstructorHost(constructor);
        return host ? {isStatic: true, target: host} : undefined;
    }
    const marked = getDescriptionMethodKeysForClass(constructor).filter(m => m.key === method)[0];
    if (marked) return {isStatic: marked.isStatic, target: marked.target};
    return undefined;
}

/**
 * Whether `method` is a real member of `constructor` — an instance method on the prototype chain, or
 * a static on the constructor chain — excluding the `Object.prototype`/`Function.prototype` members
 * every object inherits, so `'toString'`/`'name'` are not mistaken for a declared method. Used only
 * to distinguish an uncontracted-but-real method (empty tool schema) from a typo (throw).
 */
function methodIsDeclared(constructor: Function, method: string | symbol): boolean {
    // Every class has a constructor (DEC-130); an uncontracted one projects to an empty tool schema.
    if (method === CONSTRUCTOR_KEY) return true;
    const owns = Object.prototype.hasOwnProperty;
    for (
        let proto: object | null = constructor.prototype;
        proto && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto)
    ) {
        if (owns.call(proto, method)) return true;
    }
    for (
        let ctor: Function | null = constructor;
        typeof ctor === 'function' && ctor !== Function.prototype;
        ctor = Object.getPrototypeOf(ctor)
    ) {
        if (owns.call(ctor, method)) return true;
    }
    return false;
}

// ---------------------------------------------------------------------------
// Serialisation — the convenience that renders JSON (mirrors generateMarkdown)
// ---------------------------------------------------------------------------

/**
 * Serialise one class schema, or a whole array of them, to a JSON string.
 *
 * A single schema serialises as-is. An array serialises as a **bundle** — one document whose `$defs`
 * holds each class schema by title, with the inner per-class `$schema` stripped since the bundle's
 * own declares the dialect for all of them. An empty array is an honest empty bundle (`$defs: {}`),
 * not an error, exactly as an empty documentation model renders rather than throwing.
 */
export function serializeSchema(
    schema: ClassSchema | ReadonlyArray<ClassSchema>,
    options?: SchemaOptions,
): string {
    const indent = options && typeof options.indent === 'number' ? options.indent : DEFAULT_INDENT;
    // `Array.isArray`'s guard is `arg is any[]`, which does not narrow a `readonly` array out of the
    // union, so the single-schema branch is reached by exclusion and cast rather than by narrowing.
    const document: JsonObject = Array.isArray(schema) ? bundle(schema) : (schema as ClassSchema);
    return JSON.stringify(canonicalize(document), null, indent) + '\n';
}

/**
 * Walk the registry and serialise it in one call — the entry point a schema-generation script uses.
 *
 * Equivalent to `serializeSchema(schemaForContracts(), options)`.
 */
export function generateSchema(options?: SchemaOptions): string {
    return serializeSchema(schemaForContracts(), options);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * A method projects to its **argument tuple** — `{type: 'array', prefixItems: [<per-parameter>]}` —
 * plus, when it carries a reified `@Returns` contract (DEC-033), a `returns` sub-schema for the
 * return value (the OpenAPI-response half, IDEA-7/IDEA-12).
 *
 * Positions are filled `0..maxContractedIndex`; a gap (an undecorated position before a decorated
 * one) is `{}` (accept anything), the same gap-filling `docs.ts` does for signatures. No `minItems`/
 * `maxItems` and no `items: false`: arity is not reliably known and a trailing-optional or variadic
 * call must not be rejected (under-claim).
 *
 * `returns` is built from the descriptor `post` band with the exact same `schema()`-hook extraction and
 * conjunction merge parameters use — a descriptor with no `schema()` hook contributes `{}`, and the
 * whole under-claim discipline is inherited unchanged. It is an annotation keyword a tuple-validator
 * ignores (like `methods`/`staticMethods`), emitted only when the band is non-empty, so the argument
 * tuple stays an honest tuple schema.
 */
function methodSchema(className: string, entry: ClassMethodContract): JsonObject {
    const params = entry.contract.params;

    let highest = -1;
    params.forEach(parameter => {
        if (parameter.index > highest) highest = parameter.index;
    });

    const schema: JsonObject = {title: `${className}.${String(entry.key)}`, type: 'array'};

    if (highest >= 0) {
        const prefixItems: JsonValue[] = [];
        for (let index = 0; index <= highest; index++) {
            const match = params.filter(parameter => parameter.index === index)[0];
            prefixItems.push(match ? mergeFragments(schemaFragmentsOf(match.constraints)) : {});
        }
        schema.prefixItems = prefixItems;
    }

    const post = entry.contract.post;
    if (post.length > 0) {
        schema.returns = mergeFragments(schemaFragmentsOf(post));
    }

    return schema;
}

/**
 * The constructor band of `constructor` as a class entry (DEC-130), or `undefined` when nothing records it. Its
 * target is the constructor host (DEC-128), which every marker and install-fact read takes as a method's target.
 */
function constructorEntry(constructor: Function): ClassMethodContract | undefined {
    const host = findConstructorHost(constructor);
    const contract = host ? getEffectiveContract(host, CONSTRUCTOR_KEY) : undefined;
    if (!host || !contract) return undefined;
    return {key: CONSTRUCTOR_KEY, contract, isStatic: true, target: host};
}

/**
 * The schema fragments for a constraint list, in order. A descriptor with no `schema()` hook
 * contributes nothing — the honest-degradation floor: a constraint we cannot express weakens the
 * position to "accept anything" rather than asserting a bound we cannot back.
 */
function schemaFragmentsOf(constraints: ReadonlyArray<ConstraintDescriptor>): JsonObject[] {
    const fragments: JsonObject[] = [];
    constraints.forEach(descriptor => {
        const hook = descriptor.schema;
        if (typeof hook !== 'function') return;
        const fragment = hook();
        if (fragment && typeof fragment === 'object' && !Array.isArray(fragment)) {
            fragments.push(fragment);
        }
    });
    return fragments;
}

/**
 * Compose several fragments as a **conjunction** (see the module header).
 *
 * `{}` for the empty case (accept anything); the single fragment cloned for one; a flat keyword merge
 * where every collision combines; and an `allOf` of the raw fragments the moment any keyword cannot
 * be combined in place. `allOf` is exact conjunction, so the fallback can never over-claim.
 */
function mergeFragments(fragments: JsonObject[]): JsonObject {
    if (fragments.length === 0) return {};
    if (fragments.length === 1) return {...fragments[0]};

    const merged: JsonObject = {};
    let conflicted = false;

    for (const fragment of fragments) {
        for (const key of Object.keys(fragment)) {
            if (!(key in merged)) {
                merged[key] = fragment[key];
                continue;
            }
            const existing = merged[key];
            const incoming = fragment[key];
            // Both are present here (`key in merged`, and `key` came from `fragment`'s own keys); the guard
            // only satisfies the JsonObject index's `| undefined` artifact (JSON carries no undefined).
            if (existing === undefined || incoming === undefined) continue;
            const combined = combineKeyword(key, existing, incoming);
            if (combined === CONFLICT) {
                conflicted = true;
                break;
            }
            merged[key] = combined;
        }
        if (conflicted) break;
    }

    if (conflicted) return {allOf: fragments.map(fragment => ({...fragment}))};
    return merged;
}

/**
 * Prescriptive recursive tightening (DEC-055), applied by {@link toolSchemaForMethod} to each parameter
 * fragment — never by `schemaForClass`, which stays descriptive (DEC-029).
 *
 * A FIXED-key object (a `Fields`, which `@Shape` also builds since DEC-116: carries `properties` and is not
 * already an open map) is closed with `additionalProperties:false` and its own `required` (every property when
 * it carries none). The two halves have DIFFERENT postures — the same split the top level already makes
 * (module header / DEC-048), applied one level down:
 *
 * - **`required` is exact (no drift):** a `Fields` emits the non-optional subset, each a field whose absence
 *   its predicate rejects — the tool schema's `required` is exactly what enforcement rejects a missing field for.
 * - **`additionalProperties:false`** is enforced for an exact object (the default, DEC-114/116) and
 *   PRESCRIPTIVE-ONLY for an open one (`{extra: 'allow'}`), whose predicate lets extra keys pass while this
 *   keyword steers the model against them. That is drift in the *safe* direction (the model is held tighter
 *   than adorn enforces) — a producer-steering assertion, exactly like the top-level
 *   `additionalProperties:false`, never a claim about adorn's runtime (the round-3 review, §6).
 *
 * Recursion descends through array `items` and through an OPEN dictionary's `additionalProperties` schema
 * (which stays open — `@Dictionary` is not a fixed object), so a nested `@Shape` inside a `@Dictionary` or
 * `@ArrayOf` is tightened too. Every other shape — a primitive fragment, an `allOf`, a leaf — passes
 * through untouched; only the two container shapes the descriptors actually emit are descended.
 */
function tightenObjects(fragment: JsonValue): JsonValue {
    if (!isObjectFragment(fragment)) return fragment;

    if (typeIncludes(fragment, 'object')) {
        const properties = fragment.properties;
        const additional = fragment.additionalProperties;
        // A fixed-key DTO (an open `Fields(..., {extra: 'allow'})` or `@Shape(C, {extra: 'allow'})`, incl. a `Nullable(...)` one whose
        // `type` is `['object','null']` — D-3): carries `properties`, no `additionalProperties` yet → close (the
        // prescriptive DEC-055 steer) + require (the null branch stays). An EXACT `Fields` (the default, DEC-114)
        // already carries `additionalProperties:false` AND its own `required`: it takes the same branch, so its
        // properties are still tightened and the keyword is written once. A fragment that is closed but carries no
        // `required` (a consumer schema) is NOT taken here: synthesising a `required` for it would claim fields
        // enforcement doesn't require, and 0.2.0 passed it through unchanged.
        if (
            isObjectFragment(properties) &&
            (!('additionalProperties' in fragment) ||
                (fragment.additionalProperties === false && Array.isArray(fragment.required)))
        ) {
            const tightened: JsonObject = {};
            Object.keys(properties).forEach(name => {
                const prop = properties[name];
                if (prop === undefined) return; // JSON has no undefined (JsonObject index artifact)
                tightened[name] = tightenObjects(prop);
            });
            // Respect a pre-existing `required` — a `@Fields` fragment carries its own optional-aware subset
            // (round-4 §2.1), so an optional field is NOT force-required. A fragment with none → require all.
            const required = Array.isArray(fragment.required) ? fragment.required : Object.keys(properties);
            return {...fragment, properties: tightened, required, additionalProperties: false};
        }
        // `@Dictionary` (open map): stays open, but tighten its value schema (e.g. a dict of `@Shape`).
        if (isObjectFragment(additional)) {
            return {...fragment, additionalProperties: tightenObjects(additional)};
        }
        return fragment;
    }

    // `@ArrayOf` (list, incl. a nullable `['array','null']`): tighten the element schema (e.g. an array of `@Shape`).
    if (typeIncludes(fragment, 'array')) {
        const items = fragment.items;
        if (isObjectFragment(items)) return {...fragment, items: tightenObjects(items)};
    }

    return fragment;
}

/** Whether `fragment.type` is `t`, or an array of types INCLUDING `t` — a `@Nullable` null-union (`['object','null']`). */
function typeIncludes(fragment: JsonObject, t: string): boolean {
    const type = fragment.type;
    return type === t || (Array.isArray(type) && type.indexOf(t) !== -1);
}

/** Whether a fragment permits `null` — a hookless `{}`, a `null` in its `type` array, or an `anyOf` null branch. */
function fragmentAdmitsNull(fragment: JsonValue): boolean {
    if (!isObjectFragment(fragment)) return false;
    if (Object.keys(fragment).length === 0) return true; // a hookless `{}` accepts anything, `null` included
    if (typeIncludes(fragment, 'null')) return true;
    const anyOf = fragment.anyOf;
    return (
        Array.isArray(anyOf) && anyOf.some(member => isObjectFragment(member) && typeIncludes(member, 'null'))
    );
}

/**
 * Caller-facing phrasing for {@link strictifyForProvider}'s refusals (DEC-071). The strictify pass is shared
 * by BOTH tool-schema entries, but its two errors must speak the caller's own idiom: a `toolSchemaForMethod`
 * user writes `@Nullable(...)` / `@Shape(...)` decorators, a `toolSchemaFrom` user writes descriptors. Naming
 * the wrong function, or telling a decorator author to reach for `NullableContracts.Nullable`, is a diagnostic
 * that sends them to fix code they never wrote — so each entry supplies its own advice.
 */
interface StrictifyContext {
    /** Names the offending call in the error, e.g. `toolSchemaForMethod(..., { providerStrict })`. */
    readonly fn: string;
    /** How to make a field admit null on this surface (a decorator vs a descriptor). */
    readonly nullableFix: string;
    /** How to replace an open map on this surface. */
    readonly mapFix: string;
}

/** The descriptor-first idiom — {@link toolSchemaFrom}. */
const STRICT_CTX_FROM: StrictifyContext = {
    fn: "toolSchemaFrom({ provider: 'openai', strict: true })",
    nullableFix: 'Declare it NullableContracts.Nullable(...) (so schema and validator both admit null)',
    mapFix: 'Model the object with Fields({...})',
};

/** The decorated-method idiom — {@link toolSchemaForMethod}. */
const STRICT_CTX_METHOD: StrictifyContext = {
    fn: "toolSchemaForMethod(..., { provider: 'openai', strict: true })",
    nullableFix: 'Declare it @Nullable(...) (so schema and validator both admit null)',
    mapFix: 'Model the object with @Shape(FieldClass) instead of an open @Dictionary(...)',
};

/**
 * Make a schema OpenAI-`strict`-compatible, recursively (Q-32b, DEC-069): at EVERY object level, `required`
 * becomes ALL keys and `additionalProperties` becomes `false`. A property not already required must ADMIT NULL
 * (a `Nullable(...)`-declared field) to be promoted — else strict cannot express it and we refuse loudly: a
 * bare non-nullable optional, or an open `@Dictionary` map. Gated by `{providerStrict}`; runs before
 * `canonicalize`. Purely structural — clones each node, never mutates its input, so descriptor fragments are safe.
 *
 * Shared by both tool-schema entries (DEC-071); `ctx` carries the caller's idiom for the two refusals so the
 * diagnostic points at code the caller actually wrote (a decorator vs a descriptor).
 */
function strictifyForProvider(node: JsonValue, path: string, ctx: StrictifyContext): JsonValue {
    if (!isObjectFragment(node)) return node;
    const out: JsonObject = {...node};
    const where = path || '(root)';

    // Recurse into structural positions first.
    for (const keyword of ['anyOf', 'allOf', 'oneOf']) {
        const branches = out[keyword];
        if (Array.isArray(branches)) {
            out[keyword] = branches.map((member, index) =>
                strictifyForProvider(member, `${path}.${keyword}[${index}]`, ctx),
            );
        }
    }
    if (typeIncludes(out, 'array') && isObjectFragment(out.items)) {
        out.items = strictifyForProvider(out.items, `${path}.items`, ctx);
    }

    if (typeIncludes(out, 'object')) {
        // An OPEN map (`@Dictionary`) — strict requires closed objects, so it cannot be expressed.
        if ('additionalProperties' in out && out.additionalProperties !== false) {
            throw new TypeError(
                `${ctx.fn}: ${where} is an open map — OpenAI strict requires closed objects ` +
                    '(additionalProperties:false), so a Dictionary(...) cannot be expressed under strict. ' +
                    `${ctx.mapFix}, or call without strict mode.`,
            );
        }
        if (isObjectFragment(out.properties)) {
            const propKeys = Object.keys(out.properties);
            // A fixed-property object with NO `required` array means all-required (a consumer fragment; an
            // `allOf` member never passes through `tightenObjects`, review Finding 1). Treat every field as
            // already-required, so we never demand nullability of a genuinely-required field.
            const already = new Set<string>(
                Array.isArray(out.required) ? (out.required as string[]) : propKeys,
            );
            const props: JsonObject = {};
            for (const key of propKeys) {
                const prop = out.properties[key];
                if (prop === undefined) continue; // JSON has no undefined (JsonObject index artifact)
                const child = strictifyForProvider(prop, `${path}.properties.${key}`, ctx);
                props[key] = child;
                if (!already.has(key) && !fragmentAdmitsNull(child)) {
                    throw new TypeError(
                        `${ctx.fn}: '${key}' at ${where} is optional but not nullable — OpenAI strict requires ` +
                            `every property in \`required\`. ${ctx.nullableFix}, or call without ` +
                            'strict mode.',
                    );
                }
            }
            out.properties = props;
            out.required = propKeys; // every key is now required (promoted-if-nullable, else we threw above)
            if (!('additionalProperties' in out)) out.additionalProperties = false;
        }
    }
    return out;
}

/** A `JsonValue` that is a plain object (not null, not an array) — the fragments the tightener descends. */
function isObjectFragment(value: JsonValue | undefined): value is JsonObject {
    return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The `minimum`/`exclusiveMinimum`/`minLength` family: a conjunction takes the **tighter** (higher) bound. */
const LOWER_BOUND_KEYWORDS = new Set(['minimum', 'exclusiveMinimum', 'minLength']);
/** The `maximum`/`exclusiveMaximum`/`maxLength` family: a conjunction takes the **tighter** (lower) bound. */
const UPPER_BOUND_KEYWORDS = new Set(['maximum', 'exclusiveMaximum', 'maxLength']);

/**
 * Combine one keyword's two values under conjunction, or {@link CONFLICT} when the flat merge cannot.
 * Equal values collapse to themselves, so only genuine disagreements reach the family rules.
 */
function combineKeyword(key: string, a: JsonValue, b: JsonValue): JsonValue | typeof CONFLICT {
    if (sameJson(a, b)) return a;
    if (key === 'type') return combineType(a, b);
    if (LOWER_BOUND_KEYWORDS.has(key) && typeof a === 'number' && typeof b === 'number') {
        return Math.max(a, b);
    }
    if (UPPER_BOUND_KEYWORDS.has(key) && typeof a === 'number' && typeof b === 'number') {
        return Math.min(a, b);
    }
    return CONFLICT;
}

/**
 * `integer ⊂ number`, so a conjunction of the two is `integer` — the stricter, and exactly the set
 * enforcement checks. Any other unequal pair is a genuine contradiction the flat merge defers to
 * `allOf` (an unsatisfiable conjunction accepts nothing, so even an `allOf` that a validator treats
 * as always-false is faithful — it cannot reject a value enforcement accepts, because enforcement
 * accepts none).
 */
function combineType(a: JsonValue, b: JsonValue): JsonValue | typeof CONFLICT {
    if ((a === 'integer' && b === 'number') || (a === 'number' && b === 'integer')) return 'integer';
    return CONFLICT;
}

/** Serialise an array of class schemas into one bundle document keyed by class title under `$defs`. */
function bundle(schemas: ReadonlyArray<ClassSchema>): JsonObject {
    const defs: JsonObject = {};
    schemas.forEach(schema => {
        const title = typeof schema.title === 'string' ? schema.title : '(anonymous class)';
        const embedded: JsonObject = {};
        Object.keys(schema).forEach(key => {
            // The bundle's own `$schema` declares the dialect for every embedded resource.
            if (key !== '$schema') embedded[key] = schema[key];
        });
        defs[title] = embedded;
    });
    return {$schema: DIALECT, $defs: defs};
}

/**
 * Recursively order object keys so a regenerated schema produces no spurious diff. Well-known
 * keywords lead in a natural reading order; the rest fall back to alphabetical. Array order is
 * preserved — it is semantic (`prefixItems` is positional).
 */
function canonicalize(value: JsonValue): JsonValue {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === 'object') {
        const object = value as JsonObject;
        const ordered: JsonObject = {};
        Object.keys(object)
            .sort(compareKeys)
            .forEach(key => {
                const entry = object[key];
                if (entry === undefined) return; // JSON has no undefined (JsonObject index artifact)
                ordered[key] = canonicalize(entry);
            });
        return ordered;
    }
    return value;
}

const KEY_ORDER = [
    '$schema',
    '$id',
    '$ref',
    '$defs',
    'title',
    'description',
    'type',
    'enum',
    // `const` (DEC-056 `@Const`) sits beside `enum` — its single-literal sibling — so a fragment
    // canonicalises to `{type, const}`/`{const}` rather than sorting `const` to the alphabetical tail.
    'const',
    'minimum',
    'exclusiveMinimum',
    'maximum',
    'exclusiveMaximum',
    'multipleOf',
    'minLength',
    'maxLength',
    'pattern',
    'format',
    // `default` (DEC-051 `@Default`) sits immediately after `format` so a fragment canonicalises to
    // `{type, …bounds…, format, default}` rather than sorting `default` to the alphabetical tail.
    'default',
    'properties',
    'prefixItems',
    'returns',
    'items',
    // `minItems`/`maxItems` sit immediately after `items` so an `@ArrayOf` fragment canonicalises to
    // `{type, items, minItems, maxItems}` (DEC-050) rather than sorting to the alphabetical tail.
    'minItems',
    'maxItems',
    'required',
    'additionalProperties',
    'allOf',
    'anyOf',
    'oneOf',
    'not',
    'methods',
    'staticMethods',
    'staticProperties',
    'constructor',
];

function compareKeys(a: string, b: string): number {
    const ia = KEY_ORDER.indexOf(a);
    const ib = KEY_ORDER.indexOf(b);
    const ra = ia === -1 ? KEY_ORDER.length : ia;
    const rb = ib === -1 ? KEY_ORDER.length : ib;
    if (ra !== rb) return ra - rb;
    return a < b ? -1 : a > b ? 1 : 0;
}

function hasKeys(object: JsonObject): boolean {
    return Object.keys(object).length > 0;
}

function sameJson(a: JsonValue, b: JsonValue): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}
