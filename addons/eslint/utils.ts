/**
 * Shared helpers for the `adorn/eslint` rules (DEC-132).
 *
 * The rules read adorn's **declared types** and its **exported names**, never a table of what a decorator means
 * (DEC-006/010): a parameter decorator is type-bearing when its expression's type is adorn's own
 * `AdornParameterDecoratorFn` alias, a field decorator when it is `AdornFieldDecoratorFn`, and an identifier is
 * adorn's `Contract` only when the checker resolves it to a declaration inside the `adorn` package. Without type
 * information the syntax rules fall back to the written name, so they still run in an untyped config.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import {ESLintUtils, TSESLint, TSESTree} from '@typescript-eslint/utils';
import type {ParserServices, ParserServicesWithTypeInformation} from '@typescript-eslint/utils';

/** The docs every adorn rule carries: its catalogue id (reserved for a planned .NET analyzer set too) and whether it needs types. */
export interface AdornRuleDocs {
    description: string;
    /** The `ADN` catalogue id (`docs/research/ts-lint-research.md` §b). Every message is prefixed with it. */
    adornId: string;
    /** The rule reads the type checker, so it needs a typed config (`parserOptions.projectService`). */
    requiresTypeChecking?: boolean;
}

export const createRule = ESLintUtils.RuleCreator<AdornRuleDocs>(name => `https://adorn-ts.dev/lint/${name}`);

/** The method clause decorators: they record, and `@Contract()`/`@Validate()` installs them. */
export const CLAUSES = new Set(['Requires', 'Ensures', 'Returns', 'EnabledWhen']);
/** The record-only parameter markers: they say a position may be absent or annotate it; none types it (DEC-119). */
export const MARKERS = new Set(['Optional', 'Default', 'Sensitive', 'Describe', 'Telemetry']);

// ------------------------------------------------------------------------------------------------ type services

/** The parser services and checker when the config is typed, otherwise only the services (no program). */
export interface Typed {
    readonly services: ParserServices;
    readonly checker: ts.TypeChecker | undefined;
}

export function typedOrNot(context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>): Typed {
    const services = ESLintUtils.getParserServices(context, true);
    return {services, checker: services.program ? services.program.getTypeChecker() : undefined};
}

export function typed(context: Readonly<TSESLint.RuleContext<string, readonly unknown[]>>): {
    services: ParserServicesWithTypeInformation;
    checker: ts.TypeChecker;
} {
    const services = ESLintUtils.getParserServices(context);
    return {services, checker: services.program.getTypeChecker()};
}

// ------------------------------------------------------------------------------------------------ adorn symbols

const packageCache = new Map<string, {name: string | null; root: string} | null>();

/** The nearest `package.json` above `file`: its `name` and its directory, or null. Cached per directory. */
function packageOf(file: string): {name: string | null; root: string} | null {
    let dir = path.dirname(file);
    const visited: string[] = [];
    for (;;) {
        const cached = packageCache.get(dir);
        if (cached !== undefined) {
            for (const v of visited) packageCache.set(v, cached);
            return cached;
        }
        visited.push(dir);
        const candidate = path.join(dir, 'package.json');
        let found: {name: string | null; root: string} | undefined;
        if (fs.existsSync(candidate)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {name?: unknown};
                found = {name: typeof parsed.name === 'string' ? parsed.name : null, root: dir};
            } catch {
                found = {name: null, root: dir};
            }
        }
        const parent = path.dirname(dir);
        if (found !== undefined || parent === dir) {
            const value = found ?? null;
            for (const v of visited) packageCache.set(v, value);
            return value;
        }
        dir = parent;
    }
}

/** Where adorn's own tests, examples and fixtures live: code that uses adorn, not adorn's declarations. */
const NOT_LIBRARY = /(^|\/)(test|tests|examples|fixtures|node_modules)\/|\.test\.tsx?$/;

/**
 * A declaration is adorn's when the package that holds its file is named `adorn` and the file is library code (not
 * one of adorn's own tests, examples or fixtures, which declare helpers of their own while linting as `adorn`).
 */
function isAdornDeclaration(decl: ts.Declaration): boolean {
    const file = decl.getSourceFile().fileName;
    const pkg = packageOf(file);
    if (!pkg || pkg.name !== 'adorn') return false;
    return !NOT_LIBRARY.test(path.relative(pkg.root, file).split(path.sep).join('/'));
}
/**
 * The adorn export an expression names, as a dotted path (`Contract`, `Telemetry.value`, `contract.checked`), or
 * null when it is not adorn's. With types, the root identifier must resolve (through import aliases) to a
 * declaration in the `adorn` package, so `import {Contract as C}` reads as `Contract` and a local function named
 * `Contract` is not adorn's; a namespace import (`import * as A`) is dropped from the path. Without types, the
 * written name is taken at its word.
 */
export function adornPath(t: Typed, expr: TSESTree.Node): string | null {
    const segments: string[] = [];
    let root: TSESTree.Node = expr;
    while (root.type === 'MemberExpression') {
        if (root.computed || root.property.type !== 'Identifier') return null;
        segments.unshift(root.property.name);
        root = root.object;
    }
    if (root.type !== 'Identifier') return null;
    if (!t.checker || !t.services.esTreeNodeToTSNodeMap) return [root.name, ...segments].join('.');
    const tsNode = t.services.esTreeNodeToTSNodeMap.get(root);
    let sym = t.checker.getSymbolAtLocation(tsNode);
    if (!sym) return null;
    if (sym.flags & ts.SymbolFlags.Alias) sym = t.checker.getAliasedSymbol(sym);
    const decl = sym.declarations?.[0];
    if (!decl || !isAdornDeclaration(decl)) return null;
    if (sym.flags & ts.SymbolFlags.ValueModule && ts.isSourceFile(decl)) return segments.join('.') || null;
    return [sym.name, ...segments].join('.');
}

/** The callee of a decorator (`@X()` reads `X`, `@X` reads `X`). */
export function decoratorCallee(d: TSESTree.Decorator): TSESTree.Expression {
    return d.expression.type === 'CallExpression' ? d.expression.callee : d.expression;
}

/** The adorn export a decorator applies, or null. */
export function decoratorName(t: Typed, d: TSESTree.Decorator): string | null {
    return adornPath(t, decoratorCallee(d));
}

/** The root export of a decorator (`Telemetry.value` reads `Telemetry`). */
export function decoratorRoot(t: Typed, d: TSESTree.Decorator): string | null {
    const name = decoratorName(t, d);
    return name === null ? null : name.split('.')[0];
}

/** The adorn export a call's callee names, or null. */
export function calleeName(t: Typed, call: TSESTree.CallExpression): string | null {
    return adornPath(t, call.callee);
}

/** `contract(spec, fn)` or `contract.checked(spec, fn)`. */
export function isContractCall(t: Typed, call: TSESTree.CallExpression): boolean {
    const name = calleeName(t, call);
    return name === 'contract' || name === 'contract.checked';
}

// ------------------------------------------------------------------------------------------------ type-bearing

function aliasName(t: Typed, expr: TSESTree.Node): string | null {
    if (!t.checker) return null;
    const type = t.checker.getTypeAtLocation(t.services.esTreeNodeToTSNodeMap.get(expr));
    return type.aliasSymbol ? type.aliasSymbol.name : null;
}

/** A parameter decorator that states what the position holds: its type is adorn's `AdornParameterDecoratorFn`. */
export function isTypeBearing(t: Typed, d: TSESTree.Decorator): boolean {
    return aliasName(t, d.expression) === 'AdornParameterDecoratorFn';
}

/** A field decorator that types the field: its type is adorn's `AdornFieldDecoratorFn`. */
export function isFieldTypeBearing(checker: ts.TypeChecker, expr: ts.Expression): boolean {
    const type = checker.getTypeAtLocation(expr);
    return !!type.aliasSymbol && type.aliasSymbol.name === 'AdornFieldDecoratorFn';
}

/** A record-only marker (`@Optional()`, `@Default()`, `@Sensitive()`, `@Describe()`, `@Telemetry.*`). */
export function isMarker(t: Typed, d: TSESTree.Decorator): boolean {
    const root = decoratorRoot(t, d);
    return root !== null && MARKERS.has(root);
}

// ------------------------------------------------------------------------------------------------ parameters

export type Param = TSESTree.Parameter;

/** A function's parameters without a TypeScript `this` parameter, which is a type annotation, not a position. */
export function positionalParams(params: TSESTree.Parameter[]): TSESTree.Parameter[] {
    return params.filter(p => !(p.type === 'Identifier' && p.name === 'this'));
}

export const decoratorsOf = (
    n: {decorators?: TSESTree.Decorator[]} | null | undefined,
): TSESTree.Decorator[] => (n && n.decorators) || [];

/** A parameter's decorators, wherever the parser hangs them (`@D() x = 1` puts them on the pattern). */
export function paramDecorators(p: Param): TSESTree.Decorator[] {
    if (p.type === 'AssignmentPattern') return [...decoratorsOf(p), ...decoratorsOf(p.left)];
    if (p.type === 'TSParameterProperty') return [...decoratorsOf(p), ...decoratorsOf(p.parameter)];
    return decoratorsOf(p);
}

/** The binding a parameter declares (the left of a default, the inner of a parameter property). */
export function paramBinding(p: Param): TSESTree.Node {
    if (p.type === 'AssignmentPattern') return p.left;
    if (p.type === 'TSParameterProperty')
        return p.parameter.type === 'AssignmentPattern' ? p.parameter.left : p.parameter;
    return p;
}

export function isRest(p: Param): boolean {
    return paramBinding(p).type === 'RestElement';
}

export function paramName(p: Param): string {
    const id = paramBinding(p);
    if (id.type === 'Identifier') return id.name;
    if (id.type === 'RestElement' && id.argument.type === 'Identifier') return `...${id.argument.name}`;
    return '<pattern>';
}

/** Optional in TypeScript: `b?: T` or `b = d`. */
export function isTsOptional(p: Param): boolean {
    if (p.type === 'AssignmentPattern') return true;
    if (p.type === 'TSParameterProperty' && p.parameter.type === 'AssignmentPattern') return true;
    const id = paramBinding(p);
    return id.type === 'Identifier' && id.optional === true;
}

export function hasDefault(p: Param): boolean {
    return (
        p.type === 'AssignmentPattern' ||
        (p.type === 'TSParameterProperty' && p.parameter.type === 'AssignmentPattern')
    );
}

// ------------------------------------------------------------------------------------------------ installed methods

export const classOf = (m: TSESTree.Node): TSESTree.ClassDeclaration | TSESTree.ClassExpression | null =>
    m.parent && m.parent.type === 'ClassBody'
        ? (m.parent.parent as TSESTree.ClassDeclaration | TSESTree.ClassExpression)
        : null;

/** The `@Contract(...)` decorator of a class, or the `@Validate(...)` of a method, if written. */
export function installerOf(
    t: Typed,
    node: {decorators?: TSESTree.Decorator[]} | null,
    name: 'Contract' | 'Validate',
) {
    return decoratorsOf(node).find(d => decoratorName(t, d) === name);
}

/** A method is in an installer's scope: its class has `@Contract()` or it has `@Validate()`. */
export function installedScope(t: Typed, m: TSESTree.MethodDefinition): boolean {
    return !!installerOf(t, m, 'Validate') || !!installerOf(t, classOf(m), 'Contract');
}

/**
 * A method carries a contract adorn installs: a clause decorator, or a parameter with a type-bearing decorator. A
 * bare `@Validate()` with nothing recorded installs nothing, and markers alone (`@Sensitive()` under `@Log()`) record
 * no contract, so neither makes a method contracted.
 */
export function carriesContract(t: Typed, m: TSESTree.MethodDefinition): boolean {
    if (
        decoratorsOf(m).some(d => {
            const name = decoratorName(t, d);
            return name !== null && CLAUSES.has(name);
        })
    )
        return true;
    return m.value.params.some(p => paramDecorators(p).some(d => isTypeBearing(t, d)));
}

/**
 * Whether a base class's declaration of the same method types parameter `index` (DEC-119: inherited types count,
 * the DEC-021/022 union). Follows `extends` through the checker, so a base in another file is read too.
 */
export function inheritedParameterTyped(t: Typed, m: TSESTree.MethodDefinition, index: number): boolean {
    const checker = t.checker;
    const cls = classOf(m);
    if (!checker || !cls || !t.services.esTreeNodeToTSNodeMap) return false;
    const name = methodName(m);
    const isStatic = m.static;
    let decl = t.services.esTreeNodeToTSNodeMap.get(cls) as ts.ClassLikeDeclaration;
    const seen = new Set<ts.Node>();
    for (;;) {
        const ext = decl.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        if (!ext) return false;
        let sym = checker.getSymbolAtLocation(ext.expression);
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
        const base = sym?.declarations?.find(ts.isClassLike);
        if (!base || seen.has(base)) return false;
        seen.add(base);
        for (const member of base.members) {
            if (!ts.isMethodDeclaration(member) || !member.name || member.name.getText() !== name) continue;
            const memberStatic = !!(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static);
            if (memberStatic !== isStatic) continue;
            const param = member.parameters[index];
            const ds = param && ts.canHaveDecorators(param) ? ts.getDecorators(param) || [] : [];
            if (ds.some(d => aliasOfTs(checker, d.expression) === 'AdornParameterDecoratorFn')) return true;
        }
        decl = base;
    }
}

function aliasOfTs(checker: ts.TypeChecker, expr: ts.Expression): string | null {
    const type = checker.getTypeAtLocation(expr);
    return type.aliasSymbol ? type.aliasSymbol.name : null;
}

/** A method adorn installs: in an installer's scope and carrying a contract (DEC-119's "contracted method"). */
export function isContractedMethod(t: Typed, m: TSESTree.MethodDefinition): boolean {
    if (m.kind !== 'method' || m.value.type !== 'FunctionExpression') return false;
    return installedScope(t, m) && carriesContract(t, m);
}

/**
 * A constructor carries a contract (DEC-128): a parameter with a type-bearing decorator, or a clause decorator
 * (`@Requires`/`@Ensures`) on its class. Markers alone do not, as on a method.
 */
export function constructorCarriesContract(t: Typed, m: TSESTree.MethodDefinition): boolean {
    if (m.kind !== 'constructor') return false;
    if (m.value.params.some(p => paramDecorators(p).some(d => isTypeBearing(t, d)))) return true;
    return decoratorsOf(classOf(m)).some(d => {
        const name = decoratorName(t, d);
        return name !== null && CLAUSES.has(name);
    });
}

/**
 * A constructor adorn installs (DEC-128): its class has `@Contract()` and it carries a contract. A constructor
 * contract is own-scoped, so no base class's declaration types its parameters.
 */
export function isContractedConstructor(t: Typed, m: TSESTree.MethodDefinition): boolean {
    return !!installerOf(t, classOf(m), 'Contract') && constructorCarriesContract(t, m);
}

export function methodName(m: TSESTree.MethodDefinition): string {
    if (m.key.type === 'Identifier' || m.key.type === 'PrivateIdentifier') return m.key.name;
    if (m.key.type === 'Literal') return String(m.key.value);
    return '<computed>';
}

// ------------------------------------------------------------------------------------------------ object literals

/** A non-computed property of an object literal by name. */
export function prop(obj: TSESTree.Node | null | undefined, name: string): TSESTree.Property | undefined {
    if (!obj || obj.type !== 'ObjectExpression') return undefined;
    for (const p of obj.properties) {
        if (p.type !== 'Property' || p.computed) continue;
        if (
            (p.key.type === 'Identifier' && p.key.name === name) ||
            (p.key.type === 'Literal' && p.key.value === name)
        )
            return p;
    }
    return undefined;
}

/** Strips `as`, `satisfies` and `!` wrappers. */
export function unwrap<N extends TSESTree.Node | null | undefined>(n: N): TSESTree.Node | N {
    let cur: TSESTree.Node | N = n;
    while (
        cur &&
        (cur.type === 'TSAsExpression' ||
            cur.type === 'TSSatisfiesExpression' ||
            cur.type === 'TSNonNullExpression')
    ) {
        cur = cur.expression;
    }
    return cur;
}

export const isFunctionLiteral = (
    n: TSESTree.Node | null | undefined,
): n is TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression =>
    !!n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression');

/** The literal value of `key: 'allow'`-style options: does `obj` set `key` to the string `value`? */
export function setsLiteral(obj: TSESTree.Node | null | undefined, key: string, value: string): boolean {
    const p = prop(unwrap(obj), key);
    return !!p && p.value.type === 'Literal' && p.value.value === value;
}

// ------------------------------------------------------------------------------------------------ opt-out reasons

/** `adorn-allow: <reason>` (DEC-133): the reason must be non-empty. */
export const ALLOW_RE = /adorn-allow\s*:\s*\S/;

/** The statement (or class member) a node sits in: the line a reason comment above it belongs to. */
function enclosingStatement(node: TSESTree.Node): TSESTree.Node {
    let cur: TSESTree.Node = node;
    while (cur.parent) {
        const parent: TSESTree.Node = cur.parent;
        if (
            parent.type === 'Program' ||
            parent.type === 'BlockStatement' ||
            parent.type === 'ClassBody' ||
            parent.type === 'StaticBlock'
        )
            return cur;
        cur = parent;
    }
    return cur;
}

/**
 * Whether an `adorn-allow: <reason>` comment justifies `node`: on one of its own lines, on the line directly above
 * it, or on the line directly above the statement that holds it.
 */
export function hasAllowReason(sourceCode: Readonly<TSESLint.SourceCode>, node: TSESTree.Node): boolean {
    const statement = enclosingStatement(node);
    const lines = new Set<number>();
    for (let l = node.loc.start.line; l <= node.loc.end.line; l++) lines.add(l);
    lines.add(node.loc.start.line - 1);
    lines.add(statement.loc.start.line - 1);
    return sourceCode
        .getAllComments()
        .some(c => ALLOW_RE.test(c.value) && (lines.has(c.loc.start.line) || lines.has(c.loc.end.line)));
}

/** Is any comment written next to `node` (the same lines or the line above)? Used to tell "no reason" from "no marker". */
export function hasNearbyComment(sourceCode: Readonly<TSESLint.SourceCode>, node: TSESTree.Node): boolean {
    const first = node.loc.start.line - 1;
    const last = node.loc.end.line;
    return sourceCode.getAllComments().some(c => c.loc.end.line >= first && c.loc.start.line <= last);
}
