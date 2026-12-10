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
 * names in `MUTATING_METHODS`, DEC-175, Hence REVIEW-47 finding 3).
 *
 * DEC-185 (Hence GAP-550 (4)): the receiver is read where it can be. A binding whose own method of that name is a
 * function that reads no `this` is not reported (`const box = {set: (x) => ...}; box.set(1)`): the type checker says so
 * where the config is typed and TypeScript states the type, else the binding's `const` initializer (an object literal).
 * And, from inside a function, handing on a module-level binding that holds a mutable value (an array or object
 * literal, a `new Map()` or other built-in collection, not given to `Object.freeze`; typed, a mutable array, tuple or
 * collection type) is reported: `const m = cache`, `f(cache)`, `return cache`, `[cache]`, `{cache}`. Reading a member,
 * iterating, spreading into a copy, and the reading built-ins of `READERS` hand nothing on.
 *
 * Not seen: a method of another name that changes its receiver (a class's own `record(x)`), a value handed on at the
 * top level, a member of a module binding handed on (`f(cache.rows)`), and state held in another module.
 */

import * as ts from 'typescript';
import type {TSESLint, TSESTree} from '@typescript-eslint/utils';
import {createRule, typedOrNot, unwrap, type Typed} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    GLOBAL_OBJECTS,
    resolve,
    SCOPE_SCHEMA,
    type ScopeOptions,
} from '../effects-scope';

type MessageIds =
    'moduleBinding' | 'staticField' | 'moduleWrite' | 'globalWrite' | 'moduleMutation' | 'moduleAlias';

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

/** The built-in collections a `new` makes, and whose instances `MUTATING_METHODS` change in place (DEC-175). */
const COLLECTIONS: ReadonlySet<string> = new Set([
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'Array',
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float32Array',
    'Float64Array',
    'BigInt64Array',
    'BigUint64Array',
]);

/** The TypeScript wrappers an expression may sit in without changing its value. */
const TS_WRAPPERS = new Set([
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSNonNullExpression',
    'TSTypeAssertion',
]);

function unwrapTs(n: TSESTree.Node): TSESTree.Node {
    let cur = n;
    while (TS_WRAPPERS.has(cur.type)) cur = (cur as TSESTree.TSAsExpression).expression;
    return cur;
}

/** Whether `n` (a function's ESTree node) reads `this` anywhere in it. */
function readsThisEstree(n: TSESTree.Node): boolean {
    let found = false;
    const visit = (x: unknown): void => {
        if (found || !x || typeof x !== 'object') return;
        if (Array.isArray(x)) return x.forEach(visit);
        const node = x as {type?: string};
        if (node.type === 'ThisExpression' || node.type === 'Super') {
            found = true;
            return;
        }
        for (const [k, v] of Object.entries(node)) if (k !== 'parent' && typeof v === 'object') visit(v);
    };
    visit(n);
    return found;
}

/** Whether a TypeScript node reads `this` (or `super`) anywhere in it. */
function readsThisTs(n: ts.Node): boolean {
    if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) return true;
    return ts.forEachChild(n, readsThisTs) === true;
}

/**
 * The initializer of a module-level `const` binding, unwrapped from TypeScript's wrappers, or null (a `let`, a
 * parameter, an import, a destructured name, no initializer).
 */
function constInit(v: TSESLint.Scope.Variable): TSESTree.Expression | null {
    const def = v.defs[0];
    if (!def || def.type !== 'Variable' || def.parent?.kind !== 'const') return null;
    const decl = def.node as TSESTree.VariableDeclarator;
    if (decl.id.type !== 'Identifier' || !decl.init) return null;
    return unwrapTs(decl.init) as TSESTree.Expression;
}

/** Whether `init` is `Object.freeze(...)`. */
function isFreeze(init: TSESTree.Node): boolean {
    if (init.type !== 'CallExpression') return false;
    const c = unwrapTs(init.callee);
    return (
        c.type === 'MemberExpression' &&
        !c.computed &&
        c.object.type === 'Identifier' &&
        c.object.name === 'Object' &&
        c.property.type === 'Identifier' &&
        c.property.name === 'freeze'
    );
}

/**
 * What a module-level binding is, for a call of `method` through it (DEC-185, Hence GAP-550 (4)): `'own'` when the
 * binding's own `method` is a function that reads no `this` (so the call is that function's, not a collection's change
 * in place: its body is judged where it is written), `'collection'` when it is a built-in collection, otherwise
 * `'unknown'`. Read from the type checker where the config is typed and TypeScript states the type; otherwise from the
 * binding's `const` initializer (an object literal, an array literal, `new Map()`).
 */
function receiverKind(
    typedInfo: Typed,
    root: TSESTree.Identifier,
    v: TSESLint.Scope.Variable,
    method: string,
): 'own' | 'collection' | 'unknown' {
    const {services, checker} = typedInfo;
    if (checker && services.esTreeNodeToTSNodeMap) {
        const tsNode = services.esTreeNodeToTSNodeMap.get(root);
        const type = checker.getTypeAtLocation(tsNode);
        if (!(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
            const parts = type.isUnion() ? type.types : [type];
            if (
                parts.some(
                    p =>
                        checker.isArrayType(p) ||
                        checker.isTupleType(p) ||
                        COLLECTIONS.has(p.getSymbol()?.getName() ?? ''),
                )
            )
                return 'collection';
            const decls = parts.map(p => p.getProperty(method)?.declarations ?? []);
            const own =
                decls.every(ds => ds.length > 0) &&
                decls.flat().every(d => {
                    if (d.getSourceFile().isDeclarationFile) return false;
                    const fn =
                        ts.isMethodDeclaration(d) || ts.isFunctionDeclaration(d)
                            ? d
                            : ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)
                              ? d.initializer
                              : undefined;
                    return (
                        fn !== undefined &&
                        (ts.isMethodDeclaration(fn) ||
                            ts.isFunctionDeclaration(fn) ||
                            ts.isFunctionExpression(fn) ||
                            ts.isArrowFunction(fn)) &&
                        !readsThisTs(fn)
                    );
                });
            if (own) return 'own';
        }
    }
    const init = constInit(v);
    if (!init) return 'unknown';
    const value = isFreeze(init) ? unwrapTs((init as TSESTree.CallExpression).arguments[0] ?? init) : init;
    if (value.type === 'ArrayExpression') return 'collection';
    if (
        value.type === 'NewExpression' &&
        value.callee.type === 'Identifier' &&
        COLLECTIONS.has(value.callee.name)
    )
        return 'collection';
    if (value.type === 'ObjectExpression') {
        const prop = value.properties.find(
            p =>
                p.type === 'Property' &&
                !p.computed &&
                ((p.key.type === 'Identifier' && p.key.name === method) ||
                    (p.key.type === 'Literal' && p.key.value === method)),
        ) as TSESTree.Property | undefined;
        const fn = prop && unwrapTs(prop.value);
        if (
            fn &&
            (fn.type === 'FunctionExpression' || fn.type === 'ArrowFunctionExpression') &&
            !readsThisEstree(fn)
        )
            return 'own';
    }
    return 'unknown';
}

/**
 * Whether a module-level `const` binding holds a value a function could change through an alias (DEC-185, Hence
 * GAP-550 (4)): an array or object literal, or a built-in collection made with `new`, not given to `Object.freeze`; or,
 * typed, a binding whose type is a mutable array, tuple or built-in collection.
 */
function mutableValue(typedInfo: Typed, root: TSESTree.Identifier, v: TSESLint.Scope.Variable): boolean {
    const init = constInit(v);
    if (init) {
        if (isFreeze(init)) return false;
        if (init.type === 'ArrayExpression' || init.type === 'ObjectExpression') return true;
        if (
            init.type === 'NewExpression' &&
            init.callee.type === 'Identifier' &&
            COLLECTIONS.has(init.callee.name)
        )
            return true;
    }
    const {services, checker} = typedInfo;
    if (!checker || !services.esTreeNodeToTSNodeMap) return false;
    const type = checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(root));
    const parts = type.isUnion() ? type.types : [type];
    return parts.some(p => {
        const name = p.getSymbol()?.getName() ?? '';
        if (checker.isTupleType(p)) return !(p as ts.TupleTypeReference).target.readonly;
        if (checker.isArrayType(p)) return name === 'Array';
        return COLLECTIONS.has(name);
    });
}

/**
 * The calls whose arguments a value may be given to without leaving the call that reads it: they read their
 * arguments and keep no reference that a later write could go through (a copy is made, or nothing is kept).
 */
const READERS: ReadonlySet<string> = new Set([
    'JSON.stringify',
    'Object.keys',
    'Object.values',
    'Object.entries',
    'Object.fromEntries',
    'Array.isArray',
    'Array.from',
    'Array.of',
    'structuredClone',
    'String',
    'Number',
    'Boolean',
    'new Map',
    'new Set',
]);

/** The name a call's callee is known by in `READERS` (`Object.keys`, `new Set`, `String`), or null. */
function readerName(call: TSESTree.CallExpression | TSESTree.NewExpression): string | null {
    const c = unwrapTs(call.callee);
    const prefix = call.type === 'NewExpression' ? 'new ' : '';
    if (c.type === 'Identifier') return prefix + c.name;
    if (
        c.type === 'MemberExpression' &&
        !c.computed &&
        c.object.type === 'Identifier' &&
        c.property.type === 'Identifier'
    )
        return prefix + `${c.object.name}.${c.property.name}`;
    return null;
}

/**
 * Whether a reference to a module binding inside a function hands the binding's value on (DEC-185): given to a call
 * (but a reader's, `READERS`), bound to a name, assigned, returned, put into an array or an object, thrown or yielded,
 * passing through a conditional, a logical operator or a TypeScript wrapper on the way. Reading a member of it
 * (`x.y`, `x[i]`, `x.m()`), iterating it, spreading it into a new array or object, comparing it or `typeof` hand
 * nothing on.
 */
function handedOn(id: TSESTree.Identifier): boolean {
    let child: TSESTree.Node = id;
    let p: TSESTree.Node | undefined = id.parent;
    while (
        p &&
        (TS_WRAPPERS.has(p.type) || p.type === 'ConditionalExpression' || p.type === 'LogicalExpression')
    ) {
        if (p.type === 'ConditionalExpression' && p.test === child) return false;
        child = p;
        p = p.parent;
    }
    if (!p) return false;
    switch (p.type) {
        case 'CallExpression':
        case 'NewExpression':
            return p.callee !== child && !READERS.has(readerName(p) ?? '');
        case 'VariableDeclarator':
            return p.init === child;
        case 'AssignmentExpression':
            return p.right === child;
        case 'ReturnStatement':
        case 'ArrayExpression':
        case 'ThrowStatement':
        case 'YieldExpression':
        case 'AwaitExpression':
            return true;
        case 'Property':
            return p.value === child && p.parent?.type === 'ObjectExpression';
        case 'ArrowFunctionExpression':
            return p.body === child;
        default:
            return false;
    }
}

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
            moduleAlias:
                "[ADN0513] This hands module-level '{{name}}' on from inside a function: whatever receives it can change " +
                'it, state every call shares that no capability mediates. Pass a copy, or freeze it where it is declared ' +
                '(Object.freeze).',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        const typedInfo = typedOrNot(context);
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
                    if (scopeType !== 'module' && scopeType !== 'global') return;
                    // DEC-185: a binding whose own method reads no `this` is not a collection changed in place.
                    if (receiverKind(typedInfo, root, v, method) === 'own') return;
                    report({node: n, messageId: 'moduleMutation', data: {method, name: root.name}});
                },
                // DEC-185: a module binding that holds a mutable value, handed on from inside a function, can be
                // changed where the rule does not follow it (an alias, a helper that writes its argument).
                Identifier(n) {
                    if (!insideFunction(n) || !handedOn(n)) return;
                    const v = resolve(context, n);
                    if (v === null || v.defs.length === 0) return;
                    if (v.scope.type !== 'module' && v.scope.type !== 'global') return;
                    if (!v.references.some(r => r.identifier === n)) return; // a declaration's own name, a property key
                    if (!mutableValue(typedInfo, n, v)) return;
                    report({node: n, messageId: 'moduleAlias', data: {name: n.name}});
                },
            };
        });
    },
});
