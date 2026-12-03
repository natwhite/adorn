/**
 * ADN0516 `pure-clauses`: a contract clause only observes (DEC-140; Hence's checkable-code R-18).
 *
 * A precondition or postcondition that writes state changes the behaviour it checks, and behaves differently when
 * the checks are off. The clauses read here are the function literals given to `contract()` / `contract.checked()`
 * as `requires` or `ensures` (bare, in the list, or as `{predicate}`), and to adorn's `@Requires`, `@Ensures` and
 * `@EnabledWhen`. (A class invariant is made of field contracts, not closures.) Reported inside one: an assignment, `++`/`--` or
 * `delete` whose target is declared outside the clause, or is a member of one of the clause's parameters (the
 * caller's argument) or of `this`. Not seen: a mutating method call (`args.push(x)`), a clause given by name rather
 * than written in place, and an effect through a capability or an ambient API (ADN0511 reports the second).
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule, decoratorName, isContractCall, isFunctionLiteral, prop, unwrap} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    resolve,
    SCOPE_SCHEMA,
    within,
    type ScopeOptions,
} from '../effects-scope';

type Clause = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression;

const SPEC_CLAUSES = ['requires', 'ensures'];
const CLAUSE_DECORATORS = new Set(['Requires', 'Ensures', 'EnabledWhen']);

export const pureClauses = createRule<ScopeOptions, 'writes'>({
    name: 'pure-clauses',
    meta: {
        type: 'problem',
        docs: {
            description: 'A contract clause only observes: it writes nothing outside itself.',
            adornId: 'ADN0516',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            writes:
                "[ADN0516] This clause writes '{{name}}': a contract check only observes. A check that changes state " +
                'changes the behaviour it checks, and behaves differently when checks are off.',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, (report, t) => {
            const clauses: Clause[] = [];

            /** A clause written in place: a function literal, or `{predicate: <literal>}`. */
            const collect = (n: TSESTree.Node | null | undefined) => {
                const v = unwrap(n);
                if (!v) return;
                if (isFunctionLiteral(v)) clauses.push(v);
                else if (v.type === 'ArrayExpression') for (const e of v.elements) collect(e);
                else if (v.type === 'ObjectExpression') collect(prop(v, 'predicate')?.value);
            };

            const owner = (n: TSESTree.Node): Clause | undefined => clauses.find(c => within(n, c));

            const written = (target: TSESTree.Node) => {
                const clause = owner(target);
                if (!clause) return;
                let root: TSESTree.Node = unwrap(target);
                const member = root.type === 'MemberExpression';
                while (root.type === 'MemberExpression') root = unwrap(root.object);
                if (root.type === 'ThisExpression') {
                    if (member) report({node: target, messageId: 'writes', data: {name: 'this'}});
                    return;
                }
                if (root.type !== 'Identifier') return;
                const v = resolve(context, root);
                const def = v?.defs[0];
                const outside = !v || !def || !within(def.name, clause);
                const parameter = !!def && def.type === 'Parameter' && def.node === clause;
                if (outside || (member && parameter))
                    report({node: target, messageId: 'writes', data: {name: root.name}});
            };

            return {
                CallExpression(n) {
                    if (!isContractCall(t, n)) return;
                    const spec = unwrap(n.arguments[0]);
                    for (const key of SPEC_CLAUSES) collect(prop(spec, key)?.value);
                },
                Decorator(d) {
                    const name = decoratorName(t, d);
                    if (
                        name === null ||
                        !CLAUSE_DECORATORS.has(name) ||
                        d.expression.type !== 'CallExpression'
                    )
                        return;
                    for (const a of d.expression.arguments) collect(a);
                },
                AssignmentExpression(n) {
                    written(n.left);
                },
                UpdateExpression(n) {
                    written(n.argument);
                },
                UnaryExpression(n) {
                    if (n.operator === 'delete') written(n.argument);
                },
            };
        });
    },
});
