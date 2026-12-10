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
 *
 * The clock and chance have doors beyond those names too (DEC-155; Hence REVIEW-43 finding 3): an `Event`'s
 * `timeStamp` and a `PerformanceMark`'s `startTime` read the clock `performance.now()` reads, a `File` made with no
 * `lastModified` is stamped with the current time, Web Crypto's `subtle` draws keys, `URL.createObjectURL` a random
 * id, `AbortSignal.timeout` is a timer, `Buffer.allocUnsafe` hands out memory as it was left, and `navigator` names
 * the host. An event or a `File` the runtime makes for the code (an `AbortController`'s abort event, a `FormData`
 * entry) is not seen: a runner that must hold code to its bag also pins those members. `WeakRef` and
 * `FinalizationRegistry` answer when the garbage collector ran, which differs from run to run (DEC-158). A message
 * channel (`MessageChannel`, `MessagePort`, `BroadcastChannel`) delivers on a later turn of the event loop, a turn
 * counter as good as a timer, and the compression streams finish on another thread (DEC-175).
 * What it does not read: a capability-less channel a library reaches for you, a module imported under a name it does
 * not list, code in other files (scope `all` brings them in), and anything reached by an escape hatch (ADN0512).
 *
 * The clock has more doors than `Date.now` (DEC-154; Hence REVIEW-42 finding 2): `Intl.DateTimeFormat`'s `format()` and
 * `formatToParts()` given no instant (nothing, `undefined`, or a spread) format the current one; `Date.call()`,
 * `Date.apply()` and `Date.bind()()` call `Date()`; `new Date(...xs)` reads it when `xs` is empty; `Temporal.Now` is
 * the clock. A formatter is followed when it is used at once or bound to a `const`; one passed on, destructured or
 * held in a `let`, `Intl` or `Temporal` as a value, and `Intl.DateTimeFormat` other than made or asked
 * `supportedLocalesOf`, are reported as aliased. An argument the rule cannot read that is `undefined` when the code runs
 * (`f.format(maybe)`) is not seen: a runner that must hold code to its bag also pins `format` to refuse no instant.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    globalName,
    globalReferences,
    isGlobal,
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
    programs: {what: 'other programs', instead: "the bag's `programs` capability (`run()`, DEC-143)"},
    timer: {
        what: 'a timer',
        instead: NONE + "adorn's clock capability has no timer, and a step does not wait",
    },
    shared: {what: 'shared memory or a thread', instead: NONE + 'no capability gives one'},
    memory: {what: 'uninitialized memory', instead: '`Buffer.alloc`, which fills what it gives'},
    collector: {
        what: "the garbage collector's timing",
        instead: NONE + 'when a value is collected differs from run to run, and no capability gives it',
    },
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
    // DEC-155 (Hence REVIEW-43 finding 3): the clock `performance.now()` reads, through an event's `timeStamp`, a
    // performance entry's `startTime` and `Performance` itself; a `File`'s `lastModified`, the clock when not given.
    Performance: 'clock',
    PerformanceEntry: 'clock',
    PerformanceMark: 'clock',
    PerformanceMeasure: 'clock',
    PerformanceObserver: 'clock',
    PerformanceObserverEntryList: 'clock',
    PerformanceResourceTiming: 'clock',
    Event: 'clock',
    CustomEvent: 'clock',
    MessageEvent: 'clock',
    File: 'clock',
    // Web Crypto's classes, whose methods draw keys and nonces (DEC-155).
    Crypto: 'random',
    SubtleCrypto: 'random',
    // The host: its processor count, platform and language (DEC-155).
    navigator: 'host',
    Navigator: 'host',
    SharedArrayBuffer: 'shared',
    Atomics: 'shared',
    Worker: 'shared',
    // DEC-158: `WeakRef#deref` and a `FinalizationRegistry`'s callback answer when the collector ran.
    WeakRef: 'collector',
    FinalizationRegistry: 'collector',
    // DEC-175 (Hence REVIEW-47 finding 4): a message posted on a channel arrives on a later turn of the event loop, as
    // a timer's callback does, so counting round trips counts turns; and the compression streams do their work on
    // another thread (Node's zlib on libuv's pool), whose finishing against those turns differs from run to run.
    MessageChannel: 'timer',
    MessagePort: 'timer',
    BroadcastChannel: 'timer',
    CompressionStream: 'shared',
    DecompressionStream: 'shared',
};

/**
 * Globals whose own static members are a channel (DEC-155): the rest of their members and `new X()`, `X()` and
 * `instanceof X` reach none. Used as a value or with a computed member, they are aliased under the first channel listed.
 */
const STATIC_MEMBERS: Readonly<Record<string, Readonly<Record<string, ChannelName>>>> = {
    URL: {createObjectURL: 'random'}, // a fresh random id for each Blob
    AbortSignal: {timeout: 'timer'},
    Buffer: {allocUnsafe: 'memory', allocUnsafeSlow: 'memory'},
};

/**
 * `crypto`'s draws from a random source (Web Crypto and Node's module). `subtle` and `webcrypto` are Web Crypto,
 * whose key generation, signatures and encryption draw (DEC-155); key and prime generation draw too.
 */
const RANDOM_DRAWS = new Set([
    'randomUUID',
    'getRandomValues',
    'randomBytes',
    'randomInt',
    'randomFill',
    'randomFillSync',
    'pseudoRandomBytes',
    'subtle',
    'webcrypto',
    'generateKey',
    'generateKeySync',
    'generateKeyPair',
    'generateKeyPairSync',
    'generatePrime',
    'generatePrimeSync',
]);

/** `Date`'s own members that read no clock (DEC-154): its function members `call`, `apply` and `bind` call `Date()`. */
const DATE_STATICS = new Set(['UTC', 'parse', 'prototype', 'length', 'name']);

/** The formatter whose `format()` with no instant reads the clock (DEC-154). */
const DTF = 'Intl.DateTimeFormat';

const TS_WRAPPERS = new Set([
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSNonNullExpression',
    'TSTypeAssertion',
]);

/** The outermost of `node`'s `as`, `satisfies`, `!` and `<T>` wrappers (the node itself when it has none). */
function unwrapped(node: TSESTree.Node): TSESTree.Node {
    let cur = node;
    while (cur.parent && TS_WRAPPERS.has(cur.parent.type)) cur = cur.parent;
    return cur;
}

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

            /** `undefined` (the global) or `void x`: an argument that gives a formatter no instant. */
            const isUndefined = (n: TSESTree.Node) =>
                (n.type === 'Identifier' && n.name === 'undefined' && isGlobal(context, n)) ||
                (n.type === 'UnaryExpression' && n.operator === 'void');

            /**
             * A use of a formatter's member (DEC-154): `format` and `formatToParts` called with no instant, with
             * `undefined` or with a spread (which may be empty) read the clock; either read without a call is a bound
             * function passed on. A computed member is not followed. `resolvedOptions`, `formatRange` (which needs both
             * instants) and the rest read no clock.
             */
            const formatterMember = (m: TSESTree.MemberExpression) => {
                const prop = staticProperty(m);
                if (prop === null) return aliased(m, DTF, 'clock');
                if (prop !== 'format' && prop !== 'formatToParts') return;
                const at = unwrapped(m);
                const call = at.parent;
                if (call && call.type === 'CallExpression' && call.callee === at) {
                    const a = call.arguments[0];
                    if (!a || a.type === 'SpreadElement' || isUndefined(a))
                        channel(call, `${DTF}#${prop}()`, 'clock');
                    return;
                }
                return aliased(m, `${DTF}#${prop}`, 'clock');
            };

            /**
             * A formatter made at `made` (`new Intl.DateTimeFormat(...)` or a call): used at once through a member, or
             * bound to a `const` whose every use is a member. Anything else (passed on, destructured, a `let`) cannot
             * be followed.
             */
            const formatter = (made: TSESTree.Node) => {
                const m = memberOf(made);
                if (m) return formatterMember(m);
                const at = unwrapped(made);
                const p = at.parent;
                if (
                    p &&
                    p.type === 'VariableDeclarator' &&
                    p.init === at &&
                    p.id.type === 'Identifier' &&
                    p.parent.type === 'VariableDeclaration' &&
                    p.parent.kind === 'const'
                ) {
                    for (const v of context.sourceCode.getDeclaredVariables(p)) {
                        for (const ref of v.references) {
                            if (ref.isWrite()) continue;
                            const use = memberOf(ref.identifier);
                            if (use) formatterMember(use);
                            else aliased(ref.identifier, DTF, 'clock');
                        }
                    }
                    return;
                }
                return aliased(made, DTF, 'clock');
            };

            /** `Intl.DateTimeFormat`, standing at `dtf` (DEC-154). */
            const dateTimeFormat = (dtf: TSESTree.Node) => {
                const at = unwrapped(dtf);
                const p = at.parent;
                if (p && (p.type === 'NewExpression' || p.type === 'CallExpression') && p.callee === at)
                    return formatter(p);
                const m = memberOf(dtf);
                if (m && staticProperty(m) === 'supportedLocalesOf') return;
                return aliased(dtf, DTF, 'clock');
            };

            /** A global (or `globalThis.X`) named `name`, standing at `node`. */
            const judge = (name: string, node: TSESTree.Node) => {
                const fixed = own(GLOBALS, name);
                if (fixed) return channel(node, name, fixed);
                const m = memberOf(node);
                const prop = m ? staticProperty(m) : null;
                const members = own(STATIC_MEMBERS, name);
                if (members) {
                    const at = unwrapped(node);
                    const p = at.parent;
                    if (p && (p.type === 'NewExpression' || p.type === 'CallExpression') && p.callee === at)
                        return;
                    if (p && p.type === 'BinaryExpression' && p.operator === 'instanceof' && p.right === at)
                        return;
                    if (m && prop !== null) {
                        const c = own(members, prop);
                        if (c) channel(m, `${name}.${prop}`, c);
                        return;
                    }
                    return aliased(node, name, Object.values(members)[0]);
                }
                switch (name) {
                    case 'Date': {
                        const p = node.parent;
                        if (p && p.type === 'NewExpression' && p.callee === node) {
                            if (p.arguments.length === 0) channel(p, 'new Date()', 'clock');
                            // `new Date(...xs)` reads the clock when `xs` is empty (DEC-154).
                            else if (p.arguments[0].type === 'SpreadElement')
                                channel(p, 'new Date(...)', 'clock');
                            return;
                        }
                        if (p && p.type === 'CallExpression' && p.callee === node)
                            return channel(p, 'Date()', 'clock');
                        if (p && p.type === 'BinaryExpression' && p.operator === 'instanceof') return;
                        if (m && prop === 'now') return channel(m, 'Date.now', 'clock');
                        if (m && prop !== null && DATE_STATICS.has(prop)) return; // Date.UTC, Date.parse: no clock
                        // `Date.call()`, `Date.apply()` and `Date.bind()()` call `Date()`, which reads it (DEC-154).
                        if (m && prop !== null) return channel(m, `Date.${prop}`, 'clock');
                        return aliased(node, 'Date', 'clock');
                    }
                    case 'Intl':
                        // `Intl` as a value or with a computed member can reach `DateTimeFormat` unseen (DEC-154).
                        if (!m || prop === null) return aliased(node, 'Intl', 'clock');
                        if (prop === 'DateTimeFormat') return dateTimeFormat(m);
                        return; // NumberFormat, Collator, ...: no clock
                    case 'Temporal':
                        if (!m || prop === null) return aliased(node, 'Temporal', 'clock');
                        if (prop === 'Now') return channel(m, 'Temporal.Now', 'clock');
                        return; // Temporal.PlainDate, Temporal.Instant, ...: no clock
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
