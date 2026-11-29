/**
 * ADN0506 `contract-coverage`: every exported function, and every public method of an exported class, that takes
 * input carries a contract (owner decision T6).
 *
 * On in `strict` for every export of the linted files, off in `recommended`; `boundary(globs)` turns it on for the
 * given files only. A function is covered when it is a `contract()`/`contract.checked()` call; a method when adorn
 * installs a contract on it (`@Contract()` on the class or `@Validate()` on the method, plus a typed parameter, a
 * marker or a clause). Functions and methods with no parameters take no input and are skipped, as are
 * constructors (a constructor contract is optional: `@Contract()` wraps a class whose constructor is uncontracted
 * for its field invariant alone, DEC-127/128), accessors, overload signatures, private and `#` members.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {
    createRule,
    isContractCall,
    isContractedMethod,
    isFunctionLiteral,
    methodName,
    typedOrNot,
    unwrap,
    positionalParams,
} from '../utils';

type Declared = TSESTree.ProgramStatement | TSESTree.ExportDefaultDeclaration['declaration'];

export const contractCoverage = createRule({
    name: 'contract-coverage',
    meta: {
        type: 'suggestion',
        docs: {
            description:
                'Every exported function and public method of an exported class that takes input has a contract.',
            adornId: 'ADN0506',
        },
        schema: [],
        messages: {
            uncoveredFunction:
                "[ADN0506] Exported function '{{name}}' takes input but has no contract. Wrap it in contract({params: " +
                '[...]}, ...), or say why not: // eslint-disable-next-line adorn/contract-coverage -- <why>.',
            uncoveredMethod:
                "[ADN0506] Public method '{{cls}}.{{name}}' of an exported class takes input but has no contract. Type " +
                'its parameters and add @Contract() to the class (or @Validate() to the method).',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typedOrNot(context);
        if (context.filename.endsWith('.d.ts')) return {};

        function checkClass(
            cls: TSESTree.ClassDeclaration | TSESTree.ClassExpression,
            fallbackName: string,
        ): void {
            if (cls.declare) return;
            const clsName = cls.id ? cls.id.name : fallbackName;
            for (const member of cls.body.body) {
                if (member.type !== 'MethodDefinition' || member.kind !== 'method') continue;
                if (
                    member.key.type === 'PrivateIdentifier' ||
                    member.accessibility === 'private' ||
                    member.accessibility === 'protected'
                )
                    continue;
                if (
                    member.value.type !== 'FunctionExpression' ||
                    positionalParams(member.value.params).length === 0
                )
                    continue;
                if (isContractedMethod(t, member)) continue;
                context.report({
                    node: member.key,
                    messageId: 'uncoveredMethod',
                    data: {cls: clsName, name: methodName(member)},
                });
            }
        }

        function checkFunctionLike(
            node: TSESTree.Node,
            name: string,
            value: TSESTree.Node | null | undefined,
        ): void {
            const v = unwrap(value);
            if (!v) return;
            if (v.type === 'CallExpression' && isContractCall(t, v)) return;
            if (isFunctionLiteral(v) && positionalParams(v.params).length > 0)
                context.report({node, messageId: 'uncoveredFunction', data: {name}});
            if (v.type === 'ClassExpression') checkClass(v, name);
        }

        function checkDeclaration(decl: Declared | null | undefined, exportedName?: string): void {
            if (!decl) return;
            switch (decl.type) {
                case 'FunctionDeclaration':
                    if (positionalParams(decl.params).length > 0) {
                        context.report({
                            node: decl.id ?? decl,
                            messageId: 'uncoveredFunction',
                            data: {name: decl.id?.name ?? exportedName ?? 'default'},
                        });
                    }
                    return;
                case 'ClassDeclaration':
                    checkClass(decl, exportedName ?? 'default');
                    return;
                case 'VariableDeclaration':
                    if (decl.declare) return;
                    for (const d of decl.declarations) {
                        if (d.id.type === 'Identifier') checkFunctionLike(d.id, d.id.name, d.init);
                    }
                    return;
                default:
                    if (
                        decl.type === 'ArrowFunctionExpression' ||
                        decl.type === 'FunctionExpression' ||
                        decl.type === 'CallExpression' ||
                        decl.type === 'ClassExpression'
                    ) {
                        checkFunctionLike(decl, exportedName ?? 'default', decl);
                    }
            }
        }

        return {
            Program(program) {
                // Local declarations by name, for `export {a, b as c}` lists.
                const locals = new Map<string, Declared>();
                for (const s of program.body) {
                    const inner = s.type === 'ExportNamedDeclaration' && s.declaration ? s.declaration : s;
                    if (
                        (inner.type === 'FunctionDeclaration' || inner.type === 'ClassDeclaration') &&
                        inner.id
                    )
                        locals.set(inner.id.name, inner);
                    if (inner.type === 'VariableDeclaration') {
                        for (const d of inner.declarations)
                            if (d.id.type === 'Identifier') locals.set(d.id.name, inner);
                    }
                }
                const done = new Set<Declared>();
                for (const s of program.body) {
                    if (s.type === 'ExportNamedDeclaration') {
                        if (s.exportKind === 'type') continue;
                        if (s.declaration) {
                            done.add(s.declaration);
                            checkDeclaration(s.declaration);
                        } else if (!s.source) {
                            for (const spec of s.specifiers) {
                                if (spec.local.type !== 'Identifier' || spec.exportKind === 'type') continue;
                                const decl = locals.get(spec.local.name);
                                if (!decl || done.has(decl)) continue;
                                done.add(decl);
                                checkDeclaration(decl);
                            }
                        }
                    } else if (s.type === 'ExportDefaultDeclaration') {
                        const d = s.declaration;
                        if (d.type === 'Identifier') {
                            const decl = locals.get(d.name);
                            if (decl && !done.has(decl)) {
                                done.add(decl);
                                checkDeclaration(decl);
                            }
                        } else {
                            checkDeclaration(d, 'default');
                        }
                    }
                }
            },
        };
    },
});
