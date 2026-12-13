# adorn — Issue log

Bugs, smells, gaps and deferred items found while working, logged when found. Decisions go in
[DECISIONS.md](DECISIONS.md); entries cross-reference by id. An entry is closed by updating its status with the
commit, not by deleting it.

> The 0.1.0 log moved out of this repository (DECISIONS.md, maintenance convention). This file restarts the log for
> the 0.5.0 work; ids continue from the old log by prefix `FIX050-n` to avoid colliding with it.

## Open

### FIX050-1 — A plain subclass that never assigns a required base field is not refused (DEC-137)
**Kind:** gap · **Found:** REVIEW-050-A B1 · **Status:** OPEN, a design choice for the owner

Since DEC-137 the base wrapper of a `@Contract()` class passes over an unestablished field when `new.target` is a
plain subclass, because it runs before the subclass's constructor. A plain subclass that never assigns the field
therefore builds an instance that breaks the invariant, silently (as in 0.4.0). Options:
1. Leave it (today): `@Contract()` on the subclass checks it; documented in `docs/decorators.md`.
2. A development diagnostic on a microtask after construction, when the field is still `undefined` (suggesting
   `@Contract()` on the subclass). Advisory, dev-only, and asynchronous, so it cannot refuse.
3. A lazy check on the field's first read through the prototype trampoline (an unassigned required field read as
   `undefined` throws). Strict, but changes what a read does.

### FIX050-2 — A plain subclass's field initialiser under define semantics shadows a base field contract
**Kind:** gap · **Found:** FIX-050 (B1 work) · **Status:** OPEN (DEC-129's open item)

`class Square extends Shape { name = 'square' }` compiled with `useDefineForClassFields` defines an own data
property after the base wrapper ran, so later writes to `name` skip the contract and no diagnostic fires (`ADN0509`
looks only at classes whose own fields are contracted). Pinned as current behaviour in
`test/define-semantics.test.ts`. Fix: `@Contract()` on the subclass; a candidate for an `ADN0509` extension or a lint
rule (a redeclared field of a contracted base on an uncontracted subclass).

### FIX050-3 — `ADN0510` sees only instances held by the class's own statics
**Kind:** limitation · **Found:** REVIEW-050-A S4 · **Status:** OPEN

A static initialiser or `static {}` block runs before a legacy class decorator can replace the class binding, so an
instance it constructs is never checked (inherent to the decorator protocol). `ADN0510` reports one held by the
class's own static data properties (directly or as an array element); one stored in a module variable, a `Map`, or
a static of another class is not seen. A lint rule (`new C(...)` inside `C`'s static initialiser or static block,
`C` a `@Contract()` class) would find every case syntactically: a candidate for `adorn/eslint`.

### FIX050-4 — Under a contracted subclass, the base class's `@Ensures` runs before the invariant
**Kind:** smell · **Found:** FIX-050 (vector work) · **Status:** OPEN

DEC-129 says the invariant runs before `@Ensures`, so a postcondition reads a well-formed instance. That holds for
the class's own `@Ensures`. Under `@Contract() class Sub extends Base`, Base's wrapper runs Base's `@Ensures` as
`super(...)` returns, and Sub's wrapper checks the invariant after Sub's constructor, so Base's postcondition can
read an instance whose invariant is not yet checked. Options: defer base `@Ensures` to the most-derived wrapper (it
would then read the subclass's final state), or document the order.

### FIX050-5 — `ADN0509`'s class-body reader can be misled by a regular-expression literal holding a brace
**Kind:** limitation · **Found:** REVIEW-050-A N2 · **Status:** OPEN (advisory diagnostic)

`classBodyLevel` (`src/Adapters/legacy/FieldDecoratorFactory.ts`) drops nested blocks, strings, templates and
comments, but does not parse regular-expression literals, so `/{/` in a field initialiser can shift its depth. The
diagnostic is advisory; a full parse is not worth a runtime dependency. Since FIX3-050 the same scanner also decides
whether `adorn/test` inherits a constructor band (`declaresOwnConstructor`, FIX050-11), where a misread can plan the
wrong band; the limit is documented on `classBodyStart`.

### FIX050-6 — A non-configurable own field is checked once, not on later writes
**Kind:** limitation · **Found:** REVIEW-050-A S3 · **Status:** OPEN (inherent)

Since DEC-137 the construction wrapper checks the value of a field the constructor made non-configurable
(`Object.freeze(this)`, or `Object.defineProperty(this, 'x', {writable: true, configurable: false})` under define
semantics), but it cannot put adorn's accessor back on it. A frozen field cannot be written again, so that case is
closed; a writable non-configurable one accepts later invalid writes unchecked (`define2.js` in the review: `w.x = -1`
is accepted). No property operation can intercept it; a development diagnostic at construction is possible.

### FIX050-7 — `adorn/test` calls a class's recursive self-construction bug a generator defect
**Kind:** bug (misclassification) · **Found:** RE-REVIEW-050 N1 · **Status:** OPEN, a design choice

A constructor that constructs its own class with arguments its contract refuses is the class's bug, but the
refusal is raised by the same wrapper the generated arguments went through, so the raiser alone cannot tell the two
apart: `fuzzMethod` declines ("a defect in adorn/test") and `fuzzSequence`, which has no per-run decline, reports a
`construction-crash` whose message still blames adorn/test (`addons/test/sequence.ts`, around line 613). Repro:

```ts
@Contract()
class Tree {
    child?: Tree;
    constructor(@GreaterThanEqual(0) depth: number) {
        if (depth > 0) this.child = new Tree(depth - 2); // depth 1 -> new Tree(-1)
    }
    get(@Between(0, 1) k: number): number {
        return k;
    }
}
fuzzMethod({target: Tree, method: 'get', numRuns: 100, seed: 1}); // declined: "refused generated arguments (params)"
fuzzSequence(Tree, {numRuns: 50, seed: 1}); // construction-crash, message "a defect in adorn/test"
```

Options: tag the construction depth (the outermost `new` the oracle made versus a nested one) when the wrapper
raises, so only the outermost refusal is a generator defect; or re-check the generated arguments against the band
before blaming the generator.

### FIX050-8 — `ADN0510` fires for a static holding `Object.create(Class.prototype)`
**Kind:** false positive (advisory) · **Found:** RE-REVIEW-050 N3 · **Status:** OPEN

`ADN0510` recognises an early instance by its prototype, so a sentinel built without the constructor is reported
as "constructed while the class body was evaluated", though no constructor ran. Repro:

```ts
@Contract()
class Proto {
    static SENTINEL = Object.create(Proto.prototype);
    constructor(@GreaterThanEqual(0) readonly n: number) {}
}
// ADN0510 [adorn] Proto: static 'SENTINEL' holds an instance constructed while the class body was evaluated ...
```

The diagnostic is advisory and the sentinel is rare. A fix needs a record of which objects the original
constructor built (a `WeakSet` filled by a pre-install hook, which the legacy decorator protocol does not offer), or
softer wording ("an object with the class's prototype").

### FIX050-9 — `no-sensitive-to-adorn-sink` (ADN0505): class-level `@Sensitive` receivers, overrides, spread arguments
**Kind:** false positives and a false negative · **Found:** RE-REVIEW-050 N7 · **Status:** OPEN

Checked with the `runRule` harness of `tools/sensitive-flow/rule.test.ts` (each case after the file's `Sensitive`,
`Log` and `class Customer { @Sensitive() ssn: string = ''; }` stubs):

- **Class-level `@Sensitive` receiver class, reported (false positive):**
  `@Sensitive() class Audit { @Log() write(entry: string): void {} }` with `a.write(c.ssn)` reports
  `Audit.write(entry)`.
- **Override of a base method whose parameter is marked, reported (false positive):**
  `class Base { @Log() write(@Sensitive() entry: string): void {} }`,
  `class Sub extends Base { @Log() write(entry: string): void {} }` with `a.write(c.ssn)` on a `Sub` reports
  `Sub.write(entry)`, though the effective marking is inherited.
- **Spread arguments, never classified (false negative):** `a.write(...[c.ssn])` into an unmarked `@Log`
  parameter reports nothing.

The analysis (`findCallFindings`) reads the receiving parameter's own decorators only and maps arguments by
position. Fix: resolve the receiver's effective sensitivity (class level and the override chain), and treat a
spread argument conservatively (report, or note it in the scope report).

### FIX050-10 — The snapshot reader does not check a serialized descriptor's `params` members
**Kind:** gap · **Found:** RE-REVIEW-050 N5 · **Status:** FIXED on master (2026-12-13, commit `49d2809`; unreleased, ships in 0.7)

Since FIX2-050 the strict reader refuses an unknown member at a serialized descriptor's own level (`kind`,
`constraint`, `params`) and a non-numeric `enabledWhen`. What `params` may hold is each constraint definition's
business: the registry has no schema for it and `constraintFromJSON` clones the params as plain JSON without
checking their keys, so a stored `{kind: 'number', constraint: 'integer', params: {inclusiv: true}}` in a params
stack is accepted by `contractSnapshot(json)` as it stands (checked by a probe in FIX2-050). Refusing it cleanly needs each `ConstraintDefinition` to declare its params keys (an additive
`paramKeys` member, then a check in `constraintFromJSON`), which touches every definition and custom constraints.

**Resolved (2026-12-13).** Each `ConstraintDefinition` now declares an additive, OPTIONAL `paramKeys` member, and a shared `unknownParamKey(identity, params)` (`src/Core/Descriptor.ts`) refuses any params key the definition does not declare — enforced at the two untrusted read paths: `constraintFromJSON` (throws `TypeError`) and the snapshot reader (`src/Projections/contractDiff.ts`, `bad(...)`), so `contractSnapshot(json)` now rejects `{constraint: 'integer', params: {inclusiv: true}}` by name. `paramKeys` is optional, so a custom `defineConstraint()` that omits it keeps the prior "its params are its own business" behaviour — no public-API break; all 41 built-in definitions declare it. Deliberately scoped to the descriptor's own-params level and to the read paths (NOT `createDescriptor`'s factory path, which is compile-time key-typed) for a small blast radius — a nested serialized descriptor carried inside a param value is checked when it is itself rehydrated via `constraintFromJSON`. Regression tests in `test/snapshot-members.test.ts` (fail-before/pass-after verified). Full gate green (152 suites / 3,419 tests, lint 0 errors); merged to master, unreleased.

### FIX050-11 — `adorn/test` inherited a constructor band through a parameterless constructor of the class's own
**Kind:** bug (regression of DEC-138 S1) · **Found:** final 0.5.0 re-review · **Status:** FIXED (FIX3-050, DEC-138)

The first cut of DEC-138 S1 treated `target.length === 0` as "no constructor of its own", but
`constructor() { super(10) }`, `constructor(...args)` and `constructor(x = 5)` all have `length` 0. Such a subclass
was planned from the base band: a base `@Ensures` tying a field to `Arg(0)` failed on a generated argument the base
never received (a false `postcondition-violation`), and a `...args` constructor passing the base a bad value was
declined as a generator defect instead of reported as a `construction-crash`. Fixed by reading the class source
(`declaresOwnConstructor`); a source that cannot say declines. The scanner does not recognise regular expression
literals (FIX050-5's limit).

### FIX050-12 — The typed plugin test linted the on-disk placeholder under `CI=true`
**Kind:** bug (test harness) · **Found:** CI run 46394024275, the first CI run of DEC-131..134 · **Status:** FIXED (CI-FIX-050)

`addons/eslint/plugin.test.ts` ("loads in ESLint and reports through the strict preset with type information")
failed on every Node version in GitHub Actions with no messages at all, and passed locally. typescript-estree's
`inferSingleRun` treats `CI=true` (set by GitHub Actions) as a one-shot CLI run and then builds the program from the
files on disk, so the placeholder `fixtures/file.ts` (`export {};`) was type-checked instead of the text handed to
`lintText`, and `adorn/typed-parameters` saw no adorn class. Reproduced locally with `$env:CI='true'`. Fixed by
`disallowAutomaticSingleRunInference: true` in the test's parser options, as `@typescript-eslint/rule-tester` already
sets (which is why `rules.test.ts` passed). The shipped plugin is unaffected: a real CLI run lints files on disk.

### FIX050-13 — A template literal nested in `${...}` misleads the class-source scanner

Status: FIXED on master (2026-12-13, commit `d7e2c64`; unreleased, ships in 0.7). Found by the 0.5.0 re-review of FIX3 (not a release blocker).
`readClassBody` and `classBodyStart` (`src/Adapters/legacy/FieldDecoratorFactory.ts`) skip a template literal by
scanning to the next backtick, so a template nested inside `${...}` returns its text to code. A brace or quote
there can make `declaresOwnConstructor` read a parameterless constructor as absent, and the fuzzer then plans
from the ancestor band and reports a false construction postcondition. Example: a method returning
`` `${this.b > 1 ? `}` : ''}` `` ahead of `constructor() { super(10) }`. A quote inside a nested template leaves
the body unclosed; the run then declines, but its reason says the source "is not class syntax", which is wrong.
Root fix: track `${...}` nesting inside templates, as `parseParameters` (`src/Core/common.ts`) already does.

**Resolved (2026-12-13).** Both scanners now reuse the `${...}`-aware `skipQuoted` from `src/Core/common.ts` (exported for the purpose — the discipline `parseParameters` already uses), handling its `-1`/unterminated return exactly as the old scan-to-end did. Regression tests in `addons/test/construction-fuzzing.test.ts` cover both failure modes (nested `}`, nested quote), fail-before/pass-after verified. Known remaining limit, deliberately out of scope: the scanners still do not recognise regular-expression literals (tracked as FIX050-5) — a regex holding a brace or quote can still mislead them; untouched and still accurately noted in their JSDoc. Full gate green; merged to master, unreleased.

### REL-1 — OpenSSF MAL-2025-14109 lists `adorn@0.1.0` and `0.1.1` as malicious; LPM Firewall blocks them

**Kind:** release / supply chain · **Found:** 2026-12-05 · **Status:** OPEN (evidence gathered, correction not filed)

[MAL-2025-14109](https://osv.dev/vulnerability/MAL-2025-14109) (CWE-506) lists 0.1.0 and 0.1.1. Both entries came
from Amazon Inspector (IN-MAL-2026-022327 and IN-MAL-2026-022325) and were imported 2026-10-29. Inspector's own text
says it observed no concerning install-time or import-time behavior. The record says it was published 2025-08-14,
before 0.1.0 existed (2026-10-22). The npm name has carried a `0.0.1-security` placeholder since 2019, so it
probably had an earlier malicious owner. That history, not our code, is the likely reason for the listing
(inference).
Evidence the registry tarballs are ours and unmodified:
- The advisory's 0.1.0 indicator (sha512 `dzMURzEk…OhFcg==`, sha1 `687bf58e…a469`) equals the registry integrity.
- Both versions were published by GitHub Actions Trusted Publishing. Their `gitHead` values equal tags `v0.1.0`
  (`96edc89`) and `v0.1.1` (`a84c1f0`). `npm audit signatures` verifies the registry signatures and the provenance
  attestation for each.
- A clean build at each tag (`npm ci`, `npm run build`, `npm pack`) gives the same 152 files, byte for byte, as the
  registry tarball.
- The tarballs have no install lifecycle script. `prepare` runs only for git installs, and `scripts/` isn't shipped.

Inspector's sha256 values (`2d216a47…`, `e599d9e6…`) don't match the tarball sha256 (`538e582f…`, `fee4ecba…`). They
may hash something other than the tarball.
Next: file a false-positive correction with ossf/malicious-packages.

### FIX050-14 — The out-of-process verifier can throw on a malformed record instead of returning `unknown`

**Kind:** robustness / fail-safe · **Found:** 0.6.0 release review, 2026-12-13 · **Status:** FIXED on master (2026-12-13, commits `34eefe3` + `ca5143a`; unreleased, ships in 0.7)

A record whose framing, sequence and counts are valid (so `readRecord` accepts it) but whose call `args` carry an
ill-shaped lossless body — e.g. `{"$map":"x"}`, where `$map` must decode from an array — makes the verifier throw
rather than return a verdict. `opaqueIn` (`addons/record/verify.ts`) treats `$map`/`$set` as lossless/decodable, and
`decode` (`addons/record/encode.ts`) does `new Map((body).map(...))` with no shape check, so `fresh()` → `decode`
throws out of `judgeBands`, and out of `Verifier.verify` / `verifyRecord`, unhandled.

**Fail-safe, not a soundness hole:** it throws, it never makes a bad call pass; and it sits inside the documented
trust model — records come from the trusted recorder, and `readRecord` validates only framing (by its own doc).
Found by the 0.6.0 release review and reported there as non-blocking. Hence confirmed its new kernel does not use the
out-of-process verifier, so no current consumer needs the fix.

Candidate fix: treat an ill-shaped lossless body (a `$map`/`$set` whose body is not the shape `decode` expects) as
opaque → `unknown`, the way a genuinely opaque value already forces `unknown`, rather than letting `decode` throw.

**Resolved (2026-12-13).** Took the candidate fix and extended it to the whole `decode` throw class, not just the
reported `$map`/`$set` vector. Each throw-capable tag now guards its body shape in `decode` (`addons/record/encode.ts`)
and returns the raw JSON as written instead of throwing, while `opaqueIn` (`addons/record/verify.ts`) flags the same
ill-shaped body opaque so the band it feeds is `unknown`, never held — the two shape checks are kept identical per tag,
so a malformed body can neither throw nor false-pass. Hardened: `$map`, `$set` (`34eefe3`); `$bigint`, `$bytes`,
`$object` (`ca5143a`). A full audit of every other `decode` tag (`$undefined`, `$number`, `$date`, `$bag`, and the
`$symbol`/`$function`/`$promise`/`$instance`/`$unreadable`/… tags that fall through to `return json`) confirmed none
can throw on any JSON body, so the class is genuinely closed. The `$object` branch of `opaqueIn` also tightened
(`body && …` → `body !== null && …`), which closes a latent false-pass (`{"$object":0}` previously decoded to `{}` and
was judged; now opaque). Regression tests in `addons/record/verify.test.ts` cover each hardened tag (malformed →
`unknown`, no throw; well-formed → still decodes and holds). Full gate green: typecheck, build, 152 suites / 3,412
tests, lint (0 errors), lint:contracts. Merged to master (not a partial fix); unreleased.
