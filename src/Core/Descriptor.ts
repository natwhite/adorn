/**
 * P1.0 — the reified constraint model.
 *
 * Today a constraint is a closure that throws. You can *run* it; you cannot *ask it anything*.
 * Its identity (`min`) and its parameters (`0`) exist only as instructions inside a function
 * body, so no documentation line, JSON Schema fragment, or value generator can be derived from
 * it (implementation-plan §1.5, DEC-006).
 *
 * A `ConstraintDescriptor` makes the constraint **data**: identity + parameters, with the
 * enforcement predicate *derived from* those parameters.
 *
 * ## Derivation, not attachment (DEC-010)
 *
 * The predicate is never supplied alongside `params` — it is produced from `params` by the
 * `ConstraintDefinition`'s `derive` function. This is deliberate and is the whole point:
 * descriptor/predicate **drift** is the worst failure mode the "contracts as source of truth"
 * goal introduces (ISSUES.md Q-4). A descriptor claiming `min: 0` whose predicate actually
 * checks `> 0` would emit documentation that *looks* authoritative while disagreeing with what
 * is enforced — silently, and in exactly the artifact people trust. Deriving leaves one source.
 *
 * ## Layering (DEC-012, plan §2)
 *
 * This module is decorator-agnostic. It must never import or reference a decorator type
 * (`ParameterDecorator`, `MethodDecorator`, stage-3 contexts, `target`/`propertyKey`). Projections
 * will depend on this layer; if it binds to an adapter, "four artifacts from one declaration"
 * quietly becomes "four artifacts from the legacy decorator syntax".
 *
 * ## Deliberately not built here
 *
 * No constraint algebra — no unions, negation, conjunction, or conditionals. Nothing has
 * exercised those yet, and an unused abstraction at this layer is pure cost (plan risk 10).
 * Cross-parameter relationships (Tier 2) will extend this model under real demand.
 */

import {askToWrite} from './callRecorder';
import {REDACTED} from './redaction';

// ---------------------------------------------------------------------------
// Serialisable value types
// ---------------------------------------------------------------------------

/**
 * `params` must be plain JSON-able data. Anything that is not serialisable cannot be projected
 * into a schema or a documentation artifact, so it is rejected at construction time rather than
 * discovered at projection time.
 *
 * Note for future constraints: a `RegExp` is **not** serialisable and must be represented
 * explicitly, e.g. `{ source: '^a+$', flags: 'i' }`, never as a live `RegExp` instance.
 */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;

export interface JsonObject {
    // `| undefined` so an OPTIONAL property on a type extending JsonObject (e.g. `minItems?: number` on
    // `ArrayOfParams`) is assignable to this index under a consumer's `strictNullChecks` — otherwise the
    // shipped `.d.ts` fails to compile for a strict consumer that has not set `skipLibCheck`. Since DEC-079
    // adorn ALSO builds under `strict`, so indexing a JsonObject yields `JsonValue | undefined` internally
    // too: readers guard for it (the value is never actually undefined at runtime — JSON has none, and
    // `JSON.stringify` drops such a key, which is exactly "the optional property is absent"), and untrusted
    // params that DO carry an undefined value are rejected as non-serialisable by `cloneSerializable`.
    [key: string]: JsonValue | undefined;
}

// ---------------------------------------------------------------------------
// Core constraint types
// ---------------------------------------------------------------------------

/** The domain a constraint applies to. */
export type ConstraintKind = 'number' | 'string' | 'generic';

/** The data a projection reads. Always plain JSON. */
export type ConstraintParams = JsonObject;

/**
 * Enforcement. Returns `true` when `value` **satisfies** the constraint.
 *
 * `value` is `unknown` on purpose: a constraint receives whatever the caller passed, which is by
 * definition untrusted — that is why the contract exists.
 */
export type Predicate = (value: unknown) => boolean;

/**
 * The information a message needs beyond the constraint itself. Deliberately plain strings:
 * an adapter composes `signature` from its own target/propertyKey knowledge, and this layer
 * never sees those.
 */
export interface ViolationContext {
    readonly value: unknown;
    /** e.g. `Task.test(message, count) parameter 'message'`. Supplied by the enforcement layer. */
    readonly signature?: string;
    /** Fallback subject when no full signature is available. */
    readonly paramName?: string;
    /**
     * Whether the received value may appear in the rendered message — **pre-resolved by the
     * enforcement layer as plain data** (DEC-012, DEC-PII-4). This layer never sees a decorator, the
     * registry, or `@Sensitive`; it only ever sees this boolean, exactly as it only ever sees a
     * composed `signature` rather than a `target`/`propertyKey`.
     *
     * **Absent means redact.** The safe default lives here, so a *new* enforcement path that forgets
     * to forward this gets the redacted rendering rather than the leak — the DEC-PII-1 principle
     * applied to adorn's own internals: neither the annotation nor remembering to forward it is
     * load-bearing. `true` discloses the value; anything else (including `undefined`) redacts it.
     */
    readonly disclose?: boolean;
}

/**
 * Placeholder for a property-testing generator.
 *
 * **Shape only — no generator is implemented in P1.0** (and none of the ported built-ins supply
 * one). This is typed `unknown` rather than `fc.Arbitrary` because `fast-check` is not a
 * dependency of this package and P1.0 is not permitted to add one. When the fast-check bridge
 * lands (`Projections/arbitraries.ts`), narrow this alias in one place.
 *
 * Honest limit, stated once (plan §1.5, ISSUES.md Q-3): an arbitrary cannot be synthesised for a
 * hand-written predicate. Generative coverage will be good for built-in constraints and partial
 * for user-authored ones. `arbitrary` is optional precisely because that is unsolvable.
 */
export type Arbitrary = unknown;

/**
 * What a `locate` hook returns (DEC-060, widened round-4 §2.2): the `path` to the first failing
 * sub-location and the `expected` phrase of the innermost descriptor that rejected there. Both optional —
 * a transparent wrapper (`@Nullable`) forwards an inner one unchanged, and a top-level failure yields
 * neither (the `message` already covers it).
 */
export interface Localization {
    readonly path?: ReadonlyArray<string | number>;
    readonly expected?: string;
    /**
     * The serialised identity and params of the innermost descriptor that rejected at `path` (DEC-099) —
     * `{constraint: 'between', params: {min: 0, max: 10}}` for a `Fields({n: Between(0, 10)})` whose `n` is
     * out of range. `expected` is its `describe()` as prose; this is the same rule as data, so a consumer can
     * read WHICH rule refused (and its bound) without parsing a phrase. Absent when no single descriptor
     * rejected there (a missing required field, a localizer that does not report one).
     */
    readonly rejectedBy?: SerializedConstraint;
    /**
     * The positions in `path` whose segment is a key the CALLER supplied rather than one the schema declares
     * (DEC-121): an undeclared key an exact `Fields`/`Shape` refused, or a `Dictionary` key. Such a segment is
     * input data (`'alice@example.com'` is a valid key), so every emission redacts it (see
     * {@link redactInputKeys}). A declared field name and an array index are schema and position, never listed.
     * Absent when there is none.
     */
    readonly inputKeys?: ReadonlyArray<number>;
}

/**
 * The localization of a failure one segment below `segment` (DEC-060): `[segment, ...sub.path]`, the innermost
 * `expected` and `rejectedBy` (or `inner`'s own when `inner` refused at `segment` itself), and the
 * {@link Localization.inputKeys} shifted by the new segment, with `0` added when `segment` is a caller-supplied
 * key (`inputKey`). The one composition every container localizer (`ArrayOf`, `Dictionary`, `Fields`) uses.
 */
export function nestLocation(
    segment: string | number,
    inputKey: boolean,
    inner: ConstraintDescriptor<ConstraintParams, unknown>,
    sub: Localization | undefined,
): Localization {
    const inputKeys = [...(inputKey ? [0] : []), ...(sub?.inputKeys ?? []).map(i => i + 1)];
    return {
        path: [segment, ...(sub?.path ?? [])],
        expected: sub?.expected ?? inner.describe(),
        ...(sub ? (sub.rejectedBy ? {rejectedBy: sub.rejectedBy} : {}) : {rejectedBy: inner.toJSON()}),
        ...(inputKeys.length > 0 ? {inputKeys} : {}),
    };
}

/**
 * Localize a value `descriptor` rejected, trimmed to what a failure record carries (DEC-060, DEC-099): `path`
 * only when it points below the value's own level, `expected` when the localizer gave one, and `rejectedBy`
 * and `inputKeys` only alongside a `path` (at the value's own level the rejecting rule is `descriptor`
 * itself). Call it only on the failure path; `{}` for a descriptor with no `locate` hook.
 */
export function localizeRejection(
    descriptor: ConstraintDescriptor<ConstraintParams, unknown>,
    value: unknown,
): Localization {
    const loc = descriptor.locate ? descriptor.locate(value) : undefined;
    if (!loc) return {};
    const located = !!loc.path && loc.path.length > 0;
    return {
        ...(located ? {path: loc.path} : {}),
        ...(loc.expected ? {expected: loc.expected} : {}),
        ...(located && loc.rejectedBy ? {rejectedBy: loc.rejectedBy} : {}),
        ...(located && loc.inputKeys && loc.inputKeys.length > 0 ? {inputKeys: loc.inputKeys} : {}),
    };
}

/**
 * The `path` a value-free record carries (DEC-121): each segment at an {@link Localization.inputKeys}
 * position becomes {@link REDACTED} unless `disclose` (the site's resolved `shouldDiscloseValue`). A key the
 * caller chose is data like the value under it (DEC-030), and one fixed placeholder keeps the attribute's
 * cardinality bounded. Declared field names and array indices pass unchanged.
 */
export function redactInputKeys(
    path: ReadonlyArray<string | number>,
    inputKeys: ReadonlyArray<number> | undefined,
    disclose: boolean,
): ReadonlyArray<string | number> {
    if (disclose || !inputKeys || inputKeys.length === 0) return path;
    return path.map((segment, i) => (inputKeys.includes(i) ? REDACTED : segment));
}

/**
 * A constraint as data.
 *
 * | Consumer      | Reads                    |
 * |---------------|--------------------------|
 * | Validation    | `predicate`              |
 * | Documentation | `constraint` + `params`  |
 * | Schema        | `schema` (or `params`)   |
 * | Fuzzing       | `arbitrary`              |
 *
 * Instances are frozen. Build them through a factory returned by {@link defineConstraint}.
 */
export interface ConstraintDescriptor<P extends ConstraintParams = ConstraintParams, Out = unknown> {
    /** Domain: `'number' | 'string' | 'generic'`. */
    readonly kind: ConstraintKind;
    /** Identity: `'min'`, `'max'`, `'minLength'`, … — what a documentation projection names. */
    readonly constraint: string;
    /** The data a projection reads. Deep-frozen, JSON-serialisable. */
    readonly params: Readonly<P>;
    /** Enforcement. **Derived** from `params`; cannot drift from them. */
    readonly predicate: Predicate;
    /** Human phrase for the expectation, e.g. `a number greater than or equal to 5`. */
    readonly describe: () => string;
    /** Full violation message. */
    readonly message: (context: ViolationContext) => string;
    /** Optional generator hook. Absent unless the definition supplies one. */
    readonly arbitrary?: () => Arbitrary;
    /** Optional JSON Schema fragment. Absent unless the definition supplies one. */
    readonly schema?: () => JsonObject;
    /**
     * Optional failure localizer (DEC-060). Given a value the predicate REJECTED, returns a {@link Localization}
     * — the `path` to the first failing sub-location (`["slotInput", "when"]`) AND the `expected` phrase of the
     * INNERMOST descriptor that actually rejected (round-4 §2.2), so a caller can compose a per-field message
     * that agrees with the path. Returns `undefined` when the failure is at this value's own level (a
     * container-type gate or a length bound, where the top-level `message` already says everything and there is
     * no key to point at). Absent for primitives, so `'locate' in descriptor` is an honest "can this be localized?".
     * The built-in composites also report the rejecting descriptor itself as `rejectedBy` (DEC-099).
     */
    readonly locate?: (value: unknown) => Localization | undefined;

    /** Makes `JSON.stringify(descriptor)` produce a rehydratable form. */
    toJSON(): SerializedConstraint<P>;

    /**
     * Phantom OUTPUT tag (DEC-059/IDEA-28) — the type a *satisfying* value has, so `Verify.check`/`that`
     * can narrow `unknown` to it. **Type-level ONLY**: never assigned at runtime, so `'__out' in descriptor`
     * is `false` and `Object.keys`/`JSON.stringify`/spread/freeze are all unaffected. A bare `Out` param
     * would be *bivariant* (unused → no narrowing); referencing it in the covariant return position of
     * `(value: never) => Out` (under `strictFunctionTypes`) makes a `ConstraintDescriptor<P, string>`
     * assignable to `<P, unknown>` (widening — so a typed descriptor still flows into the adapters that
     * take a bare descriptor) but **not** the reverse (so narrowing survives). Defaults to `unknown`, so
     * every existing `ConstraintDescriptor<P>` is unchanged.
     */
    readonly __out?: (value: never) => Out;
}

/**
 * The wire form. Rehydrate with {@link constraintFromJSON}.
 *
 * A **`type` alias** rather than an `interface` (DEC-050): every member type is JSON-compatible
 * (`kind`/`constraint` are `string`, `params` is `P extends JsonObject`), so a type alias carries the
 * implicit index signature that makes `SerializedConstraint` assignable to `JsonValue`/`JsonObject`.
 * That is what lets a *compositional* descriptor store a serialised item in its own `params` (which
 * must `extend JsonObject`) — e.g. `ArrayOfParams.item` in `Contracts/array.ts`. An `interface` has no
 * implicit index signature and fails that assignment (TS2411/TS2322). This is the exact precedent
 * `PatternSpec` records in `Contracts/string.ts`; the members are unchanged, so `toJSON()` and
 * `constraintFromJSON` keep their signatures — pure widening, no runtime effect.
 */
export type SerializedConstraint<P extends ConstraintParams = ConstraintParams> = {
    readonly kind: ConstraintKind;
    readonly constraint: string;
    readonly params: P;
};

/**
 * The reusable *rule*. A {@link ConstraintDescriptor} is one *application* of a definition to a
 * particular set of params.
 *
 * There is no `predicate` field here by design — see DEC-010. `derive` is the only way a
 * predicate comes into existence, so `params` is always the single source.
 */
export interface ConstraintDefinition<P extends ConstraintParams = ConstraintParams> {
    readonly kind: ConstraintKind;
    /** Must be unique across the process; used as the rehydration key. */
    readonly constraint: string;
    /**
     * The `params` keys this constraint reads, declared so an untrusted serialised descriptor can be
     * refused when it carries a key the definition does not define (FIX050-10). Checked at rehydration
     * ({@link constraintFromJSON}) and by the snapshot reader, so a stored
     * `{constraint: 'integer', params: {inclusiv: true}}` is rejected rather than kept as a key that means
     * nothing. A constraint with no params declares `[]`. **Optional**: a definition that omits it keeps
     * the earlier behaviour — its params are its own business and are not key-checked — so custom
     * constraints built with {@link defineConstraint} are unaffected until they opt in. It lists only the
     * keys at the descriptor's own params level; a nested serialised descriptor carried in a param value
     * (e.g. a compositional `item`) is checked when it is itself rehydrated.
     */
    readonly paramKeys?: readonly string[];
    /** Produce the enforcement predicate from the params. The anti-drift mechanism. */
    readonly derive: (params: Readonly<P>) => Predicate;
    /** Produce the human expectation phrase from the params. */
    readonly describe: (params: Readonly<P>) => string;
    /** Optional — see {@link Arbitrary}. Not supplied by any P1.0 built-in. */
    readonly arbitrary?: (params: Readonly<P>) => Arbitrary;
    /** Optional JSON Schema fragment producer. Not supplied by any P1.0 built-in. */
    readonly schema?: (params: Readonly<P>) => JsonObject;
    /**
     * Optional failure localizer (DEC-060). Higher-order like `derive`: applied to `params` ONCE (rebuilding
     * any inner descriptors once), returning a per-value walker that reports the first failing sub-path AND the
     * innermost failing `describe()` as a {@link Localization}.
     */
    readonly locate?: (params: Readonly<P>) => (value: unknown) => Localization | undefined;
}

/**
 * What {@link defineConstraint} hands back: call it with params to get a descriptor.
 * The originating definition is exposed for introspection and testing.
 */
export interface ConstraintFactory<P extends ConstraintParams = ConstraintParams, Out = unknown> {
    (params: P): ConstraintDescriptor<P, Out>;

    readonly definition: ConstraintDefinition<P>;
}

// ---------------------------------------------------------------------------
// Definition table
// ---------------------------------------------------------------------------

/**
 * Identity -> definition. Needed for two things:
 *   1. rehydrating a serialised descriptor back into an enforceable one, and
 *   2. letting a projection discover what constraint identities exist at all.
 *
 * Caveat, same shape as DEC-007's: this table is populated by module *evaluation*. A constraint
 * identity is only rehydratable if the module that defines it has been imported.
 */
// Deliberately NOT globalized (DEC-095): this is per-copy CODE registration — adorn's built-ins, registered
// identically by every loaded copy at module-load, guarded by a within-copy uniqueness check (a duplicate id
// throws, below). Enforcement never reads it cross-copy (a descriptor carries its own predicate), so a shared
// map would only turn the second copy's identical built-in registration into a false "already registered"
// error. The contract REGISTRY and the configuration/sink/call-id state ARE shared; this is not. A "copy" is one
// build, not one entry point: the ESM entries share their core through split chunks (DEC-100), as the CJS mirror does.
const definitions = new Map<string, ConstraintDefinition<any>>();

/**
 * Register a constraint rule and return a factory that builds descriptors from it.
 *
 * Throws on a duplicate identity. Two definitions sharing one `constraint` string would make
 * rehydration ambiguous and is nearly always a copy-paste error, so it fails loudly.
 */
export function defineConstraint<P extends ConstraintParams = ConstraintParams, Out = unknown>(
    definition: ConstraintDefinition<P>,
): ConstraintFactory<P, Out> {
    askToWrite('defineConstraint');
    if (!definition || typeof definition.constraint !== 'string' || definition.constraint.length === 0) {
        throw new TypeError('defineConstraint: a non-empty `constraint` identity is required');
    }
    if (typeof definition.derive !== 'function') {
        throw new TypeError(
            `defineConstraint('${definition.constraint}'): \`derive\` is required — predicates are ` +
                'derived from params, never attached alongside them (DEC-010)',
        );
    }
    if (typeof definition.describe !== 'function') {
        throw new TypeError(`defineConstraint('${definition.constraint}'): \`describe\` is required`);
    }
    if (definitions.has(definition.constraint)) {
        throw new Error(
            `defineConstraint: constraint identity '${definition.constraint}' is already registered. ` +
                'Identities must be unique — a duplicate makes serialised descriptors ambiguous.',
        );
    }

    const frozen: ConstraintDefinition<P> = Object.freeze({...definition});
    definitions.set(frozen.constraint, frozen);

    const factory = ((params: P) => createDescriptor(frozen, params)) as ConstraintFactory<P, Out>;
    Object.defineProperty(factory, 'definition', {value: frozen, enumerable: true});
    return factory;
}

/** Look up a registered definition by identity. */
export function getConstraintDefinition(constraint: string): ConstraintDefinition<any> | undefined {
    return definitions.get(constraint);
}

/** Every registered constraint identity. Snapshot, not a live view. */
export function getConstraintIdentities(): string[] {
    const identities: string[] = [];
    definitions.forEach((_definition, identity) => identities.push(identity));
    return identities;
}

/**
 * The first key in `params` that the constraint `identity` does not declare in its `paramKeys`, or
 * `undefined` when every key is declared (FIX050-10). Also `undefined` — so the caller accepts as before —
 * when the definition declares no `paramKeys` (its params are its own business), when `params` is not a
 * plain object, or when no definition for `identity` is registered in this copy (an unknown identity is
 * handled elsewhere, e.g. {@link constraintFromJSON}). Used to refuse an untrusted serialised descriptor
 * whose params carry a misspelt or stale key that would otherwise be kept as data meaning nothing.
 */
export function unknownParamKey(identity: string, params: unknown): string | undefined {
    const definition = definitions.get(identity);
    if (!definition || !definition.paramKeys) return undefined;
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return undefined;
    const allowed = new Set<string>(definition.paramKeys);
    for (const key of Object.keys(params as object)) {
        if (!allowed.has(key)) return key;
    }
    return undefined;
}

/**
 * Built-in identities a past release stored and this one no longer defines, each with the fix to name when
 * stored JSON still carries it (an unknown identity's generic message would send the reader to an import).
 */
const RETIRED_IDENTITIES: {readonly [identity: string]: string} = Object.freeze({
    shape:
        "Since 0.4.0 Shape(FieldClass) is stored as a 'fields' descriptor (an exact object by default). " +
        'Regenerate the stored descriptor or snapshot from the class (DEC-116).',
});

/**
 * Rebuild an enforceable descriptor from its serialised form.
 *
 * The predicate is re-derived from the round-tripped `params`, so a rehydrated descriptor
 * enforces exactly what the original did — there is no predicate on the wire to get out of sync.
 */
export function constraintFromJSON<P extends ConstraintParams = ConstraintParams>(
    serialized: SerializedConstraint<P>,
): ConstraintDescriptor<P> {
    if (!serialized || typeof serialized.constraint !== 'string') {
        throw new TypeError('constraintFromJSON: expected an object with a `constraint` identity');
    }
    const definition = definitions.get(serialized.constraint);
    if (!definition) {
        if (Object.prototype.hasOwnProperty.call(RETIRED_IDENTITIES, serialized.constraint)) {
            throw new Error(
                `constraintFromJSON: '${serialized.constraint}' is a retired constraint identity. ` +
                    RETIRED_IDENTITIES[serialized.constraint],
            );
        }
        throw new Error(
            `constraintFromJSON: unknown constraint identity '${serialized.constraint}'. ` +
                'The module defining it must be imported before its descriptors can be rehydrated.',
        );
    }
    const unknownKey = unknownParamKey(serialized.constraint, serialized.params);
    if (unknownKey !== undefined) {
        throw new TypeError(
            `constraintFromJSON: constraint '${serialized.constraint}' has no param '${unknownKey}'. ` +
                'A serialised descriptor may carry only the params its constraint declares (FIX050-10).',
        );
    }
    return createDescriptor(definition as ConstraintDefinition<P>, serialized.params);
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

/**
 * Every descriptor this copy of adorn made (DEC-164, Hence REVIEW-46 finding 1). A descriptor is known by where it
 * came from, not by its shape: an object spread from a real descriptor with its `predicate` replaced has every member a
 * shape check reads (`constraint`, `predicate`, `toJSON`), so a shape check took it as the check, while its `toJSON`
 * described the real one to the snapshot, the contract digest, the docs and the fuzzer's oracle. Only
 * {@link createDescriptor} adds to this set, and nothing outside this module can reach it. A consumer constraint is made
 * through `defineConstraint`, so it is in the set too.
 *
 * Per copy, like the definition table above: a descriptor made by another loaded copy of adorn is not this copy's,
 * and `contract()` refuses it (rebuild it here with `constraintFromJSON(d.toJSON())`, whose check is derived again
 * from the params it states).
 */
const MADE = new WeakSet<object>();

/** Whether `value` is a descriptor this copy of adorn made (DEC-164): known by provenance, never by its shape. */
export function isMadeDescriptor(value: unknown): value is ConstraintDescriptor<ConstraintParams, unknown> {
    return typeof value === 'object' && value !== null && MADE.has(value);
}

function createDescriptor<P extends ConstraintParams>(
    definition: ConstraintDefinition<P>,
    rawParams: P,
): ConstraintDescriptor<P> {
    const params = normalizeParams(definition.constraint, rawParams) as Readonly<P>;

    const predicate = definition.derive(params);
    if (typeof predicate !== 'function') {
        throw new TypeError(`Constraint '${definition.constraint}': \`derive\` did not return a function`);
    }

    const describe = () => definition.describe(params);

    const descriptor: ConstraintDescriptor<P> = {
        kind: definition.kind,
        constraint: definition.constraint,
        params,
        predicate,
        describe,
        message: (context: ViolationContext) => formatMessage(definition.kind, describe(), context),
        toJSON: (): SerializedConstraint<P> => ({
            kind: definition.kind,
            constraint: definition.constraint,
            params: params as P,
        }),
    };

    // Optional hooks are *absent*, not undefined, when unsupplied — so `'arbitrary' in descriptor`
    // is an honest answer to "can this constraint be fuzzed?".
    const arbitraryOf = definition.arbitrary;
    if (arbitraryOf) {
        Object.defineProperty(descriptor, 'arbitrary', {
            value: () => arbitraryOf(params),
            enumerable: true,
        });
    }
    const schemaOf = definition.schema;
    if (schemaOf) {
        Object.defineProperty(descriptor, 'schema', {
            value: () => schemaOf(params),
            enumerable: true,
        });
    }
    // `locate` (DEC-060) is wired EAGERLY: the definition's `(params) => (value) => path` is applied to
    // `params` ONCE here (rebuilding any inner descriptors a single time, like `derive`), and the resulting
    // per-value walker is stored. This differs from `schema` above (stored deferred) because `schema`'s hook
    // is `(params) => fragment`, not higher-order — so the eager form is the correct mirror for `locate`.
    const locateOf = definition.locate;
    if (locateOf) {
        Object.defineProperty(descriptor, 'locate', {value: locateOf(params), enumerable: true});
    }

    const made = Object.freeze(descriptor);
    MADE.add(made);
    return made;
}

/**
 * Message shape. The constraint and the subject are always stated in full; the **received value is
 * redacted by default** (BUG-19, DEC-PII-4).
 *
 * BUG-19 was that this function embedded the raw value, so *routing* a violation anywhere —
 * `setViolationPolicy(handler)`, an error tracker, a crash report — leaked it through the back door,
 * further than `console.log` ever travels. Redacting here closes it at the source: the value is not
 * in `Error.message`, `String(err)`, `JSON.stringify(err)`, `util.inspect(err)`, or a spread of it.
 *
 * `context.disclose` is the pre-resolved decision (see {@link ViolationContext.disclose}); it is the
 * only thing that turns the value back on, and it is `true` only when a developer opted in *and* the
 * site is not `@Sensitive`. The message still names the constraint and the parameter, which is what
 * a reader needs first — and for most built-in constraints the value is largely redundant with the
 * constraint's own dimension (a length violation is diagnosed by the length, a range by the number).
 */
function formatMessage(kind: ConstraintKind, expectation: string, context: ViolationContext): string {
    const subject = context.signature || context.paramName || 'value';
    return (
        `Value Error: ${subject} expected ${expectation} but received ` +
        `${formatReceived(kind, context.value, context.disclose)} instead`
    );
}

/**
 * Render the received value for a message. Redacts unless disclosure was explicitly resolved to
 * `true` by the enforcement layer — the safe default (DEC-PII-1). When disclosed, string constraints
 * quote the value and numeric ones do not, matching the pre-BUG-19 behaviour.
 */
function formatReceived(kind: ConstraintKind, value: unknown, disclose?: boolean): string {
    // `undefined`/`null` name no subject that can be leaked — they are the ABSENCE of a value, not a
    // value about anyone — and blanking them to [REDACTED] destroys the most useful fact the message
    // carries: was the argument WRONG, or ABSENT? Those have different fixes (an out-of-range number vs.
    // a missing/defaulted argument), and `[REDACTED]` makes them indistinguishable (job-agent 2.4). Render
    // them literally, before the disclosure gate and regardless of `@Sensitive` — an absent value discloses
    // nothing. Every other value stays redacted by default (BUG-19); disclosure is the only thing that
    // turns it back on.
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (disclose !== true) return REDACTED;
    return kind === 'string' ? `'${String(value)}'` : String(value);
}

// ---------------------------------------------------------------------------
// Params validation
// ---------------------------------------------------------------------------

/**
 * Validate, clone, and deep-freeze. Cloning stops a caller mutating params out from under a
 * descriptor; freezing stops anyone mutating them afterwards. Either would silently desynchronise
 * `params` from the already-derived predicate — the exact drift this model exists to prevent.
 */
function normalizeParams(constraint: string, params: ConstraintParams): ConstraintParams {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
        throw new TypeError(`Constraint '${constraint}': \`params\` must be a plain object`);
    }
    return cloneSerializable(params, `${constraint}.params`) as ConstraintParams;
}

function cloneSerializable(value: JsonValue, path: string): JsonValue {
    if (value === null) return null;

    const type = typeof value;
    if (type === 'string' || type === 'boolean') return value;
    if (type === 'number') {
        // NaN / Infinity survive neither JSON.stringify nor a schema, so reject them here rather
        // than let them become `null` inside a generated artifact.
        if (!isFinite(value as number)) {
            throw new TypeError(
                `Constraint params at '${path}' must be a finite number, received ${String(value)}`,
            );
        }
        // `-0` does not survive JSON (`JSON.stringify(-0)` is `'0'`), so it is canonicalised to `0` here:
        // the params a predicate is derived from in this process are then exactly the params its wire form
        // rebuilds (DEC-010), and nothing that keys or compares params by their JSON (the implication
        // engine, DEC-112) can be told apart from what the predicate actually tests.
        return Object.is(value, -0) ? 0 : value;
    }

    if (Array.isArray(value)) {
        const clone: JsonValue[] = value.map((entry, index) => cloneSerializable(entry, `${path}[${index}]`));
        Object.freeze(clone);
        return clone;
    }

    if (type === 'object') {
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) {
            throw new TypeError(
                `Constraint params at '${path}' must be plain JSON data, received ` +
                    `${describeUnserializable(value)}. A RegExp, Date, Map, or class instance cannot be ` +
                    'projected into a schema or a doc artifact — represent it explicitly instead ' +
                    '(e.g. { source, flags } for a RegExp).',
            );
        }
        const source = value as JsonObject;
        const clone: JsonObject = {};
        Object.keys(source).forEach(key => {
            const entry = source[key];
            if (entry === undefined) {
                // `undefined` is not JSON-serialisable: the params object is INVALID (this key can never
                // survive JSON), not "this key absent". Reject it here — the JsonObject index's `| undefined`
                // artifact only shows up under `strict` (DEC-079); the throw matches the non-JSON-scalar case below.
                throw new TypeError(
                    `Constraint params at '${path}.${key}' must be JSON-serialisable, received undefined`,
                );
            }
            clone[key] = cloneSerializable(entry, `${path}.${key}`);
        });
        Object.freeze(clone);
        return clone;
    }

    throw new TypeError(
        `Constraint params at '${path}' must be JSON-serialisable, received ${describeUnserializable(value)}`,
    );
}

function describeUnserializable(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (typeof value === 'function') return 'a function';
    if (typeof value === 'symbol') return 'a symbol';
    if (typeof value === 'bigint') return 'a bigint';
    const constructor = value && (value as object).constructor;
    return constructor && constructor.name ? `a ${constructor.name}` : typeof value;
}
