# Spec inventory: built-in constraint identities and their capabilities

**Status:** RESEARCH (companion to `docs/research/spec-inventory.md`, which carries the provenance header). Every
row was read in the code at commit `ee42fd1`; nothing here is inferred unless marked.

## How the columns were filled

- **Identity, kind, params:** the `defineConstraint({...})` call and its params interface. The registry of
  identities is the `definitions` map (`src/Core/Descriptor.ts:333`); `defineConstraint` throws on a duplicate
  (`src/Core/Descriptor.ts:356-361`). A full-text search for `defineConstraint<` over `src/` and `addons/` found 41
  calls and no others.
- **Schema:** the definition's `schema` hook (the fragment `schema()` returns). "none" means the definition has no
  hook; the class and tool projections then contribute `{}` for it (`src/Projections/schema.ts:46-47`).
- **Implication reading:** `readDescriptor` (`src/Core/implication.ts:253-348`). "exact" means a `case` reads the
  params into the abstract domain; "atom (strings)" / "atom (numbers)" / "atom (objects)" means it is read by
  identity on one kind only (`implication.ts:191-204`, `:342-346`); "atom (all kinds)" means `atomEverywhere`
  (`implication.ts:223-236`, `:347`). An atom's key is `JSON.stringify` of the serialised descriptor
  (`implication.ts:219`).
- **Diff:** `contractDiff` reads a parameter stack with `readStack` (`src/Projections/contractDiff.ts:670-676`), so a
  value descriptor's diff support equals its implication reading (an atom is matched only by identical JSON,
  DEC-113). Relations are read by `atomicFact` / `producerFacts` / `proves` (`contractDiff.ts:625-646`, `:790-812`)
  and by the DEC-105 normal form (`src/Contracts/normalise.ts:162-238`).
- **Arbitrary:** the `case` in `arbitraryForConstraint` (`addons/test/arbitraries.ts:156-457`). "declined" means it
  falls to `default:` (`arbitraries.ts:452-456`). Relations are not generated as values; `addons/test/boundaries.ts`
  plans boundary candidates from their literals (DEC-110).
- **Message:** every identity has a `describe`; the words are free per language (DEC-111) and not inventoried.

## Value identities (34)

| # | Identity | Kind | Params (stored) | Defined at | Schema fragment | Implication reading | Diff | Arbitrary |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `min` | number | `{min: number}` | `src/Contracts/number.ts:250` | `{type:'number', minimum}` (`:255`) | exact, inclusive range (`implication.ts:256`) | via reading | `fc.double` bounded (`arbitraries.ts:162`) |
| 2 | `max` | number | `{max: number}` | `number.ts:258` | `{type:'number', maximum}` (`:263`) | exact (`implication.ts:259`) | via reading | `fc.double` (`arbitraries.ts:164`) |
| 3 | `greaterThan` | number | `{exclusiveMin: number}` | `number.ts:266` | `{type:'number', exclusiveMinimum}` (`:271`) | exact, open end (`implication.ts:262`) | via reading | `fc.double` min excluded (`arbitraries.ts:166`) |
| 4 | `lessThan` | number | `{exclusiveMax: number}` | `number.ts:274` | `{type:'number', exclusiveMaximum}` (`:279`) | exact (`implication.ts:265`) | via reading | `fc.double` max excluded (`arbitraries.ts:172`) |
| 5 | `between` | number | `{min: number, max: number}` | `number.ts:282` | `{type:'number', minimum, maximum}` (`:287`) | exact (`implication.ts:268`) | via reading | `fc.double` (`arbitraries.ts:178`) |
| 6 | `integer` | number | `{}` | `number.ts:300` | `{type:'integer'}` (`:306`) | exact, `int` flag over (-inf, inf) (`implication.ts:271`) | via reading | `fc.integer()` (`arbitraries.ts:184`) |
| 7 | `finite` | number | `{}` | `number.ts:309` | `{type:'number'}` (`:316`) | exact (`implication.ts:273`) | via reading | declined (no case) |
| 8 | `multipleOf` | number | `{multipleOf: number}` | `number.ts:319` | `{type:'number', multipleOf}` (`:324`) | atom (numbers) (`implication.ts:343-345`) | identity only | map `n * divisor`, filtered (`arbitraries.ts:186`) |
| 9 | `minLength` | string | `{minLength: int}` | `src/Contracts/string.ts:522` | `{type:'string', minLength}` (`:531`) | exact, code points (`implication.ts:277-279`) | via reading | `fc.string({minLength})` (`arbitraries.ts:201`) |
| 10 | `maxLength` | string | `{maxLength: int}` | `string.ts:534` | `{type:'string', maxLength}` (`:539`) | exact (`implication.ts:281`) | via reading | `fc.string({maxLength})` (`arbitraries.ts:204`) |
| 11 | `notEmpty` | string | `{minLength: 1}` | `string.ts:554` | `{type:'string', minLength}` (`:559`) | exact, shares `minLength`'s reader (`implication.ts:278`) | via reading | as `minLength` (`arbitraries.ts:202`) |
| 12 | `string` | string | `{}` | `string.ts:568` | `{type:'string'}` (`:573`) | exact (`implication.ts:275`) | via reading | declined (no case) |
| 13 | `matches` | string | `{pattern: {source, flags}}` | `string.ts:576` | `{type:'string', pattern}` only when `flags === ''`, else `{type:'string'}` (`:587-588`) | atom (strings) (`implication.ts:192`) | identity only | `fc.stringMatching`, else filter (`arbitraries.ts:208`, `:470-491`) |
| 14 | `email` | string | `{pattern: {source, flags}}` (canonical pattern at `string.ts:275-280`) | `string.ts:598` | `{format:'email'}` for the canonical pattern; else as `matches` (`:615-620`) | atom (strings) (`implication.ts:193`) | identity only | constructed for the canonical pattern, curated otherwise (`arbitraries.ts:212-236`) |
| 15 | `startsWith` | string | `{prefix: string}` | `string.ts:624` | escaped `^prefix` pattern, `{type:'string'}` if the literal holds a surrogate (`:629`, `:214-217`) | exact, UTF-16 prefix (`implication.ts:284`) | via reading | literal in ASCII filler (`arbitraries.ts:328`) |
| 16 | `endsWith` | string | `{suffix: string}` | `string.ts:633` | escaped `suffix$` pattern, same surrogate rule (`:638`) | exact (`implication.ts:287`) | via reading | as `startsWith` (`arbitraries.ts:329`) |
| 17 | `contains` | string | `{part: string}` | `string.ts:642` | escaped `part` pattern, same surrogate rule (`:647`) | exact (`implication.ts:290`) | via reading | as `startsWith` (`arbitraries.ts:330`) |
| 18 | `format` | string | `{format: 'hex' \| 'lowercase-hex' \| 'digits' \| 'ascii-letters' \| 'iso-date' \| 'e164-phone' \| 'url-http'}` (`string.ts:105-111`) | `string.ts:654` | per name: a fixed `pattern`, `{format:'date'}`, or `^https?://` (`:458-491`, `:660`) | atom (strings) (`implication.ts:198`) | identity only | constructed per name (`arbitraries.ts:319`) |
| 19 | `url` | string | `{protocols: string[]}` lower-case with `:` (`string.ts:770-776`) | `string.ts:663` | `{type:'string', format:'uri'}` (`:675`) | atom (strings) (`implication.ts:194`) | identity only | curated from protocols (`arbitraries.ts:237`, `:497`) |
| 20 | `uuid` | string | `{}` | `string.ts:682` | `{type:'string', format:'uuid'}` (`:687`) | atom (strings) (`implication.ts:195`) | identity only | delegation (`arbitraries.ts:303`) |
| 21 | `dateTime` | string | `{}` | `string.ts:694` | `{type:'string', format:'date-time'}` (`:699`) | atom (strings) (`implication.ts:196`) | identity only | constructed RFC 3339 (`arbitraries.ts:306`) |
| 22 | `ipv4` | string | `{}` | `string.ts:703` | `{type:'string', format:'ipv4'}` (`:708`) | atom (strings) (`implication.ts:197`) | identity only | `fc.ipV4()` (`arbitraries.ts:315`) |
| 23 | `time.date` | string | `{min?: string, max?: string}` (`src/Contracts/time.ts:229-232`) | `time.ts:276` | `{type:'string', format:'date'}` (`:281`) | atom (strings) (`implication.ts:199`) | identity only | exact ms within bounds (`arbitraries.ts:337`) |
| 24 | `time.timestamp` | string | `{min?, max?}` | `time.ts:288` | `{type:'string', format:'date-time'}` (`:293`) | atom (strings) (`implication.ts:200`) | identity only | as above (`arbitraries.ts:338`) |
| 25 | `time.duration` | string | `{min?, max?}` | `time.ts:302` | `{type:'string', pattern: DURATION_SOURCE}` (`:307`, source `:151-153`) | atom (strings) (`implication.ts:201`) | identity only | as above (`arbitraries.ts:339`) |
| 26 | `boolean` | generic | `{}` | `src/Contracts/boolean.ts:18` | `{type:'boolean'}` (`:23`) | exact (`implication.ts:293`) | via reading | declined (no case) |
| 27 | `oneOf` | generic | `{values: JsonPrimitive[]}` non-empty, finite (`src/Contracts/enum.ts:57-59`, `:120-173`) | `enum.ts:79` | `{type?, enum}`, `type` only when every member shares one (`:92-96`, `:106-114`) | exact finite set (`implication.ts:295`) | via reading | parametric (`arbitraries.ts:241`) |
| 28 | `const` | generic | `{value: JsonPrimitive}` (`enum.ts:181-183`) | `enum.ts:192` | `{const: value}` (`:200`) | exact point (`implication.ts:301`) | via reading | `fc.constant` (`arbitraries.ts:350`) |
| 29 | `nullable` | generic | `{item: SerializedConstraint}` (`src/Contracts/nullable.ts:25-27`) | `nullable.ts:36` | widened `type` array, `{}`, or `anyOf` with `{type:'null'}` (`:51-69`) | exact, item joined with `null` (`implication.ts:307`) | via reading | `null \| item` (`arbitraries.ts:375`) |
| 30 | `arrayOf` | generic | `{item: SerializedConstraint, minItems?: int, maxItems?: int}` (`src/Contracts/array.ts:72-76`) | `array.ts:114` | `{type:'array', items, minItems?, maxItems?}` (`:143-151`) | exact (`implication.ts:310-326`) | via reading | `fc.array`, filtered (`arbitraries.ts:261`) |
| 31 | `dictionary` | generic | `{value: SerializedConstraint}` (`src/Contracts/object.ts:55-57`) | `object.ts:69` | `{type:'object', additionalProperties: <value>}` (`:91-99`) | atom (objects) (`implication.ts:204`, `:346`) | identity only | `Record` over value (`arbitraries.ts:397`) |
| 32 | `fields` | generic | `{fields: {[name]: {stack, optional?, description?, default?}}, extra?: 'allow'}` (`object.ts:144-164`) | `object.ts:282` | `{type:'object', properties, required, additionalProperties:false}`; open form omits the last (`:338-358`) | exact: per-field presence, exact key set unless `extra` (`implication.ts:327-331`, `:350-366`) | via reading | declared keys only (`arbitraries.ts:421`) |
| 33 | `defined` | generic | `{}` | `src/Contracts/value.ts:20` | `{}` (`:26`) | exact: every value but `undefined` (`implication.ts:332-334`) | via reading | `fc.anything()` filtered (`arbitraries.ts:359`) |
| 34 | `function` | generic | `{}` | `value.ts:34` | `{not: {}}` (`:40`) | atom on the "other" kind (`implication.ts:335-337`) | via reading | `fc.func` (`arbitraries.ts:366`) |

Not a definition: the retired identity `shape` is refused by `constraintFromJSON` with a fix message
(`src/Core/Descriptor.ts:387-391`, `:407-412`; DEC-116). It belongs in the spec's identity table as "retired".

## Relation identities (7)

All seven have `kind: 'generic'` and no `schema` hook. Their predicate reads a bindings record
(`{args}`, or `{result, args, old?}`; `src/Core/relations.ts:18-27`), not a single value. Operands are
`{ref: [root, ...path]}` with `root` one of `result`, `args`, `old`, or `{value: JsonValue}`
(`src/Contracts/operand.ts:11-25`).

| Identity | Params | Defined at | Implication (`readDescriptor`) | Diff facts / proof | Normal form (DEC-105) | Generation (`adorn/test`) |
| --- | --- | --- | --- | --- | --- | --- |
| `relation.compare` | `{op: 'eq'\|'ne'\|'lt'\|'le'\|'gt'\|'ge', left: Operand, right: Operand}` (`relation.ts:107-113`) | `src/Contracts/relation.ts:152` | atom (all kinds) | a ref against a literal is a fact (`contractDiff.ts:608-635`); `lt` gives `le` (`:757-772`) | rules 3-7 (`normalise.ts:135-148`, `:187-199`) | boundary candidates from literals (`addons/test/boundaries.ts:107`) |
| `relation.satisfies` | `{operand: Operand, descriptor: SerializedConstraint}` (`relation.ts:192-195`) | `relation.ts:197` | atom (all kinds) | a ref with a descriptor is a fact (`contractDiff.ts:627-629`) | opaque, compared by JSON (`normalise.ts:181-182`) | none found |
| `relation.all` | `{clauses: SerializedConstraint[]}` non-empty (`relation.ts:225-227`, `:301-308`) | `relation.ts:247` | atom (all kinds) | children's facts (`contractDiff.ts:640-646`); every child proved (`:806-807`) | flatten, dedupe, sort by JSON key (`normalise.ts:220-238`) | recursed (`boundaries.ts:148`) |
| `relation.any` | `{clauses: SerializedConstraint[]}` | `relation.ts:257` | atom (all kinds) | one child proved (`contractDiff.ts:808-809`) | as `all` | recursed (`boundaries.ts:149`) |
| `relation.not` | `{clause: SerializedConstraint}` (`relation.ts:228-230`) | `relation.ts:267` | atom (all kinds) | not read | De Morgan, double negation; a negated ordering keeps `Not` (`normalise.ts:187-217`) | recursed (`boundaries.ts:152`) |
| `relation.implies` | `{if: SerializedConstraint, then: SerializedConstraint}` (`relation.ts:231-234`) | `relation.ts:277` | atom (all kinds) | not read | rewritten to `Any(Not(a), b)` (`normalise.ts:175-179`) | recursed (`boundaries.ts:155`); premise counts (`addons/test/premises.ts`) |
| `relation.time` | `{type: 'date'\|'timestamp'\|'duration', op, left, right}` (`src/Contracts/time.ts:364-369`) | `time.ts:395` | atom (all kinds) | not read | opaque, compared by JSON | boundary candidates (`boundaries.ts:126`, `addons/test/formats.ts:426`) |

## Identity-like strings that are not definitions

These appear where a descriptor identity would and must be named in the spec so another implementation does not
read them as unknown descriptors.

| String | Where produced | Meaning |
| --- | --- | --- |
| `_OTHER` | `src/Core/relations.ts:229`, `src/Adapters/legacy/ContractInstaller.ts:908`, `src/Adapters/legacy/ObservationBehavior.ts:333-336` | facts sentinel for a closure clause, guard or error type; `params: {}` |
| `signature.arity` | `src/Core/signature.ts:22`, `:47-61` | facts of a call past the signature; `params: {max}`; pinned in `test/vectors/verdict.json:1743` |
| `[REDACTED]` | `src/Core/redaction.ts:59`, applied by `src/Core/Descriptor.ts:195-202` | a caller-supplied key on a facts `path` (DEC-121) |

## Counts

- 41 definitions: 34 value identities and 7 relation identities, matching the 41 `defineConstraint<` calls.
- `docs/research/dotnet-port-research.md:305` and `:377` say "38 identities". That count predates at least
  `defined` and `function` (DEC-117) or excludes some family; the spec should use the generated list, not a number
  in prose (see S2 in the main document).

## Capability summary

| Capability | Identities with it | Identities without it |
| --- | --- | --- |
| Schema fragment | all 34 value identities | all 7 relations (no hook; a relation is never projected into a parameter schema) |
| Exact implication reading | `min`, `max`, `greaterThan`, `lessThan`, `between`, `integer`, `finite`, `minLength`, `maxLength`, `notEmpty`, `string`, `startsWith`, `endsWith`, `contains`, `boolean`, `oneOf`, `const`, `nullable`, `arrayOf`, `fields`, `defined` (21) | atoms: `multipleOf`, `matches`, `email`, `format`, `url`, `uuid`, `dateTime`, `ipv4`, `time.*`, `dictionary`, `function`, every `relation.*` |
| Relation facts in the diff | `relation.compare` (ref vs literal), `relation.satisfies`, `relation.all`, `relation.any` (consumer side) | `relation.not`, `relation.implies`, `relation.time` (normal form or identity only) |
| Normal form rewrite | `relation.compare`, `relation.all`, `relation.any`, `relation.not`, `relation.implies` | `relation.satisfies`, `relation.time` (opaque) |
| Arbitrary (`arbitraryForConstraint`) | 31 value identities | `finite`, `string`, `boolean` (declined) |
| `locate` (path localisation) | `arrayOf` (`array.ts:122`), `nullable` (`nullable.ts:41`), `dictionary` (`object.ts:75`), `fields` (`object.ts:287`) | every other identity |
