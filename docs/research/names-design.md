# Explicit parameter names: design proposal for 0.5.0

Lane NAMES-DESIGN, 2026-11-28. Status: proposal for owner approval. Read-only on the repo. Experiments are in
`scratchpad/names-exp/` (`tool.ts`, `obs.ts`, `defaults.ts`, `declared.ts`, `parse.js`, `proto.js`, `build.js`),
built with the repo's esbuild against the current `dist/` (rebuilt 2026-11-28 20:49, after the last commit).

## Summary of recommendations

| Question | Recommendation |
| --- | --- |
| Where a name lives, functional path | A slot key: `{descriptor, name?, optional?}`. A bare-descriptor slot has no name. |
| Where a name lives, decorator path | A dedicated record-only parameter marker, `@Name('location')`. No name option on constraint decorators and no `@Validate({params: [...]})` list. The `@Telemetry.value(name)` / `.redact(s, name)` name argument goes away (one meaning, one spelling); `@Telemetry.result(name)`, whose name nothing reads, goes too. |
| Precedence | One rule: **a parsed name may label; only a declared name may key.** Keys are tool-schema property names and `required`, the snapshot's `name`, and the diff's name positions: declared only. Labels are violation messages, facts `parameterName`, docs, the telemetry report, and observation / OTel names: declared, then a trustworthy parsed name, then nothing (or `arg{i}` where a string is needed). |
| Missing name in a tool schema | `toolSchemaForMethod` throws a `TypeError` naming each projected position that has no declared name and the fix. No opt-out in 0.5.0 (adding one later breaks nobody). |
| Detecting minification | No runtime heuristic. A tool schema needs declared names, so it cannot be minified wrong. Build-time checks go to the lint (a rule that a declared name agrees with the source name, and a rule that a tool method's parameters are named, with an autofix). |
| Validation | `^[A-Za-z_][A-Za-z0-9_]*$`, at most 64 characters, never `__proto__`, unique within one signature (inherited declarations included). Refused at declaration. The same check applies to `toolSchemaFrom` keys. |
| Snapshot | `ParamSnapshot.name?: string`, declared names only. |
| Diff | Strict default: renaming or removing a declared name is `breaking` (new band `'name'`); adding one is `compatible`. Opt-out `{calls: 'positional'}`. Parsed names never take part. |
| `toolSchemaFrom` | Unchanged, except that keys are validated and a `ToolParamSpec` that carries `name` must equal its key, so a named slot literal can be shared between `contract()` and `toolSchemaFrom`. |
| Separable | `toolSchemaForFunction(fn | spec)`: a tool schema projected from a `contract()` function's named slots. |

## 1. Current behaviour, with evidence

### 1.1 Where names come from

`DecoratorFactory.getParamNames` (`src/Core/common.ts:13-17`) regex-parses `func.toString()`. Its consumers:

| Consumer | Site | Use |
| --- | --- | --- |
| Parameter weave messages and facts | `ParameterDecoratorFactory.ts:365`, `:403`, `:541-547` | `Class.m(a, b) parameter 'a'`; `facts.parameterName` |
| Registry capture (BUG-14) | `ParameterDecoratorFactory.ts:392`, `captureSignature` `:662-693` -> `setParameterMetadata` (`ContractRegistry.ts:1567`) | `ParameterContract.name` (`ContractRegistry.ts:86`), which every projection reads |
| Tool schema keys | `schema.ts:420-423` | `parameter.name`, else `arg{index}` |
| Docs | `docs.ts:354-359`, `:427` | `name`, `nameRecovered`, signature |
| Telemetry report | `telemetry.ts:175`, `:183-184` | `recovered || explicit || arg{i}` |
| Observation / OTel | `ObservationBehavior.ts:144`, `:153` | `explicit || recovered || undefined`, then OTel attribute key `adorn.param.<name>` (`addons/otel/sink.ts:510-511`) and `adorn.violation.parameterName` (`:532-533`) |
| `@Log` | `Log.ts:125` | rendered argument list |
| Unmarked-parameter diagnostic | `ParameterDecoratorFactory.ts:509-527` | advisory (DEC-115/119) |

The functional path has no names. `checkSlots` passes `` `arg${i}` `` to `Verify.check` (`contract.ts:689`), and `paramFailure` builds facts with no `parameterName` (`contract.ts:482-487`). The snapshot carries no names at all (`ParamSnapshot`, `contractDiff.ts:112-122`). `toolSchemaFrom` gets its names from the object keys of `params` (`schema.ts:529-554`).

There is already one explicit-name hatch: `@Telemetry.value(name)` / `.redact(strategy, name)` (DEC-OBS-4, `Telemetry.ts:91-108`, `ContractRegistry.ts:332-333`). Only the observation path and the telemetry report read it.

### 1.2 A minified build renames a tool's parameters (experiment `tool.ts`)

This is the same class as `src/Projections/tool-schema.test.ts:24-33`, bundled with esbuild and adorn kept external, so only the user's code is minified.

Unminified:
```json
{"title":"WeatherTool.getWeather","type":"object",
 "properties":{"days":{"type":"number","minimum":1,"maximum":7},"location":{"type":"string","minLength":1},
               "unit":{"type":"string","enum":["celsius","fahrenheit"]}},
 "required":["location","unit","days"],"additionalProperties":false}
```
Minified (`--minify`):
```json
{"title":"a.getWeather","type":"object",
 "properties":{"n":{"type":"number","minimum":1,"maximum":7},"o":{"type":"string","enum":["celsius","fahrenheit"]},
               "s":{"type":"string","minLength":1}},
 "required":["s","o","n"],"additionalProperties":false}
```
In the same minified run:
- docs signature `a.getWeather(s, o, n)`, with `nameRecovered: true` for `s`, `o` and `n`. The docs model claims it recovered names that it did not.
- violation message `a.getWeather(s, o, n) parameter 's' ...`, and `facts.parameterName: "s"`.
- the functional `contract()` message reads `Value Error: arg0 expected a non-empty string ...`, minified or not, and its facts have no `parameterName`.

`--keep-names` does not help. It keeps the class name (the title goes back to `WeatherTool.getWeather`) but not the parameter names: the signature stays `WeatherTool.getWeather(s, m, n)`. A minifier does not rename parameters consistently either: the second run produced `s, m, n` where the first produced `s, o, n`. So the parsed names are not even stable between two builds of the same source.

### 1.3 The parse is wrong without minification too (experiments `parse.js`, `defaults.ts`)

`getParamNames` on edge cases:
```
defaultCall        function (a, b = Math.max(1, 2), c)   -> ["a","b","2"]
destructured       function ({a, b}, c)                  -> ["{a","b}","c"]
rest               function (a, ...rest)                 -> ["a","...rest"]
arrowNoParens      x => x                                -> []
```
End to end, unminified: `find(@NotEmpty() query, @Optional() @GreaterThan(0) limit = Math.max(10, 1), @Optional() @NotEmpty() cursor?)` projects the tool schema
```json
{"properties":{"1":{"type":"string","minLength":1},"limit":{...},"query":{...}},"required":["query"], ...}
```
The `cursor` parameter is named `"1"`. Recording a parsed name onto a decorated position is unconditional, even when `isTrustworthySignature` rejects the list (`ParameterDecoratorFactory.ts:683-690`).

### 1.4 The telemetry report and the emitted event disagree (experiment `obs.ts`)

Take `@Observe() transfer(@NotEmpty() @Telemetry.value('accountId') accountId: string)`. Minified, the telemetry report (`adorn/privacy`) names the position `"a"`, while the observation event names it `"accountId"`. The cause is two precedence orders: `telemetry.ts:184` puts the recovered name first, and `ObservationBehavior.ts:153` puts the explicit name first. That is a drift bug in the 0.4.0 code, independent of this proposal, and should be logged in `docs/ISSUES.md`.

### 1.5 Two smaller defects the validation closes

- `toolSchemaFrom` with an own key `__proto__` (from `JSON.parse` or `defineProperty`) puts it in `required` but drops it from `properties`, because `properties['__proto__'] = ...` sets the prototype. Output (`proto.js`): `{"properties":{"query":{...}},"required":["__proto__","query"], ...}`, an unsatisfiable schema.
- Two positions that parse to the same name overwrite each other in `properties` and duplicate in `required` (`schema.ts:438`, `:445`). This is by inspection; the `defaultCall` shape produces it.
- `@Telemetry.result(name)` has no effect: the return value is always emitted with `name: 'return'` (`ObservationBehavior.ts:235-248`), and the report always says `'return'` (`telemetry.ts:192`). It is a claim nothing honours.

### 1.6 Who uses what

The real consumers build tool schemas with `toolSchemaFrom`, whose names are object keys: AiVoiceAgent-node `src/llm/tools.ts:64-69`, and job-agent `src/agent/decide.ts:49`, `review.ts:24` and `apply/*`. `toolSchemaForMethod` appears only in examples and job-agent's `probe/adorn-probe.ts:86`. Making `toolSchemaForMethod` strict therefore costs little in practice.

## 2. Where an explicit name lives

### 2.1 Functional path: a slot key (recommended)

```ts
export type ParamSlot =
    | AnyDescriptor
    | {
          readonly descriptor: AnyDescriptor | ReadonlyArray<AnyDescriptor>;
          readonly optional?: boolean;
          readonly name?: string;      // new
      };
```
`SLOT_KEYS` (`contract.ts:504`) gains `'name'`, and the normalised `Slot` gains `name?: string`. Options weighed:
- **Slot key (chosen).** The name sits at its position, so it cannot fall out of alignment. It is the shape `FieldSpec` and `ToolParamSpec` already use (DEC-118: one literal means one thing in all three places).
- **A spec-level `names: [...]` list (rejected).** It is a second list beside `params` that can drift in length and order. DEC-118 rejected a spec-level `optional: [i]` list for the same reason.
- **Reading the wrapped function's `toString()` (rejected).** That is the heuristic this proposal exists to remove.

A bare-descriptor slot has no name. That is fine for a positional function. A name is required only where it becomes a key (section 3): `toolSchemaForFunction` refuses an unnamed slot. `contract()` itself does not require names. Requiring them everywhere would put a label on every callback for no reader.

### 2.2 Decorator path: a dedicated `@Name('x')` (recommended)

```ts
@Contract()
class WeatherTool {
    @Tool('Look up a weather forecast.')
    getWeather(
        @Name('location') @NotEmpty() location: string,
        @Name('unit') @OneOf(['celsius', 'fahrenheit']) unit: string,
        @Name('days') @GreaterThanEqual(1) @LessThanEqual(7) days: number,
    ): string { ... }
}
```
- **`@Name` (chosen).** It is a record-only, index-keyed, own-scoped band, the twin of `@Describe` (`ContractRegistry.ts:2286-2400`), so it is minification-safe the same way. It says one thing.
- **A name option on constraint decorators (rejected).** Constraints stack, so a position would have several places to spell its name, and they could disagree.
- **`@Validate({params: [...names]})` (rejected).** It is a positional list beside the signature that can drift in count and order (DEC-116 rejected an explicit key list for `@Shape` on the same grounds). `@Contract()` is per class, so it cannot carry a per-method list at all.
- **Keep the `@Telemetry.value(name)` hatch and add `@Name` (rejected).** That is two spellings of one meaning, with the drift section 1.4 shows. **Remove the name argument** from `value()` and `redact()`. Passing a string to `value()` throws, naming `@Name('x') @Telemetry.value()`. Remove `result(name)` (section 1.5).

`@Name` does not type a parameter. Under DEC-119 a parameter carrying only markers is untyped, so `@Name` joins `@Optional`/`@Default`/`@Describe`/`@Sensitive`/`@Telemetry` in the list of markers whose position must also be typed (the TYPED-PARAMS installer check). On a constructor parameter it records under the constructor key, as `@Telemetry` does (`Telemetry.ts:64-76`); coordinate with CTOR-DESIGN.

Inheritance: own-most declaration wins (as `@Describe`). A subclass may rename a position, and the diff reports it (section 5).

Spelling across both paths: the meaning is "the name callers and projections use for this position". It is spelled `name` in a slot and `@Name` on a parameter, as `optional` / `@Optional()` already are.

## 3. Precedence: "a parsed name may label; only a declared name may key"

The parse is a source-text heuristic. DEC-115 and DEC-119 already demoted it to an advisory diagnostic that never sets the signature. The same line applies here:

| Surface | Kind | Resolution |
| --- | --- | --- |
| `toolSchemaForMethod` property keys and `required` | key | declared only; a missing name throws |
| `toolSchemaForFunction` (separable) | key | slot `name` only; a missing name throws |
| `ContractSnapshot.params[i].name` | key | declared only; never parsed |
| `contractDiff` name positions | key | declared only |
| Violation messages (both paths) | label | declared, else trustworthy parsed, else `arg{i}` |
| `ViolationFacts.parameterName` | label | declared, else trustworthy parsed, else absent |
| Docs `ParameterDoc` | label | `name` plus `nameSource: 'declared' \| 'parsed' \| 'none'`, replacing `nameRecovered` (which reported `true` for `s`) |
| Telemetry report, observation `name`, OTel `adorn.param.<name>` | label | declared, else trustworthy parsed, else index (the 1.4 drift goes away because there is one resolver) |

**One resolver.** Add `parameterNameOf(target, key, index): {name, source: 'declared' | 'parsed'} | undefined` in Core. It reads the `@Name` band first, then the parsed name recorded at install. Every projection and both weaves read it, so section 1.4's drift cannot recur. The registry stores the parsed name separately (`parsedName`) and never presents it as declared.

**Trustworthy parse only.** When `isTrustworthySignature` fails (any non-identifier entry, as in section 1.3), no parsed name is used anywhere. Today the bad list is still written onto decorated positions (`ParameterDecoratorFactory.ts:684`). Messages and the registry still agree (both read `arg2`), which is the property BUG-14 needs. Quoting `"1"` serves nobody.

**Options weighed for the tool schema:**
- (a) Declared over parsed, everywhere, additive. Rejected: it fixes nothing by default. A minified build still ships `s, o, n` silently.
- (b) Declared required for keys, parsed allowed for labels. **Chosen.** Tool schemas and stored artifacts become correct by construction, and prose keeps its convenience.
- (c) Remove `toString()` entirely. Rejected for now: docs and messages for unminified server code would lose names unless every parameter carries `@Name`. It is the cheap next step if the owner wants it: only label surfaces would change.
- An opt-out `toolSchemaForMethod(C, m, {names: 'parsed'})`. **Not built.** It would keep the heuristic in the one place it causes harm. Adding it later breaks nobody.

**Minification detection.** A runtime check ("every name is at most 2 characters") was considered and rejected. It is a heuristic with false positives (`(x, y)`), and minified builds run with `NODE_ENV=production`, where development diagnostics are silenced (`ContractDiagnostics.ts:168`), so it would fire least where it matters. Under (b) the tool schema needs no detection. The source has the real names at build time, so detection belongs to the lint (section 8).

**OPEN (owner).** OTel attribute keys `adorn.param.<name>` are keys to a dashboard. Under (b) they stay labels: a parsed name is used, so a minified build emits `adorn.param.s` unless the parameter carries `@Name`. The strict alternative is declared, else index (`adorn.param.0`). It changes today's unminified keys for every `@Telemetry.value()` user who has not declared a name. Recommendation: keep it a label for 0.5.0 and document "declare `@Name` on every disclosed parameter in a minified build".

## 4. Validation

`assertParameterName(name, where)` is shared by `@Name`, `slotsOf` and `toolSchemaFrom`:
- A non-empty string matching `^[A-Za-z_][A-Za-z0-9_]*$`, at most 64 characters. It is a safe JSON property name for every provider profile, an OTel attribute-key segment and a JS identifier. `$` is left out (it is unusual in tool argument names and is not portable as an attribute segment). The pattern can be relaxed later without breaking anyone.
- Never `__proto__`. The pattern admits it, and it is refused by name (section 1.5).
- Unique within one signature: across slots in `slotsOf`, and across the effective `@Name` declarations of a method at install, inherited ones included. A duplicate names both positions.
- Two `@Name` on one position at one level is refused (two spellings of one fact).
- `toolSchemaFrom`: every key passes `assertParameterName`. A `ToolParamSpec` with a `name` must equal its key.

All of these are `TypeError`s at declaration or install, never at call time.

**A missing name in a tool schema** is a `TypeError` naming each position and the fix:

```
toolSchemaForMethod: WeatherTool.getWeather has parameters with no declared name: 0, 2. A tool schema keys
each parameter by name, and a name read from the method's source is renamed by a minifier (DEC-124). Fix:
add @Name('...') to each, e.g. @Name('location') @NotEmpty() location: string.
```

`arg{index}` disappears from tool schemas. Today it is the fallback for a `@Describe`-only position with no contract entry (`schema.ts:420-423`).

## 5. Stored forms and the diff

- **Snapshot.** `ParamSnapshot.name?: string`, written only for a declared name. For a decorated method it is read from the install facts (DEC-120: the snapshot states what was installed), so the installer records the resolved declared names there. The format tag stays `adorn.contract/1`: the format shipped in 0.4.0, the field is optional, and `validated` ignores unknown keys (`contractDiff.ts:315-344`), so the field is additive. `validated` gains a check that `name`, when present, passes `assertParameterName` and is unique.
- **Facts.** `ViolationFacts.parameterName` keeps its type and stays optional. The functional path now fills it from a slot name.
- **Normal form.** Names are not part of a descriptor and do not enter `normalise` / `sameNormalForm`. They are position metadata, like `optional`.
- **Diff.** A rename does not change what a positional call is accepted with, but a named caller (a model sending tool arguments) breaks. Options:
  - (a) Ignore names. Rejected: it misses the tool-schema break this whole proposal is about.
  - (b) Always breaking, whatever the caller. Too strong only for someone who declared names and calls positionally.
  - (c) **Chosen: strict default with an opt-out.** A new band `'name'` with `index: i`. When the old version declares a name at `i` and the new one declares a different one or none: `breaking`, `direction: 'renamed-input'`, `witness: {name: {before: 'location', after: 'city' | null}}`. A name added where there was none is `compatible`. `contractDiff(a, b, {calls: 'positional'})` skips the band, with `reason: 'positional callers'`.
  - Only declared names take part, so the strict default bites only someone who declared names, which is opting into names being part of the contract. A reorder that keeps the names reads as two renames, which is a conservative `breaking`, never a false `compatible`.

## 6. Interaction with `toolSchemaFrom` and `toolSchemaForMethod`

- `toolSchemaForMethod`: keys come from `parameterNameOf(...).source === 'declared'` only, otherwise it throws (section 4). Output for the class in section 2.2, the same minified or not, apart from `title` (prototype `declared.ts`, which records declared names into the existing registry field: the minified run gives identical `properties` and `required`, and title `S.getWeather`):
  ```json
  {"title":"WeatherTool.getWeather","description":"Look up a weather forecast.","type":"object",
   "properties":{"days":{"type":"number","minimum":1,"maximum":7},"location":{"type":"string","minLength":1},
                 "unit":{"type":"string","enum":["celsius","fahrenheit"]}},
   "required":["location","unit","days"],"additionalProperties":false}
  ```
- `toolSchemaFrom`: unchanged except for key validation and the `name === key` rule. That rule lets one named slot literal feed both a function and a schema:
  ```ts
  const location = {descriptor: C.string.notEmpty(), name: 'location'} as const;
  const days = {descriptor: [C.number.greaterThanEqual(1), C.number.lessThanEqual(7)], name: 'days', optional: true} as const;
  const weather = contract({params: [location, days]}, (location: string, days = 3) => ...);
  toolSchemaFrom({name: 'weather', params: {location, days}});
  // {"title":"weather","type":"object","properties":{"days":{"type":"number","minimum":1,"maximum":7},
  //  "location":{"type":"string","minLength":1}},"required":["location"],"additionalProperties":false}
  ```
- **Separable: `toolSchemaForFunction(fn | spec, options?)`.** It projects a `contract()` function's slots as `properties` keyed by slot `name`, with `required` taken from `optional`, through the same `mergeFragments` / `tightenObjects` / `strictifyForProvider`. That makes the bridge slot-design §B.3 called out of scope possible (`docs/research/slot-design.md:309`). With a reader in place, DEC-118's refusal of slot `description` / `default` could lift, since a projection would then honour them. That is a separate decision. Argument mapping (named arguments to a positional call) stays the caller's job.
- **Adjacent, OPEN.** The tool `title` uses `constructor.name` (`schema.ts:383`, `:450`) and degrades too (`a.getWeather`). `--keep-names` fixes it, and providers take the function name separately. The proposal is a `ToolSchemaOptions.title` override, not a new marker.

## 7. Migration and breaking parts

Breaking (pre-1.0, CHANGELOG lines):
1. `toolSchemaForMethod` throws for a projected parameter with no `@Name`. Migration: add `@Name('<param>')` to each parameter of a tool method. The lint autofix (section 8) does it mechanically.
2. The `@Telemetry.value(name)` / `.redact(strategy, name)` name argument and `@Telemetry.result(name)` are removed. Migration: `@Name('x') @Telemetry.value()`.
3. `ParameterDoc.nameRecovered` is replaced by `nameSource`.
4. `ParameterContract.name` now means "declared". The parsed name moves to `parsedName`. Read names through `parameterNameOf`.
5. An untrustworthy parse no longer names decorated positions (messages read `arg{i}` where they used to quote fragments such as `{a` or `1`).

Additive: slot `name`, `@Name`, `ParamSnapshot.name`, the diff band `'name'` with `{calls}`, and facts `parameterName` on the functional path.

## 8. Lint (with `docs/research/ts-lint-research.md`)

Two rules for the lint lane. Both are syntactic, so they work without type information:
- `name-agrees-with-source` (warn): `@Name('x')` on a parameter whose identifier is `y`. The fix renames one of them. It catches drift between the declaration and the code.
- `tool-parameters-named` (error): a method passed to `toolSchemaForMethod`, or carrying `@Tool`, has a parameter with no `@Name`. The autofix inserts `@Name('<identifier>')`. The lint is the one place that has real names at build time, so this is the correct form of the minification check.

## 9. Build plan

DEC numbers (DEC-122 is taken by FORMAT-ARBS):
- **DEC-123**: explicit parameter names: `@Name`, slot `name`, `parameterNameOf` (one resolver), validation, the trustworthy-parse rule, and the telemetry hatch folded in (fixes the section 1.4 drift).
- **DEC-124**: tool schemas key on declared names only: the strict `toolSchemaForMethod` and `toolSchemaFrom` key validation (`__proto__`, `name === key`).
- **DEC-125**: names in the snapshot and the diff (band `'name'`, `{calls: 'positional'}`).
- **DEC-126** (separable): `toolSchemaForFunction`.

Files:
- new `src/Markers/Name.ts`
- `src/Core/ContractRegistry.ts` (name band; `parsedName`)
- new `src/Core/parameterNames.ts` (`assertParameterName`, `parameterNameOf`)
- `src/Core/common.ts` (`getParamNames` returns `[]` for an untrustworthy list; `isTrustworthySignature` moves here)
- `src/Adapters/legacy/ParameterDecoratorFactory.ts` and `ContractInstaller.ts` (resolver, uniqueness at install, `@Name` in DEC-119's marker list, names in the install facts). **These files belong to the TYPED-PARAMS lane: build after it merges.**
- `ObservationBehavior.ts`, `MethodDecorators/Log.ts`
- `Telemetry/Telemetry.ts`, `Core/telemetryDisclosure.ts`
- `Functional/contract.ts` (`SLOT_KEYS`, `Slot.name`, uniqueness, `checkSlots` message and facts, `composeSlot`: the outer name wins, the inner one is used when the outer has none)
- `Projections/schema.ts`, `docs.ts`, `telemetry.ts`, `contractDiff.ts`
- `index.ts` (`Name` export; public-surface count +1)
- docs: `decorators.md:460` rough edge, `functional-api.md`, `schemas.md`, `contract-diff.md`, telemetry/privacy, `README.md:215`; on the website, the rough-edges list and the reference data entry for `Name` with `module: 'adorn'`.

Tests:
- new `test/parameter-names.test.ts`: `@Name` recording; every validation refusal; own-most wins; `@Name` alone untyped under DEC-119; messages and facts on both paths; the untrustworthy parse giving `arg{i}`.
- new `test/minified-names.test.ts`: bundles a fixture in-process with the esbuild in `node_modules`, `minify: true`, and asserts tool-schema keys equal the declared names, that an undeclared parameter throws, and that the telemetry report equals the observation event name.
- tool-schema tests: the strict throw, the section 2.2 output, `__proto__` and `name === key`.
- `test/contract-diff.test.ts`: rename, removal, addition, `{calls: 'positional'}`, stored JSON round trip, a malformed stored `name`.
- `test/param-slots.test.ts`: slot `name`, duplicates, composition.
- docs `nameSource`.
- Each fix is checked against a revert.

Effort: DEC-123 M, DEC-124 S, DEC-125 S–M, DEC-126 S. About 1.5 lane-days in total, plus the docs and website pass.
