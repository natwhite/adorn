# Decorators & contracts

[← README](../README.md) · [Schemas & projections](schemas.md) · [Functional API](functional-api.md) · [Observability & privacy](observability.md) · [Add-ons](add-ons.md)

adorn's decorators are the *ergonomic* adapter over a reified descriptor model. This guide is the full catalog:
how enforcement installs, every constraint decorator, the pre-/postcondition bands, and the
enforcement/disclosure configuration. For the decorator-free equivalent of everything here, see the
[functional (descriptor) API](functional-api.md).

## How enforcement installs (the core trick)

A standard TypeScript parameter decorator runs once, at class-definition time, and receives only `(target,
propertyKey, parameterIndex)` — it never sees actual argument values. adorn bridges that gap by splitting the
work in two:

1. **Parameter decorators record.** `@GreaterThanEqual(1)` files its constraint against `(prototype, method,
   parameterIndex)` in a contract registry. It writes nothing to the method itself.
2. **`@Contract()` installs.** A class decorator runs *after* every member decorator, so by then the registry
   holds the whole class. It replaces each contracted method with a wrapper that, on every call, checks the
   recorded constraints against the runtime arguments before delegating.

> ### ⚠ `@Contract()` is required
>
> Parameter constraints **do nothing on their own**. A class that declares them without `@Contract()` is not
> enforced, and is invisible to every projection. Because that failure is silent, adorn emits a
> development-mode warning naming the offending class and methods (off under `NODE_ENV=production`; routable via
> `setContractDiagnosticsSink` / `setContractDiagnosticsEnabled`). `@Validate()` is a per-method alternative
> that also registers the class for projection — adorn never enforces what it would omit from a generated
> artifact. Prefer class-level `@Contract()`: it installs **outermost**, so guard-before-flow and
> postcondition-on-final-result hold by construction; the per-method form is order-sensitive.

Constraints evaluate in **declaration order** — parameters left to right, stacked decorators top to bottom. When
several arguments are invalid, the first one in the signature is the one reported.

## Why a decorator becomes five artifacts: constraints are data

The load-bearing move is that a constraint is **not an opaque closure that throws** — it is a *reified
descriptor*: an identity plus JSON-serialisable params, with the predicate **derived** from those params.
`@GreaterThanEqual(1)` is literally a thin `@`-syntax adapter over that descriptor. Derivation is what lets one
decorator project into a schema keyword, a docs line, a fuzzer generator, and the runtime check — none of which
can disagree, because they are all read from the same recorded data. The paradigm rests on this: the decorator
is the ergonomic surface; the reified descriptor underneath is why it can be more than a check.

Those descriptors are a **first-class authoring path**, exported directly (`NumberContracts.Between(1, 10)`,
`Verify.check(...)`, `contract(spec, fn)`, `toolSchemaFrom({...})`) — the decorator is sugar over them, not the
other way round. See [the functional API](functional-api.md).

## Surprising shapes

adorn can't see two things at runtime — TypeScript's own **type** and **default** — and a few TS/decorator
interactions surprise newcomers.

**The two channels adorn can't reconcile.** The artifacts adorn derives can't drift from each other, but the
descriptor still has to be authored to match:

- the parameter's **TypeScript type** — `@GreaterThan(0) x: string` compiles, and adorn then enforces `number`
  while the type says `string`; and
- any **TypeScript default** — `@Default(10) x = 20` publishes `10` to the schema but runs with `20`.

A build-time linter that cross-checks the two is a plausible future, but is not shipped.

**Shapes that surprise new consumers:**

- **A TypeScript default value is honoured.** `detect(@GreaterThanEqual(1000) timeoutMs = 30_000)` called as
  `detect()` uses the default rather than throwing — adorn treats any parameter at or after the first defaulted
  one as optional, so an omitted (or explicitly `undefined`) argument is not validated as `undefined` (a default
  is compiled into the body, which runs *after* the wrapper). The one exception is a *required* parameter placed
  **after** a defaulted one (`f(a, b = 1, c)`), a signature TS lint discourages; mark it `@Optional()` /
  `@Default()` explicitly if you must write it. `@Default(x)` is still worth reaching for — after this, its job
  is publishing the default into the generated **schema** (a TS default is invisible to projections), not
  enforcement, which a plain TS default now handles on its own.
- **Every parameter of a contracted method is typed** (DEC-119). A parameter is typed by a decorator that states
  what it holds: a constraint (`@NotEmpty()`, `@Between(0, 10)`, `@Shape(Dto)`, ...), a `CreateSimpleDecorator`
  check, or `@Defined()` (any value except `undefined`) for one adorn cannot type more precisely, such as a
  callback or a class instance. `@Optional()`, `@Default()`, `@Sensitive()`, `@Describe()`, `@Name()` and `@Telemetry`
  mark a parameter without typing it, so `@Optional() @Defined() tag?: string` is the spelling of "any value, or absent".
  This holds for a method that carries only `@Requires`, `@Ensures`, `@Returns` or `@EnabledWhen` too. Installing a
  method throws, naming the parameter, when a position between typed ones is untyped, when a marker names an
  untyped position, or when the method's own `Function.length` counts an untyped parameter. As for `contract()`
  (DEC-118), it also refuses a required parameter after an optional one (a caller can omit only trailing
  arguments), and, unless the class opts out with `extraArgs: 'allow'`, a `@Requires`/`@Ensures` relation that
  reads `Arg(i)` past the typed parameters.
- **A call may not pass more arguments than the signature declares** (DEC-115). An installed method's signature
  is its typed positions: one past the highest, inherited types included. `Function.length` never sets it, so a
  wrapping decorator (`@Validate()` over `@Time()`, or another library's `(...args)` wrapper) does not change it;
  adorn's own wrappers report the original's `length`. One thing such a wrapper does change: a typed position at
  or past the wrapped function's `length` reads as a default parameter (DEC-086), and a `(...args)` wrapper
  reports `0`, so under one every typed position accepts `undefined` (and the tool schema's `required` drops
  it, to match); the snapshot records those positions as optional. A call past the signature is refused before the body, caller-blamed,
  with the facts `{constraint: 'signature.arity', params: {max}}`; a trailing `undefined` is not counted. So an
  untyped default parameter, `detect(@GreaterThanEqual(0) page: number, timeoutMs = 30_000)`, is past the
  signature: `detect(1)` works and `detect(1, 5_000)` is refused, and installing it reports a development
  diagnostic naming `timeoutMs`. Type the parameter (with `@Default(30_000)` or `@Optional()` beside the type), or
  opt out for the class with `@Contract({extraArgs: 'allow'})` (or one method with
  `@Validate({extraArgs: 'allow'})`), which lets extra arguments through unchecked, as a method passed as a
  callback to `Array.prototype.map` needs. A method with no contract at all is not installed, and nothing is
  enforced on it.
- **`@Validate()` installs where it stands** (DEC-120). Decorators apply bottom-up, so a method decorator written
  above `@Validate()` runs after it has installed the method; a clause it records would be stated and never
  enforced, so it throws at declaration. Put `@Requires`, `@Ensures`, `@Returns` and `@EnabledWhen` below
  `@Validate()`, or use `@Contract()` on the class.
- **`@Contract()` may return a subclass** (DEC-127). When there is something to check at construction (a
  constructor contract or an instance field contract) the class name is bound to a validating subclass, so
  `Class.prototype` is the subclass's and the original is its parent. `instanceof`, `name`, `length`,
  `a.constructor === Class` and `design:paramtypes` are kept. See [Constructor contracts](#constructor-contracts).
- **A `static #private` member blocks a class decorator** (TS18036 — TypeScript's own limitation, though the
  error blames the decorator). Move the static private to module scope, or use `@Validate()` per method.
  Instance `#private` members are fine.

## Parameter constraints

Numeric: `GreaterThan` · `GreaterThanEqual` · `LessThan` · `LessThanEqual` · `Between` · `Integer` ·
`MultipleOf`. String length and pattern: `StringMinLength` · `MinLength` · `MaxLength` · `NotEmpty` ·
`Matches` · `Email` · `Url`. Any value: `Defined` (every value except `undefined`, for a parameter adorn cannot
type more precisely, DEC-119). Every predicate is **total** (a `null`/`NaN`/wrong-type argument reports a contract
violation, never a bare `TypeError`) — which matters because a fuzzer feeds it those first and a schema claims a
`type` on the strength of it.

- **Lengths count Unicode code points**, the count JSON Schema's `minLength`/`maxLength` use, so the check and
  the schema it emits agree. A surrogate pair is one character (and so is a lone surrogate); a grapheme is not
  (`'👍🏽'` is two), and nothing is normalised (a decomposed `'é'` is two). *Changed after 0.1.1:* these used to
  count UTF-16 code units (`.length`). Only strings with characters outside the Basic Multilingual Plane are
  affected: `MinLength(2)` now refuses `'😀'`, and `MaxLength(1)` now accepts it. `Matches` is your own regex
  and reads the string as its flags say.
- **`@Email` checks a stated simple shape**, not RFC 5322 and not deliverability: `local@domain` with one `@`, a
  dot-atom local part of at most 64 characters, two or more domain labels ending in a label of 2 to 63 letters,
  at most 254 characters in all, ASCII only (an internationalised domain must be in punycode). Its schema
  fragment is `{type: 'string', format: 'email'}`. *Changed after 0.1.1:* it used to accept anything shaped
  "something, an `@`, something with a dot" and emitted a `pattern`; `a@b.c`, `..@..x` and non-ASCII addresses
  are now refused.
- **`@Url(protocols?)`** asks the WHATWG URL parser and then checks the scheme (`http:`/`https:` by default).
  `@Format('url-http')` is a different, stricter written shape; see below.

- **`@OneOf([...])`** — a reified enum/membership constraint, type-agnostic. Projects to `{enum: [...]}`, the
  LLM constrained-decoding target several providers honour; strict `===` membership.
- **`@Const(value)`** — the single-literal sibling of `@OneOf`: projects to `{const: value}`.
- **`@ArrayOf(item, {minItems?, maxItems?})`** — the first **compositional** constraint: a list whose every
  element satisfies an inner descriptor, carried as serialised data. Projects to `{type:'array', items: <item
  fragment>, …}`, nests, and round-trips through JSON.
- **`@Dictionary(value)`** — an **open** map (`Record<string, V>`): arbitrary string keys, every value
  satisfying an inner descriptor. Projects to `{type:'object', additionalProperties: <value fragment>}`.
- **`@Shape(FieldClass, {extra?})`** — an **exact** DTO validated against another class's declared instance
  fields (DEC-116). It is the same descriptor as a `Fields({...})` literal over those fields: every declared
  field is required unless it is marked `@Optional()`, and an own key the class does not declare is refused
  at its path (`{x, y, z}` fails `@Shape(Point)` at `['z']`). Pass `{extra: 'allow'}` to let extra keys pass.
  It projects to `{type:'object', properties, required, additionalProperties: false}` (no
  `additionalProperties` when open), and `toolSchemaForMethod` tightens nested objects recursively, descending
  array items and dictionary values.
  - **The key set is the fields that carry a field decorator.** An undecorated field leaves no data, so it is
    not part of the shape and a value carrying it is refused. Declare every field with its type; a field with
    no further rule takes a bare type, and an optional one adds `@Optional()`:

    ```ts
    class Event {
        @Enforce.notEmpty() id!: string;
        @CreateFieldDecorator(Contracts.string.str()) createdAt!: string;
        @Optional() @CreateFieldDecorator(Contracts.string.str()) note?: string;
    }
    ```

    A subclass's shape is its base fields plus its own. A field marked `@Optional()` with no type, and a
    symbol-keyed field, throw when `Shape` reads the class.
- **`@Nullable(item)`** — a compositional combinator widening any constraint to also accept `null`, distinct
  from `@Optional`'s "may be absent". Stays *required* in a tool schema (the model must send a value or explicit
  `null`).
- **String formats** — `@Uuid` · `@DateTime` · `@Ipv4`, and `@Format(name)` as a keyed alias. Each is a
  **validating** descriptor whose predicate is at-least-as-strict as the `format` keyword it emits, so the schema
  never over-claims. `date-time` uses strict RFC-3339 with real-calendar validation, not `Date.parse`.
  - **`@DateTime` accepts a leap second only at 23:59:60 UTC**, after applying the offset, on any date (there is
    no leap-second table): `2016-12-31T18:59:60-05:00` and `2016-12-31T23:59:60.5Z` pass. *Changed after
    0.1.1:* second 60 used to pass at any time, so `2020-06-15T12:30:60Z` and `2016-12-31T23:59:60+01:00` are
    now refused.
  - **`@Ipv4` refuses an octet with a leading zero** (`010.0.0.1`), as the JSON Schema `ipv4` format does; `0`
    itself is fine. *Changed after 0.1.1:* leading zeros used to pass.
  - **`@Format(name)`** takes `uuid`, `date-time`, `ipv4`, `email` and `iso-datetime` (the same descriptors as
    `@Uuid`, `@DateTime`, `@Ipv4`, `@Email`, and `@DateTime` again), plus these named formats. Each reads the
    whole string and accepts ASCII only:

    | Name | Accepts | Schema fragment |
    | --- | --- | --- |
    | `hex` | one or more of `0-9`, `a-f`, `A-F` (no `0x`) | exact `pattern` |
    | `lowercase-hex` | one or more of `0-9`, `a-f` | exact `pattern` |
    | `digits` | one or more ASCII digits (no sign, no point) | exact `pattern` |
    | `ascii-letters` | one or more of `A-Z`, `a-z` | exact `pattern` |
    | `iso-date` | an RFC 3339 full-date `YYYY-MM-DD` that exists | `format: 'date'` |
    | `e164-phone` | `+`, a digit 1-9, then 1 to 14 more digits, no spaces | exact `pattern` |
    | `url-http` | `http://` or `https://` (lower case), a host name or IPv4 address, an optional port, an optional path/query/fragment of printable ASCII | `pattern: '^https?://'` only |

    An unknown name throws at decoration and lists the supported names.
- **Literal text, dates and durations have no parameter decorator.** `StringContracts.StartsWith` /
  `EndsWith` / `Contains` and `TimeContracts.Date` / `Timestamp` / `Duration` are descriptors (see the
  [functional API](functional-api.md#strings-lengths-literal-text-and-named-formats)). On a decorated method,
  apply one to an argument with a relation, `@Requires(R.Satisfies(R.Arg(0), TimeContracts.Timestamp()))`, which
  is enforced and documented but, like every relation, not projected into a tool schema. On a field, use
  `@CreateFieldDecorator(TimeContracts.Timestamp())`. With `contract()` or `toolSchemaFrom` they go in `params`
  like any descriptor, and do appear in the schema.

> `@Positive()` / `@Negative()` / `@NonNegative()` / `@NonPositive()` were **removed** — a name can't carry a
> boundary. Write the boundary you mean: `@GreaterThan(0)`, `@LessThan(0)`, etc.

## Constructor contracts

A constructor is contracted the way a method is (DEC-127, DEC-128), and `@Contract()` installs it:

```ts
@Contract()
@Requires(R.LessThanEqual(R.Arg(0), R.Value(1_000_000)))     // construction precondition
@Ensures(R.Equal(R.Result('balance'), R.Arg(0)))             // construction postcondition; Result() is the instance
class Account {
    @Enforce.greaterThanEqual(0) balance!: number;            // the class invariant (DEC-021)
    @Enforce.minLength(3) owner!: string;
    @Optional() @Enforce.minLength(1) note?: string;          // may stay unestablished

    constructor(
        @GreaterThanEqual(0) opening: number,
        @StringMinLength(3) owner: string,
        @Optional() @StringMinLength(1) note?: string,
    ) {
        this.balance = opening;
        this.owner = owner;
        if (note !== undefined) this.note = note;
    }
}
```

- **What `new` checks, in order:** the parameter checks and the signature, then the class's `@Requires` (both
  under the class's trust, blaming the caller; for a `super(...)` call, the subclass); the constructor itself; the
  **field invariant** (every effective instance field contract: a required field must be established, an
  `@Optional()` one may stay `undefined`), then the class's `@Ensures` (both `'assert'`, blaming the callee). A
  refusal names `Account.constructor`; an invariant refusal reads `Invariant Error: Account.constructor did not
  establish field 'owner': ...` and its facts carry `field` (DEC-129).
- **The same rules as a method** (DEC-115, DEC-119): every parameter of a contracted constructor is typed, a
  required parameter may not follow an optional one, extra arguments are refused unless
  `@Contract({extraArgs: 'allow'})`, and a relation that reads an argument past the signature is refused. Markers
  (`@Optional`, `@Name`, `@Describe`, `@Sensitive`, `@Telemetry`, `@Default`) work on constructor parameters.
- **A constructor with no contract imposes no signature.** A class wrapped only for its field contracts (a
  DI-style service, say) takes whatever its constructor takes; only the invariant is checked at construction.
- **The data form:** `@Contract({construction: {params: [...], requires: [...], ensures: [...]}})` states the same
  contract as a `ContractSpec` (DEC-118 slot rules), with no decorators. Both forms on one class are refused.
- **Order:** a class decorator runs bottom-up, so `@Requires`/`@Ensures` on the class go **below** `@Contract()`;
  one written above it would run after the install, and is refused.
- **Inheritance:** a constructor contract is not inherited (a subclass constructor is a new signature). The base
  class's contract still checks the arguments its constructor receives through `super(...)`. The invariant is
  checked once, at the end of the most-derived contracted constructor, over every field on the chain. Under a plain
  (uncontracted) subclass the base class's check runs as `super(...)` returns, before the subclass's constructor, so
  it refuses an established base field holding an invalid value but not one still `undefined`: the subclass may
  assign it after `super()`, through the field's accessor, which checks the value (DEC-137). A plain subclass's own
  fields, and a base field it never assigns, are checked at construction only with `@Contract()` on the subclass.
- **Statics built in the class body are not checked** (DEC-137). A static initialiser or `static {}` block runs
  before `@Contract()` replaces the class binding, so `static DEFAULT = new Account(-5)` constructs the class as
  written. adorn reports it as development diagnostic `ADN0510` (an instance of the class held by a static, directly
  or in an array); construct it after the class declaration, or lazily in a static getter.
- **A constructor that returns another object** (`return {...}`) gets the class's field rules on that object: the
  accessors are put on it and the invariant reads it (DEC-137).
- **Opting out:** `@Contract({construction: 'none'})` keeps the class as written (no subclass, nothing checked at
  `new`), for a framework that keys on class identity. It is refused when the constructor is contracted; validate
  construction with a `static of(...)` decorated with `@Validate()` instead.
- **Projections** (DEC-130): `contractSnapshot(Class, 'constructor')` (so `contractDiff` reports a new required
  constructor parameter as breaking), the `constructor` annotation of `schemaForClass`,
  `toolSchemaForMethod(Class, 'constructor')`, the `new Class(...)` entry of the documents, and the fuzzers'
  start state when no `subject` is given ([Add-ons](add-ons.md)). A static method named `constructor` is refused on
  a `@Contract()` class: it would share that spelling.

## Field constraints

`Enforce` installs an accessor that validates on assignment (`Enforce.greaterThan(0)`);
`CreateFieldDecorator(descriptor)` builds a field decorator over any descriptor; `installFieldContracts(ctor)` is
the imperative installer. Field constraints are **inherited**: a subclass's field is checked against the union of
every declaration on its prototype chain, and may only *strengthen*, never weaken.

**Class fields and `useDefineForClassFields`** (DEC-129). Under define semantics (TypeScript's default from
`target: ES2022`, and native class fields) a field declaration defines an own data property on each new instance,
which shadows adorn's accessor, so assignments would skip the field contract. A `@Contract()` class is covered:
its construction wrapper puts the accessor back at the end of construction, checking the value the field holds,
and checks the invariant. A class with field contracts and no `@Contract()` stays bypassed under define semantics;
adorn reports it as development diagnostic `ADN0509`. Put `@Contract()` on it, or compile with
`useDefineForClassFields: false`.

## Markers (record-only)

- **`@Optional` / `@Default(value)`** — enforcement-aware. `@Optional` makes an *absent* (`undefined`) argument
  satisfy the position (dropped from the tool schema's `required`); `@Default` annotates a JSON default and
  implies `@Optional`. Inheritance is **required-wins**. `@Optional()` also goes on a class field (DEC-116):
  the field's accessor then accepts `undefined`, and a `@Shape` of the class lets the key be absent. The field
  still needs a field constraint that states its type.
- **`@Describe('…')` / `@Tool('…')`** — pure annotation. `@Describe` is the sole source of a property's
  `description`; `@Tool` is the method/tool description. Both flow into docs.
- **`@Name('location')`** — the parameter's declared name (DEC-123): the name callers and projections use. It
  keys the tool schema (`toolSchemaForMethod` refuses a projected parameter without one, DEC-124), the contract
  snapshot (renaming one is a breaking change in `contractDiff`, DEC-125) and the OpenTelemetry attribute
  `adorn.param.<name>`, and labels violation messages, facts and documents. Without it a parameter is labelled by the
  name its source gives, which a minifier renames, and keys nothing. A name matches `/^[A-Za-z_][A-Za-z0-9_]*$/`, is at
  most 64 characters, is not `__proto__`, and is used once per signature; on an override the nearest declaration
  wins. `@Name` does not type a parameter. Read a position's name with `parameterNameOf` (`adorn/introspection`),
  which says whether it is `'declared'` or `'parsed'`.

## Contracts, pre- and postconditions

`Contract()` (class) / `Validate()` (method) install enforcement and register for projection.

- **`@Ensures((result, ...args) => boolean, description?)`** — a **closure** postcondition: fully general, but
  enforced-but-unprojectable (a closure carries no identity). An options form
  **`@Ensures({predicate, capture?, description?, id?})`** adds pre-state: `capture(...args)` runs at call entry
  and its deep-cloned, frozen result is passed to the predicate as `old` (`(result, old, ...args)`), so a body
  that mutates an argument can't mask its own violation. The same `capture` form is available on `contract()` /
  `contract.checked`'s `ensures`. `@Ensures` also takes a **relation** in place of the closure (see
  [Relational clauses](#relational-clauses)), which is enforced the same way and also documented.
- **`@Returns(<descriptor>)`** — a **reified** postcondition: checked by the same predicate machinery
  preconditions use *and* emitted into docs and schema. Coexists with `@Ensures`.
- **`@Requires((...args) => boolean, description?)`** — the input-side twin: a **closure** cross-parameter
  precondition (`start < end`) checked before the call, blaming the caller. Like `@Ensures`,
  enforced-but-unprojectable as a closure, and like `@Ensures` it also takes a relation.
- **`@EnabledWhen((self, ...args) => boolean, description?)`** — a **state-reading** precondition: the
  receiver-aware sibling of `@Requires`, for "`withdraw` is enabled only while `balance >= amount`".
  Caller-blamed ("not enabled in this state"), never projected into a schema (no argument choice satisfies it),
  and the hook [`fuzzSequence`](add-ons.md) uses to skip calls that are legitimately not enabled yet.

All four stack on one signature — parameter constraints, a cross-parameter precondition, and both postcondition
bands:

```ts
import {Contract, Requires, Returns, Ensures, GreaterThanEqual, NumberContracts} from 'adorn';

@Contract()
class Bank {
    @Requires((amount: number, balance: number) => amount <= balance, 'cannot overdraw')
    @Returns(NumberContracts.GreaterThanEqual(0))   // reified postcondition: the new balance is never negative
    @Ensures(                                        // closure postcondition (`result` is typed `unknown`, so narrow it)
        (result: unknown, amount: number, balance: number) => (result as number) === balance - amount,
        'balance drops by exactly the amount',
    )
    withdraw(@GreaterThanEqual(1) amount: number, @GreaterThanEqual(0) balance: number): number {
        return balance - amount;
    }
}

const bank = new Bank();
bank.withdraw(30, 100);    // → 70
bank.withdraw(150, 100);   // throws @Requires — the CALLER overdrew (checked before the body runs)
bank.withdraw(0, 100);     // throws @GreaterThanEqual(1) on `amount` (a parameter constraint)
// A body that returned a negative balance would throw @Returns — blaming the CALLEE, on the settled result.
```

`@Requires` runs before the call (caller-blamed); `@Returns` / `@Ensures` run on the settled result
(callee-blamed). In this example only `@Returns` is reified, so only it projects into the generated docs and
schema (as the return type); the two closures are enforced but invisible to every projection. Runnable as
[`examples/05-pre-post-conditions.ts`](../examples/05-pre-post-conditions.ts), which also shows `@Returns`
catching a buggy return value.

### Relational clauses

A closure can relate arguments to each other or the result to the inputs, but it cannot say what it checks. A
**relation** is the same clause written as a descriptor: `@Requires` checks it against `{args}` before the call,
and `@Ensures` checks it against `{result, args, old?}` after it. It is enforced exactly like a closure (same
band, same order, same blame), and because it is data it also shows up in messages, violation facts, and
generated docs.

```ts
import {Contract, Defined, Requires, Ensures, RelationContracts as R} from 'adorn';

interface Account {
    balance: number;
}

@Contract()
class Ledger {
    @Requires(R.GreaterThan(R.Arg(1), 0))
    @Requires(R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')), 'cannot overdraw')
    @Ensures({
        relation: R.LessThan(R.Result(), R.Old('balance')),
        capture: (account: Account) => ({balance: account.balance}),
        description: 'the balance went down',
    })
    // Every parameter is typed (DEC-119); the relations state what the types alone cannot.
    withdraw(@Defined() account: Account, @Defined() amount: number): number {
        account.balance -= amount;
        return account.balance;
    }
}

const ledger = new Ledger();
ledger.withdraw({balance: 100}, 30);    // → 70
ledger.withdraw({balance: 100}, 150);   // throws: Ledger.withdraw did not satisfy the precondition "cannot overdraw"
ledger.withdraw({balance: 100}, 0);     // throws: Ledger.withdraw did not satisfy the precondition "args[1] > 0"
```

The vocabulary is `RelationContracts`, also reachable as `Contracts.relation` with lowercase names
(`Contracts.relation.lessThan(Contracts.relation.arg(0), Contracts.relation.arg(1))`).

**Operands** say where a value comes from:

- `Arg(i, ...path)` — argument `i`, or a path into it: `Arg(0, 'balance')` reads `args[0].balance`.
- `Result(...path)` — the return value (the settled value for an async method). Postconditions only.
- `Old(...path)` — what the clause's `capture` returned at call entry. Postconditions with a `capture` only.
- `Value(json)` — a literal object or array. A primitive (`0`, `'strict'`, `null`) can be passed as is.

**Clauses** combine them:

- `Equal`, `NotEqual`, `LessThan`, `LessThanEqual`, `GreaterThan`, `GreaterThanEqual` compare two operands.
- `Satisfies(operand, descriptor)` applies any single-value descriptor to one operand:
  `Satisfies(Result('id'), StringContracts.Uuid())`.
- `All(...)`, `Any(...)`, `Not(clause)`, `Implies(if, then)` are the boolean connectives. `Implies` holds
  vacuously when its condition is false, which is how a conditional rule is written:
  `Implies(Equal(Arg(1), 'strict'), Satisfies(Result(), NumberContracts.Integer()))`.

**Semantics.** Every clause is true or false; none is undefined.

- A path reads own properties only, and a path that does not exist reads `undefined` (so two missing paths are
  `Equal`). A class getter is not an own property, so `Result('total')` on an instance whose `total` is a getter
  reads `undefined`; return a plain object, or compare in a closure.
- `Equal` is structural: primitives by `===` (so `NaN` equals nothing), arrays element by element, plain
  objects (prototype `Object.prototype` or `null`) key by key over the same own enumerable keys on both sides. A
  `Date` compares by its time, so an invalid date equals nothing. Any other object (a `Map`, a `Set`, a class
  instance) compares by identity. A cyclic value is compared safely. `NotEqual` is exactly `Not(Equal)`.
- The orderings hold only between two numbers (neither `NaN`) or two strings (JavaScript's own string order).
  Any other pair, a missing value included, satisfies no ordering. So `Not(LessThan(a, b))` is **not** the same
  as `GreaterThanEqual(a, b)`: for `1` and `'2'` the first is true and the second is false.
- A clause that throws fails, as every pre/postcondition predicate does.

**Dates and times.** Because the orderings compare strings by code units, they get time values wrong:
`2026-11-24T13:00:00+02:00` is an hour *before* `2026-11-24T12:00:00Z` but sorts after it, and `'PT90M' <
'PT2H'` is false. `TimeContracts.LessThan('timestamp', a, b)` and its siblings read both operands as dates,
timestamps or durations and compare the instants or lengths. Pass one as `{relation: d}`, or inside `R.All`:

```ts
import {Contract, NotEmpty, Requires, Ensures, RelationContracts as R, TimeContracts as T} from 'adorn';

@Contract()
class Calendar {
    @Requires(R.Satisfies(R.Arg(0), T.Timestamp()))
    @Requires(R.Satisfies(R.Arg(1), T.Duration({min: 'PT15M', max: 'PT8H'})))
    @Ensures({relation: T.GreaterThan('timestamp', R.Result(), R.Arg(0)), description: 'ends after it starts'})
    endOf(@NotEmpty() start: string, @NotEmpty() length: string): string {
        const at = T.parseTimestamp(start);
        const len = T.parseDuration(length);
        if (!at.ok || !len.ok) throw new Error('checked by the preconditions');
        return new Date(at.ms + len.ms).toISOString();
    }
}

const calendar = new Calendar();
calendar.endOf('2026-11-24T09:00:00+01:00', 'PT90M');   // → '2026-11-24T09:30:00.000Z'
calendar.endOf('2026-11-24T09:00:00', 'PT90M');
// throws: Calendar.endOf did not satisfy the precondition "args[0] is an RFC 3339 timestamp"
calendar.endOf('2026-11-24T09:00:00Z', 'PT5M');
// throws: ... "args[1] is an ISO 8601 duration (weeks, or days, hours, minutes and seconds) at least PT15M and at most PT8H"
```

The time kinds, their bounds, and the comparison semantics are described under
[Dates, timestamps and durations](functional-api.md#dates-timestamps-and-durations).

**Pre-state.** Without a `capture`, a postcondition reads the arguments as they are *after* the call. In the
example, `withdraw` mutates `account`, so `LessThan(Result(), Arg(0, 'balance'))` would compare the new balance
with itself and fail on a correct body. `capture` snapshots what the clause needs at call entry (deep-cloned and
frozen) and `Old(...)` reads that snapshot. A relation that reads `Old(...)` without a `capture`, or reads
`Result(...)` in a precondition, is refused where it is declared:

```text
@Ensures: the clause reads Old(...), so it needs a `capture` to say what to snapshot at call entry (DEC-092)
```

**What a relation gives you over a closure.**

- The message names the clause: `did not satisfy the precondition "args[1] > 0"`, or your `description` when
  you give one.
- Violation facts carry the relation's `constraint`, `params`, and `expectation` instead of `_OTHER`, so the
  violation event's `error.type` is `adorn.relation.compare` rather than an anonymous failure.
- The docs projection lists it. `renderMarkdown([documentClass(Ledger)])` (from `adorn/schema`) renders the
  example as:

  ```text
  ### Ledger.withdraw()

  **Requires**

  - args[1] > 0
  - cannot overdraw

  **Ensures**

  - the balance went down
  ```

  A method whose only contracts are relations is still documented, and is flagged **Not enforced** if its class
  has no `@Contract()`.
- It round-trips through `toJSON()` / `constraintFromJSON` like any descriptor.

A relation is not projected into a JSON Schema: schema keywords cannot express a relation between properties.

**Your own rule language.** Any descriptor over the bindings works as a clause, not only the built-in vocabulary.
Define one with `defineConstraint` (kind `'generic'`) whose predicate reads the bindings (`RequiresBindings` /
`EnsuresBindings` are exported types) and pass it as `{relation: d}`: `@Requires({relation: d})`,
`@Ensures({relation: d})`, or the same entry in `contract()`. A single-value descriptor of kind `'number'` or
`'string'` is refused there, because the bindings record is never one; use `R.Satisfies(R.Arg(i), d)` or `@Returns`. Only a built-in relation clause (`RelationContracts`, or a `TimeContracts` comparison) may be passed bare. Any other bare descriptor keeps its
earlier meaning: `@Ensures(NumberContracts.GreaterThan(0))` checks the return value, and `@Requires` refuses it. See the
[functional API](functional-api.md#relational-clauses-as-values) for an example.

**Not built: arithmetic.** There is no `result == args[0] * 2`; that needs a stated overflow and rounding model.
Write it as a closure, or as your own descriptor over the bindings.

`evaluatePostconditions` / `evaluatePreconditions` are exported (from [`adorn/introspection`](schemas.md#registry-introspection)) because they are the *same* oracles the runtime wrapper
runs — a fuzzer checking them checks exactly what enforcement enforces, with no drift.

## Method decorators

`Log()` logs each call (safe-by-default redaction — see [Observability & privacy](observability.md)). `Time()`
measures duration, including async and Observable-like returns (`setTimingSink(fn)` routes it). `Observe()` opens
an observation span over the observation seam carrying a declared `SpanKind`.

`@Effects([...])` declares a method's effect capabilities — the frame rule (DEC-139), enforced per call through a
`capabilities({...})` bag passed as a direct argument; see [the frame rule](add-ons.md#adorneffects--the-frame-rule).

`@Sensitive` / `@Telemetry` and the safe-by-default redaction runtime are covered in
[Observability & privacy](observability.md).

## Enable decorators

Decorator **syntax** needs exactly one TypeScript flag, `experimentalDecorators`:

```jsonc
// tsconfig.json
{ "compilerOptions": { "experimentalDecorators": true } }
```

That is the whole requirement. Enforcement, every projection, and the tool schemas read the **reified
descriptor** — not reflected type metadata — so none of them depend on `emitDecoratorMetadata` or on
`reflect-metadata`. The second flag is **optional and purely cosmetic**: `emitDecoratorMetadata: true` *together
with* an imported `Reflect.metadata` implementation (`reflect-metadata`) fills the inferred **`Type` column** in
generated docs from `design:paramtypes`, and nothing else — with either absent, adorn feature-detects that and
simply omits the column. Node.js 20.19+ is supported (CI runs on 20.19 / 22 / 24).

> **Toolchains.** Because only decorator *syntax* is required, any `experimentalDecorators`-capable compiler
> works — `tsc`, ts-jest, ts-node, SWC, esbuild, Vite, Bun. The optional `Type`-column metadata is the one place
> they differ: `tsc` / ts-jest / ts-node and **SWC** (`jsc.transform.legacyDecorator` + `decoratorMetadata`)
> emit it; **esbuild** (and Vite, which transpiles with it) and **Bun** do not. Since adorn never needs that
> metadata to run, the choice affects only whether generated docs can show an inferred `Type` column — never
> whether a contract is enforced or a schema is produced.

The descriptor API ([functional-api.md](functional-api.md)) needs none of this — just the import.

## Enforcement and disclosure configuration

Each contract is classified by **trust**: `guard` (default) validates untrusted input and survives production
(only `disableGuardEnforcement({confirm, reason})` strips it); `assert` is an internal self-check, stripped in
production. `setEnforcementMode` · `setAssertEnforcement` · `setDefaultTrust` · `enableGuardEnforcement` ·
`disableGuardEnforcement` tune the gate; `setViolationPolicy('throw' | 'warn' | handler)` routes what happens on
a violation (`'warn'` proceeds into the method, which is what makes staging a new contract over live traffic
possible); `setObservationVerbosity`, `setValueDisclosure` / `getValueDisclosure`, and
`setContractDiagnosticsEnabled` / `setContractDiagnosticsSink` / `flushContractDiagnostics` round it out.

> **This family is process-level, set-once-at-startup configuration** — not per-request state. Set at boot, it is
> safe under concurrency; mutating it per request in a shared process would change other in-flight calls, so
> don't. If you need *divergent policy per concurrent context* (one request `throw`, another `warn`), that is not
> expressible today — a known limitation. The data-first core you'll reach for most — the constraint decorators,
> the `*Contracts` descriptors, and `Verify.check` — is pure and carries no ambient state, so it is
> concurrency-safe regardless.

## Development diagnostics

A development diagnostic is a warning, never a refusal: it is off under `NODE_ENV=production` and with
`setContractDiagnosticsEnabled(false)`, and it reaches the sink with a stable code as data
(`setContractDiagnosticsSink((message, {code}) => ...)`, DEC-131). The `adorn/eslint` rules share the catalogue
([Add-ons](add-ons.md#adorneslint--build-time-contract-lint)).

| Code | Reported when |
| --- | --- |
| `ADN0001` | a parameter of a contracted method has no type: an untyped defaulted or rest parameter past the signature |
| `ADN0002` | a constraint stack no value can satisfy (a container stacked with a primitive enum or const), on the installer and on `toolSchemaFrom` |
| `ADN0502` | a `contract()` required slot that a defaulted parameter's default can never reach |
| `ADN0503` | parameter constraints or clauses on a class no `@Contract()` or `@Validate()` installs |
| `ADN0507` | a `@Telemetry` opt-in on a value `@Sensitive` vetoes (the value stays redacted) |
| `ADN0508` | a parameter decorator on a rest parameter, which types only the first argument it collects |
| `ADN0509` | a contracted class field defined with [[Define]] semantics on a class no construction wrapper covers |
| `ADN0510` | a static of a `@Contract()` class holds an instance the class body constructed before the wrapper existed |
## Known limitations

- **A name read from source is a label, never a key** (DEC-123). Without `@Name`, a parameter is labelled by the name
  `Function.prototype.toString()` gives, which a minifier renames (`message` to `s`, differently per build), so
  messages and documents say `s`. Nothing that a reader depends on keys on such a name: `toolSchemaForMethod`
  refuses a parameter without `@Name`, the snapshot records only declared names, and the OTel attribute falls back
  to the parameter index. A parameter list the parse cannot vouch for (a destructured parameter) labels nothing,
  so messages read `arg{i}`. Declare `@Name` on every parameter of a tool method and every disclosed parameter.
- **Closures can't be projected.** `@Ensures` / `@Requires` are enforced but invisible to docs, schema, and
  fuzzing (a `@Requires`-only method emits an empty tool schema). `@Ensures` types its `result` as `unknown`, so
  under `strict` the author must annotate.
- **The construction wrapper and class identity** (DEC-127). A class `@Contract()` wraps is a subclass of the class
  as written: the prototype one level down is the original's, a static assigned through the class name lands on
  the subclass, and a `static #private` member cannot be read through it (TypeScript refuses that combination
  anyway, TS18036). `@Contract({construction: 'none'})` keeps the class as written.
- **Field contracts without `@Contract()` under define semantics** are not checked (DEC-129, `ADN0509`); see
  [Field constraints](#field-constraints). This includes a plain subclass that redeclares or initialises a contracted
  base field (`name = 'square'`): its own definition shadows the accessor again. Put `@Contract()` on the subclass.
- **An instance a static initialiser constructs** is not checked (DEC-137, `ADN0510`); see
  [Constructor contracts](#constructor-contracts).
- **The `@Sensitive` primitive-parameter gap is permanent.** `transfer(ssn: string)` must be marked on the
  parameter; JavaScript's value semantics destroy the link to a `@Sensitive` field. A method *return* likewise
  can't be directly `@Sensitive`; `@Telemetry.result()` gives the opt-in half, the veto half needs class-level
  `@Sensitive`. See [Observability & privacy](observability.md).
