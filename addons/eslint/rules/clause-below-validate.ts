/**
 * ADN0501 `clause-below-validate`: a clause decorator written above `@Validate()` is never enforced.
 *
 * Method decorators apply bottom-up, so a `@Requires`/`@Ensures`/`@Returns`/`@EnabledWhen` above `@Validate()`
 * records after `@Validate()` has installed the wrapper (`ContractInstaller.ts`, FINAL-REVIEW-A F2b). The fix is a
 * reorder, so the rule moves the decorator below `@Validate()`.
 */

import {CLAUSES, createRule, decoratorName, decoratorsOf, typedOrNot} from '../utils';

export const clauseBelowValidate = createRule({
    name: 'clause-below-validate',
    meta: {
        type: 'problem',
        docs: {
            description:
                'A clause decorator above @Validate() records after the install and is never enforced.',
            adornId: 'ADN0501',
        },
        fixable: 'code',
        schema: [],
        messages: {
            above:
                '[ADN0501] @{{clause}} sits above @Validate(): it records after @Validate() installs, so it is never ' +
                'enforced. Move it below @Validate(), or use class-level @Contract().',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typedOrNot(context);
        const sourceCode = context.sourceCode;
        return {
            MethodDefinition(m) {
                const ds = decoratorsOf(m);
                const vi = ds.findIndex(d => decoratorName(t, d) === 'Validate');
                if (vi < 0) return;
                const validate = ds[vi];
                for (const d of ds.slice(0, vi)) {
                    const name = decoratorName(t, d);
                    if (name === null || !CLAUSES.has(name)) continue;
                    context.report({
                        node: d,
                        messageId: 'above',
                        data: {clause: name},
                        // Move the clause to just below @Validate(): delete it (with its line break) and re-insert it
                        // after @Validate() on its own line, at @Validate()'s indentation.
                        fix(fixer) {
                            const text = sourceCode.getText(d);
                            const nextToken = sourceCode.getTokenAfter(d, {includeComments: true});
                            const removeEnd = nextToken ? nextToken.range[0] : d.range[1];
                            const line = sourceCode.lines[validate.loc.start.line - 1];
                            const indent = line.slice(0, validate.loc.start.column);
                            const onOwnLine = line.slice(0, validate.loc.start.column).trim() === '';
                            return [
                                fixer.removeRange([d.range[0], removeEnd]),
                                fixer.insertTextAfter(
                                    validate,
                                    onOwnLine ? `\n${indent}${text}` : ` ${text}`,
                                ),
                            ];
                        },
                    });
                }
            },
        };
    },
});
