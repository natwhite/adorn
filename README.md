# adorn

> **adorn is contract-driven development for TypeScript.** Decorators **adorn** a function with its contract —
> what its inputs must satisfy, what has to hold before and after. Runtime validation, JSON Schema,
> documentation, tests, observability, and an LLM tool schema are all **derived from that one declaration**, so
> those artifacts can't drift from each other by construction, not by discipline.

**MIT · TypeScript · pre-1.0.** The core has a single runtime dependency (`tslib`). Five opt-in add-ons —
`adorn/otel` (OpenTelemetry), `adorn/test` (property-based testing) and `adorn/eslint` (build-time contract lint)
sit behind optional peer dependencies, while `adorn/effects` (the frame rule's Node side) and `adorn/record` (run
record and replay) have no dependency — so the package root stays `tslib`-only.

```bash
npm install adorn
```

---

## The problem it solves

The intent of a function is normally scattered across places that immediately begin to disagree: a runtime
check buried in the body, a schema in a separate file, a sentence in the docs, a hand-written test. Each is
maintained by hand; each drifts.

adorn's wager is that the contract belongs **on the declaration**, not in the body — lifted up to the signature
where you can *see* it, and enforced at the boundary of **every** function that carries one. A contracted method
*is* its own documentation, *is* a schema, *is* a tool definition — because all of them are read from the one
thing you wrote on the signature.

```ts
import {
    Contract, Describe, Name, NotEmpty, OneOf,
    GreaterThanEqual, LessThanEqual,
} from 'adorn';
import { toolSchemaForMethod } from 'adorn/schema';

@Contract()
class WeatherService {
    getWeather(
        @Name('location') @Describe('the city to look up') @NotEmpty() location: string,
        @Name('unit') @OneOf(['celsius', 'fahrenheit']) unit: string,
        @Name('days') @GreaterThanEqual(1) @LessThanEqual(7) days: number,
    ): string {
        // @Contract() has already rejected any call whose arguments violate the
        // constraints. If a caller sends {days: 99} or omits `location`, this body
        // never runs.
        return /* ... */;
    }
}

// One projection of that contract — the prescriptive tool schema a function-calling API wants:
const parameters = toolSchemaForMethod(WeatherService, 'getWeather', {
    description: 'Look up a weather forecast.',
});
```

```json
{
  "title": "WeatherService.getWeather",
  "description": "Look up a weather forecast.",
  "type": "object",
  "properties": {
    "days":     { "type": "number", "minimum": 1, "maximum": 7 },
    "location": { "description": "the city to look up", "type": "string", "minLength": 1 },
    "unit":     { "type": "string", "enum": ["celsius", "fahrenheit"] }
  },
  "required": ["location", "unit", "days"],
  "additionalProperties": false
}
```

That one line — `@GreaterThanEqual(1) @LessThanEqual(7) days: number` — is *both* the `{minimum: 1, maximum: 7}`
a consumer is steered by **and** the predicate that throws when a caller sends `{days: 99}`. Change
`@LessThanEqual(7)` to `@LessThanEqual(14)` and *both* the schema a consumer reads and the check its input faces
move together, because there is only one of them, and it lives on the signature. `@Name('days')` keys the property:
a name read from the source would be renamed by a minifier, so a tool schema takes declared names only.

### Why this matters even more for machine consumers

A drifted *doc* misleads a human who can compensate; a drifted *tool schema* silently corrupts every call,
because the consumer produces malformed input the moment the schema is wrong. That makes an LLM tool the most
*unforgiving* consumer of a contract — and a good stress test for one, rather than the reason the paradigm
exists.

To prove the tool-schema projection against a real provider, its output was round-tripped end to end through
OpenAI's live function-calling API (`gpt-4o-mini`, temperature 0): the generated schema was accepted, the model
returned a tool call, and its arguments validated against **the same declaration** that produced the schema —
nested objects, nullable-optional fields, and OpenAI strict mode included. The verbatim evidence is in
[`docs/q31-capstone-results.md`](docs/q31-capstone-results.md).

## One declaration, every artifact

| One declaration produces | Entry point |
| --- | --- |
| **Runtime validation** — the check that runs on every call | `adorn` |
| **Prescriptive tool schema** — the LLM's `parameters` object (`toolSchemaForMethod`) | [`adorn/schema`](docs/schemas.md) |
| **Descriptive JSON Schema** — draft 2020-12 (`schemaForClass`) | [`adorn/schema`](docs/schemas.md) |
| **Documentation** — Markdown generated from the same statement it enforces | [`adorn/schema`](docs/schemas.md) |
| **Observability** — value-free violation & completion facts through a neutral sink | [`adorn/observe`](docs/observability.md) |
| **Privacy review** — the disclosure each parameter/return carries (`telemetryForClass`) | [`adorn/privacy`](docs/observability.md) |
| **Property-based tests** — `fast-check` inputs derived from the contract | [`adorn/test`](docs/add-ons.md) |
| **Build-time compliance** — adorn's refusals in the editor and CI, from the TypeScript checker | [`adorn/eslint`](docs/add-ons.md#adorneslint--build-time-contract-lint) |
| **The frame rule** — a step changes only the world its contract declares; an undeclared effect fails, blamed on the step | [`adorn/effects`](docs/add-ons.md#adorneffects--the-frame-rule) |

**adorn is a validator, not a coercion library.** It *rejects* an invalid value; it never silently coerces,
defaults, or transforms one. A malformed argument is a violation, not something to degrade into a fallback.

> **What "no drift" does and doesn't cover.** The artifacts adorn *derives* — schema, validation, docs,
> telemetry — cannot drift from each other, because they all read one underlying descriptor. The descriptor
> itself still has to be authored to match the two channels adorn can't see at runtime: the parameter's
> **TypeScript type** and any **TypeScript default**. adorn removes drift *between the projections*; it does not
> reconcile the descriptor with TypeScript's own view. See
> [Decorators & contracts](docs/decorators.md#surprising-shapes) for the details.

## Decorators are the ergonomic form, not the foundation

What every projection reads is a **reified contract descriptor** — plain, JSON-serialisable data — and decorators
are simply the preferred adapter that produces it. The same descriptors drive a fully decorator-free path
(`contract()`, `toolSchemaFrom`, `Verify.check`, `defineConstraint`), so a codebase that can't or won't use
decorators adopts the identical enforcement and projections without them — and with **no compiler flags**.

```ts
// The descriptor path — same enforcement, same schema, no decorators:
import { Verify, Contracts } from 'adorn';
import { toolSchemaFrom } from 'adorn/schema';

const params = { city: Contracts.string.notEmpty(), days: Contracts.number.between(1, 7) };

const schema = toolSchemaFrom({ name: 'getWeather', params });  // the model's parameters object
const result = Verify.check(Contracts.object(params), 'args', untrustedJson); // typed, non-throwing verdict
```

Choose decorators or descriptors per file; they interoperate and project identically. See
[The functional (descriptor) API](docs/functional-api.md) and
[Two authoring paths](docs/functional-api.md#two-authoring-paths).

## Install & setup

```bash
npm install adorn
```

The only runtime dependency is `tslib`. The package ships **dual ESM + CommonJS** through its `exports` map —
`import` resolves to a tree-shakeable ESM build, `require` to the CommonJS build, both sharing one set of `.d.ts`
types. The two formats are safe to mix in one process: adorn's mutable state (the registry, the sinks, the
policy) lives in a `globalThis`-keyed slot, so a dual-loaded copy shares one registry rather than silently
splitting enforcement.

**Decorator syntax** needs exactly one TypeScript flag:

```jsonc
// tsconfig.json
{ "compilerOptions": { "experimentalDecorators": true } }
```

That is the whole requirement — enforcement and every projection read the reified descriptor, not reflected type
metadata, so nothing depends on `emitDecoratorMetadata` or `reflect-metadata`. Node.js 20.19+ is supported (CI
runs on 20.19 / 22 / 24). The descriptor API needs no flags at all. Full setup, including the optional docs
`Type` column and per-toolchain notes, is in [Enable decorators](docs/decorators.md#enable-decorators).

## Package entry points

The root is the authoring surface; the rest of the API is grouped onto subpaths so a consumer imports only what
it uses and a bundler can tree-shake the rest. Each subpath also exports the TypeScript types for what it holds.

| Entry point | What it holds |
| --- | --- |
| `adorn` | Decorators; the descriptor factories + the `Contracts` facade; `contract` / `contract.checked`; `Verify` / `Enforce`; `defineConstraint`; and the configuration setters (`setViolationPolicy`, `setObservationSink`, …). |
| `adorn/schema` | The projections — `toolSchemaForMethod`, `toolSchemaFrom`, `schemaForClass`, and the docs generators. |
| `adorn/introspection` | The registry reads (`getContractsForClass`, `getEffective*`), the shared evaluators (incl. `loadStep` / `judgeBands` / `stepsOfModule`, the band evaluator an out-of-process verifier re-runs), `normalise` / `sameNormalForm` for comparing relational clauses, and `contractDiff` / `contractSnapshot` / `fragmentImplies` for breaking-change checks between two versions of a contract. |
| `adorn/observe` | Observation plumbing — `getObservationSink`, `nextCallId`, `settle`, `violationFromCheck`, `numericBoundOf`, the `ObservationSink` model, the call-recorder seam (`setCallRecorder`) and `lockSettings`. |
| `adorn/privacy` | The telemetry / privacy-review projection — `telemetryForClass`, `generateTelemetryReport`. |
| `adorn/otel` | An OpenTelemetry `ObservationSink` (optional peer `@opentelemetry/api`). |
| `adorn/test` | Property-based testing from descriptors (optional peer `fast-check`). |
| `adorn/eslint` | A typed typescript-eslint plugin with `recommended`, `strict`, `boundary(globs)` and `configs.effects` (the frame rule's static half, ADN0511–ADN0517) presets, plus `effectsFiles(globs)` (optional peers `@typescript-eslint/utils`, `eslint`). |
| `adorn/effects` | The frame rule's Node side (DEC-139): `nodeCapabilities` (files, clocks, random sources, environment, network, a log writer, programs, shared memory) for steps declaring `effects`. No dependency. |
| `adorn/record` | A run's diagnostic record and its replay (DEC-145): `recordRun` / `replay`, out-of-process `remoteRun` / `serveRemote`, and the out-of-process verifier (`createVerifier` / `verifyRecord`). No dependency. |
| `adorn/package.json` | The package manifest, so a consumer can record the installed version (`require('adorn/package.json').version`). |

## Documentation

The guides below cover the full surface; the website hosts an interactive reference and a live playground.

- **[Decorators & contracts](docs/decorators.md)** — the full decorator catalog (constraints, markers,
  pre/postconditions), how `@Contract()` works, and enforcement/disclosure configuration.
- **[Schemas, projections & the CLI](docs/schemas.md)** — the tool schema, descriptive JSON Schema, Markdown
  docs, OpenAI strict mode, registry introspection, and the `adorn` CLI.
- **[The functional (descriptor) API](docs/functional-api.md)** — `Verify`, `contract()`, `toolSchemaFrom`, the
  `Contracts` facade, and the two authoring paths — decorator-free authoring and validation.
- **[Observability & privacy](docs/observability.md)** — the neutral observation sink, `@Sensitive` /
  `@Telemetry`, and safe-by-default redaction.
- **[Contract diff](docs/contract-diff.md)** — is a change breaking? `contractDiff` compares two versions of a
  contract (a stored release against the current one) and says which positions narrowed an input or widened an
  output, with a checked witness.
- **[Add-ons](docs/add-ons.md)** — `adorn/otel` (OpenTelemetry sink), `adorn/test` (property-based testing) and
  `adorn/eslint` (build-time contract lint).
- **Interactive reference & playground:** [adorn-ts.dev](https://adorn-ts.dev)
- **Runnable examples:** [`examples/`](examples/README.md) · **Decision log:** [`docs/DECISIONS.md`](docs/DECISIONS.md) · **Releases:** [`CHANGELOG.md`](CHANGELOG.md)

## Project status

A focused, honestly-scoped pre-1.0 library (see [`CHANGELOG.md`](CHANGELOG.md) for the current version): a
working decorator core with method and field inheritance, closure and reified pre-/postconditions (including
relational clauses as data), five projections (docs, JSON Schema, prescriptive LLM tool schema, observability,
privacy review), a safe-by-default redaction runtime, a build-time sensitive-flow detector, and a CLI. The
public surface is pinned by a test, and the suite is green.

**What works today**

- The parameter-constraint decorators (numeric, string, `@OneOf`/`@Const`, `@ArrayOf`, `@Dictionary`, `@Shape`,
  `@Nullable`, string formats), the reified descriptor model, and the `@Contract()` / `@Validate()` installer.
- Field decorators and method-parameter inheritance (a subclass strengthens, never weakens).
- Pre-/postconditions — `@Requires` / `@Ensures` (a closure, or a [relation](docs/decorators.md#relational-clauses)
  that is also documented), `@EnabledWhen`, `@Returns` (reified + projectable).
- Five in-core projections, including the prescriptive tool schema with OpenAI strict mode.
- `@Sensitive` / `@Telemetry` plus safe-by-default redaction, the sensitive-flow detector, and the CLI.
- The co-equal descriptor-first path — `Verify`, `contract()`, `toolSchemaFrom`, `defineConstraint`, the
  `*Contracts` namespaces and the `Contracts` facade — the same enforcement and projections with no decorators.
- Dates, timestamps and durations compared as instants and lengths (`TimeContracts`), and literal-text and
  named-format string descriptors.

**On the roadmap** — a TC39 standard-decorators adapter (`adorn/standard`) beside the legacy one, and consumer-facing
JSDoc carried into `dist`. A few known limitations (minification degrades the
parameter names read from source, so a name that keys anything is declared with `@Name`; closures are enforced but
unprojectable) are documented in [Decorators & contracts](docs/decorators.md#known-limitations).

## Contributing / build from source

```bash
npm install
npm run build      # tsc -> ./dist (CJS mirror + CLI), then tsup -> ./dist/esm (the ESM bundles)
npm test           # jest — the full suite
npm run typecheck  # tsc --noEmit over src, tests, add-ons, tools
npm run lint:contracts  # after build: the typed adorn/eslint strict preset over examples/ and test/
npm run demo       # ts-node examples/demo.ts — a genuine install smoke test
npm run hooks      # enable the repo's pre-commit Prettier gate (.githooks)
```

Formatting is enforced by Prettier (`npm run format`) and gated in CI; run `npm run hooks` once per clone so the
pre-commit hook catches drift before it reaches a push.

## License

[MIT](LICENSE). Copyright © 2026 natwhite.
