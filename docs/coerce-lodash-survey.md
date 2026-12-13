# Sizing survey — lodash API vs. a proposed `adorn/coerce` surface

**Date:** 2026-12-13 · **For:** DEC-193 owner go/no-go, open question (2) "primitive set only, or also a curated helper pack?"
**Status of this doc:** analysis only. No `adorn/coerce` code, no repo changes, no gate, no push.

---

## 0. Framing (from DEC-193) and what I verified

DEC-193 (`docs/DECISIONS.md`) proposes a fenced, opt-in `adorn/coerce` subpath built on **one small primitive**, not a lodash re-export:

- **`@Normalize(fn)`** — SET-TIME transform: the stored value becomes `fn(value)`. Runs *below* the contract layer (coerce-then-check: normalise first, then invariants / `@Validate` see the normalised value).
- **`@Derived(fn)`** — GET-TIME computed view: stored value untouched; the getter returns `fn(stored)`. Non-destructive; the safe home for "filter"/"view"-shaped transforms.
- Canonical helpers (`@Sorted`, `@Unique`, `@Trimmed`, `@Rounded`, …) are thin named wrappers over `@Normalize(fn)` / `@Derived(fn)` with a well-specified `fn` — **NOT** a 1:1 lodash re-export. The decorators are the paradigm; lodash is just one possible source of functions.
- Documented semantics that keep it safe: set-time vs get-time stated per helper; **copy, not mutate**, by default; composition is **order-dependent** function composition; and the acid test — *what does this put in the schema / docs / fuzz oracle / record?* A coercion's honest answer is a **postcondition on the setter** ("value is sorted after set"), derivable as a doc line + a fuzz invariant — **not** a field constraint.

**The per-function mental test used here:** *if a field carried this behaviour, is the result a normalised VALUE (fits coerce), or is it an answer / predicate / iteration / side-effect / control-flow util (does NOT fit)?*

### Existing coercion-adjacent pieces in the repo (grep of `src/` + `addons/`)

- **`@Default` (`src/Markers/Default.ts`)** — a record-only parameter marker. It *annotates* a default into the emitted tool schema and implies `@Optional`; it explicitly does **not** inject the value at runtime ("adorn is a contract library, not an argument-injection framework"). So it is coercion-*adjacent by topic* (defaults) but is not a value transform. The behavioural counterpart in a coerce world would be `defaultTo`/`defaults` as a set-time `@Normalize` — a natural future migration target, as DEC-193 notes.
- **`normalise` (`src/Contracts/normalise.ts`)** — despite the name, this is **not** a value coercion. It computes a *normal form for relational clauses* (descriptor canonicalization, DEC-105/106) so two equivalent predicates compare equal as data. It transforms *descriptors*, not field values. Coercion-adjacent in name only; it does not belong under `adorn/coerce`. Worth flagging so the owner isn't misled by the shared word.

### What I verified vs. inferred

- **Verified from the official lodash docs** (`https://lodash.com/docs/4.17.15`): the complete function list and category grouping, taken from the page's index sidebar (the fetch confirmed the sidebar index is complete even though the page body truncated). Categories and counts below match that index, including aliases.
- **Inferred (my analysis):** every bucket verdict, the set/get call per helper, the one-line `fn` (these are illustrative plain-JS equivalents of the intent, **not** lodash's exact implementations), and the effort sizing.

---

## 1. Bucket legend

- **helper** — worth shipping as a named `adorn/coerce` helper (value-normaliser). Tagged **set** (`@Normalize`) or **get** (`@Derived`).
- **pluggable** — a legitimate `fn` a user could pass to `@Normalize`/`@Derived`, but not worth a dedicated named helper.
- **out** — out of scope, reason from the fixed set:
  - `query/predicate` — returns an answer/boolean/index/aggregate, not a value.
  - `assertion-shaped` — a type/shape/relation check; belongs as a *contract*, not a coercion.
  - `iteration/collection op` — applies a user callback for map/reduce/side-effect; not a single-field transform.
  - `control-flow/function util` — produces/decorates functions.
  - `creates/inspects` — constructs or inspects; no stored value to normalise (incl. nondeterministic generators).
  - `lodash-internal/seq-chain` — chaining machinery / config / version props.
- **[D] = destructive** — drops or removes data. Per DEC-193 these argue for get-time `@Derived`, not a silently-mutating set-time transform.

---

## 2. Array (64 unique; docs list 65 incl. `first`=`head`)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| compact | **helper** | get `a => a.filter(Boolean)` | **[D]** drops falsey → `@Derived` |
| flatten | **helper** | set `a => a.flat()` | |
| flattenDeep | **helper** | set `a => a.flat(Infinity)` | |
| uniq | **helper** | set `a => [...new Set(a)]` | **[D]** drops duplicates (usually intended) |
| flattenDepth | pluggable | set `a => a.flat(n)` | needs depth |
| chunk | pluggable | set | reshape array→array[]; needs size |
| fromPairs | pluggable | set | reshape pairs→object |
| join | pluggable | get | render array→string; needs sep |
| reverse | pluggable | set | order transform (not canonicalising) |
| fill | pluggable | set | replace range with a value |
| head/first | pluggable | get | element projection |
| last | pluggable | get | element projection |
| nth | pluggable | get | element projection |
| initial | pluggable | get **[D]** | drop last |
| tail | pluggable | get **[D]** | drop first |
| slice | pluggable | get **[D]** | positional sub-array |
| drop / dropRight | pluggable | **[D]** | slice off N |
| dropWhile / dropRightWhile | pluggable | **[D]** | predicate slice |
| take / takeRight | pluggable | **[D]** | keep N |
| takeWhile / takeRightWhile | pluggable | **[D]** | predicate slice |
| without | pluggable | set **[D]** | drop fixed values |
| pull / pullAll / pullAllBy / pullAllWith / pullAt | pluggable | set **[D]** | remove values (lodash mutates in place) |
| remove | pluggable | set **[D]** | predicate removal (returns removed) |
| sortedUniq / sortedUniqBy | pluggable | set **[D]** | dedupe (sorted-input variant of uniq) |
| uniqBy / uniqWith | pluggable | set **[D]** | dedupe by key/comparator; needs fn |
| difference / differenceBy / differenceWith | pluggable | set **[D]** | set-subtract vs another array |
| intersection / intersectionBy / intersectionWith | pluggable | set **[D]** | needs another array |
| union / unionBy / unionWith | pluggable | set | dedupe-union; needs another array |
| xor / xorBy / xorWith | pluggable | set | symmetric difference; needs another array |
| concat | pluggable | set | append fixed values |
| zip / zipObject / zipObjectDeep / zipWith | pluggable | set | combine multiple arrays |
| unzip / unzipWith | pluggable | set | reshape array-of-arrays |
| findIndex / findLastIndex | out | query/predicate | returns an index |
| indexOf / lastIndexOf | out | query/predicate | returns an index |
| sortedIndex / sortedIndexBy / sortedIndexOf | out | query/predicate | returns an index |
| sortedLastIndex / sortedLastIndexBy / sortedLastIndexOf | out | query/predicate | returns an index |

**Array tally:** helper 4 · pluggable 50 · out 10.

---

## 3. Collection (26 unique)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| sortBy | pluggable | set | sort; needs iteratees → feeds a `@Sorted` helper |
| orderBy | pluggable | set | sort; needs keys/orders |
| map | pluggable | set | element-wise transform via user fn |
| groupBy | pluggable | set | reshape → grouped object |
| keyBy | pluggable | set | reshape → keyed object |
| partition | pluggable | set | reshape → [pass, fail] |
| filter | pluggable | get **[D]** | the canonical `@Derived` case (DEC-193's `@filtered` footgun) |
| reject | pluggable | get **[D]** | inverse filter |
| countBy | out | iteration/collection op | aggregation → counts object |
| every / some | out | query/predicate | boolean |
| find / findLast | out | query/predicate | returns matching element |
| includes | out | query/predicate | boolean |
| size | out | query/predicate | count |
| forEach(each) / forEachRight(eachRight) | out | iteration/collection op | side-effect |
| flatMap / flatMapDeep / flatMapDepth | out | iteration/collection op | map+flatten via callback |
| invokeMap | out | iteration/collection op | invokes method on each |
| reduce / reduceRight | out | iteration/collection op | fold to an aggregate |
| sample / sampleSize / shuffle | out | creates/inspects | **nondeterministic** — would also break record/replay |

**Collection tally:** helper 0 · pluggable 8 · out 18.

---

## 4. Date (1)

| fn | bucket | reason |
|---|---|---|
| now | out | creates/inspects (nondeterministic timestamp) |

**Date tally:** helper 0 · pluggable 0 · out 1.

---

## 5. Function (23) — all out

`after, ary, before, bind, bindKey, curry, curryRight, debounce, defer, delay, flip, memoize, negate, once, overArgs, partial, partialRight, rearg, rest, spread, throttle, unary, wrap` — every one is **out · control-flow/function util** (they create or decorate functions).

**Function tally:** helper 0 · pluggable 0 · out 23.

---

## 6. Lang (56)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| castArray | **helper** | set `v => Array.isArray(v) ? v : [v]` | ensure-array |
| toNumber | **helper** | set `v => Number(v)`-ish | coerce to number |
| toInteger | **helper** | set `v => Math.trunc(toNumber(v))` | coerce to int |
| toFinite | **helper** | set | coerce to finite number |
| toSafeInteger | **helper** | set | clamp to safe-int range |
| toString | **helper** | set `v => String(v)` (lodash null/array rules) | coerce to string |
| toArray | **helper** | set | collection/value → array |
| toLength | pluggable | set | coerce to array-length int; niche |
| toPlainObject | pluggable | set | strip prototype; niche |
| clone / cloneWith / cloneDeepWith | pluggable | set | defensive copy; low value |
| cloneDeep | pluggable | set | snapshot-on-set (defensive deep copy) |
| conformsTo | out | assertion-shaped | shape check → contract |
| eq / gt / gte / lt / lte | out | assertion-shaped | relation → adorn already has these as descriptors |
| isArguments, isArray, isArrayBuffer, isArrayLike, isArrayLikeObject, isBoolean, isBuffer, isDate, isElement, isEmpty, isEqual, isEqualWith, isError, isFinite, isFunction, isInteger, isLength, isMap, isMatch, isMatchWith, isNaN, isNative, isNil, isNull, isNumber, isObject, isObjectLike, isPlainObject, isRegExp, isSafeInteger, isSet, isString, isSymbol, isTypedArray, isUndefined, isWeakMap, isWeakSet | out | assertion-shaped | type/shape checks → belong as contracts |

**Lang tally:** helper 7 · pluggable 6 · out 43.

> **Judgement call:** the 37 `is*` + 6 comparison (`eq/gt/gte/lt/lte`) + `conformsTo` are all classed **assertion-shaped** rather than `query/predicate` deliberately: they are exactly what adorn's *contract* descriptors already express (`@IsString`, relation constraints). They look coercion-adjacent but belong on the enforcement side, not under `adorn/coerce`.

---

## 7. Math (15)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| round | **helper** | set `v => roundTo(v, p)` | precision rounding (`@Rounded`) |
| ceil | **helper** | set | rounding family |
| floor | **helper** | set | rounding family |
| add / subtract / multiply / divide | pluggable | set | scale/offset by a constant |
| max / maxBy / min / minBy | out | query/predicate | aggregation → single value |
| mean / meanBy / sum / sumBy | out | query/predicate | aggregation → single value |

**Math tally:** helper 3 · pluggable 4 · out 8.

> **Judgement call (borderline):** `sum`/`mean`/`min`/`max` (and `*By`) are classed **out · query/predicate** because an aggregate is "an answer." They are, strictly, expressible as a get-time `@Derived` *aggregate property* over an array field; I kept them out to preserve the "normalised value vs. answer" line, but flag them as the most defensible "could be `@Derived`" members of the out bucket.

---

## 8. Number (3)

| fn | bucket | set/get · reason |
|---|---|---|
| clamp | **helper** | set `v => Math.min(Math.max(v, lo), hi)` (`@Clamped`) |
| inRange | out | assertion-shaped (range check → contract) |
| random | out | creates/inspects (nondeterministic) |

**Number tally:** helper 1 · pluggable 0 · out 2.

---

## 9. Object (43 unique)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| defaults / defaultsDeep | pluggable | set | fill missing keys; needs defaults object (behavioural `@Default`) |
| assign / assignIn(extend) / assignWith / assignInWith(extendWith) | pluggable | set | merge sources |
| merge / mergeWith | pluggable | set | deep-merge sources |
| mapValues / mapKeys | pluggable | set | transform values/keys via fn |
| invert / invertBy | pluggable | set | swap keys/values (reshape) |
| set / setWith / update / updateWith | pluggable | set | write a path |
| unset | pluggable | set **[D]** | remove a path |
| omit / omitBy | pluggable | get **[D]** | view without keys (redact) |
| pick / pickBy | pluggable | get **[D]** | keep-only projection |
| keys / keysIn / values / valuesIn / toPairs(entries) / toPairsIn(entriesIn) | pluggable | get | structure projection |
| get | pluggable | get | nested-path projection |
| at | out | query/predicate | values at paths |
| findKey / findLastKey | out | query/predicate | returns a key |
| has / hasIn | out | query/predicate | boolean |
| result | out | query/predicate | path read (invoking if fn) |
| forIn / forInRight / forOwn / forOwnRight | out | iteration/collection op | side-effect |
| invoke | out | iteration/collection op | invokes a method |
| transform | out | iteration/collection op | reduce with accumulator |
| create | out | creates/inspects | builds object from prototype |
| functions / functionsIn | out | creates/inspects | lists method names |

**Object tally:** helper 0 · pluggable 28 · out 15.

---

## 10. Seq (14) — all out

`_ (lodash), chain, tap, thru, prototype[Symbol.iterator], prototype.at, prototype.chain, prototype.commit, prototype.next, prototype.plant, prototype.reverse, prototype.toJSON, prototype.value, prototype.valueOf` — every one is **out · lodash-internal/seq-chain** (wrapper/chaining machinery).

**Seq tally:** helper 0 · pluggable 0 · out 14.

---

## 11. String (30)

| fn | bucket | set/get · reason | note |
|---|---|---|---|
| trim | **helper** | set `v => v.trim()` | `@Trimmed` |
| trimStart | **helper** | set `v => v.trimStart()` | |
| trimEnd | **helper** | set `v => v.trimEnd()` | |
| toLower | **helper** | set `v => v.toLowerCase()` | |
| toUpper | **helper** | set `v => v.toUpperCase()` | |
| capitalize | **helper** | set `v => v[0].toUpperCase()+v.slice(1).toLowerCase()` | |
| upperFirst | **helper** | set `v => v[0].toUpperCase()+v.slice(1)` | |
| lowerFirst | **helper** | set | |
| camelCase | **helper** | set | case conversion |
| kebabCase | **helper** | set | case conversion |
| snakeCase | **helper** | set | case conversion |
| startCase | **helper** | set | case conversion |
| lowerCase | **helper** | set | space-delimited lower |
| upperCase | **helper** | set | space-delimited upper |
| deburr | **helper** | set | strip diacritics |
| pad / padStart / padEnd | **helper** | set `v => v.padStart(n, ch)` | pad to length (zero-pad etc.) |
| parseInt | **helper** | set `v => parseInt(v, radix)` | string → int |
| split | pluggable | set | string → array; needs separator |
| words | pluggable | get | string → word array (projection) |
| replace | pluggable | set | needs pattern/replacement |
| repeat | pluggable | set | needs count; niche |
| escape / unescape / escapeRegExp | pluggable | get | encoding — prefer get-time; stored-escape double-escapes |
| truncate | pluggable | get **[D]** | display truncation; drops chars |
| endsWith / startsWith | out | query/predicate | boolean |
| template | out | creates/inspects | compiles a render function |

**String tally:** helper 19 · pluggable 8 · out 3.

---

## 12. Util (34)

| fn | bucket | set/get · reason |
|---|---|---|
| defaultTo | **helper** | set `v => isNil(v) ? d : v` (nil-fallback; ties to `@Default`) |
| toPath | pluggable | set (string path → array) |
| conforms / matches / matchesProperty / overEvery / overSome | out | assertion-shaped (produce predicates → contracts) |
| attempt, bindAll, cond, constant, flow, flowRight, iteratee, method, methodOf, mixin, noop, nthArg, over, property, propertyOf, stubArray, stubFalse, stubObject, stubString, stubTrue | out | control-flow/function util |
| identity | out | creates/inspects (trivial no-op) |
| range / rangeRight / uniqueId | out | creates/inspects (generate; `uniqueId` nondeterministic) |
| noConflict / runInContext | out | lodash-internal/seq-chain |
| times | out | iteration/collection op |

**Util tally:** helper 1 · pluggable 1 · out 32.

> Note: `flow`/`flowRight` are themselves the *composition* tool a user would reach for to chain coercions, but as API they are control-flow utils → out. Composition in `adorn/coerce` is already covered by stacking `@Normalize`/`@Derived` (order-dependent, per DEC-193).

---

## 13. Properties / Methods (8) — all out

`VERSION, templateSettings, templateSettings.escape, templateSettings.evaluate, templateSettings.imports, templateSettings.interpolate, templateSettings.variable, templateSettings.imports._` — **out · lodash-internal/seq-chain** (config/version, not functions).

**Props/Methods tally:** helper 0 · pluggable 0 · out 8.

---

## 14. Shortlist — the helpers I'd actually ship

The strongest value-normalisers (ship-first core). Full helper bucket is 35; this is the tight core.

| helper (proposed) | set/get | one-line `fn` | lodash source |
|---|---|---|---|
| `@Trimmed` | set | `v => v.trim()` | trim (+ `trimStart`/`trimEnd` variants) |
| `@Lowercased` | set | `v => v.toLowerCase()` | toLower |
| `@Uppercased` | set | `v => v.toUpperCase()` | toUpper |
| `@Capitalized` | set | `v => v[0].toUpperCase() + v.slice(1).toLowerCase()` | capitalize / upperFirst |
| `@KebabCase` / `@SnakeCase` / `@CamelCase` | set | case conversion | kebabCase / snakeCase / camelCase |
| `@Deburred` | set | strip diacritics | deburr |
| `@PadStart(len, ch)` | set | `v => v.padStart(len, ch)` | padStart / padEnd |
| `@Rounded(p)` | set | `v => roundTo(v, p)` | round (+ `ceil`/`floor`) |
| `@Clamped(lo, hi)` | set | `v => Math.min(Math.max(v, lo), hi)` | clamp |
| `@ToNumber` | set | `v => Number(v)` (lodash rules) | toNumber / toInteger / toFinite |
| `@CastArray` | set | `v => Array.isArray(v) ? v : [v]` | castArray |
| `@Unique` | set **[D]** | `a => [...new Set(a)]` | uniq (drops duplicates) |
| `@Compact` | get **[D]** | `a => a.filter(Boolean)` | compact (drops falsey → `@Derived`) |
| `@Flattened` / `@FlattenedDeep` | set | `a => a.flat()` / `a => a.flat(Infinity)` | flatten / flattenDeep |
| `@DefaultTo(d)` | set | `v => (v == null \|\| Number.isNaN(v)) ? d : v` | defaultTo |
| `@ParsedInt(radix)` | set | `v => parseInt(v, radix)` | parseInt |

`@Sorted` (DEC-193's named example) sits here too, but its `fn` is plain `toSorted()` (default compare) rather than a lodash import — `sortBy`/`orderBy` are the *pluggable* lodash sources when a key/comparator is needed.

---

## 15. Counts

| category | helper | pluggable | out | total |
|---|---:|---:|---:|---:|
| Array | 4 | 50 | 10 | 64 |
| Collection | 0 | 8 | 18 | 26 |
| Date | 0 | 0 | 1 | 1 |
| Function | 0 | 0 | 23 | 23 |
| Lang | 7 | 6 | 43 | 56 |
| Math | 3 | 4 | 8 | 15 |
| Number | 1 | 0 | 2 | 3 |
| Object | 0 | 28 | 15 | 43 |
| Seq | 0 | 0 | 14 | 14 |
| String | 19 | 8 | 3 | 30 |
| Util | 1 | 1 | 32 | 34 |
| Props/Methods | 0 | 0 | 8 | 8 |
| **Total** | **35** | **105** | **177** | **317** |

Out-bucket breakdown (177): assertion-shaped ≈ 55 (Lang `is*`/relations dominate) · control-flow/function util ≈ 44 · query/predicate ≈ 35 · iteration/collection op ≈ 22 · creates/inspects ≈ 13 · lodash-internal/seq-chain ≈ 22 (14 Seq + 8 props + noConflict/runInContext ≈ already counted in Util/Seq).

Counts fold aliases to their canonical fn (`first`→`head`, `each`→`forEach`, `entries`→`toPairs`, `extend`→`assignIn`, …). Props/Methods are config entries, not functions, so the "real function" denominator is ≈ 309. ~45% of the real API (helper + pluggable = 140) is *expressible* as a coercion `fn`; only ~35 (≈11%) earn a named helper, and the named set is overwhelmingly **String + Number/Math + a few Lang `to*`**.

---

## 16. Effort sizing (t-shirt)

### (a) `@Normalize` + `@Derived` primitives + enforcement-layer wiring — **M** (edges to L)

The two decorators are small, but the value is in the wiring, which touches the one-source-of-truth engine:
- **Coerce-then-check ordering:** `@Normalize` must run *below* the contract layer so invariants/`@Validate` see the normalised value — integration with the existing field-install / enforcement wrapper (`FieldDecoratorFactory`, `Verify`).
- **`@Derived` turns a data property into an accessor** — needs care against existing field enforcement and reflect-metadata paths.
- **Record/verifier replay (DEC-193 open consequence):** a normalise is a pure transform that must *reproduce under replay*; nondeterministic `fn`s (see §17) must be designed out or flagged.
- **New, narrower derived-artifact kind:** a coercion derives a *setter postcondition* (doc line + fuzz invariant), not a field constraint — a small addition to the projection/docs/fuzz derivation, plus pinning composition order.
- *Justification for M:* decorators trivial; the enforcement-ordering + replay-purity + "what does a coercion derive" design is real integration work. Goes to **L** if reproduce-under-replay needs new machinery rather than a documented purity constraint.

### (b) Curated helper pack of the shortlist — **S** (full 35-pack: **M**)

Once the primitive exists, each helper is a thin named wrapper over `@Normalize(fn)`/`@Derived(fn)`; the `fn`s are one-liners (`trim`, `toLowerCase`, Set-dedupe, `flat`, `clamp`, `round`). No lodash dependency (DEC-193 rejects wrapping lodash).
- *Justification for S:* the ~16-item core shortlist is one-liners + tests + a doc line each; cost is breadth, not depth. Parameters (precision, pad char/len, clamp bounds) and the copy-not-mutate discipline are the only real decisions.
- *Justification for M on the full pack:* ~35 helpers with per-helper fuzz-postcondition derivation, locale/Unicode edge coverage for the case/deburr family, and destructive-vs-`@Derived` decisions multiply the surface.

---

## 17. Notable judgement calls

1. **`is*` / comparisons = assertion-shaped, not coercion (biggest single bucket, ~43 in Lang).** These look adjacent but are exactly adorn's *contract* side (`@IsString`, relation constraints). Keeping them out is the clearest "looks like coercion, is really an assertion" call.
2. **Destructive candidates argue for `@Derived`, not set-time `@Normalize`.** Headlines: `compact`, `filter`/`reject`, `omit`/`omitBy`/`pick`/`pickBy`, `without`, `pull*`/`remove`/`pullAt`, `unset`, `drop*`/`take*`/`slice`/`tail`/`initial`, `truncate`, `uniq`/`sortedUniq*`. `filter` is DEC-193's named `@filtered` footgun. `uniq` is the arguable exception (dropping duplicates is usually the intent) — shipped as a set-time helper but flagged.
3. **Nondeterministic functions are out AND relevant to the replay constraint:** `random`, `sample`, `sampleSize`, `shuffle`, `now`, `uniqueId`. They would break DEC-193's "a normalise must reproduce under replay" guarantee — a reason beyond "creates/inspects."
4. **Aggregations (`sum`/`mean`/`min`/`max` + `*By`) are the most defensible "could be `@Derived`" out-bucket members** — I kept them out (an aggregate is an answer) but they are expressible as get-time aggregate views if the owner wants that shape.
5. **`escape`/`truncate` → get-time.** Stored HTML-escape double-escapes on re-render; truncate drops characters. Both are display views, so `@Derived`, not set-time storage.
6. **The repo's `normalise` is a red herring** — it canonicalises *relational clauses* (descriptors), not field values; it does not belong under `adorn/coerce` despite the shared word. `@Default` is record-only (schema annotation, no runtime injection); `defaultTo`/`defaults` as a set-time `@Normalize` is its behavioural counterpart and the natural migration target DEC-193 flags.
7. **Named helpers cluster hard in String (19) + Number/Math (4) + Lang `to*` (7).** Array contributes only 4 (`compact`, `flatten`, `flattenDeep`, `uniq`); Object and Collection contribute **zero** named helpers — their members are either config-dependent reshapes (pluggable) or iteration/query (out). This concentration is itself a design signal: a curated pack can be small and String-heavy and still cover the real demand.
