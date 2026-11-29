/**
 * ADN0008 `optional-matches-ts` and `no-optional-on-required`: TypeScript's optionality and adorn's agree on a
 * contracted method.
 *
 * `optional-matches-ts` (error in both presets):
 * - `b?: T` with no `@Optional()`/`@Default()`: TypeScript lets a caller omit `b` and adorn refuses the omission
 *   (a `?` parameter is counted by `Function.length`, so it is a required position).
 * - a required parameter after an optional one: refused at install (DEC-119's twin of DEC-118's order rule).
 * - with `{defaults: true}` (strict): a TypeScript default with no `@Default()`: enforcement honours it (DEC-086),
 *   but no schema, doc or diff can see the value.
 *
 * `no-optional-on-required` (owner decision T4: warn in recommended, error in strict): `@Optional()`/`@Default()` on
 * a parameter TypeScript requires. No typed caller can omit it, so the marker states a contract the types refuse.
 * The fix adds `?`, when every later parameter is optional too (so the result still compiles, TS1016).
 */

import * as ts from 'typescript';
import type {TSESLint, TSESTree} from '@typescript-eslint/utils';
import {
    createRule,
    decoratorRoot,
    isContractedMethod,
    isRest,
    isTsOptional,
    hasDefault,
    paramBinding,
    paramDecorators,
    paramName,
    typed,
    positionalParams,
} from '../utils';

const markersOf = (t: ReturnType<typeof typed>, p: TSESTree.Parameter): Set<string> =>
    new Set(
        paramDecorators(p)
            .map(d => decoratorRoot(t, d))
            .filter((n): n is string => n !== null),
    );

export const optionalMatchesTs = createRule<
    [{defaults?: boolean}],
    'tsOptional' | 'requiredAfterOptional' | 'defaultUnpublished'
>({
    name: 'optional-matches-ts',
    meta: {
        type: 'problem',
        docs: {
            description:
                "A contracted method's optional parameters are optional to both TypeScript and adorn.",
            adornId: 'ADN0008',
            requiresTypeChecking: true,
        },
        schema: [
            {
                type: 'object',
                properties: {
                    defaults: {
                        type: 'boolean',
                        description: 'Also report a TypeScript default with no @Default().',
                    },
                },
                additionalProperties: false,
            },
        ],
        messages: {
            tsOptional:
                "[ADN0008] '{{name}}' is optional in TypeScript ('?') but not @Optional(): adorn refuses the omitted " +
                'argument the type allows. Add @Optional().',
            requiredAfterOptional:
                "[ADN0008] '{{name}}' is required but follows the optional '{{prev}}': a caller can omit only trailing " +
                'arguments, so it is refused at install (DEC-119).',
            defaultUnpublished:
                "[ADN0008] '{{name}}' has a TypeScript default but no @Default(): enforcement honours it (DEC-086), but no " +
                'schema, doc or diff can see the value. Add @Default(<the same value>).',
        },
    },
    defaultOptions: [{defaults: false}],
    create(context, [options]) {
        const t = typed(context);
        return {
            MethodDefinition(m) {
                if (!isContractedMethod(t, m)) return;
                let previous: string | null = null;
                for (const p of positionalParams(m.value.params)) {
                    if (isRest(p)) continue;
                    const markers = markersOf(t, p);
                    const marked = markers.has('Optional') || markers.has('Default');
                    const id = paramBinding(p);
                    if (id.type === 'Identifier' && id.optional && !marked) {
                        context.report({node: p, messageId: 'tsOptional', data: {name: paramName(p)}});
                    }
                    if (options.defaults && hasDefault(p) && !markers.has('Default')) {
                        context.report({
                            node: p,
                            messageId: 'defaultUnpublished',
                            data: {name: paramName(p)},
                        });
                    }
                    if (marked || isTsOptional(p)) previous = previous ?? paramName(p);
                    else if (previous !== null) {
                        context.report({
                            node: p,
                            messageId: 'requiredAfterOptional',
                            data: {name: paramName(p), prev: previous},
                        });
                    }
                }
            },
        };
    },
});

export const noOptionalOnRequired = createRule({
    name: 'no-optional-on-required',
    meta: {
        type: 'problem',
        docs: {
            description: '@Optional()/@Default() sits on a parameter TypeScript also lets a caller omit.',
            adornId: 'ADN0008',
            requiresTypeChecking: true,
        },
        fixable: 'code',
        schema: [],
        messages: {
            markedButRequired:
                "[ADN0008] '{{name}}' is @{{marker}}() but required in TypeScript: no typed caller can omit it. Make it " +
                "optional ('{{name}}?')" +
                ', or drop the marker.',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typed(context);
        const {checker, services} = t;
        const admitsUndefined = (type: ts.Type): boolean =>
            !!(
                type.flags &
                (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Undefined | ts.TypeFlags.Void)
            ) ||
            (type.isUnion() && type.types.some(admitsUndefined));
        return {
            MethodDefinition(m) {
                if (!isContractedMethod(t, m)) return;
                const params = positionalParams(m.value.params);
                params.forEach((p, index) => {
                    if (isRest(p) || isTsOptional(p)) return;
                    const markers = markersOf(t, p);
                    const marker = markers.has('Optional')
                        ? 'Optional'
                        : markers.has('Default')
                          ? 'Default'
                          : null;
                    if (!marker) return;
                    const id = paramBinding(p);
                    const type = checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(id));
                    if (admitsUndefined(type)) return;
                    const laterOptional = params.slice(index + 1).every(q => isRest(q) || isTsOptional(q));
                    const fixable = id.type === 'Identifier' && p.type === 'Identifier' && laterOptional;
                    context.report({
                        node: p,
                        messageId: 'markedButRequired',
                        data: {name: paramName(p), marker},
                        fix: fixable
                            ? (fixer: TSESLint.RuleFixer) => {
                                  const ident = id as TSESTree.Identifier;
                                  const at = ident.typeAnnotation
                                      ? ident.typeAnnotation.range[0]
                                      : ident.range[1];
                                  return fixer.insertTextBeforeRange([at, at], '?');
                              }
                            : null,
                    });
                });
            },
        };
    },
});
