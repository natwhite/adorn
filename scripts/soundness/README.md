# Soundness harness: contractDiff and fragmentImplies

`contractDiff` (DEC-113, DEC-120) answers `compatible`, `breaking` with a witness, or `unknown`.
`fragmentImplies` (DEC-112) answers `implies`, `does-not-imply` with a witness, or `unknown`. A false
`compatible` or a false `implies` is a soundness bug: a consumer would ship a breaking change on adorn's word.
This harness generates contract pairs and holds every answer against the real enforcing wrappers (or, for
implication, the predicates). It started as the 0.4.0 release review's fuzzers
(`.claude/lanes/archive/2026-11-28-release-0.4.0/`, local only), cleaned, made deterministic and given one runner.

## Running it

```
npm run soundness -- --seeds 1,2,3
```

In PowerShell, call `npm.cmd` and quote the list (the `npm.ps1` shim drops the `--`, and a bare `1,2,3` is an
array): `npm.cmd run soundness -- --seeds '1,2,3'`.

| Flag | Meaning |
|---|---|
| `--seeds 1,2,3` | Seeds to run (default `1,2,3`). The same seed gives the same cases and counts. |
| `--scale 0.5` | Multiplies each fuzzer's cases per configuration (default 1). |
| `--only diff-output,implies-stacks` | Run only these fuzzers (`--list` names them). |
| `--modes exact,mixed` | extraArgs modes for the diff fuzzers (default all five). |
| `--max-len 6` | Most arguments a sampled call passes (default 6). |
| `--quiet` | Summary only, no line per configuration. |
| `--strict` | Also exit 1 on a bad witness. |

It prints a summary table and exits 1 when any fuzzer found an unsound result: a false `compatible`, a false
`implies`, a diff or implication call that threw, or a stored-snapshot JSON round trip that changed a verdict or a
descriptor's meaning. The repro lines go to `findings/<fuzzer>-seeds-<seeds>.txt` (a full description of the pair,
the offending call or value). A *bad witness*, a `breaking` or `does-not-imply` whose witness the wrappers do not
bear out, is a wrong answer in the safe direction: it is counted and printed, and fails the run only with `--strict`.

At scale 1, three seeds take about two minutes. `test/soundness-smoke.test.ts` runs a small seeded slice under jest and
checks that the oracle catches a planted false `compatible`.

## What each fuzzer checks

The diff fuzzers run each pair under the five extraArgs modes (both sides exact, both `allow`, only the old side
`allow`, only the new side, each side random) and with independent or related versions (the new version is the old
one with each field replaced with probability 1/2, so compatible pairs are common). Every pair is diffed live and
with the old snapshot's JSON round-tripped (`pair.ts`):

- **input side**: when every input position is `compatible`, every sampled call the old input-only wrapper accepts
  must be accepted by the new one;
- **output side**: when every output position is `compatible`, every (call, result) the new full wrapper accepts, on
  a call both input sides accept, must be accepted by the old full wrapper;
- **witnesses**: a narrowed input's witness passes the old wrapper and fails the new one; a widened output's passes
  both input sides and the new full wrapper and fails the old one.

| Fuzzer | Archived source | Covers |
|---|---|---|
| `diff-arity` | `fuzz-arity` | `contract()` bodies of arity 0-3, numeric rules, requires, returns, ensures |
| `diff-input` | `fuzz2o` | rich descriptors (strings with surrogates, enums, arrays, exact/open `Fields`, nullable) and `All`/`Any`/`Implies`/`Not` clauses |
| `diff-output` | `fuzz3` | the same descriptors on both sides, ensures over the result's paths and the arguments |
| `diff-decorated` | `rr3-fuzz`, `fa-ext` | `contract()` with real parameter lists, specs, a forwarding `(...xs)` body, instance/static/inherited methods, subclasses over installed bases, `@Optional`, stacked descriptors, `@EnabledWhen`, `CreateSimpleDecorator` closures, `Fields`/`@Shape`, an old side declared `trust: 'assert'` (read in production, DEC-120) |
| `diff-nested` | `f2a-nested-fuzz-rfix4` | `contract()` nested up to three layers, optional slots, stacks, `Defined()`/`Func()`; the round trip re-reads both sides |
| `implies-stacks` | `f2a-impl` | random stacks with `Defined()`/`Func()` nested in Nullable/ArrayOf/Dictionary/Fields, read live or as JSON, a consumer-defined rule |
| `implies-fields` | `fa-fields-brute` | every pair of a fixed `Fields`/`@Shape` set: both modes, optional keys, nesting, keys such as `constructor` |

Dropped from the archive, with the reason:

- `rr2-fuzz`: a subset of `rr3-fuzz`, which `diff-decorated` keeps.
- `fuzz2`: the same as `fuzz2o` except that it built every `Fields` exact (`{extra: 'reject'}` or nothing, a 0.3.0
  spelling); `diff-input` keeps `fuzz2o`, which mixes exact and open objects.
- `fa-ext`'s `warn` and `disabled` trust settings: they read the old side's acceptance under a configuration that
  checks nothing, while `contractDiff` compares contracts, not configurations, so those runs report a "false
  compatible" by construction. `trust: 'assert'` stays (a contract property the diff reports).
- The earlier rounds (`exact-sig/fuzz`, `rfix2`, `rfix3`, `tp-fuzz`): superseded by the adapted versions above.

The archived fuzzers drew some booleans with `Math.random()`; these draw them from fast-check or from a seeded
generator (`common.ts`), so a seed reproduces a run exactly.

## Reading a finding

Each line names the fuzzer and configuration (`[diff-output seed=2 mode=mixed related=true]`), the kind of result
(`FALSE COMPATIBLE INPUT`, `FALSE COMPATIBLE OUTPUT`, `FALSE IMPLIES`, `BAD ... WITNESS`, `DIFF THREW`, `JSON ...`),
the call or value, and both versions with their snapshots. Re-run the configuration with `--only <fuzzer> --seeds
<seed> --modes <mode>` to reproduce it, then reduce the pair by hand into a test. A finding is a core bug to fix
under its own decision record, not in this harness.
