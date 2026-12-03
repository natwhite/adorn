/**
 * ADN0515 `no-recursion`: no function in a file that declares a contracted step calls itself, directly or through
 * other functions of the same file (DEC-140; Hence's checkable-code R-09).
 *
 * Recursion leaves the call depth without a stated bound, so a step's termination and stack use cannot be read from
 * its text. adorn has no way to state a termination measure, so the rule admits none; the fix is a bounded loop.
 *
 * The call graph is the file's own: named function declarations, `const f = () => ...` / `function` expressions
 * (and a named function expression calling its own name), and class methods called as `this.m()` (instance) or
 * `Class.m()` (static). A call inside a nested callback counts as a call by the enclosing named function. Not seen:
 * recursion through another file, through a function value passed around (`apply(f)`), or through a method reached
 * any other way than `this` or the class name.
 */

import type {TSESLint, TSESTree} from '@typescript-eslint/utils';
import {createRule} from '../utils';
import {DEFAULT_SCOPE, effectsScoped, resolve, SCOPE_SCHEMA, type ScopeOptions} from '../effects-scope';

type Fn = TSESTree.FunctionDeclaration | TSESTree.FunctionExpression | TSESTree.ArrowFunctionExpression;

interface Named {
    name: string;
    report: TSESTree.Node;
}

const isFn = (n: TSESTree.Node | null | undefined): n is Fn =>
    !!n &&
    (n.type === 'FunctionDeclaration' ||
        n.type === 'FunctionExpression' ||
        n.type === 'ArrowFunctionExpression');

export const noRecursion = createRule<ScopeOptions, 'recursive'>({
    name: 'no-recursion',
    meta: {
        type: 'problem',
        docs: {
            description:
                'No function beside a contracted step calls itself, directly or through others in the file.',
            adornId: 'ADN0515',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            recursive:
                "[ADN0515] '{{name}}' is recursive{{through}}: its call depth has no stated bound. Write it as a " +
                'bounded loop.',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, report => {
            /** Each named function, by the function node. */
            const named = new Map<Fn, Named>();
            /** The function a variable names. */
            const byVariable = new Map<TSESLint.Scope.Variable, Fn>();
            /** A class method by class, staticness and name. */
            const methods = new Map<TSESTree.Node, Map<string, Fn>>();
            const calls: TSESTree.CallExpression[] = [];

            const declare = (
                fn: Fn,
                name: string,
                at: TSESTree.Node,
                vars: readonly TSESLint.Scope.Variable[],
            ) => {
                named.set(fn, {name, report: at});
                for (const v of vars) byVariable.set(v, fn);
            };
            const methodKey = (isStatic: boolean, name: string) => `${isStatic ? 'static ' : ''}${name}`;

            /** The nearest enclosing named function of a node, and the method it is (if one). */
            const enclosing = (n: TSESTree.Node): Fn | null => {
                for (let p = n.parent; p; p = p.parent) if (isFn(p) && named.has(p)) return p;
                return null;
            };
            const methodOf = (fn: Fn): TSESTree.MethodDefinition | null =>
                fn.parent && fn.parent.type === 'MethodDefinition' ? fn.parent : null;

            const target = (call: TSESTree.CallExpression): Fn | null => {
                const callee = call.callee;
                if (callee.type === 'Identifier') {
                    const v = resolve(context, callee);
                    return v ? (byVariable.get(v) ?? null) : null;
                }
                if (
                    callee.type !== 'MemberExpression' ||
                    callee.computed ||
                    callee.property.type !== 'Identifier'
                )
                    return null;
                const name = callee.property.name;
                if (callee.object.type === 'ThisExpression') {
                    // `this` inside a nested `function` is not the instance; inside an arrow it is.
                    let fn: TSESTree.Node | undefined = call.parent;
                    for (; fn; fn = fn.parent) if (isFn(fn) && fn.type !== 'ArrowFunctionExpression') break;
                    const m = fn && isFn(fn) ? methodOf(fn) : null;
                    if (!m) return null;
                    return methods.get(m.parent.parent)?.get(methodKey(m.static, name)) ?? null;
                }
                if (callee.object.type === 'Identifier') {
                    const v = resolve(context, callee.object);
                    const def = v?.defs[0];
                    if (def && def.type === 'ClassName')
                        return methods.get(def.node)?.get(methodKey(true, name)) ?? null;
                }
                return null;
            };

            return {
                FunctionDeclaration(n) {
                    if (n.id) declare(n, n.id.name, n.id, context.sourceCode.getDeclaredVariables(n));
                },
                FunctionExpression(n) {
                    const m = methodOf(n);
                    if (
                        m &&
                        m.key.type !== 'PrivateIdentifier' &&
                        !m.computed &&
                        m.key.type === 'Identifier'
                    ) {
                        const cls = m.parent.parent;
                        if (!methods.has(cls)) methods.set(cls, new Map());
                        methods.get(cls)!.set(methodKey(m.static, m.key.name), n);
                        declare(n, m.key.name, m.key, []);
                    } else if (n.id) {
                        declare(n, n.id.name, n.id, context.sourceCode.getDeclaredVariables(n));
                    }
                },
                VariableDeclarator(n) {
                    if (n.id.type === 'Identifier' && isFn(n.init) && !named.has(n.init))
                        declare(n.init, n.id.name, n.id, context.sourceCode.getDeclaredVariables(n));
                },
                CallExpression(n) {
                    calls.push(n);
                },
                'Program:exit'() {
                    const edges = new Map<Fn, Set<Fn>>();
                    for (const call of calls) {
                        const from = enclosing(call);
                        if (!from) continue;
                        const to = target(call);
                        if (!to) continue;
                        if (!edges.has(from)) edges.set(from, new Set());
                        edges.get(from)!.add(to);
                    }
                    // Tarjan's strongly connected components; a component of two or more, or a self-call, recurses.
                    let index = 0;
                    const idx = new Map<Fn, number>();
                    const low = new Map<Fn, number>();
                    const stack: Fn[] = [];
                    const on = new Set<Fn>();
                    const visit = (v: Fn) => {
                        idx.set(v, index);
                        low.set(v, index++);
                        stack.push(v);
                        on.add(v);
                        for (const w of edges.get(v) ?? []) {
                            if (!idx.has(w)) {
                                visit(w);
                                low.set(v, Math.min(low.get(v)!, low.get(w)!));
                            } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
                        }
                        if (low.get(v) !== idx.get(v)) return;
                        const component: Fn[] = [];
                        let w: Fn;
                        do {
                            w = stack.pop()!;
                            on.delete(w);
                            component.push(w);
                        } while (w !== v);
                        if (component.length === 1 && !edges.get(v)?.has(v)) return;
                        component.sort((a, b) => a.range[0] - b.range[0]);
                        for (const fn of component) {
                            const others = component
                                .filter(o => o !== fn)
                                .map(o => `'${named.get(o)!.name}'`);
                            report({
                                node: named.get(fn)!.report,
                                messageId: 'recursive',
                                data: {
                                    name: named.get(fn)!.name,
                                    through: others.length ? ` (through ${others.join(', ')})` : '',
                                },
                            });
                        }
                    };
                    for (const fn of named.keys()) if (!idx.has(fn)) visit(fn);
                },
            };
        });
    },
});
