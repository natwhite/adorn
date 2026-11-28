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

- **Input positions** are the new version's: each parameter (`params[i]`) and each `requires` clause
  (`requires[j]`). Each is checked against everything the old version's input contract says (all of its
  parameters and clauses). It is breaking when it refuses a call the old version accepts: `narrowed-input`, and
  the witness is `{args}`.
- **Output positions** are the old version's: `returns` and each `ensures` clause (`ensures[j]`). Each is checked
  against everything the new version guarantees, for calls both versions accept. It is breaking when the new
  version allows a result the old one ruled out: `widened-output`, and the witness is `{result, args}`.
- **The verdict** is `breaking` if any position is, otherwise `unknown` if any position is, otherwise
  `compatible`. A `compatible` verdict means every position was proved.

Arguments past the old version's declared arity are taken to be absent: an old caller does not pass a parameter it
did not know about. So a new parameter that refuses `undefined` is breaking, and a new `@Optional()` one is not.
On the input side, removing a parameter, or a constraint on one, is compatible: the new version refuses no call the
old one accepted. It does not make the output side compatible. An old caller still passes the argument the new
version stopped declaring, so the output positions are read over the calls the old version accepts, with every
argument the new version does not check read as any value. If the old version guaranteed `returns >= 0` and the new
one drops both the second parameter and that guarantee, the diff is `breaking` with a call both versions accept.
Only the old version's arity says what an old caller passes; the new version's never narrows it.

The old contract's own clauses receive every argument, so "an old caller does not pass it" holds only for a
position the old contract never reads. What an old caller may pass is therefore the most of: the declared arity, the
checked parameter positions, and one past the highest `Arg(k)` that any old `requires` or `ensures` relation names,
nested ones (`All`, `Any`, `Not`, `Implies`) included. A position below that is read from the old contract (any value,
narrowed by what its parameters and clauses state); only a position at or past it is read as absent. If any old
`requires` or `ensures` clause is a closure, an `Old(...)` capture, or a relation adorn does not own (a consumer's
relation is a predicate over the whole `{args}` record), its reads cannot be bounded, and every position past the
checked ones may receive any value, as with an unknown arity. So
`contract({requires: [GreaterThan(Arg(1), 0)]}, (a) => a)` against a new version that refuses a positive second
argument is `breaking`, and so is `@Requires((_a, b) => b > 0) run(a)` against `run(a, @Optional() @GreaterThanEqual(10) b?)`.
A new `@Optional()` parameter at a position the old contract does not read, with only relation clauses that read
other positions, stays `compatible`. This rule is applied when two snapshots are diffed, so a snapshot stored as JSON
is read by it too.

The declared arity is read from the function's source, so a parameter with a default counts
(`(name, retries = 3) => ...` declares two, although its `length` is 1). When the source cannot bound it, the
snapshot's `arity` is `null` and a position past the checked ones may receive any value: a rest parameter, a body
that reads `arguments` (in the body or in a default), a bound or native function, and a `ContractSpec` on its own (a
spec has no function). The scan is a lexer over the parameter list, not a parser: where it cannot be certain how a
default reads (a `/` that could be either division or the start of a regular expression, for example), it gives up
and the arity is `null`, read as any value, rather than guessing a count. It reads ASCII words only, so a parameter
list with a non-ASCII character, a `\` or a `#` outside a string, template or regular expression (`Δin`,
`\u{e9}in`, `this.#typeof`, any of which once read as ending in a keyword) is `null` too, as is a source that may
name `arguments` without spelling it (a unicode escape, a direct `eval`). An unknown arity can only make a position
`unknown` or `breaking` where an exact one would say `compatible`; it never makes a break look compatible.

Moving a rule between a parameter and a clause is not a change: `params: [N.Between(0, 10)]` and
`params: [N.Finite()], requires: [R.Satisfies(R.Arg(0), N.Between(0, 10))]` diff as compatible both ways.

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
- `contractSnapshot(Class.prototype, 'method')` reads a decorated method from the registry, inherited clauses
  included (pass the class itself for a static method). Install the class with `@Contract()` first: the installer
  records which positions a TypeScript default makes optional, and before that the snapshot says
  `optional: 'unknown'`.
- `contractSnapshot(json)` checks and returns a stored snapshot. `contractDiff` takes any of these on either side,
  so you can diff a stored release against a live function directly.

A snapshot built in this process keeps its closures, so a witness can be run against them. Stored JSON keeps only
the fact that a closure was there (`{"closure": true}`), so a witness that would need it run becomes `unknown`.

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
- **`Old(...)` clauses**: each version captures its own snapshot with its own closure, so the same words can read
  different values.
- **Facts about an object or array argument after the call**: a postcondition reads the arguments after the body
  ran, and a body may mutate them, so only a primitive argument's precondition still holds there.
- **A gap between doubles**: the proof is over the real numbers, so a range that is empty only because no double lies
  in it (`GreaterThan(0)` and `LessThan(Number.MIN_VALUE)`) is not proved empty.

Both sides are read under the definitions loaded in this process. If a definition's code changed between the two
releases without its params changing (as `MinLength` moved from UTF-16 units to code points in 0.2.0), the diff does
not see it.
