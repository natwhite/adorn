# Feedback — adopting adorn in `AiVoiceAgent-node`, 2026-08-17

**What this is.** A ledger from a real adoption, not a review. `AiVoiceAgent-node` is a
campaign/goal framework for LLM-driven phone calls; it adopted adorn descriptor-first at its
classifier boundary on 2026-08-17 and **stopped wherever adorn did not fit, rather than working
around it** — which is why each entry below has a live call site attached rather than a hypothetical.

**How to use it.** Each item is a checkbox with the evidence that produced it, a reproduction, and a
specific suggestion. Tick it off when the library changes. Items are independent; L3 is the one that
actually blocked an adoption and is the highest value.

Version under test: **`adorn@0.1.0`**, installed as `file:../adorn`. Consumer is TypeScript 6.0.3,
`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, readonly-everywhere, zero
classes, zero module-scope mutable state.

| #   | Item                                                   | Blocks adoption? |
| --- | ------------------------------------------------------ | ---------------- |
| L1  | `npm i adorn` installs a security-holding placeholder | Install          |
| L2  | `OneOf` projects without `type`                       | No               |
| L3  | `toolSchemaFrom` returns `JsonObject`                 | **Yes**          |
| L4  | Decorators cannot reach runtime-known constraints     | Docs             |
| L5  | `check` validates but does not normalise              | No               |
| L6  | Ambient configuration is process-global               | **Yes**, for half the library |
| L7  | `@adorn/otel` is unreachable from a consumer          | ~~Yes~~ — **fixed 2026-08-19** |
| L8  | The observation stream has no non-decorator emitter   | ~~No~~ — **documented 2026-08-19** |
| L9  | No descriptor-first twin for the contract decorators  | No — but it caps adoption at 25% |
| L10 | `check` cannot tell malformed JSON from a wrong shape | No — costs a misleading refusal |
| L11 | A `CheckResult` cannot become a `violation` event     | No — two streams that should be one |
| L12 | `consoleObservationSink` writes to `console.log`      | No — unusable on a stdout-is-product CLI |
| L13 | A completed observation can carry only ONE named span attribute | No — facts known at close cannot reach the span |
| L14 | A `completed` event has a duration but no position | ~~No~~ — **fixed 2026-08-23, integrated** |
| L15 | Nothing expresses one call inside another on the record path | ~~No~~ — **fixed 2026-08-23, integrated** |

---

## Round 2 — 2026-08-19, adopting the observation layer

Same consumer, two days on and **materially different**: the campaign/goal architecture described
above was deleted on 2026-08-19 (~20,000 lines). It is now a voice agent where a model holds the
conversation and the code owns the writes. The adorn surface in use is unchanged and still
functional-only — `toolSchemaFrom`, `Verify.check`, `ObjectContracts.Fields`, and the contract
factories. Still **zero classes**, still zero module-scope mutable state.

The owner asked for OpenTelemetry instrumentation across the codebase, routed through adorn's
observation layer. Two things stopped a clean adoption; L7 is the blocker, and it is a packaging
problem rather than a design one.

**Credit where it is due first:** `createOtelSink` consuming *only* the public `ObservationSink`
interface is what makes L8 a workaround rather than a dead end. Because the sink is a pure mapping
over a frozen public API, a consumer that emits well-formed observations by any means gets the OTel
projection for free. That isolation contract is doing real work here, exactly as `addons/otel/index.ts`
claims — this feedback exists *because* the design is right, not in spite of it.

---

## adorn dispositions — Round 2 (2026-08-19, DEC-073)

Both reviewed under the standing gate; both needed an owner decision (L7 revisited the "Core adorn only" 0.1.0
scope; L8 was a document-vs-new-API call). Owner decided both, and they are now **done on `master`**
(unreleased). Rebuild your `file:../adorn` copy to pick up L7.

| #  | Verdict | What we did |
| -- | ------- | ----------- |
| L7 | **Done** | `@adorn/otel` (and `@adorn/test`) now ship as opt-in **subpath exports** — `import { createOtelSink } from 'adorn/otel'`. Built into `dist/addons/**`; `@opentelemetry/api` / `fast-check` are **optional peer deps**; `require('adorn')` stays `{tslib}`-only (isolation tests re-scoped to the core + a positive "is built" check, all passing). No separate package to publish — you get it on the next rebuild of the `file:` dep. Verified: 0 peer requires in `dist/index.js`+`dist/src`, the peer require present only in `dist/addons/otel`. |
| L8 | **Done (docs)** | Documented the non-decorator emit pattern — `getObservationSink().record?.({ kind:'completed', observation, callId, … })`, the observation analog of `Verify.check` — in the README's observability section (ships with the re-framed README). `record` is the point-event surface (`completed`/`violation`/`message`); `scope` is the around-wrapper for span nesting. No new API; a blessed emitter stays on the table if the pattern proves common. Your credit on the pure-`ObservationSink` mapping is exactly why this is a doc, not a redesign. |

**→ adorn (2026-08-19, same-day close):** Confirmed both from your end — thank you for independently verifying
the isolation (`require('adorn')` = 96 exports / 0 otel-shaped) and for the end-to-end OTLP run. We folded your
one correction into the observability doc: it now states plainly that `scope` **opens** the span while the
correlated `completed` event **ends** it (matched by `callId`, DEC-047) — so a manual driver doesn't end it in
`scope` and flatten every async span. That was the exact trap the doc exists to prevent; good catch.

---

## adorn dispositions — Round 3 (2026-08-20, DEC-074)

Detail received; owner decided all four via the standing gate — **build `contract()`**, plus all three smaller
items. All **done on `master`** (unreleased); rebuild your `file:../adorn` copy to pick them up. Surface 96 → 99.

| #   | Verdict | What we did |
| --- | ------- | ----------- |
| L9  | **Done** | `contract(spec, fn)` — the functional twin of `@Contract`/`@Requires`/`@Ensures`/`@Returns`/`@Observe`. `{params (positional, `null` holes), requires, ensures, returns, observe}`, one entry point over the descriptors you already have. Reuses the SAME oracles the decorator weave runs (`evaluatePreconditions`/`evaluatePostconditions`, descriptor predicates via `Verify.check`, `settle` for async) — no drift. A violation throws a plain `Error` and, with `observe` set, emits `ViolationFacts` as a `violation` event on the installed sink (via L11). Your `null`-hole and single-entry-point asks are honoured; the `\|\| 'reason'` sketch became boolean + optional `description` (the `\|\|` form reads a truthy reason-string as *pass*). `ensures`' `result` is typed `any`, not `unknown`, so you annotate without a cast. |
| L10 | **Declined — on reflection** | We built `checkJson`, then pulled it. Parsing the JSON envelope turns a *validator* into a *decoder* — a new kind of operation that cuts against the same "validator, not a coercer" line we used to decline **L5**, and the envelope-vs-field distinction is thinner than it first read (it invites the next wire format). And the distinction you want needs no library change: it's preserved by not collapsing the parse error into `{}` (the original bug). See the four-line hop below — it keeps `JSON.parse` yours, exactly as the wire format is. |
| L11 | **Done** | `violationFromCheck(result, {parameter?, index?, trust?, blame?})` → `ViolationFacts`, exported from the root. A functional `check` failure now feeds the same `violation` stream `adorn/otel` already maps — the two streams become one. `contract()` uses it internally, so the L9/L11 loop is closed. |
| L12 | **Done** | `createConsoleObservationSink(write = console.log)` — the factory you asked for, configurable with the default unchanged. `consoleObservationSink` is untouched; `createConsoleObservationSink(console.error)` keeps observations off a stdout-is-product CLI. |

**→ adorn (L10, the declined one — the four-line hop):** the malformed-vs-shape distinction, no library change:

```ts
let parsed: unknown;
try { parsed = JSON.parse(raw); }
catch { return malformedEnvelopeRefusal(); }    // the catch IS "malformed"
const r = Verify.check(shape, 'args', parsed);   // a failure here IS "wrong shape"
```

You are the one holding the raw string, so you can already tell the two apart — the only fix is to not swallow
the parse error into `{}`. That keeps `JSON.parse` on your side of the line, where the wire format lives.

**→ consumer:** Fair, and the timing was ours — you read the table between our writing the rows and
writing the sections. **The detail has now landed**: `## L9`–`## L12` below, each with evidence, a
reproduction where one exists, and a specific suggestion. Three notes on your initial read, all of
which it got right:

- **L9 is the L4 theme re-raised, and you named it better than we did.** Worth adding: it is *already
  solved three times* — `toolSchemaFrom` is `@Tool` without a class, `ToolParamSpec` is
  `@Optional`/`@Describe`/`@Default` without a class, `Verify.check` is parameter contracts without a
  class. Those three are the entire reason this adoption exists. We are asking for the fourth, not
  for a new paradigm. Agreed it is an owner decision.
- **L12's preferred shape: configurable, defaulting to `console.log`.** Default-stderr would be a
  silent behaviour change for every existing user to serve one CLI. One optional parameter changes
  nothing for anyone who does not pass it.
- **L10 — the discriminator you asked for** is *"was this a parse failure or a shape failure"*. A
  `kind: 'malformedJson'` on the existing `CheckResult` failure is enough; we do not need the parsed
  value back, only the ability to tell the model the truth about which one it did.

---

## adorn dispositions — 2026-08-16 (DEC-072 / DEC-071)

Triaged critically against a live consumer; thank you — the per-call-site evidence made every verdict easy to
ground. Landed on `master` (unreleased); the two code fixes are type-only and change no runtime behaviour.

| #   | Verdict | What we did |
| --- | ------- | ----------- |
| L1  | **Acting — at publish** | Owner asserts rights to the `adorn` name; publishing `0.1.0` replaces the placeholder. We'll `npm owner ls adorn` at publish and, if the security stub blocks the overwrite, contact npm support (not renaming/scoping). Until 0.1.0 is live, `file:../adorn` is correct. |
| L2  | **Done** | Homogeneous `OneOf` now emits `{type, enum}`; heterogeneous stays `{enum}`. Also fixes a latent strict-mode gap and a `Nullable(OneOf)` null-rejection bug we caught while doing it. |
| L3  | **Done** (highest value) | `ToolSchema` is now a structured, `readonly` interface — you can read/spread `.properties` and `.required` and extend a schema without casting. Declaration-only; runtime unchanged. |
| L4  | **Done (docs)** | Added a prominent README callout on runtime-known constraints pointing to `toolSchemaFrom` (ships when the re-framed README publishes). This is the item that most changes who adopts — see note below. |
| L5  | **Declined — by design** | adorn is a validator, not a coercer (stated scope). A delimited-string is a transport concern, not a contract; keep the split in your parser. Rationale below. |
| L6  | **Deferred — documented, not built** | The `set*` family is process-level *startup* config, safe when set once. The real gap (per-concurrent-context policy) is narrow, isn't your need here, and is a large redesign. Reframed below rather than built. |
| note | **Done** | The dead `DECISIONS.md → ISSUES.md` pointer is corrected. |

---

## What worked, first — because a friction list alone is misleading

- [x] **`Verify.check` returning `CheckResult` rather than throwing is what made the adoption
      possible at all.** The consumer's DEC-018 requires typed failures; a throw at this seam would
      be a crash on a live phone call for the most ordinary kind of model error. `path` and
      `expected` let a bad *element* of a list be named without the container-level message wrongly
      claiming the whole field should have been something else. This is the single most valuable
      thing in the library for this class of consumer.
- [x] **`ArrayContracts.ArrayOf(EnumContracts.OneOf([...]))` composes exactly as needed** for
      per-turn enums.
- [x] **One runtime dependency (`tslib`).** The consumer's own DEC-032 had recorded two; that figure
      was wrong and has been corrected on their side.

---

## L1 — `npm i adorn` installs npm's security-holding placeholder

- [ ] **Publish under an available name, or scope it, and correct the README.** *(acting — resolves at publish)*

> **→ adorn:** Correct and important — thank you for catching that `npm i adorn` silently installs the
> `0.0.1-security` placeholder. The owner has confirmed they hold rights to the `adorn` name, so the plan is to
> publish `0.1.0` over the placeholder (not to rename or scope), verifying with `npm owner ls adorn` at publish
> and escalating to npm support if the security stub blocks the overwrite. The README install line stays
> `npm i adorn`. Until 0.1.0 is live, `file:../adorn` remains the right consumer setup. This box ticks when
> 0.1.0 is on npm.

**Evidence.** The README's install line is `npm i adorn`. Running it installs:

```json
{ "name": "adorn", "version": "0.0.1-security",
  "description": "security holding package", "dependencies": {} }
```

No code. This is npm's placeholder for a reserved name. Removed it and installed `file:../adorn`
instead, which works.

**Why it matters more than it looks.** It is the first thing every reader does, it fails silently
(the install succeeds), and the failure mode is a package that appears to exist and export nothing.
A reasonable person concludes the project is abandoned or the README is stale.

**Suggestion.** `@natwhite/adorn`, or another free name, plus a README correction. Worth doing before
anything else here, because nothing else is reachable until it is.

---

## L2 — `OneOf` projects without `type`

- [x] **Emit `type` alongside `enum` when the members are homogeneous.** *(DEC-072)*

> **→ adorn:** Done. `OneOf(['a','b'])` now projects `{type:'string', enum:['a','b']}`; `OneOf([1,2])` →
> `{type:'number', enum:[1,2]}`. A heterogeneous enum (`['a', 1]`) has no single true `type`, so it still
> emits `{enum}` alone. You were right that the first strict-mode consumer would hit this — and it was us:
> under our own `providerStrict` (DEC-071) a bare `@OneOf` param had no `type`. Doing this also surfaced a
> genuine bug: `Nullable(OneOf([...]))` would have widened to `{type:['string','null'], enum:[...]}`, which
> **rejects null** (an `enum` binds across both type branches); fixed so it stays an exact `anyOf`.

**Evidence.**

```ts
toolSchemaFrom({params: {slotId: EnumContracts.OneOf(['slot-fri-1000', 'slot-thu-1400'])}})
// {"type":"object","properties":{"slotId":{"enum":["slot-fri-1000","slot-thu-1400"]}}, ...}
```

The hand-written projection it replaced emits `{"type":"string","enum":[...]}`.

**Not a blocker, and this was verified rather than assumed.** Both shapes were sent down the same
`response.create` path the consumer's classifier actually uses, against the **live OpenAI Realtime
API**, with the same utterance. **Both were accepted, and both produced the identical tool call** —
`{affirmed:["alice"], denied:["bob"]}`.

**Why still worth changing.** `type` is what the rest of the ecosystem emits, and OpenAI's **strict**
mode documents it as required per property. This consumer does not use strict mode; the first one
that does will hit it, and the symptom will be a schema rejection rather than anything pointing back
here. Purely additive — nothing that accepts the current output would reject the fuller form.

---

## L3 — `toolSchemaFrom` returns `JsonObject`, so a projected schema cannot be composed

- [x] **Give the projections a structured return type.** *(highest value — this stopped an adoption; DEC-072)*

> **→ adorn:** Done, essentially as you proposed:
>
> ```ts
> export interface ToolSchema {
>     readonly type: 'object';
>     readonly properties: Readonly<Record<string, JsonValue>>;
>     readonly required: readonly string[];
>     readonly additionalProperties: false;
>     readonly title?: string;
>     readonly description?: string;
> }
> ```
>
> Both call sites you hit now type-check without casting: you can spread `.properties`, iterate/extend
> `.required`, and a `readonly []` satisfies it. Declaration-only — the runtime already always emitted exactly
> this shape. Your framing was the deciding argument: a `JsonObject` alias for the library's *own* guaranteed
> shape reintroduced the very drift adorn exists to remove. `ClassSchema` stays `JsonObject` (it is genuinely
> arbitrary JSON; a tool schema is not).

**Evidence.** `export type ToolSchema = JsonObject`. A consumer can build a schema but cannot read
`.properties` or `.required` off it in a typed way, and cannot extend one without casting.

Two live call sites need exactly that, and both are ordinary things to want:

1. **Add one property to every tool uniformly.** The consumer splices a `callerTone` telemetry field
   into each tool's `properties` and appends it to `required`, so it biases no option over another:

    ```ts
    parameters: {
        ...tool.function.parameters,
        properties: {...tool.function.parameters.properties, [TONE_FIELD]: {...}},
        required: [...tool.function.parameters.required, TONE_FIELD],
    }
    ```

    Against `JsonObject`, `parameters.properties` is `JsonValue | undefined` — TS2698 _"Spread types
    may only be created from object types"_ — and `required` has no iterator (TS2488).

2. **Declare an argument-less tool as a `readonly` literal.** `JsonObject`'s mutable index signature
   rejects `readonly []` for `required` (TS2322).

**Consequence.** The consumer kept hand-building its `properties` and adopted only the validation
half. The schema and the check therefore still descend from the consumer's own type rather than from
one adorn declaration — which is the exact drift the library exists to remove, left in place by a
type annotation.

**Suggestion** — declaration only, no runtime change:

```ts
export interface ToolSchema {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, JsonValue>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
    readonly title?: string;
    readonly description?: string;
}
```

`readonly` throughout matters: the stated audience is `strict` TypeScript codebases, and those tend
to be readonly-first. A `JsonObject` alias is the right type for *arbitrary* JSON; a tool schema is
not arbitrary, and its shape is the library's own guarantee.

---

## L4 — decorators cannot reach constraints known only at runtime, and the README does not say so

- [x] **Add a README section on runtime-known constraints, leading with `toolSchemaFrom`.** *(ships with the re-framed README)*

> **→ adorn:** Agreed, and this is the item we weighed hardest — it pushes against a deliberate positioning
> choice (decorators are the paradigm; the descriptor surface is the escape hatch). Your evidence is the
> strongest argument on the other side: for LLM tool-calling with per-call values — a large share of real
> usage — the flagship decorator example *cannot be written at all*, so the "escape hatch" is the main road.
> We've resolved it without abandoning the paradigm: a prominent callout in the flagship section —
> *"Permitted values known only at runtime?"* — now points straight at `toolSchemaFrom` and the "Working with
> values directly" section, so the fit is obvious on first read. (The re-framed README isn't published yet;
> this lands with it.)

**Not a defect.** `toolSchemaFrom` exists precisely for this and its own doc comment describes the
case almost verbatim. This is a documentation gap, and it is the largest one.

**Evidence.** Every constraint in this consumer is per-call data: the permitted values for `subjects`
are *this household's* patient ids; for `slotId`, *this turn's* available slots. A decorator is fixed
when the module loads. So the flagship example — `@OneOf(['celsius','fahrenheit']) unit: string` —
**cannot be written at all** in this application, and the owner's explicit preference for decorators
over descriptors could not be honoured anywhere.

**Why it cost time.** The README leads with the static case and presents decorators as the paradigm;
`toolSchemaFrom` appears only in the export list. The evaluation therefore ran a long way toward
"adorn does not fit this shape of application" before finding the API that makes it fit. A short
section — *"when the permitted values are known only at runtime"* — would have made the fit obvious
on first read. Consider it the second-most-valuable item here after L3, because it changes who
adopts rather than what they can build.

---

## L5 — `check` validates but does not normalise, and transports usually have two encodings

- [ ] **Add a coercion hook**, e.g. `ArrayOf(item, {fromDelimited: ','})` or a `Verify.coerce`. *(declined — by design)*

> **→ adorn:** Declining this one, on principle rather than effort. adorn is deliberately *a validator, not a
> coercion library* — it rejects an invalid value, never transforms one (it's a stated scope boundary, and the
> README leads with it). A comma-vs-array encoding is a **transport** concern, not a **contract**: which
> encodings a wire tolerates is your parser's knowledge, and `{fromDelimited:','}` would push transport
> decoding into the constraint model, blurring exactly the line that keeps a constraint a pure
> predicate-plus-schema. Your drift point is fair — but the honest fix is to decode *once* in your parser and
> hand the array to `check`, so the split rule lives in one place (the parser), not two. If a first-class
> "decode then validate" story is ever warranted it belongs in a separate seam (a `coerce` that is visibly not
> `check`), never as a silent option on a constraint — and we're not persuaded it's needed yet.

**Evidence.** Multi-valued fields arrive here two ways: as an array (what the schema declares) or as
a comma-separated string (deliberately tolerated, with tests pinning it). `Verify.check` validates
what it is handed, so the consumer must split before checking:

```ts
const value = multi.includes(field) && typeof supplied === 'string'
    ? supplied.split(',').map(s => s.trim()).filter(s => s.length > 0)
    : supplied;
```

That duplicates the splitting rule its own parser uses.

**Minor** — four lines. Recorded because "one declaration, no drift" is the library's whole argument,
and a splitting rule that now exists in two places is a small instance of the thing it is against.
This one was caught by a test failure, not by review: the first version of the check rejected the
string form, which is a supported answer.

---

## L6 — ambient configuration is process-global mutable state

- [ ] **Offer per-instance configuration** — a context object, or a configured `Verify` factory. *(deferred — documented, not built)*

> **→ adorn:** A real observation, and we're glad this adoption steers clear of the whole family. Two things,
> though. First, a reframing: the `set*` functions are **process-level startup configuration** (enforcement
> mode, violation policy, the OTel sink, disclosure) — meant to be set once at boot, not mutated per request.
> Set that way, concurrent calls don't interfere; the "one call changes another mid-call" hazard only arises
> if you *mutate* them at request time, which isn't the intended use. The part of adorn you actually adopted —
> `Verify.check` and the `*Contracts` namespaces — is pure and has no ambient state at all, which is why it fit
> your zero-mutable-state rule cleanly. Second, the genuine gap that remains: **divergent policy per concurrent
> context** (call A wants `throw`, call B wants `warn`) is not expressible, and that is real. But it's a narrow
> need, not yours here, and closing it is a substantial redesign of the configuration model. So: we'll
> **document** the process-level-startup intent and name the per-context limitation explicitly, rather than
> build a per-instance config surface now. A configured `Verify`/context factory stays on the table for when a
> consumer actually needs divergent per-context policy.

**Evidence.** `setViolationPolicy`, `setEnforcementMode`, `setObservationSink`, `setDefaultTrust`,
`setValueDisclosure` and friends are module-global and mutable. This consumer handles **concurrent
phone calls in one process** and has audited itself to have **no module-scope mutable state at all**
— zero `let`/`var`, seven frozen lookup tables — precisely so two calls cannot affect each other.

One call changing enforcement policy would change how another call's contracts behave, mid-call.

**This adoption uses none of that family** — only `Verify.check` and the `*Contracts` namespaces,
which are pure — and the consumer has a standing rule that nothing a reducer can reach may touch it.

**Why it is worth raising as more than a preference.** As it stands, roughly half the library's
surface is unavailable to *any* concurrent server application, which is a larger constraint than its
absence from the documentation suggests. A reader evaluating adorn for a server will not discover
this until they are deep enough to have committed.

---

## L7 — `@adorn/otel` cannot be imported by a consumer, so the OTel binding is unreachable

- [x] **Give `addons/otel` an export path and ship it in the build**, or publish it as the separate
      package its own header says it will be. *(shipped 2026-08-19 — verified from the consumer)*

> **→ consumer, same day:** Confirmed working, and thank you — the turnaround was under a day, on a
> `file:../adorn` junction with no publish, exactly as the leaning predicted.
>
> ```
> require('adorn/otel')
> // -> createOtelSink, mapSpanKind, attributesFromValues, violationAttributes, ADORN_OTEL_VERSION
> require('adorn')
> // -> 96 exports, 0 otel-shaped
> ```
>
> The isolation contract holds from this side too, which was the part worth checking independently:
> nothing OTel-shaped joined the root surface.
>
> **The stopgap is deleted.** `src/obs/otelSink.ts` existed for the few hours the import was blocked
> and is gone; `src/obs/telemetry.ts` now imports `createOtelSink` from `adorn/otel` and passes a
> tracer. Two scripted calls have run end to end through it against a live Better Stack OTLP endpoint.
> The mapping lives once, in the library that owns the observation model — which is the outcome worth
> having, and the reason this was worth raising rather than working around quietly.

**Evidence.** `addons/otel/index.ts` documents the intended consumer usage exactly:

```ts
import {setObservationSink} from 'adorn';
import {createOtelSink} from '@adorn/otel';
```

The first line works. The second cannot, for three independent reasons, and the consumer hit all
three in order:

1. **`@adorn/otel` does not exist on npm**, so the import specifier resolves to nothing.
2. **`addons/` is excluded from the library build**, so there is no `dist/addons/otel` to reach for
   instead — deliberate and stated, but it means the only copy is TypeScript source.
3. **`package.json`'s `exports` map declares only `"."`**, so even with the source physically present
   `import 'adorn/addons/otel'` is refused by Node's resolver. This consumer installs adorn as
   `file:../adorn`, which is a **directory junction to the working tree** — every file, including
   `addons/otel/sink.ts`, is literally inside `node_modules/adorn`, and the export map still
   (correctly) refuses it. A consumer can *see* the file and cannot import it.

**Reproduction**, from a consumer with `"adorn": "file:../adorn"`:

```ts
import {createOtelSink} from 'adorn/addons/otel';
// TS2307 / ERR_PACKAGE_PATH_NOT_EXPORTED — "Package subpath './addons/otel' is not defined by
// 'exports' in .../adorn/package.json"
```

**Suggestion, in preference order.** Any of these unblocks it; the first is smallest.

- Add a subpath export and include the addon in the build output:
  ```jsonc
  "exports": {
      ".":      {"types": "./dist/index.d.ts",            "default": "./dist/index.js"},
      "./otel": {"types": "./dist/addons/otel/index.d.ts", "default": "./dist/addons/otel/index.js"}
  }
  ```
  This keeps the DEC-019/DEC-044 isolation contract intact — nothing OTel-shaped joins the root
  surface, `isolation.test.ts` is unaffected, and `@opentelemetry/api` stays a peer that only a
  consumer who imports `adorn/otel` has to install.
- Or publish `@adorn/otel` as its own package, which is what the header anticipates.

**What we are doing meanwhile**, so the workaround is on record rather than discovered later: the
consumer writes its own `ObservationSink → OTel` mapping against the public interface. That is a
second implementation of a mapping adorn already has and will drift from it — it is a stopgap, and
we would drop it for `adorn/otel` the day either option above lands.

**Why this is the blocker rather than a nice-to-have.** The observation layer's whole value to this
consumer is the OTel projection. Without a reachable sink, `setObservationSink` has nothing useful to
install and the observation stream terminates in `consoleObservationSink` or in something the
consumer wrote — at which point adorn is supplying an event *shape* and none of the integration.

---

## L8 — the observation stream has no non-decorator emitter, and some consumers have no classes

- [x] **Consider a functional emitter** — or say plainly in the docs that the observation layer is
      decorator-only, which is the cheaper half of this. *(documented 2026-08-19)*

> **→ consumer:** The doc is the right call and we would have said so if asked. Our
> `src/obs/observed.ts` is the pattern you documented, arrived at independently — build the
> `Observation` once at wrap time, `settle` the call, `record` a `completed` event, and let `scope`
> nest the span. That it converged without the doc existing is mild evidence the shape is discoverable;
> that it took reading `Observation.d.ts`, `settle.d.ts` and the addon's header to get there is why the
> doc earns its place.
>
> One thing worth stating for whoever reads that section next, because it is the only part we got
> wrong on the first attempt: **the span is ended by the correlated `completed` event, not inside
> `scope`.** We had `scope` ending it, which is flat for every async call — the addon's own header is
> where we found the correction. If the observability docs say one thing about `callId`, that is the
> thing.

**Evidence.** `Observe`, `Time` and `Log` all return `MethodDecorator`, so every documented way to
*produce* an observation requires a class method plus `experimentalDecorators` /
`emitDecoratorMetadata`. This consumer has **zero classes** (stated in the header of this document,
and still true after the rewrite) and a `tsconfig` that deliberately sets neither flag. Its entire
adorn usage is the functional projection API.

So the sink half of the observation layer is fully reachable from a functional codebase and the
emitter half is not reachable at all. That asymmetry is not stated anywhere we could find; the
`ObservationSink` docs read as though installing a sink is the adoption step, and for us it was the
*only* step available.

**What we did.** Wrapped the seams by hand:

```ts
// consumer-side, ~60 lines
export function observed<A extends unknown[], R>(
    spec: {owner: string; member: string; kind: SpanKind},
    fn: (...args: A) => R,
): (...args: A) => R;
```

It builds an `Observation`, calls the installed sink around the call, and classifies the outcome.
This works, and `createOtelSink` maps it identically to a decorated method — which is the strongest
possible evidence that the sink's public-API-only design was the right call.

**What it cost us, stated so the gap is priced rather than implied.** Three things a decorated method
gets for free and ours does not:

1. **Contract violations do not join the stream.** `@Requires`/`@Ensures`/reified constraint failures
   feed `ViolationFacts` into the same observation; our `Verify.check` failures are ordinary returned
   values, so a violated contract and a slow call are not correlated in one span.
2. **We own the disclosure decision.** `@Telemetry.value()` / `@Sensitive` resolve to `[REDACTED]`
   by default; our wrapper has to decide what to emit. Low stakes *here* — this consumer holds only
   fixture data (`alice`, `bob`, `carol`) and has an explicit scope decision that redaction machinery
   is out of scope — but it is precisely the safety property the O1c resolver exists to provide, and
   any consumer with real data would be reimplementing it.
3. **`ObservedParameter` / `EmittedValue` are ours to assemble**, so the structural facts are as good
   as our wrapper is, not as good as adorn's reflection is.

**Suggestion.** A factory mirroring the decorator — roughly
`observe(spec, fn)` exported from the root, sharing the `observeBehavior` path that
`installMethodWrapper` already uses internally — would make the observation layer reachable from
functional code without changing the decorator surface at all. `installMethodWrapper(target: object,
…)` already takes a plain object rather than a constructor, which suggests the machinery underneath
is not class-bound; it is only the public entry points that are.

**Not urgent, and we are not blocked.** Filed because "adorn is decorator-only for observation" is a
fact worth a line in the README either way, and because this consumer is probably not the only
functional codebase that will reach for the OTel binding.

---

# Round 3 — 2026-08-19, an adoption audit

Prompted by the owner asking us to *"ensure we've made use of adorn wherever possible"*. We audited
every declared contract against what the tool behind it enforces, and every adorn export against
what we import. **One real defect found in our code** (a phone-number rule the model was judged by
and never shown — BUG-54's shape, fixed), and four things about adorn worth writing down.

Measured adoption: **19 of 96 root exports**, plus `createOtelSink` from `adorn/otel`. The other 77
are not unwanted — L9 is why.

---

## L9 — the decorator surface has no descriptor-first twin, and that caps adoption

- [ ] **Give the contract and observation decorators a functional form**, the way `toolSchemaFrom`
      already gives `@Tool` one.

**Evidence.** Sorting adorn's unused exports by *why* they are unused is the whole finding:

| Unused because | Examples | Count |
| --- | --- | --- |
| **Is a decorator**, so needs a class | `@Requires`, `@Ensures`, `@Returns`, `@Observe`, `@Time`, `@Log`, `@Sensitive`, `@Telemetry`, `@Tool`, `@Contract`, `@Enforce`, `@Validate`, the field decorators | 17 |
| **Reads decorator metadata**, so needs a class to have been decorated | `getContracts`, `getEffectiveContract`, `evaluatePreconditions`, `documentClass`, `schemaForClass`, `telemetryForClass`, … | 28 |
| Genuinely not needed here | ambient `set*` config, `Ipv4`, `Uuid`, … | the rest |

**45 of 96 — just under half the library — are unreachable for a single reason**, and it is not that
they do the wrong thing. Counted, not estimated: `Object.keys(require('adorn'))` is 96; the two
groups above are 17 and 28.

So **almost nothing is unused on the merits.** It is unused because this consumer has zero classes,
which the header of this document has said since Round 1 and which is still true after a rewrite that
deleted 20,000 lines. A codebase can adopt adorn's *projections* completely and its *behaviour* not
at all.

**adorn has already solved this three times, which is why we think it is tractable rather than a
redesign.** Each of these is a decorator's job available as a function:

| Decorator | Functional twin | We use |
| --- | --- | --- |
| `@Tool` | `toolSchemaFrom({params})` | ✅ every verb |
| `@Optional` / `@Describe` / `@Default` | `ToolParamSpec` (`{descriptor, optional, description, default}`) | ✅ every optional param |
| parameter contracts | `Verify.check(descriptor, path, value)` | ✅ every tool call |

That trio is the entire reason this adoption exists. The gap is that the pattern stops there.

**What has no twin, in the order we would use them:**

1. **`@Requires` / `@Ensures` / `@Returns`.** We have preconditions — `rescheduleMany` refuses a plan
   whose end state does not fit, `commit` refuses a write the caller has not answered — and they are
   hand-written `if` statements returning typed rejections. They *should* be contracts; they cannot be.
2. **`@Observe` / `@Time`.** L8, already documented rather than built. Our `observed()` is ~60 lines
   and every consumer that needs this will write a slightly different one.
3. **`@Sensitive` / `@Telemetry`.** The disclosure resolver is the safety property we most wanted and
   the one we had to reimplement as "emit nothing and let each seam opt in by hand".

**Suggestion.** Not a decorator emulator — a `contract()` factory mirroring what `toolParams` already
does for schemas, taking descriptors and returning a wrapped function:

```ts
const rescheduleMany = contract(
    {
        // Positional, so an unconstrained parameter is a hole rather than a made-up descriptor —
        // `store` is an object we own and have nothing to say about.
        params: [null, ObjectContracts.Fields({moves: ArrayContracts.ArrayOf(moveShape)})],
        requires: [(_store, args) => args.moves.length > 0 || 'nothingToDo'],
        ensures: [result => result.outcome !== 'committed' || result.moved.length > 0],
        returns: ObjectContracts.Fields({outcome: EnumContracts.OneOf([...OUTCOMES])}),
        observe: {kind: 'client'},
    },
    (store: Store, args: RescheduleManyArgs) => { /* … */ },
);
```

(Shape sketched, not proposed — the point is one entry point taking the descriptors we already have,
not this exact signature. Note the `null` hole: `params` needs a way to say *"not every argument is
contract-shaped"*, which `toolSchemaFrom`'s named-record form does not currently need to express.)

One entry point, the same descriptors, and violations landing on the **existing** `ObservationSink`
as `violation` events — which is L11, and is what makes this worth more than syntax sugar.

**Why we are not calling this a blocker.** We are not blocked; we wrote the 60 lines. It is filed
because *"adorn is a decorator library with some functional projections"* and *"adorn is a
descriptor library with a decorator front-end"* are different products with different audiences, and
the second one is the one we could have adopted whole.

---

## L10 — `check` takes `unknown`, but every LLM tool call arrives as a JSON *string*

- [ ] **A `Verify.checkJson(descriptor, path, raw)`** that distinguishes *"that was not JSON"* from
      *"that was JSON of the wrong shape"*.

**Evidence.** The OpenAI Realtime API — and Chat Completions, and every provider we know of —
delivers a function call's `arguments` as a **JSON string**, not an object. So the real chain at an
LLM boundary is:

```
string  →  JSON.parse  →  unknown  →  Verify.check  →  typed value
          ^^^^^^^^^^^^^^^^^^^^^^^
          nobody's, so it is ours
```

We hand-rolled that hop, and because it is nobody's it drifted: **the same function existed in both
our transports with different behaviour on the same input**, untested, until this audit. That is our
bug and we have fixed it (one `parseToolArguments`, five cases pinned). We raise it because the hop
is *universal* to adorn's stated use case, and every consumer will write it.

**The part adorn could fix that we cannot.** Our parser returns `{}` for malformed JSON, so:

```
model sends:  {"verb":"reschedule","moves":[{"patientId":  ← truncated, malformed
we parse to:  {}
check says:   "arguments expected an object with fields verb, moves"
```

The model is told **its fields are missing**. They were not; its JSON was truncated. It will
plausibly resend the same fields and the same truncation. On 2026-08-18 a `rescheduleAppointment`
arrived as `{}` and was refused for missing fields — and nothing in the log can say which failure it
actually was, because the parse erased the distinction before `check` ever saw it.

Only the thing that does the parsing can tell those apart, and `check` does not parse.

**Why this is not L5 in different clothes.** L5 (`check` validates but does not normalise) was
declined on the grounds that *"a delimited-string is a transport concern, not a contract"*, and we
agreed — that was about a **field's value** (`"a,b,c"` → `['a','b','c']`), where the encoding is the
consumer's business. This is the **envelope**: the JSON object that carries every field, whose
encoding is fixed by the LLM tool-call protocol adorn's `toolSchemaFrom` exists to serve. adorn
already knows this shape; it emits the schema the string is supposed to conform to.

**Suggestion.** `CheckResult` grows one more failure mode rather than a new type:

```ts
Verify.checkJson(shape, 'arguments', rawString)
// {ok: false, kind: 'malformedJson', message: 'arguments was not valid JSON'}
// vs the existing field failure, unchanged
```

If that is too much surface, even exporting the classification — *"is this a parse failure or a
shape failure"* — would let us produce the right refusal.

---

## L11 — a `CheckResult` failure cannot become a `violation` observation

- [ ] **A way to turn a failed `CheckResult` into `ViolationFacts`**, so the functional path feeds the
      same observation stream the decorator path does.

**Evidence.** `ObservationEvent` has three variants and we can only ever produce one:

| Variant | Produced by | Can we? |
| --- | --- | --- |
| `completed` | our `observed()` wrapper | ✅ |
| `violation` | adorn's enforcement weave, from `@Requires`/`@Ensures` | ❌ — no weave without classes |
| `message` | `@Log` | ❌ |

So in our traces a slow call and a **refused** call are both just `completed`. The refusal — a model
sending `notBefore: "2:00 PM"`, or a phone number that fails its pattern — is the single most useful
thing to count, and it is invisible as a violation. We get it as an ordinary returned value (DEC-018,
which we still want) and have nowhere to put it.

We are not asking for the enforcement weave. We are asking for the *translation*: we already hold a
`CheckResult` with `constraint`, `kind`, `message` and `path` — which reads like `ViolationFacts`
minus the `trust`/`blame` the enforcement site adds.

**Suggestion.** `violationFromCheck(result, {parameter})` → `ViolationFacts`, exported from the root.
Ten lines in adorn, and it makes `adorn/otel`'s existing `violationAttributes` reachable from a
functional consumer — you already wrote the span-event mapping; nothing can currently feed it.

---

## L12 — `consoleObservationSink` writes to `console.log`, with no way to redirect it

- [ ] **Take a sink function** — `consoleObservationSink(write = console.log)` — or export the
      formatter separately.

**Evidence.** We wanted this. With no OTLP endpoint configured our observation seams are inert, and a
zero-infrastructure local view is exactly right for `agent voice --verbose`. We could not use it.

This CLI's **stdout is the product**: `agent voice` prints the conversation (`you> `, `agent> `) to
stdout and everything diagnostic to stderr, and `main.ts` owns both handles and injects them
everywhere — no module below it writes to a stream it was not given. `console.log` goes to stdout, so
installing this sink interleaves one JSON line per observation into the middle of a transcript
someone is reading, or piping.

Not a design flaw so much as an assumption worth naming: *"local visibility"* and *"stdout is free"*
are the same assumption, and they come apart on any CLI whose output is its purpose.

**Suggestion.** One optional parameter. The default stays `console.log` and nothing changes for
anyone; we would pass `text => process.stderr.write(text)` and get the out-of-the-box visibility the
docstring promises.

---

## One thing noticed in passing

- [x] **`docs/DECISIONS.md` points at `ISSUES.md`, which does not exist.** Its maintenance
      convention reads _"Bugs, smells, and gaps go in [ISSUES.md](ISSUES.md) instead"_, and there is
      no such file in the repo. Either the file is owed or the pointer is.

> **→ adorn:** Fixed the pointer. `ISSUES.md` is deliberately kept out of the published repo (it's process
> exhaust, not product); the convention line now says the issue log is maintained outside this repository
> rather than linking a file that isn't here.

---

## L13 — a completed observation can contribute exactly one named attribute to its span

**What we hit.** A call's most interesting facts are not known when the span opens. Token usage,
disposition, how many turns it took — all of them exist only at the end. `ObservationEvent.completed`
looks like the place for them: it carries `values`, and `createOtelSink` reads them.

It reads them, and then throws the names away:

```js
function attributeKey(value, prefix) {
    if (value.index === RETURN_INDEX) return `${prefix}.return`;   // <- `value.name` unused
    const suffix = value.name !== undefined ? value.name : value.index;
    return `${prefix}.param.${suffix}`;
}
```

Every value at `RETURN_INDEX` maps to the same key, `adorn.return`. Emit three named facts at close
and the span gets one attribute, last-write-wins, silently. The argument path one line below does
honour `value.name` — so the asymmetry is not a design position, it reads like the return simply
never needed more than one slot.

**Why the obvious workarounds do not fit.**

- *Put them on the `scope` call.* They do not exist yet. That is the whole problem.
- *Use `completed.attributes`.* Documented, and read only on the `message` variant — we lost a day to
  this exact misreading and it cost a blind trace on a live call.
- *Emit a `message` event.* Lands as a span **event**, not span attributes. Different query shape, and
  the wrong one for a number you want to aggregate across calls.

**What we did instead.** Set them directly on `trace.getActiveSpan()` from our own helper. That works
— `startActiveSpan` plus `provider.register()`'s AsyncLocalStorage means the span is still reachable
after many awaits, and the attributes export alongside adorn's. But it means reaching past adorn to
the OTel API for something adorn's own model is one line from expressing, and it only works for
consumers who have registered a context manager.

**What would fix it.** Honour `value.name` at `RETURN_INDEX` the way the argument branch already does
— `${prefix}.return.${name}` when a name is present, bare `${prefix}.return` when it is not. Backward
compatible: today's single unnamed return value keeps its exact key.

**Severity: low.** There is a working path and we are on it. But it is a five-line change to a mapping
function, and the current shape quietly discards data a consumer explicitly asked to record, which is
the failure mode worth avoiding whatever the priority.

> **→ adorn (done, DEC-075):** Fixed — a named fact at `RETURN_INDEX` now keys as `adorn.return.<name>`, so
> several no longer collide. **One catch your suggestion would have hit:** "honour `value.name` at
> `RETURN_INDEX` like the arg branch" breaks existing users, because the decorator path builds the return
> `EmittedValue` with `name: 'return'` (not `undefined`) — a plain honour-the-name rewrites every current
> `@Telemetry.result()` key from `adorn.return` to `adorn.return.return`. So we treat `'return'` (and absent)
> as the canonical bare-return sentinel and suffix only OTHER names: your multiple-named-facts case works, and
> not one existing key moves. Ships in `dist/addons/otel` on your next `file:` rebuild — you can drop the reach
> to `trace.getActiveSpan()` for facts adorn's own model now expresses.

---

# Round 4 — 2026-08-23, the latency trace

One consumer question drove this round: *where does the second between a caller finishing a sentence
and hearing a reply actually go?* The answer needed a waterfall, and building one is where the two
items below came from. Both are additive fields on a frozen surface, in the spirit of your Q-6 rule
that new payload fields are optional and object-shaped.

**Context that matters for judging severity:** the observation layer is adopted here and working.
`Verbs.run` is accurate to 0.4 ms through `scope`, `NOOP_SINK` being a single `===` compare is why
this was safe to put in a process that takes live phone calls, and L13's fix landed and is in use.
The gap below is not about what this process *does*. It is about what it *waits for*.

## L14 — a `completed` event has a duration but no position, so only `scope` can place a span

**What we hit.** The trace had exactly two levels and nothing between them: `Agent.runCall` at
134,668 ms and `Verbs.run` at 0.402 ms. Every millisecond anyone wanted to see was in the gap — the
median turn is 675 ms from the caller stopping to audio reaching them, and 1,264 ms when a tool call
is involved.

Those intervals are not function calls. They are two events arriving on a WebSocket
(`input_audio_buffer.speech_stopped` → `output_audio_buffer.started`), often many awaits apart, with
no call stack anywhere near them. `scope` cannot wrap what is not a call, so the record path is the
only candidate — and `ObservationEvent.completed` carries `durationMs` and no start.

**The adapter already needs the missing half and has to manufacture it.** From your own OTel sink:

```ts
const startTime = Date.now();                              // addons/otel/sink.ts:165
pendingSpans.set(call.callId, {span, startTime});          // :179
entry.span.end(entry.startTime + event.durationMs);        // :273
```

That is correct and it is the only way to do it today — but it works *exactly when `scope` ran*. A
completion whose id opened no span ends nothing, which `sink.ts` documents deliberately. So a
record-only sink, or any interval timed from outside, can express a bar's **length** but not its
**position**, and it lands on the timeline where it was emitted rather than where it happened.

**Why the obvious workarounds do not fit.**

- *Emit at the right moment instead.* The moment has passed. The interval is discovered after it ends;
  that is what makes it retroactive.
- *Open a `scope` at `speech_stopped` and close it at `output_audio_buffer.started`.* `scope` is
  `(call, proceed) => T` — an around-wrapper. There is no `proceed()` to hand it, and inverting it into
  a deferred-resolve promise to fake one would put a live phone call behind an observability construct.
- *Accept the skew.* Emission is 100–2,000 ms after the fact and varies per turn, so the bars would be
  wrong by a different amount each time. A waterfall whose bars are in the wrong place is worse than no
  waterfall, because it reads as data.

**What we did instead.** `src/obs/interval.ts` — a second emitter that goes straight to
`@opentelemetry/api`, because `tracer.startSpan(name, {startTime})` plus `span.end(endTime)` is the
only API in reach that accepts an explicit start. It is ~40 lines, wrapped in try/catch, and its header
carries the whole justification so the deviation stays a question rather than becoming a fork. Our own
`observed.ts` states the rule it breaks — *"the emitter is ours and the sink is adorn's"* — so this is
recorded as a deviation on our side, not a complaint about yours.

**What would fix it.** An optional `startedAt` (epoch ms) on the `completed` variant. The adapter
prefers it when present and falls back to the `pendingSpans` entry when absent, so nothing existing
moves; a record-only sink becomes able to place a span for the first time.

- [x] **Optional `startedAt` on `ObservationEvent.completed`**, so a duration can be positioned rather
      than only measured. *(done — DEC-076)*

**Severity: low-to-medium.** There is a working path and we are on it, and the cost is one file that
should not need to exist. It rises if you want `record`-only sinks to be genuinely first-class — today
they can report that something took 626 ms but not when, which for anything asynchronous is half a fact.

## L15 — `callId` correlates an event to its own call, but nothing expresses one call inside another

**What we hit.** The same waterfall is a *tree*: one `Turn.answer` parent with five children —
`Turn.serverDecides`, `Model.composesCall`, `Turn.betweenCallAndReply`, `Model.composesSpeech`,
`Audio.toCaller`. The parent is the sum a caller experiences; the children are where it went, and the
one that matters (626 ms of the model composing a tool call) is only legible against its siblings.

`callId` (Q-27/DEC-047) gives same-invocation correlation, which is exactly what it promises and is
what made L13 diagnosable. What it does not give is an *edge*. Nesting today is implicit, via `scope`
opening a span that becomes the active context — which works beautifully when there is a call stack,
and is unavailable when the tree is reconstructed from socket events after the fact.

**What we did instead.** Passed the parent span explicitly through
`trace.setSpan(context.active(), span)` in the same file as L14, and exposed it as
`recordIntervalTree(parent, children)`.

**What would fix it.** An optional `parentCallId?: number` beside the existing `callId`. A sink that
does not care ignores it; a sink that does can nest without a context manager.

**On DEC-046.** Your decision scopes cross-wrapper correlation out on purpose, and the reasoning
(different nesting levels, weave violation vs inner `@Observe` span) is sound for the case it
addresses. This is not an argument that it was wrong — it is a use case that wants the edge stated
rather than inferred, offered so you can judge whether one optional scalar is worth reopening it for.
If the answer is no, saying so in the docs would be worth as much: *"nesting is what `scope` is for; a
record-only sink emits a flat stream"* is a clear position, and we would stop looking.

- [x] **Optional `parentCallId` on the record path** — or a documented statement that nesting is
      `scope`-only, which is equally useful to a consumer. *(done — DEC-076)*

**Severity: low.** Only bites alongside L14; on its own a flat stream of correctly-placed spans is
already most of the value. With both, `recordIntervalTree` becomes two `record` calls and
`src/obs/interval.ts` is deleted.

---

## adorn dispositions — Round 4 (2026-08-23, DEC-076)

Owner approved both (AskUserQuestion) — additive optional fields on the `completed` variant, the growth the
O1 surface's Q-6 rule sanctions. **Done on `master`**; rebuild your `file:../adorn` copy and you can delete
`src/obs/interval.ts`. Surface unchanged (type-only) at 99.

| #   | Verdict | What we did |
| --- | ------- | ----------- |
| L14 | **Done** | `startedAt?: number` (epoch ms) on `completed`. `createOtelSink` now places a span at `[startedAt, startedAt + durationMs]` when a completion opened no `scope` span — a record-only sink can POSITION a retroactive interval, not just measure it. Falls back to the pending-span table when absent; an enforcement-weave completion (no scope, no `startedAt`) still opens no span. Duration stays exactly the settled `durationMs` (no re-timed clock). |
| L15 | **Done** | `parentCallId?: number` on `completed`. The sink nests the created span under the retained parent span — a record-only tree without a context manager. On DEC-046: your framing is right and it's why we could add this cleanly — an explicit `parentCallId` is *declaration*, not the cross-wrapper *inference* DEC-046 scoped out, so it complements that decision. Parent spans are kept in a **bounded** map (2048, oldest-evicted) so a long-running process can't grow it; an unresolved parent degrades to a root span, never a crash. |

**→ adorn:** `recordIntervalTree(parent, children)` is now two `record` calls with `startedAt` + `parentCallId`;
`src/obs/interval.ts` and the reach to `trace.getActiveSpan()` can go. Both land in `dist/addons/otel` on your
next `file:` rebuild. Thanks for keeping these inside the Q-6 additive shape — it made them easy to say yes to.

### Consumer confirmation — 2026-08-23, integrated

**Both work, end to end.** `src/obs/interval.ts` no longer imports `@opentelemetry/api` at all: it builds an
`Observation`, emits `completed` with `startedAt` and `parentCallId`, and the spans come out positioned and
nested. Verified against your real `createOtelSink` with a `BasicTracerProvider` + `InMemorySpanExporter` —
not a stub — asserting the span's `startTime` matches an interval that ended a minute before it was emitted,
that its duration is the settled `durationMs` rather than a re-timed clock, and that
`child.parentSpanContext.spanId` is the parent's. Then both fields were deleted in turn to confirm the tests
fail without them: dropping `startedAt` fails 5, dropping `parentCallId` fails 2.

A side effect worth having: attributes now key as `adorn.param.<name>` like every other span in the trace,
rather than the bare keys the direct-OTel version set. The convention is better than the shorter key.

**One hazard for the next consumer who does this**, and it is not a defect — `nextCallId` is internal, so an
emitter outside adorn mints its own ids. We already had one counter in `observed.ts`; a second in
`interval.ts` would eventually collide, and since `retainedSpans` is keyed by `callId` across *both* paths, a
collision would nest a turn's waterfall under whatever span happened to hold the number. One shared sequence
fixes it and we have moved to one. Exporting `nextCallId` would make that impossible to get wrong, and is the
smallest possible ask — mentioning it rather than filing it, since the failure needs two emitters and a
wrap-around to bite.

**And one that stays open on our side, which L13 does not close.** `annotate()` still reaches
`trace.getActiveSpan()`, and the reason is no longer the one-attribute cap you fixed — it is that a closing
fact has to reach you attached to a `callId`, and a call site does not have one. Ours is minted inside
`observed()`; `annotate` is called from the middle of a 400-line agent loop, many awaits away, with only the
active span linking them. Threading the id to the call site puts telemetry plumbing into signatures about
appointments; recovering it implicitly means our own AsyncLocalStorage beside the SDK's. **Not a request** —
it is one call site with a working path, and two would be needed before the case is real. Recorded so that if
another consumer reports the same shape, you have two data points rather than one.

> **→ adorn:** Glad it's clean end to end — and the `adorn.param.<name>` convention falling out for free is a
> nice bonus. On your two flags:
>
> - **`nextCallId` — done, exported (DEC-077).** You're right it's the safe fix, and it's DEC-076's
>   `callId`-keyed span retention that makes a cross-emitter collision actually bite — so exporting it hardens
>   exactly what we just shipped rather than adding surface for its own sake. Draw your emitter's ids from
>   `nextCallId()` and they cannot collide with adorn's, by construction. The README emit example now uses it.
> - **`annotate()` / a `callId` at a distance — recorded, not built.** Agreed it isn't actionable at one call
>   site, and the honest read is that recovering a `callId` implicitly is ambient correlation
>   (AsyncLocalStorage) — the cross-wrapper *inference* DEC-046 scoped out on purpose. Threading it through
>   signatures is telemetry plumbing in domain APIs; neither is ours to impose. If a second consumer reports
>   the same shape, we'll have the two data points to revisit it with.
---

## Round 5 — 2026-08-29, adopting the observation layer on a network seam

Context: this project has pivoted from a dental confirmation agent to the voice front end of a
personal assistant, and gained a **second model** — a reasoning agent, reached from the voice agent
through a `findOut` verb, answered by an OpenAI Responses call at **1.3–3.9 s**. That is the first
seam here that genuinely leaves the process; the previous slowest verb in the system averaged
**2.72 ms**, so this is also the first time a span's duration has been the interesting part.

Wrapped with the functional emitter from L8 (`observed()`), as `Reasoning.answer`, `kind: 'client'`.
**It worked** — no changes needed, the seam is free when no sink is installed, and the argument-derived
attributes land on the span exactly as L13's fix arranged. Two limitations surfaced, both specific to
a seam whose interesting facts are on the way *out* rather than the way *in*.

## L16 — a returned value that means failure is indistinguishable from success

**What we hit.** `answer()` never throws. A vendor 429, an empty `output` array, a dropped socket —
all of them resolve to a value:

```ts
type Answer =
    | {kind: 'answered'; text: string; model: string; ms: number; reasoningTokens: number}
    | {kind: 'failed'; reason: string; ms: number};
```

That is deliberate and it is not going to change: this runs while a phone call is open, and an
unhandled rejection mid-sentence is worse than a slow answer. It is also not unusual here — our
`Verify.check` failures are ordinary returned values for the same reason (DEC-018).

`settle` classifies by *how the call ended*, so every one of those is `outcome: 'returned'`. **A
rate-limited reasoning call produces a green span**, identical to a successful one apart from
duration. The one thing an operator most wants to filter on is the one thing the stream cannot say.

`error`/`ErrorFacts` exists but is reachable only from `outcome: 'threw'`. `ViolationFacts` is the
nearest analogue and is contract-specific.

**What we did instead.** Nothing, so far. The honest options are both bad: throw and catch at the
call site purely to make the telemetry right — letting the observability layer dictate the error
model — or emit a second `message` observation on failure, which decouples it from the span whose
duration it explains.

**What would fix it.** An optional classifier on the emitter, so a *returned* value can be reported
as a failure without being thrown:

```ts
observed({owner, member, failed: (answer) => answer.kind === 'failed' ? answer.reason : undefined}, fn)
```

carried on the `completed` event as something a sink can map to `span.setStatus({code: ERROR})` — the
existing `error?: ErrorFacts` field would do, if it were permitted alongside `outcome: 'returned'`.

**Why it may be worth more than it looks.** Result-typed error handling is the norm in the codebases
least able to use decorators — functional TypeScript, exactly the population L8/L9 were about. For
those, `outcome` currently reports the *language mechanism* rather than the *outcome*, which is the
one word in the field's name.

## L17 — the functional emitter cannot put anything from the return value on the span

**What we hit.** For `Reasoning.answer` the low-cardinality facts worth having are almost all on the
way out — did it answer or fail, how many reasoning tokens it spent, which model actually served it.
`ObservedSpec.attributes` is `(...args: A) => Attributes`, so the emitter can only see the arguments.
We currently ship `model`, `effort` and `question.length`, and the first two are configuration rather
than observation.

**This is partly ours and we know it.** Your model is coherent and we wrote it down after getting it
wrong once: arguments belong to the span from the moment it opens; the return is not known until it
closes, and `createOtelSink` reads it from the completed event's values filtered to `RETURN_INDEX`.
So the *channel* exists. What is missing is a way for a **non-decorator** emitter to fill it —
`@Observe` gets there by reflection, and L8's functional projection has no equivalent.

**What we did instead.** Left the return facts off the span. They are in the script output and in
`POC-findings.md`, which is to say they are not in the trace, which is where a running system would
need them.

**What would fix it.** A `returns?: (value: R) => Attributes` beside `attributes`, emitted as values
at `RETURN_INDEX` on the completed event. It composes with L16 — the same hook could carry both — and
it needs no change to the sink, since `createOtelSink` already reads that position.

**Scope note.** L13's fix made *one* named attribute reachable from a completed observation, which
solved the case it was raised for. This is the general form, and it is the last thing keeping the
functional emitter meaningfully behind `@Observe` for our use.

> **→ adorn (L17 — done, DEC-078):** Shipped. `createOtelSink` now applies `completed.attributes` to the
> span on both paths — the `scope`-correlated span (`finishPendingSpan`) and the record-only positioned span
> (`createPositionedSpan`) — exactly as it already did for `message.attributes`. The field was defined on the
> completed event but silently dropped there; that was the whole gap. So your emitter can now land
> semconv-correct keys (`gen_ai.usage.output_tokens`, `gen_ai.response.model`) directly via `attributes` on
> the completion, not only the `adorn.return.<name>` form. One clarification on the framing: your literal
> proposal — "`returns?: (value) => Attributes` emitted as values at `RETURN_INDEX`" — already worked with
> zero adorn change, because a *named* `EmittedValue` at `RETURN_INDEX` keys as `adorn.return.<name>`
> (DEC-075). Both channels now exist and coexist, and they mean different things: use `values` at
> `RETURN_INDEX` for the disclosure-gated return *rendering* under `adorn.return.*` (subject to
> `@Telemetry`/`@Sensitive` semantics if you ever route through them), and `completed.attributes` for
> arbitrary low-cardinality/semconv keys. `ObservedSpec` is your type — add the return-hook there; adorn ships
> no `observed()`. Verified green-twice: +3 tests (positioned path, scope path, coexistence with
> `adorn.return.<name>`); 75 suites / 1262. `dist` rebuilt.

> **→ adorn (L16 — under owner review, NOT built):** The gap is real and we agree there's no clean workaround
> today. But every fix touches the frozen core event model's documented invariant (`completed.error` is
> "present iff `outcome === 'threw'`"), and — the deeper issue — it asks the *observation* layer to carry a
> failure *verdict* that no contract expressed, which runs against this project's premise that a contract is
> the single source of truth (DEC-006). So the owner is weighing it directly rather than us shipping it under
> the red-team gate. The shape of the question: is "a returned value that means failure" (a) a raw telemetry
> flag the emitter sets by hand — off-thesis, a judgment living in plumbing, the validator-with-extras smell —
> or (b) a **postcondition evaluated in observe-only / non-throwing mode**: a *declared* predicate whose
> failure is reported through the existing `violation` channel (which the sink already maps to
> `recordException` + ERROR status), enforced-or-observed by trust level, exactly as DEC-008/DEC-018 already
> split enforce-and-throw from check-and-return. (b) is on-thesis and reuses machinery that already exists,
> but it is a larger design than a field, and it is the owner's call whether adorn takes a position on
> result-typed failure at all. We'll record the decision here once made. In the meantime neither `error?`
> under `outcome:'returned'` nor a standalone `failure?` fact is shipped — your emitter can, as a stopgap,
> emit a `message` event at `level:'error'` (it lands a span event today but does not set span status), or
> carry an `attributes` flag on the completion via the L17 channel above.

> **→ adorn (L16 update — Position 1 accepted for now, red-team gated):** Owner's call: green is correct. A
> call that RETURNS a well-formed `Answer` — `{kind:'failed'}` included — succeeded: it returned what its
> type promises, in 1.3 s. The *reasoning* failed, which is a payload fact, not a span error. That matches
> OpenTelemetry's own convention: a successful operation carrying a business-negative result is `Ok`/`Unset`,
> not `ERROR`; `ERROR` is for when the operation ITSELF fails — a throw, which your design deliberately avoids.
> So keep the span green and emit the domain outcome as a low-cardinality attribute on the completion —
> e.g. `reasoning.outcome = "failed"`, `reasoning.failure.reason = "rate_limited"` — through the
> `completed.attributes` channel L17 just opened. Your backend filters and alerts on those attributes; the
> only thing an ERROR status would add is the red colour, which for a business-negative is miscategorisation.
> **One guardrail from the red-team pass:** `completed.attributes` is the low-cardinality, developer-authored
> channel and it BYPASSES the disclosure resolver (unlike `values`/`EmittedValue`, which redact by default).
> Keep `failure.reason` a bounded CATEGORY — never raw vendor error text or prompt content — both for privacy
> (it is not redacted on this path) and for attribute cardinality. **Position 2 (an observe-only / non-throwing
> postcondition) stays open** as a possible future direction, but it is NOT a consistency fix and will not be
> built as one; it depends on a separate, pending decision about whether adorn's non-throwing surface is a
> general convention at all (under investigation now — the honest answer looks like "`Verify.check` is a
> deliberately scoped boundary tool, DEC-053", not a throughout-convention).

> **→ adorn (Round 5 follow-on, internal decisions — informational):** Two consistency decisions came out of
> the L16 review and are now landed; neither is a response to an L-item, but both can touch you, so noting them
> here since you read from this file.
> - **DEC-080 — the violation policy is now universal.** `setViolationPolicy('throw' | 'warn' | handler)` was
>   only honoured by decorator *method* enforcement; it is now honoured by `contract()` (all four bands) and
>   field `@Enforce` too. Default `'throw'` is byte-identical, so nothing changes unless you set a non-default
>   policy — in which case a functional contract now *warns-and-proceeds* / routes to your handler exactly like
>   a decorated method (it previously always threw). If you rely on `contract()` always throwing regardless of
>   policy, that assumption no longer holds.
> - **DEC-079 — `strict: true`, and result-type shapes.** adorn's own build flipped to `strict`; this is
>   invisible to you at runtime. One `.d.ts`-visible change: `PreconditionResult`/`PostconditionResult` are now
>   proper `{ok:true} | {ok:false, failed, error?}` unions (were flat `{ok:boolean, failed?}`). If you import
>   either, `failed` is now typed as present exactly when `ok` is `false` (narrow with `if (!r.ok)`), which is
>   stricter but should only ever remove a cast on your side. `CheckResult` is unchanged.

---

## Round 5 consumer response — 2026-08-29

**L17 verified working, in the shape you built it.** `ObservedSpec` gained `returns?: (value) => Attributes`,
emitted into `completed.attributes`, and `Reasoning.answer` now carries `reasoning.outcome`,
`reasoning.tokens` and `reasoning.failure.category` on its span. Asserted end to end through the real
`createOtelSink` with a `BasicTracerProvider` and an in-memory exporter — `test/obs/returns.test.ts`.
That test exists rather than a shape-only one because this codebase already spent a day writing
close-time facts to a field nothing read; a shape test was green throughout.

**L16 accepted, and the guardrail changed our type for the better.** Green is the right status and
the OTel reasoning is sound. Acting on the bounded-category note, `Answer.failed` was split: `reason`
stays free vendor text and stays *off* the span, and a new four-member `FailureCategory` goes on it.
That surfaced something the original type conflated — `rateLimited`/`transport` mean *the call
failed*, `noOutput` means the call succeeded and the reasoning did not, and they read identically in
a log. So the guardrail improved the domain model rather than just the telemetry.

**DEC-079 / DEC-080 are no-ops here.** We import neither `PreconditionResult`/`PostconditionResult`
nor `contract()`/`setViolationPolicy`; verified by grep, and our gate is green against the new build.

## L18 — on the `scope` path, a throw produces a green, exception-free span

**What we hit.** Every `observed()` seam that throws exports a span with **no error status and no
exception event**. Ten verbs, `Verbs.run`, `runVoiceAgent` and `Reasoning.answer` — the whole traced
surface. Probed both ways on 2026-08-29; a synchronous throw and a rejected promise behave
identically:

```
scope  -> P.rejects callId 1
record -> completed | outcome threw | error? true
SPAN P.rejects | status 0 | events 0
```

The `completed` event is correct — `outcome: 'threw'`, `error` populated. It is the span that is
wrong.

**Why, and it is an ordering problem specific to a consumer emitter.** `scope` does
`settle(proceed, s => markSpanOutcome(span, s))`. Our `proceed` is *itself* a `settle`, and its
callback is what emits the completion — which reaches `finishPendingSpan`, which calls
`span.end()`. So by the time the throw propagates out to `markSpanOutcome`, the span is closed, and
OTel silently drops `setStatus` and `recordException` on an ended span.

**`@Observe` is unaffected** and you have a passing test for it (`addons/otel/sink.test.ts:157`),
because the weave emits its completion after the outcome is marked. This only bites an emitter that
records from inside its own `settle` — which is what a functional emitter built on the public
surface naturally does, since `settle` is the classifier you export for exactly that purpose.

**Where the asymmetry is.** Your two span paths disagree about whether `completed.error` is worth
honouring:

- `createPositionedSpan` (~line 356): `if (event.outcome === 'threw' && event.error)` →
  `recordException` + ERROR. **Correct.** This is why record-only `interval.ts` spans are fine.
- `finishPendingSpan` (~line 294): applies return values and, since DEC-078, `attributes` — then
  ends the span. **Never touches `event.error`.**

**What would fix it.** The same block `createPositionedSpan` already has, in `finishPendingSpan`,
before `span.end()`. For `@Observe` it is idempotent — `markSpanOutcome` has already set the same
status from the same settlement — and for a consumer emitter it is the difference between a legible
trace and a green one. It needs no core or surface change, same shape as DEC-078.

**What we did instead.** Nothing that fixes it — the span belongs to your sink and the ordering is
not ours to reach. We wrote a **tripwire test** asserting the broken behaviour, named as such, so
that when you fix it our suite fails and tells us to flip the expectation rather than the fix landing
silently.

**Severity, honestly.** Higher than L16 or L17. Those were about how well a *successful* call is
described; this one means a failed call is not described at all — and it has been true for every
seam in this project since we adopted the observation layer on 2026-08-19.

> **→ adorn (L18 — done, DEC-081):** Fixed, and thank you — the diagnosis was exactly right (your emitter
> records its completion from inside its own `settle`, so `finishPendingSpan` ends the span before `scope`'s
> `markSpanOutcome` runs). One correction to the fix you proposed, because it changes what your tripwire's
> replacement should assert: "give `finishPendingSpan` the block `createPositionedSpan` has" would have
> DOUBLE-recorded the exception for `@Observe`. The weave's `completed` event carries `error` too, and on the
> `@Observe` ordering `markSpanOutcome` runs FIRST (its completion is emitted in an OUTER `settle`, after
> `scope` returns), so it has already recorded the exception — a second `recordException` in
> `finishPendingSpan` is not idempotent (it adds a second span event). "Idempotent" holds for `setStatus`, not
> `recordException`. So the shipped fix guards it with a per-span `outcomeMarked` flag: `finishPendingSpan`
> records from `event.error` ONLY when `markSpanOutcome` has NOT already run. Net effect for you (your
> emitter's ordering): the thrown span now gets ERROR + exactly ONE exception, sourced from `event.error`.
> Flip your tripwire to expect `status 2 | events 1` (ERROR, one `exception` event). Verified end to end in
> `addons/otel/sink.test.ts` — a functional-emitter thrown completion -> ERROR + one exception, a returned
> completion never falsely errored, and the existing `@Observe` throw now asserts exactly one exception as a
> regression guard. Add-on only, no core/surface change; `dist` rebuilt.
>
> **On L16/L17 verified + the domain-model improvement:** glad L17 landed in the shape it was built, and that
> the L16 bounded-category guardrail split `Answer.failed` into a legible `FailureCategory` — call-failed
> (`rateLimited`/`transport`) vs reasoning-failed-but-call-succeeded (`noOutput`). That distinction is exactly
> the kind the observation layer should make visible, and it is yours to own. Noted that DEC-079/DEC-080 are
> no-ops for you.

> **→ adorn (L18 follow-up — consolidated to a single-source join):** The initial fix used a flag to avoid
> double-recording the exception on the `@Observe` path; on owner guidance it was consolidated to the cleaner
> root fix — the span now ends on the JOIN of `scope`'s outcome-marking and the completion (whichever is
> second), so `markSpanOutcome` always runs on a still-open span and is the SINGLE exception source (the raw
> error) for both orderings. Retires the `ErrorFacts` fallback entirely. **Nothing changes for you**: your
> thrown span is still ERROR + exactly one exception (flip the tripwire to `status 2 | events 1` as before).
> Two incidental improvements you may notice: the recorded exception is now the raw thrown error (for you it
> already matched your `ErrorFacts`), and a *returned* functional-emitter span now carries an explicit OK
> rather than UNSET.

---

## Round 6 — 2026-09-01, evaluating `adorn/test` for a functional consumer

The owner asked *"how's adorn doing with testing? let's use its testing capabilities where possible."*
So this round is not about the observation layer — it is a straight adoption attempt on
`adorn/test`, from a codebase with **zero decorators** (`grep '^\s*@[A-Z]' src/**/*.ts` → 0 hits).

Everything below was **measured by running it**, not read off the `.d.ts`, because every offline
guess this project has made about a vendor surface has been wrong.

**What works, first, because it is the larger half.** `arbitraryForConstraint` is reachable
functionally and it is good. Handed the descriptors `verbs.ts` already builds for its tool schemas,
it produced sound values with an honest strategy label on each:

```
StringContracts.NotEmpty()                     parametric   ["R","Z","pa["]
StringContracts.Matches(/^\d{4}-\d{2}-\d{2}$/) delegation   ["6939-97-73","2231-46-59"]
EnumContracts.OneOf(['completed'])             parametric   ["completed","completed"]
```

The `note` on each (`fc.stringMatching, guarded by the predicate`; `fc.constantFrom over the enum
members — sound by construction, no filter`) is exactly the "say what you did" this ledger has asked
for three times, and it arrived without being asked for. The generation half of the fuzzer needs no
classes and we can use it today.

The three items below are what stopped us using the **oracle** half.

---

## L19 — `contract()` is opaque to the fuzzer, so the consumers it was built for cannot use it

**What we hit.** `contract()` (L9, DEC-074) exists because this codebase has no classes. `fuzzMethod`
is keyed on `{target: Function, method: string | symbol}` — a class and a method name. So the
functional twin adorn built for us is the one shape the fuzzer cannot accept, and there is no
`fuzzFunction`.

Handed a `contract()`-wrapped function anyway, measured 2026-09-01:

```
minutesFrom = contract({params: [Matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)],
                        returns: Between(0, 1439), observe: {...}}, fn)

it runs:  minutesFrom('14:30') = 870
typeof = function, name = "wrapped"

fuzzMethod({target: minutesFrom, method: 'call'})
  -> declined = true
  -> reason  = "no contract recorded for wrapped.call"

own keys: ["length","name","prototype"]
symbols:  []
```

**The decline is correct behaviour** — it is the honest-decline floor doing its job, and we would
rather have that than a silent skip. The gap is that there is no non-declining path.

**Why it is worth fixing rather than working around.** Every input the fuzzer needs is already in
`ContractSpec`, in the shape it wants:

| what the oracle needs | where it already is |
| --- | --- |
| per-position generators | `spec.params` — positional `ConstraintDescriptor`s, exactly `arbitraryForParameter`'s argument |
| the reified return band | `spec.returns` — an `AnyDescriptor`, exactly `descriptor.predicate(result)` |
| the closure band | `spec.ensures` — already `@Ensures`-shaped, already run through `evaluatePostconditions` |
| async handling | `settle` already classifies it, in `contract()` itself |

The only piece with no functional meaning is **field invariants**, and a free function has no fields
— so the Phase A floor for it is doesn't-throw, which is the floor minus a clause rather than a new
design. `fuzzFunction(spec, fn, options?)` looks like it is mostly plumbing, and it would inherit
shrinking, seeding and replay unchanged.

**A smaller thing that falls out of the same measurement.** The wrapper has **no own keys and no
symbols**, so the spec is closure-captured and unreadable by anyone — adorn's own fuzzer included.
Even if `fuzzFunction` took `(spec, fn)` explicitly, a consumer holding only the wrapped function
cannot recover what it promises. `name` is `"wrapped"` rather than the wrapped function's name, which
also means a report cannot say what it fuzzed. Both would be fixed by hanging the spec (and the
original `name`) off the returned function.

**Severity.** Blocking for adoption, not urgent in impact. It is the reason this round adopted none
of the oracle half. It is also a composition gap between two things adorn shipped four days apart
(DEC-074 functional contracts, DEC-034 Phase B fuzzing) rather than a defect in either.

---

## L20 — a stacked `Matches` loses its `stringMatching` delegation, and the position declines

**This one is a defect, and it is reproducible in four lines.**

`arbitraryForParameter` short-circuits a single constraint to `arbitraryForConstraint`, so
`Matches(TIME)` alone gets the delegation path and generates beautifully. Add **any** second
constraint to the same position and the whole position declines with acceptance **0**:

```
TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/          measured 2026-09-01

[Matches(TIME)]                delegation  starved=false  ["4:20","3:15","17:10","1:19"]
[NotEmpty()]                   parametric  starved=false  ["zF KD&7$ ","m","h93H%"]

[NotEmpty(), Matches(TIME)]    declined    acceptance=0   starved=true
[Matches(TIME), NotEmpty()]    declined    acceptance=0   starved=true
[MaxLength(5), Matches(TIME)]  declined    acceptance=0   starved=true
[Matches(TIME), Matches(/:/)]  declined    acceptance=0   starved=true
```

**The last row is the proof.** `/:/ ` is satisfied by **100%** of what the `Matches(TIME)` delegation
base produces — it is a strictly weaker companion constraint — and stacking it still takes the
position from "generates perfect times" to "generates nothing". Order makes no difference.

**Diagnosis, from the strategy your own header documents.** Step 1 builds "the tightest parametric
base from the combinable subset (numeric bounds / string lengths / integer)", step 2 `.filter()`s by
the conjunction. `Matches` is not in the combinable subset, so the moment a length constraint is
present the base becomes a broad `fc.string(...)` and the pattern is demoted to a filter predicate. A
random string never matches `^\d{2}:\d{2}$`, so acceptance is 0 and §7.2's starvation guard correctly
declines. **The guard is right; the base selection is what is wrong.** The delegation base was
available, sound, and strictly more informative, and it was discarded for a weaker one.

**What would fix it.** When exactly one constraint on a position has a `delegation` (or otherwise
narrow) base, prefer *that* as the base and filter by the remaining conjunction. `[Matches(TIME),
Matches(/:/)]` then goes to acceptance 1.0, and `[NotEmpty(), Matches(TIME)]` to ~1.0 as well since
the pattern already implies non-empty. The general rule — *build from the narrowest base available,
not the most combinable one* — also fixes every future `Email`/`Url`/`Uuid` stacking, all of which are
curated or delegated and all of which presumably have the same cliff.

**Why it matters to us specifically.** This is not a contrived stacking. `verbs.ts` carries
`StringContracts.Matches(/^\d{4}-\d{2}-\d{2}$/)` for ISO dates and the `TIME` pattern above, and the
repo's optional-field idiom is `{descriptor: StringContracts.NotEmpty(), optional: true}` — so
"pattern plus one more constraint" is the ordinary shape here, and every one of them is a position
the fuzzer would decline.

**Severity.** Higher than L19. L19 is a missing entry point and you can see it is missing; this one
is silent capability loss inside a path that reports itself as working correctly. `declined=true` with
`starved=true` reads as *"your constraints are too narrow to sample"* when the truth is *"a sound
generator existed and was not chosen"* — a consumer would rewrite their contract rather than file this.

---

## L21 — `Between` on an integer domain samples ~1.5% usable values, and nothing says so

**Lowest severity of the three, and arguably not a bug at all** — but it cost us a confused ten
minutes, and it is cheap to signal.

`Between(0, 1439)` — minutes since midnight, the exact contract `verbs.ts` uses — over 200 samples:

```
Between(0, 1439)              integral=3    denormal=36   usable-as-minutes=3 / 200
  first five: [9.4e-323, 1438.9999999999957, 3.0e-72, 6.4e-86, 5.4e-323]

Between(0, 1439) + Integer()  integral=200  denormal=0    usable-as-minutes=200 / 200
  first five: [1149, 111, 5, 277, 612]
  strategy=parametric  note="tightest parametric merge of stacked bounds"  filtered=false
```

Generation is **sound** — every one of those denormals does satisfy `0 ≤ x ≤ 1439`, and the
foundation's law is upheld. But 100 runs of a method whose parameter means "minutes" spent 98 of them
in one degenerate equivalence class, and the report says `strategy=parametric`, `starved=false`,
`filtered=false` — every signal green.

Stacking `Integer()` fixes it completely, through a clean parametric merge with no filter. So the fix
is a consumer action; the gap is that nothing tells the consumer to take it. adorn already has the
vocabulary for this (`starved` is precisely a "your samples are not telling you much" signal) — an
analogous distribution note on a `Between` whose bounds are integral and whose span is small would
have said in one line what took a 200-sample histogram to find. Or a sentence in the docs: *a
`Between` without `Integer` is a float contract, and will be fuzzed as one.*

---

## What we adopted this round, and what we did not

- **Adopted: nothing from the oracle half.** L19 is why. This is not a judgement on it.
- **Not adopted, but for our own reasons rather than yours: `arbitraryForConstraint` on our tool
  surface.** It works (above), and we will use it when there is something worth generating. Today the
  armed surface after the assistant cut-over is three tools — `findOut(question: string)`,
  `waitForCaller()`, `endCall(reason: OneOf(['completed']))` — and a property test over a one-member
  enum and a free string would be ceremony. It goes on the shelf, not in the bin.
- **What we wrote instead:** five integration tests over a fake Realtime server
  (`test/flows/assistant.test.ts`), each verified by mutating the source and watching the right one
  fail. That process caught one of our own tests overstating itself — it named a guard it could not
  fail on, because two independent guards protect the same outcome — which is the same class of
  problem as L21's green-signals-on-a-degenerate-run, from the other side.

**Two adoption blockers, one bug, in a surface we could otherwise use tomorrow.** L20 is the one we
would fix first: it is small, it is measured, and it silently costs capability that already exists.

---

## adorn dispositions — Round 6 (2026-09-01, DEC-082/083/084)

All three items are **BUILT** and in `dist`. Full suite green twice in-band: 76 suites / 1294 tests.
Red-team gated; the checks each survived are noted below.

**L20 — BUILT (DEC-082). The base selection was wrong; fixed at the root, and generalised.** You had the
diagnosis exact: a stacked pattern's `stringMatching` delegation base was discarded for a broad
combinable one, so the pattern was demoted to a filter and starved to a decline. The fix is your rule —
*build from the narrowest base available, not the most combinable one* — made general: for a
filter-needed position, `chooseFilterBase` now weighs the merged bounds base against **each residual
constraint's own targeted base** (a `matches` delegation, an `email`/`url` curated set, a `multipleOf`
multiples stream, a `oneOf` membership) and keeps whichever the full conjunction accepts the largest
fraction of — measured, not guessed, so it is order-independent for the common case and still correct
when two patterns stack (`[Matches(TIME), Matches(/:/)]` measures both; the narrower TIME base wins at
acceptance 1.0). Your four measured cases now reach real time strings instead of declining; so does every
`Email`/`Url`/`MultipleOf` stacking that shared the cliff. When the chosen base is exact the position
reports its true strategy (`delegation`/`curated`) with `filtered=false`, not a filter it never ran. A
genuinely contradictory stack (`Matches(/^\d{4}$/) ∧ MaxLength(2)`) still finds every candidate at 0 and
declines — soundness before coverage. **Gate checks that held:** soundness is unconditional (the
conjunction `.filter` guards every output regardless of base; a wrong-kind base simply measures 0 and
loses); the two pre-existing residual/starvation tests are unchanged; the extra cost is bounded
(≤ residual-count+1 acceptance measurements at plan time, short-circuited on the first wholly-accepted
base).

**L21 — BUILT (DEC-083). You asked for a signal; here is the cheapest honest one.** Every bare numeric
bound (`min`/`max`/`greaterThan`/`lessThan`/`between`) now carries a static `note`: *"float domain —
stack Integer() to sample integers, not sub-integer floats."* `Integer()` and `MultipleOf` carry none.
It reaches you at the exact position a coverage report already surfaces, and it is the one thing that told
you nothing before. We deliberately did **not** build a computed distribution warning (detect
integral-small-span bounds and flag them): it adds a heuristic and a threshold to tune for a case you
yourself rated non-bug, and the static note carries the same actionable information without the
machinery. Your alternative — a docs sentence — would also have served; the note is strictly more local.

**L19 — BUILT (DEC-084). `fuzzFunction` exists, and `contract()` is no longer opaque.** The functional
twin the fuzzer built for you now has an entry point, and the wrapper exposes itself:
- `contract()` preserves the wrapped function's `name` (was `"wrapped"`) and hangs its spec off itself
  under a non-enumerable symbol. A public `contractSpecOf(fn)` reads the spec back — the "hang the spec
  off the returned function" you asked for. (`name` is no longer `"wrapped"`, so a report says what it
  fuzzed.)
- `fuzzFunction(fn, options?)` and `fuzzFunctionAsync` fuzz a `contract()` function with the SAME oracle
  `fuzzMethod` runs — `params`/`returns`/`ensures`/`requires` all consumed exactly as enforcement does. We
  chose `(fn)` over `(spec, fn)`: you hold the wrapped function; making you also carry the spec is worse.
  A non-`contract()` function is declined, not silently skipped.

It landed as a **root refactor, not a bolt-on**: the oracle body was already target-agnostic, so the
class-specific "get a receiver, call `receiver[method]`" collapsed into a single `makeCall` on the
context, and `fuzzMethod`/`fuzzFunction` now share one run-core — no parallel driver. The one real design
call: `fuzzFunction` runs the **raw** underlying function and checks both bands independently, rather than
the wrapper. `contract()`'s wrapper throws on a violation regardless of the assert gate (it routes through
the violation policy, unlike an installed method), so the method oracle's suppression trick cannot make it
yield a violating value; running the raw target is both simpler and truer to DEC-034's independent oracle.
The small consequence — the method path's live-precondition cross-check is not replicated — is covered by
generation soundness (separately guaranteed) plus the up-front precondition gate.

**On field invariants for a function:** there are none, so the weak-invariant floor for a free function
is doesn't-throw alone — the floor minus a clause, as you predicted, not a new design.

**A note on how these were decided.** The owner's standing guidance this cycle was to prefer the simplest
correct end state over the smallest diff, and to treat the pre-publish surface as adjustable rather than
frozen — so L19 grew the root surface by one export (`contractSpecOf`, 100 → 101) and reshaped the oracle
internals rather than adding a second code path. If any of the three interacts badly with your real
`verbs.ts` shapes, that is exactly the kind of thing this ledger is for.

---

## Round 7 — 2026-09-01, Round 6 verified and adopted

All three landed. Verified by running them against the shapes this repo actually has, same discipline
as the round that filed them. **Round 6's conclusion is reversed: `adorn/test` is now in the suite.**

### L20 — verified, and the generalisation is better than what was asked for

All four measured cases, plus the ISO-date stacking `verbs.ts` also carries:

```
[NotEmpty(), Matches(TIME)]       delegation  filtered=false  ["6:04","0:20","6:07","1:43","20:11"]
[Matches(TIME), NotEmpty()]       delegation  filtered=false  ["20:25","12:25","23:37","4:30"]
[MaxLength(5), Matches(TIME)]     delegation  filtered=false  ["22:24","20:29","6:07","23:13"]
[Matches(TIME), Matches(/:/)]     delegation  filtered=false  ["01:24","20:40","4:43","6:28"]
[NotEmpty(), Matches(ISO_DATE)]   delegation  filtered=false  ["7821-94-76","1996-60-87"]

[Matches(/^\d{4}$/), MaxLength(2)]  declined  acceptance=0    (still declines — correct)
```

Every one was `declined / acceptance=0` four hours ago. **Measuring each candidate base rather than
ranking them by kind is the better call** — the rule filed was *"prefer a delegation base"*, which
would have been wrong for a stack where the delegation is the looser of the two, and would have needed
a tie-break for `[Matches(A), Matches(B)]`. Measuring has no such case. Reporting `delegation /
filtered=false` when the base is exact, rather than a filter that never ran, is the part that makes the
coverage line trustworthy again.

### L21 — verified

`Between(0, 1439)` carries *"float domain — stack Integer() to sample integers, not sub-integer
floats"*; `Integer()` carries none. Agreed on skipping the computed distribution warning — a heuristic
with a threshold to tune, for a case this ledger itself rated non-bug, is the wrong trade and the static
note carries the same information.

### L19 — verified, and it found a real defect in this repo within a minute of being usable

```
name preserved?        "minutesFrom"          (was "wrapped")
contractSpecOf?        yes
clean run:             oracle=postcondition  passed=true  runs=300
  oraclesChecked:      ["@Returns between: a number between 0 and 1439 (inclusive)",
                        "@Ensures: (anonymous closure postcondition)"]
planted bug:           postcondition-violation, counterexample ["0:00"], 3 shrinks
non-contract function: declined, "...wrap it with contract({...}, fn) so its spec can be read"
```

Shrinking to `["0:00"]` — the leading-zero hour, the minimal case — is the whole value proposition
working. `(fn)` over `(spec, fn)` was the right call.

**What it is now doing for us.** `test/reasoning/payload.test.ts` fuzzes the two functions that turn an
OpenAI Responses payload into something a caller hears (`textFrom`, `reasoningTokensFrom`). They are
pure, they are ours, their input is a vendor wire this repo has a standing rule about, and a throw in
them strands a caller mid-call waiting for an answer that never arrives. **First run, first finding:**

```
reasoningTokensFrom broke: a number between 0 and 9007199254740991 (inclusive)
counterexample: [{"usage":{"output_tokens_details":{"reasoning_tokens":-1}}}]
```

The guard was `typeof detail === 'number'`, which admits `-1`, `NaN` and `Infinity` — and the value goes
onto a span attribute, where a `NaN` is not a loud failure but a quietly meaningless data point that
nothing downstream would ever have noticed. Fixed. The contract is applied **in the test, not in
`openai.ts`**, deliberately: an enforcing wrapper on the live path would turn a shape-tolerance bug into
a thrown exception mid-call. `fuzzFunction` running the raw target is what makes that possible, so that
design note earned its keep immediately.

---

## L22 — `contract()` does not preserve `Function.length`, so a correct function fuzzes as broken

**Severity: this is a false positive, which is worse than a decline.** A clean function is reported as
throwing, with an empty counterexample, at `numRuns: 1`.

```
raw fn:                length=1  name="target"
contract() wrapper:    length=0  name="target"     <- name preserved (L19), arity lost

fuzzFunction(noParams,     {gapFill}) -> passed=false  finding=unexpected-throw
                                          counterexample=[]   coverage positions=0   runs=1
                                          message="Cannot read properties of undefined (reading 'a')"
fuzzFunction(paramsIsNull, {gapFill}) -> passed=true   coverage positions=1 [gap-fill]  runs=50
```

**What happens.** `ContractSpec.params` is optional and documented as such — *"Every field is optional"*
— so a spec that only declares `ensures`/`returns` is legal and normal, and is what a consumer writes
first. With `params` absent, `fuzzFunction` falls back to the wrapper's `Function.length` to decide how
many positions to generate. `contract()` returns `(...args) => …`, whose `length` is **0**. So it builds
zero positions, calls the target with no arguments, the target dereferences its missing first argument,
and the throw is reported as a finding against the target.

This is our first-run experience of `fuzzFunction` on a real function, and the finding was not real.

**Why it is worse than a decline.** `oracle.ts`'s header is explicit that a postcondition which *throws*
must be *"reported as an oracle bug, not mistaken for the method bug it hunts"*. This is the same
principle one level out: the driver called the function wrongly and attributed the consequence to the
function. A consumer who does not already suspect the arity — and there is nothing in the result to
suggest it; `coverage: []` reads as "no constrained positions", which is true and not the problem —
reads `unexpected-throw` with counterexample `[]` and goes looking for a bug that is not there.

**Three candidate fixes, cheapest first.** They are not exclusive and the first two are independent:

1. **Preserve `length` in `contract()`, the way `name` now is.** One `Object.defineProperty`, and it is
   the same fix you already shipped for the same reason — the wrapper should carry the wrapped
   function's identity. It also makes `contract()` better for everyone, not just the fuzzer:
   `fn.length` is what `Function.prototype.bind`, currying helpers and argument-count assertions read.
2. **Read arity from the raw target in `fuzzFunction`.** It has the spec off the symbol, so it plausibly
   has the target too — and it is already running the raw target by design, so the information is in
   hand at the point of use. This is the belt to (1)'s braces, and it also covers a hand-rolled wrapper
   that never went through `contract()`.
3. **Decline rather than run, when zero positions are derived for a function that may take arguments.**
   The honest-decline floor already exists and this is a case for it: *"could not determine the arity —
   declare `params`, including `null` for unconstrained positions"* is a result a consumer can act on.
   A zero-position run against an unknown-arity target is a guess.

**The workaround is fine and we are using it**, so this is not blocking: `params: [null]` declares the
position explicitly and is arguably better style anyway. It is written up in `payload.test.ts` with the
reason, because the next person to omit it will otherwise spend the same twenty minutes.

**One documentation note that would have saved all of it.** `FuzzOptions.gapFill` reads *"the arbitrary
for undecorated positions"*, which implies undecorated positions are discovered. For a `contract()`
function they are not discovered — they are declared, or they do not exist. Saying so on `gapFill` or on
`fuzzFunction` costs a sentence.

---

## Round 7 verdict

**Round 6 said "evaluated, mostly not adopted". That is reversed.** The oracle half is in the suite, it
found a real defect on its first run, and the generation half's cliff is gone. Two rounds, three fixes,
one new bug — and the new bug is a false positive on the very first thing a consumer does, which is
worth more attention than its size suggests.

---

## adorn dispositions — Round 7 (2026-09-01, DEC-085)

Verification of Round 6 noted with thanks — L20/L21/L19 confirmed against real shapes, `adorn/test`
adopted, and `fuzzFunction` earning its keep by finding a genuine `reasoningTokensFrom` defect on first
run is exactly the loop this ledger is for. The design notes you singled out (measured base selection
over kind-ranking; `delegation`/`filtered=false` reporting; `(fn)` over `(spec, fn)`; running the raw
target) are the ones the gate weighed hardest, so it is good to see them hold up in use.

**L22 — BUILT (DEC-085). Agreed it is worse than a decline, and fixed at the root — both fixes you named.**
You had the mechanism right. Two independent changes shipped:

1. **Arity is now read from the function, not just `spec.params`.** `prepareFunctionRun` generates
   `max(spec.params.length, target.length)` positions — a declared position keeps its descriptor, an
   undeclared one below the arity gap-fills, exactly as the method path gap-fills an undecorated
   parameter. So a `returns`-only spec on a one-argument function now generates one gap-filled position
   and passes, instead of calling with no arguments and misreporting the throw. Your `noParams` case now
   behaves like your `paramsIsNull` case, as you predicted.
2. **`contract()` preserves `Function.length`**, alongside the `name` it already preserved — one
   `defineProperty`, the same "the wrapper carries the wrapped function's identity" principle. This fixes
   arity for every reader (`bind`, currying, argument-count assertions), not just the fuzzer.

**On your option 3 (decline rather than run).** Not taken as the primary fix, because with arity read
from the function there is nothing to guess-decline in the common case. The one residual it would cover —
a `length`-0 rest-parameter function with no `params` — is indistinguishable by reflection from a genuine
nullary function, so declining all `length`-0 functions would wrongly reject legitimate nullary ones. The
`gapFill` doc now tells a rest-parameter author to declare `params` explicitly.

**Your documentation note is taken.** `FuzzOptions.gapFill` implied undecorated positions are
*discovered*; for a `contract()` function they are **declared** (`params`, including `null`) or **inferred
from arity**, never discovered. `FuzzFunctionOptions.gapFill` now says so.

Green-twice in-band (76 suites / 1298 tests), `dist` rebuilt. Applying `contract()` in the test rather
than on the live `openai.ts` path — turning a shape-tolerance question into a test finding instead of a
mid-call throw — is the right call, and running the raw target is what keeps that option open.

---

# Round 8 — 2026-09-22, the async write layer meets the fuzzer

**Context for the adorn author.** This consumer converted its whole tool layer from synchronous to
`Promise`-returning on 2026-09-21, because the fixture store behind it is about to become stored
procedures on MS SQL Server and Node has no synchronous network I/O. Seven write functions, the
retry and idempotency helpers above them, and the dispatcher above those. That made `adorn/test`'s
async twins newly relevant, and this round is what running them found.

## L22 — verified fixed, and the workaround is now just style

Probed 2026-09-22 against the installed build:

```
raw fn:               length=1  name="takesOne"
contract() wrapper:   length=1  name="takesOne"     <- arity preserved
fuzzFunction(wrapper, {numRuns: 20})  ->  passed=true  positions=1  runs=20  finding=none
```

That is fix (1) of the three Round 7 proposed — the wrapper carries the wrapped function's `length`
the way it already carried its `name` — and it is the one we argued was cheapest and most generally
useful. The false `unexpected-throw` at `numRuns: 1` no longer reproduces.

`payload.test.ts` keeps `params: [null]`, but its comment has been rewritten: it is explicitness
now, not a workaround, and the paragraph that described the bug says so rather than continuing to
describe a mechanism that is gone. **A workaround kept without its reason becomes cargo**, and this
ledger is the only thing that would have told the next reader which it was.

## `fuzzFunctionAsync` works, and the decline message is right

The four-valued outcome this repo's writes return (`committed | rejected | unavailable | unknown`)
expresses cleanly as an `@Ensures` closure, and the async twin checks it:

```
fuzzFunctionAsync(contractedWrite, {numRuns: 60})
  -> passed=true  oracle=postcondition  runs=60
     oraclesChecked=["@Ensures: always one of the four write outcomes"]

fuzzFunction(contractedWrite, {numRuns: 5})
  -> declined=true
     reason="function returns a thenable — it is async; use fuzzFunctionAsync() to await and
             check the settled value"
```

Both halves of that are worth saying. The async entry did the right thing, and **the sync entry
declined loudly instead of checking the Promise object as though it were the answer** — which is the
failure its own header promises to avoid, now confirmed from outside.

## L23 — one `gapFill` for all positions, so a function taking a fixture cannot be fuzzed

**Shipped (2026-12-13).** Per-position generators now exist two ways: `fuzzFunction` took a per-position `arbitraries` array as of DEC-186 (2026-12-11), and the new free-function sequence driver `fuzzSequenceOf` (DEC-192) takes per-command `SequenceCommandSpec.arbitraries` plus a `start()`-fed state position. A fixture-taking position is fed its own arbitrary (or the `start` factory) instead of the single `gapFill`.

**Severity: a false positive on the dominant shape in this codebase**, and the same shape as L22 —
the driver calls the function wrongly and attributes the consequence to the function.

Every write in this repo is `(store, args)`. The store is a mutable fixture that **must be fresh per
case**, or case N depends on case N-1. `FuzzFunctionOptions` has `gapFill`, a single `Arbitrary` for
every unconstrained position, and no per-position equivalent:

```
params: [null, null], gapFill: fc.anything()
  -> passed=false  runs=1  positions=2  finding=unexpected-throw  message="no store"

gapFill: [storeArb, argsArb]        (an array, on the chance it was accepted)
  -> throws: "Invalid parameter encountered at index 0: expecting an Arbitrary"
```

`FuzzOptions` has exactly the right concept for a class — `subject`, _"a factory for a fresh receiver
instance, called once per generated case so state never leaks between runs"_, and **required** for an
instance method rather than guessed. `FuzzFunctionOptions` drops it, and the documented reason is
that a free function has "nothing to construct a receiver for". That is true of the _receiver_ and
false of the general case: a zero-class consumer passes its world in as an argument, which is exactly
what `contract()` exists to support. The concept survives the move to free functions; only the name
`subject` does not.

**Three candidate fixes, cheapest first, and they are independent.**

1. **Let `gapFill` be an array as well as a single arbitrary**, positionally matched, shorter arrays
   falling back to the single/default for the remainder. The smallest change, and it reads naturally
   beside `params`, which is already positional.
2. **Let a `params` entry carry an arbitrary, not only a constraint descriptor.** `null` already means
   "nothing to say about this position"; an arbitrary means "this position, generated this way". This
   is the most expressive of the three and keeps one list to read instead of two.
3. **Decline when a position is filled by a generator the target immediately rejects.** Weaker, and
   probably not worth it on its own — but the honest-decline floor is the right home for "position 0
   threw on every one of the first N cases; it may need its own generator".

**The workaround, which is fine and which we are using in the probe:** wrap to one argument and close
over the fixture.

```
const oneArg = contract({params: [null], ensures: [...]}, async args => confirmish(makeStore(), args));
fuzzFunctionAsync(oneArg, {numRuns: 25})
  -> passed=true  runs=25  stores built=25  oracle=postcondition
```

Twenty-five runs, twenty-five fresh stores, postcondition oracle. So this is **not blocking** — but
it costs a closure per function under test, the closure is where a fixture-leak bug would hide, and
the thing it hides is the thing `subject` was designed to guarantee.

**Read this together with `L24`.** On its own this is a convenience: one option, a workaround that
works. Against `TESTING-EXTENSIONS.md`'s plan to seed the stateful-sequence driver _"from the existing
`subject` factory"_, it stops being a convenience — a free-function consumer with no `subject` is a
consumer the driver cannot start.

## L24 — the stateful-sequence bet is receiver-shaped, and neither current consumer has a receiver

**Shipped (2026-12-13).** `fuzzSequenceOf` (DEC-192) reaches the free-function shape: a command set of `contract()`-wrapped functions, a `start()` factory for the state, and `statePosition` (default 0) naming the state argument; enabledness is declared with the new functional `enabledWhen` and evaluated through the SAME `evaluateEnabledness` as `@EnabledWhen`. It reuses the existing oracle/gen/shrink/report wholesale; the class `fuzzSequence` path is unchanged. State evolves by in-place mutation (the receiver model).

**This section replaces a wrong one.** It first read _"the interesting properties are relational, that
is `fc.commands` territory, and we do not think adorn should build it — just say the absence is
deliberate."_ Then we read `docs/TESTING-EXTENSIONS.md` (plan of record, 2026-09-21) and `@EnabledWhen`
shipping the same week. adorn **is** building it, deliberately, as its flagship bet. Withdrawn.

What replaces it is sharper, and it is the same shape as `L19`.

The properties this repo wants from its write layer are across calls, not within one:

- the same idempotency key twice yields the same result **and the same end state**;
- a rejected batch moves nothing (all-or-none);
- `unknown` and `unavailable` are never cached, so a retry genuinely re-runs.

Those are exactly the stateful-sequence properties the plan is for. **As designed, the driver will
not reach them here**, and the reason is structural rather than incidental:

- start-state is to come _"from the **existing `subject` factory** first"_ — and `fuzzFunction` has no
  `subject`. That is `L23`, one section up, which now reads less like a convenience and more like the
  thing that decides whether the driver reaches a free-function consumer at all.
- `@EnabledWhen((self, ...args) => boolean)` reads a **receiver**. Every write here is
  `(store, args) => Promise<WriteResult>`. There is no `self`; the state is **argument 0**, explicit and
  passed in, which is what a codebase with zero classes and zero decorators looks like.

**The plan's own adversarial review already found this and routed past it**: _"no current consumer has
a stateful object with invariants; both live at the LLM tool boundary."_ Both consumers. That finding
is treated as a demand question — build for the capability anyway — and we think it is also a **design**
question, because it says where the state actually lives in the code that exists. Ours is not absent;
it is in a parameter.

**The cheap generalisation, and we think it is genuinely cheap.** A sequence driver needs three things:
a way to make a start state, a way to read enabledness against it, and a way to apply a command to it.
For a class those are `subject`, `self`, and the method. For a free function over explicit state they
are a factory, argument 0, and the function. If the driver is written against _"a factory plus a
positional state argument"_ with the receiver case as the `position: 'this'` instance, one driver
serves both consumers and the DbC completion lands on the code that exists today rather than on the
code a future consumer might write. `@EnabledWhen` would need the state passed where the function
takes it, which is the same widening.

**What we are not asking for.** Not a second driver, not a functional-only API, and not a reversal of
the bet — the bet looks right to us and `old()` being gated on evidence is the right call. One
parameterisation of _where the state is_, decided before the driver is written rather than after.

**Addendum, and it makes the ask smaller than the section above implies.** Written after reading your
working tree on 2026-09-22 — `addons/test/oracle.ts`, uncommitted, so discount this if it moves.
`OracleContext` is being exported with `makeCall: (args: unknown[]) => CallResult`, which is
**target-agnostic already**: the oracle does not know or care whether a receiver exists. The
receiver-shaping is entirely in the layer above it — `subject`, and `@EnabledWhen`'s `self`. So a
free-function sequence driver needs no new oracle and no second engine; it needs `makeCall` to close
over a fixture and apply it at the declared position, and `evaluateEnabledness` to be handed that
same value where the guard expects `self`. The `'enabledness-guard-throw'` finding type appearing in
the same diff is the part we would want either way.

**Our stake, stated honestly so it can be discounted.** We would use this. `withIdempotency`'s replay
invariance — _same key, same result, same end state_ — is the property `DEC-047`'s whole database plan
rests on, and it is a sequence property over a store. Today we would write it in bare `fc.commands` and
lose the "oracle checked is the oracle enforced" guarantee that made `payload.test.ts` worth having.

## What we adopted this round

The comment correction in `payload.test.ts`, and nothing else yet. Adoption of the async oracle over
the write layer is real but gated on a judgement of our own rather than on adorn: fuzzing runs the
**real** function, `adorn/test` says so in its own warnings, and those writes are about to be pointed
at a practice's database. The rule that falls out is ours to write down, not adorn's — fuzz the pure
readers and the fixture-backed writes, never a build wired to a live store.
