// --- Parameter decorators -------------------------------------------------
// The line breaks group these by what they constrain — ordering, then the other numeric
// predicates, then string — which one-specifier-per-line would flatten away.
// prettier-ignore
import {
    LessThanEqual, GreaterThanEqual, LessThan, GreaterThan,
    Between, Integer, MultipleOf,
    StringMinLength, MinLength, MaxLength, NotEmpty, Matches, Email, Url,
    Uuid, DateTime, Ipv4, Format,
    OneOf, Const, ArrayOf, Dictionary, Shape, Nullable, Defined,
} from './src/ParameterDecorators/Constraints';

// --- Field decorators -----------------------------------------------------
import {Enforce} from './src/FieldDecorators/Enforce';
import {CreateFieldDecorator, installFieldContracts} from './src/Adapters/legacy/FieldDecoratorFactory';

// --- Sensitive marker (DEC-PII-1/2) ---------------------------------------
// Record-only: marks a field/parameter/class as holding sensitive data; it does NOT redact.
// Redaction (safe-by-default emission) is a separate, later piece. See docs/sensitive.md.
import {Sensitive} from './src/Sensitive/Sensitive';
export type {SensitiveOptions} from './src/Sensitive/Sensitive';

// --- Contract markers (DEC-051) -------------------------------------------
// Record-only parameter markers, enforcement-aware. @Optional makes an ABSENT (undefined) argument
// satisfy the position (skipped by the installer, dropped from the tool schema's `required`); @Default
// annotates a JSON default (emitted as a non-asserting `{default}`) and implies @Optional. Inheritance
// is REQUIRED-WINS so a subclass cannot silently weaken (DEC-016/DEC-022); adorn does NOT inject the
// default at runtime — it annotates, the host applies it.
import {Optional} from './src/Markers/Optional';
import {Default} from './src/Markers/Default';

// --- Description markers (Q-30) --------------------------------------------
// Record-only, pure annotation (posture-neutral — never rejects a value). @Describe('…') is a parameter
// description the model reads (→ the property's `description`); @Tool('…') is a method/tool description
// (→ the tool schema's top-level `description`, overridden by the toolSchemaForMethod({description})
// option when both are present). Both flow into docs too. JSDoc stays rejected (DEC-007).
import {Describe} from './src/Markers/Describe';
import {Tool} from './src/Markers/Tool';

// --- Parameter names (DEC-123) ---------------------------------------------
// Record-only. @Name('x') declares the name callers and projections use for a parameter: it keys the tool
// schema, the contract snapshot and the OTel attribute, and survives minification (a name read from source
// text only labels).
import {Name} from './src/Markers/Name';

// --- Imperative assertion (for call sites with no decoration point) --------
// `Verify.that` throws; `Verify.check` (DEC-053) returns a discriminated `CheckResult` instead — the
// non-throwing path an untrusted I/O boundary needs (a bad body → a `400` as a value, not an exception).
import {Verify} from './src/Validation/Verify';
export type {CheckResult, CheckFailure} from './src/Validation/Verify';
// `contract()` — the functional twin of @Contract/@Requires/@Ensures/@Returns/@Observe (L9, DEC-074),
// so a zero-class codebase can enforce a contract on a plain function from descriptors, no decoration point.
import {contract, contractSpecOf} from './src/Functional/contract';
// `contract.checked(spec, fn)` (axiform §1) is the non-throwing twin: a per-call `ContractVerdict` as DATA,
// no global state. It is a property on `contract` (not a new root export); these are its type-only companions.
export type {
    ContractSpec,
    ParamSlot,
    ContractVerdict,
    VerdictFailure,
    VerdictBand,
    CheckedFn,
    ContractFn,
} from './src/Functional/contract';
// The reified constraint type (GAP-22) — the declared parameter type of `@Dictionary`/`@ArrayOf`/`@Nullable`
// and the shape `Verify.that`/`check` narrow from. Type-only; carries the phantom output param (DEC-059),
// so `ConstraintDescriptor<ConstraintParams, string>` names a string-producing constraint.
export type {ConstraintDescriptor, ConstraintParams, Localization} from './src/Core/Descriptor';
// The value a relational clause (DEC-098) is checked against — what a consumer-defined relation's predicate reads.
export type {RequiresBindings, EnsuresBindings} from './src/Core/relations';
export type {RequiresRelationOptions} from './src/MethodDecorators/Requires';
export type {EnsuresOptions, EnsuresRelationOptions} from './src/MethodDecorators/Ensures';

// The custom-constraint authoring surface (round-4 §2.3). `ConstraintDescriptor` shipped as a TYPE (GAP-22),
// but not the factory that builds one — so a consumer could name a custom constraint but not make it. Export
// `defineConstraint` and the types its definition uses, so a consumer can define a constraint from data
// (DEC-050) and use it in `Verify.check`/`toolSchemaFrom` exactly like a built-in. `getConstraintDefinition`
// stays internal (it returns `ConstraintDefinition<any>` — no `any` reaches the surface).
//
// `constraintFromJSON` (+ the `SerializedConstraint` wire type) is the REHYDRATION half (axiform feedback
// 2026-10-18 §8): `toJSON()` was reachable but its inverse was not, so a consumer holding a serialised
// descriptor could not rebuild an enforceable one. It is the same function the compositional descriptors use
// internally; exporting it closes the round-trip on the public surface.
export {defineConstraint, constraintFromJSON} from './src/Core/Descriptor';
export type {
    ConstraintDefinition,
    ConstraintFactory,
    ConstraintKind,
    Predicate,
    ViolationContext,
    JsonObject,
    JsonValue,
    SerializedConstraint,
} from './src/Core/Descriptor';

// --- Method decorators ----------------------------------------------------
import {Log} from './src/MethodDecorators/Log';
import {Time, setTimingSink} from './src/MethodDecorators/Time';
import {Ensures} from './src/MethodDecorators/Ensures';
import {Requires} from './src/MethodDecorators/Requires';
import {EnabledWhen} from './src/MethodDecorators/EnabledWhen';
import {Returns} from './src/MethodDecorators/Returns';
import {Observe} from './src/MethodDecorators/Observe';
export type {ObserveOptions} from './src/MethodDecorators/Observe';

// --- The frame rule (DEC-139) -----------------------------------------------
// `@Effects([...])` / `contract({effects})` declare a step's effect capabilities ({world, access, scope} — adorn's
// own effect vocabulary); `capabilities({...})` makes the bag a step reaches the world through. Each use of a
// bag argument is checked against the declaration; a use outside it fails the `effects` band, blamed on the callee.
// Node implementations of the capabilities live in the `adorn/effects` add-on.
import {Effects} from './src/MethodDecorators/Effects';
import {capabilities} from './src/Core/effects';
export type {
    EffectCapability,
    EffectWorld,
    EffectAccess,
    EffectScope,
    EffectScopeMember,
    Capabilities,
    FilesCapability,
    FileWriteMode,
    ClockCapability,
    RandomnessCapability,
    EnvironmentCapability,
    NetworkCapability,
    NetworkRequest,
    NetworkResponse,
    ObservabilityCapability,
    RowsCapability,
    ServiceCapability,
    MessagesCapability,
    SecretsCapability,
    ProgramsCapability,
    ProgramResult,
    MemoryCapability,
    PersonCapability,
} from './src/Core/effects';

// --- Telemetry disclosure opt-in (O1c, DEC-036) ---------------------------
// Record-only, the twin of @Sensitive: @Telemetry.value()/.redact()/.result() opt a parameter or the
// return INTO value disclosure on the observation `record` path (redacted-by-default otherwise). It does
// NOT emit or install — the rendering is @Observe's job, gated by the shared disclosure resolver.
// @Sensitive still vetoes, and the veto is surfaced (a diagnostic + a `vetoed` flag), not silenced.
import {Telemetry} from './src/Telemetry/Telemetry';

// --- Installation & diagnostics -------------------------------------------
import {Contract, Validate} from './src/Adapters/legacy/ContractInstaller';
// `@Contract({extraArgs})` / `@Validate({extraArgs})` / `contract({extraArgs})`: whether a call may pass arguments
// past the signature (DEC-115). Type-only.
export type {ContractOptions} from './src/Adapters/legacy/ContractInstaller';
export type {ExtraArgs} from './src/Core/signature';
import {
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    flushContractDiagnostics,
} from './src/Adapters/legacy/ContractDiagnostics';
// The structured form of a development diagnostic (DEC-131): a stable ADN code beside the message. Type-only.
export type {
    AdornDiagnostic,
    DiagnosticCode,
    DiagnosticSink,
} from './src/Adapters/legacy/ContractDiagnostics';

// --- Enforcement configuration (DEC-008) ----------------------------------
// Grouped by line: the mode/trust setters, then the guard controls, then the O1c verbosity dial.
// prettier-ignore
import {
    setEnforcementMode, setAssertEnforcement, setDefaultTrust,
    disableGuardEnforcement, enableGuardEnforcement, setViolationPolicy,
    setObservationVerbosity,
} from './src/Core/Configuration';
export type {ObservationVerbosity} from './src/Core/Configuration';

// --- Value disclosure (DEC-030) -------------------------------------------
// adorn's own emissions (@Log, violation messages) redact values by default; this is the
// opt-in to turn them back on for local debugging. @Sensitive always vetoes (DEC-025).
import {setValueDisclosure, getValueDisclosure} from './src/Core/redaction';

// --- Observability (O1): the neutral observation seam (DEC-035, DEC-036) ---
// A settable, around-shaped sink and the shared settle() classifier. ZERO third-party deps:
// this is the neutral layer that ENDS where OpenTelemetry begins; the @adorn/otel adapter
// (DEC-019) is a separate future add-on and is NOT built here. `RETURN_INDEX` marks the return
// value in an EmittedValue. NOOP_SINK and ViolationError stay INTERNAL — a sink author needs
// neither the sentinel nor the typed error (facts arrive through the sink, not by catching).
import {setObservationSink} from './src/Core/Observation';

// Registry introspection, the shared evaluators, the projections (docs / schema / telemetry), and the
// observation model moved OFF the package root in the DEC-097 surface curation — see `adorn/introspection`,
// `adorn/schema`, `adorn/privacy`, and `adorn/observe` (the entry files `introspection.ts` / `schema.ts` /
// `privacy.ts` / `observe.ts`). The root keeps the authoring surface: decorators, descriptors, `contract` /
// `Verify`, and the configuration setters. `setObservationSink` stays here (a configuration verb); reading the
// sink, `settle`, `nextCallId`, the console sink and `violationFromCheck` live in `adorn/observe`.

// --- Constraint descriptors, namespaced -----------------------------------
// `src/Contracts/*` exports `GreaterThan`, `Between`, `GreaterThanEqual`, ... under the SAME
// names as the parameter decorators above — but those are *descriptors* (data), not
// decorators. A flat re-export would collide, so they are namespaced. Use them wherever a
// descriptor is wanted directly:
//
//     Verify.that(NumberContracts.Between(1, 10), 'retries', retries);
//     @CreateFieldDecorator(NumberContracts.MultipleOf(5)) step: number;
import * as NumberContracts from './src/Contracts/number';
import * as StringContracts from './src/Contracts/string';
// The bare boolean primitive-type descriptor (axiform feedback 2026-10-18 §3): `BooleanContracts.Bool()`,
// the sibling of `NumberContracts.Finite()`/`StringContracts.Str()`, for a type-system mapping that wants a
// boolean without spelling it `OneOf([true, false])`.
import * as BooleanContracts from './src/Contracts/boolean';
// `@OneOf` (IDEA-21/GAP-14): the reified enum/membership descriptor. `EnumContracts.OneOf([...])`
// yields a descriptor for `Verify.that`/`CreateFieldDecorator`, exactly as the number/string
// namespaces expose theirs; the flat `OneOf` above is the parameter *decorator* over the same rule.
import * as EnumContracts from './src/Contracts/enum';
// `@ArrayOf` (DEC-050 / IDEA-22 / GAP-15): the first *compositional* descriptor. `ArrayContracts.
// ArrayOf(itemDescriptor, {minItems?, maxItems?})` yields a descriptor for `Verify.that`/
// `CreateFieldDecorator`, exactly as the number/string/enum namespaces expose theirs; the flat
// `ArrayOf` parameter *decorator* below wraps the same rule. The item rides as serialised data.
import * as ArrayContracts from './src/Contracts/array';
// `@Dictionary` (DEC-054) and `@Shape` (DEC-055) live here — the object compositional descriptors.
// `ObjectContracts.Dictionary(valueDescriptor)` yields an open-map descriptor for `Verify.that`/
// `CreateFieldDecorator`, exactly as the array namespace exposes `ArrayOf`.
import * as ObjectContracts from './src/Contracts/object';
// `Fields(fields, {extra: 'allow'})` options (DEC-107, DEC-114), type-only; also reachable as `ObjectContracts.FieldsOptions`.
export type {FieldsOptions} from './src/Contracts/object';
// `@Nullable` (DEC-056) — the compositional null-widening combinator. `NullableContracts.Nullable(inner)`
// yields a descriptor usable directly (`Verify.that`, `CreateFieldDecorator`, an `@ArrayOf` item).
import * as NullableContracts from './src/Contracts/nullable';
// Relational clauses (DEC-098) — descriptors over a call's bindings (`{args}` before it, `{result, args, old?}`
// after), accepted by `@Requires`/`@Ensures` and `contract({requires, ensures})` in place of a closure.
import * as RelationContracts from './src/Contracts/relation';
// Dates, timestamps and durations (DEC-103/104) — read as exact instants and lengths, never compared as strings.
import * as TimeContracts from './src/Contracts/time';
// Any value except `undefined`, and a function (DEC-117): the types a parameter adorn cannot type further is
// declared with (`ValueContracts.Defined()`), and a callback (`ValueContracts.Func()`).
import * as ValueContracts from './src/Contracts/value';

// `Contracts` (DEC-094) — the fluent facade: the SAME descriptor factories as the `*Contracts` namespaces,
// re-grouped under one entry object with lowercase, type-grouped names (`Contracts.number.between(1, 10)`,
// `Contracts.nullable(item)`), no namespace stutter. Additive; the namespaces stay exported and unchanged.
import {Contracts} from './src/Contracts/facade';

// --- Descriptor params types, root-nameable (DEC-191, Dossier DX finding #5) ----------------------------
// Every `*Contracts` / `Contracts` factory returns `ConstraintDescriptor<P, Out>`, where `P` is the
// factory's own params interface (`RangeParams`, `FieldsParams`, `TimeBoundsParams`, …). Those `P` types
// were reachable only through the `*Contracts` namespaces, so a consumer that builds a descriptor from the
// `Contracts` facade and re-exports it under `declaration: true` tripped TS2742 — "The inferred type … cannot
// be named without a reference to '…/adorn/dist/src/Contracts/…'" — and had to annotate every export or set
// `declaration: false` (impossible for a published-library consumer). Re-exporting the params types (and the
// relation operand types a bare `Arg`/`Result`/`Value` yields) by name here makes the inferred descriptor
// type resolve to a portable `import('adorn').…` name. Type-only — `Object.keys(adorn)` is unchanged.
export type {
    MinParams,
    MaxParams,
    ExclusiveMinParams,
    ExclusiveMaxParams,
    RangeParams,
    MultipleOfParams,
} from './src/Contracts/number';
export type {
    MinLengthParams,
    MaxLengthParams,
    PatternParams,
    UrlParams,
    StartsWithParams,
    EndsWithParams,
    ContainsParams,
    FormatParams,
} from './src/Contracts/string';
export type {OneOfParams, ConstParams} from './src/Contracts/enum';
export type {ArrayOfParams} from './src/Contracts/array';
export type {DictionaryParams, FieldsParams} from './src/Contracts/object';
export type {NullableParams} from './src/Contracts/nullable';
export type {
    CompareParams,
    SatisfiesParams,
    ClausesParams,
    NotParams,
    ImpliesParams,
    BindingRoot,
    ReferenceOperand,
    ValueOperand,
    Operand,
    OperandInput,
} from './src/Contracts/relation';
export type {TimeBoundsParams, TimeCompareParams} from './src/Contracts/time';

// The public surface, and the one place a reader can see its whole shape at once. Both the
// section comments and the line grouping within each section are load-bearing: they say which
// exports belong together. Prettier would put every specifier on its own line, turning a
// 60-line map of the API into a 120-line alphabet-soup column, and would drop the blank line
// after `Validate` that separates installation from diagnostics.
// prettier-ignore
export {
    // Parameter decorators
    LessThanEqual, GreaterThanEqual, LessThan, GreaterThan,
    Between, Integer, MultipleOf,
    StringMinLength, MinLength, MaxLength, NotEmpty, Matches, Email, Url,
    // String formats (IDEA-23) — VALIDATING, never annotate-only. Each is a real descriptor with a
    // total, strict predicate and projects to {type:'string', format:'uuid'|'date-time'|'ipv4'} (the
    // predicate is at-least-as-strict as the format keyword, so the emitted `format` never over-claims —
    // DEC-029). @Format(name) is a keyed alias over the same three; an unknown name throws at decoration.
    Uuid, DateTime, Ipv4, Format,
    // @OneOf (IDEA-21/GAP-14) — a reified enum/membership constraint, type-agnostic. Projects to a
    // JSON Schema `{enum:[…]}` (the LLM constrained-decoding target), a real docs line, and a sound
    // `fc.constantFrom` fuzzer. The descriptor is `EnumContracts.OneOf` below.
    OneOf,
    // @Const (DEC-056) — the single-literal sibling of `@OneOf`: `value === v`, projecting to the exact
    // `{const: v}` keyword. The descriptor is `EnumContracts.Const` below (it rides the enum namespace).
    Const,
    // @ArrayOf (DEC-050/IDEA-22/GAP-15) — the first COMPOSITIONAL constraint: a list whose every
    // element satisfies an inner descriptor carried as serialised data. Projects to a JSON Schema
    // `{type:'array', items:<item schema>, minItems?, maxItems?}` inheriting the item's own fragment,
    // a real docs line, and a sound recursive `fc.array` fuzzer. The descriptor is `ArrayContracts.
    // ArrayOf` below; nests (`@ArrayOf(ArrayContracts.ArrayOf(...))`) and round-trips through JSON.
    ArrayOf,
    // @Dictionary (DEC-054) — the OPEN-map compositional constraint: `Record<string, V>`, every value
    // satisfying an inner descriptor carried as serialised data. Projects to `{type:'object',
    // additionalProperties:<value fragment>}` (open by construction) — the shape a `Record<string,string>`
    // tool argument needs. The descriptor is `ObjectContracts.Dictionary` below.
    Dictionary,
    // @Shape (DEC-055, DEC-116) — the EXACT-DTO compositional constraint: an object validated against another
    // class's declared instance fields, read as serialised data at authoring time (DEC-007) into a `Fields`
    // descriptor. Exact by default (`{extra: 'allow'}` opts out); projects to `{type:'object', properties,
    // required, additionalProperties:false}`. The descriptor is `ObjectContracts.Shape` below.
    Shape,
    // @Nullable (DEC-056) — the compositional combinator that widens any constraint to also accept `null`
    // (distinct from `@Optional`'s "may be absent"). Projects to the item fragment with `null` added to
    // its `type` (or an `anyOf` union). The descriptor is `NullableContracts.Nullable` below.
    Nullable,
    // @Defined (DEC-119) — types a parameter as any value except `undefined`, for one adorn cannot type more
    // precisely. Every parameter of a contracted method is typed; this is the decorator form of `Contracts.defined()`.
    Defined,

    // Field decorators
    Enforce,
    CreateFieldDecorator,
    installFieldContracts,

    // Sensitive marker (record-only; DEC-PII-1/2). Marks data as sensitive for the build-time
    // detector and a future exposure report — it does not redact. See docs/sensitive.md.
    Sensitive,

    // Contract markers (DEC-051), record-only + enforcement-aware. @Optional makes an absent (undefined)
    // argument satisfy the position and drops it from the tool schema's `required`; @Default annotates a
    // JSON default ({default}, non-asserting) and implies @Optional. Inheritance is required-wins so a
    // subclass cannot silently weaken (DEC-016/DEC-022); adorn annotates the default, it does not inject it.
    Optional, Default,

    // Description markers (Q-30), record-only + posture-neutral (pure annotation, never rejects). @Describe
    // is a parameter description (→ the property's `description`); @Tool is a method/tool description (→ the
    // schema's top-level `description`, overridden by the toolSchemaForMethod({description}) option). Both
    // also flow into docs. A @Tool-only method with no constrained params still projects (the S1 union).
    Describe, Tool,

    // @Name (DEC-123), record-only: the declared parameter name that keys a tool schema, a snapshot and a
    // telemetry attribute.
    Name,

    // Imperative assertion
    Verify,
    // The functional contract wrapper — enforcement (params/requires/returns/ensures/observe) without a class (L9)
    contract,
    // Recover the spec a `contract()` wrapper enforces — introspectable, and readable by the fuzzer (L19)
    contractSpecOf,

    // Method decorators
    Log, Time, setTimingSink,
    // The frame rule (DEC-139): @Effects declares and enforces a method's effect capabilities; `capabilities` makes
    // the bag a step reaches the world through.
    Effects, capabilities,
    // @Observe (O1c) — span + duration + disclosed-value observability sugar over the shared
    // ObservationBehavior; carries the declared SpanKind ({kind}, default 'internal') and the detail dial.
    Observe,

    // @Telemetry (O1c) — the per-parameter/return value-disclosure opt-in on the observation record path.
    // Record-only (the @Sensitive twin): .value()/.redact(strategy)/.result(). @Sensitive vetoes, surfaced.
    Telemetry,

    // Postconditions (DEC-032). `@Ensures` records; `@Contract()`/`@Validate()` installs. Runs
    // after the method returns — a throw skips, async awaits-then-checks, inheritance conjoins
    // (covariant strengthening, free via the DEC-021/022 union). `evaluatePostconditions` below
    // is the same oracle the fuzzer consumes.
    Ensures,
    // `@Returns(<descriptor>)` (DEC-033) — the projectable postcondition tier. Records an existing
    // ConstraintDescriptor into the reserved `post` band, so the return value is checked by the same
    // predicate machinery preconditions use (DEC-010) AND emitted into docs (a Returns table) and
    // schema (a `returns` fragment). Coexists with @Ensures on one method — the reified band is
    // checked first; a descriptor relates one value, a closure relates result-to-inputs. The registry
    // writer/reader (recordReturnConstraint / getEffectiveReturnConstraints) stay internal (Q-6).
    Returns,
    // `@Requires((...args)=>bool)` (DEC-057) — cross-parameter preconditions, the `pre` closure band's
    // first writer. Enforced before the call (caller-blamed), consumed by a fuzzer as an argument filter.
    // A closure is enforced-but-UNPROJECTABLE; a `RelationContracts` relation (DEC-098) is enforced the same
    // way AND rendered into docs, as is a relation passed to `@Ensures`.
    Requires,
    // `@EnabledWhen((self,...args)=>bool)` (DEC-089) — state-reading enabledness guards, the receiver-aware
    // sibling of @Requires. Enforced before the call (caller-blamed when the guard returns false; a guard
    // that THROWS surfaces as an author defect, unchanged). A band SEPARATE from @Requires so downstream
    // tells enabledness (an expected "not enabled here" skip) from a precondition (a starvation signal);
    // like @Requires it is a closure, so it is enforced-but-UNPROJECTABLE.
    EnabledWhen,

    /**
     * BREAKING (P1.3) — required on any class using parameter constraints.
     *
     * Parameter decorators record; `@Contract()` installs. Without it the constraints are recorded
     * but never enforced, and the class is invisible to documentation and fuzzing projections. A
     * development-mode warning names any class that forgets it; the controls below tune that
     * warning, they do not substitute for the annotation.
     */
    Contract,
    /**
     * Per-method alternative to `@Contract()`.
     *
     * Since DEC-016 it **also registers the class for projection** — installation implies
     * enumeration, so adorn never enforces at runtime what it would omit from a generated artifact.
     */
    Validate,

    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    flushContractDiagnostics,

    // Enforcement configuration. `guard` contracts survive production; `assert` contracts are
    // stripped by default. Guards are only removable via disableGuardEnforcement({confirm, reason}).
    // `setObservationVerbosity` (O1c) is the 'normal'|'detailed' dial gating `detail`-level observations.
    setEnforcementMode, setAssertEnforcement, setDefaultTrust,
    disableGuardEnforcement, enableGuardEnforcement, setViolationPolicy,
    setObservationVerbosity,

    // Value disclosure (DEC-030). @Log and violation messages redact values by default;
    // setValueDisclosure('all') opts in for local debugging. @Sensitive always vetoes.
    setValueDisclosure, getValueDisclosure,

    // Install an around-shaped ObservationSink — a configuration verb, like setViolationPolicy; the enforcement
    // weave emits value-free violation facts + completions through it. Reading the sink, the settle()
    // classifier, nextCallId, the console sink and violationFromCheck live in `adorn/observe` (DEC-097); the
    // registry reads + evaluators in `adorn/introspection`; the projections in `adorn/schema` / `adorn/privacy`.
    setObservationSink,

    // Constraint descriptors (data, not decorators). `ArrayContracts` (DEC-050) is the compositional
    // one — its `ArrayOf` takes another descriptor as its item. `BooleanContracts` (axiform §3) is the
    // bare boolean primitive type; `NumberContracts.Finite`/`StringContracts.Str` are its number/string twins
    // (added to the existing namespaces, so only `BooleanContracts` moves the surface count).
    NumberContracts, StringContracts, BooleanContracts, EnumContracts, ArrayContracts, ObjectContracts, NullableContracts,
    // Relational clauses over a call's bindings (DEC-098) — the pre/postcondition vocabulary as data.
    RelationContracts,
    // Dates, timestamps and durations as exact instants/lengths (DEC-103), and clauses comparing them (DEC-104).
    TimeContracts,
    // Any value except `undefined`, and a function (DEC-117).
    ValueContracts,

    // The fluent facade over all of the above (DEC-094) — one entry object, lowercase/type-grouped, no stutter.
    Contracts,
};

/*
    Parameters & Field:
        String:
            Length:
                Min
                Max
            Regex:
                Matches
                Url
                Email
            Modifiers:
                default
                RegexReplace
        Number:
            Constraints:
                LessThan
                GreaterThan
                Between
                Filter
            Modifiers:
                Map
        T:
            Map

    Method:
        Time
 */
