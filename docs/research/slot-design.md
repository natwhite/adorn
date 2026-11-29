# Design proposal: typed `params` slots and an optional slot for `contract()`

Lane SLOT-DESIGN, 2026-11-28, against master `4c65310`. For owner approval. Read-only on the repo; every claim
about current behaviour cites a file:line or the output of the two ts-node experiments in the appendix.

## Recommendations at a glance

| Question | Recommendation |
|---|---|
| A. What replaces `null` | A new descriptor `ValueContracts.Defined()` (`Contracts.defined()`): any value except `undefined`. Also `ValueContracts.Func()` (`Contracts.func()`), a function, as a small separable addition. `InstanceOf(Class)` rejected (a class is not data). No `Any`/`Unknown` name. |
| B. The optional slot | A slot object `{descriptor: d, optional: true}`: the same shape `Fields` fields (`FieldSpec`) and `toolSchemaFrom` params (`ToolParamSpec`) already take, so one literal means one thing in all three places. Not an `Optional(d)` descriptor, not `Nullable`, not a spec-level `optional: [i]` list. A required slot after an optional one is refused at declaration, on both paths. |
| C. Refusing `null` | At declaration, in one normaliser that `contract()`, `contract.checked` and `contractSnapshot(spec)` all run. Holes, `undefined` and non-descriptor slots are refused too. Stored snapshots with `null` positions stay valid and keep their meaning. 104 `null` slots in 15 files change (listed in C.4). |
| D. Release | Ship in 0.4.0. The unreleased 0.4.0 changelog currently tells users to write `null` slots (CHANGELOG.md:86); releasing that and refusing it in the next minor would make users migrate the same slots twice. Two DECs: DEC-117 (value descriptors), DEC-118 (slot rules), numbers to be confirmed against the running review lanes. |

---

## 0. Current behaviour (verified)

- A `null` slot is skipped entirely: `if (!descriptor) continue; // a hole` (src/Functional/contract.ts:466-467 in
  `contract.checked`, :617-618 in `contract()`). So it accepts every value, `undefined` and absence included. It is
  documented as "a parameter with no descriptor (any value)" (contract.ts:68, :121-130) and the declaration error
  tells users to write one ("null for one with no descriptor", contract.ts:379).
  - exp1 `1a`: `contract({params: [null]}, x => x)()` returns `undefined` (no refusal for an absent argument).
  - exp1 `1c`: a function passes. exp1 `1d`: a second argument is refused by the signature (DEC-115), as expected.
- Not only `null`: any falsy slot is skipped. exp1 `2a` (`params: [undefined]`) and `2b` (a sparse hole) declare
  and accept anything. A non-descriptor truthy slot (a closure) declares fine and fails on the first call with
  `constraint.predicate is not a function` (exp1 `2c`): a declaration error reported as a runtime crash.
- There is no "this descriptor, or absent" slot: a descriptor slot refuses an absent argument (exp1 `3a`:
  `arg0 expected a string but received undefined`). DEC-115 records both questions as OPEN (DECISIONS.md:1844).
- The snapshot writes a `null` slot as a `null` position (contractDiff.ts:194; exp1 `6a`), read as any value
  (`positionAccepts` returns `true` for a missing position, contractDiff.ts:447; `paramDom` returns `TOP`, :605).
  The decorator path writes `null` for a position with nothing checked too (contractDiff.ts:262-264), so in a
  snapshot `null` is not specific to `contract()`.
- The snapshot already models optionality per position: `ParamSnapshot.optional?: true | 'unknown'`
  (contractDiff.ts:111-121), read by `positionAccepts` (:448) and `paramDom` (:607-609). Only the decorator path
  ever writes it today (:266-272; exp1 `8c`).
- The shape `{descriptor, optional?}` already exists twice: `ToolParamSpec` (src/Projections/schema.ts:485-494)
  and `FieldSpec` (src/Contracts/object.ts:224-233), both stored as `{stack, optional?}` (object.ts:148-154).
  `Fields` treats a key as present only when it is own and not `undefined` (object.ts:273-276), the same absence
  rule `@Optional()` applies to an argument (`if (args[index] === undefined) return`,
  ParameterDecoratorFactory.ts:456).
- No descriptor in the catalogue states "a function", "a class instance" or "any value": the registered identities
  are listed in exp1 `7`; `defined`, `function`, `unknown`, `any` are all free (exp1 `7b`). `Fields({})` refuses
  to build ("an empty object contracts nothing", object.ts:405), so there is no "any object" either.
- The decorator path accepts an `@Optional()` parameter before a constrained required one today (exp1 `8a`/`8b`).

---

## A. What replaces `null`

### A.1 The options

| Option | Predicate | Stored form | JSON Schema | Implication reading | Generator | Verdict |
|---|---|---|---|---|---|---|
| `Any()` | every value | `{constraint:'any'}` | `{}` | `TOP` | `fc.anything()` | **Rejected: the name is taken.** `RelationContracts.Any` is the disjunction of clauses (src/Contracts/relation.ts:316; `Contracts.relation.any`, facade.ts:97). `Any(...)` already means "any of these". |
| `Unknown()` accepting `undefined` | every value | `{constraint:'unknown'}` | `{}` | `TOP` | `fc.anything()` | **Rejected: a required slot that absence satisfies is an optional slot in disguise.** It is exactly `null` with a name, so the slot would be "declared" but still silently optional, the thing strict-by-default is meant to stop. The tool schema rule "required = carries a constraint" (DEC-048, schema.ts:347-351, :445) relies on a constraint refusing a missing argument; this one would not. |
| `Unknown()` refusing `undefined` | `v !== undefined` | `{constraint:'unknown'}` | `{}` | `DEFINED` | anything but `undefined` | Right predicate, wrong name: TypeScript's `unknown` includes `undefined`, so the name would mislead every reader who knows TS. |
| **`Defined()`** | `v !== undefined` | `{kind:'generic', constraint:'defined', params:{}}` | `{}` | `DEFINED` (implication.ts:154, already exists) | `fc.anything()` filtered to defined | **Recommended.** The name is the predicate. |
| `InstanceOf(Class)` | `v instanceof Class` | a class is not JSON; at best `{name:'Store'}` | none | an atom | needs a constructor | **Rejected.** DEC-010: the predicate must be derived from the params, and a class name cannot be rehydrated into a class without a global name-to-class registry (registration order, name collisions, and a stored snapshot that only means something when the right modules are loaded). `instanceof` is also unreliable across realms and across two loaded copies of a package, the case DEC-095 exists for. It is also nominal where TypeScript is structural. |
| **`Func()`** | `typeof v === 'function'` | `{kind:'generic', constraint:'function', params:{}}` | `{not: {}}` | an atom on the `other` kind | `fc.func(fc.anything())` | **Recommended, separable.** Callbacks are the commonest parameter adorn cannot type today. |
| A bare object type (`Obj()`) | non-null, non-array object | `{constraint:'object'}` | `{type:'object'}` | the `obj` kind, open | `fc.object()` | **Deferred (OPEN).** Useful for a store or service object, but it is a third bare type beside the ones DEC-116 left OPEN (`Enforce.str()` etc.); `Defined()` covers the case meanwhile. |

A structural `Fields({...}, {extra: 'allow'})` is not a substitute for a class instance: `Fields` reads own keys
only (object.ts:273), so a method on the prototype is a "missing field" and the instance is refused.

### A.2 Does an "any value" descriptor contradict "all parameters typed"?

It is the honest spelling of it. What was wrong with `null` was not that the slot was weakly constrained:
1. **It is not data.** `null` is not a descriptor; it has no identity, no `describe()`, no schema, no generator, and
   in a snapshot it cannot be told apart from "a decorated position nobody checks".
2. **It is silently optional.** It accepts an absent argument (exp1 `1a`), so a "declared" parameter could be
   omitted with no refusal and no trace in the contract.
3. **It reads as a gap.** `params: [null, Str()]` looks like an unfinished declaration, and the docs had to say
   otherwise in prose (functional-api.md:78).

`Defined()` fixes all three: it is a descriptor (stored, diffed, rehydrated, generated, greppable), it refuses
absence, and it states a type: `{} | null` in TypeScript terms, the top type minus `undefined`. For parameters,
some values have no type adorn can state as data (a store, a framework object, a pass-through payload, a value
whose type is a union adorn has no descriptor for), and DEC-115 already named them (DECISIONS.md:1832). Without an
explicit top type those parameters would have no spelling at all. DEC-116 rejected an "any" marker for *fields*
(DECISIONS.md:1854), but fields are data and always have a bare type; parameters are not. The docs should say:
prefer a real type, and use `Defined()` only for a value adorn cannot type.

The exact old meaning of a `null` slot (any value, absence included) is `{descriptor: Defined(), optional: true}`:
the two orthogonal facts, "any value" and "may be absent", each spelled once.

### A.3 Recommended code (`src/Contracts/value.ts`, new namespace `ValueContracts`)

```ts
import {ConstraintDescriptor, defineConstraint} from '../Core/Descriptor';

type NoParams = Record<string, never>;

/** Any value except `undefined` (DEC-117). The declared type of a parameter adorn cannot type further. */
export const definedConstraint = defineConstraint<NoParams>({
    kind: 'generic',
    constraint: 'defined',
    derive: () => (value: unknown) => value !== undefined,
    describe: () => 'any value except undefined',
    // Exact over JSON instances: every JSON value is defined.
    schema: () => ({}),
});

export function Defined(): ConstraintDescriptor<NoParams, {} | null> {
    return definedConstraint({}) as ConstraintDescriptor<NoParams, {} | null>;
}

/** A function (DEC-117). */
export const functionConstraint = defineConstraint<NoParams>({
    kind: 'generic',
    constraint: 'function',
    derive: () => (value: unknown) => typeof value === 'function',
    describe: () => 'a function',
    // Exact over JSON instances: no JSON value is a function, so the schema accepts none.
    schema: () => ({not: {}}),
});

export function Func(): ConstraintDescriptor<NoParams, (...args: never[]) => unknown> {
    return functionConstraint({}) as ConstraintDescriptor<NoParams, (...args: never[]) => unknown>;
}
```

Facade (facade.ts): `defined: ValueContracts.Defined`, `func: ValueContracts.Func`. Root: `ValueContracts`
(+1 value export, `PINNED_VALUE_EXPORT_COUNT` 71 to 72, test/public-surface.test.ts:239).

### A.4 How each projects and is read

**Schema (DEC-029: never claim more than enforcement).** Both fragments are exact over JSON instances, so they
claim neither more nor less than the predicate. Emitted (exp2, run against prototypes with the same `schema()`):

```jsonc
// toolSchemaFrom({params: {payload: Defined()}})
{"type":"object","properties":{"payload":{}},"required":["payload"],"additionalProperties":false}

// toolSchemaFrom({params: {cb: Func()}})
{"type":"object","properties":{"cb":{"not":{}}},"required":["cb"],"additionalProperties":false}

// toolSchemaFrom({params: {cb: Nullable(Func())}})   (exactly "null", which is what enforcement accepts from JSON)
{"type":"object","properties":{"cb":{"anyOf":[{"not":{}},{"type":"null"}]}},"required":["cb"],"additionalProperties":false}

// Fields({id: Str(), meta: Defined()}).schema()
{"type":"object","properties":{"id":{"type":"string"},"meta":{}},"required":["id","meta"],"additionalProperties":false}
```

`required` stays honest: both predicates refuse `undefined`, so a listed property is one enforcement refuses to
miss. A required `Func()` makes a tool uncallable by a model, which is true; whether `toolSchemaFrom` should report
it as a diagnostic (as it reports an unsatisfiable stack, schema.ts:538-547) is a small follow-up, not part of this
design. adorn's OpenAI strict pass accepts a typeless `{}` property today (exp1 `5d`); whether OpenAI itself accepts
a property with no `type` was not verified (no network) and is the provider's rule.

**Implication and `contractDiff`.** Two readers in `readDescriptor` (src/Core/implication.ts:253):
`case 'defined': return DEFINED;` (the constant at :154), and `case 'function':` an atom on the `other` kind only
(as `STRING_ATOMS` are on strings only, :336). Without a reader `Defined()` would be an opaque atom, and the diff
of `null` against `{descriptor: Defined(), optional: true}` would be `unknown` (exp2 `B5`) instead of proved. The
existing "every built-in reader against its predicate on a sample battery" test (DEC-112) must cover both.
`normalise` (DEC-105) compares both by JSON, which is already one form per meaning (no params).

**Generator (`adorn/test`, DEC-088).** In `arbitraryForConstraint` (addons/test/arbitraries.ts, beside `const` at
:280): `defined` gives `fc.anything().filter(v => v !== undefined)`, `function` gives `fc.func(fc.anything())`,
each with the usual `.filter(descriptor.predicate)` guard.

**Stored form.** `{"kind":"generic","constraint":"defined","params":{}}` and
`{"kind":"generic","constraint":"function","params":{}}`. Rehydrated by `constraintFromJSON` like any built-in.

---

## B. The optional slot

### B.1 The options

1. **`Optional(d)` as a descriptor** (`undefined` or `d`). Rejected:
   - The name is taken at the root by the `@Optional()` decorator (index.ts:29, :248).
   - It would be a second spelling of an optional field: `Fields({nick: Optional(Str())})` beside
     `Fields({nick: {descriptor: Str(), optional: true}})`. Worse, the first would not even work: `Fields` treats an
     `undefined` key as absent and refuses a missing key the spec does not mark optional (object.ts:273-276), so the
     wrapper would be refused exactly where it claims to allow absence.
   - "Or undefined" has no JSON Schema fragment: absence is a property of the enclosing object's `required` list.
     Every projector (`toolSchemaFrom`, `Fields.schema`, a future signature schema) would have to special-case the
     identity, which makes it a slot marker dressed as a descriptor.
   - `ArrayOf(Optional(d))` would mean arrays with holes, which JSON writes as `null`.
2. **Reusing `Nullable`.** Rejected: `null` and absence are deliberately different meanings (DEC-051, DEC-056;
   nullable.ts:4-6 and :77-79). Strict tool mode depends on keeping them apart (an optional property must be
   nullable to be promoted, schema.ts:928-934).
3. **A spec-level `optional: [1, 2]`.** Rejected: a second list beside `params`, free to drift from it when a slot
   is inserted or reordered (DEC-116 rejected a key list beside a class for the same reason, DECISIONS.md:1855).
4. **A slot object `{descriptor, optional: true}`. Recommended.** Optionality is a property of a position (a slot,
   a field, a tool property), never of a value. This is the shape `ToolParamSpec` and `FieldSpec` already take and
   `ParamSnapshot`/`SerializedField` already store, so one literal can be handed to `contract()`, `Fields` and
   `toolSchemaFrom` and means the same thing in each.

### B.2 Recommended API

```ts
// src/Functional/contract.ts
type AnyDescriptor = ConstraintDescriptor<ConstraintParams, unknown>;

/**
 * One parameter of the signature (DEC-118): a descriptor, or `{descriptor, optional?}`. `descriptor` may be a stack
 * (a conjunction), as in `Fields` and `toolSchemaFrom`. An optional slot is satisfied by an absent or `undefined`
 * argument; a present value (`null` included) is checked by the whole stack.
 */
export type ParamSlot =
    | AnyDescriptor
    | {
          readonly descriptor: AnyDescriptor | ReadonlyArray<AnyDescriptor>;
          readonly optional?: boolean;
      };

export interface ContractSpec {
    readonly params?: ReadonlyArray<ParamSlot>;   // `| null` removed
    // ... unchanged
}
```

```ts
import {contract, toolSchemaFrom, Contracts as C} from 'adorn';

const city = C.string.notEmpty();
const unit = {descriptor: C.enum(['c', 'f']), optional: true} as const;

// The same two slot values drive the function's contract and the model-facing tool schema.
const weather = contract({params: [city, unit]}, (city: string, unit?: 'c' | 'f') => lookup(city, unit ?? 'c'));
const schema = toolSchemaFrom({name: 'weather', params: {city, unit}});

weather('Oslo');            // ok: slot 1 absent
weather('Oslo', undefined); // ok: the same as absent (and not counted by the signature, signature.ts:31-36)
weather('Oslo', 'k');       // refused: params band, index 1, constraint 'oneOf', blamed on the caller
weather('Oslo', null);      // refused: null is a present value
weather('Oslo', 'c', 1);    // refused: the signature (DEC-115), index 2

// Migrating a null slot, by meaning:
contract({params: [C.defined()]}, (store: Store) => ...);                    // any value, must be passed
contract({params: [{descriptor: C.defined(), optional: true}]}, (x?: unknown) => ...); // exactly the old null
```

Internally one normaliser runs at declaration and its result is what both enforcement loops, the verdict loop and
the snapshot read (no drift between the three):

```ts
interface Slot {
    readonly stack: ReadonlyArray<AnyDescriptor>;
    readonly optional: boolean;
}

function slotsOf(spec: ContractSpec, where: string): ReadonlyArray<Slot> {
    const params: ReadonlyArray<unknown> = spec.params ?? [];
    if (!Array.isArray(params)) throw new TypeError(`${where}: params must be an array of slots (DEC-118)`);
    const slots: Slot[] = [];
    let firstOptional = -1;
    for (let i = 0; i < params.length; i++) {
        const slot = slotAt(params, i, where);          // throws for null, a hole, undefined, a closure, ...
        if (slot.optional) {
            if (firstOptional < 0) firstOptional = i;
        } else if (firstOptional >= 0) {
            throw new TypeError(requiredAfterOptional(where, i, firstOptional));
        }
        slots.push(Object.freeze(slot));
    }
    return Object.freeze(slots);
}

// The params band, in contract(), contract.checked and the snapshot's reading:
for (let i = 0; i < slots.length; i++) {
    const {stack, optional} = slots[i];
    if (optional && args[i] === undefined) continue;     // absent: the rule @Optional() applies
    for (const descriptor of stack) {
        const r = Verify.check(descriptor, `arg${i}`, args[i]);
        if (!r.ok) { /* paramFailure(i, r), as today */ break; }
    }
}
```

`ContractMeta` (contract.ts:232-241) gains `slots`, so `contractSnapshot` and `fuzzFunction` read the normalised
form instead of re-reading `spec.params`. `contractSpecOf` still returns the spec as written.

`slotAt` accepts a descriptor (the `isDescriptor` test `contractDiff` already uses) or a plain object whose own keys
are `descriptor` and optionally `optional` (a boolean), with a non-empty stack of descriptors. `description` and
`default` are refused there with a message: nothing reads them from a `contract()` spec, so accepting them would
store a claim no projection honours.

### B.3 Interactions

**The signature (DEC-115).** Unchanged: an optional slot is inside the signature (`max = slots.length`). An absent
trailing optional and an explicit trailing `undefined` are the same call to every check, which is exactly the
existing trailing-`undefined` rule (signature.ts:10-13, :31-36). The declaration check `fn.length > max` is
unchanged. One addition, a development diagnostic (not a refusal): a *required* slot at an index `>= fn.length`
when `fn.length < slots.length` is the DEC-086 footgun (a defaulted parameter whose slot refuses `undefined`, so the
default can never apply). It cannot be a refusal because a rest parameter has the same `length`, and `length` is not
data about which one it is; DEC-115's installer diagnostic is the precedent.

**Required after optional: refuse it, on both paths.**
- Positionally, a slot after an omitted one can only be reached by passing `undefined` explicitly, so "optional" in
  the middle of a list never means "may be omitted", only "accepts `undefined`", which is a statement about a value.
  TypeScript refuses the same shape for `?` (TS1016).
- It is the cheap direction: relaxing the rule later breaks nobody; adding it after release breaks callers.
- Message: `contract(): params[2] is required but follows the optional params[1]. A caller can omit only trailing
  arguments: move params[2] before params[1], or make it optional (DEC-118).`
- **Decorator path (separable, owner's call).** For one meaning, the installer (`planChecks`,
  ParameterDecoratorFactory.ts:452-459) refuses at install a position that carries a check and is not effectively
  optional when an earlier position is explicitly `@Optional()`/`@Default()`. The DEC-086 implicit rule cannot
  produce the shape (every position at or past `Function.length` is optional). Today it is accepted (exp1 `8a`).
  If the owner wants the functional change only, this is dropped and recorded OPEN.

**One meaning, one spelling across both paths.** Both paths mean the same thing by optional: an absent or
`undefined` argument skips the position's checks; a present value, `null` included, is fully checked
(Optional.ts:9-12; ParameterDecoratorFactory.ts:456). The decorator spelling stays `@Optional()` (a marker on a
parameter); the functional spelling is the slot object. Both snapshot as `{stack, optional: true}`. `@Default(v)` has
no functional twin in this design: its only effect is a tool-schema annotation (Default.ts:7-12), and `contract()`
has no tool-schema projection (its params have no names). A positional-to-named bridge is out of scope.

**Schema `required` / tool schemas.** `contract()` itself projects no schema. Through `toolSchemaFrom`, the same slot
object projects as today (exp1 `5a`, `5b`, `5c`):

```jsonc
// toolSchemaFrom({params: {city, unit: {descriptor: OneOf(['c','f']), optional: true}}})
{"type":"object","properties":{"city":{"type":"string","minLength":1},"unit":{"type":"string","enum":["c","f"]}},
 "required":["city"],"additionalProperties":false}

// the same, {provider: 'openai', strict: true}
THROWS: 'unit' at (root) is optional but not nullable — OpenAI strict requires every property in `required`.
        Declare it NullableContracts.Nullable(...) ..., or call without strict mode.

// unit: {descriptor: Nullable(OneOf(['c','f'])), optional: true}, strict
{"type":"object","properties":{"city":{"type":"string","minLength":1},
 "unit":{"anyOf":[{"type":"string","enum":["c","f"]},{"type":"null"}]}},
 "required":["city","unit"],"additionalProperties":false}
```

Under strict the model sends `null` for "absent" (docs/q32-results.md:22), the host passes `null` positionally, and
the optional `Nullable` slot accepts it as a present value. So strict mode needs `{descriptor: Nullable(d),
optional: true}`, and the two halves stay in step with no new code.

**`contractDiff`.** The snapshot writes an optional slot as `{stack, optional: true}`, which the diff already reads
(exp2, stored snapshots):
- adding a trailing optional slot: `compatible` (B1); adding a trailing required one: `breaking` (B2);
- required to optional: `compatible` (B3); optional to required: `breaking`, witness `args: [0, undefined]` (B4;
  the JSON output prints `undefined` in an array as `null`);
- `null` to `Defined()`: `breaking` with an absent argument (B6), which is the honest answer: that migration narrows.
  `null` to `{descriptor: Defined(), optional: true}` must be `compatible` once the `defined` reader exists (today,
  with no reader, B5 is `unknown`).

**Generator.** `prepareFunctionRun` (addons/test/oracle.ts:635-641) builds positions from the slots and wraps an
optional one in the existing `makeOptional` (oracle.ts:1312-1330), which the method path already uses for
`@Optional` (:1287-1294): sometimes `undefined`, and a declined present-value generator degrades to `undefined` only.

**Verdict vectors.** A slot in `test/vectors/verdict.json` is a serialised descriptor or
`{"descriptor": <serialised>, "optional": true}`. New group `optional`: absent passes; explicit `undefined` passes;
`null` present is checked; a wrong present value fails at its index; a trailing optional plus one extra argument is
refused by the signature at `index: slots.length`; the same under `evaluate: 'all'`. On the decorator path the
harness adds `@Optional()` at that index (test/verdict-vectors.test.ts:236-239). The file's `version` goes to 2:
a reader of version 1 accepts `null` slots, and Axiform copies the file byte for byte (DEC-111).

---

## C. Refusing `null`

### C.1 Where

In `slotAt`, at declaration, so in `contract()`, `contract.checked()` and `contractSnapshot(spec)` (which builds a
`contract()` to read a spec, contractDiff.ts:366-370). The type also drops `| null`, so TypeScript reports it at
compile time; the runtime refusal is the one that matters for specs built from JSON (Axiform compiles serialised
contracts into `contract()` specs, DEC-091).

Also refused there, since each is the same defect: a hole in a sparse array, `undefined`, a closure or any other
non-descriptor value (today a closure fails at call time, exp1 `2c`), a bare array as a slot (a stack is
`{descriptor: [a, b]}`), and an object slot with an unknown key or an empty stack.

### C.2 Message and migration line

```
contract(): params[0] is null. Every parameter is typed (DEC-118): give the slot a descriptor that states its
type, such as Contracts.number.finite(), Contracts.string.str(), Contracts.object({...}) or Contracts.func(),
or Contracts.defined() for a value adorn cannot type (any value except undefined). A null slot accepted any
value, undefined included; {descriptor: Contracts.defined(), optional: true} keeps exactly that meaning.
```

The DEC-115 declaration message (contract.ts:377-380) changes its fix from "null for one with no descriptor" to
"a descriptor, or Contracts.defined()".

CHANGELOG (Changed, breaking): "**`contract()` refuses a `null` params slot** (DEC-118). Every slot is a descriptor
or `{descriptor, optional: true}`; a `null`, `undefined` or hole throws at declaration. Migration: give each `null`
slot a descriptor for its type, or `Contracts.defined()` (any value except `undefined`) for a value adorn cannot
type; `{descriptor: Contracts.defined(), optional: true}` is exactly the old meaning. Stored contract snapshots are
unaffected." The DEC-115 migration line (CHANGELOG.md:86) is reworded to match.

### C.3 Stored snapshots

No change and no regeneration. A `null` position in a snapshot means "nothing is checked here", which is still
true of every snapshot that holds one: one taken from a `contract()` with a `null` slot (whose enforcement did
accept any value, so the diff's reading of it stays sound), and one taken from a decorated method's unchecked
position, which the decorator path still produces (contractDiff.ts:262-264; DEC-115 keeps untyped decorated
positions). `validated` keeps accepting `null` (contractDiff.ts:317). Contrast DEC-114/116, which had to refuse
stored forms because their meaning changed; this one's does not.

### C.4 Every in-repo use that changes

Counted by a scan of every `params: [...]` / `"params": [...]` array literal for `null` tokens (DECISIONS.md and
FEEDBACK-*.md excluded as history):

| File | `null` slots | specs |
|---|---:|---:|
| test/contract-diff.test.ts | 24 | 20 (one of them, :296, is a stored snapshot and stays) |
| test/contract-functional.test.ts | 20 | 17 |
| test/relations.test.ts | 10 | 9 |
| test/vectors/verdict.json | 9 | 9 |
| test/contract-checked.test.ts | 9 | 8 |
| addons/test/determinism.test.ts | 7 | 6 |
| docs/functional-api.md | 6 | 4 |
| test/prestate.test.ts | 5 | 5 |
| test/time.test.ts | 5 | 5 |
| test/numeric-bound.test.ts | 3 | 3 |
| addons/test/oracle.function.test.ts | 2 | 1 |
| addons/test/boundaries.test.ts | 1 | 1 |
| docs/contract-diff.md | 1 | 1 |
| examples/04-functional-contract.ts | 1 | 1 |
| test/public-surface.test.ts | 1 | 1 |
| **Total** | **104** | **91** |

Generated slots: scripts/docs/packed-runtime.mjs:151 and test/verdict-vectors.test.ts:601 (`args.map(() => null)`;
both become `{descriptor: Defined(), optional: true}`, since relation bindings may hold `undefined`). Harness code
that reads `null`: test/verdict-vectors.test.ts:191 and :236-239. Prose: contract.ts:68, :121-130, :379;
addons/test/oracle.ts:278 (`gapFill` doc); docs/functional-api.md:78, :100-103; examples/04-functional-contract.ts:19;
test/vectors/verdict.json:7, :16, :519; CHANGELOG.md:77, :86. The adorn-website repo has no `null` slot (grep).
Outside this repo, AiVoiceAgent-node has five `params: [null]` in its tests (payload.test.ts, planQueryContract.test.ts).

Migration rule for the builder: a test's `null` slot becomes `Defined()` where the test is about another band (it
changes only whether `undefined` is refused); `{descriptor: Defined(), optional: true}` where the test passes
`undefined` or nothing; a real type (`Finite()`, `Fields(...)`) in docs and examples, which teach the style.

---

## D. Build plan

### D.1 DECs (next free after DEC-116; confirm against the running lanes)

- **DEC-117**: `ValueContracts.Defined()` and `ValueContracts.Func()`, with readers, generators and facade entries.
  Additive. `InstanceOf` rejected and the bare object type left OPEN, with reasons.
- **DEC-118**: every `contract()` slot is typed: `null`/holes/non-descriptors refused at declaration; the optional
  slot `{descriptor, optional?}` (stack allowed); required-after-optional refused (both paths, if approved); the
  defaulted-parameter diagnostic; snapshot `optional: true` for functional slots; verdict vectors version 2. Answers
  DEC-115's two OPEN items.

### D.2 Files

| File | Change |
|---|---|
| src/Contracts/value.ts (new) | `Defined`, `Func` |
| src/Contracts/facade.ts, index.ts | `Contracts.defined`, `Contracts.func`; root `ValueContracts` |
| src/Core/implication.ts | readers for `defined` and `function` |
| addons/test/arbitraries.ts | generators for both |
| src/Functional/contract.ts | `ParamSlot`, `slotsOf`/`slotAt`, both params loops and the verdict loop read slots, `ContractMeta.slots`, messages |
| src/Projections/contractDiff.ts | `snapshotFromMeta` reads `meta.slots`, writes `optional: true`; comment at :153 |
| addons/test/oracle.ts | `prepareFunctionRun` from slots, `makeOptional` for optional ones; `gapFill` doc |
| src/Adapters/legacy/ParameterDecoratorFactory.ts | required-after-optional refusal at install (if approved) |
| test/vectors/verdict.json, test/verdict-vectors.test.ts | version 2, slot form, `optional` group, migrated cases |
| the 15 files of C.4, scripts/docs/packed-runtime.mjs | migration |
| docs/functional-api.md, docs/contract-diff.md, docs/schemas.md (the two fragments), examples/04, CHANGELOG.md, docs/DECISIONS.md | docs |
| ../adorn-website reference data | `ValueContracts` entries with their `module` tag, so its `check` stays green |

`dist` rebuilt at the end (the consumer reads `dist/`).

### D.3 Tests

- `test/value-contracts.test.ts` (new): predicates over a battery (`undefined`, `null`, primitives, objects, a
  class instance, a function, a symbol); `describe()`; schema fragments, also under `Nullable` and in `Fields`;
  JSON round trip; facade identity; `Verify.check` narrowing types (compile-time); `toolSchemaFrom` fragments above.
- `test/param-slots.test.ts` (new): `null`, `undefined`, a hole, a closure, a bare array, an empty stack, an unknown
  key, `description`/`default` each refused with its message, in `contract()`, `contract.checked` and
  `contractSnapshot(spec)`; optional slot absent, `undefined`, `null`, wrong, right; a stack checked in order;
  required after optional refused, optional after optional accepted; the defaulted-parameter diagnostic; the
  signature with a trailing optional; `contractSpecOf` returns the spec as written.
- `test/implication.test.ts`: both readers in the reader battery; `Defined()` against `TOP` both ways; `Func()` as an
  atom on `other`; the soundness pool gains both.
- `test/contract-diff.test.ts`: a functional optional slot snapshots as `optional: true`; the four B.3 cases through
  `contract()` functions, each witness run through both real wrappers; `null` against
  `{descriptor: Defined(), optional: true}` compatible; `null` against `Defined()` breaking with an absent witness;
  an old stored snapshot with a `null` position still read as any value.
- `test/vectors/verdict.json`: the `optional` group on all three paths; the `params-hole` case rewritten
  (`Defined()` slot, renamed).
- `addons/test`: generators sound for both (property test against the predicate); `fuzzFunction` over an optional
  slot generates `undefined` on some cases and never fails on it; `Defined()` never yields `undefined`.
- Decorator (if approved): `test/optional.test.ts` gains the install refusal and keeps the trailing `@Optional`/DEC-086
  cases green.
- `test/public-surface.test.ts`: count 71 to 72. `addons/test/isolation.test.ts` unchanged.
- Each new refusal and reader is checked to fail its test with the change reverted, as DEC-114/115/116 did.

### D.4 Breaking, and when

Breaking: a `null` params slot (and a hole, `undefined`, a non-descriptor) throws at declaration; the
`ContractSpec.params` type drops `| null`; verdict vectors move to version 2; and, if approved, the decorator
installer refuses a constrained required parameter after an explicit `@Optional()`/`@Default()`.
Additive: `ValueContracts`, `Contracts.defined`/`func`, the slot object, stacks in slots, `optional: true` in
functional snapshots. Not breaking: stored snapshots.

**Ship in 0.4.0.** 0.4.0 is unreleased and already breaking on exactly this surface (DEC-115 introduced the signature
and its migration says to write `null` slots). Shipping it now gives one migration instead of two. The cost is scope
added after the 0.4.0 release review (REVIEW-040), so the change needs its own review round before the tag. If 0.4.0
must not grow, the fallback is: ship DEC-117 in 0.4.0 (additive) and reword the 0.4.0 migration line to recommend
`Contracts.defined()` over `null`, then refuse `null` in 0.5.0.

---

## E. Left OPEN (recorded, not built)

1. **Untyped decorated positions.** "All parameters typed" read on the decorator path would refuse a parameter
   within `Function.length` that no decorator marks. That would break every `@Requires`-only method DEC-057 made
   idiomatic and the signature rule DEC-115 chose; it is a decision of its own, not part of this one.
2. **A bare object type** (`Obj()`), with the bare-type statics DEC-116 left OPEN.
3. **A diagnostic for an unsatisfiable tool property** (a required `Func()` in `toolSchemaFrom`).
4. **A consumer descriptor that accepts `undefined` in a required slot** is optional in disguise, as it is today.
   Making presence a slot-level rule (a required slot refuses `undefined` whatever its descriptor, as `Fields` does
   for a required key) would close it, at the cost of a new fact identity for the refusal, the same change on the
   decorator path, and a new reading rule for snapshots. It was weighed and not recommended: such a descriptor states
   in its own data that it accepts `undefined`, and adorn reads it as stated.

---

## Appendix: experiment output

Run from the repo with `$env:NODE_PATH='...\adorn\node_modules'; node node_modules/ts-node/dist/bin.js
--transpile-only -P tsconfig.json <file>`. Sources: `exp1.ts` and `exp2.ts` in the lane's scratchpad. exp2 uses
prototype identities `exp.defined` / `exp.function` with the `schema()` proposed above.

```
1a null slot, called with no args => undefined
1b null slot, called with undefined => undefined
1c null slot, called with a function => "function"
1d null slot, 2 args => THROWS Value Error: anonymous takes at most 1 argument but was called with 2 arguments. ...
1e checked null slot, no args => {"ok":true,...}
2a undefined slot (hole) declares => 5
2b sparse slot declares => "a"
2c closure slot declares => THROWS constraint.predicate is not a function
3a Str slot, no args => THROWS Value Error: arg0 expected a string but received undefined instead
4pre Fields({}) declares => THROWS Fields: at least one field is required — an empty object contracts nothing ...
5a toolSchemaFrom optional => {"type":"object","properties":{"city":{"type":"string","minLength":1},"unit":{"type":"string","enum":["c","f"]}},"required":["city"],"additionalProperties":false}
5b toolSchemaFrom optional, openai strict => THROWS toolSchemaFrom({ provider: 'openai', strict: true }): 'unit' at (root) is optional but not nullable — ...
5c toolSchemaFrom optional nullable, openai strict => {"type":"object","properties":{"city":{"type":"string","minLength":1},"unit":{"anyOf":[{"type":"string","enum":["c","f"]},{"type":"null"}]}},"required":["city","unit"],"additionalProperties":false}
5d toolSchemaFrom {} fragment, required, strict => {"type":"object","properties":{"x":{}},"required":["x"],"additionalProperties":false}
6a snapshot of null slot => {"format":"adorn.contract/1","arity":1,"extraArgs":"refuse","params":[null],"requires":[],"ensures":[]}
6b diff null -> Finite => {"verdict":"breaking",...,"witness":{"args":[null]}}   (printed; the witness is undefined)
6c diff [Finite] -> [Finite, null] => "compatible"
7b free: defined/function/unknown/any => [["defined",false],["function",false],["unknown",false],["any",false]]
8a decorator: @Optional a before required b, run(undefined, "x") => [null,"x"]
8b decorator: run(undefined, "") => THROWS Value Error: Svc.run(a, b) parameter 'b' expected a non-empty string ...
8c snapshot => {...,"params":[{"stack":[notEmpty],"optional":true},{"stack":[notEmpty]}],...}

A1 toolSchemaFrom Defined => {"type":"object","properties":{"payload":{}},"required":["payload"],"additionalProperties":false}
A2 toolSchemaFrom Func => {"type":"object","properties":{"cb":{"not":{}}},"required":["cb"],"additionalProperties":false}
A3 toolSchemaFrom Nullable(Func) => {"type":"object","properties":{"cb":{"anyOf":[{"not":{}},{"type":"null"}]}},"required":["cb"],"additionalProperties":false}
A4 Fields with Defined field => {"type":"object","properties":{"id":{"type":"string"},"meta":{}},"required":["id","meta"],"additionalProperties":false}
B1 add a trailing optional slot => {"verdict":"compatible",...}
B2 add a trailing required slot => "breaking"
B3 required -> optional => "compatible"
B4 optional -> required => {"verdict":"breaking",...,"witness":{"args":[0,null]}}   (printed; the second is undefined)
B5 old null -> {Defined, optional} (no reader) => {"verdict":"unknown",...,"reason":"not proved: exp.defined on the consumer side is read only by identity, ..."}
B6 old null -> Defined => {"verdict":"breaking",...,"witness":{"args":[null]}}   (printed; the witness is undefined)

exp3 (the witnesses above, undefined printed explicitly):
6b [ [ '<undefined>' ] ]
B4 [ undefined, [ 0, '<undefined>' ] ]
B6 [ [ '<undefined>' ] ]
```
