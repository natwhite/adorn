# Observability & privacy

[← README](../README.md) · [Decorators & contracts](decorators.md) · [Schemas & projections](schemas.md) · [Functional API](functional-api.md) · [Add-ons](add-ons.md)

adorn emits what happens at a contract boundary — violations and completions — through a neutral, zero-dependency
sink, and it renders sensitive values as `[REDACTED]` **by default, without reading any annotation**. This guide
covers the observation seam (on the `adorn/observe` subpath) and the safe-by-default redaction model.

## The observation seam

A neutral, zero-dependency observation seam. `setObservationSink` / `getObservationSink` install one
around-shaped `ObservationSink`; the enforcement weave emits **value-free violation facts** and completions
through it, and `@Observe` emits completions carrying pre-disclosed values (redacted by default — *"seeing ≠
emitting"*). `settle` is the shared sync/thenable/observable settling classifier; `RETURN_INDEX` marks the return
value; `nextCallId` is the one shared correlation-id sequence a consumer's own emitter draws from (below);
`consoleObservationSink` is a ready-made opt-in JSON-to-console sink; `numericBoundOf` reads a violation's
facts as a declared numeric bound ([below](#reading-a-numeric-bound-refusal)). The event union (`ObservationEvent`,
`ViolationFacts`, `EmittedValue`, `Settlement<T>`, …) is exported and additive.

> Installing a sink stays on the root (`setObservationSink` is a configuration verb, like `setViolationPolicy`);
> *reading* or *constructing* observation data lives on `adorn/observe`.

`adorn/observe` also holds the call-recorder seam (`setCallRecorder`) and `lockSettings` (a trusted bootstrap that
freezes the settings), both covered in [Add-ons](add-ons.md). The functional `observe` option carries span
`attributes` and exposes the step's declared effect handles (DEC-187).

### Emitting without decorators

The stream isn't decorator-only — a functional codebase (no classes to `@Observe`) emits point events straight to
the installed sink, the observation analog of `Verify.check`:

```ts
import { getObservationSink, nextCallId } from 'adorn/observe';
import type { Observation } from 'adorn/observe';

const observation: Observation = {
    owner: 'reminders', member: 'schedule', name: 'reminders.schedule',
    isStatic: false, detail: 'always', kind: 'internal', parameters: [],
};
getObservationSink().record?.({
    kind: 'completed', observation, callId: nextCallId(),
    durationMs: 12, outcome: 'returned', settled: true,
    // startedAt?: number    — position a retroactive interval (epoch ms)
    // parentCallId?: number — nest it under another call's span
});
```

Draw the `callId` from **`nextCallId()`** — the one shared, monotonic sequence adorn's own wrappers use — so your
ids never collide with adorn's (a sink may key per-call state by `callId`, e.g. `createOtelSink`'s span nesting).
For an interval you *time* rather than *wrap*, add **`startedAt`** (epoch ms) so the sink can *position* the span,
and **`parentCallId`** to *nest* it: a record-only sink can then build a full waterfall tree with no context
manager.

`record` is the fire-and-forget point-event surface (`completed` / `violation` / `message`); `scope` is the
around-wrapper for span nesting. **If you drive `scope` yourself, mind the lifecycle:** `scope` *opens* the span,
but its correlated `completed` event *ends* it — matched by `callId`. Do **not** end the span inside `scope`, or
every async span is flat (it closes before the promise settles). Because
[`createOtelSink`](add-ons.md) maps *only* the public `ObservationSink`, a well-formed event you emit this way
becomes an OTel span/metric with no decorator in sight.

### Reading a numeric-bound refusal

A violation's facts name the rule that refused by identity and params, so whether a refusal was a declared
numeric bound can be read from them without parsing a message. `numericBoundOf(facts)` (from `adorn/observe`)
takes the facts of a `contract.checked` verdict, of a `violation` event (its `violation` field), or of
`violationFromCheck`, and returns where the bound is and which bound refused, or `undefined` for any other
refusal:

```ts
import {contract, NumberContracts as N, ObjectContracts as O} from 'adorn';
import {numericBoundOf} from 'adorn/observe';

const price = contract.checked(
    {params: [O.Fields({inputTokens: [N.Integer(), N.Between(0, 1e9)]})]},
    (usage: {inputTokens: number}) => usage.inputTokens * 2,
);

const over = price({inputTokens: 2e9});
if (!over.ok && over.band !== 'body') {
    over.facts.rejectedBy;   // {kind: 'number', constraint: 'between', params: {min: 0, max: 1000000000}}
    numericBoundOf(over.facts);
    // {path: ['args', 0, 'inputTokens'],
    //  lower: {limit: 0, inclusive: true}, upper: {limit: 1000000000, inclusive: true}}
}

const fraction = price({inputTokens: 1.5});
if (!fraction.ok && fraction.band !== 'body') {
    numericBoundOf(fraction.facts);   // undefined: `integer` refused it, not the bound
}
```

- **`path`** is root first, in the [relational-clause](decorators.md#relational-clauses) vocabulary:
  `['args', 0, 'inputTokens']` for a parameter (its index, then the key inside it), `['result', ...]` for the
  return value, or the relation's own reference.
- **`lower` / `upper`** are the sides the rule declares, each with its `limit` and whether it is `inclusive`.
- It recognises `Between`, `GreaterThan`, `GreaterThanEqual`, `LessThan` and `LessThanEqual` (and their
  decorators), through `Nullable`, and the relations that bound one reference by a number:
  `R.LessThanEqual(R.Arg(0), 100)` gives `{path: ['args', 0], upper: {limit: 100, inclusive: true}}`, and
  `R.Satisfies(R.Arg(0, 'n'), N.GreaterThan(0))` gives `{path: ['args', 0, 'n'], lower: {limit: 0, inclusive:
  false}}`.

What it cannot say:

- **The value.** Facts never carry the value (they are value-free), and every built-in bound also refuses a
  non-number, so `Between` refusing `'abc'` reads as a bound refusal. Put the type rule first, as in the
  example (`[N.Integer(), N.Between(0, 1e9)]`): a non-number is then refused by `integer`, and a bound answer
  means a number outside the range. For a `params` or `requires` failure the caller still holds the arguments,
  and `path` says where to look.
- **Which side of a `Between`** was crossed, for the same reason. Both sides are reported.
- **Which clause of a connective failed.** `R.All(R.GreaterThanEqual(x, 0), R.LessThanEqual(x, 1e9))` reads
  `undefined`. Write `R.Satisfies(x, N.Between(0, 1e9))`, or one clause per bound.

The inner rule is available on its own too. When a refusal happens inside `Fields`, `ArrayOf`, `Dictionary` or
`Shape`, the facts' `constraint`, `params` and `expectation` still name the outer rule (they stay the stable
grouping key, the event's `error.type`), and `rejectedBy` names the innermost rule that refused at `path`. It is
absent when no single rule refused, such as a missing required field. Decorated composite parameters and
`@Returns` report `path` and `rejectedBy` the same way as `contract()` and `Verify.check`.

A `path` segment is either schema or position (a declared field name, an array index) or a key the caller chose:
the undeclared key an exact `Fields` or `Shape` refused, or a `Dictionary` key. A key the caller chose is data
(`{id: 1, 'alice@example.com': 'secret'}` is a valid input), so the facts, and everything built from them such as
the `adorn.violation.path` attribute, carry it as `[REDACTED]` (DEC-121): that object's facts read
`path: ['[REDACTED]']`, and a refusal inside `Dictionary(Fields({n: ...}))` reads `['[REDACTED]', 'n']`. One fixed
placeholder keeps the attribute's cardinality bounded. `setValueDisclosure('all')` discloses the key, under the
same switch as values, and a `@Sensitive` parameter keeps it redacted even then. The local `Verify.check` result
keeps the key in `path` and lists its position in `inputKeys`.

## `@Sensitive` / `@Telemetry` and safe-by-default redaction

`Sensitive()` marks a field, parameter, or class as holding sensitive data (record-only). The **redaction
runtime** makes it matter: every path adorn can emit a value through — `@Log`, violation messages, observation
events — renders `[REDACTED]` **by default, without reading any annotation**. `setValueDisclosure('all')` turns
raw values back on for local debugging; a `@Sensitive` marking *vetoes* even that (and the veto is surfaced, not
silenced). The safe default holds with zero `@Sensitive` anywhere — the annotation is defence-in-depth.
`Telemetry.value()` / `.redact(strategy)` / `.result()` opt a value *into* disclosure on the observation path.
See [`docs/sensitive.md`](sensitive.md).

**Names** (DEC-123). A disclosed parameter's name is its `@Name('...')`; the `@Telemetry.value(name)` /
`.redact(strategy, name)` argument and `@Telemetry.result(name)` are gone (passing one throws, naming the
replacement), so `@Name('accountId') @Telemetry.value() accountId: string` is the spelling. An observation's
`ObservedParameter` and `EmittedValue` carry `name` (the declared name, else the one the source gives) and
`nameSource` (`'declared'` or `'parsed'`); the privacy report resolves the same name, so the two always agree. The
OpenTelemetry sink keys `adorn.param.<name>` on a declared name only, else the parameter index (`adorn.param.0`),
since a name read from source is renamed by a minifier and an attribute key is a dashboard's key: declare `@Name`
on every disclosed parameter whose attribute a dashboard reads.

The **privacy review** projection (`telemetryForClass` / `generateTelemetryReport`, on `adorn/privacy`) is the
static companion: a pure registry read reporting the disclosure each parameter and return carries, with no code
executed. The build-time [sensitive-flow detector](schemas.md#the-sensitive-flow-detector) catches `@Sensitive`
values that reach an adorn emitter.

```ts
import {generateTelemetryReport, telemetryForClass} from 'adorn/privacy';

const report = telemetryForClass(PaymentService); // one class, as data
console.log(generateTelemetryReport()); // every contracted class, rendered with its scanned denominator
```
> **The `@Sensitive` primitive-parameter gap is permanent.** `transfer(ssn: string)` must be marked on the
> parameter; JavaScript's value semantics destroy the link to a `@Sensitive` field. A method *return* likewise
> can't be directly `@Sensitive`; `@Telemetry.result()` gives the opt-in half, the veto half needs class-level
> `@Sensitive`.
