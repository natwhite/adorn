# The functional (descriptor) API

[← README](../README.md) · [Decorators & contracts](decorators.md) · [Schemas & projections](schemas.md) · [Observability & privacy](observability.md) · [Add-ons](add-ons.md)

adorn has **one semantic core — the reified descriptor — and two syntaxes that produce it.** Everything the
decorators do is also available as plain functions over those descriptors, with **no classes and no compiler
flags**. Reach for this path whenever a decorator can't apply — a raw `unknown` arriving from `JSON.parse` at an
HTTP boundary, a tool schema whose enum is known only at session start, a codebase with no classes — or simply
**by preference**.

## Working with values directly

Each entry below is a decorator's job available as a plain function, producing the identical descriptor and
projections with no decorators and no compiler flags.

- **`Verify.that(descriptor, name, value)`** throws on a violation; **`Verify.check(...)`** returns a
  discriminated `CheckResult` instead — the non-throwing path for a boundary that needs the failure as a *value*
  (an HTTP 400) rather than an exception. Both **narrow** `unknown` to the constraint's output type. A
  `Verify.check` failure carries the descriptor's `constraint` and `params`, and for a composite (`Fields`,
  `ArrayOf`, `Dictionary`, `Shape`) the failing key on `path` and the inner rule that refused there on
  `rejectedBy` (absent when no single rule refused, such as a missing required field).
- **`contract(spec, fn)`** — the functional twin of `@Contract` / `@Requires` / `@Ensures` / `@Returns` /
  `@Observe`: wrap a plain function with `{params, requires, ensures, returns, observe, effects}` from descriptors, no
  class or decoration point. It runs the *same* precondition/postcondition oracles the decorators do (no drift),
  settles an async result before the return band, and — with `observe` set — emits `completed` / `violation`
  events to the installed sink (the `observe` option also carries span `attributes` and exposes the step's declared
  effect handles, DEC-187). A zero-class codebase can adopt the enforcement layer whole. A `requires` or
  `ensures` entry may be a closure or a [relation](#relational-clauses-as-values), a clause written as data.
  `params` is the function's **signature** (see [below](#the-signature)). The `effects` option declares the step's
  effect capabilities — the frame rule (DEC-139), enforced per call through a `capabilities({...})` bag passed as a
  direct argument, so `contract.checked` may return `band: 'effects'`; see [the frame rule](add-ons.md#adorneffects--the-frame-rule).
- **`contract.checked(spec, fn)`** — the non-throwing twin: each call returns a `ContractVerdict` — the per-call
  outcome *as data* (`{ok, value}` on success; `{ok:false, band, index, id?, facts, value?, message}` for a
  contract failure; `{ok:false, band:'body', error}` for a thrown body) — with no global state (never the
  violation policy, never the sink). The verdict carries the settled return, the localized `path`, and, with
  `{evaluate:'all'}`, every failure. Same bands, same oracles, same failure builders as `contract()`, so an
  evidence/verdict consumer and a thrown violation cannot disagree.
- **`violationFromCheck(result, {parameter?})`** — turn a failed `check` into `ViolationFacts`, so a functional
  refusal emits as a `violation` event on the same stream the decorator weave feeds (and that
  [`adorn/otel`](add-ons.md) maps). One observability stream, decorator or not. The facts keep the check's
  `params`, `path` and `rejectedBy`, so [`numericBoundOf`](observability.md#reading-a-numeric-bound-refusal) can
  read them.
- **`toolSchemaFrom({params: {...}})`** builds the same prescriptive schema from named descriptors rather than
  from a decorated method, for a per-session schema; it takes the same `{ provider, strict }` profile as the
  decorated flagship (see [OpenAI strict mode](schemas.md#openai-strict-mode)).
- **`defineConstraint({...})`** builds a first-class reified constraint from data, so a constraint you define
  yourself projects into schemas and `Verify` exactly like a built-in.
- The descriptor namespaces themselves — `NumberContracts` · `StringContracts` · `EnumContracts` ·
  `ArrayContracts` · `ObjectContracts` (incl. `ObjectContracts.Fields({...})`, the optional-aware object literal)
  · `NullableContracts` · `TimeContracts` (dates, timestamps and durations, [below](#dates-timestamps-and-durations))
  · `RelationContracts` ([relational clauses](#relational-clauses-as-values)) — feed all of the above. The
  fluent **`Contracts`** facade re-groups every one of them
  under a single entry object with lowercase, type-grouped names and no namespace stutter:
  `Contracts.number.between(1, 10)`, `Contracts.enum(['a', 'b'])`,
  `Contracts.array(Contracts.nullable(Contracts.string.uuid()))`, `Contracts.object({...})`,
  `Contracts.time.timestamp({min: '2026-01-01T00:00:00Z'})` — the identical descriptors, a second spelling.

A worked boundary-validation example:

```ts
import { Verify, Contracts } from 'adorn';
import { toolSchemaFrom } from 'adorn/schema';

// A per-session tool schema whose enum is known only now:
const params = {
    slotId: Contracts.enum(openSlotsForThisSession),   // runtime data — no decorator could express it
    partySize: Contracts.number.between(1, 8),
    name: Contracts.string.notEmpty(),
};
const schema = toolSchemaFrom({ name: 'book', description: 'Book an available slot.', params });

// The model replies; validate it against the SAME descriptors — a non-throwing verdict:
const verdict = Verify.check(Contracts.object(params), 'args', modelReply);
if (!verdict.ok) return http400({ path: verdict.path, expected: verdict.expected });
doBooking(verdict.value);   // `value` is narrowed, not `unknown`
```

## The signature

`params` is positional and is the function's signature (DEC-115): one typed slot per parameter the function
accepts (DEC-118). A call that passes more arguments than `params` has slots is refused before the body, in the
params band, blaming the caller; its facts are
`{constraint: 'signature.arity', params: {max}}` and its index is the first position past the signature. A trailing
`undefined` is not counted, so `f(a, undefined)` passes a one-parameter signature. A spec without `params` is a
function of no arguments. The same rule runs in `contract()`, `contract.checked` and the decorator weave.

```ts
import {contract, NumberContracts as N} from 'adorn';

const double = contract({params: [N.Finite()]}, (n: number) => n * 2);
double(2); // 4
double(2, 'extra'); // throws: takes at most 1 argument but was called with 2

// A callback that Array.prototype.map hands (value, index, array) must opt out, or be called with one argument:
[1, 2].map(n => double(n)); // [2, 4]
const lenient = contract({params: [N.Finite()], extraArgs: 'allow'}, (n: number) => n * 2);
[1, 2].map(lenient); // [2, 4]
```

`extraArgs: 'allow'` lets arguments past `params` through unchecked: a callback, a function that forwards
`...rest`, a handler a framework calls with more arguments than it needs. Declaring `contract()` with a function
whose `length` (its parameters before the first default or rest parameter) exceeds `params` throws at
declaration, since every call passing them would be refused; give each one a slot, or opt out.

### Slots

Every slot states a type (DEC-118). A slot is a descriptor, or `{descriptor, optional: true}`, the same shape a
`Contracts.object` field and a `toolSchemaFrom` param take, so one literal means one thing in all three places.
`descriptor` may also be a stack, `{descriptor: [a, b]}`, checked in order.

- **Prefer a real type**: `Contracts.number.finite()`, `Contracts.string.str()`, `Contracts.object({...})`, and
  `Contracts.func()` for a callback.
- **`Contracts.defined()`** is any value except `undefined`: the type of a value adorn cannot type further (a store,
  a framework object, a pass-through payload).
- **An optional slot** is satisfied by an absent or `undefined` argument; a present value, `null` included, is
  checked by its stack. Only trailing slots may be optional: a required slot after an optional one is refused at
  declaration, since a caller can omit only trailing arguments. Under OpenAI strict mode a model sends `null` for an
  absent property, so a slot shared with a strict tool schema is `{descriptor: Contracts.nullable(d), optional: true}`.

```ts
import {contract, Contracts as C} from 'adorn';
import {toolSchemaFrom} from 'adorn/schema';

const city = C.string.notEmpty();
const unit = {descriptor: C.enum(['c', 'f']), optional: true} as const;

// The same two slot values drive the function's contract and the model-facing tool schema.
const weather = contract({params: [city, unit]}, (city: string, unit?: 'c' | 'f') => lookup(city, unit ?? 'c'));
const schema = toolSchemaFrom({name: 'weather', params: {city, unit}});

weather('Oslo'); // ok: slot 1 absent
weather('Oslo', undefined); // ok: the same as absent
weather('Oslo', 'k'); // refused: params band, index 1
weather('Oslo', null); // refused: null is a present value
```

**A slot's `name`** (DEC-123) declares the parameter's name: `{descriptor: C.string.notEmpty(), name: 'city'}`. It
labels the violation message (`city expected ...`, where an unnamed slot reads `arg0`) and fills
`facts.parameterName`, is recorded in `contractSnapshot` (so `contractDiff` reports renaming it, DEC-125), and keys
the slot in `toolSchemaForFunction` (`adorn/schema`, DEC-126). A name matches `/^[A-Za-z_][A-Za-z0-9_]*$/`, is at
most 64 characters, is not `__proto__`, and is used once per spec. `toolSchemaFrom` accepts the same named slot,
listed under its name, so one literal serves both:

```ts
import {contract, Contracts as C} from 'adorn';
import {toolSchemaForFunction, toolSchemaFrom} from 'adorn/schema';

const city = {descriptor: C.string.notEmpty(), name: 'city'} as const;
const days = {descriptor: C.number.between(1, 7), name: 'days', optional: true} as const;
const forecast = contract({params: [city, days]}, (where: string, n = 3) => `${where}:${n}`);

toolSchemaForFunction(forecast, {name: 'forecast'}); // keyed city, days; required: ['city']
toolSchemaFrom({name: 'forecast', params: {city, days}}); // the same schema
```

Wrapping a `contract()` function keeps the outer slot's name, and the inner one where the outer slot has none.

A `null`, `undefined`, a hole, a closure or any other non-descriptor slot is refused at declaration, in
`contract()`, `contract.checked` and `contractSnapshot(spec)`. A `null` slot used to accept any value, absence
included; `{descriptor: C.defined(), optional: true}` is exactly that meaning, and `C.defined()` alone refuses an
absent argument. A required slot past the function's `length` (a defaulted or rest parameter) gets a development
diagnostic: if the parameter has a default, the slot refuses `undefined`, so the default never applies; make it
optional.

A `requires` or `ensures` relation that reads an argument past the signature (`Arg(1)` on one slot) is refused at
declaration too, unless the spec passes `extraArgs: 'allow'`: under the exact default that argument is never passed,
so the clause would be decided by its absence alone.

`contract()` may wrap a function that `contract()` already wrapped. A call then passes both contracts, and the
outer function's metadata states both: `contractSnapshot` shows each position's two stacks, both clause bands and
both return checks, and `fuzzFunction` fuzzes the innermost function against all of them. `contractSpecOf` still
returns the outer spec as written.

## Strings: lengths, literal text and named formats

The string descriptors are the ones behind the string decorators, so their rules are listed once, under
[Parameter constraints](decorators.md#parameter-constraints): lengths count code points, `Email` checks a stated
simple shape, and `DateTime` and `Ipv4` refuse what their JSON Schema formats refuse. Those four behaved
differently in 0.1.1; the linked section names each change.

Three descriptors test for literal text and have no decorator: `StringContracts.StartsWith(prefix)`,
`EndsWith(suffix)` and `Contains(part)` (`Contracts.string.startsWith` / `endsWith` / `contains`). They compare
UTF-16 code units, the comparison `String.prototype.startsWith` / `endsWith` / `includes` make: case-sensitive,
with no trimming, locale or Unicode normalisation, and the empty literal holds for every string. Each emits an
anchored `pattern` with the regex syntax characters escaped. A literal holding a character outside the Basic
Multilingual Plane emits only `{type: 'string'}`, because a validator that matches by code points could refuse a
value the check accepts.

`Format(name)` takes the named formats in the [table](decorators.md#parameter-constraints) as well as `uuid`,
`date-time`, `ipv4`, `email` and `iso-datetime`.

```ts
import {StringContracts as S} from 'adorn';

S.MinLength(2).predicate('😀');                 // false: one code point
S.Email().predicate('a@b.c');                   // false: the last domain label needs 2 or more letters
S.Email().schema?.();                           // {type: 'string', format: 'email'}

const apiKey = S.StartsWith('sk-');
apiKey.predicate('SK-123');                     // false: case-sensitive
apiKey.describe();                              // 'a string starting with "sk-"'
apiKey.schema?.();                              // {type: 'string', pattern: '^sk-'}
S.Contains('a.b').schema?.();                   // {type: 'string', pattern: 'a\\.b'}

S.Format('e164-phone').predicate('+14155550123');      // true
S.Format('e164-phone').predicate('+1 415 555 0123');   // false: no spaces
S.Format('digits').schema?.();                         // {type: 'string', pattern: '^[0-9]+$'}
```

## Relational clauses as values

A `requires` or `ensures` entry can be a **relation** instead of a closure: a descriptor from
`RelationContracts` checked against the call's bindings, `{args}` for `requires` and `{result, args, old?}` for
`ensures`. The vocabulary (operands, clauses, and their exact semantics) is described under
[Relational clauses](decorators.md#relational-clauses); it is the same descriptor on both paths.

Pass a built-in relation bare, or any relation as `{relation, id?, description?}` (plus `capture?` in `ensures`, which the relation
reads with `Old(...)`). With `contract.checked`, the verdict's facts carry the relation itself rather than an
anonymous `_OTHER`:

```ts
import {contract, Contracts as C, RelationContracts as R} from 'adorn';

const transfer = contract.checked(
    {
        params: [C.object({balance: C.number.finite()}), C.number.finite()],
        requires: [{relation: R.LessThanEqual(R.Arg(1), R.Arg(0, 'balance')), id: 'covers'}],
    },
    (account: {balance: number}, amount: number) => account.balance - amount,
);

transfer({balance: 10}, 5);    // {ok: true, value: 5, ...}
transfer({balance: 10}, 50);
// {
//   ok: false, band: 'requires', index: 0, id: 'covers',
//   facts: {
//     constraint: 'relation.compare',
//     params: {op: 'le', left: {ref: ['args', 1]}, right: {ref: ['args', 0, 'balance']}},
//     expectation: 'args[1] <= args[0].balance',
//     blame: 'caller', ...
//   },
//   message: 'Precondition not met (args[1] <= args[0].balance)',
// }
```

Because a relation is a descriptor, it serialises and revives like any other, and enforces the same thing after:

```ts
import {constraintFromJSON, RelationContracts as R} from 'adorn';

const inRange = R.All(R.GreaterThanEqual(R.Arg(0), 0), R.LessThan(R.Arg(0), R.Arg(1)));
inRange.describe();                                   // 'args[0] >= 0 and args[0] < args[1]'

const revived = constraintFromJSON(JSON.parse(JSON.stringify(inRange)));
revived.describe();                                   // 'args[0] >= 0 and args[0] < args[1]'
revived.predicate({args: [1, 2]});                    // true
revived.predicate({args: [3, 2]});                    // false
```

**Bring your own rule language.** The built-in vocabulary is a convenience; any descriptor over the bindings is a
clause. Define one with `defineConstraint` (kind `'generic'`) whose predicate reads `RequiresBindings` or
`EnsuresBindings`, pass it as `{relation: d}`, and adorn holds it as data on every path, with your `constraint` name and `describe()` in the facts. A
single-value descriptor of kind `'number'` or `'string'` (such as `Between(0, 10)`) is refused as `{relation: d}`, since
the bindings record is never a number or a string; check one argument with `R.Satisfies(R.Arg(0), d)` instead. This
also covers what the built-in vocabulary does not, such as arithmetic:

```ts
import {contract, Contracts as C, defineConstraint} from 'adorn';
import type {EnsuresBindings} from 'adorn';

const scaledBy = defineConstraint<{factor: number}>({
    kind: 'generic',
    constraint: 'myapp.scaledBy',
    derive:
        ({factor}) =>
        bindings => {
            const {result, args} = bindings as EnsuresBindings;
            return result === (args[0] as number) * factor;
        },
    describe: ({factor}) => `result is ${factor} times args[0]`,
});

const triple = contract.checked(
    {params: [C.number.finite()], ensures: [{relation: scaledBy({factor: 3})}]},
    (n: number) => n * 2,
);
triple(4);
// {ok: false, band: 'ensures', value: 8,
//  facts: {constraint: 'myapp.scaledBy', params: {factor: 3}, expectation: 'result is 3 times args[0]', blame: 'callee', ...},
//  message: 'Postcondition not met (result is 3 times args[0])', ...}
```

## Dates, timestamps and durations

A time value usually arrives as a string, and comparing the strings gives the wrong answer:
`2026-11-24T07:00:00-05:00` and `2026-11-24T12:00:00Z` are the same instant, and `2026-11-24T13:00:00+02:00`
is an hour earlier than `2026-11-24T12:00:00Z` although it sorts after it. `TimeContracts` (also
`Contracts.time`) reads each value into an exact number of milliseconds and checks and compares that.

There are three kinds. All use the proleptic Gregorian calendar in UTC, where every day is exactly 24 hours.

- **`Date()`** — an RFC 3339 full-date, `2026-11-24`, a day that exists. It stands for 00:00:00 UTC of that day.
- **`Timestamp()`** — an RFC 3339 date-time with `Z` or a numeric offset, `2026-11-24T12:00:00Z`, read as the
  instant it names. Two RFC 3339 forms are refused because they have no exact instant here: a leap second
  (second 60) and a fraction finer than a millisecond (a non-zero digit after the third; trailing zeros are
  fine). So `Timestamp()` accepts a subset of what `StringContracts.DateTime()` accepts; `DateTime()` checks the
  shape only and is unchanged.
- **`Duration()`** — an ISO 8601 duration: `PnW`, or `P[nD][T[nH][nM][nS]]` with at least one part. Designators
  are upper case, numbers are unsigned whole numbers, only the seconds may have a fraction (to the millisecond),
  and weeks stand alone (`P1W2D` is refused). Years and months are refused because their length depends on the
  calendar. The length must be at most 2^53−1 ms.

Each takes optional inclusive `{min, max}` bounds written in the same text form, compared as instants or
lengths. A bound that is not a valid value, or a `min` after `max`, throws when the descriptor is built. A value
that is not a string of the right form, including a JavaScript `Date` or an epoch number, is refused: adorn
validates and never coerces or rounds.

```ts
import {Verify, TimeContracts as T} from 'adorn';

const from2026 = T.Timestamp({min: '2026-01-01T00:00:00Z'});
from2026.predicate('2025-12-31T19:00:00-05:00');   // true: the same instant as the bound
from2026.predicate('2026-01-01T00:30:00+01:00');   // false: 23:30 UTC the day before
from2026.describe();                               // 'an RFC 3339 timestamp no earlier than 2026-01-01T00:00:00Z'

T.Duration({max: 'PT2H'}).predicate('PT90M');      // true
T.Duration().predicate('P1M');                     // false: a month has no fixed length
T.Date({min: '2026-01-01', max: '2026-12-31'}).predicate('2026-02-29');   // false: not a real day

Verify.check(from2026, 'startsAt', '2026-01-01T00:30:00+01:00');
// {ok: false, constraint: 'time.timestamp', params: {min: '2026-01-01T00:00:00Z'},
//  message: 'Value Error: startsAt expected an RFC 3339 timestamp no earlier than 2026-01-01T00:00:00Z but received [REDACTED] instead', ...}
```

**Schema fragments** never claim more than the check enforces. `Date()` emits `{type: 'string', format: 'date'}`
(exact). `Timestamp()` emits `{type: 'string', format: 'date-time'}`, which also allows the leap seconds and
finer fractions the check refuses. `Duration()` emits `{type: 'string', pattern}` with the duration grammar as
the pattern, not `format: 'duration'`, which has a different grammar. Bounds have no JSON Schema keyword and are
left to enforcement.

**Comparing two values in a clause.** `TimeContracts.Equal`, `NotEqual`, `LessThan`, `LessThanEqual`,
`GreaterThan` and `GreaterThanEqual` take the kind first and then two [operands](decorators.md#relational-clauses)
(`Arg`, `Result`, `Old`, or a literal). They read both operands as that kind and compare the milliseconds, where
`RelationContracts.LessThan` would compare the strings. Pass one as `{relation: d}`, or combine it with other
clauses in `R.All` / `R.Any` / `R.Implies`:

```ts
import {contract, Contracts as C, RelationContracts as R, TimeContracts as T} from 'adorn';

const book = contract.checked(
    {
        params: [C.object({start: T.Timestamp(), end: T.Timestamp()})],
        requires: [{relation: T.LessThan('timestamp', R.Arg(0, 'start'), R.Arg(0, 'end'))}],
    },
    (slot: {start: string; end: string}) => slot,
);

book({start: '2026-11-24T13:00:00+02:00', end: '2026-11-24T12:00:00Z'});   // {ok: true, ...}: 11:00 UTC is before 12:00 UTC
book({start: '2026-11-24T12:00:00Z', end: '2026-11-24T13:00:00+02:00'});
// {ok: false, band: 'requires', index: 0,
//  facts: {params: {type: 'timestamp', op: 'lt', left: {ref: ['args', 0, 'start']}, right: {ref: ['args', 0, 'end']}},
//          expectation: 'args[0].start < args[0].end, as timestamps', blame: 'caller', ...},
//  message: 'Precondition not met (args[0].start < args[0].end, as timestamps)', ...}
```

- A date is not a timestamp, nor the reverse: both operands are read as the named kind.
- An operand that is not a valid value of that kind fails the clause for every operator, `NotEqual` included,
  so `Not(LessThan(...))` holds there. This is the rule for incomparable operands described under
  [Relational clauses](decorators.md#relational-clauses). To require valid values, say so:
  `R.All(R.Satisfies(R.Arg(0, 'start'), T.Timestamp()), R.Satisfies(R.Arg(0, 'end'), T.Timestamp()), <the time clause>)`.
- A literal operand is your own text, so a malformed one throws when the clause is built:
  `T.LessThan('timestamp', R.Arg(0), 'tomorrow')` throws `the literal "tomorrow" is not a valid timestamp`.
- A time clause is a descriptor like any other relation: it serialises, revives with `constraintFromJSON`, and
  shows up in violation facts and generated docs.

**Not built:** arithmetic (`timestamp + duration`), calendar fields (year, month, day), time zones, and reading
the clock. If you need one of these, write your own descriptor over the bindings with `defineConstraint` (as in
[Bring your own rule language](#relational-clauses-as-values)), using `TimeContracts.parseDate`,
`parseTimestamp` and `parseDuration` as the readers. Each returns `{ok: true, ms}` or `{ok: false, reason}`:

```ts
import {TimeContracts as T} from 'adorn';

T.parseDuration('PT1H30M');              // {ok: true, ms: 5400000}
T.parseTimestamp('2016-12-31T23:59:60Z');
// {ok: false, reason: 'second 60 is a leap second, which has no instant in this calendar'}
```

## Two authoring paths

adorn has **one semantic core — the reified descriptor — and two syntaxes that produce it.** Choose either, per
file; they interoperate and project identically.

| Decorator syntax — needs `experimentalDecorators` | Descriptor syntax — no compiler flags |
| --- | --- |
| `@Contract()` on the class | `contract(spec, fn)` / `contract.checked(spec, fn)` |
| `@NotEmpty() name: string` | `StringContracts.NotEmpty()` |
| `@Between(1, 7) days: number` | `NumberContracts.Between(1, 7)` |
| `@OneOf(['a', 'b']) unit: string` | `EnumContracts.OneOf(['a', 'b'])` |
| `@Requires(R.LessThan(R.Arg(0), R.Arg(1)))` | `contract({ params: [N.Finite(), N.Finite()], requires: [R.LessThan(R.Arg(0), R.Arg(1))] }, fn)` |
| `@Optional() @NotEmpty() nick?: string` | `{ descriptor: StringContracts.NotEmpty(), optional: true }` as a `params` slot |
| `toolSchemaForMethod(C, 'm')` | `toolSchemaFrom({ params: { … } })` |
| validation via the installed `@Contract` wrapper | `Verify.check(descriptor, name, value)` |

Both forms reduce to the **same descriptors**, so both feed the same pipeline — these are two frontends onto one
semantic system, not two libraries bolted together:

```text
   decorator  ─┐
               ├─▶  one reified descriptor  ─▶  runtime enforcement
   descriptor ─┘                                + JSON Schema
                                                + LLM tool schema
                                                + documentation
                                                + property-based tests
                                                + observability
```

The decorator is the *ergonomic* frontend; the descriptor is the *foundation* every projection reads
([constraints are data](decorators.md#why-a-decorator-becomes-five-artifacts-constraints-are-data)). A codebase
that can't or won't enable `experimentalDecorators` — or has no classes at all — adopts the **identical**
enforcement and projections through the descriptor path, which needs no compiler flags.

The descriptor frontend also has the fluent **`Contracts`** facade — the same factories grouped under one entry
object with lowercase, type-grouped names (`Contracts.number.between(1, 10)`, `Contracts.nullable(item)`,
`Contracts.object({...})`), so it reads as one algebra rather than seven namespaces.
