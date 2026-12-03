/**
 * ADN0511 `no-ambient-effect`: a file that declares a contracted step reaches the world only through the step's
 * capability bag (DEC-140; Hence's checkable-code R-15 with R-01, R-02, R-05, R-06, R-08, R-19, R-20, R-21).
 *
 * The `effects` band (DEC-139) sees a use only when it goes through a bag made by `capabilities()`. A step that
 * imports `fs`, calls `fetch`, `Date.now`, `Math.random` or reads `process.env` acts unseen: its effect set is
 * unknown, not empty. This rule reports those channels in the file, each with the capability to use instead (or
 * that there is none yet). It is file-wide: a helper beside the step is as able to act as the step itself.
 *
 * What it reads: imports, re-exports, `import x = require()` and `require('<literal>')` of the ambient modules; the
 * global names (`fetch`, `console`, `process`, timers, `Date`, `Math.random`, `performance`, `crypto`'s random
 * draws, shared memory and workers), written bare or as `globalThis.X`; the random draws of an imported `crypto`; and
 * a global among these used as a value (aliased, destructured, passed on), whose later uses could not be followed.
 * What it does not read: a capability-less channel a library reaches for you, a module imported under a name it does
 * not list, code in other files (scope `all` brings them in), and anything reached by an escape hatch (ADN0512).
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    globalName,
    globalReferences,
    memberOf,
    moduleName,
    own,
    resolve,
    SCOPE_SCHEMA,
    staticProperty,
    staticString,
    type ScopeOptions,
} from '../effects-scope';

/** What a channel reaches and what to use instead: the message's two halves. */
interface Channel {
    what: string;
    instead: string;
}

const NONE = 'keep it out of the step: ';
export const CHANNELS = {
    files: {what: 'the file system', instead: "the bag's `files` capability"},
    network: {what: 'the network', instead: "the bag's `network` capability"},
    clock: {what: 'the clock', instead: "the bag's `clock` capability (`now()`, `monotonic()`)"},
    random: {what: 'a random source', instead: "the bag's `randomness` capability"},
    env: {what: 'the environment', instead: "the bag's `environment` capability"},
    log: {what: 'the console', instead: "the bag's `observability` capability"},
    programs: {
        what: 'other programs',
        instead: NONE + 'adorn has no capability for running programs yet (Hence GAP-066)',
    },
    timer: {
        what: 'a timer',
        instead: NONE + "adorn's clock capability has no timer, and a step does not wait",
    },
    shared: {what: 'shared memory or a thread', instead: NONE + 'no capability gives one'},
    host: {
        what: 'the host process',
        instead:
            'the capability for what it reads (`environment`, `clock`, `files`); the process itself is none',
    },
} satisfies Record<string, Channel>;
type ChannelName = keyof typeof CHANNELS;

/** The ambient modules (without `node:`), by channel. `vm` and `module` are escape hatches (ADN0512). */
export const MODULES: Readonly<Record<string, ChannelName>> = {
    fs: 'files',
    'fs/promises': 'files',
    child_process: 'programs',
    net: 'network',
    http: 'network',
    https: 'network',
    http2: 'network',
    dgram: 'network',
    tls: 'network',
    dns: 'network',
    'dns/promises': 'network',
    worker_threads: 'shared',
    cluster: 'shared',
    os: 'host',
    process: 'host',
    timers: 'timer',
    'timers/promises': 'timer',
    perf_hooks: 'clock',
};

/** Global names that are a channel wherever they are used. */
const GLOBALS: Readonly<Record<string, ChannelName>> = {
    fetch: 'network',
    XMLHttpRequest: 'network',
    WebSocket: 'network',
    EventSource: 'network',
    console: 'log',
    setTimeout: 'timer',
    setInterval: 'timer',
    setImmediate: 'timer',
    performance: 'clock',
    SharedArrayBuffer: 'shared',
    Atomics: 'shared',
    Worker: 'shared',
};

/** `crypto`'s draws from a random source (Web Crypto and Node's module). */
const RANDOM_DRAWS = new Set([
    'randomUUID',
    'getRandomValues',
    'randomBytes',
    'randomInt',
    'randomFill',
    'randomFillSync',
    'pseudoRandomBytes',
]);

/** `process` members that are escape hatches (ADN0512 reports them), so they are not reported twice. */
const PROCESS_NATIVE = new Set(['dlopen', 'binding', '_linkedBinding']);
const PROCESS: Readonly<Record<string, ChannelName | 'exit'>> = {
    env: 'env',
    exit: 'exit',
    abort: 'exit',
    kill: 'exit',
    reallyExit: 'exit',
    hrtime: 'clock',
    uptime: 'clock',
    stdout: 'log',
    stderr: 'log',
};

type MessageIds = 'ambient' | 'exit' | 'aliased';

export const noAmbientEffect = createRule<ScopeOptions, MessageIds>({
    name: 'no-ambient-effect',
    meta: {
        type: 'problem',
        docs: {
            description:
                'A file that declares a contracted step reaches the world only through its capability bag.',
            adornId: 'ADN0511',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            ambient:
                "[ADN0511] '{{name}}' reaches {{what}} outside the capability bag: use {{instead}}. The effects band " +
                "does not see a use outside the bag, so the step's effect set is unknown.",
            exit:
                "[ADN0511] '{{name}}' ends the process: a contracted step returns or throws to its caller; " +
                'termination is not a capability.',
            aliased:
                "[ADN0511] '{{name}}' is used as a value (aliased, destructured or passed on), so its uses cannot be " +
                'followed: reach {{what}} through {{instead}}.',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, report => {
            const channel = (node: TSESTree.Node, name: string, c: ChannelName) =>
                report({node, messageId: 'ambient', data: {name, ...CHANNELS[c]}});
            const aliased = (node: TSESTree.Node, name: string, c: ChannelName) =>
                report({node, messageId: 'aliased', data: {name, ...CHANNELS[c]}});

            /** Local names bound to the `crypto` module (`import * as c`, `import c`, `require('crypto')`). */
            const cryptoBindings = new Set<string>();

            const checkModule = (node: TSESTree.Node, specifier: string) => {
                const c = own(MODULES, moduleName(specifier));
                if (c) channel(node, specifier, c);
            };

            const fromCrypto = (specifier: string) => moduleName(specifier) === 'crypto';

            /** A global (or `globalThis.X`) named `name`, standing at `node`. */
            const judge = (name: string, node: TSESTree.Node) => {
                const fixed = own(GLOBALS, name);
                if (fixed) return channel(node, name, fixed);
                const m = memberOf(node);
                const prop = m ? staticProperty(m) : null;
                switch (name) {
                    case 'Date': {
                        const p = node.parent;
                        if (p && p.type === 'NewExpression' && p.callee === node) {
                            if (p.arguments.length === 0) channel(p, 'new Date()', 'clock');
                            return;
                        }
                        if (p && p.type === 'CallExpression' && p.callee === node)
                            return channel(p, 'Date()', 'clock');
                        if (p && p.type === 'BinaryExpression' && p.operator === 'instanceof') return;
                        if (m && prop === 'now') return channel(m, 'Date.now', 'clock');
                        if (m && prop !== null) return; // Date.UTC, Date.parse: no clock
                        return aliased(node, 'Date', 'clock');
                    }
                    case 'Math':
                        if (m && prop === 'random') return channel(m, 'Math.random', 'random');
                        if (m && prop !== null) return;
                        return aliased(node, 'Math', 'random');
                    case 'crypto':
                        if (m && prop !== null) {
                            if (RANDOM_DRAWS.has(prop)) channel(m, `crypto.${prop}`, 'random');
                            return;
                        }
                        return aliased(node, 'crypto', 'random');
                    case 'process': {
                        if (m && prop !== null && PROCESS_NATIVE.has(prop)) return;
                        const c = own(PROCESS, prop);
                        if (c === 'exit')
                            return report({node: m!, messageId: 'exit', data: {name: `process.${prop}`}});
                        if (c) return channel(m!, `process.${prop}`, c);
                        return channel(m ?? node, prop !== null ? `process.${prop}` : 'process', 'host');
                    }
                }
            };

            return {
                ImportDeclaration(n) {
                    if (n.importKind === 'type') return;
                    checkModule(n.source, n.source.value);
                    if (!fromCrypto(n.source.value)) return;
                    for (const s of n.specifiers) {
                        if (s.type === 'ImportSpecifier') {
                            if (s.importKind === 'type') continue;
                            const imported =
                                s.imported.type === 'Identifier' ? s.imported.name : s.imported.value;
                            if (RANDOM_DRAWS.has(imported)) channel(s, imported, 'random');
                        } else cryptoBindings.add(s.local.name);
                    }
                },
                ExportNamedDeclaration(n) {
                    if (n.source && n.exportKind !== 'type') checkModule(n.source, n.source.value);
                },
                ExportAllDeclaration(n) {
                    if (n.exportKind !== 'type') checkModule(n.source, n.source.value);
                },
                TSImportEqualsDeclaration(n) {
                    if (n.importKind === 'type' || n.moduleReference.type !== 'TSExternalModuleReference')
                        return;
                    const spec = staticString(n.moduleReference.expression);
                    if (spec === null) return;
                    checkModule(n.moduleReference, spec);
                    if (fromCrypto(spec)) cryptoBindings.add(n.id.name);
                },
                CallExpression(n) {
                    if (n.callee.type !== 'Identifier' || n.callee.name !== 'require') return;
                    const spec = staticString(n.arguments[0]);
                    if (spec === null || n.arguments.length !== 1) return; // computed: ADN0512
                    if (resolve(context, n.callee)?.defs.length) return; // a local `require` is not Node's
                    checkModule(n, spec);
                    const p = n.parent;
                    if (fromCrypto(spec) && p.type === 'VariableDeclarator' && p.id.type === 'Identifier')
                        cryptoBindings.add(p.id.name);
                },
                MemberExpression(n) {
                    if (n.object.type !== 'Identifier' || !cryptoBindings.has(n.object.name)) return;
                    const v = resolve(context, n.object);
                    if (!v || v.scope.type !== 'module') return;
                    const prop = staticProperty(n);
                    if (prop !== null && RANDOM_DRAWS.has(prop))
                        channel(n, `${n.object.name}.${prop}`, 'random');
                },
                'Program:exit'() {
                    for (const id of globalReferences(context)) {
                        const g = globalName(context, id);
                        if (g) judge(g.name, g.node);
                    }
                },
            };
        });
    },
});
