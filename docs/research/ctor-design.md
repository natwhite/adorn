# Constructor contracts and constructor-parameter decorators (0.5.0) — design proposal

Lane CTOR-DESIGN, 2026-11-28. For owner approval. Read-only lane: nothing in the repo was edited. Every
claim about current behaviour cites a file:line on `master` at `3bf6470` (or the TYPED-PARAMS worktree
where stated) or an experiment in this lane's scratchpad (`exp1.ts` .. `exp6.ts`, run with ts-node
`--transpile-only -P tsconfig.json`, plus a `target: es2022` variant).

Proposed decision block: **DEC-126 .. DEC-129** (DEC-123..125 left for NAMES-DESIGN and others).

---

## 0. Summary of recommendations

| Question | Recommendation |
|---|---|
| Mechanism | `@Contract()` returns a **validating subclass** (class-decorator replacement). Proxy rejected; static factory kept only as the documented opt-out idiom. |
| When a class is wrapped | When there is something to enforce at construction: a constructor contract **or** an instance field contract. Otherwise `@Contract()` returns the class unchanged (identity kept). Opt-out `@Contract({construction: 'none'})`, refused when a constructor contract exists. |
| Constructor parameters | Same type-bearing decorators as methods; DEC-115/119 rules unchanged (typed positions are the signature; untyped, hole, required-after-optional are install errors; extra arguments refused, `extraArgs: 'allow'` opts out). |
| Construction preconditions / postconditions | `@Requires` and `@Ensures` accepted **on the class**; a `constructor: ContractSpec` option on `@Contract()` as the co-equal data form (DEC-003). `Result(...)` is the new instance. |
| Invariant at construction | At the end of the most-derived contracted constructor, every effective instance field contract is checked on the instance (required fields must be established; `@Optional()` fields may be absent). Under `useDefineForClassFields` the wrapper re-arms the field accessors, closing a silent bypass that exists today. |
| Inheritance | A constructor contract is **own-scoped** (not inherited): a subclass constructor is a new signature. The base wrapper still checks the `super(...)` call. |
| Verdict / facts | Reuse `params`/`requires`/`ensures`/`body` with `member: 'constructor'`; add one band, `invariant` (callee-blamed). Facts stay value-free; `ViolationFacts` gains optional `field`. Verdict vectors gain a `constructor` group run on both decorator forms. |
| Projections | `contractSnapshot(Class, 'constructor')`, so `contractDiff` sees a new required parameter as breaking with no diff-engine change; `schemaForClass` gains a `constructor` annotation; `toolSchemaForMethod(Class, 'constructor')`; docs render the constructor. A JSON-to-instance factory is held (LLM tool boundary is on hold). |
| Fuzz | `fuzzMethod`/`fuzzSequence`/`fuzzClass` build the start state from generated constructor arguments when the constructor is contracted; `subject` becomes optional and still overrides. |
| Receiver pre-state (object `old`) | **Out.** Not trivially enabled, and nothing in construction needs it. |
| Plan | Two lanes after TYPED-PARAMS merges: CTOR-CORE (DEC-126..128), then CTOR-PROJECT (DEC-129). About 6 to 8 lane-days in total. |

---

## 1. What the code does today (established by experiment)

1. **A legacy parameter decorator on a constructor parameter fires, receiving the class and `propertyKey === undefined`.**
   `exp1.ts`: `[{"targetIsClass":true,"name":"Plain","index":1},{"targetIsClass":true,"name":"Plain","index":0}]`
   (applied last parameter first). `design:paramtypes` is on the class: `[ 'Number', 'String' ]`.
2. **TypeScript's emitter applies every constructor `__param` before any class decorator.** The emit for
   `@Other() @Contract() class Account { constructor(@GreaterThan(0) a, @Optional() b?) {} }` is
   `__decorate([Other(), Contract(), __param(0, GreaterThan(0)), __param(1, Optional()), __metadata("design:paramtypes", [Number, String])], Account)`.
   `__decorate` applies the array from the end, so `@Contract()` sees all the constructor records, whatever
   its position among the class decorators. A class decorator above `@Contract()` receives what `@Contract()`
   returns.
3. **An adorn constraint decorator on a constructor parameter does not typecheck.** `tsc` on `exp4.ts`:
   `TS1239: Unable to resolve signature of parameter decorator ... Argument of type 'undefined' is not assignable to parameter of type 'string'`.
   This is because `AdornParameterDecoratorFn` types `propertyKey: string` (`src/Adapters/legacy/ParameterDecoratorFactory.ts:108`, and `:160`, `:181`).
   `@Optional()` does typecheck there, since it types the key as optional (`src/Markers/Optional.ts:59`).
4. **At runtime (with the type error bypassed) the constraint goes into the static band under key `undefined`, and `@Contract()` then throws.**
   `exp1.ts`: `TypeError adorn: @Contract() found constraints recorded for 'undefined' but no such method exists on the class`
   (`ContractInstaller.ts:349-355`). The missing-`@Contract` diagnostic prints `Parameter constraints were declared on: undefined`.
5. **Five markers each record constructor parameters under their own private symbol, and nothing reads them.**
   The five are `Optional.ts:47`, `Default.ts:43`, `Describe.ts:46`, `Sensitive.ts:74` and `Telemetry.ts:65`. A constructor
   `@Optional()` and a constructor `@Sensitive()` therefore land under different keys.
6. **`@Requires` cannot be used as a class decorator** (`exp4.ts`: `TS1238 ... the decorator expects 3`).
7. **Field contracts during construction.** With this repository's target (ES2019, `useDefineForClassFields` false):
   an assignment in the constructor is checked, but a required field the constructor never assigns stays `undefined`
   and nothing reports it (`exp3.ts`: `never-assigned required field after new: undefined (no check ran)`).
8. **Under `useDefineForClassFields: true` (the TypeScript default for `target >= ES2022`), instance field contracts are bypassed entirely and silently** (`exp3.ts` with `target: es2022`):
   ```
   EXP3 assigned-in-ctor -1: ACCEPTED
   EXP3 own descriptor of initialised field is DATA (contract bypassed)
   EXP3 later write -5 to initialised field: ACCEPTED, now -5
   ```
   [[Define]] creates an own data property that shadows the prototype trampoline (`FieldDecoratorFactory.ts:390-411`).
   I found this recorded in no ISSUES entry and no DEC. The only mention is DEC-116's option (c) (`DECISIONS.md:1856`), and the website playground pins `useDefineForClassFields: false` (`adorn-website/public/playground.js:122`). **New BUG candidate, independent of this proposal; the orchestrator should log it.**
9. **The oracle's field-invariant re-check ignores `@Optional()` fields (DEC-116 drift).** The re-check is `addons/test/oracle.ts:1124-1144` (it runs `predicate(value)` and never asks about optionality); enforcement skips `undefined` on an optional field (`FieldDecoratorFactory.ts:615`). `exp6.ts`:
   `fuzzMethod ... finding: invariant-violation field 'limit' violates min after the call`. Enforcement accepts that state. **Second BUG candidate**; the shared invariant checker in DEC-128 fixes it at the root.
10. **Construction is outside every contract today:** `fuzzMethod` and `fuzzSequence` need a hand-written `subject` (`oracle.ts:478-485`, `sequence.ts:317-321`), and DEC-092's `old` reads arguments only.

---

## 2. Mechanism (DEC-126)

### 2.1 Options measured

`exp2.ts` runs the same `Account` (an instance `#secret`, a `static created` counter, `static #pcount`, a
`new.target` probe) and an `extends` subclass under three wrappers, at ES2019 (TypeScript downlevels `#`) and ES2022 (native `#`). Both targets gave the same results:

| Property | A. validating subclass | B. function shim sharing the prototype | C. Proxy `construct` trap |
|---|---|---|---|
| `a instanceof Account` / of the original | true / true | true / true | true / true |
| `Account.name`, `.length` | kept (the wrapper sets them) | kept (the wrapper sets them) | kept (forwarded) |
| `a.constructor === Account` | true | true (mutates `Original.prototype.constructor`) | **false**: `new a.constructor(-1)` skips the check |
| `new.target === Account` inside the body | true | true | true |
| instance `#private` | works | works | works |
| `static #private` via the class name or `this` | **throws** | **throws** | **throws** |
| mutable static written through the binding | an own property appears on the wrapper | the same | the same |
| `Reflect.getMetadata('design:paramtypes', Account)` | `Number,String` | `Number,String` | **undefined** (breaks DI frameworks) |
| call without `new` | TypeError (native) | TypeError (hand-written) | TypeError |
| `class Sub extends Account`: check, then sub body | yes | yes | yes |
| registry chain walk from the binding | finds the original (the wrapper's `[[Prototype]]` is the original) | finds it | **misses**: `getPrototypeOf(proxy)` skips the target |

**The static-`#private` trap is in all three, and it is not a mechanism property.** Under legacy decorators
TypeScript rewrites every self-reference inside the class body to the decorated binding (`Account_1`), so a
static private member is read off the wrapper, which lacks the brand. `docs/TESTING-EXTENSIONS.md:85-86` says the subclass
"avoids the static-`#private` trap". **That claim is refuted for static privates.** For instance privates all three
work, so they do not separate the options. Correct the sentence when DEC-126 lands.

### 2.2 Recommendation: A, the validating subclass

- Proxy (C) is out: reflect-metadata lookups miss it (DI frameworks such as Nest and Angular read
  `design:paramtypes`), `instance.constructor` escapes the check, and the registry's prototype-chain walks
  (`ContractRegistry.ts:648`, `:703`, ...) skip the proxied class. Debugger output shows a Proxy.
- B is A with one gain: no hidden prototype level. It costs a plain-function constructor, a hand-written
  `new` check and a mutation of the user's `prototype.constructor`. The extra level in A is visible only through
  `Object.getPrototypeOf(Account.prototype)`. Every registry read adorn has is already chain-resolved, so A needs
  no aliasing for effective reads (the wrapper's prototype chain reaches the original's).
- Static factory: keeps identity but leaves `new` unchecked, so there is no invariant at construction and no
  generated start state. It stays as the documented opt-out idiom (`construction: 'none'` plus a `@Validate()`
  static `create`).

### 2.3 Scope and identity rules

- **Wrapped iff there is something to enforce at construction**: a constructor contract (a constructor parameter
  decorator, a `@Requires`/`@Ensures` on the class, or the `constructor` spec option) **or** at least one
  instance field contract on the chain. Otherwise `Contract()` returns the class itself (today's behaviour,
  `ContractInstaller.ts:150-155`).
- **`@Contract({construction: 'none'})`** opts out of wrapping. Combined with a constructor contract it is a
  declaration error, because a declared and unenforced contract is DEC-016's worst failure. With field contracts only, it keeps
  identity and loses the end-of-construction check (the documented trade for classes with `static #private`
  or identity-sensitive frameworks).
- The wrapper sets `name` and `length` to the original's. It is registered for enumeration **instead of** the original:
  `getContractedClasses()` returns what user code holds. A wrapper-to-original map lives in the registry
  (process-global, DEC-095).
- **Idempotent**: `@Contract()` applied to a wrapper returns it unchanged.
- **Order**: a constructor clause recorded on a wrapper (an adorn class decorator written above `@Contract()`) is a
  declaration error naming the fix ("move it below `@Contract()`"), the twin of DEC-120's "clause recorded on
  an installed method".
- **`installContracts(C, options)` now returns the class to use** (`Function`, today `void`;
  `ContractInstaller.ts:165`). Breaking for imperative callers, who must use the return value.
- **Method installation is unchanged.** `installOn(original)` and `installOn(original.prototype)` run first, then
  the class is wrapped. An instance's chain is `Wrapper.prototype -> Original.prototype` (the method wrappers and
  field trampolines live there), and statics resolve through `Wrapper -> Original`.

### 2.4 Inheritance and the end-of-construction rule

- **A contracted subclass of a contracted class**: `WSub -> Sub -> WBase -> Base`. `new WSub(args)` checks
  Sub's constructor contract, runs Sub's body; `super(...)` enters `WBase`, which checks Base's contract on the
  super arguments, runs Base's body, and then **skips** the invariant because a more-derived wrapper exists.
  `WSub` checks the full effective invariant (Sub's fields and Base's) when Sub's body ends.
- **A plain subclass of a contracted class**: `WBase` is the most-derived wrapper, so it checks the effective
  invariant of **Base** at the end of Base's part. Sub's own field contracts are checked on assignment only, as today;
  checking them at construction needs `@Contract()` on Sub. `exp5.ts` shows exactly this (`new Lazy()` passes while
  Lazy's unassigned `tag` goes unchecked).
- **The rule**: a wrapper checks the invariant iff it is the nearest wrapper at or above `new.target` (a walk up from
  `new.target`, cached per `new.target` in a WeakMap).
- **A contracted subclass of a plain class**: ordinary. `class Sub extends Account {}` (implicit constructor) passes its
  arguments to the base wrapper, so the base contract applies.

---

## 3. What a construction contract is (DEC-127)

### 3.1 The API (recommended)

```ts
import {Contract, Requires, Ensures, GreaterThanEqual, StringMinLength, Optional, Enforce, RelationContracts as R} from 'adorn';

@Contract()                                                    // outermost adorn class decorator
@Requires(R.LessThanEqual(R.Arg(0), R.Value(1_000_000)))      // construction precondition (relation: data)
@Ensures(R.Equal(R.Result('balance'), R.Arg(0)))              // construction postcondition; Result = the instance
class Account {
    @Enforce.greaterThanEqual(0) balance!: number;             // class invariant (DEC-021)
    @Enforce.minLength(3) owner!: string;
    @Optional() @Enforce.minLength(1) note?: string;           // may stay unestablished

    constructor(
        @GreaterThanEqual(0) opening: number,
        @StringMinLength(3) owner: string,
        @Optional() @StringMinLength(1) note?: string,
    ) {
        this.balance = opening;
        this.owner = owner;
        if (note !== undefined) this.note = note;
    }

    deposit(@GreaterThanEqual(0) amount: number) { this.balance += amount; return this.balance; }
}
```

The co-equal data form (DEC-003): no parameter decorators, and usable from a standard-decorator codebase once a
standard adapter exists:

```ts
@Contract({
    constructor: {
        params: [NumberContracts.GreaterThanEqual(0), StringContracts.MinLength(3), {descriptor: StringContracts.MinLength(1), optional: true}],
        requires: [R.LessThanEqual(R.Arg(0), R.Value(1_000_000))],
        ensures: [R.Equal(R.Result('balance'), R.Arg(0))],
    },
})
class Account { /* same body, no parameter decorators */ }
```

It is the `ContractSpec` shape `contract()` already normalises (DEC-118 slot rules: `null` refused, optional slots,
required-after-optional refused). Both forms on one class is a declaration error (two spellings, free to drift).

### 3.2 Rules (the twins of DEC-115/118/119/120)

- **Registry: one constructor band**, own-scoped (it is never inherited; see 2.4). It is keyed by the class, and its
  public spelling is the member name `'constructor'`. The parameter decorator factory accepts `propertyKey ===
  undefined` (typing `string | symbol | undefined`) and records there. All five markers use one shared registry key
  instead of five private symbols (finding 5). A **static method literally named `constructor`** under `@Contract()` is
  an install error (it would collide with the public spelling; `static constructor(){}` is legal JS).
- **Contracted constructor** = any constructor parameter decorator, class-level `@Requires`/`@Ensures`, or the
  `constructor` spec. Under it **every constructor parameter is typed** (DEC-119): typed positions are the signature,
  and a hole, a marker-only position, or a `Class.length` past the signature is an install error. Required after optional
  is refused. A relation reading `Arg(i)` at or past the signature is refused under `'refuse'`.
- **Extra arguments are refused** (DEC-115), blamed on the caller, in the params band. `@Contract({extraArgs})` covers the
  constructor too.
- **A field-invariant-only wrap does not impose a constructor signature.** An uncontracted constructor is not
  checked for arguments, which mirrors DEC-119's "contracted method" scope. Owner alternative (stricter):
  every wrapped constructor is contracted, so an untyped constructor parameter on any `@Contract()` class with
  field contracts becomes an install error. Not recommended: it breaks every DI-style service class carrying
  field contracts for no construction-safety gain the invariant check doesn't already give.
- **Order of checks**: params (positions, then signature), `requires`, body (`super`/original constructor), the
  field invariant, then `ensures`. The invariant comes before `ensures`, so an `ensures` predicate reads a well-formed
  instance (the same reason `@EnabledWhen` runs last before the body).
- **Trust**: input checks (params, requires) use the class trust (`guard` by default). The invariant and
  `ensures` are callee self-checks at `'assert'` (`POSTCONDITION_TRUST`, `ContractInstaller.ts:432`). The
  define-semantics re-arm (3.3) is structural and always runs; its validation goes through the field's own
  guard-trust check.
- **Parameter names for messages**: `getParamNames(Class)` parses from the first `(`
  (`src/Core/common.ts:13-17`), which is wrong for a class whose first member is a method. A class-aware read
  (the `constructor(` member, or the implicit `(...args)`) is needed. Names stay advisory (DEC-115).

### 3.3 Invariant at construction (DEC-128)

The **invariant** is the effective instance field contracts (DEC-021: "a field constraint is a class invariant").
At the end of construction (2.4), for each effective instance field:

1. **Re-arm**: if the instance carries an own **data** property for the field (define semantics, finding 8), the
   wrapper validates its value through the field's check and replaces it with adorn's accessor slot
   (`defineInstanceSlot`, `FieldDecoratorFactory.ts:553`). This makes field contracts sound under
   `useDefineForClassFields` for every wrapped class, with no compiler-setting requirement. A field-only class without
   `@Contract()` stays bypassed under define semantics. Document it, and decide separately whether field contracts
   should require `@Contract()` (a breaking change, out of scope here).
2. **Establish**: if the field is `undefined` and not `@Optional()`, or its value fails a constraint, the construction
   fails in band `invariant`, blamed on the callee.

One shared checker in `src/Core/invariants.ts` (`checkInstanceInvariant(instance, fieldContracts)`, honouring
`getEffectiveFieldOptional`) is called by the wrapper, the `fuzzMethod`/`fuzzClass` oracle (replacing
`oracle.ts:1124-1144`, which fixes finding 9) and `fuzzSequence`, so the three use one checker (DEC-006/034).
**DEC-034's after-method re-check stays test-only.** The runtime invariant after a method remains "every assignment
goes through the trampoline". Construction adds the one moment the trampoline cannot see: a field nothing assigned.

Out of scope, recorded OPEN: a cross-field `@Invariant(relation)` checked at construction and after every public
method (the Eiffel model). That would change the method weave. The construction band is laid out so it can slot in (an
`invariant` band already exists).

---

## 4. Verdict and facts

- **Sites**: `ViolationSite.member = 'constructor'`, `owner` = class name. An `Observation` for construction has
  `member: 'constructor'`, `name: 'Account.constructor'`, `isStatic: true`.
- **Bands**: reuse `params` (including `signature.arity`), `requires`, `ensures` and `body`, and add **`invariant`**. That means
  `VerdictBand` (`src/Functional/contract.ts:200`) gains `'invariant'` and `DiffBand` is unchanged (the invariant is not in
  the constructor snapshot, see 5).
- **Blame**: params, signature and requires are blamed on the caller (for a `super(...)` call the caller is the subclass, and the message
  names the class whose contract refused). invariant and ensures are blamed on the callee.
- **Facts (value-free, DEC-036/121)**: the field descriptor's own identity and params, `parameterIndex: RETURN_INDEX`,
  and a new optional `field: string` on `ViolationFacts` (additive to the frozen union, DEC-035). An unestablished
  required field reports the field's first constraint refusing `undefined`, with `expectation` from `describe()`.
- **Verdict vectors (DEC-111)**: a `constructor` group in `test/vectors/verdict.json`, run on the two constructor
  paths (parameter decorators, `constructor` spec option). It covers each band's refusal, the order (params before signature
  before requires before body before invariant before ensures), the trailing `undefined`, the opt-out, and a subclass `super` call.
  `contract()`/`contract.checked` have no class form, so they are not paths here. A non-throwing construction verdict
  is held until a consumer asks for one (the walker is shared, so adding it later is additive).

---

## 5. Projections (DEC-129)

- **Snapshot / diff**: `contractSnapshot(Account, 'constructor')` returns the existing `ContractSnapshot`
  (`contractDiff.ts:140-166`): `arity` is the constructor signature, `params`, `requires`, `ensures`, and `trust` (DEC-120).
  `contractDiff` needs **no engine change**: adding a required constructor parameter is breaking through the
  existing `params`/`signature` reasoning, with a witness (an old call that omits it). A new optional parameter is compatible.
  Routing: `key === 'constructor'` with a class target reads the constructor band (today it would read `Function`,
  through `contractDiff.ts:252`). The field invariant is not in the snapshot. A field-band diff is a separate OPEN item.
- **JSON Schema**: `schemaForClass` gains an annotation keyword `constructor` (the same descriptive tuple form as
  `methods`, `schema.ts:266-287`), so the instance root stays honest.
- **Tool schema**: `toolSchemaForMethod(Account, 'constructor')` reuses the same function to give a "create Account"
  tool. It is cheap. The LLM tool boundary is on hold, so this is a projection only.
- **DTO factory (JSON to instance)**: held. Mapping named properties to positions relies on parsed names (SMELL-1).
  The robust DTO path is already a single `@Shape(Dto)` constructor parameter.
- **Docs**: `documentClass` / `generateMarkdown` render a `new Account(opening, owner, note?)` entry above the methods.
- **Fuzz**: when the constructor is contracted (or the class is wrapped and `Class.length === 0` with no constructor
  contract, which gives `new Class()`), `fuzzMethod`, `fuzzClass` and `fuzzSequence` build the start state as
  `fc.tuple(...arbitraryForParameter(ctor slots))`, filtered by the constructor `requires` (the same filter `fuzzMethod` applies),
  and construct through the wrapper. Constructor arguments join the counterexample and shrink with it.
  `subject` becomes optional and still overrides. New findings are `construction-crash` (body threw) and
  `construction-invariant-violation`. A construction refusal of generated arguments is a generator defect, and the run declines loudly.
  This reads `arbitraries.ts` without editing it (FORMAT-ARBS owns that file).

---

## 6. Receiver pre-state (object `old`): out

DEC-092 reads arguments only and leaves receiver pre-state to a later step. It is not trivially enabled. `capture(...args)` would need
`capture(self, ...args)` (an arity break for every capturing clause, or a second option), plus a deep clone of a receiver
that holds adorn accessor slots and `#private` state the clone cannot reach. Construction has no pre-state
to read. Keep it as its own DEC when a consumer asks.

---

## 7. Example outputs

Prototype output (`exp5.ts`): a throwaway subclass wrapper over adorn's **real** registry data (constructor constraints
read from the `(Class, undefined)` record) and real descriptor messages:

```
new Account(10, "ann")       : ok {"balance":10,"owner":"ann"}
new Account(-1, "ann")       : REFUSED Value Error: Account.constructor expected a number greater than or equal to 0 but received [REDACTED] instead
new Account(10, "an")        : REFUSED Value Error: Account.constructor expected a string of length greater than 3 but received [REDACTED] instead
new Account(10, "ann", "x")  : REFUSED Account.constructor: expected at most 2 arguments but received 3
new Account(10,"ann",undef)  : ok {"balance":10,"owner":"ann"}
new Lazy()                   : ok {"balance":0,"owner":"lazy"}        <- plain subclass: its own field is not checked (2.4)
instanceof / name / length   : ok [true,"Account",2]
deposit(-1) still enforced   : REFUSED Value Error: Account.deposit(amount) parameter 'amount' ...
```

Illustrative (the target shape, not run):

```
new Account(10, 'ann')  // where the body forgot `this.owner = owner`
-> Error: Invariant Error: Account.constructor did not establish field 'owner': expected a string of length ... but received [REDACTED]
   facts: {constraint:'minLength', kind:'string', params:{min:3}, field:'owner', parameterIndex:-1, trust:'assert', blame:'callee'}

contractDiff(contractSnapshot(AccountV1, 'constructor'), contractSnapshot(AccountV2, 'constructor'))
// V2 added a required 3rd parameter `@StringMinLength(1) currency: string`
-> {verdict:'breaking', positions:[{position:'params[2]', band:'params', verdict:'breaking', witness:{args:[10,'ann']}}]}

fuzzSequence({target: Account, methods: ['deposit', 'withdraw']})   // no subject
-> start state: new Account(...generated [opening, owner, note?]); counterexample prints the constructor args
```

---

## 8. Migration and breaking parts (0.5.0)

1. Every `@Contract()` class with a constructor contract or an instance field contract changes identity
   (`Account` is now the wrapper). `static #private` members break on such a class. Use `construction: 'none'` and the static factory idiom.
2. Construction that leaves a required field contract unestablished now throws (`invariant`). Fix it by assigning the field
   or marking it `@Optional()`.
3. Under `useDefineForClassFields`, field contracts on wrapped classes start being enforced (they were silently bypassed).
4. `installContracts` returns the class to use.
5. A static method named `constructor` on a `@Contract()` class is refused.
6. Additive: constructor parameter decorators (a compile error and a runtime throw today), class-level
   `@Requires`/`@Ensures`, the `constructor` spec option, `'invariant'` in `VerdictBand`, `ViolationFacts.field`.

Before building, the owner should check: grep the consumers (AiVoiceAgent-ts, job-agent, axiform) for `static #` on `@Contract()` classes and for imperative
`installContracts` calls. That was not done here (out of this lane's read scope).

---

## 9. Build plan

**Prerequisite:** TYPED-PARAMS (DEC-119/120) merges first. It rewrites `ParameterDecoratorFactory.ts`,
`ContractRegistry.ts` and `ContractInstaller.ts` (`git diff --name-only master...HEAD` in the worktree), which are the
same three files CTOR-CORE has to extend. Its `planChecks`/signature/typed-position rules are what the constructor reuses.

**Lane CTOR-CORE: DEC-126, DEC-127, DEC-128** (about 4 to 5 days)
- `src/Core/ContractRegistry.ts`: the constructor band (record and read, own-scoped), the shared constructor-parameter key,
  the wrapper-to-original map, enumeration of the wrapper.
- `src/Adapters/legacy/ParameterDecoratorFactory.ts`: `propertyKey?: MethodKey`, routing to the band, the
  constructor plan through the same `planChecks`/signature code.
- `src/Adapters/legacy/ConstructionWrapper.ts` (new): the subclass, the most-derived rule, re-arm, check order.
- `src/Adapters/legacy/ContractInstaller.ts`: `Contract()` returns the wrapper; `installContracts` returns it;
  `construction` and `constructor` options; the static `constructor` refusal.
- `src/Core/invariants.ts` (new): the shared checker. `addons/test/oracle.ts` and `sequence.ts` switch to it (finding 9).
- `src/MethodDecorators/Requires.ts`, `Ensures.ts`: accept a class target.
- `src/Markers/{Optional,Default,Describe}.ts`, `src/Sensitive/Sensitive.ts`, `src/Telemetry/Telemetry.ts`: the shared key.
- `src/Core/common.ts`: a class-aware constructor parameter-name read. `src/Core/Observation.ts`: `field?`.
  `src/Functional/contract.ts`: `'invariant'` band.
- Tests: `test/constructor-contracts.test.ts` (each rule in 2 and 3, the inheritance matrix in 2.4, decorator order,
  idempotence, `instanceof`/`name`/`length`/`design:paramtypes`, `static #private` documented as refused-by-opt-out),
  a **`target: es2022` jest project** for define semantics, and the `constructor` group in `test/vectors/verdict.json`.
- Docs: `docs/decorators.md`, `TESTING-EXTENSIONS.md` (correct 85-86; plan of record #3 un-gated), ISSUES entries
  for findings 8 and 9.

**Lane CTOR-PROJECT: DEC-129** (about 2 to 3 days; after CTOR-CORE, and after FORMAT-ARBS if it touches the fuzz entry points)
- `src/Projections/contractDiff.ts` (constructor routing), `schema.ts` (the `constructor` keyword, tool schema), `docs.ts`.
- `addons/test/oracle.ts`, `sequence.ts`: start state from the constructor contract, the new findings.
- Tests: snapshot/diff (adding a required parameter is breaking, an optional one compatible, a stored round trip), schema/docs goldens, fuzz
  without `subject` (including shrinking of constructor arguments).
- Website: drop the rough edge at `adorn-website/public/index.html:456`, add the constructor to the reference data, and keep `check`
  green.

**Overlap**: TYPED-PARAMS overlaps fully on the three core adapter/registry files, so it must merge first. FORMAT-ARBS: CTOR-PROJECT only
reads `arbitraries.ts`. NAMES-DESIGN: if it renames public spellings (`'constructor'`, `construction`, band names),
settle that before CTOR-CORE freezes them.

---

## 10. Questions for the owner

1. Approve mechanism A and the wrapping scope (constructor contract **or** instance field contract)?
2. Constructor signature strictness: only for a contracted constructor (recommended), or every wrapped constructor?
3. The opt-out name and shape: `@Contract({construction: 'none'})`?
4. The public spelling `'constructor'` (string), with a static method of that name refused, or an exported symbol?
5. Trust of the invariant and `ensures` at construction: `'assert'` (recommended; postcondition-like) or the class trust?
6. Should field contracts eventually require `@Contract()`, so that define semantics are sound for field-only classes too? (A separate DEC.)
