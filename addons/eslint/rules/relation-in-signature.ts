/**
 * ADN0005 `relation-in-signature`: a relation reference `Arg(i, ...path)` names a parameter of the signature and a
 * property its TypeScript type has.
 *
 * The signature of a `contract()` function is its `params` list (DEC-115); of a decorated method, its declared
 * parameters. Under an exact signature (the default) an argument past it is `undefined` in every accepted call, so a
 * clause reading it is decided by absence alone: the runtime refuses it at declaration (DEC-118 F4b, DEC-119), and
 * the lint says so in the editor. Under `extraArgs: 'allow'` the argument is real, so the index is not checked.
 * The path is checked against the parameter's type through the checker (`getProperty`), since adorn has no data
 * for a TypeScript type.
 */

import * as ts from 'typescript';
import type {TSESTree} from '@typescript-eslint/utils';
import {
    adornPath,
    classOf,
    createRule,
    decoratorName,
    decoratorsOf,
    isContractCall,
    isFunctionLiteral,
    isRest,
    paramBinding,
    prop,
    setsLiteral,
    typed,
    unwrap,
    positionalParams,
} from '../utils';

type Signature = {count: number; params: (TSESTree.Parameter | undefined)[]; rest: boolean};

export const relationInSignature = createRule({
    name: 'relation-in-signature',
    meta: {
        type: 'problem',
        docs: {
            description: 'Arg(i, ...path) names a parameter of the signature and a property its type has.',
            adornId: 'ADN0005',
            requiresTypeChecking: true,
        },
        schema: [],
        messages: {
            past:
                '[ADN0005] Arg({{i}}) is past the signature ({{n}} parameters): that argument is undefined in every ' +
                "accepted call, so the clause is decided by absence alone. Give it a parameter, or pass extraArgs: 'allow'.",
            path: "[ADN0005] Arg({{i}}, ...): '{{segment}}' is not a property of '{{type}}'.",
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typed(context);
        const {checker, services} = t;

        const decoratorAllows = (ds: TSESTree.Decorator[]): boolean =>
            ds.some(d => {
                const name = decoratorName(t, d);
                return (
                    (name === 'Contract' || name === 'Validate') &&
                    d.expression.type === 'CallExpression' &&
                    setsLiteral(d.expression.arguments[0], 'extraArgs', 'allow')
                );
            });

        function signatureFor(node: TSESTree.Node): Signature | null {
            for (let a = node.parent; a; a = a.parent) {
                if (a.type === 'Decorator' && a.parent && a.parent.type === 'MethodDefinition') {
                    const m = a.parent;
                    if (decoratorAllows(decoratorsOf(m)) || decoratorAllows(decoratorsOf(classOf(m))))
                        return null;
                    const params = positionalParams(m.value.params);
                    return {count: params.filter(p => !isRest(p)).length, params, rest: params.some(isRest)};
                }
                if (a.type === 'CallExpression' && isContractCall(t, a)) {
                    const spec = unwrap(a.arguments[0]);
                    if (setsLiteral(spec, 'extraArgs', 'allow')) return null;
                    const ps = prop(spec, 'params');
                    const fn = unwrap(a.arguments[1]);
                    const fnParams = isFunctionLiteral(fn) ? positionalParams(fn.params) : [];
                    if (!ps) return {count: 0, params: [], rest: false};
                    const list = unwrap(ps.value);
                    if (
                        list.type !== 'ArrayExpression' ||
                        list.elements.some(e => e && e.type === 'SpreadElement')
                    )
                        return null;
                    // DEC-115: the signature of a contract() function is its params list, not the function's own.
                    return {
                        count: list.elements.length,
                        params: list.elements.map((_, i) => fnParams[i]),
                        rest: false,
                    };
                }
            }
            return null;
        }

        const isArgRef = (name: string | null): boolean =>
            name !== null && (name === 'Arg' || name.endsWith('.Arg') || name === 'Contracts.relation.arg');

        return {
            CallExpression(node) {
                if (!isArgRef(adornPath(t, node.callee))) return;
                const first = node.arguments[0];
                if (!first || first.type !== 'Literal' || typeof first.value !== 'number') return;
                const signature = signatureFor(node);
                if (!signature) return;
                const i = first.value;
                if (i >= signature.count && !signature.rest) {
                    context.report({node, messageId: 'past', data: {i, n: signature.count}});
                    return;
                }
                const p = signature.params[i];
                if (!p || isRest(p)) return;
                let type = checker.getNonNullableType(
                    checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(paramBinding(p))),
                );
                for (const seg of node.arguments.slice(1)) {
                    if (seg.type !== 'Literal') return;
                    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
                    if (typeof seg.value === 'number') {
                        const element = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
                        if (!element) return;
                        type = checker.getNonNullableType(element);
                        continue;
                    }
                    if (type.isUnion()) return; // a property of some members only: not decided here
                    const property = type.getProperty(String(seg.value));
                    if (!property) {
                        const indexed = checker.getIndexTypeOfType(type, ts.IndexKind.String);
                        if (indexed) {
                            type = checker.getNonNullableType(indexed);
                            continue;
                        }
                        context.report({
                            node: seg,
                            messageId: 'path',
                            data: {i, segment: String(seg.value), type: checker.typeToString(type)},
                        });
                        return;
                    }
                    type = checker.getNonNullableType(
                        checker.getTypeOfSymbolAtLocation(property, services.esTreeNodeToTSNodeMap.get(seg)),
                    );
                }
            },
        };
    },
});
