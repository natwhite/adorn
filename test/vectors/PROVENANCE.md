# Vector fixtures: provenance

Files here are copied byte for byte from another project and must not be edited in place. To update one, copy
it again and update its row.

| File                | Source                                                                       | Copied     | Source commit                              | SHA-256 of the copy                                                |
| ------------------- | ---------------------------------------------------------------------------- | ---------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `rule-strings.json` | Axiform `test/vectors/rule-strings.json` (`C:\Users\Aeon\WebstormProjects\Axiform`, branch `main`, clean) | 2026-11-24 | `d2f1a086dc5ff63bdbea329fac5e0081acb2b323` | `75e299777887fdece5fb2199204896ac69c6267a803f70c99c33f093dfec29e6` |

`test/string-vectors.test.ts` reads `rule-strings.json` against adorn's string descriptors (DEC-101, DEC-102).
Its `expressions` array is Axiform rule-language text (canonical JSON and hashes) and has no adorn
counterpart, so that test skips it and says so.
