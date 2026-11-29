# adorn across languages: repositories and a shared contract IL

**Status:** PLAN (owner request 2026-11-28). Nothing created yet. Decided so far: adorn-dotnet is a separate repo;
Rust follows later; every implementation reads and writes one contract IL so implementations can be compared; .NET
packages are public `Adorn.*`. Open: D9 (canonical encoding, owner researching).

## Repositories

| Repo | Role | Package(s) | Notes |
| --- | --- | --- | --- |
| `adorn-spec` (new) | The contract IL: the normative spec, a JSON Schema for every IL document, the conformance vectors, and the conformance runner. Owned by no single implementation. | npm `@adorn/spec` (vectors and schemas as data); no runtime | Vectors move here from `adorn/test/vectors`. Spec changes go through its own DEC log. Tagged releases (`spec-v1.0.0`); implementations pin a tag. |
| `adorn` (existing) | TypeScript implementation; the reference implementation until the spec is ratified. | npm `adorn` (+ subpaths) | Keep the repo name and npm name (published, linked). Consumes `adorn-spec` at a pinned tag. |
| `adorn-dotnet` (new) | .NET implementation plus Roslyn analyzers and generators. | NuGet `Adorn.Core`, `Adorn.Annotations`, `Adorn.Analyzers`, `Adorn.Generators`, `Adorn.Schema`, `Adorn.Tools`, `Adorn.Testing`, `Adorn.OpenTelemetry` | Layout from `docs/research/dotnet-port-research.md`. NuGet `Adorn.*` availability to check. |
| `adorn-rs` (new, later) | Rust implementation: a core crate, a derive/proc-macro crate (the Rust analogue of decorators and Roslyn generators), schema, testing (proptest). | crates.io `adorn` if free, else `adorn-contracts`; `adorn-derive`, `adorn-schema`, `adorn-testing` | crates.io name availability to check. |
| `adorn-website` (existing) | adorn-ts.dev: one site for the family; gains a Spec section and per-language pages. | none | The spec's rendered docs can live here, sourced from `adorn-spec`. |

Not a separate repo: the conformance runner lives in `adorn-spec` (one place for the vectors and the thing that
runs them). Each implementation ships a small **conformance adapter** (a CLI) the runner drives.

## What the shared IL must settle

Grouped by decision. The TypeScript library already has most of these as de facto answers; the spec phase writes
them down, decides the ones that do not carry across languages, and turns each into vectors.

1. **What the IL contains, and what it does not.** In: descriptor nodes (an identity plus params), stacks, typed
   slots (`{descriptor, optional, name}`), relations (operands, references, connectives), clauses
   (`requires`/`ensures`/`returns`, `capture`), signatures (arity, `extraArgs`), trust, constructor contracts,
   contract snapshots, verdicts and value-free facts. Out: closures (carried only as an opaque marker), message
   text (free per language, DEC-111), anything language-specific about where a contract is attached.
2. **Identity namespace.** Names for built-in constraints (`number.between`, `string.startsWith`, `relation.compare`,
   ...) with a version per constraint's semantics; a reserved namespace for consumer-defined constraints
   (`x.<owner>.<name>`), which other implementations read as opaque (`unknown` / declined), never guessed.
3. **Canonical encoding (D9, owner researching).** Identity today is `JSON.stringify` in insertion order
   (`src/Core/implication.ts:219`), which other languages cannot reproduce by rule. Options: RFC 8785 (JCS),
   a key-sorted JSON subset, or CBOR deterministic encoding. Whatever is chosen also fixes how params hash and
   compare.
4. **Values JSON cannot hold, and number types.** `NaN`, `Infinity`, `-0` (already canonicalised to `0` in params,
   DEC-112 addendum), integers past 2^53, `undefined` vs `null` vs absent (TypeScript has all three; C# and Rust have
   null/`Option` and absence), dates, durations. The vectors already use a `{"$adorn": ...}` escape; the spec must
   make it normative. Decide whether the IL distinguishes integer and float (C# and Rust do natively; TS does not).
5. **Cross-language semantic traps.** Each needs a rule and vectors:
   - string length in code points (DEC-101) in all three;
   - **regular expressions**: JS, .NET and Rust `regex` differ (Rust has no backtracking or lookaround), so
     `Matches` needs a defined subset, for example I-Regexp (RFC 9485), with anything outside it opaque;
   - structural equality for `Equal` (DEC-098), key order, cycles;
   - time: exact milliseconds, the leap-second rule (DEC-102), offsets;
   - object exactness and own-key enumeration (DEC-114/116) for languages without dynamic objects.
6. **Signatures and attachment.** TypeScript checks argument counts at run time (DEC-115); .NET and Rust have them
   at compile time. The IL records the signature as data either way; each implementation states how a native
   signature maps onto it, so a snapshot from one is diffable against another.
7. **Projections.** JSON Schema and tool-schema output per descriptor must be identical across implementations
   (DEC-029: never claim more than enforcement). Specify the exact fragment per built-in, with vectors.
8. **Reasoning results.** `fragmentImplies` and `contractDiff` answers (three values, witness format, positions) are
   specified so a diff from one implementation can be checked by another; witnesses are IL values.
9. **Versioning and capabilities.** An IL version (today's `adorn.contract/1` and `adorn.verdict-vectors` v2 become
   spec-owned), semver for the spec, and a capability list each implementation publishes (which identities it
   enforces, projects and reasons about); an unsupported identity is read as opaque.
10. **Conformance.** A runner protocol (JSON lines over stdin/stdout: "check this IL contract against these values",
    "project", "diff"), a CI matrix running every implementation against the pinned vectors, and **differential
    fuzzing**: generate IL contracts and values, run every implementation, and report any disagreement.
11. **Governance.** Spec changes need a DEC in `adorn-spec` and new vectors; implementations bump their pin in a PR
    that must pass the runner. TypeScript stays the reference until spec 1.0, then the spec is.
12. **Naming the IL.** A short neutral name and media type, for example "adorn contract IL",
    `application/vnd.adorn.contract+json`, file suffix `.contract.json`. Owner's call.

## Order of work

1. **Spec phase (in `adorn-spec`):** extract the IL from adorn 0.4/0.5 behaviour, move the vectors, write the runner
   and the TypeScript adapter. Needs D9 decided. TypeScript-side changes (canonical identity, normative escapes) land
   in an adorn minor release.
2. **adorn-dotnet Phase 1:** core that passes the runner, then the Roslyn wedge (per the .NET research), gated by a
   trial on one owner MCP server.
3. **adorn-rs:** core plus derive crate against the same runner; starts once the spec has a stable 1.x.

## Checks before creating repos

- NuGet `Adorn.*` and crates.io `adorn` availability.
- npm scope `@adorn` availability (for `@adorn/spec`; the `adorn/test` add-on today is a subpath, not a scoped package).
- GitHub repo names under the owner's account.
