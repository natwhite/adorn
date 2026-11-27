# Add-ons — `adorn/otel` and `adorn/test`

[← README](../README.md) · [Decorators & contracts](decorators.md) · [Schemas & projections](schemas.md) · [Functional API](functional-api.md) · [Observability & privacy](observability.md)

Both add-ons ship in the package as **opt-in subpath exports**: built into `dist`, reachable as `adorn/otel` and
`adorn/test`, but importing the package root (`require('adorn')`) never pulls them — the core runtime dependency
stays `tslib` alone, asserted by the isolation tests. Each declares its heavy dependency as an **optional peer**
you install only when you use that entry point.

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

---

Promoting either add-on to its own top-level `@adorn/*` package later remains an option, but is no longer
required to consume them.
