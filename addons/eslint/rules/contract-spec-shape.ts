/**
 * ADN0502 `contract-spec-shape`: a `contract()`/`contract.checked()` params list is typed slots that match the
 * function (DEC-115, DEC-118).
 *
 * The declaration-time refusals (`null`, `undefined`, a hole, a closure, a bare array, a required slot after an
 * optional one) move to the editor; the signature mismatches the runtime cannot see as data move to CI: a function
 * declaring more parameters than slots (DEC-115 refuses every call passing the extra ones), and a TypeScript-optional or defaulted parameter on a required slot (the default can never
 * apply; at run time only the ADN0502 diagnostic, which reads `Function.length`, DEC-131).
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {
    createRule,
    isContractCall,
    isFunctionLiteral,
    isRest,
    isTsOptional,
    paramName,
    prop,
    setsLiteral,
    typedOrNot,
    unwrap,
    positionalParams,
} from '../utils';

const slotIsOptional = (el: TSESTree.Node): boolean => {
    const o = prop(unwrap(el), 'optional');
    return !!o && o.value.type === 'Literal' && o.value.value === true;
};

export const contractSpecShape = createRule({
    name: 'contract-spec-shape',
    meta: {
        type: 'problem',
        docs: {
            description: 'contract() params are typed slots matching the function (DEC-115, DEC-118).',
            adornId: 'ADN0502',
        },
        schema: [],
        messages: {
            nullSlot:
                '[ADN0502] params[{{i}}] is null: every slot is typed (DEC-118). Use a descriptor, Contracts.defined() for ' +
                'any value, or {descriptor: Contracts.defined(), optional: true} for the old meaning.',
            hole: '[ADN0502] params[{{i}}] is a hole: every slot is typed (DEC-118).',
            undefinedSlot: '[ADN0502] params[{{i}}] is undefined: every slot is typed (DEC-118).',
            closureSlot:
                '[ADN0502] params[{{i}}] is a closure, not a descriptor (DEC-118). Wrap a check with defineConstraint, or ' +
                'use a descriptor.',
            bareStack: '[ADN0502] params[{{i}}] is a bare array; a stack is {descriptor: [a, b]} (DEC-118).',
            requiredAfterOptional:
                '[ADN0502] params[{{i}}] is required but follows the optional params[{{j}}]: a caller can omit only ' +
                'trailing arguments (DEC-118).',
            short:
                '[ADN0502] The function declares {{n}} parameters but params has {{m}} slots, so every call passing the ' +
                "others is refused (DEC-115). Give each parameter a slot, or pass extraArgs: 'allow'.",
            optionalMismatch:
                "[ADN0502] Parameter '{{name}}' is optional in TypeScript but params[{{i}}] is a required slot, so its " +
                'default can never apply. Make the slot {descriptor, optional: true}.',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typedOrNot(context);
        return {
            CallExpression(node) {
                if (!isContractCall(t, node)) return;
                const spec = unwrap(node.arguments[0]);
                const params = prop(spec, 'params');
                if (!params) return;
                const list = unwrap(params.value);
                if (list.type !== 'ArrayExpression') return;
                const els = list.elements;
                let firstOptional = -1;
                els.forEach((raw, i) => {
                    if (raw === null) return context.report({node: list, messageId: 'hole', data: {i}});
                    const el = unwrap(raw);
                    if (el.type === 'Literal' && el.value === null)
                        return context.report({node: raw, messageId: 'nullSlot', data: {i}});
                    if (el.type === 'Identifier' && el.name === 'undefined') {
                        return context.report({node: raw, messageId: 'undefinedSlot', data: {i}});
                    }
                    if (isFunctionLiteral(el))
                        return context.report({node: raw, messageId: 'closureSlot', data: {i}});
                    if (el.type === 'ArrayExpression')
                        return context.report({node: raw, messageId: 'bareStack', data: {i}});
                    if (el.type === 'SpreadElement') return;
                    if (slotIsOptional(el)) {
                        if (firstOptional < 0) firstOptional = i;
                    } else if (firstOptional >= 0) {
                        context.report({
                            node: raw,
                            messageId: 'requiredAfterOptional',
                            data: {i, j: firstOptional},
                        });
                    }
                });
                if (els.some(e => e && e.type === 'SpreadElement')) return;
                const fn = unwrap(node.arguments[1]);
                if (!isFunctionLiteral(fn)) return;
                const fixed = positionalParams(fn.params).filter(p => !isRest(p));
                const allowsExtra = setsLiteral(spec, 'extraArgs', 'allow');
                // More slots than parameters is not reported: a function may validate a trailing input it no longer
                // reads (a version kept for its callers), and every slot is still enforced.
                if (fixed.length > els.length && !allowsExtra) {
                    context.report({node: list, messageId: 'short', data: {n: fixed.length, m: els.length}});
                }
                fixed.forEach((p, i) => {
                    const el = els[i];
                    if (!el || el.type === 'SpreadElement') return;
                    const slot = unwrap(el);
                    if (slot.type === 'Literal' && slot.value === null) return;
                    if (isTsOptional(p) && !slotIsOptional(slot)) {
                        context.report({
                            node: el,
                            messageId: 'optionalMismatch',
                            data: {name: paramName(p), i},
                        });
                    }
                });
            },
        };
    },
});
