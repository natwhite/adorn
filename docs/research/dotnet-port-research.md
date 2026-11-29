# adorn-dotnet: should it be built, and how

**Lane:** DOTNET-PORT-RESEARCH · **Date:** 2026-11-28 · **adorn at:** `master` `92a3734` (read only) · **Axiform at:** its
working tree on 2026-11-28 (read only) · **Local SDKs:** `dotnet --list-sdks` gives 10.0.303 and 10.0.404 (no .NET 11
SDK, so C# 15 is not available on this machine).

**How to read the evidence marks.** **[read]** means I opened the file or page and the claim is what it says (file:line
or URL given). **[knowledge]** means it comes from what I already knew about the tool and was not re-checked in this
lane. **[inference]** means it is my reasoning from the evidence. No code was compiled or run in this lane: the
feasibility questions are answered from Microsoft documentation and from Axiform's working Roslyn code, which already
does each risky thing (interceptors, DI decorators, banned-API and determinism analyzers, generators that read
AdditionalFiles).

---

## Summary and verdict

**Verdict: BUILD, as a scoped .NET product rather than a line-for-line port, and in gated stages.** Phase 0 (a
language-neutral spec, written in the adorn repo) starts after 0.4.0 ships. Phases 1 and 2 (the core and a Roslyn
spike) are gated on measured criteria. The full build goes ahead only if the gate passes on a real owner MCP server.

Why build:

1. **There is a real gap, and it is the one adorn's README is about.** In .NET today the tool schema and the check
   are separate things, so they drift. Both of the owner's likely tool stacks show it:
   - The MCP C# SDK documents that data annotations "influence the generated JSON schema ... but they are not enforced
     at runtime by the SDK" [read: https://csharp.sdk.modelcontextprotocol.io/v1/api/ModelContextProtocol.Server.McpServerToolAttribute.html].
   - Microsoft.Extensions.AI writes `[Range]`, `[MinLength]`, `[RegularExpression]`, `[AllowedValues]` and similar
     into the schema it advertises (`ApplyDataAnnotations`). But `AIFunctionFactory` only converts arguments at
     invocation. Its docs say argument data "should be considered unvalidated and untrusted", and extra keys are
     refused only when `UnmappedMemberHandling.Disallow` is set [read:
     https://source.dot.net/Microsoft.Extensions.AI.Abstractions/Utilities/AIJsonUtilities.Schema.Create.cs.html,
     https://source.dot.net/Microsoft.Extensions.AI.Abstractions/Functions/AIFunctionFactory.cs.html].

   So a .NET tool can tell the model `maximum: 7` and still accept 99. adorn fixes exactly this, for the consumer
   adorn calls the most unforgiving one (README.md:76-87).
2. **Roslyn changes the economics in adorn's favour.** About half of what made the TypeScript library hard
   disappears in C#, because the compiler already knows it. Four review rounds and DEC-115 went into recovering a
   signature from source text (DECISIONS.md:1797-1805, 1829); in C# the compiler simply knows the signature. What is
   left can be checked at build time: contradictory bounds, bad relation references, nullability against the
   contract, exactness, determinism, and breaking changes against a stored baseline. Analyzers and generators are
   a mature, stable platform. Interceptors have been stable since the .NET 9.0.2xx SDK [read:
   https://github.com/dotnet/roslyn/blob/main/docs/features/interceptors.md].
3. **The owner is the first user, and the owner's .NET work is mostly typed boundaries:** MCP servers, ETLs reading
   APIs, and services. Those are the places adorn's projections pay off.

Why only scoped and gated:

- **Axiform will not be the first consumer.** It rejected a .NET port of Adorn (Axiform DECISIONS.md:32620, DEC-2494).
  It is building its own C# band layer with Axiform-only semantics: Kleene connectives, faults, `unknown`, an effects
  band, and `keyedList` (Axiform DECISIONS.md:32650, 32686). And it allows exactly one checker (DEC-2510.1,
  DECISIONS.md:32716). At most, it might later swap its seven-kind `PortDescriptors` for Adorn.Core behind its own
  `enforce.json` (dotnet-first-milestone.md:274-282).
- **Two implementations with one owner will drift unless a spec comes first.** Today the only language-neutral
  artifacts are the verdict, relation and string vectors (test/vectors/PROVENANCE.md). The descriptor catalogue, the
  schema projection, the implication engine and the snapshot format have no vectors. Descriptor identity is
  `JSON.stringify` in insertion order (src/Core/implication.ts:219), which another language cannot reproduce from a
  rule.
- **The .NET contract market has a graveyard.** Microsoft says plainly that Code Contracts "aren't supported in .NET
  5+" and points to nullable reference types instead [read:
  https://learn.microsoft.com/en-us/dotnet/framework/debug-trace-profile/code-contracts]. Code Contracts was an IL
  rewriter (ccrewrite) plus a static checker. Axiform rejected that approach by name as "opaque, fragile across
  runtimes" (DECISIONS.md:32626). adorn-dotnet must stay inside the supported tools (attributes, analyzers, source
  generators, interceptors) and must not rewrite IL.

**Size:** about 18 to 26 lane-weeks to a dogfoodable 1.0 subset (phase table, section e). The core-plus-Roslyn wedge
is about 9 to 13 of that.

---

## a. Value: what adorn-dotnet gives that existing .NET tools don't

### Prior-art table

| Tool | What it covers | Gap against adorn's "one declaration, every artifact" | Evidence |
| --- | --- | --- | --- |
| Code Contracts (`System.Diagnostics.Contracts`) | Requires, Ensures, OldValue, invariants, static checker, doc generation | Dead: not supported on .NET 5+. Depended on an IL rewriter and a VS add-in. Contracts were code, not data, so there was no schema or tool-schema projection | [read] MS Learn page above |
| Nullable reference types | Compile-time null-state flow | Annotations only: nothing checks them at run time, so null still arrives through JSON or reflection. Says nothing about ranges, lengths or relations | [read] same page recommends it; [knowledge] semantics |
| Guard libraries (Ardalis.GuardClauses, Dawn.Guard, CommunityToolkit.Diagnostics `Guard`), BCL `ArgumentOutOfRangeException.ThrowIfNegative` and similar | Imperative checks in the method body | The check lives in the body, which is exactly the drift adorn exists to prevent (README.md:20-27). Nothing can project it into a schema, docs, generators or a diff | [knowledge] |
| DataAnnotations + `Validator`; .NET 8 options-validation generator; ASP.NET Core 10 `AddValidation()` (source-generated, minimal APIs) | Declarative attributes on properties and parameters; runtime validation, increasingly source-generated | Closest to adorn's attribute surface. But: no postconditions or relations between parameters; open objects by default; validation only at framework seams (MVC, minimal APIs, options), not at every contracted method; no contract diff; it doesn't match what M.E.AI or MCP advertise (see Summary) | [read] M.E.AI source; search results for AddValidation (https://learn.microsoft.com/aspnet/core/validation/overview) |
| FluentValidation | Rich runtime validation of models | Rules are closures in a validator class: no data, no schema (third-party schema bridges read only a subset), no pre- and postconditions on methods | [knowledge] |
| Metalama.Patterns.Contracts (PostSharp) | Contract attributes on parameters, fields and properties; postconditions; invariants; inherited from interfaces; woven at compile time | Nearest in mechanism. The docs say nothing about contracts as data, schemas, or diff. It is a commercial aspect framework (licensing not stated on the page read) | [read] https://doc.postsharp.net/metalama/patterns/contracts |
| Vogen / ValueOf / StronglyTypedId | Value objects with a validation hook, source-generated | Turns a refined primitive into a type, which is a good complement. The validation is a closure; no schema or diff | [knowledge] |
| Dafny / F* | Machine-checked verification; Dafny compiles to C# | A different product (proof, its own language). Not adoptable in existing C# services | [knowledge] |
| FsCheck / CsCheck | Property-based testing, shrinking | Generators are written by hand. adorn/test derives them from descriptors (DEC-031: sound or declines) | [knowledge] |
| JsonSchemaExporter (.NET 9+), JsonSchema.Net, NJsonSchema | Schema from types; NJsonSchema also reads DataAnnotations | `JsonSchemaExporter` describes the serialization contract (types, nullability, `required`) and has a `TransformSchemaNode` hook. It does not read validation attributes. None of these enforce what they emit | [read] https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/extract-schema; [knowledge] NJsonSchema |
| Microsoft.Extensions.AI `AIFunctionFactory`, MCP C# SDK `[McpServerTool]` | Tool schema from a method signature plus `[Description]` and DataAnnotations | The schema is advertised but not enforced (verified, see Summary). No OpenAI-strict handling or exactness guarantee tied to enforcement | [read] |
| OpenTelemetry .NET | Traces, metrics, logs | No notion of a contract violation, and no rule that facts carry no values (DEC-035/036) | [knowledge] |
| Roslynator, StyleCop, NetAnalyzers (CA rules), BannedApiAnalyzers | Style and correctness rules; banned symbols from a text file | Generic. None knows a contract. BannedApiAnalyzers is assembly-wide, not scoped to contracted pure members | [knowledge]; Axiform uses BannedApiAnalyzers 4.14.0 (Axiform dotnet/Directory.Packages.props) |
| PublicApiAnalyzers (`PublicAPI.Shipped.txt`, RS0016/RS0017) | A build-time baseline of the public API surface, with code fixes that update the baseline file | The exact pattern for a contract baseline, but it compares signatures, not contracts | [read] https://github.com/dotnet/roslyn-analyzers/blob/main/src/PublicApiAnalyzers/PublicApiAnalyzers.Help.md |

### The gap [inference from the table]

No .NET tool combines all of these:

1. A contract that is **data** (serialisable, with predicates derived from it, DEC-010).
2. **Enforcement at every contracted member**, not only at framework seams.
3. The same descriptor **projected** into a JSON Schema, a strict LLM tool schema, docs, property-test generators and
   value-free telemetry.
4. A **semantic contract diff** used as a build gate.
5. **Compile-time checks that the contract is coherent** with the C# signature.

Pieces 1, 3 and 4 are adorn's own. The .NET ecosystem has fragments of 2, 3 and 5, all disconnected. The sharpest
wedge is the LLM and MCP tool boundary, because there the disconnect is documented by the vendors themselves.

---

## b. What changes in .NET

### Disappears (the compiler already knows it)

| TS problem | Why it is gone in C# |
| --- | --- |
| Signature from source text, `Function.length`, rest and default parameters (DEC-113 addenda, DEC-115) | `IMethodSymbol.Parameters` gives arity, optionality (`HasExplicitDefaultValue`), `params` and names at compile time |
| Extra positional arguments on a direct call (DEC-115) | A direct call with too many arguments does not compile. The signature check survives only at dynamic boundaries (an `object?[]` or JSON argument dictionary, a tool call) |
| Parameter names recovered from source for messages (BUG-14) | Taken from `IParameterSymbol.Name` |
| Primitive type checks (`number` vs `string`) on typed calls | The type system does this. They remain only at JSON boundaries |
| A runtime registry of decorators, and a class missing `@Contract()` is invisible to projections (DEC-011) | The generator emits a static descriptor table, and the analyzer flags a contract attribute the generator did not pick up |
| Dual ESM/CJS registry slot on `globalThis` | Not applicable |
| `@Shape` key set needs decorators on every field (DEC-116 options a to d) | A record's property set is known at compile time. Exactness becomes "every property is typed and carries a contract or a bare type", checked by the analyzer |

### Becomes compile-time (analyzer or generator)

- Presence of a contract on every parameter of contracted members (the owner's "all parameters typed").
- Satisfiability: `unsatisfiable.ts` moves into the analyzer (`[Min(5)][Max(3)]`, `MinLength > MaxLength`, an empty
  `OneOf`). In .NET it can also use the parameter's type range: `[Max(300)]` on a `byte` is redundant, and
  `[Min(300)]` on a `byte` is unsatisfiable.
- Relation references: `nameof(start)` is checked by the compiler, and a path into a record member can be resolved
  against the symbol.
- Optionality against nullability: `string? x` with `[NotEmpty]` and no `[Nullable]` is a mismatch; so is a default
  value that violates its own contract (`[Between(1,7)] int days = 0`).
- Exactness of boundary records (DEC-114/116), and JSON options that allow unmapped members.
- Determinism inside members marked pure.
- Contract diff against a stored baseline (DEC-113), as a build error.
- Schema, tool-schema and docs generation, emitted at build time.

### Stays runtime

- Value predicates (ranges, lengths in code points per DEC-101, patterns, formats), relations, postconditions,
  `Old(...)` capture, and the verdict bands and blame (DEC-091).
- Validation of untrusted JSON (`Verify.Check(descriptor, JsonElement)`), which is the tool-call path.
- Trust levels, the violation policy and redaction (DEC-008, DEC-030).
- Observation sinks; property-based generation and fuzzing.

### Attributes against a data model: both, with the data model as the single truth

C# attribute arguments must be constants, `typeof` or arrays of these [knowledge]. So attributes cannot nest a
descriptor inside another (`ArrayOf(Fields(...))`) or hold a lambda. The design that keeps contracts as data:

1. **`Adorn.Core` holds the descriptor model** (definition plus application, as in DEC-010): `Contracts.Number.Between(1,
   7)`, `Contracts.Object.Fields(...)` and so on. Each descriptor has `ToJson()` in the same `{kind, constraint, params}`
   form as TypeScript, and `Descriptor.FromJson` rehydrates it with the predicate derived from params. No predicate is
   ever an input.
2. **Attributes are a compile-time spelling** of the leaf descriptors only: `[Between(1, 7)]`, `[NotEmpty]`,
   `[OneOf("celsius", "fahrenheit")]`, `[Requires(nameof(a), Op.Lt, nameof(b))]`. Structure comes from the C# types.
   A parameter of type `IReadOnlyList<Point>`, where `Point` is a contracted record, becomes `ArrayOf(Fields(...))`.
   The type system gives the shape and attributes give the refinements, which is what C# is good at.
3. **The generator lowers attributes and types into descriptor JSON.** For each contracted member it emits a static
   `ContractSpec`, built by rehydrating a canonical JSON constant through the same `FromJson`. So the generated code
   holds data, and the runtime evaluator derives the predicates.

   I do not propose generating per-clause C# predicate code. Axiform rejected that for the same reason adorn would:
   "semantics in templates, a vector checked only by compiling it" (Axiform DECISIONS.md:32620). A later optimisation
   may inline hot leaf checks, but only if it is held to the same vectors.
4. **The fluent path stays co-equal** (README.md:111-131), for contracts built at run time and for JSON boundaries
   with no C# type, such as an MCP tool defined from config.

---

## c. The Roslyn investment: analyzer, code-fix and generator catalogue

### Principles that make it forcing but not hostile [inference]

- **Opt-in by package, strict inside the scope.** An MSBuild property `AdornScope` sets the scope:
  - `Contracted` (default): members of types that carry any adorn attribute.
  - `PublicSurface`: every public member of the assembly, which is the forcing mode the owner asked for.
  - `All`.

  Inside the scope the defaults are errors. Opt-outs are attributes that need a reason string (`[Unchecked(reason:
  "...")]`, `[AllowNondeterminism("...")]`, `[ExtraKeys("...")]`), in the style of
  `disableGuardEnforcement({confirm, reason})` (DECISIONS.md:147). An empty reason is itself an error (ADN0099).
- **Every error that has a mechanical fix ships with one.** A code fix that rewrites a body guard into an attribute
  (ADN0021) is how teams migrate without hand edits.
- **Versioned rule sets.** An `AdornAnalysisLevel` property, modelled on `AnalysisLevel`, means a new rule arrives as
  a warning for one minor release and as an error in the next. Upgrading the package never breaks a build without
  warning.
- **Never fire on generated code.** Use `ConfigureGeneratedCodeAnalysis(None)` and `EnableConcurrentExecution`.
- **No IL rewriting and no runtime weaving.** This is the Code Contracts lesson.

### Analyzer and code-fix catalogue (`ADNxxxx`, default severity under `AdornAnalysisLevel=latest`)

| ID | Detects | Default | Code fix | Feasibility, cost |
| --- | --- | --- | --- | --- |
| ADN0001 | A parameter of an in-scope member with no contract (no descriptor attribute, no bare type, no `[Unchecked]`) | Error | Add the bare type descriptor implied by the C# type (`[Defined]` for a reference type, per slot-design.md section A) | Symbol action. Trivial, cheap |
| ADN0002 | Unsatisfiable or contradictory bounds on one position (`Min > Max`, `MinLength > MaxLength`, empty `OneOf`, `Const` outside the bounds, a bound outside the type's range that leaves nothing) | Error | Swap the bounds when they are reversed; otherwise none | Ports `unsatisfiable.ts` into a netstandard2.0 shared source. S |
| ADN0003 | A bound redundant with the C# type (`[Min(0)]` on `uint`, `[Integer]` on `int`, `[Max(255)]` on `byte`) | Info | Remove the attribute | Cheap |
| ADN0004 | A descriptor that does not apply to the parameter's type (`[MinLength]` on `int`, `[Email]` on `Guid`) | Error | Remove it | Applicability table per identity. Cheap |
| ADN0005 | A relation names a parameter, member path or result that does not exist (`Arg(k)` out of range, a string path naming no member, `Result` on `void`) | Error | Fix to a `nameof` | Cheap |
| ADN0006 | A relation compares incomparable types (string against number, as DEC-098's ordering rules forbid) | Error | None | Cheap |
| ADN0007 | A postcondition reads a mutable argument member or `this` state without `Old(...)` or `[Capture]` (it would see post-state; DEC-113's post-state note) | Warning, Error at `PublicSurface` | Wrap the read in `Old(...)` | Needs a mutability judgement (readonly record against mutable class). M |
| ADN0008 | Nullability disagrees with optionality: `T?` with a descriptor that refuses null and no `[Nullable]`, or a non-nullable `T` with `[Nullable]` | Error | Make it non-nullable, or add `[Nullable]` | Reads `NullableAnnotation`. Cheap |
| ADN0009 | A default value violates the position's own contract (`[Between(1,7)] int days = 0`), or a required slot follows an optional one (slot-design.md section B) | Error | None | Constant evaluation of the default against the descriptor at compile time. S |
| ADN0010 | A boundary record or class is not exact: a property with no contract or bare type (DEC-116's rule) | Error | Add a bare type to each property | Cheap |
| ADN0011 | A contracted record crosses a JSON boundary while unmapped members are allowed (no `[JsonUnmappedMemberHandling(Disallow)]` and not `[ExtraKeys(allow)]`) | Warning | Add the attribute | Cheap. Ties DEC-114 to System.Text.Json |
| ADN0012 | A member marked `[Pure]` or `[Deterministic]`, or any `ensures`-bearing member under `PublicSurface`, calls nondeterministic APIs: `DateTime.Now`, `Random`, `Guid.NewGuid`, `Environment`, `Stopwatch`, or enumerates a hash collection in order | Error | Suggest injecting `TimeProvider` | Operation analyzer scoped to the member. Axiform's `BannedSymbols.Axiform.txt` and `DeterminismAnalyzer.cs` (285 lines) are ready-made design input (the handoff's F2, axiform-handoff-evaluation.md:89). M |
| ADN0013 | A contracted implementation is reachable without its guard: the `...Core` body method is not private, or is called from anywhere except the generated wrapper | Error | Make it private | Cheap |
| ADN0014 | A contracted method is used as a method group, delegate, expression tree or by reflection where the guard cannot be guaranteed (interceptor path only) | Warning | None | Same shape as Axiform AXC0101 to AXC0103 (Check.Generators/Diagnostics.cs:42-48). S |
| ADN0015 | **Breaking contract change** against `adorn.contracts.shipped.json`: a narrowed input or widened output, with the witness in the message (DEC-113) | Error | "Record the break in `adorn.contracts.unshipped.json`" (pre-1.0, or with `[BreakingChange("reason")]`) | Compilation-end analyzer over AdditionalFiles, using the C# port of `fragmentImplies` and the diff. Code fixes can edit AdditionalDocuments (PublicApiAnalyzers does exactly this). L, and the largest single cost |
| ADN0016 | A contracted member missing from the baseline | Warning | Add it to the unshipped baseline | With ADN0015. S |
| ADN0017 | A baseline member no longer in source | Warning | None | With ADN0015. S |
| ADN0018 | An implementation or override carries contract attributes that differ from its interface or base | Error | Move the contracts to the interface | Cheap. The rule: one place per contract |
| ADN0019 | A custom constraint attribute not backed by a registered descriptor definition, or an unknown identity in a JSON descriptor file | Error | None | Cheap |
| ADN0020 | A `[Tool]` member or parameter has no `[Description]` | Warning | Insert `[Description("")]` with a TODO | Cheap |
| ADN0021 | A body guard that duplicates or contradicts a contract (`ArgumentOutOfRangeException.ThrowIfNegative(x)`, `ArgumentException.ThrowIfNullOrEmpty`, Guard-library calls, `if (x < 0) throw`) | Info, Warning at `PublicSurface` | Convert it to the attribute and delete the statement | Recognises the BCL `ThrowIf*` family plus a pattern for if-throw. M. This is the main "contract-biased paradigm" nudge |
| ADN0022 | An untyped parameter (`object`, `dynamic`, `JsonElement` with no descriptor) on an in-scope member | Error | Add a descriptor or `[Unchecked(reason)]` | Cheap |
| ADN0023 | DataAnnotations (`[Range]`, `[MinLength]`, `[Required]`) on a contracted member | Warning | Convert to the adorn equivalent | Cheap. See the open question on interop |
| ADN0024 | A tool schema that OpenAI strict mode cannot accept (an optional non-nullable member when `Strict = true`), the TS throw moved to build time | Error | Make it nullable | Cheap |
| ADN0099 | An opt-out attribute with an empty reason | Error | None | Trivial |

### Generators

| Gen | Emits | Mechanism | Status, risk |
| --- | --- | --- | --- |
| G1 Descriptor table | A canonical descriptor JSON constant and a static `ContractSpec` per contracted member; a module initializer registers them for introspection | `ForAttributeWithMetadataName`, value-equatable models | Stable API [knowledge]. The cookbook fetch returned 503, see section 6 |
| G2 Guard wrapper (primary) | The user writes `[Contract] public partial int Withdraw(int amount);` and `private int WithdrawCore(int amount) { ... }`. G2 writes the implementing part: check params, signature and requires, call Core, check returns and ensures, return or throw per policy | Extended partial methods (C# 9) [knowledge] | No interceptors, and it works across assemblies: a library's callers are checked whatever they compile with. Native-AOT friendly, with no reflection. This is the opinionated paradigm: public surface equals declaration plus contract, the body is private |
| G3 DI decorator | A generated decorator per contracted interface, registered with `services.AddAdornContracts()` | As Axiform's `WiringGenerator` already does (Axiform DEC-2495, DECISIONS.md:32626) | Proven in the owner's code |
| G4 Interceptors (secondary) | Checks at call sites of methods the user cannot make partial, such as a contracted facade over a third-party API | `[InterceptsLocation(version, data)]` via `GetInterceptableLocation`; the consumer must list namespaces in `<InterceptorsNamespaces>` | Stable from SDK 9.0.2xx; only ordinary methods (no constructors, properties, delegates or operators), none in generic types [read: roslyn interceptors.md]. Interceptors rewrite call sites only in the compilation that runs the generator, so they cannot guard a library against outside callers. That is why G2 is primary [inference] |
| G5 Projections | Tool schema, JSON Schema 2020-12 and Markdown docs as raw-string constants (`AdornSchemas.WeatherService_GetWeather`), plus an MSBuild target that writes them to `obj/adorn/*.json` | A source generator can only add C# [knowledge], so the files come from a small target reading the generated constants (or from a CLI over the built assembly via MetadataLoadContext) | S to M |
| G6 Tool adapters | `McpServerTool` or `AIFunction` registrations whose input schema is adorn's tool schema and whose invoke runs `Verify.Check` on the argument dictionary (exact, signature-checked) before binding | Wraps `McpServerTool.Create` / `AIFunctionFactory` with custom binding | Closes the verified MCP and M.E.AI gap. M. The highest-value item for the owner |
| G7 Snapshot | An `adorn.contract/1` snapshot per member, for the baseline and for diffs across languages | Same model as G1 | S, once the snapshot is in the spec |

### Performance and engineering constraints [knowledge, plus Axiform's working setup]

- Analyzers and generators must target netstandard2.0 and should take no runtime dependencies. Axiform does this,
  with `IsRoslynComponent`, `EnforceExtendedAnalyzerRules`, and linked `MiniJson.cs` instead of a package
  (Axiform dotnet/Axiform.Check.Generators/Axiform.Check.Generators.csproj).
- So the descriptor model, `unsatisfiable`, the implication engine and canonical JSON must build as **shared source**:
  compiled into `Adorn.Core` and linked into `Adorn.Analyzers`. Two copies of the semantics are not acceptable.
- Generator pipelines must carry equatable models, not `ISymbol`s.
- Only ADN0015 to ADN0017 need whole-compilation (compilation-end) analysis, as PublicApiAnalyzers does. Everything
  else is per symbol or per operation.

---

## d. Shared core: can TS and .NET share bytes?

**Already shareable byte for byte [read]:**
- `test/vectors/verdict.json` (`adorn.verdict-vectors` v1; groups band-order 10, body 3, facts 7, capture-old 4,
  signature 6).
- `relations.json` (`adorn.relation-vectors` v1; 51 cases).
- `rule-strings.json` (Axiform-owned; adorn already copies it by SHA-256, PROVENANCE.md).

Their cases are serialised descriptors, data-valued arguments and data bodies, so a .NET runner can read them
unchanged. Two adjustments [inference]:
- `$adorn: undefined` maps to "argument absent". .NET has no `undefined`, so a .NET runner reads it at the dynamic
  (JSON or `object?[]`) boundary.
- The `paths` (`checked`, `contract`, `decorator`) are TS names. .NET would run its own three paths: the dynamic
  `Verify.CheckCall`, the fluent `Contract.Create`, and a generated G2 wrapper compiled in-memory per case.

**Not yet shareable, and so the spec must come first (Phase 0):**

1. **`adorn.descriptor/1`: the catalogue as a spec.** For each of the 38 identities found in `src/Contracts`
   (`between`, `fields`, `oneOf`, `relation.compare`, `time.timestamp`, ...; one test-only identity excluded), state
   the params schema, the predicate semantics and the `describe()` words (unpinned).

   It must also fix the numeric domain across languages. TS numbers are doubles; .NET has `int`, `long`, `decimal` and
   `double`. Decide, for example, whether `between` over a `decimal` compares exactly, and what `integer` means past
   2^53 (DEC-112's addendum). String length must be counted in code points (`Rune` in .NET, DEC-101).
2. **Canonical descriptor JSON.** Identity, normal form and the diff's "same JSON is the same predicate" (DEC-113)
   all rest on `JSON.stringify` in insertion order (src/Core/implication.ts:219). A .NET emitter must produce the
   same bytes from attributes. So either the spec fixes a key order per identity, or both sides adopt RFC 8785 (JCS)
   for identity keys. The handoff evaluation already named JCS as the choice if this were ever needed
   (axiform-handoff-evaluation.md:64). Recommend JCS, plus the existing rule of one stored spelling per meaning
   (DEC-114).
3. **`descriptors.json` vectors:** per identity, values with `holds`, `locate` path, `expected` and `rejectedBy`.
4. **`projections.json` vectors:** descriptor or contract to JSON Schema fragment, tool schema, and OpenAI-strict
   output (or a refusal).
5. **`implication.json` and `diff.json` vectors:** `fragmentImplies` answers (verdict only, witnesses checked by
   predicate, not pinned) and `contractDiff` verdicts per position, for the decidable subset.
6. **`adorn.contract/1` snapshot spec** (DEC-113/115: `arity`, `extraArgs`, stacks, clause markers). A snapshot
   written by one language must be diffable by the other.
7. **Observation fact schema** (DEC-035/036, DEC-099: value-free facts) and OTel attribute names, so dashboards don't
   fork.

**Mechanism.** adorn stays the owner of every file (as DEC-111 already says). adorn-dotnet copies them by SHA-256
under a PROVENANCE table, the practice already used for Axiform's files. A scheduled CI job in adorn-dotnet compares
the copied SHAs against adorn `master` and opens an issue on change rather than failing the build. Message words stay
an unpinned group in both languages (DEC-111).

With 1 to 7 in place, contract JSON written by either implementation is read by the other [inference]: both rehydrate
the same identities from the same canonical bytes, and both diff the same snapshot format.

---

## e. Cost, risk, ownership, and Axiform

### Effort (lane-weeks; S is 1 or less, M is 2 to 3, L is 4 to 6) [inference, scaled from adorn's own sizes]

For scale: adorn `src/` is about 21k lines. `Core` is 6.7k, `Contracts` 3.8k, `Projections` 3.1k, `implication.ts`
1,306 lines, `contractDiff.ts` 1,093 lines and `addons/test` about 4.3k (measured with line counts in this lane).

| Phase | Scope | Size |
| --- | --- | --- |
| 0 Spec (adorn repo) | Items 1 to 7 of section d, run by the TS suite | M (2 to 3) |
| 1 Adorn.Core | Descriptor model plus 38 identities, rehydration, canonical JSON, verdict engine and bands, policy and trust, redaction, `Verify.Check` over `JsonElement`; passes the verdict, relation, string and descriptor vectors | L (4 to 6) |
| 2 Roslyn wedge | Attributes, G1, G2, G3, ADN0001 to 0013, 0018 to 0022, 0099, code fixes; analyzer perf budget | L (4 to 5) |
| 3 Projections and tools | Adorn.Schema (G5), G6 for MCP and M.E.AI, ADN0020 and 0024; passes projection vectors | M (2 to 3) |
| 4 Contract diff | Port of implication and diff, G7, ADN0015 to 0017, baseline files | L (4 to 6) |
| 5 Testing and telemetry | Adorn.Testing (CsCheck generators from descriptors; premise counts and determinism oracle, DEC C2 and F1), Adorn.OpenTelemetry sink | M (2 to 3) |
| Not planned | Stateful `@EnabledWhen`/`fuzzSequence`, sensitive-flow detector, CLI parity, legacy decorators | until there is evidence of need |

The total is about 18 to 26 lane-weeks. Phases 1 and 2 can overlap once Phase 0's items 1 and 2 are fixed.

### Risks and mitigations

- **Drift between implementations.** This is the main risk. Mitigations:
  - Phase 0 first.
  - Every new adorn DEC carries a "language-neutral: yes or no" line, as the handoff table's `.NET` column did.
  - A yes-DEC lands with vector cases, and .NET follows within one adorn minor.
  - adorn-dotnet's README states the adorn spec version it implements.
- **Analyzer cost on large solutions.** Keep to symbol and operation actions, and measure in Phase 2 against a budget
  (acceptance criterion below).
- **Hostility.** A team that adds the package and gets 400 errors uninstalls it. The default `Contracted` scope, the
  code fixes and the versioned rule levels are the mitigation. The forcing `PublicSurface` mode is a choice.
- **Paradigm friction of G2** (partial declaration plus a private Core body). This is an owner call (open question 3).
  The fallback is G3 and G4 for code that cannot follow it.
- **Netstandard2.0 shared source** limits language features in the shared engine; for example no `Rune` (it is
  net core 3.0+). The analyzer needs only static facts, so code-point counting stays in `Adorn.Core`'s runtime half.
- **Ownership.** One owner, with lanes. A separate repo `adorn-dotnet`, the same orchestrator, and adorn as spec
  owner. The port must never block an adorn TS release; the TS side is never asked to wait.

### Relationship to Axiform [read, then inference]

| Option | Assessment |
| --- | --- |
| adorn-dotnet replaces Axiform's C# layer | No. Axiform's checker has semantics adorn deliberately lacks: Kleene connectives and faults (DEC-106 in adorn), `unknown`/`unsupported` (Axiform DEC-2501), a fifth `effects` band (DEC-2505), `keyedList`, and its own canonical JSON and hashes (DEC-2508). It also rejected a .NET Adorn (DEC-2494) |
| adorn-dotnet sits under Axiform's band layer | Possible later and partial: Axiform's `PortDescriptors` (seven kinds plus `keyedList`, Bands/PortDescriptors.cs:15-20) could be replaced by Adorn.Core descriptors if Adorn.Core passes Axiform's `enforce.json`. That is Axiform's decision, under its one-checker rule (dotnet-first-milestone.md:279-280). Not a first consumer |
| They share | Vectors: rule-strings and time are already shared. Design: Axiform's `DeterminismAnalyzer`, banned list, `WiringGenerator` (DI decorators, interceptors, AXC diagnostics for boundaries it can't wire) and generator test harness are working prior art for ADN0012, ADN0014, G3 and G4 |

**Realistic users, in order:**
1. The owner's MCP servers: tool schema plus enforcement, the verified gap.
2. The owner's services and ETLs: typed boundary records, exactness, contract diff on internal APIs.
3. External .NET agent and MCP authors. The MCP C# SDK reached v1.0 in March 2026 (search result citing the .NET
   devblog, not opened).
4. Axiform: optional, later.

---

## f. Design: packages, frameworks, phases, first lanes

### Package layout

| Package | Holds | TFMs |
| --- | --- | --- |
| `Adorn.Core` | Descriptor model, built-in identities, `FromJson`/`ToJson` (canonical), verdict engine, `Verify`, policy, trust, redaction, observation sink interface, introspection | `net10.0` (plus `net8.0` only if the owner keeps BAI2-style net8 consumers; see below) |
| `Adorn.Annotations` | The attributes only (`[Contract]`, `[Between]`, `[Requires]`, `[Unchecked]`, ...), so the analyzer and generator bind by metadata name | `netstandard2.0` |
| `Adorn.Analyzers` | ADN rules plus code fixes; shared-source engine (descriptor statics, unsatisfiable, implication, diff) | `netstandard2.0` (Roslyn component) |
| `Adorn.Generators` | G1 to G5 and G7 | `netstandard2.0` |
| `Adorn` (meta) | References Core, Annotations, and the Analyzers and Generators as analyzers, with `buildTransitive` props (`AdornScope`, `AdornAnalysisLevel`) | n/a |
| `Adorn.Schema` | Runtime projections (tool schema, JSON Schema, docs) for contracts built at run time | `net10.0` |
| `Adorn.Tools` | G6 runtime half: MCP and M.E.AI adapters (optional peers) | `net10.0` |
| `Adorn.Testing` | Descriptor-to-CsCheck generators, oracle, premise counts, determinism oracle | `net10.0` |
| `Adorn.OpenTelemetry` | `ObservationSink` over `ActivitySource` and `Meter` | `net10.0` |

**Target frameworks.** .NET 8 and .NET 9 both reached end of support on 2026-11-10; .NET 10 is LTS to 2028-11-14
[read: https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core]. The owner's conventions skill still
names `net9.0`, so new KDB work should move to `net10.0`. Recommend `net10.0` only for the runtime packages, unless
the owner names a net8 consumer (Axiform added net8.0 for BAI2, DEC-2500). Roslyn components need netstandard2.0 and
a Roslyn floor that has stable interceptors (SDK 9.0.2xx or later; Axiform pins `Microsoft.CodeAnalysis.CSharp`
4.14.0).

**Naming.** `Adorn.*` on NuGet was not checked for availability, and the owner's internal prefix is `KDB.*` (open
question 8).

### Phased plan with acceptance criteria

| Phase | Acceptance (each checked by a named test or measurement) |
| --- | --- |
| 0 Spec | (a) `spec/descriptor-1.md` lists all 38 identities with params schema, domain and predicate; (b) `descriptors.json`, `projections.json`, `implication.json`, `diff.json` exist and the TS suite passes them; (c) a canonical-JSON rule is chosen by DEC, and TS `ToJSON` output equals the canonical bytes for every vector descriptor; (d) the `adorn.contract/1` snapshot spec is written; (e) a mutation of three rules (code-point length, exclusive bound, exact `Fields`) each fails a vector |
| 1 Core | Copies of all adorn vector files at recorded SHAs; 100% of verdict, relation, string and descriptor cases agree on the dynamic path and the fluent path; descriptor JSON round-trips byte for byte on every case; facts unchanged under disclosure `all` (DEC-111's check) |
| 2 Roslyn wedge | (a) For a 20-method sample, G1's emitted descriptor JSON equals the TS `toJSON()` of the equivalent contract byte for byte (cross-language test reading a TS-written fixture); (b) every ADN rule in scope has positive and negative tests (Microsoft.CodeAnalysis.Testing) and its code fix has a test; (c) G2 wrappers pass the verdict vectors compiled in-memory per case; (d) analyzer plus generator add under 10% to the build time of a 500-member synthetic project, measured; (e) zero diagnostics on generated code |
| Gate | Dogfood on one owner MCP server, chosen by the owner, in its own lane: the tool schema served equals the schema G5 emitted, an out-of-range tool call is refused before the body, and the owner judges the paradigm acceptable. Failure ends the build at the Phase 3 tool adapter (see "What would change the answer") |
| 3 Projections and tools | Projection vectors pass; an MCP tool built with G6 refuses `{days: 99}` and an extra key, and its `inputSchema` equals adorn TS's `toolSchemaForMethod` output for the same contract; OpenAI-strict refusals match TS |
| 4 Diff | Diff vectors pass; a baseline written by TS `contractSnapshot` is read by ADN0015 and vice versa; the reviewer repros from DEC-113 and DEC-115 are reproduced as .NET tests and give the TS verdicts |
| 5 Testing and telemetry | Generated CsCheck inputs are accepted by the enforced wrapper (soundness, DEC-031); a vacuous `Implies` premise is reported (C2); the OTel sink emits no argument values by default |

### The first three lanes to launch (after adorn 0.4.0 ships)

1. **DOTNET-SPEC** (adorn repo, Phase 0). Goal: the seven spec items of section d, with the TS suite passing them.
   Inputs: DEC-010, DEC-101/102, DEC-111 to DEC-116 and the slot-design DECs; `src/Contracts/*`;
   `src/Core/implication.ts`; `src/Projections/schema.ts`. Output: `spec/` and `test/vectors/*`, and a DEC choosing
   canonical JSON. No .NET code.
2. **DOTNET-CORE-SKELETON** (new `adorn-dotnet` repo, the start of Phase 1, which can begin before lane 1 ends).
   Goal: `Adorn.Core` with the descriptor model, the identities the existing vectors use (not counted in this lane), rehydration, the verdict
   engine and `Verify.CheckCall`, passing today's `verdict.json` and `relations.json` copied by SHA. Output: a vector
   report and the list of spec questions found, fed to lane 1.
3. **DOTNET-ROSLYN-SPIKE** (adorn-dotnet, the risk-reduction half of Phase 2). Goal: settle the three feasibility
   questions by building them:
   - G2 partial wrappers for six attributes (`Min`, `Max`, `Between`, `MinLength`, `NotEmpty`, `OneOf`) plus
     `[Requires(nameof, Op, nameof)]`.
   - G1 JSON equal to TS bytes for those.
   - ADN0001, 0002, 0004, 0008 and 0021 with code fixes.
   - The build-time overhead measurement on a synthetic 500-member project.

   Input: Axiform's `Axiform.Check.Generators` (project shape, test harness) as reference, read-only.

---

## What would change the answer

- **To DON'T BUILD:**
  - The gate fails: the owner finds the G2 paradigm unacceptable in a real MCP server, or the build-time overhead
    exceeds budget with no fix.
  - Or Microsoft ships enforcement of the advertised schema in M.E.AI or the MCP SDK, which closes the wedge. adorn's
    remaining .NET value (diff, analyzers) would then be a smaller product, and "BUILD LATER" for just the
    diff/analyzer part becomes the right call.
- **To BUILD LATER:** adorn's TS semantics are still moving fast. 0.4.0 has 5+ breaking DECs in one week (DEC-114 to
  DEC-116, the slot design). If Phase 0 shows the catalogue is not yet stable enough to spec, wait for one quiet minor
  release.
- **To a bigger BUILD:** Axiform decides to put Adorn.Core under its band layer, or an external .NET user appears.

---

## Open questions for the owner

1. **Scope.** Is the wedge right (boundaries, tools, Roslyn checks, diff), with stateful `@EnabledWhen`/sequences,
   the sensitive-flow detector and the CLI left out until there is a need?
2. **Strictness default.** `AdornScope=Contracted` (types that opt in) or `PublicSurface` (every public member must be
   contracted) as the default?
3. **Authoring paradigm.** Is "public partial declaration plus contract, private `...Core` body" acceptable as the
   primary form, with DI decorators and interceptors as fallbacks?
4. **Relations syntax.** Structured attributes only (`[Requires(nameof(a), Op.Lt, nameof(b))]`), or also a small
   expression grammar in a string (`[Requires("range.Start <= range.End")]`) that the analyzer parses into relation
   JSON at build time? The grammar is a defined language, not a heuristic, but it is source text.
5. **DataAnnotations.** Read `[Range]`/`[MinLength]`/`[Required]` as descriptor sources, or only offer a migration
   (ADN0023)? Reading them keeps M.E.AI and MCP schemas consistent for free. Migrating keeps one spelling.
6. **Frameworks.** `net10.0` only, or also `net8.0` (now out of support) for BAI2-style consumers?
7. **Spec home.** `adorn/spec` (recommended) or a separate `adorn-spec` repo?
8. **Names and distribution.** Public NuGet `Adorn.*` (availability not checked) or internal `KDB.Adorn.*`?
9. **Canonical JSON.** Adopt RFC 8785 for descriptor identity in both languages? This changes TS's `JSON.stringify`
   key at src/Core/implication.ts:219, a TS-side change.
10. **Message words.** Free per language (recommended, DEC-111), or pinned?
11. **Axiform.** Should the orchestrator tell Axiform's session that a .NET adorn is planned (its milestone leaves the
    door open, dotnet-first-milestone.md:279), or wait until Phase 1 passes?

---

## Verification notes

**Read:**
- adorn: README.md; DECISIONS.md:108-147, 344-373, 1741-1871; docs/research/axiform-handoff-evaluation.md (whole);
  docs/research/slot-design.md:1-45; docs/TESTING-EXTENSIONS.md:1-30; test/vectors/PROVENANCE.md and the
  structure of verdict.json and relations.json; src/Core/implication.ts:205-220.
- Line and identity counts were measured with PowerShell.
- Axiform: docs/design/dotnet-first-milestone.md:1-108 and 274-283; DECISIONS.md:32616-32740 (DEC-2494 to DEC-2513);
  dotnet/ tree; Directory.Build.props; Directory.Packages.props; Axiform.Check.Generators.csproj;
  BannedSymbols.Axiform.txt; the headers of DeterminismAnalyzer.cs, ContractGenerator.cs, Descriptors.cs,
  Bands/BandCheck.cs and Bands/PortDescriptors.cs; the diagnostic ID listings. prod-divergence-milestone.md was not
  opened directly; its decisions were read through DEC-2494 to DEC-2509.

**Web, read:**
- Roslyn interceptors spec.
- C# version history (interceptors in C# 12 as a preview).
- Code Contracts page.
- JsonSchemaExporter page.
- M.E.AI `AIJsonUtilities.Schema.Create.cs` and `AIFunctionFactory.cs` (the latter read to character 100000 of
  148839).
- MCP C# SDK `McpServerToolAttribute` page.
- Metalama contracts page.
- PublicApiAnalyzers help.
- .NET support policy.

**Web, not read:**
- The ASP.NET Core 10 validation details come from search summaries only.
- The Roslyn incremental-generators cookbook returned HTTP 503, so the generator guidance in section c is from
  knowledge.

**Not done:** no throwaway analyzer or generator was built. Axiform's code already shows interceptors, generated DI
decorators, AdditionalFiles-driven generators and banned-API enforcement working on this machine's SDKs. G2's
partial-method pattern is standard C# 9. The remaining open feasibility question, analyzer overhead, needs a realistic
project, so it is lane 3's job rather than this lane's.
