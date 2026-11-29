/**
 * ADN0001 `typed-parameters`: every parameter of a contracted method carries a type-bearing decorator (DEC-119).
 *
 * The runtime refuses an untyped position it can see as data (a hole below the signature, a marker-only position,
 * a position `Function.length` counts). A defaulted or rest parameter past the signature is invisible as data, so
 * the runtime only reports it through the name-parse diagnostic (the same ADN0001 code, DEC-131). The compiler's
 * AST sees every parameter, so the lint closes that gap.
 *
 * Type-bearing is read from adorn's declared type (`AdornParameterDecoratorFn`), so markers (`@Optional()`,
 * `@Default()`, `@Sensitive()`, `@Describe()`, `@Telemetry`) never count, by their own types, not by a name table.
 *
 * A contracted constructor (DEC-128: a constructor parameter constraint or a class-level `@Requires`/`@Ensures`
 * under `@Contract()`) is checked the same way. Its contract is own-scoped, so no inherited type counts.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {
    classOf,
    createRule,
    inheritedParameterTyped,
    installerOf,
    isContractedConstructor,
    isContractedMethod,
    isRest,
    isTypeBearing,
    methodName,
    paramDecorators,
    paramName,
    setsLiteral,
    typed,
    positionalParams,
} from '../utils';

export const typedParameters = createRule({
    name: 'typed-parameters',
    meta: {
        type: 'problem',
        docs: {
            description: 'Every parameter of a contracted method carries a type-bearing decorator (DEC-119).',
            adornId: 'ADN0001',
            requiresTypeChecking: true,
        },
        schema: [],
        messages: {
            untyped:
                "[ADN0001] Parameter '{{name}}' of contracted method '{{method}}' has no type-bearing decorator, so it is " +
                'past the signature and a call passing it is refused (DEC-119). Type it (a constraint, or @Defined() for ' +
                'any value; with @Optional() if it may be absent).',
            rest:
                "[ADN0001] Rest parameter '{{name}}' of contracted method '{{method}}' collects arguments past the " +
                "signature, which are refused (DEC-115). Declare the positions it takes, or opt out with extraArgs: 'allow'.",
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typed(context);
        const allows = (d: TSESTree.Decorator | undefined): boolean =>
            !!d &&
            d.expression.type === 'CallExpression' &&
            setsLiteral(d.expression.arguments[0], 'extraArgs', 'allow');
        return {
            MethodDefinition(m) {
                const constructor = isContractedConstructor(t, m);
                if (!constructor && !isContractedMethod(t, m)) return;
                const method = methodName(m);
                const allowed =
                    allows(installerOf(t, m, 'Validate')) || allows(installerOf(t, classOf(m), 'Contract'));
                positionalParams(m.value.params).forEach((p, index) => {
                    if (isRest(p)) {
                        if (!allowed)
                            context.report({node: p, messageId: 'rest', data: {name: paramName(p), method}});
                        return;
                    }
                    if (paramDecorators(p).some(d => isTypeBearing(t, d))) return;
                    if (!constructor && inheritedParameterTyped(t, m, index)) return;
                    context.report({node: p, messageId: 'untyped', data: {name: paramName(p), method}});
                });
            },
        };
    },
});
