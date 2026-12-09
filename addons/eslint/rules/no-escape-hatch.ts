/**
 * ADN0512 `no-escape-hatch`: no dynamic code, native code or reflection over the global object in a file that
 * declares a contracted step (DEC-140; Hence's checkable-code R-26 and R-30, §5 point 2).
 *
 * An escape hatch can reach any effect without a capability, and no static rule can follow it: `eval`, the
 * `Function` constructor (also through a function's `.constructor`), a dynamic `import()`, `require` with a module
 * name that is not a literal (or `require` used as a value), `vm`, `module.createRequire`, a native addon (`.node`,
 * `process.dlopen`, `process.binding`), `WebAssembly`, computed access to the global object or the global object
 * passed on as a value, and adorn's process-global registry (`Symbol.for('adorn.…')`), which holds every bag's
 * unguarded original, and the run recorder seam (Hence DEC-410: `setCallRecorder`, `getCallRecorder` or
 * `guardProbing` from `adorn/observe`, the whole of `adorn/observe`, or `adorn/record`), through which a step could
 * write or hide the record of its own run. With one present, the step's effect set is unknown, never empty, so there is no opt-out
 * (Adorn DEC-139 decision 4).
 *
 * A hatch is reported where it is read, not only where it is called (DEC-152; Hence REVIEW-41 finding 5): any read of
 * a `constructor` property (`x.constructor`, `x['constructor']`, `{constructor: c} = x`, or the string `'constructor'`
 * as a value, as `Reflect.get(f, 'constructor')` takes it), and `Symbol` read as a value or with a computed member,
 * or `Symbol.for` read without being called on a key the lint can read. A computed key the lint cannot read on any
 * other object is not followed: the runner that loads untrusted code must also deny code generation from strings.
 *
 * A module named by a URL (DEC-153; Hence REVIEW-42 finding 1) is a hatch too: `import x from 'data:text/javascript,…'`
 * runs text that sits in a string, which no rule parses, and `http:`, `https:`, `blob:` and `file:` name text outside
 * the files linted. Any specifier with a URL scheme other than `node:` is reported, in an import, a re-export,
 * `import x = require()` or `require('<literal>')`. What a relative or package specifier resolves to is not judged
 * here: a runner that must hold its code to the files it linted checks that where it loads them.
 *
 * CommonJS's `module` object is a hatch other than as `module.exports` (DEC-156; Hence REVIEW-43 finding 1): its
 * prototype is the module system's, and `Object.getPrototypeOf(module)._compile(text, name)` runs text as code, which
 * `--disallow-code-generation-from-strings` does not stop. A CommonJS file also runs in sloppy mode, where a plain
 * function's `this` is the global object; that is not judged here (a runner that loads untrusted code refuses
 * CommonJS).
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    GLOBAL_OBJECTS,
    globalReferences,
    memberOf,
    moduleName,
    SCOPE_SCHEMA,
    staticProperty,
    staticString,
    type ScopeOptions,
} from '../effects-scope';

export const HATCHES = {
    eval: '`eval`',
    function: 'the `Function` constructor',
    constructor: "a function's `constructor` (the `Function` constructor by another name)",
    import: 'a dynamic `import()`',
    require: '`require` with a computed module name, or used as a value',
    url: 'a module named by a URL (`data:`, `http:`, `https:`, `blob:`, `file:` and the like), whose text the lint never reads',
    vm: 'the `vm` module',
    module: "the `module` module's `createRequire`",
    cjsModule:
        "CommonJS's `module` object other than `module.exports`, whose module system compiles text as code (`_compile`)",
    native: 'native code (an addon, `process.dlopen`, `process.binding`)',
    wasm: '`WebAssembly`',
    globalComputed: 'computed access to the global object',
    globalValue: 'the global object passed on as a value',
    registry: "adorn's process-global registry (`Symbol.for('adorn.…')`), which holds the unguarded bags",
    recorder:
        'the run recorder seam (`setCallRecorder`, `getCallRecorder`, `guardProbing` from `adorn/observe`, or `adorn/record`), through which a step could write or hide the record of its own run (Hence DEC-410)',
} as const;

/** A specifier that starts with a URL scheme (`data:`, `https:`, `blob:`, `file:`, ...; DEC-153). */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** The members of `adorn/observe` that reach the run recorder seam (Hence DEC-404, DEC-410). */
const RECORDER_SEAM = new Set(['setCallRecorder', 'getCallRecorder', 'guardProbing']);
type Hatch = keyof typeof HATCHES;

export const noEscapeHatch = createRule<ScopeOptions, 'hatch'>({
    name: 'no-escape-hatch',
    meta: {
        type: 'problem',
        docs: {
            description:
                'No eval, Function, dynamic import, computed require, native code or global reflection beside a contracted step.',
            adornId: 'ADN0512',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            hatch:
                "[ADN0512] {{what}} can reach any effect without a capability: the step's effect set becomes unknown, " +
                'not empty. It has no place in a file that declares a contracted step.',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, report => {
            const hatch = (node: TSESTree.Node, h: Hatch) =>
                report({node, messageId: 'hatch', data: {what: HATCHES[h]}});

            const checkModule = (node: TSESTree.Node, specifier: string) => {
                const name = moduleName(specifier);
                // DEC-153: a URL other than a `node:` built-in names text no lint reads (`data:` carries it inline).
                if (URL_SCHEME.test(specifier) && !specifier.startsWith('node:')) hatch(node, 'url');
                else if (name === 'vm') hatch(node, 'vm');
                else if (name === 'module') hatch(node, 'module');
                else if (name.endsWith('.node')) hatch(node, 'native');
                else if (specifier === 'adorn/record') hatch(node, 'recorder');
            };

            /**
             * An import or re-export from `adorn/observe` that names a member of the recorder seam, or takes the
             * whole module (a namespace, or `require`), reaches the seam (Hence DEC-410).
             */
            const checkObserve = (
                node: TSESTree.Node,
                specifier: string,
                names: ReadonlyArray<string | null> | 'all',
            ) => {
                if (specifier !== 'adorn/observe') return;
                if (names === 'all' || names.some(n => n === null || RECORDER_SEAM.has(n)))
                    hatch(node, 'recorder');
            };
            const nameOf = (n: TSESTree.Identifier | TSESTree.StringLiteral): string =>
                n.type === 'Identifier' ? n.name : n.value;

            /** A global name (bare, or a static member of the global object) standing at `node`. */
            const judge = (name: string, node: TSESTree.Node) => {
                const p = node.parent;
                switch (name) {
                    case 'eval':
                        return hatch(node, 'eval');
                    case 'Function':
                        return hatch(node, 'function');
                    case 'WebAssembly':
                        return hatch(node, 'wasm');
                    case 'Symbol': {
                        // `Symbol(...)` and `Symbol.<static>` (`Symbol.iterator`) are no hatch. `Symbol.for` is one
                        // unless called on a key the lint reads that is not adorn's; `Symbol` as a value or with a
                        // computed member can reach `for` unseen (DEC-152).
                        if (p && p.type === 'CallExpression' && p.callee === node) return;
                        const m = memberOf(node);
                        if (!m) return hatch(node, 'registry');
                        const prop = staticProperty(m);
                        if (prop === null) return hatch(m, 'registry');
                        if (prop !== 'for') return;
                        const call = m.parent;
                        if (call && call.type === 'CallExpression' && call.callee === m) {
                            const key = staticString(call.arguments[0]);
                            if (key === null || key.startsWith('adorn.')) hatch(call, 'registry');
                            return;
                        }
                        return hatch(m, 'registry');
                    }
                    case 'require':
                        // `require('<literal>')` is a static import (ADN0511 judges the module); anything else is not.
                        if (p && p.type === 'CallExpression' && p.callee === node) {
                            const spec = staticString(p.arguments[0]);
                            if (spec !== null && p.arguments.length === 1) {
                                checkObserve(p, spec, 'all');
                                return checkModule(p, spec);
                            }
                        }
                        return hatch(node, 'require');
                    case 'module': {
                        const m = memberOf(node);
                        const prop = m ? staticProperty(m) : null;
                        if (prop === 'require' || prop === 'constructor') return hatch(m!, 'require');
                        // DEC-156: CommonJS's `module` other than `module.exports` reaches the module system, whose
                        // `_compile` runs text as code (`Object.getPrototypeOf(module)._compile`).
                        if (prop === 'exports') return;
                        if (p && p.type === 'UnaryExpression' && p.operator === 'typeof') return;
                        return hatch(m ?? node, 'cjsModule');
                    }
                    case 'process': {
                        const m = memberOf(node);
                        const prop = m ? staticProperty(m) : null;
                        if (prop === 'dlopen' || prop === 'binding' || prop === '_linkedBinding')
                            hatch(m!, 'native');
                        return;
                    }
                }
            };

            return {
                ImportDeclaration(n) {
                    if (n.importKind === 'type') return;
                    checkModule(n.source, n.source.value);
                    checkObserve(
                        n.source,
                        n.source.value,
                        n.specifiers
                            .filter(s => !(s.type === 'ImportSpecifier' && s.importKind === 'type'))
                            .map(s => (s.type === 'ImportSpecifier' ? nameOf(s.imported) : null)),
                    );
                },
                ExportNamedDeclaration(n) {
                    if (!n.source || n.exportKind === 'type') return;
                    checkModule(n.source, n.source.value);
                    checkObserve(
                        n.source,
                        n.source.value,
                        n.specifiers.filter(s => s.exportKind !== 'type').map(s => nameOf(s.local)),
                    );
                },
                ExportAllDeclaration(n) {
                    if (n.exportKind === 'type') return;
                    checkModule(n.source, n.source.value);
                    checkObserve(n.source, n.source.value, 'all');
                },
                TSImportEqualsDeclaration(n) {
                    if (n.importKind === 'type' || n.moduleReference.type !== 'TSExternalModuleReference')
                        return;
                    const spec = staticString(n.moduleReference.expression);
                    if (spec === null) hatch(n.moduleReference, 'require');
                    else {
                        checkModule(n.moduleReference, spec);
                        checkObserve(n.moduleReference, spec, 'all');
                    }
                },
                ImportExpression(n) {
                    hatch(n, 'import');
                },
                // A function's `constructor` is the `Function` constructor: reported wherever it is read, called or
                // not (DEC-152; Hence REVIEW-41 finding 5: `const make = (() => 0).constructor` passed).
                MemberExpression(n) {
                    if (staticProperty(n) === 'constructor') hatch(n, 'constructor');
                },
                Property(n) {
                    if (n.parent.type !== 'ObjectPattern') return;
                    const key = !n.computed && n.key.type === 'Identifier' ? n.key.name : staticString(n.key);
                    if (key === 'constructor') hatch(n, 'constructor');
                },
                'Literal, TemplateLiteral'(n: TSESTree.Literal | TSESTree.TemplateLiteral) {
                    if (staticString(n) !== 'constructor') return;
                    const p = n.parent;
                    // A member's or a pattern's key is judged above; a type, or an object literal's or a class's own
                    // key, reads nothing.
                    if (!p) return;
                    if (p.type === 'MemberExpression' && p.property === n) return;
                    if (
                        (p.type === 'Property' ||
                            p.type === 'MethodDefinition' ||
                            p.type === 'PropertyDefinition') &&
                        p.key === n
                    )
                        return;
                    if (p.type === 'TSLiteralType' || p.type === 'TSPropertySignature') return;
                    hatch(n, 'constructor');
                },
                'Program:exit'() {
                    for (const id of globalReferences(context)) {
                        if (!GLOBAL_OBJECTS.has(id.name)) {
                            judge(id.name, id);
                            continue;
                        }
                        const m = memberOf(id);
                        if (!m) {
                            const p = id.parent;
                            // `typeof globalThis` reads a type, not the object.
                            if (!(p && p.type === 'UnaryExpression' && p.operator === 'typeof'))
                                hatch(id, 'globalValue');
                            continue;
                        }
                        const prop = staticProperty(m);
                        if (prop === null) hatch(m, 'globalComputed');
                        else judge(prop, m);
                    }
                },
            };
        });
    },
});
