# Vector fixtures: provenance

Two kinds of file live here: files adorn owns, and files copied byte for byte from another project.

## Owned by adorn

| File             | What it pins                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `verdict.json`   | The verdict a call gets from a contract: band order, the body arm, blame, facts, `capture`/`old` (DEC-111), the signature (DEC-115), optional slots (DEC-118), object exactness (DEC-114/116); under its `construction` key, the verdict `new` gets from a constructor contract and the field invariant (DEC-127..129) |
| `relations.json` | Relation semantics: structural `Equal`, `NaN`, ordering, missing paths, connectives (DEC-098, DEC-111)    |
| `effects.json`   | The frame rule (DEC-139): a step's capability uses against its declared effects, the `effects` band's verdict and facts; run by `test/effects-vectors.test.ts` through `contract.checked`, `contract()` and `@Effects` |

adorn owns these files and changes them with its own DECs; each carries a `format` and a `version`. Another
project may copy them byte for byte, recording the adorn commit it copied from, the way this file records
Axiform's below. A copy is a snapshot: adorn does not promise to keep a copied version's cases unchanged.
Their `messages` group is current words, not a contract (DEC-039 freezes the registry reads, not message
templates). `test/verdict-vectors.test.ts` runs every case through `contract.checked`, `contract()` and the
decorator weave, and every `construction` case through constructor parameter decorators, the `construction` spec and a
plain subclass of the decorated class.

## Copied from another project

These are copied byte for byte and must not be edited in place. To update one, copy it again and update its
row.

| File                | Source                                                                                                     | Copied     | Source commit                              | SHA-256 of the copy                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `rule-strings.json` | Axiform `test/vectors/rule-strings.json` (`C:\Users\Aeon\WebstormProjects\Axiform`, read with `git show`) | 2026-11-25 | `cd71801` (git blob `fe141f1055ca5c8704d892501cb67195fdae88ae`) | `746e7b578028753db8f69aca3e6a50a908bcd94e706666ccaa43f70a12ba221d` |

`test/string-vectors.test.ts` reads `rule-strings.json` against adorn's string descriptors (DEC-101, DEC-102)
and checks the copy's SHA-256 against this row. Its `expressions` array is Axiform rule-language text
(canonical JSON and hashes) and has no adorn counterpart, so that test skips it and says so.

## Merged upstream: the leap-second cases

`rule-strings-leap.json` (retired) originated in adorn (lane LEAP, 2026-11-24, DEC-102) for Axiform to adopt: 38
`iso-datetime` cases pinning the leap-second rule both projects agreed (second 60 only at 23:59:60 UTC after
applying the offset, any date, no table). Axiform merged them unchanged into its `rule-strings.json` at `cd71801`
(its `isFormat` array grew from 131 to 169 cases; they are the 38 after the first 16 `iso-datetime` cases), so the
separate file was removed when that commit was copied. The retired file's SHA-256 was
`8b4ddc195d81ce0dad505ca2e2ea98443ff4741e5ec08b91eeac0f2ddb2c725e`; the test pins the merged slice by the SHA-256
of `JSON.stringify` of its `isFormat` array (`12e1beb54f6e49b48ce4f6bad03d03f098d1f53df4be74242434c423c1166d31`).
Axiform's older case `2016-12-31T23:59:60Z` ("a leap second") remains beside adorn's, so that string appears twice
with different `why`; the test allows the repeat only because both entries expect `isFormat` true.

## Copied from Hence

Two `hence.contract/0` files (Hence `C:\Users\Aeon\WebstormProjects\Hence`, `vectors/contract/`, lane FR2), copied byte
for byte into `test/vectors/hence/` for the frame rule's reader (DEC-139). Hence is synthetic data. They are excluded
from Prettier (`.prettierignore`) so they stay byte for byte; `addons/effects/hence.test.ts` checks the SHA-256 below.

| File                                      | Copied     | Source commit                                                    | SHA-256 of the copy                                                |
| ----------------------------------------- | ---------- | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `hence/notes.copy@1.0.0.contract.json`    | 2026-12-03 | `6eebf2d` (git blob `e7a50bdadad41d751bf619cd94f4c9427cad7eaf`) | `db00d4da37f50f1098b8ff8fc8dd130eec5ef7dbaece8c04962d9fcb5b56d884` |
| `hence/notes.journal@1.0.0.contract.json` | 2026-12-03 | `6eebf2d` (git blob `af900abb717f4ddb3c1372b1dc31f16007d241d3`) | `7bc4a86999697ce1f43228187ab57602f2fbc49063f33388c72d693f9d42fea5` |
