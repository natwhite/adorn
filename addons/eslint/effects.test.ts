/**
 * The effects rules (DEC-140), through typescript-eslint's typed RuleTester: for each rule, code it must accept and
 * code it must report. Each in-scope case declares a contracted step (adorn's `contract()` from the repository root),
 * so the file is judged; the out-of-scope cases show the same code passes where no step is declared, and that
 * `{scope: 'all'}` judges it anyway.
 */

import * as path from 'path';
import {ESLint} from 'eslint';
import {configs} from './index';
import {FIXTURES, ruleTester} from './tester';
import {effectsDeclared} from './rules/effects-declared';
import {explicitLocale} from './rules/explicit-locale';
import {CHANNELS, noAmbientEffect} from './rules/no-ambient-effect';
import {HATCHES, noEscapeHatch} from './rules/no-escape-hatch';
import {noModuleState} from './rules/no-module-state';
import {noRecursion} from './rules/no-recursion';
import {pureClauses} from './rules/pure-clauses';

const HEADER =
    'import {Contract, Contracts, Effects, Ensures, GreaterThan, Requires, Validate, contract} ' +
    "from '../../../index';\n" +
    "import type {Capabilities} from '../../../index';\n" +
    'void [Contract, Contracts, Effects, Ensures, GreaterThan, Requires, Validate];\n';

/** A contracted step that declares its (no) effects: it puts the file in scope and is itself clean. */
const STEP =
    'export const step = contract({params: [Contracts.defined()], effects: []}, (caps: Capabilities) => caps);\n';

/** A file that declares a step, then `body`. */
const inScope = (body: string) => ({code: HEADER + STEP + body, filename: 'file.ts'});
/** A file that declares no step: only `body` (no adorn import at all). */
const outOfScope = (body: string) => ({code: body, filename: 'file.ts'});

type Channel = keyof typeof CHANNELS;
const ambient = (name: string, c: Channel) => ({messageId: 'ambient' as const, data: {name, ...CHANNELS[c]}});
const aliased = (name: string, c: Channel) => ({messageId: 'aliased' as const, data: {name, ...CHANNELS[c]}});

ruleTester.run('no-ambient-effect (ADN0511)', noAmbientEffect, {
    valid: [
        inScope(''),
        // The right way: every use goes through the bag.
        inScope(
            "export const read = contract({params: [Contracts.defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['in/**']}}]},\n" +
                "    (caps: Capabilities) => caps.files!.readSync('in/a.txt') + String(caps.clock?.now()) + String(caps.randomness?.next()));\n",
        ),
        // Date and Math without the clock or a random draw; crypto without one; a type-only import; a parameter named fetch.
        inScope(
            'export const a = [new Date(0), Date.UTC(2020, 0, 1), Date.parse("2020-01-01"), Math.max(1, 2)];\n' +
                'export const isDate = (x: unknown) => x instanceof Date;\n' +
                "import {createHash} from 'crypto';\nexport const h = () => createHash('sha256');\n" +
                "import type {Stats} from 'fs';\nexport type S = Stats;\n" +
                'export const call = (fetch: () => number) => fetch();\n' +
                "import * as path from 'path';\nexport const j = path.join('a', 'b');\n",
        ),
        // DEC-154: a formatter given the instant it formats, Intl's other services, and Temporal without `Now` read no
        // clock; `Date.prototype` reads none either.
        inScope(
            "const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\n" +
                'export const t = (d: Date) => f.format(d) + f.formatToParts(d).length + f.resolvedOptions().locale;\n' +
                "export const u = (d: Date) => new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).format(d);\n" +
                "export const v = (d: Date) => Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).formatToParts(d);\n" +
                "export const s = Intl.DateTimeFormat.supportedLocalesOf(['en-US']);\n" +
                "export const n = new Intl.NumberFormat('en-US').format(1);\n" +
                "export const p = Temporal.PlainDate.from('2020-01-01');\n" +
                'export const g = Date.prototype.getTime.call(new Date(0));\n',
        ),
        // DEC-155: URL, AbortSignal and Buffer other than their listed members, and a digest from node's crypto, reach
        // no clock and no random source.
        inScope(
            "export const u = new URL('https://example.test/a').pathname + String(URL.canParse('x'));\n" +
                'export const isUrl = (x: unknown) => x instanceof URL;\n' +
                'export const r = (b: Blob) => URL.revokeObjectURL(String(b.size));\n' +
                'export const a = [AbortSignal.abort(), new AbortController().signal];\n' +
                "export const b = [Buffer.from('x'), Buffer.alloc(8), Buffer.isBuffer(0), Buffer.byteLength('x')];\n" +
                'export const isBuf = (x: unknown) => x instanceof Buffer;\n' +
                "import {createHash as hash} from 'node:crypto';\nexport const d = () => hash('sha256').digest('hex');\n",
        ),
        // No step declared: the same ambient code is not this rule's business.
        outOfScope(
            "import * as fs from 'fs';\nexport const r = () => fs.readFileSync('x', 'utf8') + Date.now() + Math.random();\n",
        ),
        // A local function named contract is not adorn's, so it declares no step.
        outOfScope(
            'function contract(a: unknown, b: unknown) { return [a, b]; }\ncontract({}, 1);\nexport const n = () => Date.now();\n',
        ),
    ],
    invalid: [
        {...inScope("import * as fs from 'fs';\nvoid fs;\n"), errors: [ambient('fs', 'files')]},
        {
            ...inScope("import {readFileSync} from 'node:fs';\nvoid readFileSync;\n"),
            errors: [ambient('node:fs', 'files')],
        },
        {...inScope("import fs = require('fs');\nvoid fs;\n"), errors: [ambient('fs', 'files')]},
        {...inScope("export * from 'fs/promises';\n"), errors: [ambient('fs/promises', 'files')]},
        {
            ...inScope("export const cp = require('child_process');\n"),
            errors: [ambient('child_process', 'programs')],
        },
        {...inScope("import * as http from 'http';\nvoid http;\n"), errors: [ambient('http', 'network')]},
        {
            ...inScope("export const get = () => fetch('https://example.test');\n"),
            errors: [ambient('fetch', 'network')],
        },
        {
            ...inScope("export const get = () => globalThis.fetch('https://example.test');\n"),
            errors: [ambient('fetch', 'network')],
        },
        {...inScope('export const t = () => Date.now();\n'), errors: [ambient('Date.now', 'clock')]},
        {...inScope('export const t = () => new Date();\n'), errors: [ambient('new Date()', 'clock')]},
        {...inScope('export const t = () => Date();\n'), errors: [ambient('Date()', 'clock')]},
        {
            ...inScope('export const t = () => performance.now();\n'),
            errors: [ambient('performance', 'clock')],
        },
        {...inScope('export const r = () => Math.random();\n'), errors: [ambient('Math.random', 'random')]},
        {
            ...inScope('export const r = () => crypto.randomUUID();\n'),
            errors: [ambient('crypto.randomUUID', 'random')],
        },
        {
            ...inScope('export const r = (a: Uint8Array) => crypto.getRandomValues(a);\n'),
            errors: [ambient('crypto.getRandomValues', 'random')],
        },
        {
            ...inScope("import {randomBytes} from 'crypto';\nvoid randomBytes;\n"),
            errors: [ambient('randomBytes', 'random')],
        },
        {
            ...inScope("import * as c from 'node:crypto';\nexport const r = () => c.randomInt(3);\n"),
            errors: [ambient('c.randomInt', 'random')],
        },
        {...inScope('export const e = () => process.env.HOME;\n'), errors: [ambient('process.env', 'env')]},
        {...inScope('export const e = () => process.cwd();\n'), errors: [ambient('process.cwd', 'host')]},
        {
            ...inScope('export const stop = () => process.exit(1);\n'),
            errors: [{messageId: 'exit', data: {name: 'process.exit'}}],
        },
        {...inScope("export const log = () => console.log('x');\n"), errors: [ambient('console', 'log')]},
        {
            ...inScope('export const later = () => setTimeout(() => 0, 10);\n'),
            errors: [ambient('setTimeout', 'timer')],
        },
        {
            ...inScope('export const s = new SharedArrayBuffer(8);\n'),
            errors: [ambient('SharedArrayBuffer', 'shared')],
        },
        {
            ...inScope('const M = Math;\nexport const m = M.max(1, 2);\n'),
            errors: [aliased('Math', 'random')],
        },
        {
            ...inScope('const {now} = Date;\nexport const n = now;\n'),
            errors: [aliased('Date', 'clock')],
        },
        // DEC-154 (Hence REVIEW-42 finding 2): the clock read through Intl, Temporal and Date's own function members.
        {
            ...inScope(
                "export const t = () => new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).format();\n",
            ),
            errors: [ambient('Intl.DateTimeFormat#format()', 'clock')],
        },
        {
            ...inScope(
                "export const t = () => Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).formatToParts();\n",
            ),
            errors: [ambient('Intl.DateTimeFormat#formatToParts()', 'clock')],
        },
        {
            ...inScope(
                "const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\nexport const t = () => f.format();\n",
            ),
            errors: [ambient('Intl.DateTimeFormat#format()', 'clock')],
        },
        {
            ...inScope(
                "const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\nexport const t = () => f.format(undefined);\n",
            ),
            errors: [ambient('Intl.DateTimeFormat#format()', 'clock')],
        },
        {
            ...inScope(
                "export const t = (xs: Date[]) => new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}).format(...xs);\n",
            ),
            errors: [ambient('Intl.DateTimeFormat#format()', 'clock')],
        },
        {
            ...inScope(
                "const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\nexport const g = f.format;\n",
            ),
            errors: [aliased('Intl.DateTimeFormat#format', 'clock')],
        },
        {
            ...inScope(
                "const f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\nexport const g = [f];\n",
            ),
            errors: [aliased('Intl.DateTimeFormat', 'clock')],
        },
        {
            ...inScope(
                "let f = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\nexport const t = () => f;\n",
            ),
            errors: [aliased('Intl.DateTimeFormat', 'clock')],
        },
        {
            ...inScope("export const {format} = new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'});\n"),
            errors: [aliased('Intl.DateTimeFormat', 'clock')],
        },
        {
            ...inScope('export const D = Intl.DateTimeFormat;\n'),
            errors: [aliased('Intl.DateTimeFormat', 'clock')],
        },
        {
            ...inScope('export const p = Intl.DateTimeFormat.prototype;\n'),
            errors: [aliased('Intl.DateTimeFormat', 'clock')],
        },
        {...inScope('export const I = Intl;\n'), errors: [aliased('Intl', 'clock')]},
        {
            ...inScope("export const I = (k: 'DateTimeFormat') => Intl[k];\n"),
            errors: [aliased('Intl', 'clock')],
        },
        {
            ...inScope('export const t = () => globalThis.Intl.DateTimeFormat().format();\n'),
            errors: [ambient('Intl.DateTimeFormat#format()', 'clock')],
        },
        {
            ...inScope('export const t = () => Temporal.Now.instant();\n'),
            errors: [ambient('Temporal.Now', 'clock')],
        },
        {...inScope('export const T = Temporal;\n'), errors: [aliased('Temporal', 'clock')]},
        {...inScope('export const t = () => Date.call(null);\n'), errors: [ambient('Date.call', 'clock')]},
        {
            ...inScope('export const t = () => Date.apply(null, []);\n'),
            errors: [ambient('Date.apply', 'clock')],
        },
        {...inScope('export const t = () => Date.bind(null)();\n'), errors: [ambient('Date.bind', 'clock')]},
        {
            ...inScope('export const t = (xs: never[]) => new Date(...xs);\n'),
            errors: [ambient('new Date(...)', 'clock')],
        },
        // DEC-155 (Hence REVIEW-43 finding 3): the clock and chance through globals the rule did not list.
        {
            ...inScope("export const t = () => new Event('x').timeStamp;\n"),
            errors: [ambient('Event', 'clock')],
        },
        {
            ...inScope("export const t = () => new CustomEvent('x').timeStamp;\n"),
            errors: [ambient('CustomEvent', 'clock')],
        },
        {
            ...inScope("export const t = () => new MessageEvent('x').timeStamp;\n"),
            errors: [ambient('MessageEvent', 'clock')],
        },
        {
            ...inScope("export const t = () => new PerformanceMark('x').startTime;\n"),
            errors: [ambient('PerformanceMark', 'clock')],
        },
        {
            ...inScope('export const t = (p: object) => Performance.prototype.now.call(p);\n'),
            errors: [ambient('Performance', 'clock')],
        },
        {
            ...inScope('export const t = () => globalThis.PerformanceEntry;\n'),
            errors: [ambient('PerformanceEntry', 'clock')],
        },
        {
            ...inScope("export const t = () => new File([], 'n').lastModified;\n"),
            errors: [ambient('File', 'clock')],
        },
        {
            ...inScope(
                "export const k = () => crypto.subtle.generateKey({name: 'HMAC', hash: 'SHA-256'}, true, ['sign']);\n",
            ),
            errors: [ambient('crypto.subtle', 'random')],
        },
        {
            ...inScope('export const k = (c: object) => SubtleCrypto.prototype.generateKey.call(c);\n'),
            errors: [ambient('SubtleCrypto', 'random')],
        },
        {
            ...inScope("import {webcrypto} from 'node:crypto';\nvoid webcrypto;\n"),
            errors: [ambient('webcrypto', 'random')],
        },
        {
            ...inScope(
                "import * as c from 'crypto';\nexport const k = () => c.generateKeyPairSync('ed25519');\n",
            ),
            errors: [ambient('c.generateKeyPairSync', 'random')],
        },
        {
            ...inScope("export const u = () => URL.createObjectURL(new Blob(['']));\n"),
            errors: [ambient('URL.createObjectURL', 'random')],
        },
        {
            ...inScope("export const u = () => globalThis.URL['createObjectURL'](new Blob(['']));\n"),
            errors: [ambient('URL.createObjectURL', 'random')],
        },
        {...inScope('export const U = URL;\n'), errors: [aliased('URL', 'random')]},
        {
            ...inScope("export const u = (k: 'createObjectURL') => URL[k];\n"),
            errors: [aliased('URL', 'random')],
        },
        {
            ...inScope('export const s = () => AbortSignal.timeout(10);\n'),
            errors: [ambient('AbortSignal.timeout', 'timer')],
        },
        {
            ...inScope('export const b = () => Buffer.allocUnsafe(8);\n'),
            errors: [ambient('Buffer.allocUnsafe', 'memory')],
        },
        {
            ...inScope('export const b = () => Buffer.allocUnsafeSlow(8);\n'),
            errors: [ambient('Buffer.allocUnsafeSlow', 'memory')],
        },
        {
            ...inScope('export const n = () => navigator.hardwareConcurrency;\n'),
            errors: [ambient('navigator', 'host')],
        },
        // DEC-158: the collector's timing, through WeakRef and FinalizationRegistry, bare or through globalThis.
        {
            ...inScope('export const w = (o: object) => new WeakRef(o).deref();\n'),
            errors: [ambient('WeakRef', 'collector')],
        },
        {
            ...inScope('export const r = () => new FinalizationRegistry((k: string) => void k);\n'),
            errors: [ambient('FinalizationRegistry', 'collector')],
        },
        {
            ...inScope('export const W = globalThis.WeakRef;\n'),
            errors: [ambient('WeakRef', 'collector')],
        },
        // DEC-175 (Hence REVIEW-47 finding 4): a channel's message arrives on a later turn; compression runs on a thread.
        {
            ...inScope('export const c = () => new MessageChannel().port1;\n'),
            errors: [ambient('MessageChannel', 'timer')],
        },
        {
            ...inScope('export const p = (x: unknown) => x instanceof MessagePort;\n'),
            errors: [ambient('MessagePort', 'timer')],
        },
        {
            ...inScope("export const b = () => new BroadcastChannel('x');\n"),
            errors: [ambient('BroadcastChannel', 'timer')],
        },
        {
            ...inScope("export const z = () => new globalThis.CompressionStream('gzip');\n"),
            errors: [ambient('CompressionStream', 'shared')],
        },
        {
            ...inScope("export const u = () => new DecompressionStream('gzip');\n"),
            errors: [ambient('DecompressionStream', 'shared')],
        },
        // {scope: 'all'}: a module with no step of its own is judged too.
        {
            ...outOfScope("import * as fs from 'fs';\nvoid fs;\n"),
            options: [{scope: 'all'}],
            errors: [ambient('fs', 'files')],
        },
    ],
});

const hatch = (h: keyof typeof HATCHES) => ({messageId: 'hatch' as const, data: {what: HATCHES[h]}});

ruleTester.run('no-escape-hatch (ADN0512)', noEscapeHatch, {
    valid: [
        inScope(''),
        inScope("export const p = require('path');\n"),
        inScope("export const s = [Symbol('x'), Symbol.for('my.app')];\n"),
        inScope('export type G = typeof globalThis;\nexport const A = globalThis.Array;\n'),
        outOfScope("export const v = eval('1');\n"),
        // Hence DEC-410: the rest of `adorn/observe` is not the recorder seam, nor is a type.
        inScope("import {nextCallId} from 'adorn/observe';\nvoid nextCallId;\n"),
        inScope("import type {CallRecorder} from 'adorn/observe';\nexport type R = CallRecorder;\n"),
        inScope("import {type CallRecorder} from 'adorn/observe';\nexport type R = CallRecorder;\n"),
        // DEC-152: a class's own constructor, an object literal's key, a type, and `Symbol`'s static members are no hatch.
        inScope(
            "export class K { constructor(readonly n: number) {} }\nexport const o = {constructor: 1};\nexport type C = 'constructor';\nexport const it = Symbol.iterator;\nexport const s = Symbol('x');\n",
        ),
        // DEC-156: `module.exports` and `typeof module` are no hatch.
        inScope("module.exports.n = 1;\nexport const cjs = typeof module !== 'undefined';\n"),
    ],
    invalid: [
        {...inScope("export const v = eval('1');\n"), errors: [hatch('eval')]},
        {...inScope("export const v = (0, eval)('1');\n"), errors: [hatch('eval')]},
        {...inScope("export const f = new Function('return 1');\n"), errors: [hatch('function')]},
        {...inScope("export const f = Function('return 1');\n"), errors: [hatch('function')]},
        {...inScope("export const f = (() => 0).constructor('return 1');\n"), errors: [hatch('constructor')]},
        {...inScope("export const m = () => import('fs');\n"), errors: [hatch('import')]},
        {...inScope('export const m = (name: string) => require(name);\n'), errors: [hatch('require')]},
        {...inScope('export const r = require;\n'), errors: [hatch('require')]},
        {...inScope("import * as vm from 'vm';\nvoid vm;\n"), errors: [hatch('vm')]},
        {
            ...inScope("import {createRequire} from 'node:module';\nvoid createRequire;\n"),
            errors: [hatch('module')],
        },
        {...inScope("export const a = require('./addon.node');\n"), errors: [hatch('native')]},
        {
            ...inScope("export const a = (m: {exports: unknown}) => process.dlopen(m, 'x.node');\n"),
            errors: [hatch('native')],
        },
        {...inScope('export const w = WebAssembly;\n'), errors: [hatch('wasm')]},
        {
            ...inScope('export const g = (key: string) => (globalThis as never)[key];\n'),
            errors: [hatch('globalComputed')],
        },
        {...inScope('export const keys = Object.keys(globalThis);\n'), errors: [hatch('globalValue')]},
        // REVIEW-FR3 finding 4: adorn's registry holds every bag's unguarded original.
        {
            ...inScope("export const reg = (globalThis as never)[Symbol.for('adorn.singletons.v1')];\n"),
            errors: [hatch('globalComputed'), hatch('registry')],
        },
        {...inScope('export const s = (k: string) => Symbol.for(k);\n'), errors: [hatch('registry')]},
        // Hence REVIEW-40 finding 2 (Hence DEC-410): the run recorder seam, reached by import rather than the registry.
        {
            ...inScope("import {setCallRecorder} from 'adorn/observe';\nvoid setCallRecorder;\n"),
            errors: [hatch('recorder')],
        },
        {
            ...inScope("import {getCallRecorder as g} from 'adorn/observe';\nvoid g;\n"),
            errors: [hatch('recorder')],
        },
        {...inScope("import * as o from 'adorn/observe';\nvoid o;\n"), errors: [hatch('recorder')]},
        {...inScope("export {guardProbing} from 'adorn/observe';\n"), errors: [hatch('recorder')]},
        {...inScope("export * from 'adorn/observe';\n"), errors: [hatch('recorder')]},
        {
            ...inScope("import {createRecorder} from 'adorn/record';\nvoid createRecorder;\n"),
            errors: [hatch('recorder')],
        },
        {...inScope("export const o = require('adorn/observe');\n"), errors: [hatch('recorder')]},
        // DEC-152, Hence REVIEW-41 finding 5: the Function constructor read as a value, then called, reached the
        // recorder through the registry in a string the lint does not read.
        {
            ...inScope(
                'const make = (() => 0).constructor;\nexport const r = make("return globalThis[Symbol.for(\'adorn.singletons.v1\')].callRecorder.recorder")();\n',
            ),
            errors: [hatch('constructor')],
        },
        {...inScope("export const make = (() => 0)['constructor'];\n"), errors: [hatch('constructor')]},
        {
            ...inScope('const {constructor: make} = () => 0;\nexport const m = make;\n'),
            errors: [hatch('constructor')],
        },
        {
            ...inScope("const {['constructor']: make} = () => 0;\nexport const m = make;\n"),
            errors: [hatch('constructor')],
        },
        {
            ...inScope("export const make = Reflect.get(() => 0, 'constructor');\n"),
            errors: [hatch('constructor')],
        },
        {
            ...inScope('export const make = Object.getPrototypeOf(async () => 0).constructor;\n'),
            errors: [hatch('constructor')],
        },
        {...inScope('export const f = Symbol.for;\n'), errors: [hatch('registry')]},
        {
            ...inScope("const S = Symbol;\nexport const k = S.for('adorn.singletons.v1');\n"),
            errors: [hatch('registry')],
        },
        {...inScope("export const f = (k: 'for') => Symbol[k];\n"), errors: [hatch('registry')]},
        {
            ...inScope("export const k = globalThis.Symbol.for('adorn.singletons.v1');\n"),
            errors: [hatch('registry')],
        },
        // DEC-153 (Hence REVIEW-42 finding 1): a module named by a URL is text the lint never reads.
        {
            ...inScope(
                'import reach from \'data:text/javascript,export default () => globalThis[Symbol.for("adorn.singletons.v1")]\';\nvoid reach;\n',
            ),
            errors: [hatch('url')],
        },
        {...inScope("export * from 'https://example.test/m.js';\n"), errors: [hatch('url')]},
        {...inScope("export {x} from 'http://example.test/m.js';\n"), errors: [hatch('url')]},
        {...inScope("export const m = require('file:///tmp/m.js');\n"), errors: [hatch('url')]},
        {...inScope("import m = require('blob:nodedata:1');\nvoid m;\n"), errors: [hatch('url')]},
        {...inScope("import 'DATA:text/javascript,1';\n"), errors: [hatch('url')]},
        // DEC-156 (Hence REVIEW-43 finding 1): CommonJS's module system, reached from `module`, compiles text as code.
        {
            ...inScope(
                "const proto = Object.getPrototypeOf(module);\nexport const run = (t: string) => proto._compile.call(Object.create(proto), t, 'x.cjs');\n",
            ),
            errors: [hatch('cjsModule')],
        },
        {
            ...inScope("export const c = (t: string) => module._compile(t, 'x.cjs');\n"),
            errors: [hatch('cjsModule')],
        },
        {...inScope("export const c = (k: '_compile') => module[k];\n"), errors: [hatch('cjsModule')]},
        {...inScope('export const m = module;\n'), errors: [hatch('cjsModule')]},
    ],
});

ruleTester.run('no-module-state (ADN0513)', noModuleState, {
    valid: [
        inScope(''),
        inScope('const k = 1;\nexport class K { static readonly max = 3; }\nexport const f = () => k;\n'),
        // Initialisation at module level, and state local to a call.
        inScope(
            // DEC-185: the function returns a member of `o`, not `o` itself, which would hand module state on.
            'const o = {a: 1};\no.a = 2;\nexport const f = () => { const p = {a: 1}; p.a = 2; let n = 0; n++; return [o.a, p, n]; };\n',
        ),
        outOfScope('let n = 0;\nexport const f = () => n++;\n'),
        // A collection filled at module level, read inside a function, or local to a call (DEC-175).
        inScope(
            'const table = new Map([["a", 1]]);\ntable.set("b", 2);\nexport const f = (xs: number[]) => { const m = new Map<string, number>(); m.set("c", 3); xs.push(1); return [table.get("a"), m]; };\n',
        ),
    ],
    invalid: [
        {
            ...inScope('let n = 0;\nexport const f = () => n;\n'),
            errors: [{messageId: 'moduleBinding', data: {kind: 'let', name: 'n'}}],
        },
        {
            ...inScope('export var v = 1;\n'),
            errors: [{messageId: 'moduleBinding', data: {kind: 'var', name: 'v'}}],
        },
        {
            ...inScope('export class K { static count = 0; }\n'),
            errors: [{messageId: 'staticField', data: {name: 'count'}}],
        },
        {
            ...inScope('const cache = {last: 0};\nexport function f(x: number) { cache.last = x; }\n'),
            errors: [{messageId: 'moduleWrite', data: {name: 'cache'}}],
        },
        {
            ...inScope(
                'const cache: {last?: number} = {};\nexport const f = () => { delete cache.last; };\n',
            ),
            errors: [{messageId: 'moduleWrite', data: {name: 'cache'}}],
        },
        // DEC-175 (Hence REVIEW-47 finding 3): a method that changes a module-level collection in place.
        {
            ...inScope(
                'const relay = new Map<string, () => void>();\nexport const f = (r: () => void) => { relay.set("ask", r); };\n',
            ),
            errors: [{messageId: 'moduleMutation', data: {method: 'set', name: 'relay'}}],
        },
        {
            ...inScope(
                "const seen: number[] = [];\nconst s = new Set<number>();\nexport function g(x: number) { seen.push(x); s['add'](x); }\n",
            ),
            errors: [
                {messageId: 'moduleMutation', data: {method: 'push', name: 'seen'}},
                {messageId: 'moduleMutation', data: {method: 'add', name: 's'}},
            ],
        },
        {
            ...inScope('(Array.prototype as unknown as {f: number}).f = 1;\nglobalThis.name = "x";\n'),
            errors: [
                {messageId: 'globalWrite', data: {name: "'Array'"}},
                {messageId: 'globalWrite', data: {name: 'the global object'}},
            ],
        },
    ],
});

const TZ = "a stated `timeZone` option ('UTC', or one passed in)";

ruleTester.run('explicit-locale (ADN0514)', explicitLocale, {
    valid: [
        inScope(
            "export const a = [(1).toLocaleString('en-US'), 'a'.localeCompare('b', 'en'), new Intl.NumberFormat('en-US'),\n" +
                "    new Intl.DateTimeFormat('en-US', {timeZone: 'UTC'}), new Date(0).getUTCHours(),\n" +
                "    new Date(0).toLocaleString('en-US', {timeZone: 'UTC'}), new Date(0).toISOString()];\n" +
                'export const notADate = {getHours: () => 1, toString: () => "x"};\nexport const h = notADate.getHours();\n',
        ),
        outOfScope('export const s = (1).toLocaleString();\n'),
    ],
    invalid: [
        {
            ...inScope('export const s = (1).toLocaleString();\n'),
            errors: [{messageId: 'locale', data: {name: 'toLocaleString'}}],
        },
        {
            ...inScope("export const c = 'a'.localeCompare('b');\n"),
            errors: [{messageId: 'locale', data: {name: 'localeCompare'}}],
        },
        {
            ...inScope("export const u = 'a'.toLocaleUpperCase(undefined);\n"),
            errors: [{messageId: 'locale', data: {name: 'toLocaleUpperCase'}}],
        },
        {
            ...inScope('export const f = new Intl.NumberFormat();\n'),
            errors: [{messageId: 'locale', data: {name: 'Intl.NumberFormat'}}],
        },
        {
            ...inScope("export const f = Intl.DateTimeFormat('en-US');\n"),
            errors: [{messageId: 'timeZone', data: {name: 'Intl.DateTimeFormat', instead: TZ}}],
        },
        {
            ...inScope('export const h = new Date(0).getHours();\n'),
            errors: [{messageId: 'timeZone', data: {name: 'getHours', instead: 'getUTCHours()'}}],
        },
        {
            ...inScope('export const s = (d: Date) => d.toString();\n'),
            errors: [{messageId: 'timeZone', data: {name: 'toString', instead: 'toISOString()'}}],
        },
        {
            ...inScope("export const s = new Date(0).toLocaleString('en-US');\n"),
            errors: [{messageId: 'timeZone', data: {name: 'toLocaleString', instead: TZ}}],
        },
        {
            ...inScope('export const o = (d: {getTimezoneOffset(): number}) => d.getTimezoneOffset();\n'),
            errors: [
                {messageId: 'timeZone', data: {name: 'getTimezoneOffset', instead: 'a time zone passed in'}},
            ],
        },
    ],
});

ruleTester.run('no-recursion (ADN0515)', noRecursion, {
    valid: [
        inScope('function f() { return 1; }\nexport function g() { return f(); }\n'),
        inScope('export class K { a(): number { return this.b(); } b(): number { return 1; } }\n'),
        // An inner function shadowing the name is another function.
        inScope('export function f(): number { const g = (f: () => number) => f(); return g(() => 1); }\n'),
        outOfScope('export function f(n: number): number { return n ? f(n - 1) : 0; }\n'),
    ],
    invalid: [
        {
            ...inScope('export function f(n: number): number { return n <= 0 ? 0 : f(n - 1); }\n'),
            errors: [{messageId: 'recursive', data: {name: 'f', through: ''}}],
        },
        {
            ...inScope('export const g = (n: number): number => (n ? g(n - 1) : 0);\n'),
            errors: [{messageId: 'recursive', data: {name: 'g', through: ''}}],
        },
        {
            ...inScope('function a(): number { return b(); }\nexport function b(): number { return a(); }\n'),
            errors: [
                {messageId: 'recursive', data: {name: 'a', through: " (through 'b')"}},
                {messageId: 'recursive', data: {name: 'b', through: " (through 'a')"}},
            ],
        },
        {
            ...inScope('export class K { m(n: number): number { return n ? this.m(n - 1) : 0; } }\n'),
            errors: [{messageId: 'recursive', data: {name: 'm', through: ''}}],
        },
        {
            ...inScope('export class K { static s(n: number): number { return n ? K.s(n - 1) : 0; } }\n'),
            errors: [{messageId: 'recursive', data: {name: 's', through: ''}}],
        },
        {
            ...inScope(
                'export function h(xs: number[]): number { return xs.map(x => h([x - 1])).length; }\n',
            ),
            errors: [{messageId: 'recursive', data: {name: 'h', through: ''}}],
        },
    ],
});

ruleTester.run('pure-clauses (ADN0516)', pureClauses, {
    valid: [
        inScope(
            'export const f = contract({params: [Contracts.defined()], effects: [], requires: [(x: number) => { let y = x; y += 1; const o = {a: y}; o.a = 2; return o.a > 0; }]}, (x: number) => x);\n',
        ),
        inScope(
            'export const g = contract({params: [Contracts.defined()], effects: [], ensures: [{predicate: (r: number) => r > 0}]}, (x: number) => x);\n',
        ),
    ],
    invalid: [
        {
            ...inScope(
                'let calls = 0;\nexport const f = contract({params: [Contracts.defined()], effects: [], requires: [(x: number) => { calls++; return x > 0; }]}, (x: number) => x);\n',
            ),
            errors: [{messageId: 'writes', data: {name: 'calls'}}],
        },
        {
            ...inScope(
                'export const f = contract({params: [Contracts.defined()], effects: [], ensures: [{predicate: (r: unknown, x: {n: number}) => { x.n = 0; return true; }}]}, (x: {n: number}) => x);\n',
            ),
            errors: [{messageId: 'writes', data: {name: 'x'}}],
        },
        {
            ...inScope(
                'export class K { @Validate() @Requires((x: {n: number}) => { delete (x as {n?: number}).n; return true; }) run(@GreaterThan(0) n: number) { return n; } }\n',
            ),
            errors: [{messageId: 'writes', data: {name: 'x'}}],
        },
    ],
});

ruleTester.run('effects-declared (ADN0517)', effectsDeclared, {
    valid: [
        inScope(''),
        inScope(
            'const spec = {params: [Contracts.defined()]};\nexport const f = contract(spec, (x: unknown) => x);\n',
        ),
        inScope(
            'const more = {effects: []};\nexport const f = contract({params: [Contracts.defined()], ...more}, (x: unknown) => x);\n',
        ),
        inScope('export class K { @Validate() @Effects([]) run(@GreaterThan(0) n: number) { return n; } }\n'),
    ],
    invalid: [
        {
            ...inScope('export const f = contract({params: [Contracts.defined()]}, (x: unknown) => x);\n'),
            errors: [{messageId: 'spec'}],
        },
        {
            ...inScope(
                'export const f = contract.checked({params: [Contracts.defined()]}, (x: unknown) => x);\n',
            ),
            errors: [{messageId: 'spec'}],
        },
        {
            ...inScope('@Contract() export class K { run(@GreaterThan(0) n: number) { return n; } }\n'),
            errors: [{messageId: 'method', data: {method: 'run'}}],
        },
    ],
});

describe('the effects preset in ESLint (DEC-140)', () => {
    // As in plugin.test.ts: a typed program over the fixture, not inferred from the files on disk.
    const eslint = new ESLint({
        cwd: FIXTURES,
        overrideConfigFile: true,
        overrideConfig: [
            {
                files: ['**/*.ts'],
                languageOptions: {
                    parser: require('@typescript-eslint/parser'),
                    parserOptions: {
                        project: './tsconfig.json',
                        tsconfigRootDir: FIXTURES,
                        disallowAutomaticSingleRunInference: true,
                    },
                },
            },
            configs.effects as never,
        ],
    });
    const lint = async (source: string) =>
        (await eslint.lintText(source, {filePath: path.join(FIXTURES, 'file.ts')}))[0].messages.map(
            m => `${m.ruleId} ${m.message.slice(0, 9)}`,
        );

    const IMPORTS =
        "import {contract, Contracts} from '../../../index';\nimport type {Capabilities} from '../../../index';\n";
    const RESULTS = "[{world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}}]";

    it('a step written the right way (every use through its bag) passes', async () => {
        const right =
            IMPORTS +
            `export const save = contract({params: [Contracts.defined()], effects: ${RESULTS}},\n` +
            "    (caps: Capabilities) => caps.files!.writeSync('results/out.txt', String(caps.clock!.now())));\n";
        expect(await lint(right)).toEqual([]);
    });

    it('the same step writing through fs, reading Date.now and logging is reported, each channel once', async () => {
        const wrong =
            IMPORTS +
            "import * as fs from 'fs';\n" +
            `export const save = contract({params: [Contracts.defined()], effects: ${RESULTS}},\n` +
            "    (caps: Capabilities) => { fs.writeFileSync('results/out.txt', String(Date.now())); console.log('saved'); return caps; });\n";
        expect(await lint(wrong)).toEqual([
            'adorn/no-ambient-effect [ADN0511]',
            'adorn/no-ambient-effect [ADN0511]',
            'adorn/no-ambient-effect [ADN0511]',
        ]);
    });

    it('a file that declares no step is not judged by the preset', async () => {
        expect(
            await lint("import * as fs from 'fs';\nexport const r = () => fs.readFileSync('x', 'utf8');\n"),
        ).toEqual([]);
    });
});
