# Evaluation of Axiform's contracting and testing handoff

**Date:** 2026-11-27 · **Lane:** HANDOFF-EVAL · **adorn at:** `master` `c0b37a2` (published 0.3.0).
**Input:** Axiform `docs/research/adorn-handoff.md`, merged at Axiform `715e3d1f` (the file itself was written in
`803a90f9`; Axiform read adorn at `bab6c033`, v0.3.0). Context read: Axiform `docs/design/prod-divergence-milestone.md`
§2.1 to §2.5, `docs/design/dotnet-first-milestone.md` ("The Adorn session's role"), and Axiform DEC-2510.

The handoff matches its description: 46 entries in 12 groups (A to L), plus a table of nine features adorn already
took. Those nine are not re-listed here; each is in adorn (DEC-091, DEC-092, DEC-098, DEC-099, DEC-101 to DEC-107, and
the `./package.json` export in `package.json`).

## Summary

Axiform is moving its checker to .NET (DEC-2510), and its TypeScript use of adorn ends once the .NET checker agrees on
every shared vector (dotnet-first milestone, DF-8). So each idea below was judged on what it does for adorn's other
users (the voice-agent, the job agent, and anyone writing TypeScript contracts), not for Axiform. Where Axiform is the
only consumer, the row says so.

Three ideas are worth building as they are, and all three are small or medium:

- **C2, counting how often an implication's premise held.** Checked: `fuzzFunction` reports a postcondition
  `Implies(args[0] > 1000, ...)` as "clean, guarantees held" over 200 inputs drawn from `Between(0, 100)`, where the
  premise can never hold. That is the over-readable green that DEC-031 and `addons/test/report.ts` exist to prevent,
  one level down.
- **F1, a determinism oracle.** Checked: a function whose result changes on every call passes `fuzzFunction` when its
  postcondition holds either way. adorn already re-runs a failure and calls a non-reproducing one "likely
  nondeterministic" (`addons/test/oracle.ts`, `describeFinding`), but only after something fails.
- **A3, a verdict vector file for adorn's band semantics**, in adorn's own shape and owned by adorn. Its main value is
  to adorn: one file run through the decorator weave, `contract()` and `contract.checked` makes DEC-091's no-drift
  test a file of data. If Axiform wants it, it can copy it, as adorn copies Axiform's string and time vectors.

Four are useful but need a different shape: A1 (folded into A3), B3 (a case inside the planned implication engine),
C1 (relation literals as extra generator values, kept sound by the existing filter), and G2 (a function that lists
extra keys, not a third `extra` mode). Six are already in adorn. Six are on its plan of record. The remaining 27 are
declined, mostly because they belong to Axiform's product (effects, mocks, review lanes, purposes, wiring) or because
they conflict with an adorn decision (arithmetic, DEC-098; value hashes, DEC-030; length units, DEC-101).

Tally: **ADOPT 3 · ADAPT 4 · ALREADY 6 · PLANNED 6 · DECLINE 27** (46).

One correction to the handoff: G3 says `ArrayOf` has no `minItems` or `maxItems`. It has both. They are enforced and
projected (`src/Contracts/array.ts`; checked, `ArrayOf(Integer(), {minItems: 1, maxItems: 3})` emits
`{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":3}` and refuses `[]`). Only uniqueness is missing.

## How the verdicts were reached

- **ALREADY / PLANNED** cite a DEC or a file opened during this lane. "Plan of record" means
  `docs/TESTING-EXTENSIONS.md`, section "Plan of record (2026-09-21)" and the "Still future (recorded)" list above it.
- **Claims about adorn behaviour** were checked in source, or with a `ts-node` repro against `src/` (not `dist/`). The
  repro covered: `ArrayOf` counts and uniqueness, `Fields({...}, {extra: 'warn'})` (refused: "unknown extra mode"),
  `Fields` JSON text depending on key order, the verdict's keys per band, the vacuous `Implies` fuzz report, the
  impure-function fuzz run, and the default violation message.
- **Value** is the value to adorn's users: H (high), M (medium), L (low). **Cost** is S, M or L in adorn terms (S:
  one module and its tests; M: a lane; L: a new engine). **.NET** says whether the idea would belong in a .NET adorn,
  if one were made (yes: language-neutral; no: tied to TypeScript, V8 or Axiform).
- The principles applied: contracts are data (DEC-006, DEC-010), schemas and generators under-claim or decline
  (DEC-029, DEC-031), root fixes over additive workarounds, a small core with opt-in add-ons (DEC-041, DEC-044), and
  build on evidence of need (the plan of record's "evidence-gated" rule).

## Verdict table

| ID | Title | Verdict | Value | Cost | .NET | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | Shared vector files for rule semantics | ADAPT | M | S | yes | The practice is already adorn's (`test/vectors/`, `PROVENANCE.md`, DEC-101 to DEC-103); a relations file in adorn's own semantics rides with A3, not Axiform's files |
| A2 | Canonical JSON, content hashes, seeded streams | DECLINE | L | M | yes | No adorn user needs descriptor identity by hash or cross-language replay; only Axiform. If ever needed, take RFC 8785, not Axiform's key order |
| A3 | Verdict vector file for band semantics | ADOPT | M | M | yes | Turns DEC-091's no-drift test into data across all three enforcement paths; the one entry about adorn's own semantics |
| B1 | Compatibility between contracts, with a witness | PLANNED | M | L | yes | `fragmentImplies`, plan of record #4 (deferred, evidence-gated). Keep Axiform's rule: the consumer side must be read completely, or `unknown` |
| B2 | Contract change between versions | PLANNED | H | M | yes | The contract-diff projection, plan of record #4. The strongest case for un-gating B1: semver and tool-schema breaking-change checks for any adorn user |
| B3 | Exact reading of finite-valued preconditions | ADAPT | M | S | yes | Build it as the finite-domain case (`OneOf`, `Const`, `Bool`) inside `fragmentImplies`, not as a separate engine |
| B4 | The composite against its contract | DECLINE | L | M | yes | adorn has no notion of composition; B1 one level up only matters if it gets one |
| C1 | Boundary-first input generation from clauses | ADAPT | M | M | yes | Mix relation literals (and one each side) into the existing arbitraries, filtered as today; no own generator or stream |
| C2 | Counting how often an implication's premise held | ADOPT | H | S | yes | Verified gap: a never-true premise reports "clean, guarantees held". `Implies` is adorn's own clause and is data |
| C3 | Disagreement search between two realizations or readings | PLANNED | M | M | yes | "Differential testing", plan of record "Still future". Keep the re-run-both-sides rule; the phrasebook questions are Axiform's UX |
| C4 | Boundary challenge: a witness by running the producer | PLANNED | L | M | yes | The harvest path of seam testing (payoff #2). No adorn user has a declared producer-consumer seam yet |
| C5 | The text fuzzing engine | DECLINE | L | L | no | Record grammars are Axiform-specific; fast-check already shrinks and seeds; the nondeterminism oracle is F1 |
| C6 | Rulings, proposals and ruling collisions | DECLINE | L | M | yes | A human-decision workflow, Axiform's product. The persisted counterexample corpus is separately deferred (DEC-034, Phase C) |
| C7 | Contracts inferred from example inputs | DECLINE | L | M | yes | No demand; adorn's contracts are authored. Axiform's rule (never turn an observed range into a bound unasked) noted |
| D1 | The evidence ladder W0 to W4 | ALREADY | M | - | yes | clean / found / declined with scope, seed and "NOT a proof" (DEC-031, DEC-028 point 3, `addons/test/report.ts`). A shared ladder vocabulary is not needed |
| D2 | Support verdicts with `capability` | DECLINE | L | M | yes | Each projection already reports its own decline (schema `{}`, generator `declined`, normaliser opaque); a stored field would drift from the derivation (DEC-010) |
| D3 | How a call ended, and named limits | ALREADY | M | - | yes | The verdict tells `band: 'body'` (a throw) from the four violation bands (DEC-091). adorn has no evaluation limits, so there is nothing to name |
| D4 | Evidence currency by content hash | DECLINE | L | S | yes | adorn stores no evidence; a consumer can key on `toJSON()` or `sameNormalForm` (DEC-105) |
| D5 | Deterministic reports and the version that ran | ALREADY | M | - | yes | Fuzz reports carry no clock, print the seed, and replay by seed (DEC-034); the version is the `./package.json` export |
| E1 | Effects as handles; undeclared effect refused | DECLINE | M | L | yes | A large new band; side effects are stated as the adopter's (TESTING-EXTENSIONS, "The honest limit"); no adorn user has asked |
| E2 | Effect contracts: kind, retry discipline, order rule | PLANNED | M | M | yes | `@Idempotent` / `@Retry` in the flow-control add-on direction (DEC-042). Take "effect kind" and "answers that mean nothing happened" as design input |
| E3 | Order clauses over the effect-call log | PLANNED | L | M | yes | "Trace conformance", plan of record "Still future". If built, read adorn's own O1 events (`parentCallId`, DEC-076), not an effect log |
| E4 | Count clauses over an effect's end state | DECLINE | L | M | yes | Needs a simulated world adorn does not have |
| E5 | End-state cases, worlds before and after | DECLINE | L | L | yes | Axiform-specific. adorn postconditions already judge the result and `old`, not the calls made |
| E6 | `together`: all-or-nothing writes | DECLINE | L | M | no | Axiform's table mocks |
| F1 | Run twice: fresh process, reverse order | ADOPT | M | S | yes | Verified gap: an impure function passes. Build an opt-in second-call oracle in `adorn/test`; the reverse-order half needs a corpus adorn lacks |
| F2 | Banned symbols and determinism analyzers (.NET) | DECLINE | L | - | .NET only | Nothing to build in TypeScript; ready-made if a .NET adorn ever exists |
| G1 | Undeclared keys as band violations | ALREADY | M | - | yes | `Fields(..., {extra: 'reject'})` (DEC-107); blame comes from the verdict band |
| G2 | Undeclared item fields as warnings | ADAPT | L | S | yes | Not a third `extra` mode: a descriptor is a two-valued predicate. A pure `extraKeysOf(descriptor, value)` listing names and paths. Only Axiform has asked |
| G3 | Keyed lists and item-count bounds | ALREADY | L | - | yes | `ArrayOf(item, {minItems, maxItems})` exists and projects (`src/Contracts/array.ts`); uniqueness by key declined, no adorn demand |
| G4 | Arithmetic faults named on the violation | DECLINE | L | M | yes | DEC-098 and DEC-104 keep arithmetic out until it has an overflow model; a consumer brings it with `defineConstraint` |
| G5 | Lineage as a relation | DECLINE | L | S | yes | An Axiform consumer descriptor; DEC-098's docs already show the `{relation: d}` form |
| G6 | Recorded port values checked against declared types | ALREADY | L | - | yes | `Verify.check(descriptor, value)` (DEC-053) checks any value after the fact; reading a trace format is the consumer's |
| H1 | Operators beyond relations | DECLINE | L | L | yes | Arithmetic is excluded (DEC-098); time zones not built (DEC-103); list binders have no adorn demand |
| H2 | CEL as a second surface syntax | DECLINE | L | L | yes | No adorn user reads CEL; Axiform's dialect is tied to its semantics, so adorn would need its own |
| H3 | Checked predicates in a sandbox | DECLINE | L | L | no | `defineConstraint` already lets a consumer bring code; a sandbox is the wrong layer for a library |
| H4 | A cost bound per rule | DECLINE | L | M | yes | adorn relations have no binders or loops, so evaluation is bounded by the bindings; nothing to budget |
| H5 | Value limits read from SQL columns | DECLINE | L | S | yes | DEC-101 counts code points so the predicate and JSON Schema agree; a UTF-16 unit would split the meaning |
| I1 | Mock services and simulators | DECLINE | L | L | no | Axiform-specific |
| I2 | Mock against real engine | DECLINE | L | L | no | Axiform-specific |
| J1 | Review lanes | DECLINE | L | L | no | Axiform's review workflow |
| J2 | Code fingerprints and closure hashes | DECLINE | L | S | yes | Axiform's review workflow; see D4 |
| K1 | Purpose and outcomes | DECLINE | L | M | no | Axiform's product; no demand for a `@Describe` lint |
| K2 | Dangling ports and unused outputs | DECLINE | L | M | no | Needs a composition graph |
| L1 | Sensitivity by wiring; divergence disclosure | DECLINE | L | M | no | Value-free facts are already adorn's (DEC-035, DEC-036). A keyed fingerprint conflicts with DEC-030 (no hashes); "above the literal" is the side DEC-099 declined to report |
| L2 | Branch coverage from V8's counters | DECLINE | L | M | no | V8-only code coverage. adorn's "coverage-of-contract report" (plan of record "Still future") is a different thing |

## Notes on entries whose reason needs more

**A3 and A1 (the verdict vectors).** The file should be adorn's, in adorn's terms:

- A case is a spec written as serialised descriptors (`toJSON()` output, rehydrated with `constraintFromJSON`), the
  arguments, and a body written as data: `{returns: v}`, `{throws: true}`, or `{mutate: [path, value], returns: v}`
  for the `capture` cases.
- The expected verdict pins `ok`, `band`, `index`, `id`, the value-free `facts` (`constraint`, `params`, `path`,
  `rejectedBy`) and blame, under first-failure and `evaluate: 'all'`.
- The test runs every case through the decorator weave, `contract()` and `contract.checked`, and asserts they agree.
  That is the part with value to adorn, whether or not anyone else reads the file.
- Message text goes in a separate group marked "current words, not a contract". DEC-039 freezes the registry read
  surface, not the message templates, and pinning them in a shared file would freeze them by the back door.
- Relation semantics (DEC-098's structural `Equal`, `NaN`, incomparable ordering, missing paths) can go in the same
  file or a sibling `relations.json`. That is A1 in adorn's shape: Axiform's `clause-eval.json` has strong Kleene
  connectives and faults, which adorn does not have (DEC-106).

**B1, B2, B3 (reasoning across contracts).** The plan of record defers `fragmentImplies` because "real seams are
opaque `@Ensures`". DEC-098 changed half of that premise: relations are now data. B2 is the better consumer. A
library that uses adorn wants to know whether a release narrowed what it accepts or widened what it returns, and a
tool author wants to know whether a tool-schema change breaks callers. Both are B2, and both serve adorn users that are
not Axiform. The decidable subset is small and known: numeric intervals, length bounds, `OneOf`/`Const`/`Bool`
finite sets (B3), literal-text prefixes, `Fields` required/optional/extra, and `ArrayOf` counts. The answer has three
values, and an `incompatible` or `breaking` answer comes with a witness. Anything the reader cannot read, including
every closure, is `unknown`. Two rules from Axiform are worth keeping. An answer is never `compatible` because nothing
said otherwise (Axiform DEC-1615). Over-reading the producer side is safe, but under-reading the consumer side is not.
Un-gating this is an owner decision. This evaluation recommends it, with B2 as the evidence.

**C1 (boundary-first).** Today a numeric parameter descriptor hands its bounds to fast-check (parametric generation,
DEC-031). A cross-parameter or relational precondition is only filtered (`addons/test/oracle.ts`, the
`evaluatePreconditions` filter, DEC-058). Reading the literals in a relation (`Arg(0, 'x') < 500` gives 499, 500,
501) and mixing them into the base as a weighted `constantFrom` would find edge failures sooner and starve the filter
less. Soundness stays as it is, because every candidate still passes the same filter. A language-neutral stream is
declined (see A2).

**C2 (premise counts).** The relation is data, so the oracle can find every `relation.implies` node in the effective
pre- and postconditions and evaluate its `if` child on the same bindings it already builds. The report then says
"premise held on k of n" for each implication, and warns when k is 0. A closure stays opaque and is reported as "not
counted". This needs no change to core, only to `adorn/test`.

**F1 (determinism).** Add an opt-in oracle option. For each generated input it runs the body a second time on a deep
clone of the input (and on a fresh `subject` for methods), and compares the two results with the structural equality
`relation.ts` already defines (`same`). A difference is a new finding kind, reported apart from the contract oracle,
as the weak-invariant crash already is, so DEC-034's "flag exactly when the enforced wrapper throws" is unchanged for
contract findings. The reverse-order half needs a stored case list; adorn has none.

**G2 (warn on extra keys).** A `warn` mode would make a `Fields` predicate accept and also report something. A
descriptor is a pure two-valued predicate (DEC-010), so the report would need a new side channel through
`Verify.check`, the verdict, the decorator weave and the observation sink. That is not a narrow change, and DEC-107
deliberately keeps one spelling per meaning (it even refuses a stored `extra: 'allow'`). The same need is met by
inspection: `extraKeysOf(descriptor, value)` on `adorn/introspection` returns `{path, key, count}` for every
undeclared own key, with names and no values. A consumer can call it on a verdict's input or on an LLM's tool-call
arguments and emit the result where it likes. The LLM tool boundary is the one place an adorn user might want this:
a model inventing an extra argument is a signal worth logging. Build it when that user asks, not for Axiform.

**E2, E3 (effects).** Neither is built. E2 feeds the `@Idempotent` / `@Retry` design (DEC-042). Axiform's finding is
that idempotence alone is not enough: a reader also needs to know whether a repeat is harmful at all, and which
responses mean "nothing happened". E3's four order nodes (`calls`, `oneCaller`, `before`, `notAfter`) are a good small
language for trace conformance, if adorn ever builds it. They would read adorn's own observation events, which
already carry `callId`, `parentCallId` and `startedAt` (DEC-047, DEC-076), and not an effect log adorn does not
have.

**L1 (disclosure).** "Describe a violation in the clause's terms, never with the value" is already how adorn works.
Facts are value-free (DEC-035, DEC-036), and `numericBoundOf` gives the bound, not the value (DEC-099). Two parts are
declined on purpose. A keyed HMAC fingerprint is a hash of the value, which DEC-030 rules out ("no hashes", the GDPR
trap). Saying which side of a bound the value fell on is a bit of the value, which DEC-099 chose not to report.

## Shortlist: what to build next

Ranked by value to adorn's users per unit of cost:

1. **C2, premise counts in `adorn/test`.** S. No dependencies. Closes a verified false-clean.
2. **F1, an opt-in determinism oracle in `adorn/test`.** S. No dependencies. Reuses the structural equality in
   `src/Contracts/relation.ts`. Better after C2, so both land in one report-format change.
3. **A3 with A1, verdict vectors in adorn's shape** (`test/vectors/verdict.json`, plus relation-semantics cases).
   M. No code dependencies. Needs a short design note on the body-as-data form, and on keeping message text out of the
   pinned part. This is also the answer to §2.5 question 1.
4. **B2 on B1 (with B3), the contract diff and its decidable `fragmentImplies` subset.** L for B1 and M for B2 on
   top. Depends on the owner un-gating plan-of-record #4. Build B1 only as far as B2 needs it, with B3's
   finite-domain case included from the start.
5. **C1, relation literals as boundary candidates.** M. Best after C2, because the premise counts are how you would
   measure that boundary values reach more premises.

Not on the list, but ready if asked: G2's `extraKeysOf` (S), when a tool-boundary user wants extra-key reporting.

## Axiform's §2.5 questions, answered from adorn's side

**1. Does adorn want its verdict semantics written as language-neutral vectors?** Yes, as adorn's own file (A3,
shortlist item 3). It pins band order (params, requires, the body, returns, ensures), first-failure and
`evaluate: 'all'`, the short circuit before the body on a pre-call failure, blame, `capture`/`old`, and the value-free
facts. Message text is a separate, unpinned group. adorn owns the file and changes it with its own DECs. Axiform may
copy it byte for byte under the provenance practice adorn uses for Axiform's vectors (`test/vectors/PROVENANCE.md`).
It is not built yet, and Axiform's PD-2 should not wait for it. If Axiform's `enforce.json` lands first, adorn will
read it as input but will not adopt its shape unchanged. Axiform's file also pins Axiform's own additions (undeclared
ports, `not-evaluated`, arithmetic faults), and those are not adorn semantics.

**2. Does adorn's default disclosure policy have a written rule?** Yes. DEC-030: every adorn emission redacts values
by default, without reading any annotation. The rule is the pure function
`shouldDiscloseValue(sensitive) = disclosure === 'all' && !sensitive`. The placeholder is the fixed string
`[REDACTED]`, with no masks and no hashes. `@Sensitive` only vetoes, and `setValueDisclosure('all')` is the opt-in.
DEC-087 adds that `undefined` and `null` render literally. DEC-036 adds that seeing a value is not emitting it: only
emission is gated. The user guide is `docs/observability.md`. The message shape is documented at the message builder
in `src/Core/Descriptor.ts`. Checked: `contract({params: [Between(0, 10)]}, ...)(4242)` throws
`Value Error: arg0 expected a number between 0 and 10 (inclusive) but received [REDACTED] instead`. One caveat
for a checker that reproduces these words: the message templates are not part of the frozen surface (DEC-039 freezes
the registry reads). They can change in a minor release, which is why A3 keeps them out of the pinned part.

**3. Does adorn plan a second language?** No. No DEC, README section or plan in adorn mentions a .NET or other
second implementation. The `.NET` column above is there so that the question can be answered quickly if it ever comes
up. The language-neutral core would be the descriptor model, the four bands and the verdict, relations, the
normaliser, and the A3 vectors. F2's analyzers would be the .NET-only part. Until then, Axiform's C# band layer is
Axiform's code, built to adorn's semantics as they stand at 0.3.0 (dotnet-first milestone, "The Adorn session's
role").
