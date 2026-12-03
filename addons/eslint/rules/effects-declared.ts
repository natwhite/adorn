/**
 * ADN0517 `effects-declared`: every contracted step in the file states its effects (DEC-140; Hence's checkable-code
 * R-13).
 *
 * An absent `effects` states nothing: the frame rule is not checked for that step and its effect set is unknown
 * (Adorn DEC-139, "an absent `effects` states nothing"). In a file under the effects preset, "has effects" is the
 * exception that is declared, so a step with none says `effects: []`. Reported: a `contract()` / `contract.checked()`
 * spec written in place with no `effects` member, and a contracted method (DEC-132's meaning) with no `@Effects`.
 * Not reported: a spec built elsewhere or holding a spread (the lint cannot read its members), and a constructor
 * contract (`@Effects` applies to methods).
 */

import {
    createRule,
    decoratorName,
    decoratorsOf,
    isContractCall,
    isContractedMethod,
    methodName,
    prop,
    unwrap,
} from '../utils';
import {DEFAULT_SCOPE, effectsScoped, SCOPE_SCHEMA, type ScopeOptions} from '../effects-scope';

export const effectsDeclared = createRule<ScopeOptions, 'spec' | 'method'>({
    name: 'effects-declared',
    meta: {
        type: 'problem',
        docs: {
            description: 'Every contracted step states its effects (`effects: []` for none).',
            adornId: 'ADN0517',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            spec:
                '[ADN0517] This contract states nothing about effects, so the frame rule is not checked for it and its ' +
                'effect set is unknown. Add `effects: [...]` (`effects: []` for a step with none).',
            method:
                "[ADN0517] '{{method}}' is contracted but states nothing about effects, so the frame rule is not " +
                'checked for it and its effect set is unknown. Add `@Effects([...])` (`@Effects([])` for none).',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, (report, t) => ({
            CallExpression(n) {
                if (!isContractCall(t, n)) return;
                const spec = unwrap(n.arguments[0]);
                if (!spec || spec.type !== 'ObjectExpression') return;
                if (spec.properties.some(p => p.type === 'SpreadElement')) return;
                if (!prop(spec, 'effects')) report({node: n.callee, messageId: 'spec'});
            },
            MethodDefinition(m) {
                if (!isContractedMethod(t, m)) return;
                if (decoratorsOf(m).some(d => decoratorName(t, d) === 'Effects')) return;
                report({node: m.key, messageId: 'method', data: {method: methodName(m)}});
            },
        }));
    },
});
