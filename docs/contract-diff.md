# Contract diff: is a change breaking?

A contract says what a function accepts and what it promises. Between two releases either can change, and only
some changes break callers: accepting less (a narrowed input) or promising less (a widened output). `contractDiff`
compares two versions of a contract and answers, position by position, whether the change is **compatible**,
**breaking** (with a witness: a call that shows it), or **unknown** (with the reason it could not tell).

```ts
import {contractDiff, contractSnapshot, fragmentImplies} from 'adorn/introspection';
```

All three live on `adorn/introspection`: they compare contracts as data, next to `normalise` / `sameNormalForm`,
which they use.

## A semver check in CI

Store a snapshot of each public contract when you release, and diff the next release against it.

```ts
import {contract, NumberContracts as N, ObjectContracts as O, StringContracts as S} from 'adorn';
import {contractDiff, contractSnapshot} from 'adorn/introspection';
import {readFileSync, writeFileSync} from 'node:fs';

// Release 1.4.0 shipped this contract.
const createInvoiceV1 = contract(
    {
        params: [O.Fields({sku: S.NotEmpty(), quantity: [N.Integer(), N.Between(1, 100)]}), S.MaxLength(200)],
        returns: O.Fields({id: S.Uuid(), total: N.GreaterThanEqual(0)}),
    },
    (line: {sku: string; quantity: number}, note: string) => ({id: newId(), total: price(line), note}),
);
// At release time: keep the snapshot with the release (it is plain JSON).
writeFileSync('contracts/createInvoice.json', JSON.stringify(contractSnapshot(createInvoiceV1)));

// The 1.5.0 candidate: a lower quantity cap, a longer note, and a total that may now be negative.
const createInvoice = contract(
    {
        params: [O.Fields({sku: S.NotEmpty(), quantity: [N.Integer(), N.Between(1, 50)]}), S.MaxLength(500)],
        returns: O.Fields({id: S.Uuid(), total: N.Finite(), currency: S.Str()}),
    },
    (line: {sku: string; quantity: number}, note: string) => ({id: newId(), total: price(line), currency: 'EUR', note}),
);

// In CI: diff the stored release against the current code.
const diff = contractDiff(JSON.parse(readFileSync('contracts/createInvoice.json', 'utf8')), createInvoice);
if (diff.verdict === 'breaking') process.exitCode = 1;
```

`diff` for this change (abridged):

```json
{
  "verdict": "breaking",
  "positions": [
    {
      "position": "params[0]", "verdict": "breaking", "direction": "narrowed-input",
      "witness": {"args": [{"sku": "a", "quantity": 100}, ""]}
    },
    {"position": "params[1]", "verdict": "compatible"},
    {
      "position": "returns", "verdict": "breaking", "direction": "widened-output",
      "witness": {
        "result": {"id": "00000000-0000-4000-8000-000000000000", "total": 0, "currency": ""},
        "args": [{"sku": "a", "quantity": 1}, ""]
      }
    }
  ]
}
```

Raising the note limit from 200 to 500 is compatible (it accepts more). Lowering the quantity cap is breaking: an
old caller may send `quantity: 100`. The result is breaking twice over, and the witness shows the first: a
`Fields` is exact by default, so 1.4.0 promised a result with no key besides `id` and `total`, and a `currency` key
breaks that promise. Letting `total` go negative breaks it too: an old caller relied on `total >= 0`. Had 1.4.0
declared its result open (`O.Fields({...}, {extra: 'allow'})`), adding `currency` would be compatible and the
witness would be `total: -1`. A witness is synthetic: adorn built it from
the params and ran it through the real checks of both versions before reporting it.

## What a position is, and when it breaks

- **Input positions** are the new version's: each parameter (`params[i]`), its signature (`signature`, when it
  refuses extra arguments; see below) and each `requires` clause (`requires[j]`). Each is checked against
  everything the old version's input contract says (all of its parameters, its signature and its clauses). It is
  breaking when it refuses a call the old version accepts: `narrowed-input`, and the witness is `{args}`.
- **Output positions** are the old version's: `returns` and each `ensures` clause (`ensures[j]`). Each is checked
  against everything the new version guarantees, for calls both versions accept. It is breaking when the new
  version allows a result the old one ruled out: `widened-output`, and the witness is `{result, args}`.
- **The verdict** is `breaking` if any position is, otherwise `unknown` if any position is, otherwise
  `compatible`. A `compatible` verdict means every position was proved.

Moving a rule between a parameter and a clause is not a change: `params: [N.Between(0, 10)]` and
`params: [N.Finite()], requires: [R.Satisfies(R.Arg(0), N.Between(0, 10))]` diff as compatible both ways.

## Names: what a named caller passes

A snapshot records each position's DECLARED name, `params[i].name` (DEC-125): a `contract()` slot's `name`, or a
decorated parameter's `@Name` as installed. A name read from source text is never recorded (a minifier renames it),
so the band compares only names the contract states. A rename does not change which positional call is accepted,
but a named caller (a model sending tool arguments keyed by name) breaks:

- **`name[i]`** is present wherever either version declares a name. The old name kept, or a name added where there
  was none, is `compatible`. The old name renamed or dropped is `breaking`, `direction: 'renamed-input'`, with the
  witness `{name: {before: 'location', after: 'city'}}` (`after: null` when the new version declares none).
- A reorder that keeps the names reads as two renames: a conservative `breaking`, never a false `compatible`.
- **`{calls: 'positional'}`** says every caller passes arguments by position: a changed name is then `compatible`, with
  the reason `'positional callers'`. The default is `{calls: 'named'}`.

```ts
import {Contracts as C} from 'adorn';
import {contractDiff} from 'adorn/introspection';

const v1 = {params: [{descriptor: C.string.notEmpty(), name: 'location'}]};
const v2 = {params: [{descriptor: C.string.notEmpty(), name: 'city'}]};
contractDiff(v1, v2).verdict; // 'breaking' (name[0]: location -> city)
contractDiff(v1, v2, {calls: 'positional'}).verdict; // 'compatible'
```

A stored snapshot's `name` is checked like a declared one: a name that is not one, or one used twice, is refused.

## The signature: what an old caller passes

A contract's signature is its typed parameter list (DEC-115): `params` for `contract()` and a `ContractSpec`, and
for a decorated method its typed positions, every one of which carries a type (DEC-119), never `Function.length`.
Enforcement refuses a call that passes more arguments than the signature declares (a trailing `undefined` is not
counted), unless the contract opted out with `extraArgs: 'allow'`. A snapshot records both: `arity` (the signature's
length) and `extraArgs` (`'refuse'`, `'allow'`, or `'unknown'` for a decorated method that was never installed, which
enforces nothing).

So what an old caller passes is what the old version's enforcement let through, and the diff never reads a
function's source:

- **Past the old signature, under the default**, a position is absent (`undefined`) in every call the old version
  accepted. A new parameter that refuses `undefined` is breaking, and a new optional one (`@Optional()`, a
  `@Default`, a `{descriptor, optional: true}` slot, or a descriptor that accepts `undefined`) is compatible. This
  holds whatever the old contract's clauses read. `contract()` now refuses a clause reading past its exact
  signature at declaration (DEC-118), but a stored snapshot may still hold one: an exact old version whose clause
  reads `Arg(1)` on one parameter accepted no call at all (a second
  argument is refused, and without one the clause fails), so nothing a new version does at position 1 breaks an old
  caller.
- **Past the old signature, when the old version opted out**, a position may hold any value, so a new check there is
  breaking with a witness or `unknown`.
- **A decorated method that was never installed** (`extraArgs: 'unknown'`, an override of an installed method that was
  not installed itself included) enforces nothing (DEC-120): as the old version it accepted every call and guaranteed
  nothing, and as the new version it refuses nothing and guarantees nothing.
- **The new signature is an input position**, `signature`, when the new version refuses extra arguments. It breaks
  when an old caller may pass an argument past it: dropping a parameter from `(a, b)` to `(a)` is breaking, with a
  two-argument witness, and so is an old version that allowed extra arguments against a new one that refuses them.
  A new version that opts out accepts the old calls, and then the output positions are read over them: if the old
  version guaranteed `returns >= 0` and the new one drops the second parameter and that guarantee, the old call
  `(-1, 2)` reaches the new body, and the diff is `breaking` with a call both versions accept.

A parameter with a default, or a rest parameter, is past `Function.length`. In a `contract()` spec it is in the
signature only if `params` gives it a slot; on a decorated method only if a parameter decorator types it (a
constraint, or `@Defined()`, with `@Optional()` or `@Default(value)` beside it as needed). Otherwise a call that
passes it is refused, and the old version's snapshot says so: its `arity` is the shorter signature, and the diff
reads the default as never passed. Declaring `contract()` with a function whose `length` exceeds `params` throws at
declaration, and installing a method whose parameter list (as its source names it) runs past the signature, with an
untyped defaulted parameter or an untyped rest parameter, reports a development diagnostic naming it.

## Trust, and what is outside the diff

The other positions compare what each version checks when its checks run. A decorated method's snapshot also
records when they run: `trust: {input, output}` (DEC-120), where `input` covers the parameter checks, the
signature, `requires` and `@EnabledWhen`, and `output` covers `returns` and `ensures` (always `'assert'` on a
decorated method). An `'assert'` check is stripped in production; a `contract()` function has no trust and runs its
checks in every mode. So:

- **`trust.input`**: the old version's input checks were `'assert'` and the new version's are not. In production an
  old caller was refused nothing, so any call the new version refuses breaks one: `breaking`, with such a call as the
  witness, or `unknown`.
- **`trust.output`**: the new version's output checks are `'assert'` and the old version's were not (an old
  `contract()` function). In production nothing checks the new result: `breaking`, with a result the old checks
  refuse for a call both accept, or `unknown`.

Process configuration is outside every snapshot and so outside the diff: `disableGuardEnforcement()` stops
`'guard'` checks, and the `'warn'` violation policy (or a handler that returns) lets every violation through. Each
applies to both versions alike in one process, so a diff answers for the configuration that enforces.

## Where a snapshot comes from

```ts
import {Contract, GreaterThanEqual, Optional, NotEmpty} from 'adorn';
import {contractSnapshot} from 'adorn/introspection';

@Contract()
class Billing {
    charge(@GreaterThanEqual(0) cents: number, @Optional() @NotEmpty() memo?: string) {
        return cents;
    }
}

const fromMethod = contractSnapshot(Billing.prototype, 'charge'); // a decorated method, as in force
```

- `contractSnapshot(fn)` reads a function built by `contract()`; `contractSnapshot(spec)` reads a `ContractSpec`
  exactly as `contract()` would.
- `contractSnapshot(Class.prototype, 'method')` reads a decorated method as it was installed (DEC-120), inherited
  clauses included (pass the class itself for a static method): the installer records the stacks, the positions it
  skips for `undefined`, the clauses and guards, the signature and the trust it built the wrapper from, and the
  snapshot is read from that record, so it states what is enforced. A clause recorded after installation (a
  decorator written above `@Validate()`) throws at declaration. Install the class with `@Contract()` first: before
  that the snapshot is read from the registry, says `extraArgs: 'unknown'` and `optional: 'unknown'`, and the diff
  reads it as enforcing nothing.
- `contractSnapshot(json)` checks and returns a stored snapshot. `contractDiff` takes any of these on either side,
  so you can diff a stored release against a live function directly.

### Constructor snapshots, and the members a snapshot may carry

`contractSnapshot(Class, 'constructor')` reads the constructor contract (DEC-130), and its snapshot carries
`kind: 'constructor'` (DEC-136). A function, spec or method snapshot has no `kind`. `contractDiff` diffs two
constructor snapshots like any other pair, and refuses a constructor against a function or method with a
`TypeError`: `new` is not a call, so one is not a new version of the other.

The reader is strict (DEC-136): a stored snapshot with a member the format does not define is refused, with a
`TypeError` naming it (`unknown member 'optinal'`, `params[0]: unknown member 'x'`), rather than read without it. The
members it knows:

| Where                           | Members                                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| the snapshot                    | `format`, `kind`, `arity`, `extraArgs`, `params`, `requires`, `returns`, `ensures`, `effects`, `enabledWhen`, `trust` |
| a `params` entry                | `stack`, `optional`, `closures`, `name`                                                                    |
| a `requires` or `ensures` entry | `relation`, `closure`, `capture`, `id`, `description`                                                      |
| `trust`                         | `input`, `output`                                                                                          |
| a serialized descriptor         | `kind`, `constraint`, `params` (what `params` holds is the constraint's own, not checked)                  |

An `enabledWhen` that is not a positive integer is refused too.

A snapshot adorn wrote, stored with `JSON.stringify` and read back with `JSON.parse`, is always accepted.

A snapshot built in this process keeps its closures, so a witness can be run against them. Stored JSON keeps only
the fact that a closure was there (`{"closure": true}`), so a witness that would need it run becomes `unknown`.

A snapshot's `format` (`adorn.contract/1`) is the version of the contract format, not of the adorn release that
wrote it (DEC-135). The current release still writes `/1`: a snapshot stored by 0.4.0 reads as one with no declared names, and
constructor snapshots use the same format. While `/1` is a draft its members may change between adorn releases;
once it is declared stable, any change to its members or their meaning moves the tag, and adorn keeps reading the
earlier versions. If you import snapshots, branch on `format`, never on which tool or release produced them.

## One descriptor

`contractDiff` also compares two descriptors (or their JSON, or stacks of them). It treats them as an input by
default; pass `{as: 'output'}` for a return value.

```ts
import {NumberContracts as N} from 'adorn';
import {contractDiff} from 'adorn/introspection';

contractDiff(N.Between(0, 10), N.Between(0, 5)); // breaking, narrowed-input, witness {value: 10}
contractDiff(N.Between(0, 10), N.Between(0, 5), {as: 'output'}); // compatible
```

Under it is `fragmentImplies(a, b)`: does every value `a` accepts also satisfy `b`? It answers `{verdict:
'implies'}`, `{verdict: 'does-not-imply', witness}` (a value `a` accepts and `b` refuses, checked on both), or
`{verdict: 'unknown', reason}`.

## What is read, and what is unknown by design

Read exactly: numeric bounds (inclusive or exclusive, `Integer`, `Finite`, and `Infinity`, which a bound accepts and
`Finite` refuses; `NaN` is refused by every numeric descriptor), string length in code points, `StartsWith` /
`EndsWith` / `Contains`, the finite sets `OneOf` / `Const` / `Bool` (decided by enumeration, as is a short run of
safe integers; past `2 ** 53` a run is not enumerated), `Nullable`, `ArrayOf` with its item counts, and `Fields` with required and optional fields,
exact (the default) or open (`extra: 'allow'`). An integer range with no integer in it, such as `Integer` and `GreaterThan(0)` and
`LessThan(1)`, is empty and implies anything.

A relation clause is read where it states a fact about one reference: `Satisfies(ref, d)` and a reference compared
with a literal. On the side being checked (the new `requires`, the old `ensures`), `All` and `Any` of those are read
too: `All` is proved when every child is, `Any` when one is. On the side the facts come from (the old `requires`, the
new `ensures`), only `All` contributes its children's facts; an `Any` states no single fact, so it is left out.
Two clauses with the same normal form (`normalise`) match, and `a < b` gives `a <= b`.

A `Shape(FieldClass)` is a `Fields` descriptor (DEC-116), so it is read as an object like any `Fields`. Any other
descriptor (a pattern, a format, `MultipleOf`, `Dictionary`, one of your own from
`defineConstraint`) is read only by identity: the same descriptor (the same JSON) on both sides is compatible,
and anything else is either shown breaking by a checked witness or `unknown`. Never compatible because nothing said
otherwise.

`unknown` by design:

- **Closures**: a `requires` / `ensures` closure, a hand-written parameter check (`CreateSimpleDecorator`), and an
  `@EnabledWhen` guard. A closure is never proved, not even against itself; it can only be shown breaking, by running
  it on a witness.
- **Clauses with a `capture`** (`Old(...)`, or a relation of your own that reads `old`): each version captures its
  own snapshot with its own closure, so the same words can read different values. Such a clause is never matched by
  its normal form, on either side (DEC-120).
- **Facts about an object or array argument after the call**: a postcondition reads the arguments after the body
  ran, and a body may mutate them, so only a primitive argument's precondition still holds there.
- **A gap between doubles**: the proof is over the real numbers, so a range that is empty only because no double lies
  in it (`GreaterThan(0)` and `LessThan(Number.MIN_VALUE)`) is not proved empty.

Both sides are read under the definitions loaded in this process. If a definition's code changed between the two
releases without its params changing (as `MinLength` moved from UTF-16 units to code points in 0.2.0), the diff does
not see it.
