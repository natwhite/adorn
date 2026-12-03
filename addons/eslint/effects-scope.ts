/**
 * Shared machinery for the effects rules (DEC-140): which files they judge, and how a name is known to be the
 * global one.
 *
 * **Scope.** A rule of the effects preset judges a file that declares a contracted step: it calls adorn's
 * `contract()` or `contract.checked()`, or applies adorn's `@Effects`, `@Contract` or `@Validate` (read through the
 * checker as the other rules read adorn's names, so a local function named `contract` does not count). Findings are
 * held until the whole file has been read and reported only if it declares one, so a step at the bottom of the file
 * still brings the helper at the top into scope. With `{scope: 'all'}` (what `effectsFiles(globs)` sets) every file
 * the config reaches is judged, for the modules a step calls into that declare nothing themselves.
 *
 * **Globals.** A name is the global one when no enclosing scope declares it (typescript-eslint's scope manager keeps
 * the library's globals as variables with no definition), so a parameter named `fetch` or an import named `Date` is
 * not the global.
 */

import type {TSESLint, TSESTree} from '@typescript-eslint/utils';
import {decoratorName, isContractCall, typedOrNot, type Typed} from './utils';

/** `'declaring'`: only a file that declares a contracted step. `'all'`: every file the config reaches. */
export interface ScopeOption {
    scope?: 'declaring' | 'all';
}
export type ScopeOptions = [ScopeOption];

export const SCOPE_SCHEMA = [
    {
        type: 'object' as const,
        properties: {scope: {type: 'string' as const, enum: ['declaring', 'all']}},
        additionalProperties: false,
    },
];

/** The default the preset states: judge the files that declare a step (DEC-140, "Scope"). */
export const DEFAULT_SCOPE: ScopeOptions = [{scope: 'declaring'}];

/** The adorn decorators that make a step: `@Effects` declares one, `@Contract`/`@Validate` install a contract. */
const STEP_DECORATORS = new Set(['Effects', 'Contract', 'Validate']);

/** The names the global object goes by. */
export const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

type Context<M extends string> = Readonly<TSESLint.RuleContext<M, ScopeOptions>>;
type Report<M extends string> = (descriptor: TSESLint.ReportDescriptor<M>) => void;

/**
 * Build a rule's listener with its findings held until `Program:exit` and reported only when the file is in scope.
 * The rule's own `Program:exit`, if any, runs first, so a rule that decides at the end (recursion) is judged too.
 */
export function effectsScoped<M extends string>(
    context: Context<M>,
    options: ScopeOption,
    build: (report: Report<M>, t: Typed) => TSESLint.RuleListener,
): TSESLint.RuleListener {
    const t = typedOrNot(context);
    const held: TSESLint.ReportDescriptor<M>[] = [];
    let inScope = options.scope === 'all';
    const inner = build(d => held.push(d), t);
    const detect: TSESLint.RuleListener = {
        CallExpression(n) {
            if (!inScope && isContractCall(t, n)) inScope = true;
        },
        Decorator(d) {
            if (inScope) return;
            const name = decoratorName(t, d);
            if (name !== null && STEP_DECORATORS.has(name)) inScope = true;
        },
    };
    const merged: Record<string, (node: never) => void> = {
        ...(inner as Record<string, (node: never) => void>),
    };
    for (const [key, fn] of Object.entries(detect as Record<string, (node: never) => void>)) {
        const own = merged[key];
        merged[key] = own
            ? (node: never) => {
                  own(node);
                  fn(node);
              }
            : fn;
    }
    const exit = merged['Program:exit'];
    merged['Program:exit'] = (node: never) => {
        if (exit) exit(node);
        if (inScope) for (const d of held) context.report(d);
    };
    return merged as TSESLint.RuleListener;
}

/** The variable a name resolves to from where it is written, or null when nothing declares it. */
export function resolve(
    context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>,
    id: TSESTree.Identifier,
): TSESLint.Scope.Variable | null {
    let scope: TSESLint.Scope.Scope | null = context.sourceCode.getScope(id);
    while (scope) {
        const v = scope.set.get(id.name);
        if (v) return v;
        scope = scope.upper;
    }
    return null;
}

/** Whether a name is the global one: no enclosing scope declares it (a library global has no definition). */
export function isGlobal(
    context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>,
    id: TSESTree.Identifier,
): boolean {
    const v = resolve(context, id);
    return v === null || v.defs.length === 0;
}

/**
 * Every value reference in the file to a global name, read from the scope manager (so a property key, a declaration
 * or a type position is never one). Call it from `Program:exit`.
 */
export function globalReferences(
    context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>,
): TSESTree.Identifier[] {
    const out: TSESTree.Identifier[] = [];
    for (const scope of context.sourceCode.scopeManager?.scopes ?? []) {
        for (const ref of scope.references) {
            if (ref.isTypeReference && !ref.isValueReference) continue;
            // `typeof x` in a type reads the type of x, not x.
            const parent = ref.identifier.parent;
            if (parent && (parent.type === 'TSTypeQuery' || parent.type === 'TSQualifiedName')) continue;
            if (ref.resolved !== null && ref.resolved.defs.length > 0) continue;
            if (ref.identifier.type === 'Identifier') out.push(ref.identifier);
        }
    }
    return out;
}

/** A member's property name when it is written statically (`a.b`, `a['b']`, ``a[`b`]``), else null. */
export function staticProperty(m: TSESTree.MemberExpression): string | null {
    if (!m.computed && m.property.type === 'Identifier') return m.property.name;
    if (m.computed) return staticString(m.property);
    return null;
}

/** A string written as a literal or a template with no substitutions, else null. */
export function staticString(n: TSESTree.Node | undefined): string | null {
    if (!n) return null;
    if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
    if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0].value.cooked ?? null;
    return null;
}

/** A module specifier without its `node:` prefix. */
export function moduleName(specifier: string): string {
    return specifier.startsWith('node:') ? specifier.slice(5) : specifier;
}

const TS_WRAPPERS = new Set([
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSNonNullExpression',
    'TSTypeAssertion',
]);

/** `x.p` where `x` is the node (through `as`, `satisfies`, `!` and `<T>` wrappers): the member, or null. */
export function memberOf(node: TSESTree.Node): TSESTree.MemberExpression | null {
    let cur: TSESTree.Node = node;
    while (cur.parent && TS_WRAPPERS.has(cur.parent.type)) cur = cur.parent;
    const p = cur.parent;
    return p && p.type === 'MemberExpression' && p.object === cur ? p : null;
}

/**
 * A global name as written: the identifier itself, or `globalThis.X` (any name of the global object, a static
 * property). Returns the name and the node that stands for it, or null.
 */
export function globalName(
    context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>,
    id: TSESTree.Identifier,
): {name: string; node: TSESTree.Node} | null {
    if (!GLOBAL_OBJECTS.has(id.name)) return {name: id.name, node: id};
    const m = memberOf(id);
    if (!m) return null;
    const p = staticProperty(m);
    return p === null ? null : {name: p, node: m};
}

/** A table's own entry for `key` (never one inherited from `Object.prototype`, such as `toString`). */
export function own<V>(table: Readonly<Record<string, V>>, key: string | null): V | undefined {
    return key !== null && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** Whether `inner` lies inside `outer` (by source range). */
export function within(inner: TSESTree.Node, outer: TSESTree.Node): boolean {
    return inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];
}

export type {Typed};
