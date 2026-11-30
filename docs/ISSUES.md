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
diagnostic is advisory; a full parse is not worth a runtime dependency.

### FIX050-6 — A non-configurable own field is checked once, not on later writes
**Kind:** limitation · **Found:** REVIEW-050-A S3 · **Status:** OPEN (inherent)

Since DEC-137 the construction wrapper checks the value of a field the constructor made non-configurable
(`Object.freeze(this)`, or `Object.defineProperty(this, 'x', {writable: true, configurable: false})` under define
semantics), but it cannot put adorn's accessor back on it. A frozen field cannot be written again, so that case is
closed; a writable non-configurable one accepts later invalid writes unchecked (`define2.js` in the review: `w.x = -1`
is accepted). No property operation can intercept it; a development diagnostic at construction is possible.
