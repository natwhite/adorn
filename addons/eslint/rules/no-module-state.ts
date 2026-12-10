/**
 * ADN0513 `no-module-state`: no hidden mutable state beside a contracted step (DEC-140; Hence's checkable-code R-16,
 * §5 point 3).
 *
 * Module-level and static state is read and written by every call, and no capability mediates it, so a step that
 * touches it has an effect the contract cannot state. Reported: a module-level `let` or `var`; a `static` field that
 * is not `readonly`; a write (assignment, `++`/`--`, `delete`) from inside a function through a module-level binding
 * (`cache.last = x`, `Config.debug = true`); a write to the global object or a built-in (`globalThis.x = 1`,
 * `Array.prototype.f = ...`) anywhere; and, from inside a function, a call through a module-level binding of a method
 * that changes a built-in collection in place (`cache.set(k, v)`, `list.push(x)`, `seen.add(x)`, `q.shift()`; the
 * names in `MUTATING_METHODS`, DEC-175, Hence REVIEW-47 finding 3), whatever the receiver's type, which the rule does
 * not read. Not seen: a method of another name that changes its receiver (a class's own `record(x)`), a collection
 * reached as a value (`const m = cache; m.set(...)` inside the function, `f(cache)`), and state held in another module.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule, unwrap} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    GLOBAL_OBJECTS,
    resolve,
    SCOPE_SCHEMA,
    type ScopeOptions,
} from '../effects-scope';

type MessageIds = 'moduleBinding' | 'staticField' | 'moduleWrite' | 'globalWrite' | 'moduleMutation';

/**
 * The methods that change a built-in collection in place (DEC-175): `Map` and `Set` (`set`, `add`, `delete`, `clear`),
 * arrays (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`), and typed arrays'
 * `set`. Called through a module-level binding from inside a function, each is a write to state every call shares.
 */
export const MUTATING_METHODS: ReadonlySet<string> = new Set([
    'set',
    'add',
    'delete',
    'clear',
    'push',
    'pop',
    'shift',
    'unshift',
    'splice',
    'sort',
    'reverse',
    'fill',
    'copyWithin',
]);

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** The identifier a written expression is rooted at (`a.b[c].d` reads `a`), or null (`this.x`, `f().y`). */
function rootOf(n: TSESTree.Node): TSESTree.Identifier | null {
    let cur: TSESTree.Node = unwrap(n);
    while (cur.type === 'MemberExpression') cur = unwrap(cur.object);
    return cur.type === 'Identifier' ? cur : null;
}

function insideFunction(n: TSESTree.Node): boolean {
    for (let p = n.parent; p; p = p.parent) if (FUNCTIONS.has(p.type)) return true;
    return false;
}

export const noModuleState = createRule<ScopeOptions, MessageIds>({
    name: 'no-module-state',
    meta: {
        type: 'problem',
        docs: {
            description: 'No module-level or static mutable state beside a contracted step.',
            adornId: 'ADN0513',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            moduleBinding:
                '[ADN0513] Module-level `{{kind}} {{name}}` is state no capability mediates: a step that reads or ' +
                'writes it has an effect its contract cannot state. Make it `const` over an immutable value, pass it in, ' +
                "or keep it in the bag's `memory` capability.",
            staticField:
                "[ADN0513] Static field '{{name}}' is writable: state shared by every call. Make it `static readonly`, " +
                'or pass the state in.',
            moduleWrite:
                "[ADN0513] This writes through module-level '{{name}}' from inside a function: hidden state no " +
                'capability mediates.',
            globalWrite: '[ADN0513] This writes through {{name}}, state shared by the whole process.',
            moduleMutation:
                "[ADN0513] `{{method}}()` changes module-level '{{name}}' in place from inside a function: hidden state " +
                'no capability mediates (a value one call leaves for another).',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, report => {
            const written = (target: TSESTree.Node) => {
                if (unwrap(target).type !== 'MemberExpression') return; // a module `let` is reported where it is declared
                const root = rootOf(target);
                if (!root) return;
                const v = resolve(context, root);
                if (v === null || v.defs.length === 0) {
                    // A global: the global object itself, or a built-in (`Array.prototype.f = ...`).
                    const name = GLOBAL_OBJECTS.has(root.name) ? 'the global object' : `'${root.name}'`;
                    report({node: target, messageId: 'globalWrite', data: {name}});
                    return;
                }
                const scopeType = v.scope.type;
                if ((scopeType === 'module' || scopeType === 'global') && insideFunction(target))
                    report({node: target, messageId: 'moduleWrite', data: {name: root.name}});
            };

            const declaration = (d: TSESTree.VariableDeclaration) => {
                if (d.kind !== 'let' && d.kind !== 'var') return;
                for (const decl of d.declarations) {
                    const name = decl.id.type === 'Identifier' ? decl.id.name : '<pattern>';
                    report({node: decl.id, messageId: 'moduleBinding', data: {kind: d.kind, name}});
                }
            };

            return {
                Program(p) {
                    for (const s of p.body) {
                        if (s.type === 'VariableDeclaration') declaration(s);
                        else if (
                            (s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') &&
                            s.declaration &&
                            s.declaration.type === 'VariableDeclaration'
                        )
                            declaration(s.declaration);
                    }
                },
                PropertyDefinition(n) {
                    if (!n.static || n.readonly || n.declare) return;
                    const name =
                        n.key.type === 'Identifier' || n.key.type === 'PrivateIdentifier'
                            ? n.key.name
                            : '<computed>';
                    report({node: n.key, messageId: 'staticField', data: {name}});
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
                CallExpression(n) {
                    const callee = unwrap(n.callee);
                    if (callee.type !== 'MemberExpression') return;
                    const method = callee.computed
                        ? callee.property.type === 'Literal' && typeof callee.property.value === 'string'
                            ? callee.property.value
                            : null
                        : callee.property.type === 'Identifier'
                          ? callee.property.name
                          : null;
                    if (method === null || !MUTATING_METHODS.has(method) || !insideFunction(n)) return;
                    const root = rootOf(callee.object);
                    if (!root) return;
                    const v = resolve(context, root);
                    if (v === null || v.defs.length === 0) return; // a global's method: no-ambient-effect's and the freeze's
                    const scopeType = v.scope.type;
                    if (scopeType === 'module' || scopeType === 'global')
                        report({node: n, messageId: 'moduleMutation', data: {method, name: root.name}});
                },
            };
        });
    },
});
