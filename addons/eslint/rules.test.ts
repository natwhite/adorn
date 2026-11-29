/**
 * The `adorn/eslint` rules, through typescript-eslint's typed RuleTester: for each rule, code it must accept and
 * code it must report, with the message id (and the fix, where the rule has one). The cases import adorn from the
 * repository root, so type-bearing, field decorators and adorn's names are read from adorn's real declarations.
 */

import {code, HEADER, FILE, ruleTester} from './tester';
import {clauseBelowValidate} from './rules/clause-below-validate';
import {contractCoverage} from './rules/contract-coverage';
import {contractSpecShape} from './rules/contract-spec-shape';
import {installerPresent} from './rules/installer-present';
import {justifyOptOut} from './rules/justify-opt-out';
import {noOptionalOnRequired, optionalMatchesTs} from './rules/optional-matches-ts';
import {relationInSignature} from './rules/relation-in-signature';
import {shapeFieldsTyped} from './rules/shape-fields-typed';
import {typedParameters} from './rules/typed-parameters';

ruleTester.run('typed-parameters (ADN0001)', typedParameters, {
    valid: [
        code(
            `@Contract() class A { run(@GreaterThan(0) n: number, @Defined() store: object) { return [n, store]; } }`,
        ),
        // A method no installer reaches, and an installed class's method with no adorn decoration, are not contracted.
        code(`class B { run(@GreaterThan(0) n: number, label: string) { return [n, label]; } }`),
        code(`@Contract() class C { helper(a: number, b: string) { return [a, b]; } }`),
        code(
            `@Contract({extraArgs: 'allow'}) class D { run(@GreaterThan(0) n: number, ...rest: unknown[]) { return [n, rest]; } }`,
        ),
        // A local decorator that happens to be called Contract is not adorn's.
        code(
            `function Contract2() { return (c: unknown) => c; } const Mine = Contract2; @Mine() class E { run(a: number) { return a; } }`,
        ),
        code(`@Contract() class F { run(@Optional() @Defined() a?: unknown) { return a; } }`),
        // A bare @Validate() records nothing and installs nothing; markers alone record no contract.
        code(`class G { @Validate() run(n: number) { return n; } }`),
        code(
            `@Contract() class H { login(user: string, @Sensitive() password: string) { return user + password; } }`,
        ),
        // Inherited types count (DEC-119, the DEC-021/022 union).
        code(`class Base { send(@NotEmpty() message: string) { return message; } }
            class Sub extends Base { @Validate() @Ensures(R.GreaterThan(R.Arg(0, 'length'), 0)) send(message: string) { return message; } }`),
        // A constructor with no constructor contract imposes no signature (DEC-128).
        code(`@Contract() class Svc { constructor(a: number, b: string) { void a; void b; } }`),
        code(
            `@Contract() class Acct { constructor(@GreaterThan(0) n: number, @Optional() @Defined() note?: string) { void n; void note; } }`,
        ),
    ],
    invalid: [
        {
            // A contracted constructor types every parameter (DEC-128), by a parameter constraint or a class clause.
            ...code(
                `@Contract() class Acct { constructor(@GreaterThan(0) n: number, label: string) { void n; void label; } }`,
            ),
            errors: [{messageId: 'untyped', data: {name: 'label', method: 'constructor'}}],
        },
        {
            ...code(
                `@Contract() @Requires(R.GreaterThan(R.Arg(0), 0)) class Acct { constructor(n: number) { void n; } }`,
            ),
            errors: [{messageId: 'untyped', data: {name: 'n', method: 'constructor'}}],
        },
        {
            ...code(
                `@Contract() class A { run(@GreaterThan(0) n: number, label: string) { return [n, label]; } }`,
            ),
            errors: [{messageId: 'untyped', data: {name: 'label', method: 'run'}}],
        },
        {
            // Markers state no type (DEC-119): @Optional() and @Sensitive() alone leave the position untyped.
            ...code(
                `class B { @Validate() run(@GreaterThan(0) n: number, @Optional() a?: string, @Sensitive() b?: string) { return [n, a, b]; } }`,
            ),
            errors: [{messageId: 'untyped'}, {messageId: 'untyped'}],
        },
        {
            // The runtime only reports these two through the name parse: the lint sees them in the AST.
            ...code(
                `@Contract() class C { run(@GreaterThan(0) n: number, timeoutMs = 30) { return [n, timeoutMs]; } }`,
            ),
            errors: [{messageId: 'untyped', data: {name: 'timeoutMs', method: 'run'}}],
        },
        {
            ...code(
                `@Contract() class D { run(@GreaterThan(0) n: number, ...rest: unknown[]) { return [n, rest]; } }`,
            ),
            errors: [{messageId: 'rest', data: {name: '...rest', method: 'run'}}],
        },
        {
            // An import alias still reads as adorn's Contract.
            ...code(`import {Contract as C2} from '../../../index';
@C2() class E { run(@GreaterThan(0) n: number, x: string) { return [n, x]; } }`),
            errors: [{messageId: 'untyped'}],
        },
    ],
});

ruleTester.run('relation-in-signature (ADN0005)', relationInSignature, {
    valid: [
        code(`@Contract() class A {
            @Requires(R.GreaterThan(R.Arg(1, 'size'), 0))
            run(@GreaterThan(0) n: number, @Defined() box: {size: number}) { return [n, box]; }
        }`),
        code(`@Contract({extraArgs: 'allow'}) class B {
            @Requires(R.GreaterThan(R.Arg(2), 0))
            run(@GreaterThan(0) n: number) { return n; }
        }`),
        code(
            `export const f = contract({params: [N.Finite(), N.Finite()], requires: [R.LessThan(R.Arg(0), R.Arg(1))]}, (a: number, b: number) => a + b);`,
        ),
        code(
            `export const g = contract({params: [N.Finite()], extraArgs: 'allow', requires: [R.GreaterThan(R.Arg(1), 0)]}, (a: number) => a);`,
        ),
        code(`@Contract() class C {
            @Requires(R.GreaterThan(R.Arg(0, 'items', 0, 'n'), 0))
            run(@Defined() o: {items: {n: number}[]}) { return o; }
        }`),
    ],
    invalid: [
        {
            ...code(`@Contract() class A {
                @Requires(R.GreaterThan(R.Arg(2), 0))
                run(@GreaterThan(0) n: number, @Defined() d: object) { return [n, d]; }
            }`),
            errors: [{messageId: 'past', data: {i: 2, n: 2}}],
        },
        {
            ...code(`@Contract() class B {
                @Requires(R.GreaterThan(R.Arg(1, 'sise'), 0))
                run(@GreaterThan(0) n: number, @Defined() box: {size: number}) { return [n, box]; }
            }`),
            errors: [{messageId: 'path', data: {i: 1, segment: 'sise', type: '{ size: number; }'}}],
        },
        {
            // DEC-115: the signature of a contract() function is its params, not the function's own parameters.
            ...code(
                `export const f = contract({params: [N.Finite()], requires: [R.GreaterThan(R.Arg(1), 0)]}, (a: number, b?: number) => a + (b ?? 0));`,
            ),
            errors: [{messageId: 'past', data: {i: 1, n: 1}}],
        },
    ],
});

ruleTester.run('optional-matches-ts (ADN0008)', optionalMatchesTs, {
    valid: [
        code(
            `@Contract() class A { run(@GreaterThan(0) a: number, @Optional() @NotEmpty() b?: string) { return [a, b]; } }`,
        ),
        code(
            `@Contract() class B { run(@GreaterThan(0) a: number, @Default(3) @GreaterThan(0) b = 3) { return a + b; } }`,
        ),
        // Without {defaults: true}, an unpublished TypeScript default is not reported.
        code(
            `@Contract() class C { run(@GreaterThan(0) a: number, @GreaterThan(0) b = 3) { return a + b; } }`,
        ),
    ],
    invalid: [
        {
            ...code(
                `@Contract() class A { run(@NotEmpty() a: string, @NotEmpty() b?: string) { return a + (b ?? ''); } }`,
            ),
            errors: [{messageId: 'tsOptional', data: {name: 'b'}}],
        },
        {
            ...code(
                `@Contract() class B { run(@Optional() @NotEmpty() a: string | undefined, @NotEmpty() b: string) { return [a, b]; } }`,
            ),
            errors: [{messageId: 'requiredAfterOptional', data: {name: 'b', prev: 'a'}}],
        },
        {
            ...code(
                `@Contract() class C { run(@GreaterThan(0) a: number, @GreaterThan(0) b = 3) { return a + b; } }`,
            ),
            options: [{defaults: true}],
            errors: [{messageId: 'defaultUnpublished', data: {name: 'b'}}],
        },
    ],
});

ruleTester.run('no-optional-on-required (ADN0008, T4)', noOptionalOnRequired, {
    valid: [
        code(`@Contract() class A { run(@Optional() @GreaterThan(0) days?: number) { return days; } }`),
        code(
            `@Contract() class B { run(@Optional() @GreaterThan(0) days: number | undefined) { return days; } }`,
        ),
        code(`@Contract() class C { run(@Default(7) @GreaterThan(0) days = 7) { return days; } }`),
    ],
    invalid: [
        {
            ...code(`@Contract() class A { run(@Optional() @GreaterThan(0) days: number) { return days; } }`),
            errors: [{messageId: 'markedButRequired', data: {name: 'days', marker: 'Optional'}}],
            output:
                HEADER +
                `@Contract() class A { run(@Optional() @GreaterThan(0) days?: number) { return days; } }`,
        },
        {
            // A required parameter follows, so adding '?' would not compile (TS1016): reported without a fix.
            ...code(
                `@Contract() class B { run(@Optional() @GreaterThan(0) a: number, @GreaterThan(0) b: number) { return [a, b]; } }`,
            ),
            errors: [{messageId: 'markedButRequired'}],
            output: null,
        },
    ],
});

ruleTester.run('shape-fields-typed (ADN0010)', shapeFieldsTyped, {
    valid: [
        code(`class Dto { @CreateFieldDecorator(S.Str()) id!: string; static count = 0; }
            @Contract() class A { run(@Shape(Dto) d: Dto) { return d; } }`),
        code(`class Loose { @CreateFieldDecorator(S.Str()) id!: string; note?: string; }
            export const shape = O.Shape(Loose, {extra: 'allow'});`),
        // A field typed on the base and redeclared on the subclass is typed (the DEC-021 union).
        code(`class Base { @CreateFieldDecorator(S.Str()) id!: string; }
            class Sub extends Base { declare id: string; }
            export const shape = O.Shape(Sub);`),
    ],
    invalid: [
        {
            ...code(`class Dto { @CreateFieldDecorator(S.Str()) id!: string; createdAt!: string; }
                @Contract() class A { run(@Shape(Dto) d: Dto) { return d; } }`),
            errors: [{messageId: 'untypedField', data: {cls: 'Dto', field: 'createdAt', via: ''}}],
        },
        {
            ...code(`class Base { note!: string; }
                class Sub extends Base { @CreateFieldDecorator(S.Str()) id!: string; }
                export const shape = O.Shape(Sub);`),
            errors: [
                {messageId: 'untypedField', data: {cls: 'Sub', field: 'note', via: ' (inherited from Base)'}},
            ],
        },
    ],
});

ruleTester.run('justify-opt-out (ADN0099)', justifyOptOut, {
    valid: [
        code(
            `export const a = O.Fields({x: N.Finite()}, {extra: 'allow'}); // adorn-allow: upstream webhook adds fields`,
        ),
        code(`// adorn-allow: the callback contract of Array.map passes index and array
            @Contract({extraArgs: 'allow'}) class A { run(@GreaterThan(0) n: number) { return n; } }`),
        code(`export const b = contract(
            // adorn-allow: a variadic logger
            {params: [S.Str()], extraArgs: 'allow'},
            (m: string) => m,
        );`),
        // Not an adorn call: an unrelated options bag is not an opt-out.
        code(`const other = (o: object) => o; other({extra: 'allow'});`),
    ],
    invalid: [
        {
            ...code(`export const a = O.Fields({x: N.Finite()}, {extra: 'allow'});`),
            errors: [{messageId: 'unjustified', data: {what: "extra: 'allow'"}}],
        },
        {
            ...code(`export const a = O.Fields({x: N.Finite()}, {extra: 'allow'}); // upstream adds fields`),
            errors: [{messageId: 'commentedNoMarker'}],
        },
        {
            ...code(
                `@Contract({extraArgs: 'allow'}) class A { run(@GreaterThan(0) n: number) { return n; } }`,
            ),
            errors: [{messageId: 'unjustified', data: {what: "extraArgs: 'allow'"}}],
        },
        {
            ...code(`disableGuardEnforcement({confirm: true, reason: 'bench'});`),
            errors: [{messageId: 'unjustified', data: {what: 'disableGuardEnforcement()'}}],
        },
        {
            ...code(`export const a = O.Fields({x: N.Finite()}, {extra: 'allow'}); // adorn-allow:`),
            errors: [{messageId: 'commentedNoMarker'}, {messageId: 'emptyReason'}],
        },
    ],
});

ruleTester.run('clause-below-validate (ADN0501)', clauseBelowValidate, {
    valid: [
        code(`class A {
    @Validate()
    @Ensures(R.GreaterThan(R.Result(), 0))
    run(@GreaterThan(0) n: number) { return n; }
}`),
        // A clause above a decorator that is not adorn's Validate is not this rule's business.
        code(`const Other = () => (t: object, k: string) => void [t, k];
class B {
    @Ensures(R.GreaterThan(R.Result(), 0))
    @Other()
    run(n: number) { return n; }
}`),
    ],
    invalid: [
        {
            ...code(`class A {
    @Ensures(R.GreaterThan(R.Result(), 0))
    @Validate()
    run(@GreaterThan(0) n: number) { return n; }
}`),
            errors: [{messageId: 'above', data: {clause: 'Ensures'}}],
            output:
                HEADER +
                `class A {
    @Validate()
    @Ensures(R.GreaterThan(R.Result(), 0))
    run(@GreaterThan(0) n: number) { return n; }
}`,
        },
    ],
});

ruleTester.run('contract-spec-shape (ADN0502)', contractSpecShape, {
    valid: [
        code(
            `export const a = contract({params: [N.Finite(), {descriptor: N.Finite(), optional: true}]}, (x: number, y = 2) => x + y);`,
        ),
        code(
            `export const b = contract({params: [N.Finite()], extraArgs: 'allow'}, (x: number, y: number) => x + y);`,
        ),
        // A TypeScript `this` parameter is not a position.
        code(
            `export const t = contract({params: [N.Finite()]}, function (this: {k: number}, n: number) { return this.k * n; });`,
        ),
        // More slots than parameters: every slot is still enforced (a trailing input the function no longer reads).
        code(`export const unread = contract({params: [N.Finite(), N.Finite()]}, (x: number) => x);`),
        code(
            `export const c = contract.checked({params: [V.Defined(), {descriptor: [N.Finite(), N.Integer()]}]}, (s: unknown, n: number) => [s, n]);`,
        ),
    ],
    invalid: [
        {
            ...code(
                `export const a = contract({params: [null as never, S.Str()]}, (x: unknown, y: string) => y);`,
            ),
            errors: [{messageId: 'nullSlot', data: {i: 0}}],
        },
        {
            ...code(`export const b = contract({params: [N.Finite()]}, (x: number, y: number) => x + y);`),
            errors: [{messageId: 'short', data: {n: 2, m: 1}}],
        },

        {
            ...code(
                `export const d = contract({params: [N.Finite(), N.Finite()]}, (x: number, y = 2) => x + y);`,
            ),
            errors: [{messageId: 'optionalMismatch', data: {name: 'y', i: 1}}],
        },
        {
            ...code(
                `export const e = contract({params: [{descriptor: N.Finite(), optional: true}, N.Finite()]}, (x?: number, y?: number) => y);`,
            ),
            errors: [
                {messageId: 'requiredAfterOptional', data: {i: 1, j: 0}},
                {messageId: 'optionalMismatch', data: {name: 'y', i: 1}},
            ],
        },
        {
            ...code(
                `export const f = contract({params: [((v: number) => v > 0) as never, [N.Finite()] as never, undefined as never]}, (a: number, b: number, c: number) => a + b + c);`,
            ),
            errors: [{messageId: 'closureSlot'}, {messageId: 'bareStack'}, {messageId: 'undefinedSlot'}],
        },
    ],
});

ruleTester.run('installer-present (ADN0503)', installerPresent, {
    valid: [
        code(`@Contract() class A { run(@GreaterThan(0) n: number) { return n; } }`),
        code(`class B { @Validate() run(@GreaterThan(0) n: number) { return n; } }`),
        // Markers under @Observe() need no installer.
        code(`class C { @Observe() login(@Sensitive() @Telemetry.value() p: string) { return p; } }`),
        code(`@Contract() class D { constructor(@GreaterThan(0) n: number) { void n; } }`),
        code(`class E { constructor(@Sensitive() n: number) { void n; } }`),
    ],
    invalid: [
        {
            // A constructor contract is installed by @Contract() on the class (DEC-128).
            ...code(`class D { constructor(@GreaterThan(0) n: number) { void n; } }`),
            errors: [{messageId: 'missingConstructor', data: {cls: 'class D'}}],
        },
        {
            ...code(
                `@Requires(R.GreaterThan(R.Arg(0), 0)) class F { constructor(@GreaterThan(0) n: number) { void n; } }`,
            ),
            errors: [{messageId: 'missingConstructor', data: {cls: 'class F'}}],
        },
        {
            ...code(`class A { run(@GreaterThan(0) n: number) { return n; } }`),
            errors: [
                {messageId: 'missing', data: {method: 'run', what: 'parameter constraints', cls: 'class A'}},
            ],
        },
        {
            ...code(`class B { @Requires(R.GreaterThan(R.Arg(0), 0)) run(n: number) { return n; } }`),
            errors: [{messageId: 'missing', data: {method: 'run', what: '@Requires', cls: 'class B'}}],
        },
    ],
});

ruleTester.run('contract-coverage (ADN0506)', contractCoverage, {
    valid: [
        code(`export const a = contract({params: [N.Finite()]}, (x: number) => x);`),
        code(`export function noInput() { return 1; }`),
        code(`function local(x: number) { return x; } void local;`),
        code(`@Contract() export class Svc {
            run(@GreaterThan(0) n: number) { return n; }
            private helper(x: number) { return x; }
            get size() { return 1; }
            constructor(readonly x: number) {}
        }`),
        code(`export type Fn = (x: number) => number; export const value = 3;`),
    ],
    invalid: [
        {
            ...code(`export function f(x: number) { return x; }`),
            errors: [{messageId: 'uncoveredFunction', data: {name: 'f'}}],
        },
        {
            ...code(`export const g = (x: number) => x;`),
            errors: [{messageId: 'uncoveredFunction', data: {name: 'g'}}],
        },
        {
            ...code(`export class Svc { run(n: number) { return n; } }`),
            errors: [{messageId: 'uncoveredMethod', data: {cls: 'Svc', name: 'run'}}],
        },
        {
            ...code(`const h = (x: number) => x; export {h};`),
            errors: [{messageId: 'uncoveredFunction', data: {name: 'h'}}],
        },
        {
            ...code(`export default function (x: number) { return x; }`),
            errors: [{messageId: 'uncoveredFunction', data: {name: 'default'}}],
        },
    ],
});

describe('the fixture file is the one every case lints', () => {
    it('is fixtures/file.ts', () => {
        expect(FILE.replace(/\\/g, '/')).toMatch(/addons\/eslint\/fixtures\/file\.ts$/);
    });
});
