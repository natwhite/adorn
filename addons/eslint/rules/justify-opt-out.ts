/**
 * ADN0099 `justify-opt-out`: an opt-out of a strict default says why, in an `adorn-allow: <reason>` comment
 * (DEC-133).
 *
 * adorn is strict by default with explicit opt-outs (`{extra: 'allow'}`, `extraArgs: 'allow'`,
 * `disableGuardEnforcement(...)`). The reason lives in a comment the lint checks, never in the contract: a stored
 * reason would be a second spelling of one meaning (DEC-114) and would show up in snapshots and diffs. A
 * `// eslint-disable` of an `adorn/` rule is an opt-out too, so it needs ESLint's own `-- <reason>` description.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {adornPath, createRule, hasAllowReason, hasNearbyComment, typedOrNot} from '../utils';

const OPT_OUT_KEYS = new Set(['extra', 'extraArgs']);
const DISABLE_RE = /^\s*eslint-disable(?:-next-line|-line)?\s+([\s\S]*)$/;
const EMPTY_ALLOW_RE = /adorn-allow\s*:\s*$/m;

export const justifyOptOut = createRule({
    name: 'justify-opt-out',
    meta: {
        type: 'suggestion',
        docs: {
            description:
                'An opt-out of a strict default carries an `adorn-allow: <reason>` comment (DEC-133).',
            adornId: 'ADN0099',
        },
        schema: [],
        messages: {
            unjustified:
                '[ADN0099] {{what}} opts out of a strict default without a reason. Add a comment on the line or the line ' +
                'above: // adorn-allow: <why>.',
            commentedNoMarker:
                "[ADN0099] {{what}} opts out of a strict default; the comment next to it has no 'adorn-allow: <why>' " +
                'reason marker.',
            emptyReason: "[ADN0099] 'adorn-allow:' needs a reason after the colon.",
            disableWithoutReason:
                '[ADN0099] This eslint-disable of {{rules}} has no reason. Add one after the rule list: -- <why>.',
        },
    },
    defaultOptions: [],
    create(context) {
        const t = typedOrNot(context);
        const sourceCode = context.sourceCode;

        function check(node: TSESTree.Node, what: string): void {
            if (hasAllowReason(sourceCode, node)) return;
            context.report({
                node,
                messageId: hasNearbyComment(sourceCode, node) ? 'commentedNoMarker' : 'unjustified',
                data: {what},
            });
        }

        return {
            Program() {
                for (const comment of sourceCode.getAllComments()) {
                    if (EMPTY_ALLOW_RE.test(comment.value))
                        context.report({loc: comment.loc, messageId: 'emptyReason'});
                    const m = DISABLE_RE.exec(comment.value);
                    if (!m) continue;
                    const [list, reason] = m[1].split(/\s--\s|\s--$/);
                    const rules = list
                        .split(',')
                        .map(r => r.trim())
                        .filter(r => r.startsWith('adorn/'));
                    if (rules.length === 0) continue;
                    if (reason !== undefined && reason.trim().length > 0) continue;
                    context.report({
                        loc: comment.loc,
                        messageId: 'disableWithoutReason',
                        data: {rules: rules.join(', ')},
                    });
                }
            },
            Property(p) {
                if (p.computed || p.key.type !== 'Identifier' || !OPT_OUT_KEYS.has(p.key.name)) return;
                if (p.value.type !== 'Literal' || p.value.value !== 'allow') return;
                // Only an options object handed straight to an adorn call (`Fields`, `Shape`, `contract`, `@Contract`).
                let obj: TSESTree.Node = p.parent;
                while (
                    obj.parent &&
                    (obj.parent.type === 'TSAsExpression' || obj.parent.type === 'TSSatisfiesExpression')
                )
                    obj = obj.parent;
                const call = obj.parent;
                if (
                    !call ||
                    call.type !== 'CallExpression' ||
                    !call.arguments.includes(obj as TSESTree.CallExpressionArgument)
                )
                    return;
                if (adornPath(t, call.callee) === null) return;
                check(p, `${p.key.name}: 'allow'`);
            },
            CallExpression(node) {
                const name = adornPath(t, node.callee);
                if (name === 'disableGuardEnforcement') check(node, 'disableGuardEnforcement()');
            },
        };
    },
});
