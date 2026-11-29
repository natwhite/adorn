/**
 * ADN0503 `installer-present`: parameter constraints and clause decorators are installed by `@Contract()` on the
 * class or `@Validate()` on the method.
 *
 * Decorators record; the installer installs (DEC-014). A constraint on a class with neither is recorded and never
 * runs, and the class is missing from every projection. The runtime reports it once per class in development
 * (the ADN0503 diagnostic, DEC-131); the lint reports it at the method before anything runs. Markers alone
 * (`@Sensitive()` under `@Observe()`) need no installer and are not reported.
 */

import {
    CLAUSES,
    classOf,
    constructorCarriesContract,
    createRule,
    decoratorName,
    decoratorsOf,
    installedScope,
    installerOf,
    isTypeBearing,
    methodName,
    paramDecorators,
    typedOrNot,
    positionalParams,
} from '../utils';

export const installerPresent = createRule({
    name: 'installer-present',
    meta: {
        type: 'problem',
        docs: {
            description:
                'Parameter constraints and clauses sit on a class with @Contract() or a method with @Validate().',
            adornId: 'ADN0503',
        },
        schema: [],
        messages: {
            missing:
                "[ADN0503] '{{method}}' declares {{what}}, but {{cls}} has no @Contract() and the method has no " +
                '@Validate(), so nothing installs it: it is never enforced and is missing from every projection.',
            missingConstructor:
                '[ADN0503] The constructor of {{cls}} declares a constructor contract, but the class has no @Contract(), ' +
                'so nothing installs it: it is never enforced and is missing from every projection (DEC-128).',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typedOrNot(context);
        return {
            MethodDefinition(m) {
                if (m.kind === 'constructor') {
                    if (installerOf(t, classOf(m), 'Contract') || !constructorCarriesContract(t, m)) return;
                    const cls = classOf(m);
                    context.report({
                        node: m.key,
                        messageId: 'missingConstructor',
                        data: {cls: cls && cls.id ? `class ${cls.id.name}` : 'its class'},
                    });
                    return;
                }
                if (m.kind !== 'method' || m.value.type !== 'FunctionExpression') return;
                if (installedScope(t, m)) return;
                const clauses = decoratorsOf(m)
                    .map(d => decoratorName(t, d))
                    .filter((n): n is string => n !== null && CLAUSES.has(n));
                const constrained = positionalParams(m.value.params).some(p =>
                    paramDecorators(p).some(d => isTypeBearing(t, d)),
                );
                if (clauses.length === 0 && !constrained) return;
                const what = [constrained ? 'parameter constraints' : null, ...clauses.map(c => `@${c}`)]
                    .filter(Boolean)
                    .join(' and ');
                const cls = classOf(m);
                const clsName = cls && cls.id ? `class ${cls.id.name}` : 'its class';
                context.report({
                    node: m.key,
                    messageId: 'missing',
                    data: {method: methodName(m), what, cls: clsName},
                });
            },
        };
    },
});
