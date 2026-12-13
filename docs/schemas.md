# Schemas, projections & the CLI

[← README](../README.md) · [Decorators & contracts](decorators.md) · [Functional API](functional-api.md) · [Observability & privacy](observability.md) · [Add-ons](add-ons.md)

A contract is read once and *projected* many ways. Every projection reads the same registry data, so none of
them can disagree. This guide covers the projections (docs, JSON Schema, prescriptive tool schema, telemetry),
OpenAI strict mode, the registry read surface those projections walk, and the `adorn` CLI.

The projections live on the **`adorn/schema`** and **`adorn/privacy`** subpath exports; the registry reads live
on **`adorn/introspection`**. Each subpath also exports the TypeScript types for what it holds.

## Projections

The same registry read feeds every projection:

- **Docs:** `documentClass` · `documentContracts` · `documentFunction` → `renderMarkdown` · `generateMarkdown` · `renderFunctionsMarkdown`.
- **JSON Schema (draft 2020-12), descriptive:** `schemaForClass` · `schemaForContracts` → `serializeSchema` ·
  `generateSchema`. Degradation always goes toward the *weaker* true statement — an over-claiming schema is worse
  than none.
- **Tool schema, prescriptive:** `toolSchemaForMethod(Class, 'method', {description?, provider?, strict?})` — the
  flagship (`{ provider: 'openai', strict: true }` emits [OpenAI strict mode](#openai-strict-mode)). A sibling of
  `schemaForClass`, not a flag on it: `schemaForClass` under-claims (describe a value enforcement will *accept*),
  `toolSchemaForMethod` is tight (specify the object the producer must *send*; `required` +
  `additionalProperties: false`).
- **Telemetry / privacy review:** `telemetryForClass` · `telemetryForContracts` → `serializeTelemetry` ·
  `generateTelemetryReport`. A pure registry read reporting the disclosure each parameter/return carries — see
  [Observability & privacy](observability.md).

The projection model types (`ClassDoc`, `MethodDoc`, `ToolSchema`, `TelemetryReport`, …) are exported so a
consumer can type a variable holding one.

Four deliberate shape decisions the tool schema makes:

- **Property names are declared names** (DEC-124). Each parameter is keyed by its `@Name('...')`, and
  `toolSchemaForMethod` throws a `TypeError` naming every projected parameter that has none. A name read from the
  method's source is renamed by a minifier (differently in each build), so it never keys a property, and no
  `arg{i}` key is emitted either. The same class projects the same keys minified or not.
- **No `$schema`** — it is a `parameters` sub-schema, not a standalone document (`schemaForClass` still emits
  it).
- **`required` = "carries ≥1 constraint" minus `@Optional`** — sound, because adorn's predicates are total (a
  missing argument already fails at runtime), so `required` matches enforcement.
- **`additionalProperties: false`** — a method's parameter set is closed. This is the one keyword the tool schema
  asserts that runtime enforcement doesn't itself check, labelled honestly as producer-steering.

```ts
import {Contract, Name, NotEmpty, Between, Tool} from 'adorn';
import {toolSchemaForMethod} from 'adorn/schema';

@Contract()
class WeatherTool {
    @Tool('Look up a weather forecast.')
    getWeather(@Name('location') @NotEmpty() location: string, @Name('days') @Between(1, 7) days: number) {
        return `${location}:${days}`;
    }
}
toolSchemaForMethod(WeatherTool, 'getWeather').required; // ['location', 'days']
```

`toolSchemaFrom({params: {...}})` takes its names from the object keys, which follow the same rule as `@Name`
(`/^[A-Za-z_][A-Za-z0-9_]*$/`, at most 64 characters, never `__proto__`); a `ToolParamSpec` that carries a `name`
must be listed under it, so one named slot literal serves `contract()` and the schema. `toolSchemaForFunction(fn)`
(DEC-126) projects a `contract()` function, or a `ContractSpec`, from its slots, keyed by each slot's `name` and
refusing a slot without one:

```ts
import {contract, Contracts} from 'adorn';
import {toolSchemaForFunction} from 'adorn/schema';

const weather = contract(
    {
        params: [
            {descriptor: Contracts.string.notEmpty(), name: 'location'},
            {descriptor: Contracts.number.between(1, 7), name: 'days', optional: true},
        ],
    },
    function weather(location: string, days = 3) {
        return `${location}:${days}`;
    },
);
toolSchemaForFunction(weather, {description: 'Look up a weather forecast.'}).required; // ['location']
```

### Exact objects

`Fields({...})` is exact by default: once every declared field holds, the first own key that `fields` does not
declare is refused at its path, so `{id, debug}` fails `Fields({id})`. Its schema emits `additionalProperties:
false`, a statement about enforcement rather than producer-steering. A declared optional key is never extra.

```ts
import {ArrayContracts, NumberContracts, ObjectContracts, Verify} from 'adorn';

const items = ArrayContracts.ArrayOf(ObjectContracts.Fields({id: NumberContracts.Integer()}));
Verify.check(items, 'items', [{id: 1}, {id: 2, debug: true}]);
// {ok: false, path: [1, 'debug'], expected: "no field 'debug' (exact object with fields id)", ...}
```

Pass `{extra: 'allow'}` to let one object carry extra keys: `{id, debug}` then passes, and its schema emits no
`additionalProperties`. Openness belongs to the one `Fields` that opts out, not to the objects nested in it. The tool
schema closes every object anyway (producer-steering for an open one), so an open `Fields` reads the same there as
an exact one. `{extra: 'reject'}` is the same as passing no options.

### Any value, and a function

`ValueContracts.Defined()` (`Contracts.defined()`) accepts any value except `undefined` and projects to `{}`: every
JSON value is defined, so the fragment claims exactly what enforcement accepts. `ValueContracts.Func()`
(`Contracts.func()`) accepts a function and projects to `{not: {}}`: no JSON value is a function, so the fragment
accepts none (DEC-117). Both refuse a missing value, so a property carrying one is listed in `required`. A required
`Func()` property makes a tool a model cannot call, which is true of the function too; `Nullable(Func())` projects
to `{anyOf: [{not: {}}, {type: 'null'}]}`, exactly the `null` a JSON caller can send.

`@Shape(FieldClass)` is the same descriptor built from a class's declared fields, so all of the above holds for it:
it is exact by default, `@Shape(FieldClass, {extra: 'allow'})` opts out, and its schema carries `required` (every
declared field not marked `@Optional()`) and, when exact, `additionalProperties: false`. A class field with no field
decorator is not part of the shape (see [decorators](decorators.md)).

### String and time fragments

Each descriptor emits the strongest fragment that never claims more than its check enforces. Where no keyword
says exactly what the check does, the fragment says less and enforcement does the rest:

```ts
import {StringContracts as S, TimeContracts as T} from 'adorn';
import {toolSchemaFrom} from 'adorn/schema';

toolSchemaFrom({
    name: 'book',
    description: 'Book a slot.',
    params: {
        email: S.Email(),
        startsAt: T.Timestamp({min: '2026-01-01T00:00:00Z'}),
        day: T.Date(),
        ref: S.StartsWith('BK-'),
        phone: S.Format('e164-phone'),
    },
});
// {title: 'book', description: 'Book a slot.', type: 'object',
//  properties: {
//    day: {type: 'string', format: 'date'},
//    email: {type: 'string', format: 'email'},
//    phone: {type: 'string', pattern: '^\\+[1-9][0-9]{1,14}$'},
//    ref: {type: 'string', pattern: '^BK-'},
//    startsAt: {type: 'string', format: 'date-time'},
//  },
//  required: ['email', 'startsAt', 'day', 'ref', 'phone'], additionalProperties: false}
```

- `Email()` emits `format: 'email'`. *Changed after 0.1.1:* it used to emit a `pattern`.
- `StartsWith` / `EndsWith` / `Contains` emit an anchored, escaped `pattern`, or only `type` when the literal
  holds a character outside the Basic Multilingual Plane.
- The named formats `hex`, `lowercase-hex`, `digits`, `ascii-letters` and `e164-phone` emit their exact
  `pattern`; `iso-date` emits `format: 'date'`; `url-http` emits only `pattern: '^https?://'`, since
  `format: 'uri'` would accept less than the check does.
- `MinLength` / `MaxLength` emit `minLength` / `maxLength`, which count code points, as the check now does.
- `Date()` emits `format: 'date'`; `Timestamp()` emits `format: 'date-time'`, which also admits the leap seconds
  and sub-millisecond fractions the check refuses; `Duration()` emits its grammar as a `pattern`, not
  `format: 'duration'` (a different grammar). The `min` / `max` time bounds have no keyword, so they are left to
  enforcement; they still appear in the descriptor's `describe()` text and so in its violation message.

## OpenAI strict mode

OpenAI's [strict function calling](https://platform.openai.com/docs/guides/function-calling) requires that
**every** property appear in `required` and `additionalProperties: false` be set at **every** object level — not
just the root. Pass `{ provider: 'openai', strict: true }` to the decorated flagship (or to `toolSchemaFrom`) and
adorn emits a strict-compatible schema, proven end-to-end against the live API:

```ts
const parameters = toolSchemaForMethod(ScheduleTool, 'remind', { provider: 'openai', strict: true });
```

`strict` is a **provider compatibility profile**, not a provider-independent toggle — naming the provider is
deliberate, so other providers can define their own profiles without overloading one flag, and an unsupported
`provider` is a loud build-time error rather than a silent fallback. (The original boolean `{ providerStrict:
true }` remains as a deprecated, behaviour-identical alias.)

The rule strict mode forces is *nullability-in-the-declaration*: because strict mode forbids a truly-absent
property, an "optional" field is instead declared `@Nullable(...)` and sent as `null` — so one recursive pass
promotes it into `required` at its own object level, and schema and validator both accept the model's `null` with
no drift. A bare non-nullable `@Optional` parameter or an open `@Dictionary` map (which strict mode cannot
express) is refused at build time with an actionable, decorator-flavoured message instead of a silent 400 from
the API.

## Registry introspection

The read surface the projections walk is public (on `adorn/introspection`). The `getContracts` / `getContract` /
`getContractedClasses` / `getFieldContract(s)` family answers *"what does this class declare?"*; the
`getEffective…` family (`getEffectiveFieldConstraints` / `getEffectiveParameterConstraints` /
`getEffectivePostconditions` / …) answers *"what is in force here?"* — the union of every declaration on the
prototype chain, which is what enforcement applies and a projection should render. This read surface is the
semver-frozen public API (pinned by `test/public-surface.test.ts`); the registry's *writers* are deliberately not
exported (they would bypass the adapter that owns ordering and installation).

The shared evaluators `evaluatePreconditions` / `evaluatePostconditions` / `evaluateEnabledness` live here too —
the *same* oracles the runtime wrapper runs, so a fuzzer checking them checks exactly what enforcement enforces.

`normalise` / `sameNormalForm` compare relational clauses as data (DEC-105): two clauses with the same normal
form hold on the same bindings, so a reviewer (or an AI rewrite check) can tell a reworded clause from a changed
one. The normal form keeps adorn's own semantics, so a negated ordering keeps its `Not` (incomparable operands
fail every ordering), and different normal forms prove nothing.

```ts
import {RelationContracts as R} from 'adorn';
import {normalise, sameNormalForm} from 'adorn/introspection';

const before = R.Not(R.Any(R.Equal(R.Arg(0), 'a'), R.Equal(R.Arg(0), 'b')));
const after = R.All(R.NotEqual('b', R.Arg(0)), R.NotEqual(R.Arg(0), 'a'));
normalise(before).describe(); // 'args[0] != "a" and args[0] != "b"'
sameNormalForm(before, after); // true
sameNormalForm(R.Not(R.LessThan(R.Arg(0), 0)), R.GreaterThanEqual(R.Arg(0), 0)); // false: Arg(0) may be a string
```

## The `adorn` CLI

The projections are functions; the `adorn` CLI is their delivery vehicle:

```bash
adorn docs   [--out <file>] <entry...>   # Markdown documentation projection
adorn schema [--out <file>] <entry...>   # JSON Schema projection (draft 2020-12)
adorn check  <tsconfig-or-globs...>      # report @Sensitive values reaching an adorn emitter
```

`docs` and `schema` **load then project**: they `require` each entry so its decorators execute and populate the
registry, then walk it — so loading *executes* the module, side effects and all. A `.ts` entry is run through
`ts-node`, which the CLI lazily requires: for `.ts` entries you need `ts-node` and `typescript` installed in your
project (they are not runtime dependencies of adorn). `check` is **static** — it builds a `ts.Program`, runs the
sensitive-flow detector, and never executes your code (non-zero exit on a leak).

### The sensitive-flow detector

`tools/sensitive-flow/` is build-time tooling — an ESLint rule (`no-sensitive-to-adorn-sink`) over a shared
analysis core. It reports where a `@Sensitive` value reaches one of adorn's **own** emitters, following the value
through same-function aliases, template interpolation, and destructuring. It is **report-only, permanently**,
prints its own scope on every run, and states its two limits plainly rather than chasing them: `s.ssn.slice(-4)`
is caught by nothing (a regulatory judgement, not a library's), and adorn secures *its own* emissions only — a
raw `console.log` of a sensitive value is yours. See [Observability & privacy](observability.md) for the
`@Sensitive` model this detector guards.
