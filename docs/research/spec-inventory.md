# Spec inventory: adorn's serialised contract forms and a first contract IL skeleton

**Status:** RESEARCH, input to the spec phase in `docs/research/multi-language-plan.md` (adorn-spec, adorn-dotnet,
adorn-rust). No code was changed. Companion file: `docs/research/spec-inventory-capabilities.md` (the per-identity
capability matrix).

## Provenance

- **Commit read:** `ee42fd194d41b0eb24b80c417d20e461b3ae1dd2` (master `ee42fd1`, adorn 0.4.0 plus DEC-122), in a git
  worktree. Date: 2026-11-29.
- **Commands used (PowerShell):** `Get-ChildItem -Recurse` over `src/`, `addons/`, `test/` and `test/vectors/`;
  `Select-String` for `defineConstraint\b`, `constraint: '`, `JSON\.stringify`, `\$adorn`, `Matches\(`,
  `export (interface|type|function)`, DEC headings in `docs/DECISIONS.md`; a `ConvertFrom-Json` walk over each vector
  file listing its `format`, `version`, groups, every `constraint` value and every `$adorn` tag; direct reads of the
  files cited below. External: RFC 9485 (rfc-editor.org) and the Rust `regex` crate docs (docs.rs), each fetched once
  for section 5.
- **Verified vs inferred.** A plain statement with a `file:line` citation was read in code, tests or vectors at the
  commit above. A statement marked **[inferred]** is a reasoned consequence, not observed behaviour. A statement
  marked **[external]** comes from the fetched RFC or crate docs. **[not determined]** names what was searched and
  not found. Line numbers are 1-based at the commit above.

## Contents

1. Inventory of serialised forms
2. Built-in identities (summary; full matrix in the companion file)
3. The plan's 12 items: what exists, what is TypeScript-specific, the decision needed
4. A draft IL skeleton
5. Regular-expression portability
6. Open questions S1 to S24

## 1. Inventory of serialised forms

"Stable" means a format tag, a version, or a DEC states the shape as a contract; "internal" means an in-process
structure with no stated wire form; "de facto" means it is JSON in practice and pinned by tests, with no tag.

| # | Form | Produced | Consumed | Tag / version | Status | Fixing DECs |
| --- | --- | --- | --- | --- | --- | --- |
| F1 | Serialised descriptor `{kind, constraint, params}` | `toJSON` in `createDescriptor` (`src/Core/Descriptor.ts:445-449`); type at `:272-276` | `constraintFromJSON` (`Descriptor.ts:399-419`); every composite's `derive` (e.g. `src/Contracts/array.ts:88`); `readDescriptor` (`src/Core/implication.ts:253`) | none; identity is the `constraint` string, unique per process (`Descriptor.ts:356-361`) | de facto, the base of every other form | DEC-010, DEC-050, DEC-116 (retired `shape`, `Descriptor.ts:387-391`) |
| F2 | Descriptor params (any JSON object) | each factory, validated by `normalizeParams` / `cloneSerializable` (`Descriptor.ts:531-595`): finite numbers only (`:546-550`), `-0` to `0` (`:555`), plain objects only (`:565-573`), `undefined` refused (`:579-585`) | the definition's `derive`, `describe`, `schema`, `locate` | none | de facto | DEC-010, DEC-112 addendum (`docs/DECISIONS.md:1775`) |
| F3 | Nested descriptor inside params | `arrayOf.item`, `nullable.item`, `dictionary.value`, `fields.fields[name].stack[]`, `relation.satisfies.descriptor`, `relation.all/any.clauses[]`, `relation.not.clause`, `relation.implies.if/then` (see companion file) | the same | none | de facto | DEC-050 |
| F4 | Relation operand `{ref: [root, ...path]}` / `{value: json}` | `Result`, `Arg`, `Old`, `Value`, `toOperand` (`src/Contracts/relation.ts:77-101`, `src/Contracts/operand.ts:41-63`) | `evaluate` (`operand.ts:77-78`), `normalise` (`src/Contracts/normalise.ts:126-132`), diff facts (`src/Projections/contractDiff.ts:604-635`) | none | de facto | DEC-098 |
| F5 | Atom key and normal-form key: `JSON.stringify` of a descriptor | `makeAtom` (`implication.ts:219`); `key` (`normalise.ts:90`); `sameNormalForm` (`normalise.ts:257`); `readsOld` (`contractDiff.ts:734`); `strictGivesWeak` (`contractDiff.ts:766-767`) | implication subset, normal-form sort and dedupe (`normalise.ts:228-234`), diff | none; insertion-order JSON | internal, but semantics depend on it | DEC-105, DEC-112, DEC-113 |
| F6 | Contract snapshot | `contractSnapshot` (`contractDiff.ts:403-428`), from `snapshotFromMeta` (`:213-262`) or `snapshotOfMethod` (`:280-347`) | `validated` (`:359-391`), `contractDiff` (`:1258`) | `format: 'adorn.contract/1'` (`:120`) | stable by tag; validation checks only listed fields (`:359-391`), extra keys pass | DEC-113, DEC-115, DEC-118, DEC-120 |
| F7 | `ParamSnapshot` `{stack, optional?: true \| 'unknown', closures?}` | `contractDiff.ts:217-220`, `:322` | `paramDom` (`:670-676`) | inside F6 | stable with F6 | DEC-113, DEC-118, DEC-120 |
| F8 | `ClauseSnapshot` `{relation, capture?: true, id?, description?}` or `{closure: true, ...}` | `clauseOf` (`contractDiff.ts:199-211`) | `producerRelations` (`:780-782`), `proves` (`:790-812`) | inside F6 | stable with F6 | DEC-098, DEC-113, DEC-120 |
| F9 | Diff answer `{verdict, positions: [{position, band, index?, verdict, direction?, witness?, reason?}]}` | `contractDiff` (`contractDiff.ts:434-472`, `:1258`) | caller (CI) | none | de facto (typed, exported from `adorn/introspection`) | DEC-113, DEC-120 |
| F10 | Implication answer `{verdict: 'implies'} \| {verdict: 'does-not-imply', witness} \| {verdict: 'unknown', reason}` | `fragmentImplies` (`implication.ts:1212-1215`, `:1287-1305`) | caller, `contractDiff` | none | de facto | DEC-112 |
| F11 | Value-free violation facts `ViolationFacts` | enforcement paths; type `src/Core/Observation.ts:216-249`; clause identity `src/Core/relations.ts:215-230`; signature facts `src/Core/signature.ts:47-61` | sinks, `adorn/otel` (`addons/otel/sink.ts:523-543`), verdicts | none | stable by DEC (value-free), shape de facto | DEC-035, DEC-060, DEC-099, DEC-111, DEC-121 |
| F12 | Per-call verdict `ContractVerdict` / `VerdictFailure` | `contract.checked` (`src/Functional/contract.ts:200-246`) | caller | none | de facto | DEC-091, DEC-111 |
| F13 | `Verify.check` result `CheckResult` | `src/Validation/Verify.ts:90-141` | caller | none | de facto | DEC-059, DEC-060, DEC-099, DEC-121 |
| F14 | Localization `{path?, expected?, rejectedBy?, inputKeys?}` | `locate` hooks; `nestLocation` (`Descriptor.ts:153-166`), `localizeRejection` (`:174-187`) | F11, F13 | none | internal shape surfaced through F11/F13 | DEC-060, DEC-099, DEC-121 |
| F15 | Install facts `ParameterInstallFacts` / `InstalledContract` | `recordParameterInstallFacts` (`src/Core/ContractRegistry.ts:2221-2262`); types `:356-391` | `snapshotOfMethod` (`contractDiff.ts:281-288`) | none | **internal** (holds live descriptors and closures; serialised only through F6) | DEC-113, DEC-115, DEC-119, DEC-120 |
| F16 | Class JSON Schema document (draft 2020-12) | `schemaForClass` (`src/Projections/schema.ts:253`), bundle (`:992-1004`), `generateSchema` (`:664`) | external validators | `$schema` dialect (`schema.ts:211`) | stable by DEC-029 rules; byte layout set by `canonicalize` (`:1011-1078`) | DEC-029, DEC-067, DEC-107 |
| F17 | Tool schema `{type:'object', properties, required, additionalProperties:false, title?, description?}` | `toolSchemaFrom` (`schema.ts:529-578`), `toolSchemaForMethod` (`:375`) | LLM providers | none; OpenAI strict profile via options (`schema.ts:164-197`) | stable by DEC | DEC-048, DEC-061, DEC-069, DEC-071, DEC-072, DEC-093 |
| F18 | Per-descriptor schema fragment | each definition's `schema` hook (companion file) | F16, F17 via `mergeFragments` (`schema.ts:958-989`) | none | de facto, pinned by unit tests only (`src/Projections/schema.test.ts`, `src/Contracts/constraints.test.ts:835-836`) | DEC-029, DEC-101, DEC-102, DEC-103 |
| F19 | Docs model `ClassDoc` / `ConstraintDoc` `{constraint, kind, params, expectation}` | `documentClass` (`src/Projections/docs.ts:112-124`, `:252`) | the markdown renderer | none | internal model | DEC-006, DEC-039 |
| F20 | Verdict vectors | `test/vectors/verdict.json` | `test/verdict-vectors.test.ts` | `format: 'adorn.verdict-vectors'`, `version: 2` (`verdict.json:2-3`) | stable, adorn-owned (`test/vectors/PROVENANCE.md`) | DEC-111, DEC-118 |
| F21 | Relation vectors | `test/vectors/relations.json` | `test/verdict-vectors.test.ts` | `format: 'adorn.relation-vectors'`, `version: 1` (`relations.json:2-3`) | stable, adorn-owned | DEC-098, DEC-111 |
| F22 | The `{"$adorn": ...}` value escape | prose in `verdict.json:18-20`, `relations.json:11-13`; decoder `test/verdict-vectors.test.ts:147-172` | vector tests | inside F20/F21 | test-only today | DEC-111 |
| F23 | Axiform string and time vectors | `test/vectors/rule-strings.json`, `rule-time.json` (copied byte for byte; hashes in `PROVENANCE.md` and `rule-time.provenance.json`) | `test/string-vectors.test.ts`, `test/time.test.ts`, `addons/test/formats.test.ts` | `schema: 'axiform.test-vectors/0'` (`rule-strings.json:2`, `rule-time.json:2`) | owned by Axiform | DEC-101, DEC-102, DEC-103 |
| F24 | OTel attributes from facts | `violationAttributes` (`addons/otel/sink.ts:523-543`); path joined with `.` (`:540-541`) | OTel backends | prefix `adorn` (`sink.ts:149`) | de facto | DEC-035, DEC-121 |

**Findings from the inventory.**

- The same "slot" has four spellings: `ParamSnapshot {stack, optional?: true|'unknown', closures?}` (F7), the
  vector slot `descriptor | {descriptor: d | d[], optional}` (`verdict.json:7`, `test/verdict-vectors.test.ts:56-57`),
  the `Fields` field `{stack, optional?, description?, default?}` (`src/Contracts/object.ts:144-149`), and the
  `ToolParamSpec` input `{descriptor, optional?, description?, default?}` (`schema.ts:494-503`, TS input only).
- `capture` has two spellings: `capture: true` in a snapshot (`contractDiff.ts:139`) and `capture: "args"` in the
  verdict vectors (`verdict.json:1538`, decoded at `test/verdict-vectors.test.ts:198-202`).
- No form carries a version per identity. Only F6, F20, F21 carry a format tag; F1, the base of all of them, does not.
- adorn has three different "canonical" JSON orders today: insertion order (F5), JS default `sort()` on keys in the
  normal form's object literals (`normalise.ts:120`), and a keyword-ranked order for schemas (`schema.ts:1028-1078`).
- The projections (F16-F18) have no vector file; they are pinned only by Jest assertions.

## 2. Built-in identities

41 definitions at the commit (34 value identities, 7 relations), found as the 41 `defineConstraint<` calls in
`src/Contracts/` (search command in the provenance). The full table (params, defining line, schema fragment,
implication reading, diff support, arbitrary) is `docs/research/spec-inventory-capabilities.md`. In brief:

- **Number (8):** `min`, `max`, `greaterThan`, `lessThan`, `between`, `integer`, `finite`, `multipleOf`
  (`src/Contracts/number.ts:250-325`).
- **String (17):** `minLength`, `maxLength`, `notEmpty`, `string`, `matches`, `email`, `startsWith`, `endsWith`,
  `contains`, `format`, `url`, `uuid`, `dateTime`, `ipv4` (`src/Contracts/string.ts:522-709`); `time.date`,
  `time.timestamp`, `time.duration` (`src/Contracts/time.ts:276-308`).
- **Generic (9):** `boolean`, `oneOf`, `const`, `nullable`, `arrayOf`, `dictionary`, `fields`, `defined`, `function`.
- **Relations (7):** `relation.compare`, `relation.satisfies`, `relation.all`, `relation.any`, `relation.not`,
  `relation.implies` (`src/Contracts/relation.ts:152-286`), `relation.time` (`time.ts:395`).
- **Retired:** `shape` (`Descriptor.ts:387-391`). **Facts-only strings:** `_OTHER`, `signature.arity`.
- 21 have an exact implication reading; 13 value identities and all 7 relations are atoms matched by identical JSON.
  Every value identity has a schema hook; no relation does. `finite`, `string` and `boolean` have no arbitrary case.

Naming: built-in identities are flat camelCase strings except the dotted `time.*` and `relation.*` families. The
plan's example names (`number.between`, `string.startsWith`) do not exist today; see S2.

## 3. The plan's 12 items

Each item: **Exists** (what adorn does, cited), **TS-specific** (what does not carry to C# or Rust), **Decision**.
Items marked **D9-dependent** change with the canonical-encoding choice.

### Item 1. What the IL contains

**Exists.** Descriptors (F1), stacks as arrays of descriptors (F7, `readStack` at `implication.ts:369-371`), slots
(four spellings, section 1), relations (F4), clauses (F8), signature as `arity` + `extraArgs` (F6 fields at
`contractDiff.ts:158`, `:164`), trust (`:184`), snapshots (F6), verdicts (F12, F20), value-free facts (F11).
Closures are carried only as markers: `{closure: true}` for a clause (`contractDiff.ts:143`), `closures: n` for a
parameter (`:132`), `enabledWhen: n` for guards (`:176`), and `_OTHER` in facts (`relations.ts:229`). Message text
is outside the pinned fields: the `messages` group is "current words, not a contract" (`verdict.json:2139`).

**Not present today.** Constructor contracts and field (class invariant) contracts have no snapshot form: F6 covers
a function or one method; field contracts appear only in F16 and F19. Searched: `contractSnapshot` call forms
(`contractDiff.ts:396-401`) and the `ContractSnapshot` fields (`:151-185`). **[not determined]** whether the
constructor band (deferred per memory notes) will reuse F6.

**TS-specific.** `ParamSnapshot.optional: 'unknown'` and `extraArgs: 'unknown'` exist because a decorated method
may never have been installed at runtime (`contractDiff.ts:127-130`, `:160-163`); a compiled C# or Rust contract
has no such state **[inferred]**. `description` on a clause is human text that rides in identity-free metadata
(`contractDiff.ts:141`).

**Decision.** The IL's top-level document types (contract, descriptor, verdict, facts, diff answer); whether field
and constructor contracts are in IL 1.0; whether `'unknown'` states are IL values or an adapter concern (S5).

### Item 2. Identity namespace

**Exists.** One flat string per identity; uniqueness enforced per process (`Descriptor.ts:356-361`); an unknown
identity throws on rehydration (`Descriptor.ts:413-416`) and is read as an atom by the implication engine, whose
`check` is then absent (`implication.ts:212-220`), so `fragmentImplies` returns `unknown` with a reason
(`implication.ts:1295-1300`). No version per identity. A consumer identity is any string passed to
`defineConstraint`; there is no reserved prefix.

**TS-specific.** "The module defining it must be imported" (`Descriptor.ts:415`, `introspection.ts` side-effect
imports) is a module-load rule. DEC-101 changed `minLength`'s predicate without changing its identity or params, and
the engine states it cannot see that (`implication.ts:36-38`): semantics versions are not in the data.

**Decision.** Keep flat names or move to the plan's dotted family names (S2); a semantics version per identity (S3);
the consumer namespace form and the rule that an unknown identity is opaque everywhere (S4).

### Item 3. Canonical encoding (D9) - D9-dependent by definition

**Exists.** Identity and equivalence are `JSON.stringify` in insertion order in five places (F5). The normal form
sorts children by those strings with JS `Array.prototype.sort` (`normalise.ts:234`) and orders `Equal` operands by
comparing the strings (`normalise.ts:142`), so normal-form output depends on the serialisation, not only equality.
Object literals inside operands get JS-sorted keys (`normalise.ts:116-124`). Schemas use their own key order
(`schema.ts:1011-1078`).

**TS-specific.** Insertion order is a property of the JS object that built the params; a C# attribute or a Rust
derive produces its own order **[inferred]**. JS `Object.keys` also puts integer-like keys first in ascending order
regardless of insertion, so a `Fields` with a field named `"2"` serialises it first **[inferred from the language;
no adorn test pins it]**. JS `sort()` and `<` on strings order by UTF-16 code units.

**Options, neutrally.**

| Option | What it fixes | Consequences for adorn | Cross-language cost |
| --- | --- | --- | --- |
| RFC 8785 (JCS) | Key order (UTF-16 code-unit sort), number text (ECMAScript shortest round-trip), string escaping | Every in-process atom key and normal-form ordering changes (for example `between` serialises `{"max","min"}`, `relation.compare` `{"left","op","right"}`); stored snapshots stay readable because keys are recomputed on read **[inferred]**; numbers are IEEE doubles; an integral double past 2^53 is written exactly, an integer that is not a double cannot be written by any JSON option (adorn's params are already finite doubles, `Descriptor.ts:546`, with `-0` mapped to `0` at `:555`) | Libraries exist for .NET and Rust **[inferred]**; key order matches JS `<` for comparing two strings, but normal-form ordering still changes, because the normal form sorts serialised texts whose key order JCS changes (`normalise.ts:90`, `:142`, `:234`; left column) |
| Key-sorted JSON subset (spec-defined) | Whatever the spec writes | The spec must itself define number formatting, escaping and the key-order collation (UTF-16 vs code point vs UTF-8 bytes); without that it is not reproducible by rule | Each implementation writes its own encoder |
| Deterministic CBOR (RFC 8949 section 4.2) | Binary layout, bytewise key order, preferred (shortest) number encoding | Distinguishes integer from float, and can encode `NaN`, `Infinity`, `-0`, `undefined` natively, which removes the need for F22 at the byte layer; descriptors would no longer be their JSON, so DEC-010's "the wire form is the descriptor" and every JSON-based reader (vectors, schemas) would need a JSON mapping alongside | Binary tooling; humans read vectors in JSON regardless **[inferred]** |

**The peer proposal.** Per the brief, a peer project has proposed RFC 8785 as the byte layer with a separate semantic
normal form defining equivalence. (It is Axiform's RFC 0001, Shared Contract Format, Draft 4 at Axiform `ef97b637`,
which is kept in the Axiform repository, not this one; `docs/research/axiform-handoff-evaluation.md:64` records only
"If ever needed, take RFC 8785, not Axiform's key order", and `docs/research/dotnet-port-research.md:269-274`
recommends JCS.) Assessment of `contractSnapshot` / `contractDiff` as that normal form, from the code:

- **The snapshot is a serialised form, not a normal form.** `clauseOf` stores `relation.toJSON()` as written
  (`contractDiff.ts:210`), not `normalise(...)`; stacks keep declaration order (`:218`, `:307`); nothing dedupes or
  sorts a stack; `Between(0, 10)` and `[Min(0), Max(10)]` are different snapshots for the same set. So two snapshots
  of equivalent contracts can differ in bytes under any encoding.
- **`normalise` is a normal form for relations only** (`normalise.ts:1-49`), sound and not complete
  (`normalise.ts:9-10`, `:252-255`), and leaves `relation.satisfies`, `relation.time` and consumer clauses opaque.
- **`contractDiff` is a refinement check, not an equivalence.** `compatible` means old callers are safe
  (`contractDiff.ts:8-15`), a direction; equivalence would be `compatible` both ways. It is three-valued, so for
  atoms and closures it often answers `unknown` (`:1149`, `:1278`), and it never proves a closure
  (`contractDiff.ts:42`).
- **Its witnesses are search-dependent.** Candidates are bounded (`MAX_TRIES = 600` at `contractDiff.ts:818`,
  `slice(0, 40)` at `:824`, `MAX_CANDIDATES` in `implication.ts:1191-1194`), so which witness is returned, and in an
  edge case whether one is found, depends on candidate order. Two implementations agree on `breaking` only if the
  search is specified or the spec checks witnesses rather than compares them **[inferred]**.
- **Fit:** good as the document envelope (the IL's contract document can be F6); partial as the equivalence
  definition. A semantic normal form would need, beyond what exists: a stack normal form (merge `min`/`max`/`between`,
  sort, dedupe), `Fields` key ordering, `oneOf` member ordering (members are compared by `===`,
  `src/Contracts/enum.ts:70-73`, so order is not semantic), and the relation normal form applied inside snapshots.

### Item 4. Values JSON cannot hold, and number types - partly D9-dependent

**Exists.** Params refuse `NaN`/`Infinity` (`Descriptor.ts:546-550`) and canonicalise `-0` (`:555`); `oneOf` and
`const` members must be JSON primitives (`enum.ts:120-173`, `:208-216`). Values (arguments, results, witnesses) can
be anything; the vectors escape `NaN`, `Infinity`, `-Infinity`, `-0`, `undefined` and `Date` as `{"$adorn": ...}`
(`verdict.json:18-20`; decoder `test/verdict-vectors.test.ts:147-172`; used in `relations.json` at `:300`, `:346`,
`:438`, `:598`, `:963`). A witness may be `undefined`, `NaN` or a function (`implication.ts:1180-1189`,
`:1197-1199`), none of which `JSON.stringify` keeps.

**TS-specific.** Three absences: `undefined`, a missing key, and (for arguments) a trailing `undefined` that the
signature does not count (`src/Core/signature.ts:32-36`). `Fields` treats an own key holding `undefined` as absent
(`object.ts:268`), while structural `Equal` counts it as a key (`src/Contracts/equality.ts:50-53`). `Date` objects in
bindings compare by `getTime()` (`equality.ts:20-23`). Integers are doubles: `integer` is `Number.isInteger`
(`number.ts:194`), and the engine steps past 2^53 by doubles (`implication.ts:397-408`).

**Escape ambiguity.** Any object with a `$adorn` key is decoded (`verdict-vectors.test.ts:151`), so a real value
`{"$adorn": "NaN"}` cannot be written. The decoder also throws on an unknown tag (`:166`).

**Decision.** Normative escape including how to write a literal `$adorn` key (S7); whether the IL distinguishes
integer from float (S8); the IL's model of absence (S9); whether `Date` is an IL value (S10). CBOR (D9) would encode
most of these natively; JSON options need the escape.

### Item 5. Cross-language semantic traps

**String length (DEC-101).** Code points, with a lone surrogate counting one (`string.ts:126-147`). .NET strings are
UTF-16 and can hold lone surrogates; Rust `str` cannot hold a lone surrogate at all **[inferred]**, so the vectors
with lone surrogates (string length and literal-text cases in `rule-strings.json`) are unrepresentable as Rust
`String` input. Decision S11.

**Literal text (DEC-102).** `startsWith`/`endsWith`/`contains` compare UTF-16 code units (`string.ts:186-206`),
including lone surrogates. Rust compares UTF-8 bytes; for well-formed strings a UTF-16 code-unit prefix and a UTF-8
byte prefix agree except at a split surrogate pair, which Rust cannot represent **[inferred]**.

**String ordering.** `relation.compare` orders strings with JS `<` (`relation.ts:125-135`): UTF-16 code-unit order.
Rust `str` `Ord` is byte order, which equals code-point order and differs from UTF-16 order for characters
U+E000-U+FFFF against supplementary characters **[inferred]**. .NET `string.CompareOrdinal` is UTF-16 order; the
default `string.Compare` is culture-sensitive **[inferred]**. Decision S12.

**Regular expressions.** Section 5.

**Structural equality (DEC-098).** `same` (`equality.ts:19-55`): arrays element-wise with holes as `undefined`, plain
objects by own enumerable keys, `Date` by time, other objects by identity, cycles assumed equal on revisit, `-0`
equal to `0` and `NaN` unequal to itself via `===` (`:24`). Key order does not matter. C# and Rust need a stated
JSON-value model; "plain object" and "own enumerable" are JS concepts **[inferred]**. Pinned by
`relations.json` groups `equal-structural` (15 cases) and `nan` (7).

**Time (DEC-102, DEC-103, DEC-104).** Exact integer milliseconds, proleptic Gregorian, no leap seconds for
`time.*` (`time.ts:14-27`); `dateTime` accepts second 60 only at 23:59:60 UTC (`string.ts:372-379`). Arithmetic is
plain doubles kept exact under 2^53 (`time.ts:159-196`); i64 in C#/Rust holds the same range **[inferred]**. Already
language-neutral and vectored (`rule-time.json`, `rule-strings.json`).

**Objects (DEC-114, DEC-116).** Exactness is "own enumerable keys not declared" (`object.ts:211-217`, `:278`); the
first extra key reported in `path` is the first in JS own-key order (`firstExtraKey`, `object.ts:211-216`, called at
`:322`). C# and Rust inputs are
typed objects or JSON documents; the IL must define the key set of an input value and the order "first" means
**[inferred]**. Decision S13.

**Numbers.** `multipleOf` uses an `8 * Number.EPSILON` relative tolerance for fractional operands
(`number.ts:217-227`); a port must reproduce this exactly or the predicate differs. `oneOf` uses `===`
(`enum.ts:70-73`). Decision S8.

**URL.** `url` parses with the WHATWG `URL` constructor (`string.ts:239-251`). `System.Uri` is not WHATWG-conformant;
Rust's `url` crate targets WHATWG **[inferred]**. Decision S14.

### Item 6. Signatures and attachment

**Exists.** `arity` + `extraArgs` in F6 (`contractDiff.ts:153-164`); enforcement refuses a call past the signature
with facts `signature.arity` / `{max}` (`signature.ts:22`, `:47-61`), pinned by the `signature` vector group
(6 cases). For decorated methods the signature is the typed positions (DEC-119), read from install facts
(`contractDiff.ts:337-338`).

**TS-specific.** Trailing-`undefined` counting (`signature.ts:32-36`); `extraArgs: 'unknown'` for never-installed
methods; `Function.length` and default-parameter optionality (`contractDiff.ts:313-321`). C# has overloads,
`params` arrays and optional parameters with defaults; Rust has fixed arity **[inferred]**.

**Decision.** How each language maps a native signature onto `arity`/`extraArgs`/`optional` (S15); whether the IL
names parameters (the snapshot does not; names exist only in docs and facts, `Observation.ts:240`).

### Item 7. Projections

**Exists.** One fragment per identity (companion file); conjunction merge (`schema.ts:958-989`): repeated lower
bounds take the max, upper bounds the min, `integer` beats `number`, otherwise `allOf`; tool tightening and the
OpenAI strict pass (`schema.ts:887-951`); key ordering by `canonicalize` (`schema.ts:1011-1078`), which also sorts
property names, with names that equal a keyword (`type`, `description`) ranked by the keyword table **[inferred
from `compareKeys`, `schema.ts:1071-1078`]**. Under-claim rules are per identity in code comments (for example
`string.ts:581-589`, `:208-217`; `time.ts:296-301`).

**TS-specific.** Emitted patterns are ECMA-262 source (`string.ts:158-165`), which is what JSON Schema specifies, so
this carries; the escaping rule assumes the validator may apply `u` (`string.ts:209-213`).

**Decision.** Projection vectors per identity with semantic (parsed) comparison or byte comparison (S16); whether
key order is part of the projection contract (D9-dependent if bytes are compared); whether the OpenAI strict profile
is in the spec or per implementation (S17).

### Item 8. Reasoning results

**Exists.** F10 and F9 shapes; witness kinds `{value}`, `{args}`, `{result, args}` (`contractDiff.ts:455-463`);
positions `params[i]`, `signature`, `requires[j]`, `returns`, `ensures[j]`, `enabledWhen`, `trust.input`,
`trust.output`, `value` (`:441-449`); overall verdict ordering breaking > unknown > compatible (`:485-489`). Reasons
are English sentences (`implication.ts:1307-1311`, `contractDiff.ts:1207`, `:1243`).

**TS-specific.** The witness search heuristics (item 3); a witness may be a JS function (`implication.ts:1197`).

**Decision.** What another implementation checks: the verdict, or also the witness, and whether a witness must be
re-checked rather than matched (S18); reasons as free text plus a machine code (S19).

### Item 9. Versioning and capabilities - D9-dependent for identity hashing

**Exists.** Tags `adorn.contract/1`, `adorn.verdict-vectors` v2, `adorn.relation-vectors` v1. DEC-115 kept
`adorn.contract/1` through a shape change because "the format has not been released" (`docs/DECISIONS.md:1838`);
0.4.0 has since shipped (`795aa60`). No capability list exists; `getConstraintIdentities` lists registered
identities in-process (`Descriptor.ts:377-381`).

**Decision.** Re-tag the snapshot under the spec (S6); a published capability document per implementation listing
identities with enforce / project / reason / generate flags (S20). The companion matrix is a first draft of adorn's.

### Item 10. Conformance

**Exists.** One runner pattern: `test/verdict-vectors.test.ts` runs every case on three enforcement paths and
requires them to agree except on `trust`, `parameterName`, `parameterType` (`docs/DECISIONS.md:1751`). Bodies are
data (`verdict.json:9`); `capture: "args"` is the only capture vocabulary (`verdict-vectors.test.ts:198-202`).
Axiform vectors are hash-checked copies (`PROVENANCE.md`).

**TS-specific.** The decorator path; `durationMs` and `message` in verdicts (`contract.ts:208-246`), which the
vectors already omit.

**Decision.** Runner protocol (S21); which current tests become vectors first (S22).

### Item 11. Governance

**Exists.** Vector ownership and copy-with-provenance practice (`PROVENANCE.md`); DECs in `docs/DECISIONS.md`.
Nothing TS-specific. **Decision:** where DECs about IL semantics live once `adorn-spec` exists, and how existing
DECs (DEC-029, DEC-098, DEC-101 to DEC-122) are cited or re-stated there (S23).

### Item 12. Naming the IL

**Exists.** `adorn.contract/1`, `adorn.verdict-vectors`, `adorn.relation-vectors`. **Decision:** owner's call (S24).

## 4. Draft IL skeleton

Derived from current outputs. Every field cites its source; **[proposed]** marks a field that does not exist today.
Shapes are JSON with TypeScript-style annotations for brevity.

### 4.1 Value encoding

```text
IlValue := JSON value
         | {"$adorn": "NaN" | "Infinity" | "-Infinity" | "-0" | "undefined"}
         | {"$adorn": "date", "value": string}
```

Source: `verdict.json:18-20`, decoder `test/verdict-vectors.test.ts:147-172`. Open: literal `$adorn` keys (S7),
integer/float (S8), `date` (S10), function witnesses (S18).

### 4.2 Descriptor node

```text
Descriptor := {
  "kind": "number" | "string" | "generic",     // ConstraintKind, src/Core/Descriptor.ts:68
  "constraint": string,                        // identity, Descriptor.ts:220, :274
  "params": object                             // JSON object, Descriptor.ts:71, validated :531-595
}
```

Every built-in's `params` shape is in the companion file. **[proposed]** an identity namespace rule (S2, S4) and an
optional `"v": int` semantics version per identity (S3). `kind` is redundant with the identity for built-ins
(fixed per definition, `Descriptor.ts:446`); it matters only for unknown identities, where it is the one thing a
reader learns (S1).

### 4.3 Operand and relation

```text
Operand := {"ref": [("result" | "args" | "old"), ...(string | non-negative int)]}   // operand.ts:11-25, :41-63
         | {"value": JSON}                                                          // operand.ts:19
Relation := Descriptor whose "constraint" starts with "relation."                   // relation.ts, time.ts:395
```

An `args` reference must have an index second (`operand.ts:54-56`); `old` is valid only under a clause with a
capture (`relation.ts:89-96`). `relation.*` params: companion file, relation table.

### 4.4 Slot

```text
Slot := {
  "stack": [Descriptor],            // ParamSnapshot.stack, contractDiff.ts:125; Fields field stack, object.ts:145
  "optional"?: true,                // contractDiff.ts:130; object.ts:146 (boolean there)
  "closures"?: int,                 // opaque closure checks at this position, contractDiff.ts:132
  "description"?: string,           // Fields field, object.ts:147; ToolParamSpec, schema.ts:500
  "default"?: JSON                  // Fields field, object.ts:148; ToolParamSpec, schema.ts:502
}
```

This unifies the four spellings in section 1. `optional: 'unknown'` (`contractDiff.ts:130`) is left out pending S5.
`description` and `default` change a `Fields` descriptor's identity today because they live inside `params`
(`object.ts:157-158`); S1 decides whether they move to metadata.

### 4.5 Clause

```text
Clause := {"relation": Relation, "capture"?: true, "id"?: string, "description"?: string}  // contractDiff.ts:136-142
        | {"closure": true, "capture"?: true, "id"?: string, "description"?: string}      // contractDiff.ts:143
```

The vectors spell capture `"capture": "args"` (`verdict.json:1538`); the snapshot spells it `true`. **[proposed]**
one spelling: a closed vocabulary (`"args"` is the only one the vectors need), with `true` meaning "a closure capture
the IL cannot read" (S1).

### 4.6 Signature

```text
Signature := {"arity": int >= 0, "extraArgs": "refuse" | "allow"}   // contractDiff.ts:158, :164; signature.ts:19
```

Today these sit flat on the snapshot; `'unknown'` is a third `extraArgs` value for uninstalled methods (S5).

### 4.7 Contract document (= snapshot)

```text
Contract := {
  "format": "adorn.contract/1",                     // contractDiff.ts:120, :152 ([proposed] spec-owned tag, S6, S24)
  "arity": int, "extraArgs": "refuse" | "allow",    // 4.6
  "params": [Slot | null],                          // contractDiff.ts:170 (null: nothing checked)
  "requires": [Clause],                             // :171
  "returns"?: [Descriptor],                         // :173
  "ensures": [Clause],                              // :174
  "enabledWhen"?: int,                              // :176, count of opaque state guards
  "trust"?: {"input": "guard" | "assert", "output": "guard" | "assert"},  // :184
  "name"?: string                                   // [proposed]: no snapshot names its function today
}
```

`validated` (`contractDiff.ts:359-391`) is the de facto schema: integer `arity >= 0`, `params.length <= arity`,
known `extraArgs`, serialised stacks, clause shapes, trust values. It does not refuse unknown keys; under the
strict-by-default principle the IL's JSON Schema probably should **[inferred]** (S6).

### 4.8 Facts and verdict

```text
Facts := {
  "constraint": string, "kind": ConstraintKind, "params": object,   // Observation.ts:217-219
  "path"?: [string | int],                                          // :231; caller keys "[REDACTED]", redaction.ts:59
  "rejectedBy"?: Descriptor,                                        // :239
  "parameterIndex": int,                                            // :245; -1 for returns and clauses, Observation.ts:71
  "trust": "guard" | "assert", "blame": "caller" | "callee",        // :247-248
  "expectation": string, "parameterName"?: string, "parameterType"?: string   // :220, :240, :246: free text, unpinned
}
Verdict := {"ok": true, "value": IlValue}
         | {"ok": false, "band": "body"}
         | {"ok": false, "band": "params" | "requires" | "returns" | "ensures", "index": int,
            "id"?: string, "facts": Facts, "blame": "caller" | "callee", "value"?: IlValue}
```

Verdict source: `verdict.json:11`, `test/verdict-vectors.test.ts:66-81`. The vectors pin only `constraint`,
`params`, `path`, `rejectedBy` of the facts (`verdict-vectors.test.ts:66-71`); `expectation` is `describe()` prose
(`Observation.ts:220`), so it is message text under DEC-111 even though it sits in the value-free facts and in an OTel
attribute (`addons/otel/sink.ts:527`) (S19). Runtime verdicts add `durationMs`, `message`, `error`, `failures`
(`contract.ts:208-246`); `failures` is the `evaluate: "all"` form (`verdict.json:10`).

### 4.9 Reasoning answers

```text
Implication := {"verdict": "implies"} | {"verdict": "does-not-imply", "witness": IlValue}
             | {"verdict": "unknown", "reason": string}                       // implication.ts:1212-1215
Diff := {"verdict": "compatible" | "breaking" | "unknown",
         "positions": [{"position": string, "band": DiffBand, "index"?: int, "verdict": ...,
                        "direction"?: "narrowed-input" | "widened-output",
                        "witness"?: {"args"?: [IlValue], "result"?: IlValue, "value"?: IlValue},
                        "reason"?: string}]}                                  // contractDiff.ts:434-472
```

## 5. Regular-expression portability

### 5.1 Where a regex enters a contract

| # | Entry | Carried in the IL? | Source | Engine today |
| --- | --- | --- | --- | --- |
| R1 | `matches` params `{pattern: {source, flags}}`, any user pattern | yes | `string.ts:70-78`, `:576-589`, built by `toPatternSpec` (`:733-768`) | ECMA-262 `RegExp`, `test` (unanchored search) (`:227-230`) |
| R2 | `email` params, the fixed canonical pattern or any stored one | yes | `string.ts:275-280`, `:598-621` | same |
| R3 | `startsWith`/`endsWith`/`contains` fragments: escaped literal plus `^`/`$` | projection only | `string.ts:163-165`, `:214-217` | emitted for JSON Schema validators |
| R4 | `format` fragments: `^[0-9A-Fa-f]+$`, `^[0-9a-f]+$`, `^[0-9]+$`, `^[A-Za-z]+$`, `^\+[1-9][0-9]{1,14}$`, `^https?://` | projection only; the predicate is fixed code | `string.ts:424-491` | emitted |
| R5 | `time.duration` fragment `DURATION_SOURCE` (no lookaround by design) | projection only | `time.ts:147-154`, `:307` | emitted, also run as the predicate's first check (`:171`) |
| R6 | Implementation regexes behind fixed predicates (UUID, RFC 3339, IPv4, URL rest, time readers) | no; semantics are the prose definitions | `string.ts:315-333`, `:424-432`; `time.ts:89-91`, `:156-157` | internal |
| R7 | `adorn/test` generation of `matches` via `fc.stringMatching` | no | `addons/test/arbitraries.ts:470-491` | fast-check inverter |

`matches` and `email` are atoms in the implication engine and the diff: two patterns are related only by identical
JSON (`implication.ts:191-193`; DEC-112 "Rejected" reading patterns into automata, `docs/DECISIONS.md:1771`).

### 5.2 Features in use

Flags accepted: any ECMA-262 flag except `g` and `y` (`string.ts:750-756`); the fragment drops `pattern` when any
flag is present (`string.ts:587-588`). Features exercised by tests (every `Matches(` / `emailConstraint(` call found
by `Select-String` over `test/`, `src/**/*.test.ts`, `addons/**/*.test.ts`, plus the built-in patterns):

| Feature | Where | I-Regexp (RFC 9485) [external] | Rust `regex` [external] | .NET default [inferred] |
| --- | --- | --- | --- | --- |
| `^`, `$` anchors | most tests, e.g. `src/Contracts/constraints.test.ts:461`, `:836` | no production; mapping wraps the pattern instead (sections 5.3, 5.4) | yes | yes |
| Unanchored search (`/a/` matches `xxaxx`) | `constraints.test.ts:488` | matching is implicitly whole-string via the wrap | yes (`is_match` searches anywhere) | yes |
| `+`, `*`, `?`, `{n}`, `{n,m}` | `constraints.test.ts:461`, `addons/test/arbitraries.test.ts:89` | yes | yes | yes |
| Classes `[a-z]`, negated `[^\s@]` | `constraints.test.ts:513`, `arbitraries.test.ts:118` | classes yes; `\s` inside no | yes | yes |
| `\d`, `\s` | `arbitraries.test.ts:263`, `:303`, `:118`; `constraints.test.ts:930` | excluded (multi-character escapes, section 3) | yes, Unicode-aware by default | yes, Unicode-aware by default |
| `.` | `test/string-vectors.test.ts:384-385`, `test/implication.test.ts:224` | allowed; ECMAScript mapping `[^\n\r]` | any scalar value except `\n` | any UTF-16 unit except `\n` |
| Capturing groups `( )`, alternation | `arbitraries.test.ts:263`, `src/Projections/docs.test.ts:404` | groups for structure, no capture; alternation yes | yes | yes |
| Non-capturing `(?:...)` | `EMAIL_PATTERN`, `DURATION_SOURCE` | parentheses only; `(?:` is not in the grammar | yes | yes |
| Lookahead `(?=...)` | `EMAIL_PATTERN` (`string.ts:277-278`), used by every `Email()` | excluded | not supported | supported (not under `NonBacktracking`) |
| Flag `i` | `constraints.test.ts:480`, `:513`; `arbitraries.test.ts:98`; `src/Contracts/array.test.ts:139` | no flags | inline `(?i)` | `RegexOptions.IgnoreCase` |
| Flag `u` | `string-vectors.test.ts:385` | always Unicode (scalar values) | always Unicode | n/a (UTF-16) |
| Code-unit vs code-point `.` | `string-vectors.test.ts:384` pins `/^.$/` rejecting the emoji without `u` | scalar values: would accept | scalar values: would accept | UTF-16 units: would reject |
| Escapes `\.`, `\+`, `\x21` | `EMAIL_PATTERN`; R4; `URL_REST_RE` (`string.ts:432`, internal) | metacharacter escapes yes; `\x` no | yes | yes |

**Consequences [inferred].**

- adorn's own canonical `Email()` pattern is outside I-Regexp and outside Rust `regex` because of its three lookaheads (`string.ts:277-278`).
  The predicate can be ported as fixed code (as the named formats are), but the stored `email` params then name a
  pattern Rust cannot run, so `email` should be specified by its prose definition (`string.ts:257-273`) with the
  pattern as informational, or the params should drop the pattern (see S13).
- JS-without-`u` semantics (`.` and classes over UTF-16 units) cannot be reproduced by Rust at all; I-Regexp's
  ECMAScript mapping uses `u`. A portable `matches` must fix `u` semantics.
- `\d` is ASCII in JS, Unicode in Rust and .NET by default: the same source means different sets.
- Unanchored search is the opposite of I-Regexp's whole-string model; a portable subset needs a stated anchoring rule.

## 6. Open questions

Each has a recommended default where the evidence supports one. D9 itself is not given one.

- **S1. What is identity and what is metadata in a descriptor.** `Fields` keeps `description` and `default` inside
  `params` (`object.ts:144-149`), so changing a field's description changes the descriptor's JSON and therefore its
  atom key and diff identity (`implication.ts:219`) **[inferred]**. Recommended default: identity is `constraint` +
  semantic params; annotations move to a sibling `meta` object in the IL. `kind` stays (it is all a reader learns
  about an unknown identity).
- **S2. Identity names.** Keep today's flat names (`between`, `minLength`) or adopt family-dotted names. Recommended
  default: keep today's strings as the IL names (they are what every stored snapshot and vector holds), reserve
  dotted prefixes for families as `time.*` and `relation.*` already do, and generate the identity list from the
  definitions rather than counting in prose (the .NET research's "38", `dotnet-port-research.md:305`, does not match
  the 41 found).
- **S3. Semantics versions per identity.** DEC-101 changed `minLength` in place. Recommended default: the spec
  versions each identity's semantics; a document may carry `v` per node and omission means the spec version pinned
  by the document's format tag.
- **S4. Consumer identities.** Recommended default: a reserved `x.<owner>.<name>` namespace; every implementation
  reads an unknown identity as opaque (implication `unknown`, diff by identical encoding only, projection `{}`),
  which is today's behaviour (`implication.ts:1295-1300`; `schema.ts:46-47`).
- **S5. `'unknown'` states.** `optional: 'unknown'` and `extraArgs: 'unknown'` (`contractDiff.ts:130`, `:164`).
  Recommended default: keep them in the IL as "not enforced, read as allow", since the diff already reads them
  (`contractDiff.ts:673`, `:716-718`); other languages simply never emit them.
- **S6. Snapshot format tag and strictness.** Recommended default: a spec-owned tag (S24), and the IL JSON Schema
  refuses unknown keys (adorn's strict-by-default principle), unlike `validated` today.
- **S7. The `$adorn` escape.** Recommended default: make it normative; escape a literal `$adorn` key by wrapping
  (for example `{"$adorn": "object", "value": {...}}`); define the tag list as closed per spec version.
- **S8. Integer vs float.** TS has one number type; C# and Rust have both. Open: does `oneOf([1])` accept `1.0`, does
  `integer` accept `2.0`, and are integers past 2^53 IL values. No default: it interacts with D9 (CBOR distinguishes
  them; under JCS numbers are IEEE doubles, so an integral double past 2^53 is written exactly, and an integer that is
not a double cannot be written by any JSON option).
- **S9. Absence.** `undefined`, missing key, trailing `undefined` argument, and `null`. Recommended default: the IL
  has `null` and "absent" only; `{"$adorn": "undefined"}` maps to "absent" where a slot or field is read, and the
  `Fields` rule (own key holding `undefined` is absent, `object.ts:268`) becomes the general rule. `Equal`'s
  key-count treatment (`equality.ts:50-53`) then needs a vector.
- **S10. Dates as values.** `Equal` compares `Date` objects (`equality.ts:20-23`); time contracts read strings.
  Recommended default: dates are not IL values; bindings carry RFC 3339 strings and `relation.time` compares them.
  The `$adorn` `date` tag stays test-only for TS.
- **S11. Lone surrogates.** Recommended default: IL strings are Unicode scalar value sequences; vectors with lone
  surrogates move to a TS-only (or UTF-16-only) group, since Rust cannot hold them.
- **S12. String ordering in `relation.compare`.** UTF-16 code-unit order today (`relation.ts:125-135`). Options:
  keep UTF-16 order (matches JS and .NET ordinal; Rust must compare via UTF-16), or code-point order (Rust native,
  changes TS behaviour for U+E000-U+FFFF vs supplementary). No evidence for a default beyond "pick one and vector it".
- **S13. Object exactness and key enumeration.** Recommended default: an IL object value is a JSON object; its key
  set is its members; "first extra key" means the least undeclared key in UTF-16 code-unit order (JS `<`), which is
  JCS's key order and .NET `StringComparer.Ordinal`; document order does not survive a JCS round trip. This is a
  behaviour change from today's own-key order (`object.ts:211-216`) **[inferred]**. The key is visible only with
  redaction off or in the `expected` text: `path` carries it as `"[REDACTED]"` by default (DEC-121;
  `test/vectors/verdict.json:2140`). `email` should be specified by its prose shape, with the pattern in params
  treated as informational (section 5.2).
- **S14. `url`.** WHATWG parsing (`string.ts:239-251`). Recommended default: specify `url` as WHATWG URL parsing plus
  the protocol allowlist, with vectors; an implementation without a WHATWG parser declares `url` unsupported in its
  capability list (S20).
- **S15. Native signature mapping.** Recommended default: each implementation documents how its signatures map to
  `arity`/`extraArgs`/`optional`; C# optional and `params` parameters map to `optional` slots and `extraArgs: 'allow'`.
- **S16. Projection vectors.** Recommended default: a `projections.json` vector file per identity (and per merge
  rule), compared as parsed JSON, not bytes; key order (`schema.ts:1028-1069`) stays a TS presentation detail.
- **S17. Provider profiles.** Recommended default: the OpenAI strict pass is in the spec as a named profile, since
  its refusals are semantics (`schema.ts:915-941`).
- **S18. Witness conformance.** Recommended default: conformance checks the verdict and re-runs the witness against
  both sides' predicates; it never compares witness values. Function witnesses are encoded as an opaque marker.
- **S19. Free-text fields.** `expectation`, `reason`, `description`, `message`. Recommended default: all are free per
  language (DEC-111); add a machine `code` beside `reason` where a consumer needs to branch. Note OTel emits
  `expectation` (`sink.ts:527`), so dashboards keyed on it would differ by language.
- **S20. Capability list.** Recommended default: a JSON document per implementation, one row per identity with
  `enforce`, `project`, `reason` (exact/atom), `generate`; the companion matrix is adorn's first draft.
- **S21. Runner protocol.** JSON lines over stdin/stdout per the plan. Recommended default: three verbs first,
  `check` (verdict vectors), `relation` (relation vectors) and `project`, since those have data today; `diff` after
  S18.
- **S22. First vectors to move.** Recommended default: `verdict.json`, `relations.json` unchanged; then new
  `descriptors.json` (per identity: values with holds, `path`, `rejectedBy`), `projections.json`, `implication.json`.
  The Axiform copies stay Axiform-owned with provenance.
- **S23. DEC home.** Recommended default: semantics DECs move to `adorn-spec` with a back-reference table to adorn's
  DEC numbers; adorn keeps implementation DECs.
- **S24. IL name and tag.** Owner's call; the existing pattern `adorn.<thing>/<major>` suggests
  `adorn.contract/2` for the first spec-owned version.
- **D9.** Not answered here; see item 3's options table. Items depending on it: 3, 4 (escape vs native values), 7
  (only if projections are byte-compared), 9 (identity hashes), and S8.
