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
    vm: 'the `vm` module',
    module: "the `module` module's `createRequire`",
    native: 'native code (an addon, `process.dlopen`, `process.binding`)',
    wasm: '`WebAssembly`',
    globalComputed: 'computed access to the global object',
    globalValue: 'the global object passed on as a value',
    registry: "adorn's process-global registry (`Symbol.for('adorn.…')`), which holds the unguarded bags",
    recorder:
        'the run recorder seam (`setCallRecorder`, `getCallRecorder`, `guardProbing` from `adorn/observe`, or `adorn/record`), through which a step could write or hide the record of its own run (Hence DEC-410)',
} as const;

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
                if (name === 'vm') hatch(node, 'vm');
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
                        if (prop === 'require' || prop === 'constructor') hatch(m!, 'require');
                        return;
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
                CallExpression(n) {
                    const callee = n.callee;
                    if (callee.type !== 'MemberExpression') return;
                    const prop = staticProperty(callee);
                    if (prop === 'constructor') return hatch(n, 'constructor');
                    // Symbol.for(...) naming adorn's registry, or a name the lint cannot read.
                    if (
                        prop === 'for' &&
                        callee.object.type === 'Identifier' &&
                        callee.object.name === 'Symbol'
                    ) {
                        const key = staticString(n.arguments[0]);
                        if (key === null || key.startsWith('adorn.')) hatch(n, 'registry');
                    }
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
