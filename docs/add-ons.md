# Add-ons — `adorn/otel`, `adorn/test`, `adorn/eslint`, `adorn/effects` and `adorn/record`

[← README](../README.md) · [Decorators & contracts](decorators.md) · [Schemas & projections](schemas.md) · [Functional API](functional-api.md) · [Observability & privacy](observability.md)

The add-ons ship in the package as **opt-in subpath exports**: built into `dist`, reachable as `adorn/otel`,
`adorn/test`, `adorn/eslint`, `adorn/effects` and `adorn/record`, but importing the package root (`require('adorn')`) never pulls them — the core
runtime dependency stays `tslib` alone, asserted by the isolation tests. Each declares its heavy dependencies as
**optional peers** you install only when you use that entry point.

## `adorn/test` — property-based testing

```ts
import { fuzzClass } from 'adorn/test';
```

Property-based testing that derives `fast-check` generators from constraint descriptors. Its rule is **sound
generation**: produce only inputs the contract accepts, or *decline* and say so. It consumes the *same* functions
enforcement runs, so the oracle flags an input exactly when the enforced wrapper throws — an executably-pinned
no-drift property.

`fuzzSequence` extends this to **stateful** objects: it drives generated call sequences against one evolving
instance, skips calls whose [`@EnabledWhen`](decorators.md#contracts-pre--and-postconditions) guard says "not
enabled here", and checks that field invariants and postconditions survive every transition.

**The start state from the constructor** (DEC-130). An instance method needs a receiver. Pass `subject: () => new
Account(...)`, or leave it out when `@Contract()` wraps the class and its constructor is contracted (or takes no
parameters): `fuzzMethod`, `fuzzClass` and `fuzzSequence` then build each receiver as `new Account(...)` from
arguments generated from the constructor contract and filtered by its `@Requires`. The constructor arguments shrink
with the rest of the counterexample and are reported as `finding.constructorArgs` (redacted in the report, like
every counterexample). A constructor that throws is a `construction-crash` finding; one that leaves a field breaking
the class invariant is a `construction-invariant-violation`, checked by the oracle itself even when the wrapper's
`'assert'` checks are suppressed. A construction that refuses generated arguments is a generator defect, and the run
declines. A `@Contract()` subclass that is a class with no constructor member of its own is built from the arguments
its nearest contracted ancestor's constructor takes, since that is the constructor that runs. adorn reads that from
the class source (a constructor of its own with no parameters, such as `constructor() { super(10) }`, is not
inherited through), and declines when the source cannot say. A class adorn cannot construct (no
`@Contract()` wrapper, an uncontracted constructor with parameters, or one it inherits) still needs a `subject`, and a
given `subject` always wins.

**Free-function sequences — `fuzzSequenceOf` (DEC-192).** When the state is not a receiver but an **argument** — a
zero-class consumer whose write is `(store, args) => WriteResult` — drive it with `fuzzSequenceOf(commands,
{start, statePosition?})` (and `fuzzSequenceOfAsync`). `commands` is a set of [`contract()`](functional-api.md)
functions (or `{fn, arbitraries}`); `start()` makes a fresh state per sequence; `statePosition` (default `0`)
names the argument that carries the evolving state. Each enabled step splices the current state at that position
and runs the function, checking its `ensures`/`returns` survive every transition — the exact oracle, generation,
shrink and report machinery `fuzzSequence` uses, so the class path is unchanged and there is no second engine.
Enabledness comes from the new functional `enabledWhen` (below): the state is handed where the evaluator expects
`self`, so a not-enabled call is skipped (never a false positive) and a throwing guard is an
`enabledness-guard-throw` finding — identical to the class path. The state evolves by in-place mutation, as a
method mutates its receiver. **Per-position generators:** the state position is fed `start`, every other position
its own `params` slot or a caller arbitrary (`{fn, arbitraries}`, the sequence twin of `fuzzFunction`'s
`arbitraries`, for a value a contract cannot type).

**Functional `enabledWhen`.** A `contract()` spec may carry `enabledWhen: [(self, ...args) => boolean]` (or
`{predicate, description?}`) — the functional twin of the [`@EnabledWhen`](decorators.md#contracts-pre--and-postconditions)
method decorator, wired through the same `evaluateEnabledness` oracle (no drift). It is a **general runtime
primitive**: the installed wrapper evaluates it last in the pre-call gate with `self` = the call's receiver
(`this`), so a disabled free-function call behaves exactly as a disabled method call (a clean `false` is a
caller-blamed "Not enabled" routed through the violation policy; a guard that throws propagates unchanged). The
guard count shows on the function's `contractSnapshot` as `enabledWhen`.

**Implication premises.** An `Implies(p, q)` clause holds whenever `p` does not, so a run that never makes `p`
true never checks `q`. For every `Implies` in a relational `@Requires`/`@Ensures` (or `contract({requires,
ensures})`), the result's `premises` says on how many cases the evaluation reached the implication (`evaluated`)
and on how many of those its premise held (`held`), and a premise that never held adds a warning and a
`NEVER EXERCISED` line to the report. A nested implication is counted only where its clause gets to it: inside
another `Implies` only when the outer premise held, inside `Any` only when the earlier alternatives failed, so its
`evaluated` can be below the cases run; one under `Not` is marked `negated`. Closures cannot be read, so they are
listed in `premisesNotCounted` instead. `fuzzSequence` counts per command. `held` says how often the inputs reached
the consequent, not that the consequent is right.

**Determinism (opt-in).** `fuzzFunction(fn, {determinism: true})` (also `fuzzMethod`, `fuzzClass` and the async
twins) runs every case that passed the contract a second time, on a deep clone of its arguments and a fresh
`subject()`, and compares the two results structurally. A difference is a `nondeterministic-result` finding, kept
apart from contract findings: the body depends on something other than its arguments, such as time, randomness or
shared state. A difference that does not recur when the shrunk case is re-run is still reported as
`nondeterministic-result`, and says so. Arguments or results that are not plain data (class instances, `Map`s,
functions, `NaN`, `Date` subclasses, objects with symbol keys, accessors or frozen properties) are counted in
`result.determinism` as not cloneable or not comparable rather than guessed at. Like any finding, a determinism
finding ends the run, so the cases after it are not checked for contract findings. It doubles the calls, side
effects included.

**Boundary candidates.** When a relational clause compares an argument with a literal (`LessThan(Arg(0), 500)`,
`Equal(Arg(0, 'mode'), 'strict')`), the literal and its neighbours (499, 500, 501) are mixed into that argument's
generator, so edge cases come up early and an `Implies` premise that names a literal gets exercised. A candidate the
parameter's descriptors or the precondition refuse is never used. `result.boundaryCandidates` lists what was mixed in.
A time comparison (`TimeContracts.LessThan('timestamp', Arg(0), '2026-01-01T00:00:00Z')`) gives the literal and the
values one millisecond (one day, for a date) either side.

**What generates, and what declines.** Every generated value passes the descriptor's own predicate; where no sound
generator exists the position declines and `note` says why.

| Identity | Generates | Declines when |
| --- | --- | --- |
| numeric bounds, `integer`, `multipleOf`, lengths, `notEmpty` | from the params | the stacked bounds leave no value |
| `matches` | `fc.stringMatching`, or a filter when the regex has a flag fast-check cannot invert | the filter accepts nothing |
| `format` (`hex`, `lowercase-hex`, `digits`, `ascii-letters`, `e164-phone`, `iso-date`, `url-http`) | built from the format's definition, within stacked lengths | stacked lengths exclude every value (an `iso-date` is 10 characters) |
| `email` | built from the stated shape plus a curated set; a descriptor holding another pattern uses the curated set only | no curated address passes a non-canonical pattern |
| `uuid`, `ipv4` | `fc.uuid()` (both cases, nil and max), `fc.ipV4()` | never |
| `dateTime` | any offset and spelling, any fraction digits, leap seconds only at 23:59:60 UTC | never |
| `startsWith`, `endsWith`, `contains` | the literals laid into filler, with stacked lengths and a stacked character-class format's alphabet | the prefixes or suffixes disagree, or the literals laid end to end exceed `maxLength` (overlapping placements such as `StartsWith('ab')`, `EndsWith('bc')`, `MaxLength(3)` are not searched) |
| `time.date`, `time.timestamp`, `time.duration` | exact milliseconds within the bounds, in any accepted spelling; stacked ones over the intersection of their bounds | two kinds are stacked, or the stacked bounds do not overlap |
| `url` | a curated set over the allowed protocols | never |
| `oneOf`, `const`, `defined`, `function`, `arrayOf`, `nullable`, `dictionary`, `fields` | from the params, recursively | a required item or field declines, or nesting is too deep |
| any other identity | a broad base filtered by its predicate | the filter accepts nothing |

**Optional peer:** `fast-check`.

```bash
npm install --save-dev fast-check
```

## `adorn/otel` — OpenTelemetry sink

```ts
import { createOtelSink } from 'adorn/otel';
import { setObservationSink } from 'adorn';

setObservationSink(createOtelSink({ /* ... */ }));
```

An OpenTelemetry [`ObservationSink`](observability.md): `createOtelSink()` maps `scope` → an active span,
`completed` → a duration histogram, and `violation` → `recordException` + a value-free span event.

**Optional peer:** `@opentelemetry/api`.

```bash
npm install @opentelemetry/api
```

## `adorn/eslint` — build-time contract lint

A typescript-eslint plugin that moves adorn's refusals, and the contracts that would silently not be enforced, to
the editor and CI. It reads adorn's declared types (a parameter decorator is type-bearing when its type is adorn's
`AdornParameterDecoratorFn`) and adorn's exported names resolved through the checker, never a table of what a
decorator means. Several rules need type information, so the config must be typed:

```js
// eslint.config.mjs
import tseslint from 'typescript-eslint';
import adorn from 'adorn/eslint';

export default tseslint.config(
    ...tseslint.configs.recommended,
    {languageOptions: {parserOptions: {projectService: true, tsconfigRootDir: import.meta.dirname}}},
    adorn.configs.recommended, // or adorn.configs.strict, or ...adorn.boundary(['src/api/**', 'src/tools/**'])
);
```

Every message starts with its `ADN` id, the same id the runtime's [development diagnostics](decorators.md#development-diagnostics) carry
(`setContractDiagnosticsSink((message, {code}) => ...)`), in the catalogue a planned .NET analyzer set is to share.

| Rule | Id | `recommended` | `strict` | Reports |
| --- | --- | --- | --- | --- |
| `typed-parameters` | ADN0001 | error | error | a parameter of a contracted method with no type-bearing decorator (inherited ones count), including a defaulted or rest parameter the runtime can only warn about |
| `relation-in-signature` | ADN0005 | error | error | `Arg(i)` past the signature, or `Arg(i, 'path')` naming no property of the parameter's type |
| `optional-matches-ts` | ADN0008 | error | error, `{defaults: true}` | `b?: T` without `@Optional()`; a required parameter after an optional one; in strict, a TypeScript default without `@Default()` |
| `no-optional-on-required` | ADN0008 | warn | error | `@Optional()`/`@Default()` on a parameter TypeScript requires (the fix adds `?`) |
| `shape-fields-typed` | ADN0010 | error | error | a class used as an exact `@Shape` with an undecorated instance field, inherited ones included |
| `justify-opt-out` | ADN0099 | warn | error | `{extra: 'allow'}`, `extraArgs: 'allow'` or `disableGuardEnforcement()` without an `// adorn-allow: <reason>` comment; an `eslint-disable` of an `adorn/` rule without `-- <reason>` |
| `clause-below-validate` | ADN0501 | error | error | `@Requires`/`@Ensures`/`@Returns`/`@EnabledWhen` above `@Validate()` (the fix moves it below) |
| `contract-spec-shape` | ADN0502 | error | error | a `contract()` slot that is `null`, `undefined`, a hole, a closure or a bare array; required after optional; more parameters than slots; a defaulted parameter on a required slot |
| `installer-present` | ADN0503 | error | error | parameter constraints or clauses on a class with no `@Contract()` and a method with no `@Validate()` |
| `no-sensitive-to-adorn-sink` | ADN0505 | error | error | a `@Sensitive` value reaching one of adorn's emitters |
| `contract-coverage` | ADN0506 | off | error | an exported function, or a public method of an exported class, that takes input and has no contract |

`boundary(globs)` is `recommended` everywhere and `strict` (contract coverage included) on the given files.

**The effects preset** (DEC-140) is the static half of [the frame rule](#adorneffects--the-frame-rule): the `effects`
band sees only uses made through a capability bag, so this preset reports the other ways a step can reach the world.
It is a separate opt-in (off in `recommended` and `strict`), and judges a file that declares a contracted step (adorn's
`contract()` or `contract.checked()`, or `@Effects`, `@Contract`, `@Validate`, resolved through the checker); other
files are silent. `effectsFiles(globs)` judges every file the globs reach, for the helper modules a step calls into.

```js
export default tseslint.config(
    // ...the typed setup above
    adorn.configs.effects,
    adorn.effectsFiles(['src/steps/**']), // optional: modules with no step of their own
);
```

| Rule | Id | Reports, in a file that declares a contracted step |
| --- | --- | --- |
| `no-ambient-effect` | ADN0511 | `fs`, `child_process`, `net`, `http(s)`, `dns`, `os`, `timers`, `worker_threads` ... imported or required; `fetch`, `console`, `process` (`env`, `exit` ...), timers, `Date.now`/`new Date()`, `performance`, `Math.random`, `crypto`'s random draws, shared memory; one of these aliased or passed on. The message names the capability to use instead, or says there is none yet |
| `no-escape-hatch` | ADN0512 | `eval`, `Function` (also as a function's `.constructor`), a dynamic `import()`, `require` with a computed name or as a value, `vm`, `createRequire`, a native addon or `process.dlopen`, `WebAssembly`, computed access to the global object or the global object passed on, `Symbol.for('adorn.…')` (adorn's registry holds every bag's unguarded original) |
| `no-module-state` | ADN0513 | a module-level `let`/`var`; a `static` field that is not `readonly`; a write through a module-level binding from inside a function; a write to the global object or a built-in |
| `explicit-locale` | ADN0514 | `toLocaleString`, `localeCompare`, `Intl.*` with no locale; a date formatted with no `timeZone`; with types, a `Date`'s local-time reads (`getHours()`, `toString()`) |
| `no-recursion` | ADN0515 | a function that calls itself, directly or through other functions of the same file |
| `pure-clauses` | ADN0516 | a `requires`/`ensures` clause, or `@Requires`/`@Ensures`/`@EnabledWhen`, written in place, that writes outside itself or into its arguments |
| `effects-declared` | ADN0517 | a `contract()` spec with no `effects`, or a contracted method with no `@Effects` (`[]` for none) |

There is no `adorn-allow` for these: a step with an escape hatch has an unknown effect set, never an empty one. An
`eslint-disable` still silences any rule, so a CI that relies on the preset runs ESLint with `--no-inline-config` on
those files, or checks that no `adorn/` effects rule is disabled. A clean run is a static check of the files it
linted: code in a file it did not judge, reflection it cannot follow (`obj[name]()`), a library that reaches the world
for you, and native code are not seen, so it never proves that a step has no other effect.

**Opt-outs say why.** An opt-out of a strict default carries a reason in a comment the lint checks; the reason is
never stored in the contract:

```ts
import {ObjectContracts, StringContracts} from 'adorn';

// adorn-allow: the upstream webhook adds fields we do not read
const payload = ObjectContracts.Fields({id: StringContracts.NotEmpty()}, {extra: 'allow'});
```

A finding you keep on purpose is disabled with ESLint's own description: `// eslint-disable-next-line
adorn/installer-present -- <why>`.

**Optional peers:** `@typescript-eslint/utils` and `eslint` (typed linting also needs `typescript` and the
typescript-eslint parser, which `typescript-eslint` brings).

```bash
npm install --save-dev eslint typescript-eslint
```

---

Promoting any add-on to its own top-level `@adorn/*` package later remains an option, but is no longer
required to consume them.

## `adorn/effects` — the frame rule

A step may change, and read outside its inputs, only the world its contract declares (DEC-139). The core declares and
enforces the set: `contract({effects})` or `@Effects([...])`, each capability `{world, access, scope}` in adorn's
own effect vocabulary (`files`, `clock`, `randomness`, `environment`, `network`,
`observability`, ...; `read`, `write`, `create`, `delete`, `send`, `receive`; `{paths: ['results/**']}` or
`{unscoped: '<why>'}`). A step reaches the world through a capability bag its caller passes as a direct argument;
each use is checked against the declaration, and a use outside it fails the `effects` band, blamed on the callee. A
bag (or one of its members) found anywhere else in the call (inside an options object, an array or a Map, or in a
field of `this`, such as a constructor-injected `this.caps`) cannot be guarded, so the call fails the `effects` band
before it runs (`unguardedCapability`, DEC-142): pass the bag as its own argument.
This add-on supplies the Node capabilities. It has no dependency.

```ts
import {Contracts, contract} from 'adorn';
import type {Capabilities} from 'adorn';
import {nodeCapabilities} from 'adorn/effects';

const save = contract(
    {
        params: [Contracts.defined()],
        effects: [{world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}}],
    },
    (caps: Capabilities) => caps.files!.writeSync('results/out.txt', 'done'),
);

save(nodeCapabilities({files: {root: process.cwd()}})); // passes
// The same step writing 'other/x' throws: Effect not declared ... files create ... (DEC-139).
```

- **What is checked.** Writes semantics: a write to an undeclared place fails even if it writes back what was there;
  `write` (changing a file that exists) does not give `create` (making one), and each is done in the mode judged, so
  a second concurrent create of one file fails rather than overwrite it. File scopes match the resolved real path
  (links and junctions resolved first) against glob patterns under the files capability's root; a delete is judged
  by the entry it takes away (a link is its own place, not its target's). A path outside the root is outside every
  scope, `unscoped` included: `unscoped` means anywhere under the root of the files capability the caller passed,
  never beyond it. The Node capability refuses a write through a file with more than one name (a hard link: some
  name may lie outside the scope) and, on Windows, a path naming an alternate data stream (`notes.txt:x.log`); those
  refusals throw from the use, so the step fails in the body, and nothing is written. A network request does not
  follow a redirect: the 3xx comes back with `location`, and following it is a new request, checked against the
  declared hosts (an IPv6 host is written `[::1]` or `::1`, with or without a port). On Windows, environment
  variable names are matched without case. Preconditions and `old` captures receive the guarded bag, so their uses
  are judged too. A use still pending when the step settles did not finish in it, and fails; a use after it settled
  (a returned generator or closure that is called later) is refused. A refusal the step catches still fails the call.
- **Reaction and verdict.** The default policy refuses the use (it is not done) and throws; `'warn'` or a suppressing
  handler lets it go ahead, logged, and `contract.checked` still reports `band: 'effects'`. The band runs at every
  trust level: production mode and `disableGuardEnforcement()` do not strip it.
- **Declaring.** `effects: []` claims the step has no effects. An absent `effects` states nothing: nothing is
  checked, and the snapshot (`adorn.contract/1`, which gains an `effects` member) does not claim the set is empty.
- **The other worlds** (DEC-143). The bag also has `rows` (`get`, `query`, `put`, `remove`; the place is the table,
  and a `put` with no mode is judged as both `create` and `write`), `service` (`request`, judged by host as the
  network is), `messages` (`send`, `receive` on a channel), `secrets` (`read` by name), `programs` (`run` an
  executable, named as the step names it; what the program then does is not seen), `memory` (shared objects: `has`,
  `read`, `write` with writes semantics, `remove`) and `person` (`send`, `receive`; the place is the person named,
  in the words of the `people` scope, DEC-144). Names are matched
  exactly, case included. `nodeCapabilities` supplies `programs` (`execFile`, no shell, in a stated `cwd`, with this
  process's environment or, given `env`, exactly that one, DEC-189) and `memory` (a `Map` the caller owns); for the
  others the caller passes its own implementation to `capabilities()`.
- **A runtime that grants by path** (DEC-188). `nodeCapabilities({files: {root, readsRoot: false}})` never reads the
  root folder for a path with no link on the way: under Deno, read on each file a step uses and on the folder of each
  file it creates or removes is enough, and a file in the root that no step declares stays refused by the runtime.
  The places answered are the same as with the default.
  A `device` or `component` capability is refused at declaration (`not-enforced`): adorn has no capability whose uses
  it could check for either, so a contract that claims one is never accepted as if it were enforced.
- **What is not seen.** A step that reaches the world without the bag (importing `fs`, calling `Date.now` or
  `fetch`, `eval`, a dynamic `import()`) is not seen here; `adorn/eslint`'s effects preset (DEC-140) reports those
  channels in the files it judges, and a step that holds such an escape hatch has an unknown effect set, never an
  empty one. A bag must come from `capabilities()` or `nodeCapabilities()`: a plain object is not recognised. A bag
  reached through a closure, a module variable, a getter, a WeakMap or a private `#field` is not seen either; the
  search of the arguments and `this` stops after 100,000 objects and then fails the call rather than guess.

## `adorn/record` — a run's record and its replay

A diagnostic record of one run, and a replay that runs the code again against it (DEC-145 to DEC-149, written for Hence's
Adorn arm). The record holds values in the clear: it is for runs on synthetic data. A run on real data would need
redaction, which this add-on does not do.

- **`recordRun({bags, run, build, out})`**, the trusted bootstrap. It pins the enforcement mode (`'development'`) and the
  violation policy (`'throw'`), installs a recorder, makes a recording files bag per entry of `bags`, calls `run(bags)`
  (its number is the exit code; a throw is 1), and writes the record to `out` after the run, outside every recorded bag.
  `out` is opened exclusively before the run (DEC-148): a file already there, or one under a bag's root, refuses the run
  (`RecordRefused`) and nothing runs; the record is written through that descriptor, and a failure to write it throws.
  `openRecordFile` and `startRecording` are the same bootstrap in parts. A bag spec with `onlyRoles: true` reaches only
  the paths its `roles` name.
- **`remoteRun(channel)`** and **`serveRemote({recorder, bags})`** (DEC-148): the code runs in a child process; every world
  use it makes is asked of the host, which performs it on its own recording (or replaying) bags and records it there.
  What `contract()` reports is sent by the child: install `remoteRun`'s recorder with
  `setCallRecorder(recorder, {lock: true})` before the code is loaded, so it cannot be removed or replaced. A message the
  host cannot take makes the record incomplete. The transport (a pipe, the permission flags) is the caller's.
- **`createRecorder()`** and the core seam it implements, `setCallRecorder` in `adorn/observe` (DEC-145). Once
  installed, every `contract()` call reports its arguments before the first band, each band's verdict (held or failed,
  and how many clauses), each effects violation where the guard met it, and one terminal outcome after the last band.
  The value-free observation sink is unchanged and still sees no arguments. The decorator weave does not report.
- **`recordingCapabilities(inner, recorder, {bag, roles})`** (DEC-146): a bag that records every use of `files`,
  `clock`, `randomness`, `environment` and `observability`, and refuses to wrap any other member. A `files` probe the
  frame's own guard makes is marked `origin: 'guard'`.
- **`replay({record, run, mode, build})`** (DEC-147): runs `run` with bags that answer from the record and perform no
  write, then compares the new entries with the recorded ones. Calls are matched under their matched parent by step
  name; uses by owner call, bag, operation and occurrence. Classes: `ExtraRequest`, `MissingRequest`,
  `DifferentRequest`, `DifferentEffect`, `DifferentContract` (DEC-149: a call whose step ran under another contract),
  `Order`, `RecordGap`. A use the record cannot answer stops the run there; what it did not reach is unexamined, never
  missing. Strict mode (the default) reports the first divergence, lenient all. `partlyCompared` lists matched entries
  whose snapshots hold a class instance, found equal only as far as a snapshot reads. `startReplay` is the same in parts.
- **The out-of-process verifier** (DEC-168, DEC-169): `createVerifier`, `verifyRecord`, `callsOfRecord` and
  `snapshotDigest` read a `/2` record and re-judge each call's claimed verdicts, using the band evaluator
  `adorn/introspection` exposes (`loadStep`, `judgeBands`, `stepsOfModule`) — adorn owns the evaluator and the codec,
  the other process owns the format. `callAgain` re-runs a world-free step on a recorded call's arguments; `freezePlain`
  and `rawTargetOf` are exported for a runner that freezes and re-calls as record mode does; `remoteRun({isolate:
  true})` shares no object between an `effects: []` step and its caller.

```ts
import {recordRun, replay} from 'adorn/record';

const {exitCode, record} = await recordRun({
    bags: {io: {root: path.join(workDir, 'io'), roles: {'in/inputs.json': 'input', 'out/outputs.json': 'output'}}},
    run: bags => main(bags),
    build: {code: 'sha256:…', entry: 'main.ts', export: 'run'},
    out: path.join(workDir, 'adorn', 'record.jsonl'), // outside every bag's root, and not there yet
});
const result = await replay({record, run: bags => main(bags), build: {code: 'sha256:…', entry: 'main.ts', export: 'run'}});
// result.divergences: [] when the run did again exactly what it recorded.
```

The format, `hence.adorn-record/2` (DEC-149, DEC-170), is JSON Lines: a `header` (schema, the build identity, the bag manifest),
`absent` (`notOffered`: the nondeterminism sources no bag offers; whether the code reached one otherwise is not in it),
then `call` (with `contract`, a digest of the step's `contractSnapshot`), `verdict`, `effect.refused`/`effect.softened`, `return`/`throw`,
`input`/`output` and `world.read`/`world.write`/`world.probe` entries, and a `summary` (exit code, counts by kind,
complete or not). There is no wall time or duration in it. Format `/2` (DEC-170) adds what a verifier in another
process needs: a `throw` after the bands past the body carries `judged` (the result they were given); an asynchronous use
carries `pending` and a `world.done` entry says when it finished; a files use made by a bag that is the world itself says
where it was (`place`, or `outside: true`) and a write with no mode whether its file `existed`; and a runner may add
`verified` entries, a verifier's verdicts, before the summary. `readRecord` refuses a record whose framing is broken (a gap
in `seq`, no summary, counts that disagree, an incomplete trace) or that is `/0` or `/1`: that is never reported as a
divergence.
A snapshot reads an object's own enumerable members by descriptor: symbol keys are kept, an accessor is named and never
run, and a class instance is marked `opaque` (its private fields cannot be read).
