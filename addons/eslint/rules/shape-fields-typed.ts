/**
 * ADN0010 `shape-fields-typed`: a class used as a shape (`@Shape(C)`, `ObjectContracts.Shape(C)`,
 * `Enforce.shape(C)`) declares every instance field with a field decorator.
 *
 * `@Shape` is exact by default and its key set is the decorated fields (DEC-116), so an undecorated field the class
 * declares is a key the shape refuses: a value built from the class itself fails its own shape. Fields reached
 * through `extends` count. Under `{extra: 'allow'}` undeclared keys pass, so the rule is silent there.
 */

import * as ts from 'typescript';
import {adornPath, createRule, isFieldTypeBearing, setsLiteral, typed} from '../utils';

export const shapeFieldsTyped = createRule({
    name: 'shape-fields-typed',
    meta: {
        type: 'problem',
        docs: {
            description:
                'A class used as an exact @Shape declares every instance field with a field decorator (DEC-116).',
            adornId: 'ADN0010',
            requiresTypeChecking: true,
        },
        schema: [],
        messages: {
            untypedField:
                "[ADN0010] Shape({{cls}}): field '{{field}}'{{via}} has no field decorator, so the exact shape refuses a " +
                "key the class declares (DEC-116). Decorate it, or pass {extra: 'allow'}.",
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typed(context);
        const {checker, services} = t;

        function classDeclarationOf(sym: ts.Symbol | undefined): ts.ClassLikeDeclaration | undefined {
            if (!sym) return undefined;
            if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
            return (sym.declarations || []).find(ts.isClassLike);
        }

        /** The class and its `extends` chain, nearest first. */
        function chain(decl: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration[] {
            const out: ts.ClassLikeDeclaration[] = [];
            let cur: ts.ClassLikeDeclaration | undefined = decl;
            while (cur && !out.includes(cur)) {
                out.push(cur);
                const ext: ts.ExpressionWithTypeArguments | undefined = cur.heritageClauses?.find(
                    h => h.token === ts.SyntaxKind.ExtendsKeyword,
                )?.types[0];
                cur = ext ? classDeclarationOf(checker.getSymbolAtLocation(ext.expression)) : undefined;
            }
            return out;
        }

        return {
            CallExpression(node) {
                const name = adornPath(t, node.callee);
                if (name === null) return;
                const last = name.split('.').pop();
                if (last !== 'Shape' && last !== 'shape') return;
                const arg = node.arguments[0];
                if (!arg || arg.type !== 'Identifier') return;
                if (setsLiteral(node.arguments[1], 'extra', 'allow')) return;
                const decl = classDeclarationOf(
                    checker.getSymbolAtLocation(services.esTreeNodeToTSNodeMap.get(arg)),
                );
                if (!decl) return;
                // A field is typed when a declaration of it anywhere on the chain is decorated (the DEC-021 union).
                const fields = new Map<string, {typed: boolean; owner: ts.ClassLikeDeclaration}>();
                for (const cls of chain(decl)) {
                    for (const member of cls.members) {
                        if (!ts.isPropertyDeclaration(member)) continue;
                        if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) continue;
                        const field = member.name.getText();
                        const ds = ts.canHaveDecorators(member) ? ts.getDecorators(member) || [] : [];
                        const isTyped = ds.some(d => isFieldTypeBearing(checker, d.expression));
                        const known = fields.get(field);
                        if (known) known.typed = known.typed || isTyped;
                        else fields.set(field, {typed: isTyped, owner: cls});
                    }
                }
                for (const [field, {typed: isTyped, owner}] of fields) {
                    if (isTyped) continue;
                    const via =
                        owner === decl
                            ? ''
                            : ` (inherited from ${owner.name ? owner.name.getText() : 'a base class'})`;
                    context.report({node: arg, messageId: 'untypedField', data: {cls: arg.name, field, via}});
                }
            },
        };
    },
});
