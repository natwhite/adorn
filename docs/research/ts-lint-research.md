# Build-time contract compliance for adorn (TypeScript): mechanism, rule catalogue, build plan

Lane TS-LINT-RESEARCH, 2026-11-28, against master `27ddd7e` (DEC-121 merged; DEC-117 on lane branch `84f3981`;
DEC-118/119 in flight in the SLOTS and TYPED-PARAMS worktrees, treated as decided). Read-only on every repo.
Throwaway prototype: `scratchpad/ts-lint-proto/` (`plugin.cjs`, `run.cjs`, `fixtures/`), run against adorn with an
inline config through the ESLint Node API. Nothing was installed into adorn.

> **Status (2026-11-29).** P1 is built as `adorn/eslint` (DEC-132), with the diagnostic codes of P0 item 3 (DEC-131),
> opt-out reasons (DEC-133) and the CI dogfood (DEC-134). P0 item 1, the typed `contract()` overload (Mechanism 0), is
> out of scope there by owner decision T2 and follows in its own lane after the parameter-names work merges; P0 item 2,
> P2-P4 remain as planned below.

Labels: **[verified]** = read or ran it; **[doc]** = from a cited public page; **[inferred]** = my reasoning.

---

## Summary and recommendation

**Verdict: yes, build it, with a typed typescript-eslint plugin as the primary mechanism.** Two cheaper
mechanisms go with it, and one CLI covers what a linter cannot see. The .NET study's "heavy analyzers + forced
contract-biased paradigm" carries over, with one TS-specific difference. In .NET the analyzer *is* the compiler.
In TS, `tsc` has no supported plugin hook. The TS equivalent of a Roslyn analyzer is therefore a typed ESLint rule,
which gets the full `ts.Program` and type checker and fails CI on `eslint --max-warnings 0`.

1. **Mechanism 0, the type system itself (core change, S).** Give `contract()` a typed overload that maps each
   slot's phantom `__out` type (DEC-059, `src/Core/Descriptor.ts:257`) onto the function's parameters. **[verified]**
   With it, `tsc` alone refuses a descriptor/parameter type mismatch, a function with more parameters than slots, a
   descriptor weaker than the parameter type, and an optional slot handed to a required parameter
   (`fixtures/typed-contract.ts`: four `@ts-expect-error` cases, `tsc --strict` exit 0). Today the signature is
   `<F>(spec: ContractSpec, fn: F): F` (`src/Functional/contract.ts:736`), which relates neither. This works for
   every toolchain, Biome and oxlint users included, and needs no linter.
2. **Primary: `adorn/eslint`, a typed typescript-eslint v8 plugin (flat config, ESLint 9).** It covers the decorator
   path, which types cannot reach (a legacy parameter decorator never sees the parameter's type). It also covers the
   syntax rules (clause order, slot shape, opt-out reasons) and everything that reads the checker. Rules read
   adorn's **declared types** (the phantom `__out`, the `AdornParameterDecoratorFn`/`AdornFieldDecoratorFn` aliases)
   and, where needed, call adorn's real descriptor factories on literal arguments. They never re-implement a
   descriptor's meaning (DEC-006/010).
3. **`adorn check` grows two CI gates for what needs the loaded project.** `adorn check --load <entries>` turns
   install-time diagnostics and declaration refusals into a non-zero exit. `adorn diff` gates a stored
   `adorn.contract/1` baseline (DEC-113): a breaking change without a version bump fails CI. The same CLI runs the
   static rule cores without ESLint, for Biome and oxlint users. This is the DEC-028 "same core, different wrapper"
   pattern that `tools/sensitive-flow` already uses (`tools/sensitive-flow/rule.ts`, `src/cli/check.ts`).

**Rejected:** a `tsc` transformer or ts-patch (DEC-007 chose runtime registry over a transformer, DEC-013 caps TS at
6.x, and the native TS 7 compiler has no JS plugin API) and a language-service plugin (editor-only by design).

**The highest-value finding from the prototype [verified]:** the lint's unique contribution is the **source facts
the runtime cannot hold as data**:
- TS types;
- `?` optional parameters;
- default initialisers;
- rest parameters;
- clause decorator order;
- the parameter list past `Function.length`.

DEC-119's own installer comment says a defaulted or rest parameter that no decorator names "is invisible as data"
and is only an advisory name-parse diagnostic (TYPED-PARAMS worktree, `assertEveryParameterTyped`). A typed lint
reads the compiler's AST, not a source-text heuristic, so it closes exactly the gap the owner refused to close with
a heuristic in the runtime.

**Dogfood (prototype, 10 rules, 185 files, about 14 s on one `ts.Program`) [verified]:**
- adorn's non-test library source has **0** findings, because it is not a contract consumer.
- Every finding is in tests, examples or add-on tests. Most are deliberate (tests pinning a refusal) or will be
  migrated by the in-flight DEC-118/119 lanes: 84 `null` slots and 103 untyped parameters.

---

## a. Mechanism options

| Mechanism | Fails CI? | Editor | Type info | Perf | Maintenance / compat | Verdict |
|---|---|---|---|---|---|---|
| **Typed `contract()` signature (types only)** | Yes, via `tsc` | Yes, natively | Full | Free (part of typecheck) | Lives in adorn's own `.d.ts`. Every toolchain that typechecks sees it, Biome/oxlint included | **Adopt (Mechanism 0)**. Covers the functional path only |
| **typescript-eslint typed plugin** | Yes (`eslint --max-warnings 0`) | Yes (ESLint extension) | Full `ts.Program` + checker via `ESLintUtils.getParserServices` **[doc]** | "lint times should be roughly the same as your build times" **[doc]**; prototype: 185 files in about 14 s, including program build **[verified]** | `ESLintUtils.RuleCreator`, `@typescript-eslint/rule-tester` **[doc]**; flat config takes a plugin object, so no naming convention is forced **[inferred]** | **Primary** |
| TS language-service plugin | No: "not loaded by `tsc`", "for changing the editing experience only" **[doc]** | Yes | Full | n/a | Duplicates the ESLint editor experience | **Reject** |
| `tsc` transformer / ts-patch | Only if every build uses the patched compiler | No | Full | Build-time | Patches `tsc` internals. Locks users to one build tool (DEC-007's differentiator against typia). DEC-013: TS 7's npm package ships no JS compiler API **[verified, DECISIONS.md:387]**, so it dies at the 7.x move | **Reject** |
| Standalone `adorn check` (compiler API) | Yes (exit code) | No | Full | Same as `tsc` | Already exists for sensitive-flow (`src/cli/check.ts`). Rule cores take a `ts.Program`, so they can run here and in ESLint | **Adopt as the non-ESLint runner** |
| `adorn check --load` (runtime registry) | Yes | No | Registry data | Loads user modules (side effects, DEC-007) | Needs **structured diagnostic codes**: today `reportDiagnostic(message: string)` is free text (`src/Core/diagnostics.ts:15,53`) | **Adopt**, after adding codes |
| `adorn diff` contract gate | Yes | No | Snapshots (`adorn.contract/1`) | Cheap | The CI recipe is already a hand-written script (`docs/contract-diff.md:15-48`); the CLI packages it | **Adopt** |

**Biome and oxlint users [doc]:**
- Biome GritQL plugins have no semantic model.
- Biome JS plugins are a "Developer Preview" with a semantic model but no type checker.
- oxlint JS plugins (alpha, ESLint-v9 API) list "Lint rules that rely on TypeScript type-awareness" as unsupported.

So for them, the type-aware rules run through Mechanism 0 (`tsc`) and `adorn check` (same cores). The syntax-only
rules could additionally load as oxlint JS plugins unchanged, since the API is ESLint-compatible. That is not built
and not verified.

---

## b. Rule catalogue

**ID scheme.** IDs are shared with the .NET catalogue (`dotnet-port-research.md` §c, ADN0001-ADN0024, ADN0099).
- Same number, same meaning, where both languages can hold the rule.
- TS-only rules take **ADN05xx** (proposed; the owner may prefer another range).
- Each ESLint rule has a kebab name, carries `meta.docs.adornId`, and prefixes its message with `[ADNxxxx]`, so a
  team running both stacks greps one ID.

**Columns.**
- **Sev** is the severity under `adorn/strict`.
- **How:** S = syntax, T = type checker, D = evaluates adorn descriptor factories on literals, L = needs the loaded
  project (CLI).
- **Proto** gives the prototype count over adorn master (src, test, examples, addons).

| ID | Rule | Sev | Detects | How | Fix | FP risk | Proto |
|---|---|---|---|---|---|---|---|
| ADN0001 | `typed-parameters` | error | A parameter of an installed method (in a `@Contract()` class or under `@Validate()`, with any contract) with no type-bearing decorator (DEC-119). Also rest parameters | T: decorator expression type alias is `AdornParameterDecoratorFn` (`ParameterDecoratorFactory.ts:108`), so markers (`@Optional`, `@Default`, `@Sensitive`, `@Describe`) are excluded by their own declared type | Suggestion: insert the bare type implied by the TS type (`@Defined()` for object/unknown) | Low. Mirrors a runtime refusal | 104 (103 untyped + 1 rest); all in tests/examples |
| ADN0002 | `no-unsatisfiable-stack` | error | A stack that can never pass (`Between` reversed, container + enum/const, empty `OneOf`) | D: call adorn's factories on literal arguments and the existing `unsatisfiable.ts` check. The installer already emits this at runtime (`ContractInstaller.ts:409`) | None | Low | not prototyped |
| ADN0004 | `descriptor-matches-type` | error (disjoint) / warn (weaker) | Descriptor `__out` vs the parameter's TS type: disjoint (`@GreaterThan(0) s: string`, the case `docs/decorators.md:60` says "a build-time linter … is a plausible future") or weaker than the type (`number` vs `5 | 10`) | T: functional path reads the slot's `__out` directly. Decorator path needs a phantom `Out` on the decorator's own type (P0) | None | Disjoint: low. Weaker: medium (see note 1) | 22, all `weaker`, decorator path |
| ADN0005 | `relation-in-signature` | error | `Arg(i)` past the signature (DEC-115: `params.length` for `contract()`, the method's parameters for decorators; skipped under `extraArgs: 'allow'`) or `Arg(i, 'field')` naming no property of the parameter's type | S + T (`getProperty` along the path) | Suggestion: nearest property name | Low | 7 past (tests), 0 path |
| ADN0006 | `relation-comparable` | error | A relation comparing references of incomparable TS types (`LessThan(Arg(0), Arg(1))` over `string`/`number`) | T | None | Low | not prototyped |
| ADN0007 | `ensures-capture` | warn | An `@Ensures` closure or relation reading an argument's members when the body mutates that argument (or the type is mutable), without `capture` (DEC-092) | T + S (assignments to `param.x` in the body) | Suggestion: add `capture: (...a) => a` | Medium | not prototyped |
| ADN0008 | `optional-matches-ts` | error (`?` unmarked) / warn (others) | `b?: T` with a type-bearing decorator and no `@Optional()`: adorn refuses the omission TS allows. `@Optional()` on a TS-required parameter. A required parameter after an optional one (DEC-118 decorator path). `T \| null` without `@Nullable` | S + T | Fix: add `@Optional()` | `@Optional()` on a TS-required parameter: medium (a common tool-method style, note 2) | 28: 20 marked-but-required, 6 default without `@Default`, 2 required-after-optional |
| ADN0009 | `default-satisfies-contract` / `slot-order` | error | A literal default that fails its own descriptor (`@Between(1,7) days = 0`). A required slot after an optional one, on both paths | D for the default (run the real predicate on the literal), S for order | None | Low | order counted under ADN0008 and ADN0502 |
| ADN0010 | `shape-fields-typed` | error | A class passed to `Shape`/`@Shape`/`Enforce.shape` with an instance field with no field decorator (exact by default, DEC-116), including fields reached through `extends` | T: resolve the class symbol and read each property's decorators, type alias `AdornFieldDecoratorFn` (`FieldDecoratorFactory.ts:167`) | Suggestion: insert a bare-type field decorator from the TS type | Low | 3 (all deliberate in `shape-exact.test.ts`) |
| ADN0012 | `deterministic-body` | error inside scope | `Date.now`, `new Date()`, `Math.random`, `crypto.randomUUID`, `performance.now`, module-level mutable state in a member marked pure, or in any member fuzzed with `determinism: true` (DEC-109) | S + T (symbol resolves to the global). "Fuzzed with determinism" is cross-file, so the static form needs an explicit marker or config list | Suggestion: inject a clock | Medium | not prototyped |
| ADN0014 | `no-variadic-callback` | error | A `contract()` function or contracted method passed where the caller supplies extra arguments (`arr.map(fn)`), which DEC-115 refuses at runtime under the default | T: the callee parameter's call signature has more parameters than the slots | Suggestion: wrap `x => fn(x)` | Low | not prototyped |
| ADN0015-17 | `adorn diff` gate | error (CI) | Breaking change against the stored baseline; members missing from or extra to the baseline | L (CLI over `contractSnapshot`/`contractDiff`) | Write the "unshipped" baseline | Low (witness-backed) | n/a |
| ADN0018 | `override-keeps-contract` | warn | An override whose parameter decorators differ from the base (DEC-021/022 union semantics make the base's still apply, so the override's text misleads) | T (base member's declaration) | None | Medium | not prototyped |
| ADN0019 | `prefer-descriptor` | warn (strict) | `CreateSimpleDecorator` or closure `@Requires`/`@Ensures`/`requires`/`ensures`: enforced but invisible to docs, schema, diff and fuzz | S | None | n/a (style) | 97 closure clauses |
| ADN0020 | `tool-described` | warn | `@Tool` method parameter without `@Describe` | S | Insert `@Describe('')` | Low | not prototyped |
| ADN0021 | `no-body-guard` | info (strict: warn) | A body guard duplicating or contradicting a contract (`if (x < 0) throw`, `typeof x !== 'number'`) | S + T | Convert to decorator (suggestion) | Medium | not prototyped |
| ADN0022 | `defined-is-last-resort` | warn | `@Defined()` / `Contracts.defined()` on a parameter whose TS type is a primitive adorn can state | T | Suggestion: `@Str()`-equivalent descriptor | Low | n/a until DEC-117/119 merge |
| ADN0024 | `tool-strict-compatible` | error | A `@Tool` method or `toolSchemaFrom` call with `{provider: 'openai', strict: true}` and an optional non-nullable parameter (the throw moved to build time) | S + T | Wrap in `Nullable` | Low | not prototyped |
| ADN0099 | `justify-opt-out` | error | `extra: 'allow'`, `extraArgs: 'allow'`, `trust: 'assert'` on a boundary, `disableGuardEnforcement`, or an `eslint-disable` of an adorn rule, without `// adorn-allow: <reason>` (or `-- reason`) | S | None | Low | 50 (44 with no comment, 6 with a comment but no marker) |
| ADN0501 | `clause-below-validate` | error | `@Requires`/`@Ensures`/`@Returns`/`@EnabledWhen` above `@Validate()`: it records after the install, so it is not enforced (`ContractInstaller.ts:226`; FINAL-REVIEW-A F2b) | S | Fix: move the decorator below `@Validate()` | None | 2 (both deliberate pins) |
| ADN0502 | `contract-spec-shape` | error | `contract()`/`contract.checked()` slots that are `null`, a hole, `undefined`, a closure, or a bare array (DEC-118). The function declares more parameters than slots (DEC-115), or fewer. A TS-optional or defaulted parameter on a required slot (the default never applies) | S (+T for non-literal `fn`) | Suggestion: `null` becomes `Contracts.defined()` or `{descriptor: Contracts.defined(), optional: true}` | Low | 99: 84 null, 7 short, 6 long, 2 optional mismatch |
| ADN0503 | `installer-present` | error | Adorn parameter, field or clause decorators on a class with no `@Contract()` and a method with no `@Validate()` (today a dev-mode runtime warning, `docs/decorators.md`) | S | Fix: add `@Contract()` | Low; a test fixture that deliberately omits it needs a disable | not prototyped |
| ADN0504 | `sensitive-by-name` | warn | A contracted parameter named like a secret (`password`, `token`, `apiKey`, `ssn`, ...) without `@Sensitive()` | S | Fix: add `@Sensitive()` | Medium (name heuristic, advisory only) | 1 |
| ADN0505 | `no-sensitive-to-adorn-sink` | error | Already built (DEC-028, `tools/sensitive-flow/rule.ts`); register it in the plugin | T | none (permanent, DEC-028) | Low | existing tests |
| ADN0506 | `contract-coverage` | error in `boundary` | An exported function, or a public method of an exported class, in configured boundary globs, with no contract | S + T | None | Config-dependent | not prototyped |

**Note 1.** All 22 `weaker` findings are on the decorator path. They are an artefact of the prototype, not adorn
imprecision. The prototype reads the descriptor *inside* the decorator factory (`const OneOf = (values) =>
constraintDecorator(Enums.OneOf(values))`), where the generic has been erased to `JsonValue`/`unknown`.
`Enums.OneOf` itself is generic (`src/Contracts/enum.ts:158`), so the functional path keeps the literal types
**[verified for OneOf; inferred for ArrayOf/Dictionary]**. The root fix is P0: constraint decorators return a
type that carries `Out` (for example `AdornParameterDecoratorFn & {readonly __out?: (v: never) => Out}`), so the
rule reads it the way the functional path does and no table of decorator meanings ever exists.

**Note 2.** `@Optional() @GreaterThanEqual(1) days: number` (20 hits, mostly `test/optional.test.ts` and tool-schema
tests) is a real disagreement: no typed TS caller can omit the argument. It is also a common style for LLM-tool
methods, where the caller is a model. So it is a warn in `strict` and off in `recommended`.

**Which rules need adorn's runtime metadata, and how a rule reads it statically:**
- **Decorator call expressions are syntax.** Their meaning comes from the **declared type** of the decorator
  expression (type-bearing vs marker), resolved through the checker.
- **Descriptor arguments are calls to known factories.** The checker gives their `__out`.
- **Only ADN0002 and ADN0009 need descriptor values.** They call adorn's own factory, loaded from the *linted
  project's* `adorn`, on literal arguments only.
- **Registry-level facts need the CLI with the project loaded.** Cross-file inheritance and the installed signature
  are examples.

---

## c. Static vs runtime

- **Syntax alone:**
  - ADN0501 clause order;
  - ADN0502 slot shape and counts;
  - ADN0099 opt-out reasons;
  - required-after-optional;
  - `Arg(i)` index;
  - ADN0503 installer presence;
  - closure-clause detection.
- **Syntax + types:**
  - ADN0001 (type-bearing by declared alias);
  - ADN0004 (the `__out` phantom against the parameter type, `checker.isTypeAssignableTo`, public in TS 6
    `typescript.d.ts:6343` **[verified]**);
  - ADN0005 paths;
  - ADN0006;
  - ADN0008;
  - ADN0010;
  - ADN0014;
  - ADN0024.

  Each reads adorn's declared types: the contract stays data, and the rule adds no semantics.
- **Evaluating descriptor factories (ADN0002, ADN0009, and validating literal bounds such as `Between(10, 1)`, which
  throws at construction).**
  - **Safe** when the rule imports **adorn only** (its core is `{tslib}`-only and side-effect-free: DEC-044, the
    isolation tests) and only when every argument is a literal. The rule then runs the real predicate and
    `unsatisfiable` check, so there is no re-implementation.
  - **Never** import or `require` user modules from ESLint: side effects, editor latency, ESLint's per-file model,
    no cache invalidation **[inferred]**.
  - **Version:** resolve `adorn` from the linted file's project (`createRequire(file)`), so the rule evaluates with
    the vocabulary the code will run with. Fall back to "unknown, no report" if it cannot resolve.
- **Loaded-project CLI (DEC-007 "load then project").**
  - `adorn check --load` collects install diagnostics and declaration refusals with **codes**.
  - `adorn diff` covers ADN0015-17: snapshots come from what was installed (DEC-120), so only a loaded project can
    produce them faithfully.
  - Also here: cross-module `installContracts`, and composition hazards over the concern band (DEC-043).

---

## d. Presets and opt-outs ("contract-biased opinionated paradigms")

- **`adorn.configs.recommended`.** The rules where the code is wrong whatever your style, mostly a runtime refusal
  or a silent non-enforcement moved to build time:
  - ADN0001, 0002, 0004 (disjoint), 0005, 0006, 0009, 0010, 0014, 0024;
  - ADN0501, 0502, 0503, 0505;
  - ADN0008 (`?`-unmarked only);
  - ADN0099 as warn.
- **`adorn.configs.strict`.** Recommended, plus the paradigm:
  - ADN0004 weaker (after P0);
  - ADN0008 all;
  - ADN0007;
  - ADN0012 for marked members;
  - ADN0019 (prefer descriptors and relations over closures);
  - ADN0020, ADN0021, ADN0022;
  - ADN0099 error;
  - ADN0504 warn.

  `strict` is what adorn's examples and docs should pass.
- **`adorn.configs.boundary(globs)`.** Strict, plus ADN0506 contract coverage on the given globs (API handlers, tool
  modules), with ADN0012 and ADN0007 as errors there. This is the TS twin of .NET's `AdornScope=PublicSurface`.
- **Opt-outs.**
  - **In data first:** the existing `{extra: 'allow'}` / `extraArgs: 'allow'` / `trust` / `disableGuardEnforcement`
    must carry `// adorn-allow: <reason>` (ADN0099).
  - **For a lint finding:** `// eslint-disable-next-line adorn/<rule> -- <reason>`. ESLint supports the `--`
    description **[doc]**. Requiring a description needs an extra rule (for example eslint-comments
    `require-description` **[inferred, not fetched]**) or ADN0099 checking adorn-rule disables. Pair it with
    `linterOptions.reportUnusedDisableDirectives: 'error'` **[doc]**.
- **Versioned levels.** As in .NET's `AdornAnalysisLevel`: a new rule ships as warn in one minor and error in the
  next, through config names (`recommended-0.5`).

---

## e. Shared with .NET (same ID, same meaning)

| Rule | Status |
|---|---|
| ADN0001 untyped parameter | Shared |
| ADN0002 unsatisfiable stack | Shared (same port of `unsatisfiable.ts`) |
| ADN0004 descriptor does not fit the type | Shared |
| ADN0005 relation reference exists | Shared |
| ADN0006 comparable relation operands | Shared |
| ADN0007 post-state read without capture | Shared |
| ADN0008 nullability/optionality vs the language's | Shared |
| ADN0009 default violates contract / required after optional | Shared |
| ADN0010 boundary object not exact | Shared |
| ADN0012 nondeterminism | Shared |
| ADN0014 guard bypassed by how it is called | Shared |
| ADN0015-0017 baseline diff | Shared, with **one baseline format `adorn.contract/1`**, so a TS-written snapshot is readable by the .NET gate and the reverse |
| ADN0018 override diverges | Shared |
| ADN0019 non-data constraint | Shared |
| ADN0020 tool description | Shared |
| ADN0021 body guard duplicates contract | Shared |
| ADN0022 untyped/top type where a real type exists | Shared |
| ADN0024 strict tool schema | Shared |
| ADN0099 opt-out without reason | Shared |
| ADN0003 redundant bound vs `uint`/`byte` | .NET-only, no TS analogue |
| ADN0011 STJ unmapped members | .NET-only |
| ADN0013 `...Core` body reachable | .NET-only (generator-specific) |
| ADN0023 DataAnnotations | .NET-only |
| ADN0501-0506 | TS-only: decorator order, slot literals, `@Contract()` presence, sensitive names, the sensitive-flow rule, coverage |

---

## f. Build plan

**Package placement: `adorn/eslint` subpath, source in `addons/eslint/`.**
- DEC-041/044 ask for a small core and opt-in add-ons, with heavy deps as optional peers and an isolation test.
  `@typescript-eslint/utils`, `eslint` and `typescript` become optional peers, exactly as `fast-check` is for
  `adorn/test` (DEC-073).
- A subpath keeps rules and vocabulary at **one version**. That matters because the rules read adorn's declared
  types, and the D-rules call its factories.
- Flat config does not need an `eslint-plugin-*` package name: `import adorn from 'adorn/eslint'; export default
  [adorn.configs.strict]`.
- The rule cores take a `ts.Program` (the sensitive-flow pattern), so `adorn check` imports the same cores, built to
  `dist/` as the detector is (DEC-028 amendment).
- Alternative if the owner prefers ecosystem discoverability: a separate `eslint-plugin-adorn` package with an exact
  peer range on `adorn`.

**Phases.**

| Phase | Content | Acceptance | Effort |
|---|---|---|---|
| P0 core prep | 1. Typed `contract()`/`contract.checked()` overload mapping slot `__out` to parameters (Mechanism 0). 2. Constraint and field decorators return types carrying `Out`, plus a nominal type-bearing brand. 3. Structured codes on `reportDiagnostic` (`{code: 'ADN0002', message}`) | A `@ts-expect-error` type test file with the four verified cases plus slots after DEC-118; surface pins unchanged (types only); runtime unchanged | S |
| P1 plugin + recommended | `addons/eslint` skeleton; ADN0001, 0005, 0010, 0099, 0501, 0502, 0503; register ADN0505; isolation test; `@typescript-eslint/rule-tester` typed tests with `projectService.allowDefaultProject` **[doc]**, valid and invalid per message, each failing with the check reverted | Zero findings on `examples/` after DEC-118/119 migrate; lint over adorn `test/` within 2x `tsc --noEmit` | M |
| P2 type and value rules | ADN0004 (both paths, via the P0 types), 0006, 0008, 0009, 0002 (factory evaluation on literals, resolved from the linted project), 0014, 0024 | The fixture cases in `scratchpad/ts-lint-proto/fixtures/cases.ts` plus slot cases; no decorator-path `weaker` false positives on adorn's tests | M |
| P3 CLI gates | `adorn check` runs the static cores without ESLint; `adorn check --load` fails on coded diagnostics; `adorn diff <baseline-dir>` with shipped and unshipped files (ADN0015-17) | Exit codes tested; a CI recipe in `docs/contract-diff.md`; a baseline read by the .NET gate once it exists | M |
| P4 paradigm | `strict` and `boundary` presets, ADN0007, 0012, 0018-0022, 0504, 0506; versioned preset names; website docs (reference data `module: 'adorn/eslint'`) | adorn's own `examples/` pass `strict`; site `check` green | M |

**First three lanes** (after 0.4.0 ships, so DEC-117-120 semantics are fixed):
1. **LINT-CORE-PREP:** P0. It unblocks P2 and gives Mechanism 0 to every user immediately.
2. **LINT-PLUGIN-P1:** the syntax-only and alias-based rules need nothing from P0, so this lane runs in parallel.
3. **CONTRACT-GATE-CLI:** P3's `adorn diff` + `--load`, independent of both.

**Dogfooding.** Counts are from the prototype on master `27ddd7e`; production library code had 0 findings.

| Rule | src (`*.test.ts`) | test | examples | addons | Note |
|---|---:|---:|---:|---:|---|
| ADN0001 typed-parameters | 13 | 84 | 2 | 5 | DEC-119 makes these install-time TypeErrors; the TYPED-PARAMS lane migrates them |
| ADN0502 contract-spec-shape | 0 | 87 | 1 | 11 | 84 null slots, matching slot-design C.4 |
| ADN0019 closure clauses | 4 | 64 | 4 | 25 | style; strict-only |
| ADN0099 justify-opt-out | 1 | 47 | 0 | 2 | No `adorn-allow:` convention exists yet |
| ADN0008 optional-matches-ts | 0 | 26 | 0 | 2 | See note 2 |
| ADN0004 descriptor-matches-type | 4 | 17 | 1 | 0 | All prototype artefacts (note 1) |
| ADN0005 relation-in-signature | 0 | 7 | 0 | 0 | Tests exercising refusals |
| ADN0010 shape-fields-typed | 0 | 3 | 0 | 0 | Deliberate |
| ADN0501 clause-below-validate | 0 | 2 | 0 | 0 | Deliberate pins (`postconditions.integration.test.ts:243`, `returns-enforcement.test.ts:256`) |
| ADN0504 sensitive-by-name | 1 | 0 | 0 | 0 | `telemetry.test.ts:71` |

`examples/` (which teaches style) would fail ADN0001 twice (`08-redaction.ts:17`), ADN0502 once
(`04-functional-contract.ts:22`) and ADN0004 once (an artefact). Tests that pin a refusal need a file-level
disable, or the typed lint config should cover `examples/` only. adorn's own `eslint.config.mjs` is non-typed
by design (`eslint.config.mjs:11`, GAP-5), so a typed block for `examples/**` alone is the cheap first dogfood.

---

## Open questions for the owner

1. **Placement:** `adorn/eslint` subpath (one version, DEC-073 precedent) or a separate `eslint-plugin-adorn`?
2. **Mechanism 0** tightens `contract()`'s public types. Code whose function disagrees with its slots stops
   compiling. Pre-1.0 that is fine; ship it in 0.5.0?
3. **ID range:** TS-only rules as ADN05xx, and should the .NET lane reserve it?
4. **`@Optional()` on a TS-required parameter** (tool-method style, 20 hits): warn in strict, or error, or accept?
5. **Opt-out reasons:** comment marker `adorn-allow:` (lint-only), or a `reason` carried in data? The latter
   conflicts with DEC-114's one stored spelling per meaning unless the reason is not stored.
6. **`contract-coverage` scope default:** off unless globs are given, or the whole package's exports?
7. **Should adorn's own CI run the typed `strict` config** on `examples/` (and later `test/`), reversing GAP-5's
   non-typed stance for those folders only?

## Verification notes

- **Ran:** prototype rules on a fixture (every expected case fired after one unwrap fix), and over adorn: 185 files,
  about 14 s, `tsconfig.test.json`. Output: `scratchpad/ts-lint-proto/dogfood.json`,
  `dogfood-detail-all.txt`, `dogfood-detail.txt`. The relation rule was corrected mid-run to use `params.length`
  and to honour `extraArgs: 'allow'` (12 to 7 findings).
- **Ran:** `tsc --strict` on `fixtures/typed-contract.ts` (exit 0, four expected errors).
- **Read:** DECISIONS (DEC-006/007/010/023-028/032/041-045/086/089/091/092/109/112-116/121), `slot-design.md`,
  DEC-117 on its lane branch, the TYPED-PARAMS worktree diff for DEC-119, the docs listed in the brief, the CLI and
  detector sources.
- **Not verified:**
  - oxlint loading these rules;
  - eslint-comments `require-description`;
  - ts-patch's current state (the rejection rests on DEC-007/013, not on it);
  - prototype timing in a consumer-size project.
- **Docs:**
  - https://typescript-eslint.io/developers/custom-rules
  - https://typescript-eslint.io/troubleshooting/typed-linting/performance/
  - https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin
  - https://biomejs.dev/linter/plugins/
  - https://oxc.rs/docs/guide/usage/linter/js-plugins
  - https://eslint.org/docs/latest/use/configure/rules
