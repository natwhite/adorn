# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and adorn follows
[Semantic Versioning](https://semver.org/). Pre-1.0, minor releases may include breaking changes.

## [Unreleased]

## [0.6.0] — 2026-12-13

### Added

- **`files.readsRoot: false` and `programs.env`** (DEC-188, DEC-189): a files capability may leave its root unread (it
  resolves and scopes paths without reading the root), and a program may start with an explicit environment instead of
  inheriting the host's.
- **The functional `observe` option carries span `attributes` and exposes the declared effect handles** (DEC-187): an
  observation names the span's attributes and the effect handles the step declared.
- **The function and method fuzzers report every case** (DEC-171, DEC-184, DEC-186): `onCase` on `fuzzMethod` and its
  kin; `plainObjects` makes plain objects on request; `arbitraries` takes a caller's arbitrary per position — so a
  verifier can judge the fuzz again.
- **Re-running a recorded call, and isolation** (DEC-177 to DEC-183): `callAgain` re-runs a world-free step on a
  recorded call's arguments; `freezePlain` and `rawTargetOf` are exported (freeze a plain value as record mode does;
  the function a `contract()` wrapper wraps); the call-recorder seam gains `handIn`/`handOut`; `remoteRun({isolate:
  true})` shares no object between an `effects: []` step and its caller, deciding the hand-over once at settle and
  refusing to let an isolated call write adorn's module state.
- **The out-of-process verifier's record format `/2`** (DEC-168, DEC-170 to DEC-173, DEC-176): what a verifier in
  another process needs to judge a call again — the record freezes a call's plain arguments on entry and its plain
  result before the bands that run after the body, says whether its `contract()` function is an export of the steps'
  module, and carries each fuzz case. The boundary: adorn owns the evaluator and the codec, Hence owns the process and
  the format.
- **The out-of-process verifier's evaluator** (DEC-169, for Hence DEC-469): `adorn/introspection` exports `loadStep`,
  `judgeBands` and `stepsOfModule`, which judge every band of a recorded call again by the band evaluator `contract()`
  runs (`src/Functional/bands.ts`); `adorn/record` exports `createVerifier`, `verifyRecord`, `callsOfRecord` and
  `snapshotDigest`, which read a record and list each way the child's claimed verdicts differ. `decode` takes an
  optional hook for `$bag`.
- **`no-escape-hatch` reports a hatch where it is read** (DEC-152, for Hence REVIEW-41 finding 5): any `constructor`
  property read (called or not, destructured, or as the string `'constructor'`), `Symbol` as a value or with a computed
  member, and `Symbol.for` read without a call on a key the lint reads.
- **Documentation of `contract()` functions** in `adorn/schema` (DEC-151, for Hence DEC-418): `documentFunction(name,
  fnOrSnapshot)` reads a function, or its stored `contractSnapshot`, into the documentation model; `renderFunctionsMarkdown`
  renders it with its optional positions, its closure clauses (named, not readable) and its effects.
- **`lockSettings()`** in `adorn/observe` (DEC-150, for Hence GAP-387 (2)): a trusted bootstrap locks the enforcement
  mode, the violation policy and the other settings for the rest of the process before it loads code it does not trust.
  Each covered setter then throws, the configuration state is frozen and the observation sink pinned.
- **A recorded run whose code is in another process** (DEC-148, for Hence REVIEW-40): `remoteRun` (the child's side: a
  recorder that sends what `contract()` reports, and bags whose uses are asked of the host) and `serveRemote` (the
  host's: performs and records each use, and makes the record incomplete on a message it cannot take);
  `openRecordFile`, `startRecording` and `startReplay`; `setCallRecorder(recorder, {lock: true})`; a bag spec's
  `onlyRoles`. `no-escape-hatch` reports the recorder seam's imports.
- **`DifferentContract`** (DEC-149): each `call` entry carries a digest of its step's `contractSnapshot`, and a replay
  reports a call that ran under another contract. `partlyCompared` lists matches of class instances.
- **`adorn/record`** (DEC-145 to DEC-147, for Hence's Adorn arm): `recordRun` (a trusted bootstrap that pins the
  enforcement mode and policy, records a run and writes `hence.adorn-record/2` after it), `createRecorder`,
  `recordingCapabilities` (records every use of files, clock, randomness, environment and observability; refuses other
  members) and `replay` (answers from the record, matches calls under their parents, reports `ExtraRequest`,
  `MissingRequest`, `DifferentRequest`, `DifferentEffect`, `Order` and `RecordGap`). Values are in the clear: synthetic
  data only.
- **The call recorder seam** (DEC-145): `setCallRecorder`, `getCallRecorder` and `guardProbing` in `adorn/observe`. An
  installed recorder gets each `contract()` call's arguments, every band's verdict, each effects violation and one
  terminal outcome; the frame marks its own probes of a raw bag. The observation sink is unchanged.
- **The frame rule** (DEC-139). `contract({effects: [{world, access, scope}]})` and `@Effects([...])` declare a
  step's effect capabilities ({world, access, scope}, adorn's own effect vocabulary); `capabilities({...})` makes the bag a step
  reaches the world through (files, clock, randomness, environment, network, observability). Each use of a bag
  argument is checked when it happens: a use outside the declared set fails the new `effects` verdict band, blamed on
  the callee, with writes semantics (a write then restore fails; `write` does not give `create`). A use left pending
  when the call settles fails; a refusal the step catches still fails the call. The band runs at every trust level;
  `'warn'` or a suppressing handler lets a use go ahead, logged, and `contract.checked` still fails. `effects: []`
  declares no effects; an absent `effects` states nothing. Root exports 74 to 76.
- **`adorn/effects`** (DEC-139): `nodeCapabilities` (file scopes matched on resolved real paths under a root). No dependency.
- **`effects` in the snapshot and the diff** (DEC-139). `adorn.contract/1` gains an optional `effects` member, read
  strictly; `contractDiff` gains the `'effects'` band (a widened access is `breaking`).
- **Effects vectors** (`test/vectors/effects.json`), run through `contract.checked`, `contract()` and `@Effects`.
- **`adorn/eslint` `configs.effects`** (DEC-140): the static half of the frame rule. Seven rules report, in a file
  that declares a contracted step (`contract()`, `contract.checked()`, `@Effects`, `@Contract`, `@Validate`), what
  the `effects` band cannot see: ambient effect modules and globals (`fs`, `child_process`, `fetch`, `Date.now`,
  `Math.random`, `process.env`, `console`, timers ..., each message naming the capability to use instead; ADN0511),
  escape hatches (`eval`, `Function`, dynamic `import()`, computed `require`, native code, `Symbol.for('adorn.…')`;
  ADN0512), module and static mutable state (ADN0513), the host's locale and time zone (ADN0514), recursion
  (ADN0515), clauses that write (ADN0516) and a step that declares no `effects` (ADN0517). `effectsFiles(globs)` judges
  helper modules with no step of their own. Off in `recommended` and `strict`; no `adorn-allow` opt-out.
- **Seven more worlds in the capability bag** (DEC-143): `rows`, `service`, `messages`, `secrets`, `programs`,
  `memory` and `person`, each use checked against the declared access and scope (new types `RowsCapability`,
  `ServiceCapability`, `MessagesCapability`, `SecretsCapability`, `ProgramsCapability`, `ProgramResult`,
  `MemoryCapability`, `PersonCapability`; root runtime exports unchanged). `nodeCapabilities` gains `programs` and
  `memory`. ADN0511 now names the `programs` capability for `child_process`.

### Changed

- **The effects lint closes more ambient channels** (DEC-153 to DEC-156, DEC-158, DEC-175, DEC-185). `no-ambient-effect`
  now reads the clock and chance through `Intl.DateTimeFormat`, `Temporal.Now`, `Date`'s function members, events,
  performance entries, `File`, Web Crypto, `URL.createObjectURL`, `AbortSignal.timeout`, `Buffer.allocUnsafe`,
  `navigator`, `WeakRef`, `FinalizationRegistry`, the message channels and the compression streams; `no-escape-hatch`
  reports a module named by a URL and CommonJS's `module` other than `module.exports`; `no-module-state` sees a
  module-level collection changed in place, and a module collection handed on.
- **The settings lock withholds adorn's own clock, and freezes more** (DEC-157, DEC-159, DEC-160, DEC-162): adorn's own
  timing reads a clock captured when adorn loads, and once the settings are locked that clock is withheld from the code
  adorn runs; a `contract()` wrapper's metadata is kept in a private store, frozen through; the diagnostics setters are
  under the settings lock.
- **Record and replay correctness** (DEC-161, DEC-163 to DEC-167, DEC-174): a record bag's members are frozen and the
  host checks an effects band's uses; a record faults a value its bands checked that a clause then changed, and a
  snapshot runs no code; a descriptor is known by where it came from and a spec is read once; a call's outcome is
  classified once and reported once; a clause that changes what no snapshot reads is seen, or its band is marked partly
  established; an effects band claiming fewer uses than its call made, or left open while another call made a world use,
  is a fault or only partly established.
- **`adorn/record`** (DEC-148, DEC-149): the format is `hence.adorn-record/2`, and `/0` and `/1` are refused. `absent` names
  its list `notOffered`. `recordRun` opens `out` exclusively before the run and refuses a file already there or under
  a bag's root (`RecordRefused`); a failure to write the record throws (the `warn` option is gone). Snapshots read own
  members by descriptor: symbol keys kept, accessors never run, a class instance marked `opaque`.
- **The frame rule's corrections** (DEC-142, from Hence REVIEW-FR3). A capability bag, or one of its members, found
  anywhere in a call other than as a direct argument (inside an options object, an array, a Map, or a field of
  `this`) fails the `effects` band before the step runs (`unguardedCapability`). The guard is in place before
  preconditions and `old` captures. The raw bag is no longer reachable through the process-global singleton slot.
  A delete is judged by the entry it removes (`FilesCapability.locateEntry`); a write is done in the mode judged
  (`FileWriteMode`: `nodeCapabilities` creates with `wx`, writes with `r+`); the Node files capability refuses a write
  through a hard link and, on Windows, a path naming an alternate data stream; the Node network capability does not
  follow redirects (`NetworkResponse.location`). IPv6 hosts match with or without brackets and port; on Windows,
  environment names match without case (`EnvironmentCapability.namesIgnoreCase`).
- **A `device` or `component` capability is refused at declaration** (DEC-143, `not-enforced`): adorn has no
  capability for either world, and a declaration of one read as enforced. Before, both were accepted and nothing
  checked them.
- **`person` is scoped by `people`** (DEC-144, from Hence DEC-168). **Breaking** for `PersonCapability`:
  `send(person, message)` and `receive(person)` name the person, the place judged against the `people` scope; a
  violation's place is redacted as other places are. Before, the world had no places and a Hence contract with a
  scoped person was refused.

### Fixed

- **Exported descriptors are nameable under `declaration: true`** (DEC-191): the per-family params types a
  `Contracts` / `*Contracts` factory carries in `ConstraintDescriptor<P, Out>` (`RangeParams`, `FieldsParams`,
  `TimeBoundsParams`, the relation `CompareParams`, the operand types, …) are now re-exported by name from the
  package root, so a consumer that re-exports a descriptor no longer trips TS2742 ("cannot be named without a
  reference to `adorn/dist/src/Contracts/…`") and no longer needs per-export annotations or `declaration: false`.
  Type-only — no runtime change and `Object.keys(adorn)` is unchanged.

## [0.5.0] — 2026-11-30

### Added

- **Declared parameter names** (DEC-123). `@Name('location')` on a parameter, and `name` on a `contract()` slot
  (`{descriptor, name: 'location', optional?}`), declare the name callers and projections use. A declared name
  keys the tool schema, the contract snapshot and the OpenTelemetry attribute, and labels violation messages, facts
  and documents; it survives minification. It matches `/^[A-Za-z_][A-Za-z0-9_]*$/`, is at most 64 characters, is not
  `__proto__`, and is unique within a signature, all checked at declaration or install. `parameterNameOf` (on
  `adorn/introspection`) resolves a position's name and says whether it is `'declared'` or `'parsed'` (read from the
  source text: a label only).
- **Names in the snapshot and the diff** (DEC-125). `ParamSnapshot.name` records a declared name; `contractDiff`
  gains the `'name'` band (`name[i]`): renaming or dropping a declared name is `breaking` (`renamed-input`, witness
  `{name: {before, after}}`), adding one is `compatible`, and `{calls: 'positional'}` reads names as labels.
- **`toolSchemaForFunction`** (`adorn/schema`, DEC-126): the tool schema of a `contract()` function or a
  `ContractSpec`, keyed by its slots' names, `required` from the slots that are not optional.
- A parameter decorator on a rest parameter gets a development diagnostic: it types only the first argument the rest
  parameter collects (code `ADN0508`, DEC-131).
- **Verdict vectors: an `exactness` group** (`test/vectors/verdict.json`, DEC-114/116). Five additive cases, run on
  all three paths: an exact `Fields` (and so a `@Shape`, stored as the same descriptor) refusing an undeclared key at
  that key, with the key's name `[REDACTED]` in the facts (DEC-121); a declared field's failure reported before an
  undeclared key; an absent optional key not counted as extra; `extra: 'allow'` passing; and an open outer object
  over an exact nested one. Existing case ids and the file's version are unchanged.
- **A soundness harness for `contractDiff` and `fragmentImplies`** (`scripts/soundness/`, `npm run soundness`;
  repo tooling, not shipped). The 0.4.0 release review's fuzzers, made deterministic and given one runner: seven
  fuzzers generate contract pairs (every extraArgs mode, `contract()`, specs, decorated and inherited methods,
  nesting, `Fields`/`@Shape`, `trust: 'assert'`) and descriptor stacks, and hold every `compatible` and `implies`
  against the real enforcing wrappers and predicates. Seeds are arguments, a summary table is printed, repro lines go
  to `scripts/soundness/findings/`, and the run exits 1 on any false `compatible` or false `implies`. A seeded
  slice runs in jest (`test/soundness-smoke.test.ts`).
- **`adorn/eslint`: build-time contract lint** (DEC-132). A typed typescript-eslint plugin shipped as a subpath, with
  `configs.recommended`, `configs.strict` and `boundary(globs)` (recommended everywhere, strict on the given files).
  Eleven rules, each with its `ADN` id in `meta.docs.adornId` and as the prefix of every message: `typed-parameters`
  (ADN0001), `relation-in-signature` (ADN0005), `optional-matches-ts` and `no-optional-on-required` (ADN0008; the
  second warns in recommended, errors in strict, and its fix adds `?`), `shape-fields-typed` (ADN0010),
  `justify-opt-out` (ADN0099), `clause-below-validate` (ADN0501, fixable), `contract-spec-shape` (ADN0502),
  `installer-present` (ADN0503), `no-sensitive-to-adorn-sink` (ADN0505, the sensitive-flow rule registered) and
  `contract-coverage` (ADN0506, strict only). `@typescript-eslint/utils` and `eslint` are optional peers; the core
  never imports them. Guide: [`docs/add-ons.md`](docs/add-ons.md#adorneslint--build-time-contract-lint).
- **Opt-out reasons** (DEC-133). An opt-out of a strict default (`{extra: 'allow'}`, `extraArgs: 'allow'`,
  `disableGuardEnforcement()`) says why in an `// adorn-allow: <reason>` comment, and an `eslint-disable` of an
  `adorn/` rule carries ESLint's `-- <reason>`; `justify-opt-out` checks both. The reason is never stored in the
  contract.
- **Structured diagnostic codes** (DEC-131). Every development diagnostic reaches the sink with a stable code as data:
  `setContractDiagnosticsSink((message, {code}) => ...)`. `ADN0001` (an untyped defaulted or rest parameter past the
  signature), `ADN0002` (an unsatisfiable stack, on the installer and `toolSchemaFrom`), `ADN0502` (a `contract()`
  required slot a default can never reach), `ADN0503` (constraints nothing installs) and `ADN0507` (a `@Telemetry`
  opt-in vetoed by `@Sensitive`). The message text is unchanged, and a sink that reads only the message keeps working.
  New root types: `AdornDiagnostic`, `DiagnosticCode`, `DiagnosticSink`.
- **Constructor contracts** (DEC-127, DEC-128). Constructor parameters take the same type-bearing decorators and
  markers as method parameters (`constructor(@GreaterThanEqual(0) opening: number, @Optional() @NotEmpty() note?:
  string)`), `@Requires` and `@Ensures` go on the class (written below `@Contract()`; in `@Ensures`, `Result(...)` is
  the new instance), and `@Contract({construction: {params, requires, ensures}})` states the same contract as data.
  A contracted constructor follows the method rules: every parameter typed, no required parameter after an optional
  one, extra arguments refused unless `extraArgs: 'allow'`, no relation read past the signature. A refusal names
  `Class.constructor`; the observation is `Class.constructor`, `isStatic: true`. A constructor with no contract
  imposes no signature. `AdornParameterDecoratorFn` types `propertyKey` as `string | symbol | undefined`.
- **The field invariant at construction** (DEC-129). At the end of the most-derived contracted constructor, every
  effective instance field contract is checked: a required field must be established, an `@Optional()` one may stay
  `undefined`. A failure is band `'invariant'` (`'assert'`, blaming the callee), with `ViolationFacts.field` naming the
  field. `VerdictBand` gains `'invariant'`. A class with field contracts and no construction wrapper whose source
  defines a field with [[Define]] semantics gets development diagnostic `ADN0509`.
- **The constructor in the projections** (DEC-130). `contractSnapshot(Class, 'constructor')` (so `contractDiff` reports
  a new required constructor parameter as breaking, a new optional one as compatible); a `constructor` annotation in
  `schemaForClass`; `toolSchemaForMethod(Class, 'constructor')` (a "create" tool, keyed by `@Name`); and a
  `new Class(...)` entry (`ClassDoc.construction`) in `documentClass`/`generateMarkdown`.
- **The fuzzers' start state from the constructor** (`adorn/test`, DEC-130). With no `subject`, `fuzzMethod`,
  `fuzzClass` and `fuzzSequence` build each receiver of a `@Contract()`-wrapped class from generated constructor
  arguments (filtered by its `@Requires`); they shrink with the counterexample and are reported as
  `finding.constructorArgs` (`FuzzResult.constructorCoverage` reports their generation). New findings
  `construction-crash` and `construction-invariant-violation`; a construction that refuses generated arguments
  declines the run. `SequenceOptions.subject` is optional.
- **Verdict vectors: a `construction` key** (`test/vectors/verdict.json`, DEC-127..129). Thirteen cases (every band,
  the order params, signature, requires, body, invariant, ensures, the trailing `undefined`, `extraArgs: 'allow'`, an
  optional field, a field-only wrapper), run on constructor decorators, the `construction` spec and a plain
  subclass. Existing groups, ids and the file's version are unchanged.
- A static of a `@Contract()` class that holds an instance the class body constructed (`static DEFAULT = new
  Account(-5)`, directly or in an array) gets development diagnostic `ADN0510` (DEC-137): a static initialiser or
  static block runs before the construction wrapper exists, so nothing is checked at that construction. An instance
  the body constructs and does not keep in a static is not reported.
- **The lint covers constructors** (`adorn/eslint`). `typed-parameters` checks a contracted constructor's parameters
  and `installer-present` reports a constructor contract on a class without `@Contract()` (`missingConstructor`).

### Changed (breaking)

- **`@Contract()` returns a validating subclass when there is something to check at construction** (DEC-127): a
  constructor contract or an instance field contract on the chain. TypeScript binds the class name to it;
  `instanceof`, `name`, `length`, `a.constructor === Class` and `design:paramtypes` are kept, and
  `getContractedClasses()` lists the subclass. With nothing to check it returns the class unchanged.
  **Migration:** none for most code. Code that compares `Object.getPrototypeOf(Class.prototype)`, assigns statics
  through another binding than the class name, or needs the class as written uses
  `@Contract({construction: 'none'})` (refused when the constructor is contracted).
- **A construction that leaves a required field contract unestablished throws** (DEC-129), an `Invariant Error`
  naming the field, at the end of the most-derived `@Contract()` constructor (not under a plain subclass, DEC-137). **Migration:** assign the field in the constructor (or initialise it), or mark it `@Optional()`.
- **A static member named `constructor` on a `@Contract()` class is refused** (DEC-128): `'constructor'` spells the
  constructor in the projections. **Migration:** rename it.
- **`VerdictBand` gains `'invariant'` and `FindingType` gains `'construction-crash'` and
  `'construction-invariant-violation'`** (DEC-129, DEC-130). **Migration:** an exhaustive `switch` over either adds
  the new cases.
- **A constructor snapshot carries `kind: 'constructor'`, and `contractDiff` refuses a constructor against a
  function or method** (DEC-136) with a `TypeError`; two constructors diff as before. A function or method snapshot
  has no `kind`. The format tag stays `adorn.contract/1`. **Migration:** diff a constructor snapshot only against
  another constructor snapshot.
- **The snapshot reader refuses a member it does not know** (DEC-136): `contractSnapshot(json)`, and `contractDiff`
  on a stored side, throw a `TypeError` naming the member, at the top level and in a `params`, `requires`/`ensures`
  or `trust` entry, and at a serialized descriptor's own level (`kind`, `constraint`, `params`): `unknown member
  'optinal'`. A non-numeric `enabledWhen` is refused too. A snapshot adorn wrote reads unchanged. **Migration:**
  remove the member, or correct its spelling, in a hand-written or edited snapshot.
- **`toolSchemaForMethod` keys each property by the declared `@Name`, and throws for a projected parameter without
  one** (DEC-124), naming each position and the fix. A name read from the source was renamed by a minifier (to
  different letters per build), and `arg{i}` keys are gone. A position known only from the source text (an untyped
  default or rest parameter) is no longer projected. **Migration:** add `@Name('<param>')` to every parameter of a
  method you pass to `toolSchemaForMethod`, e.g. `@Name('location') @NotEmpty() location: string`.
- **`toolSchemaFrom` validates its keys** (DEC-124): a key follows the `@Name` rule (an own `__proto__` key used to
  produce an unsatisfiable schema), and a `ToolParamSpec` carrying `name` must be listed under it. **Migration:**
  rename a key that is not an identifier (`'user-id'` to `'user_id'`); drop or correct a spec `name` that differs
  from its key.
- **The `@Telemetry` name argument is removed** (DEC-123): `@Telemetry.value(name)`, `@Telemetry.redact(strategy,
  name)` and `@Telemetry.result(name)` throw. The value and redact names were a second spelling the privacy report
  and the emitted event read in opposite orders; the result name was read by nothing. **Migration:**
  `@Name('accountId') @Telemetry.value()`; drop the argument from `@Telemetry.result()` (the return is `return`).
- **OpenTelemetry attributes key on declared names** (DEC-123): `adorn.param.<name>` uses the `@Name`, else the
  parameter index (`adorn.param.0`); a name read from source no longer keys an attribute. `ObservedParameter` and
  `EmittedValue` gain `nameSource`. **Migration:** add `@Name('<param>')` to every disclosed parameter whose
  attribute a dashboard or query reads, or read `adorn.param.<index>`.
- **`ParameterDoc.nameRecovered` is replaced by `nameSource`** (`'declared' | 'parsed' | 'none'`), which no longer
  calls a minified letter recovered. **Migration:** read `nameSource !== 'none'` where you read `nameRecovered`, or
  `nameSource === 'declared'` for a name that is stable across builds.
- **`ParameterContract.name` means the declared name**; the name read from source moves to `parsedName`.
  **Migration:** read names through `parameterNameOf(target, key, index)`, or read `parsedName` for the old value.
- **A parameter list the parse cannot vouch for names nothing** (DEC-123): a method with a destructured parameter
  now labels its positions `arg{i}` in messages and documents (they used to quote fragments such as `{a`), and its
  facts carry no `parameterName`. **Migration:** declare `@Name` on such a method's parameters.
- **`DiffBand` gains `'name'` and `DiffPosition.direction` gains `'renamed-input'`** (DEC-125), and renaming or
  dropping a declared parameter name is now `breaking` (a 0.4.0 diff of the same pair was `compatible`).
  **Migration:** an exhaustive `switch` over either adds the new case; a gate that diffed renamed parameters as
  compatible now fails on them, or diffs with `{calls: 'positional'}`, which reads names as labels.
- **`contractSnapshot(Class.prototype, 'constructor')` throws** (DEC-137): read as a method it was an empty
  snapshot, so a diff of two was `compatible` across any constructor change. The `TypeError` names
  `contractSnapshot(Class, 'constructor')`. **Migration:** pass the class.
- **`parameterNameOf(Class.prototype, 'constructor', i)` throws** a `TypeError` naming
  `parameterNameOf(Class, 'constructor', i)`, as `contractSnapshot` does; it returned `undefined`. **Migration:**
  pass the class.
- **The `minLength` description reads "a string of length greater than or equal to n"** (DEC-137), as the check is
  inclusive; it read "greater than n". Messages, facts' `expectation` and documents change with it. **Migration:**
  update a test or a host that matches the old wording.

### Fixed

- **A plain subclass of a `@Contract()` class may establish a base field after `super()`** (DEC-137, a regression
  in this release's DEC-129). The base class's wrapper refused `class Circle extends Shape { constructor() {
  super(); this.name = 'circle'; } }` with "did not establish field 'name'" because it runs as `super(...)`
  returns; it now refuses only an established field holding an invalid value there, naming the class constructed
  (`Shape.constructor (constructing Circle)`), and an assignment the subclass makes is checked by the field's
  accessor as before.
- **A field holding an invalid value on a frozen instance is refused** (DEC-137): `Object.freeze(this)` in a
  `@Contract()` constructor under define semantics left the value unchecked, in production too.
- **`adorn/test` reports a refusal raised by another class's construction contract as the class's bug** (DEC-137): a
  base class refusing the arguments a subclass passes to `super(...)`, or a contracted class the constructor body
  builds, was reported as "a defect in adorn/test"; it is now a `construction-crash` naming the class whose
  contract refused. A refusal by the class's own wrapper still declines as a generator defect.
- **`parameterNameOf(Class, 'constructor', i)` reads the constructor band** (DEC-128); it returned `undefined`.
- **`no-sensitive-to-adorn-sink` (ADN0505) accepts a receiving parameter marked `@Sensitive`**, the fix its own message
  names: `Audit.write(@Sensitive() entry)` under `@Log` was still reported.
- **`ADN0509` reads a class body's own members only**: a statement `y = 2;` inside a method no longer reads as a
  field declaration, and a minified body's last member (`class M{a=1;y}`) is found. A brace in the `extends` clause
  (`extends mixin(Base, {...})`, `extends (() => {...})()`) no longer reads as the class body.
- **`adorn/test` plans the construction of a class with no constructor member of its own from its contracted
  ancestor's constructor band**: an `@Contract()` subclass inheriting a contracted base constructor was constructed as
  `new Sub()`, and the base's refusal of `undefined` was reported as a `construction-crash`. The run now generates
  the arguments the base constructor takes, and declines when that band cannot be read (an uncontracted ancestor
  constructor that takes parameters, a plain class in between whose own constructor does, or a class whose source
  cannot say whether it has a constructor member). Whether a class has one is read from its source, not from
  `length`: a parameterless constructor of its own (`constructor() { super(10) }`, `constructor(...args)`) is not
  inherited through, and the class is built as `new Sub()`.
- **A base class's `@Ensures` or invariant failing under a contracted subclass keeps its finding type** in
  `adorn/test` (`postcondition-violation`, `construction-invariant-violation`); only a params or requires refusal
  another class raised is reported as a `construction-crash`. A refusal by a different class of the same name says
  so (`a different class also named Node`).
- **Field contracts are enforced under `useDefineForClassFields`** (DEC-129), the TypeScript default from
  `target: ES2022`. A class field definition defined an own data property on each instance that shadowed adorn's
  accessor, so every assignment skipped the field contract, silently. On a `@Contract()` class the construction
  wrapper now puts the accessor back at the end of construction, checking the value the field holds; a class with no
  wrapper is reported (`ADN0509`).
- `@Optional()`, `@Default()`, `@Describe()`, `@Sensitive()`, `@Telemetry` and `@Name()` on a constructor parameter
  each recorded under a private key of their own, which nothing read; they now record on the constructor band with
  the constraints (DEC-128).
- Parameter names are read with a scanner instead of a regular expression, so a default value containing a comma or
  a call (`limit = Math.max(10, 1)`) no longer shifts the names: the parameter after it was labelled `"1"`, and was
  the tool-schema key `"1"` (DEC-123).
- The privacy report (`adorn/privacy`) and the observation event name a parameter alike: both read one resolver, and
  the report no longer needs a call to have been made to see the names (DEC-123).
- `@Validate()` drops the pending "not annotated with @Contract()" warning when building the wrapper throws, as it
  already did when planning the checks threw.
- **`fuzzMethod`/`fuzzClass`/`fuzzSequence` honour `@Optional()` fields in the invariant re-check** (`adorn/test`).
  An optional field left `undefined` after a call was reported as an `invariant-violation`, though the field
  accessor admits `undefined` there (DEC-116). The re-check now reads the same required-wins rule the accessor does.
- **Fuzz reports name a `@Defined()` position as typed** (`adorn/test`). `formatFuzzReport` and
  `formatSequenceReport` described a position typed only `Defined()` as gap-filled and "undecorated"; it now reads
  `typed Defined() (any value except undefined) — drawn from gapFill, undefined excluded`. Generation is unchanged.

### Changed

- **`adorn/test` generates the named formats, literal text and time values** (DEC-122). `Format(...)`'s named
  formats, `StartsWith`/`EndsWith`/`Contains` (composed with each other, with `MinLength`/`MaxLength` and with a
  stacked character-class format) and `TimeContracts.Date`/`Timestamp`/`Duration` (exact milliseconds within their
  bounds, in every spelling the readers accept; stacked ones over the intersection of their bounds) now generate
  instead of declining or starving. `Email()` is built from its stated shape and `DateTime()` reaches offsets,
  lower-case `t`/`z`, long fractions and leap seconds at 23:59:60 UTC; both now report `parametric`. A
  `TimeContracts` comparison with a literal plans boundary candidates. Unsatisfiable or overlapping literal stacks,
  mixed time kinds and disjoint time bounds decline with the reason. Soundness is unchanged; the same seed may
  draw different inputs for these identities.

### Documentation

- **The snapshot format tag is a format version** (DEC-135). `adorn.contract/1` names a contract format version,
  never the adorn release that wrote it. 0.5.0 keeps `/1` and redefines it as the 0.5.0 shape: the only member change
  since 0.4.0 is the optional `params[i].name`, so a 0.4.0 snapshot reads as one with no declared names; constructor
  snapshots are also new. While `/1` is a draft its members may change between releases without a tag change; once
  it is declared stable, any change to the member set or to a member's meaning (including a built-in descriptor
  changing what it admits) moves the tag. adorn keeps readers for earlier format versions, so an importer branches
  on the format version, never on the producer or the release.
- **0.4.0 note on forwarding wrappers** (DEC-115, DEC-119). The 0.4.0 entries say a trailing `undefined` is not
  counted against the signature; precisely, the whole trailing run of explicit `undefined` arguments is left out.
  So an `(...args)` wrapper that forwards `inner(a, undefined, undefined)` to a one-parameter method or `contract()`
  passes the signature check, as `inner(a)` would. A body that reads `arguments.length` still sees the difference.
- `docs/TESTING-EXTENSIONS.md` no longer says a validating subclass avoids the static-`#private` trap: neither a
  subclass nor a Proxy does (`docs/research/ctor-design.md` §2.1).

## [0.4.0] — 2026-11-28

Strict by default, and contracts you can test and diff. Breaking: objects (`Fields`, `@Shape`) refuse
undeclared keys, calls refuse arguments past the typed signature, every parameter must be typed, and `null`
slots are refused; each entry under "Changed (breaking)" carries its migration line.

### Added

- **Verdict and relation vectors** (`test/vectors/verdict.json`, `test/vectors/relations.json`, DEC-111). adorn's
  band semantics and relation semantics as language-neutral data that adorn owns and others may copy: band
  order, the short circuit before the body, blame, value-free facts, `capture`/`old`, structural `Equal`, `NaN`,
  incomparable ordering and missing paths. A test runs every case through `contract.checked`, `contract()` and
  the decorator weave, and requires the three to agree with the file and with each other.
- `Verify.check` failures carry `expectation`, the checked descriptor's `describe()`.
- **Implication premise counts in fuzz reports** (`adorn/test`, DEC-108). For every `Implies` in a unit's
  relational pre- and postconditions, `FuzzResult.premises` reports on how many cases the evaluation reached it and
  on how many of those the premise held (`{band, clause, premise, held, evaluated, negated?}`, type `PremiseCount`);
  a nested implication is counted only where its clause reaches it. A premise that never held adds a warning, since
  its consequent was never checked. Closure clauses are listed in `premisesNotCounted`, not guessed at.
  `fuzzSequence` reports the same per command (`SequenceCommandReport.premises`).
- **Opt-in determinism oracle** (`adorn/test`, DEC-109). `determinism: true` on `fuzzMethod`/`fuzzFunction` (and
  `fuzzClass` and the async twins) runs each clean case again on a deep clone of its arguments and a fresh subject,
  and compares the results structurally. A difference is a new `nondeterministic-result` finding, separate from
  contract findings, and reported as one even when the shrunk case's re-run does not repeat the difference.
  `FuzzResult.determinism` (type `DeterminismReport`) counts the cases compared and those whose arguments or results
  are not plain data (symbol keys, accessors and `Date` subclasses included). Default off.
- **Boundary candidates from relation literals** (`adorn/test`, DEC-110). A relational clause that compares an
  argument with a literal now feeds that literal and its neighbours (`< 500` gives 499, 500, 501) into the
  argument's generator; every candidate still passes the parameter's descriptors and the precondition filter.
  `FuzzResult.boundaryCandidates` (type `BoundaryCandidates`) lists them. A seed recorded before this change may
  replay a different case for a unit whose relations name literals.
- **Contract diff** (`contractDiff`, `contractSnapshot` on `adorn/introspection`): is a change between two versions
  of a contract breaking? Each position of the new input contract (`params[i]`, `requires[j]`) and of the old output
  contract (`returns`, `ensures[j]`) is `compatible` (proved), `breaking` (with a witness call, run through the real
  checks of both versions, and the direction: `narrowed-input` or `widened-output`), or `unknown` (with the reason).
  `contractSnapshot` turns a `contract()` function, a `ContractSpec`, or a decorated method into plain JSON, so a
  stored release can be diffed against the current code. Closures and `Old(...)` clauses are never proved. Two
  descriptors can also be diffed, as an input or (`{as: 'output'}`) a return. A snapshot records the signature
  enforcement applies (`arity`) and what it does with extra arguments (`extraArgs`), so what an old caller passes is
  read from the old version's enforcement, never from a function's source (see Changed). Guide:
  `docs/contract-diff.md`.
- **Descriptor implication** (`fragmentImplies` on `adorn/introspection`): whether every value one descriptor (or
  stack) accepts also satisfies another, answered `implies`, `does-not-imply` with a checked witness, or `unknown`.
  Numeric intervals, code-point lengths, literal text, `OneOf` / `Const` / `Bool`, `Nullable`, `ArrayOf` and `Fields`
  (exact or open) are read; any other descriptor is matched only by identity.
- **`ValueContracts.Defined()` and `ValueContracts.Func()`** (also `Contracts.defined()` and `Contracts.func()`,
  DEC-117). `Defined()` accepts any value except `undefined`: the declared type of a parameter or field adorn
  cannot type further (a store, a framework object, a pass-through payload). `Func()` accepts a function. Both are
  descriptors like any other: stored, rehydrated, read by `fragmentImplies` and `contractDiff`, and generated by
  `adorn/test`. Their schema fragments are exact over JSON instances: `{}` for `Defined()`, and `{not: {}}` for
  `Func()`, since no JSON value is a function. Prefer a real type where one exists.
- **`@Defined()`** (root export, DEC-119): the parameter decorator form of `ValueContracts.Defined()`, for a
  parameter of a contracted method adorn cannot type more precisely (a store, a class instance, a callback).
  `@Optional() @Defined()` is any value, or absent. `fuzzMethod`, `fuzzSequence` and `fuzzFunction` fill a position
  typed only `Defined()` from `gapFill`, without `undefined`.

### Changed (breaking)

- **`Fields` is exact by default** (`ObjectContracts.Fields`, also `Contracts.object`, DEC-114). Once every
  declared field holds, an own enumerable key that `fields` does not declare is refused at its path, and the schema
  emits `additionalProperties: false`; before, extra keys passed unless `{extra: 'reject'}` was given. The opt-out
  is `Fields(fields, {extra: 'allow'})`: extra keys pass and the schema emits no `additionalProperties`. Openness
  applies only to the `Fields` that opts out, not to objects nested in it. `{extra: 'reject'}` still builds, as the
  default. Stored JSON: the exact default is an omitted `extra` key and the opt-out is `extra: 'allow'`, so a stored
  0.3.0 default `Fields` now rehydrates as exact, and a stored `extra: 'reject'` throws (remove the key). A
  `contractDiff` now reports adding a key to an exact returned `Fields` as breaking. Migration: add
  `{extra: 'allow'}` to each `Fields` that must accept undeclared keys, regenerate stored descriptors and contract
  snapshots, and drop `{extra: 'reject'}` where you like. Stored 0.3.0 JSON is read with the new meaning: a stored
  `fields` descriptor with no `extra` key meant an open object in 0.3.0 and is exact in 0.4.0, so add
  `"extra": "allow"` to the `params` of each stored 0.3.0 `fields` JSON that must stay open (descriptors, schemas
  rebuilt from them, contract snapshots). A `contractDiff` against such stored JSON also reads it as exact, so an
  unedited 0.3.0 snapshot is compared as the exact contract it now means, not the open one it was written as: a
  returned object left open in the current code then diffs as a widened output (breaking).
- **`@Shape` is exact by default** (`@Shape`, `Enforce.shape`, `ObjectContracts.Shape`, also `Contracts.shape`,
  DEC-116). `Shape(FieldClass)` now builds a `Fields` descriptor from the class's declared fields, so it behaves
  and is stored exactly as the equivalent `Fields` literal: an own key the class does not declare is refused at its
  path, `describe()` reads `an exact object with fields ...`, and its schema carries `required` and
  `additionalProperties: false` (in `schemaForClass` too). `Shape(FieldClass, {extra: 'allow'})` opts out. The
  key set is the instance fields that carry a field decorator, base classes' included: a field with no decorator
  is not part of the shape, so a value carrying it is now refused. `@Optional()` now goes on a field: its accessor
  then accepts `undefined`, and the shape lets the key be absent. A field marked `@Optional()` with no type, and a
  symbol-keyed field, throw when `Shape` reads the class. A missing required field's `Verify.check` failure no
  longer carries `rejectedBy` (as for `Fields`). `ObjectContracts.shapeConstraint` and the `ShapeParams` type are
  removed, and stored JSON with the `'shape'` identity throws with its fix named. Migration: give every class field
  a `Shape` should accept a field decorator that states its type (`@CreateFieldDecorator(Contracts.string.str())`
  for a field with no further rule), add `@Optional()` to the ones that may be absent, add `{extra: 'allow'}` where
  undeclared keys must pass, and regenerate stored descriptors and contract snapshots.

- **A call may not pass more arguments than the contract's signature declares** (DEC-115). The signature is
  `params` for `contract()` / `contract.checked` (no `params` is a function of no arguments; every slot is typed,
  see the next entry), and for a decorated method one past its highest typed position (every parameter is typed,
  DEC-119, below). A call past it (a trailing `undefined` not counted) is refused before the body, in the params
  band, blaming the caller, with the value-free facts `{constraint: 'signature.arity', params: {max}}`; the
  verdict's `index` is the first position past the signature. `contract()` with a function whose `length` exceeds
  `params` now throws at declaration. The opt-out is `extraArgs: 'allow'` on the spec, on `@Contract()` or on
  `@Validate()` (the type `ContractOptions`). `contractDiff` gains a `signature` input position (dropping a
  parameter is now breaking). **Migration:** give every parameter a `params` slot (a descriptor for its type, or
  `Contracts.defined()` for a value adorn cannot type; `{descriptor, optional: true}` for one a caller may omit),
  type a defaulted parameter of a decorated method (a constraint or `@Defined()`) and add `@Default(value)` or
  `@Optional()`, and pass `extraArgs: 'allow'` (or `@Contract({extraArgs: 'allow'})`) where a function is handed
  extra arguments on purpose, such as a callback given to `Array.prototype.map`.
- **`FindingType` (`adorn/test`) gains `'nondeterministic-result'`** (the determinism oracle, see Added). A
  `switch` over `FindingType` that TypeScript checks for exhaustiveness (a `never` default) no longer compiles until
  it handles the new member.
- **Every `contract()` params slot is typed; `null` slots are refused** (DEC-118). A slot is a descriptor or
  `{descriptor, optional: true}` (`descriptor` may be a stack, `[a, b]`, checked in order): the shape `Contracts.object`
  fields and `toolSchemaFrom` params take. An optional slot is satisfied by an absent or `undefined` argument, and a
  present value, `null` included, is checked; a required slot after an optional one is refused. A `null`,
  `undefined`, a hole, a closure or any other non-descriptor slot throws at declaration, in `contract()`,
  `contract.checked` and `contractSnapshot(spec)` (a closure slot used to fail on the first call). The
  `ContractSpec.params` type drops `| null` (new type `ParamSlot`). A required slot past the function's `length`
  gets a development diagnostic (a defaulted parameter's default could never apply). A functional optional slot
  snapshots as `optional: true`; stored snapshots are unaffected (a `null` position still reads as any value). The
  verdict vectors move to version 2, with an `optional` group run on all three paths. **Migration:** give each
  `null` slot a descriptor for its type, or `Contracts.defined()` (any value except `undefined`) for a value adorn
  cannot type; `{descriptor: Contracts.defined(), optional: true}` is exactly the old meaning (any value, absence
  included). `fuzzFunction` fills a `Contracts.defined()` slot from `gapFill`, as it filled a `null` slot.
- **Every parameter of a contracted method is typed** (DEC-119). A position is typed by a parameter decorator that
  states what it holds: a constraint, a `CreateSimpleDecorator` check, or the new `@Defined()` (the decorator form of
  `ValueContracts.Defined()`: any value except `undefined`, for a class instance or a framework object). `@Optional()`, `@Default()`, `@Sensitive()`,
  `@Describe()` and `@Telemetry` mark a parameter without typing it. The signature of an installed method is now one
  past its highest typed position, never `Function.length`, so a wrapping decorator (`@Validate()` over `@Time()`,
  or a third-party `(...args)` wrapper) no longer changes it. Installation throws a `TypeError` naming the parameter
  when a position below the signature is untyped, when a marker names an untyped position, or when the method's own
  `Function.length` counts an untyped parameter; a defaulted or rest untyped parameter gets a development diagnostic.
  Installation also refuses, as `contract()` does (DEC-118), a required typed parameter after an optional one, and
  under `extraArgs: 'refuse'` a `@Requires`/`@Ensures` relation that reads an argument past the signature. A
  `@Requires`-, `@Ensures`-, `@Returns`- or `@EnabledWhen`-only method with parameters must now type them, which
  also lets `fuzzMethod` fuzz it. adorn's own method wrappers now report the original's `length` (they reported
  `0`). **Migration:** give every parameter of a method that `@Contract()` or `@Validate()` installs a constraint
  for its type, or `@Defined()`; add `@Optional()` (with the type) where it may be absent.
- **A method snapshot states what was installed, and the diff reads it so** (DEC-120). A decorated method's
  `contractSnapshot` is read from what its installer recorded when it built the wrapper (stacks, optional
  positions, clauses, guards, signature), never from the registry's later state, and carries `trust: {input,
  output}`. A method that was never installed, an uninstalled override of an installed one included, has
  `extraArgs: 'unknown'` and is read as checking nothing. A clause recorded after its method was installed (an
  `@Requires`, `@Ensures`, `@Returns`, `@EnabledWhen` or parameter decorator written above `@Validate()`) now
  throws at declaration instead of being stated and never enforced. `contractDiff` never proves a clause with a
  `capture` by its words, and gains `trust.input` / `trust.output` positions (band `'trust'`): a change from
  `'assert'` input checks to enforced ones, or from enforced output checks to `'assert'` ones, is breaking or
  unknown. `disableGuardEnforcement()` and the `'warn'` policy are process configuration, outside the diff.
  **Migration:** move every method decorator below `@Validate()` (or use `@Contract()` on the class), install a
  class before snapshotting it, and regenerate stored method snapshots.

### Changed

- **`CheckResult` failures gain an `expectation` key** (the checked descriptor's `describe()`). A test that asserts
  the exact shape of a failure with `toEqual` will now see the extra key.
- **`violationFromCheck` on a hand-built failure without `expectation`** now gives `expectation: ''`. It used to
  fall back to the rendered message, which could carry the value (see Fixed).
- **A `Verify.check` failure located at a caller-supplied key gains an `inputKeys` key** (DEC-121): the positions
  in `path` that hold an undeclared key an exact `Fields`/`Shape` refused, or a `Dictionary` key. A test that
  asserts such a failure with `toEqual` will now see it.
- **`-0` in constraint params is stored as `0`.** `defineConstraint` canonicalises it before the predicate is
  derived, so the params a predicate runs on are exactly what their JSON rebuilds. Only a consumer constraint that
  tells `-0` from `0` in its params (with `Object.is`) sees a difference; no built-in does.

### Fixed

- **A `contract()` whose clause reads an argument past its signature is refused at declaration** (DEC-118). Under
  the default `extraArgs: 'refuse'`, `contract({params: [d], requires: [GreaterThan(Arg(1), 0)]}, fn)` was accepted
  and then refused every call, since argument 1 is never passed. It now throws, naming the clause and the argument,
  in `contract()`, `contract.checked` and `contractSnapshot(spec)`. Give the argument a slot, or pass
  `extraArgs: 'allow'`.
- **`contract()` around a `contract()` function now states both contracts** (DEC-118). `contractSnapshot` read only
  the outer spec, and `fuzzFunction` called the inner wrapper as if it were the raw function. The wrapper's
  metadata is now the conjunction (both stacks per position, both clause bands, both return checks, the stricter
  signature), so a snapshot, a diff and a fuzz run describe what the nested wrappers enforce. `contractSpecOf` still
  returns the outer spec as written. A nesting that accepts no call (one side requires an argument the other's
  exact signature refuses) throws at declaration.
- **Violation facts from `contract()` and `contract.checked` could carry the value.** For a `params` or
  `returns` failure, `violationFromCheck` filled `expectation` with the rendered message when there was no
  localized phrase, so under `setValueDisclosure('all')` the facts held the refused value. `expectation` is now
  the outer rule's `describe()` on every path, as the decorator weave already reported it (DEC-111). A composite
  failure's `expectation` therefore names the outer rule (`an object with fields n`), not the inner one; the inner
  rule is `rejectedBy`.
- **A `requires` failure's `parameterIndex`** is `RETURN_INDEX` from `contract()` and `contract.checked`, as from
  the decorator weave; it was `0`, which named argument 0.
- **Violation facts and `adorn.violation.path` could carry a key the caller chose** (DEC-121). The undeclared key
  an exact `Fields`/`Shape` refuses, and a `Dictionary` key, are input data (`{id: 1, 'alice@example.com': 1}`),
  but they reached `ViolationFacts.path` and the OTel attribute as written. Such a segment is now `[REDACTED]` in
  the facts and every emission built from them, unless `setValueDisclosure('all')` (and a `@Sensitive` parameter
  keeps it redacted even then). Declared field names and array indices are unchanged, and the local
  `Verify.check` result still holds the key.
- **`toolSchemaForMethod` required a parameter enforcement lets a caller omit.** A typed parameter with a
  TypeScript default (`b = 3`, no `@Default()`/`@Optional()`) is skipped when `undefined` (DEC-086), but the tool
  schema listed it in `required`. `required` now reads the optional positions the installer recorded (DEC-120).

## [0.3.0] — 2026-11-26

Opt-in exact objects. Additive: nothing that worked in 0.2.0 changes meaning.

### Added

- **Exact objects** (`ObjectContracts.Fields(fields, {extra: 'reject'})`, also `Contracts.object`). Once every
  declared field holds, an own enumerable key the object does not declare is refused, localized to that key
  (`ArrayOf(Fields({id}, {extra: 'reject'}))` refuses `[{id: 1, debug: true}]` at `[0, 'debug']`), and the schema
  emits `additionalProperties: false`. A declared optional key is never extra, and exactness applies only to the
  `Fields` that opts in, not to objects nested in it. The default is unchanged: extra keys pass, and a default
  descriptor's JSON and schema are byte-identical to 0.2.0. An unknown `extra` option throws at construction. A
  stored descriptor holds only `extra: 'reject'` (the default is an omitted key), so any other stored value,
  `'allow'` included, throws at rehydration. New type `FieldsOptions`.

## [0.2.0] — 2026-11-25

Relational contracts as data, time-valued contracts, exact string semantics, and bound refusals readable as
data. Several validators got stricter to stop their JSON Schema output claiming more than they check; those are
listed under "Changed (behaviour)" and are why this is a minor release (pre-1.0, a minor may break).

### Added

- **Dates, timestamps and durations as contracts** (`TimeContracts`, also `Contracts.time`). `Date()`, `Timestamp()`
  and `Duration()` accept RFC 3339 dates and timestamps and ISO 8601 durations (weeks, or days to seconds), with
  optional inclusive `{min, max}` bounds, and compare them as instants and lengths: `2026-01-01T00:30:00+01:00` is
  before `Timestamp({min: '2026-01-01T00:00:00Z'})`. `TimeContracts.LessThan('timestamp', Arg(0), Arg(1))` and its
  siblings compare two values in a pre- or postcondition the same way, where `RelationContracts.LessThan` would
  compare the strings; like a `RelationContracts` clause, they may be passed bare. A value that is not a valid time is rejected, never rounded or coerced; a leap second and a
  fraction finer than a millisecond are refused. The semantics match Axiform's shared time vectors.
- **Relational pre- and postconditions as data** (`RelationContracts`, also `Contracts.relation`). A clause that
  relates arguments to each other, or the result to the inputs, can now be a descriptor instead of a closure:
  `@Requires(R.LessThan(R.Arg(0), R.Arg(1)))`, `@Ensures(R.LessThanEqual(R.Result('total'), R.Arg(0, 'limit')))`,
  and the same in `contract({requires, ensures})`. It is enforced exactly as a closure is, and it also names
  itself in the violation message and facts, appears in generated docs, and round-trips through JSON. Any
  descriptor over the call's bindings works when passed as `{relation: d}`, so a consumer can bring its own rule
  language; a single-value descriptor of kind `number` or `string` is refused there, since the bindings
  record is never one (use `RelationContracts.Satisfies(Arg(i), d)`). Only the built-in `relation.*` clauses may be passed bare. A bare descriptor that is not a built-in
  relation keeps its earlier meaning (a `{predicate}` clause, so `ensures: [NumberContracts.GreaterThan(0)]` still
  checks the result). `Equal` walks only arrays and plain objects, compares a `Date` by its time, and compares any
  other object by identity.
- **A normal form for relational clauses** (`normalise`, `sameNormalForm` in `adorn/introspection`). Two clauses
  with the same normal form hold on the same bindings, so a reworded clause (De Morgan, a mirrored comparison,
  reordered operands, `Implies` written out) can be told from a changed one. It keeps adorn's own semantics:
  `Not(LessThan(a, b))` is not `GreaterThanEqual(a, b)`, because incomparable operands fail every ordering.
- **A refusal by a numeric bound can be read as data.** `numericBoundOf(facts)` (from `adorn/observe`) reads a
  `contract.checked` verdict's `facts`, or a `violation` event's, and returns where the bound is and which bound
  refused (`{path: ['args', 0, 'inputTokens'], lower: {limit: 0, inclusive: true}, upper: {limit: 1e9, inclusive:
  true}}`). Any other refusal returns `undefined`. To support it, a failure inside `Fields`/`ArrayOf`/`Dictionary`/`Shape` now
  names the inner rule that refused as `rejectedBy` (on `CheckResult` and `ViolationFacts`). Decorated composite
  parameters and `@Returns` now report `path` in their violation facts too.
- `adorn/package.json` is now in the exports map, so a consumer can read the installed version
  (`require('adorn/package.json').version`) to record which adorn it ran, without asking git. The
  executable-docs check reads it from the packed artifact under both `require` and `import`.
- **Literal-text string descriptors**: `StringContracts.StartsWith(prefix)`, `EndsWith(suffix)` and
  `Contains(part)` (also `Contracts.string.startsWith`/`endsWith`/`contains`). They compare UTF-16 code units
  (case-sensitive, no normalisation or trimming) and project to a `pattern` with the literal escaped: anchored
  with `^` for `StartsWith` and `$` for `EndsWith`, unanchored for `Contains`. A literal holding a surrogate
  projects to `{type: 'string'}` instead, since a `u`-flag validator would match it by code points.
- **Named string formats**: `Format(name)` now also takes `hex`, `lowercase-hex`, `digits`, `ascii-letters`,
  `iso-date`, `iso-datetime`, `email`, `e164-phone` and `url-http`, with the same definitions as Axiform's
  rule language and checked against its shared vectors. `Format('iso-datetime')` is `DateTime()` and
  `Format('email')` is `Email()`, so each format has one definition. An unknown name, including an inherited
  one such as `constructor`, is refused by `Format()` and when a `format` descriptor is rehydrated.

### Changed (behaviour)

- The ESM build shares one core across its entry points (`dist/esm/chunk-*.mjs`), so importing `adorn` and
  `adorn/introspection` (or any two subpaths) loads one copy, as CommonJS always did. `adorn/introspection`
  also loads the built-in vocabulary, so `normalise` works on serialised clauses when imported alone. Import
  through the package's entry points as before; the chunk file names are not part of the API (DEC-100).
- `MinLength`, `MaxLength` and `NotEmpty` count Unicode code points, not UTF-16 code units, so they agree with
  the `minLength`/`maxLength` they emit. Only strings with characters outside the Basic Multilingual Plane
  are affected. For example, `MinLength(2)` now refuses `'😀'` (one code point) and `MaxLength(1)` now
  accepts it.
- `Email` enforces a stated simple shape: dot-atom local part of at most 64 characters, two or more domain
  labels with an all-letter last label of 2 to 63 letters, at most 254 characters in all, ASCII only. It
  replaces "something, an `@`, something with a dot", so `a@b.c`, `..@..x` and non-ASCII addresses are now
  refused. Its schema fragment is now `{type: 'string', format: 'email'}` instead of the old `pattern`.
  A descriptor serialised by 0.1.x keeps its stored pattern: rehydrated with `constraintFromJSON`, it still
  enforces the old, looser shape and still emits that `pattern`, not `format: 'email'`. Rebuild stored
  descriptors with `Email()` to get the new shape.
- `Verify.check` failures now carry the checked rule's `params`, and `rejectedBy` when a composite names the
  inner rule that refused, so `violationFromCheck` no longer reports `params: {}`. A test that compares a
  whole `CheckResult` failure with `toEqual` needs the new keys.
- `Ipv4` refuses an octet with a leading zero (`010.0.0.1`), as the JSON Schema `ipv4` format does.
- `DateTime` (and so `Format('date-time')` and `Format('iso-datetime')`) accepts a leap second only when the
  time, converted to UTC by applying its offset, is 23:59:60, as the JSON Schema `date-time` format does. Any
  date qualifies. `2016-12-31T18:59:60-05:00` and `2016-12-31T23:59:60.5Z` pass. `2020-06-15T12:30:60Z` and
  `2016-12-31T23:59:60+01:00` are now refused. Axiform's `iso-datetime` changes the same way.

## [0.1.1] — 2026-10-22

A documentation release. No runtime or API changes — this patches the docs the npm page serves and the
tooling that keeps them honest.

### Fixed

- The published README's examples imported `toolSchemaForMethod` and `toolSchemaFrom` from the package
  root, but the 0.1.0 surface curation moved the projections to `adorn/schema` (and the observation reads
  to `adorn/observe`). Every documented import now names the correct entry point.

### Changed

- Repositioned the framing around **contract-driven development**: the README, the package description, and the
  website now lead with the contract as the project's identity, with the LLM tool schema presented as one
  derived consumer (the most unforgiving one) rather than the headline. No surface or behaviour changed.
- The README is now a lean overview; the full reference lives in topical guides under `docs/`
  (decorators, schemas, functional API, observability, add-ons). Internal decision-log codes and the
  pre-publish "not yet on npm" caveats are gone, and the artifacts table names real entry points.
- Corrected the 0.1.0 entry below (the provider profile, optional metadata, co-equal descriptor API) and
  the decorator-roadmap naming: TC39 standard decorators are at Stage 2.7, so the planned adapter is
  `adorn/standard`, not `adorn/stage3`.

### Added (repo tooling, not shipped in the package)

- Executable-docs CI: every `import … from 'adorn…'` in the README and guides is typechecked against the
  **packed** artifact under ESM/NodeNext, CJS/Node16, and bundler consumer fixtures, so a documented import
  cannot drift from the published surface again.
- A pre-commit hook (`npm run hooks`) that runs Prettier on staged files.

## [0.1.0] — 2026-10-18

First public release — contracts as data for TypeScript. One declaration is the single source for
runtime validation, JSON Schema, an LLM tool schema, documentation, and observability, so they don't
drift by construction.

### Added

- **Contract core** — parameter, field, and method decorators that record reified constraint
  *descriptors* (an identity plus JSON-serialisable params, with the predicate derived from those
  params), installed and enforced by `@Contract()` / `@Validate()`. Field and method-parameter
  inheritance: a subclass strengthens, never weakens.
- **Constraint vocabulary** — numeric and string constraints (length, pattern, and the validating
  formats `@Uuid` / `@DateTime` / `@Ipv4` / `@Format`), `@OneOf` / `@Const` membership, and the
  compositional `@ArrayOf`, `@Dictionary` (open maps), `@Shape` (class-backed DTOs), the `Fields`
  descriptor (optional-aware object literals), and `@Nullable`. Author your own with `defineConstraint`.
- **LLM tool-calling** — `toolSchemaForMethod` (from a decorated method) and `toolSchemaFrom`
  (descriptor-first, so a per-session enum needs no class) emit the prescriptive `parameters` object a
  function-calling API expects; the same declaration validates the model's reply. Both take
  a provider profile (`{ provider: 'openai', strict: true }`) to emit OpenAI-strict-compatible schemas
  (recursive; nullability lives in the declaration). The output was round-tripped end-to-end through OpenAI `gpt-4o-mini`.
- **Imperative validation** — `Verify.that` (throws) and `Verify.check` (non-throwing; narrows
  `unknown` to the constraint's output type, with the failing `path` and `expected` on a violation).
- **Pre / postconditions** — `@Requires` (cross-parameter precondition), `@EnabledWhen` (state-reading
  enabledness guard that receives the instance), `@Ensures` (closure postcondition), and `@Returns`
  (reified, projectable postcondition).
- **Functional surface** — `contract(spec, fn)` enforces params / requires / ensures / returns (sync and
  async) on a plain function with no class or decorator; `violationFromCheck` feeds a functional refusal
  into the same observation stream.
- **`adorn/test`** (subpath export, optional `fast-check` peer) — property-based testing derived from
  the contract: `fuzzMethod` / `fuzzClass` / `fuzzFunction` (and async variants) with sound generation
  (generate only inputs the contract accepts, or decline and say so), including object / composite
  generation, plus `fuzzSequence`, a stateful call-sequence tester that respects `@EnabledWhen`.
- **`adorn/otel`** (subpath export, optional `@opentelemetry/api` peer) — `createOtelSink()` maps the
  observation seam onto OpenTelemetry spans, a duration histogram, and value-free violation events.
- **Projections & CLI** — Markdown documentation, descriptive JSON Schema (draft 2020-12), the
  prescriptive tool schema, and a telemetry / privacy-review report; the `adorn` CLI
  (`docs` / `schema` / `check`).
- **Observability & safety** — a neutral, zero-dependency observation seam; safe-by-default redaction
  (`@Sensitive` / `@Telemetry`) that redacts adorn's own emissions with no annotation required; and a
  build-time sensitive-flow detector.

### Notes

- The only runtime dependency is `tslib`.
- Two co-equal authoring paths. Decorator *syntax* needs only `experimentalDecorators` —
  `emitDecoratorMetadata` is optional and purely cosmetic (it fills an inferred `Type` column in generated
  docs, nothing more). The same constraints are equally usable directly (`Verify.check`, the `*Contracts`
  namespaces and the `Contracts` facade, `contract()`, `toolSchemaFrom`) with no compiler flags — a
  co-equal authoring path, not a fallback.
- The root `adorn` is the authoring surface; the projections, registry introspection, observation
  plumbing, and privacy review are grouped onto curated subpath exports (`adorn/schema`,
  `adorn/introspection`, `adorn/observe`, `adorn/privacy`) so a consumer imports only what it uses.
- The add-ons ship inside the package as subpath exports (`adorn/test`, `adorn/otel`); importing the
  package root never loads them or their peers.
- Shipped `.d.ts` files compile under a consumer's `strict: true`; the library itself builds with
  `strict: true`.
- Published from GitHub Actions via npm Trusted Publishing, with provenance.

[0.5.0]: https://github.com/natwhite/adorn/releases/tag/v0.5.0
[0.4.0]: https://github.com/natwhite/adorn/releases/tag/v0.4.0
[0.3.0]: https://github.com/natwhite/adorn/releases/tag/v0.3.0
[0.2.0]: https://github.com/natwhite/adorn/releases/tag/v0.2.0
[0.1.1]: https://github.com/natwhite/adorn/releases/tag/v0.1.1
[0.1.0]: https://github.com/natwhite/adorn/releases/tag/v0.1.0
