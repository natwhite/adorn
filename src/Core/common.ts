// Custom decorator type wrappers

export type AdornClassDecorator = ClassDecorator;
export type AdornPropertyDecorator = PropertyDecorator;
export type AdornMethodDecorator = MethodDecorator;
export type AdornParameterDecorator = ParameterDecorator;

/** A plain JavaScript identifier, as a parameter's name in source. */
const PLAIN_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * A function's parameter list as its source text reads (DEC-123): a source-text heuristic, used only to LABEL a
 * position (messages, docs, telemetry), never to key one (a tool schema, a snapshot, an attribute key).
 */
export interface ParsedParameters {
    /**
     * The fixed parameters' names, in order, when every one of them is a plain identifier; otherwise empty. A
     * destructured parameter (`{a, b}`) has no name, and one entry the parse cannot vouch for disqualifies the
     * list (`isTrustworthySignature`), so a label is never a fragment such as `{a` or `1`.
     */
    readonly names: ReadonlyArray<string>;
    /** How many fixed parameters the source declares (before a rest parameter), named or not. */
    readonly count: number;
    /** The rest parameter's name (`...rest` reads `'rest'`), when the list ends in one. */
    readonly rest?: string;
}

const NO_PARAMETERS: ParsedParameters = Object.freeze({names: Object.freeze([]), count: 0});

/** Whether `names` can be trusted as the names of a signature: every entry is a plain identifier. */
export function isTrustworthySignature(names: ReadonlyArray<unknown>): boolean {
    return names.length > 0 && names.every(name => typeof name === 'string' && PLAIN_IDENTIFIER.test(name));
}

/**
 * Read a function's parameter list from its source (`Function.prototype.toString`). A small scanner rather than
 * a regular expression: it splits at top-level commas only, skipping strings, template literals, comments and
 * bracketed default expressions, so `(a, b = Math.max(1, 2), c)` reads `a, b, c` (a regular expression read
 * `a, b, 2`, and a tool schema then keyed the third parameter `"1"`). Anything it cannot read gives no names.
 */
export function parseParameters(func: Function): ParsedParameters {
    let source: string;
    try {
        // `func.toString()`, not `Function.prototype.toString`: adorn's wrappers forward it to the method they wrap.
        source = String(func.toString());
    } catch {
        return NO_PARAMETERS;
    }
    return parametersFromSource(source, func.length);
}

/**
 * A class's constructor parameter list (DEC-128): the `constructor(...)` member of the class body, not the first `(`
 * of the class source, which belongs to whichever member comes first. A class with no constructor member has none to
 * read (an implicit constructor takes no declared parameters). A function that is not class syntax reads as one.
 * A label only, as {@link parseParameters} is.
 */
export function parseConstructorParameters(cls: Function): ParsedParameters {
    let source: string;
    try {
        // The class's own source: a static `toString` (inherited from a base class included) is not its text.
        source = String(Function.prototype.toString.call(cls));
    } catch {
        return NO_PARAMETERS;
    }
    if (!/^\s*class\b/.test(source)) return parametersFromSource(source, cls.length);
    const at = constructorMemberAt(source);
    if (at < 0) return NO_PARAMETERS;
    return parametersFromSource(source.slice(at), cls.length);
}

/**
 * The index of the `(` that opens the `constructor` member of a class source, or -1: the first `constructor(` at the
 * top level of the class body, outside strings, template literals and comments, and not a `static` method.
 */
function constructorMemberAt(source: string): number {
    let depth = 0;
    let inBody = false;
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        const next = source[i + 1];
        if (c === '/' && next === '/') {
            const end = source.indexOf('\n', i);
            if (end < 0) return -1;
            i = end;
            continue;
        }
        if (c === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            if (end < 0) return -1;
            i = end + 1;
            continue;
        }
        if (c === "'" || c === '"' || c === '`') {
            const end = skipQuoted(source, i, c);
            if (end < 0) return -1;
            i = end;
            continue;
        }
        if (c === '(' || c === '[' || c === '{') {
            // The first `{` outside brackets opens the class body (a heritage expression may hold its own).
            if (c === '{' && !inBody && depth === 0) {
                inBody = true;
                depth = 1;
                continue;
            }
            depth++;
            continue;
        }
        if (c === ')' || c === ']' || c === '}') {
            depth--;
            if (inBody && depth === 0) return -1;
            continue;
        }
        if (!inBody || depth !== 1 || !source.startsWith('constructor', i)) continue;
        const before = source[i - 1];
        if (before !== undefined && /[A-Za-z0-9_$.#]/.test(before)) continue;
        let j = i + 'constructor'.length;
        while (j < source.length && /\s/.test(source[j])) j++;
        if (source[j] !== '(') continue;
        if (/\bstatic\s+$/.test(source.slice(0, i))) continue;
        return j;
    }
    return -1;
}

/** The parameter list of the first `(...)` (or bare arrow parameter) of `source`. */
function parametersFromSource(source: string, length: number): ParsedParameters {
    const segments = parameterSegments(source);
    if (!segments) return NO_PARAMETERS;
    const fixed = segments.slice();
    let rest: string | undefined;
    const last = fixed[fixed.length - 1];
    if (last !== undefined && last.startsWith('...')) {
        fixed.pop();
        const name = last.slice(3).trim();
        if (PLAIN_IDENTIFIER.test(name)) rest = name;
    }
    const names = fixed.map(segment => {
        const eq = topLevelEquals(segment);
        return (eq < 0 ? segment : segment.slice(0, eq)).trim();
    });
    const trustworthy = isTrustworthySignature(names) && names.length >= length;
    return Object.freeze({
        names: Object.freeze(trustworthy ? names : []),
        count: fixed.length,
        ...(rest !== undefined ? {rest} : {}),
    });
}

/** The index of the first `=` that starts a default value (not `==`, `=>`, `>=`, `<=`, `!=`), or -1. */
function topLevelEquals(segment: string): number {
    for (let i = 0; i < segment.length; i++) {
        if (segment[i] !== '=') continue;
        const before = segment[i - 1];
        const after = segment[i + 1];
        if (
            after === '=' ||
            after === '>' ||
            before === '=' ||
            before === '!' ||
            before === '<' ||
            before === '>'
        )
            continue;
        return i;
    }
    return -1;
}

/**
 * The top-level comma-separated segments of a function's parameter list, or `undefined` when the text is not one
 * the scanner can read. Comments are dropped; strings, template literals and brackets are skipped whole.
 */
function parameterSegments(source: string): string[] | undefined {
    const open = source.indexOf('(');
    const arrow = source.indexOf('=>');
    // `x => x`: a single bare parameter before the arrow.
    if (arrow >= 0 && (open < 0 || arrow < open)) {
        const head = source
            .slice(0, arrow)
            .trim()
            .replace(/^async\s+/, '');
        return PLAIN_IDENTIFIER.test(head) ? [head] : undefined;
    }
    if (open < 0) return undefined;
    const segments: string[] = [];
    let current = '';
    let depth = 0;
    for (let i = open + 1; i < source.length; i++) {
        const c = source[i];
        const next = source[i + 1];
        if (c === '/' && next === '/') {
            const end = source.indexOf('\n', i);
            if (end < 0) return undefined;
            i = end;
            current += ' ';
            continue;
        }
        if (c === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            if (end < 0) return undefined;
            i = end + 1;
            current += ' ';
            continue;
        }
        if (c === "'" || c === '"' || c === '`') {
            const end = skipQuoted(source, i, c);
            if (end < 0) return undefined;
            current += source.slice(i, end + 1);
            i = end;
            continue;
        }
        if (c === '(' || c === '[' || c === '{') depth++;
        if (c === ')' || c === ']' || c === '}') {
            if (depth === 0) {
                if (c !== ')') return undefined;
                if (current.trim().length > 0) segments.push(current.trim());
                else if (segments.length > 0) return segments; // a trailing comma
                return segments;
            }
            depth--;
        }
        if (c === ',' && depth === 0) {
            if (current.trim().length === 0) return undefined;
            segments.push(current.trim());
            current = '';
            continue;
        }
        current += c;
    }
    return undefined;
}

/**
 * The index of the quote closing the string or template literal opened at `start`, or -1. For a template
 * literal it tracks `${...}` nesting, so a brace, quote or nested template inside a substitution does not end
 * the scan early — the discipline the class-source scanners in `Adapters/legacy/FieldDecoratorFactory.ts`
 * reuse (FIX050-13).
 */
export function skipQuoted(source: string, start: number, quote: string): number {
    for (let i = start + 1; i < source.length; i++) {
        const c = source[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (quote === '`' && c === '$' && source[i + 1] === '{') {
            // A substitution: skip to its matching brace, strings inside included.
            let depth = 0;
            for (i = i + 1; i < source.length; i++) {
                const d = source[i];
                if (d === "'" || d === '"' || d === '`') {
                    const end = skipQuoted(source, i, d);
                    if (end < 0) return -1;
                    i = end;
                    continue;
                }
                if (d === '{') depth++;
                if (d === '}') {
                    depth--;
                    if (depth === 0) break;
                }
            }
            continue;
        }
        if (c === quote) return i;
    }
    return -1;
}

export abstract class DecoratorFactory {
    /**
     * The trustworthy fixed parameter names of `func`, read from its source ({@link parseParameters}), or `[]`
     * when the parse cannot vouch for them. A LABEL only (DEC-123): a minifier renames parameters, so a name read
     * here never keys a tool schema, a snapshot or a telemetry attribute.
     */
    static getParamNames(func: Function): string[] {
        return [...parseParameters(func).names];
    }

    /**
     * The class name for a decoration target — **BUG-12**.
     *
     * A decorator is handed two different objects depending on where the member lives, and this
     * helper has to reconcile them. For an instance member `target` is `Class.prototype`, whose
     * `.constructor` is the class. For a **static** member `target` *is* the constructor, so
     * `.constructor` is `Function` — and the previous unconditional `object.constructor.name`
     * therefore reported every static violation as belonging to `Function`:
     *
     * ```
     * Value Error: Function.parse(input) parameter 'input' expected ...   // before
     * Value Error: Task.parse(input) parameter 'input' expected ...       // after
     * ```
     *
     * The same two-band split `getContractsForClass` exists to centralise (DEC-018): a class's
     * members live on two objects, and *getting it wrong does not fail* — it produces a plausible,
     * wrong answer. That is why the check belongs here once rather than at each call site.
     *
     * Returns a falsy value when no name can be determined (an anonymous class, a null-prototype
     * object); callers decide what to substitute.
     */
    static getObjectName(object: Object) {
        // A constructor is its own owner. `typeof` rather than an `instanceof Function` test so a
        // cross-realm constructor resolves correctly too.
        if (typeof object === 'function') return (object as Function).name;
        return object && object.constructor && object.constructor.name;
    }

    /**
     * Re-point a thrown error's stack at the **caller** rather than at adorn's internals.
     *
     * Replaces (SMELL-2):
     *
     * ```ts
     * const stackSteps = e.stack.split('\n');
     * e.stack = stackSteps[0] + '\n' + stackSteps.slice(3).join('\n') + '\n';
     * ```
     *
     * Two defects in that, both fixed here:
     *
     * 1. **It hardcoded wrapper depth.** `slice(3)` encodes "exactly two frames of adorn
     *    internals". Any change to how deeply the wrapper nests silently produced a wrong stack.
     *    `Error.captureStackTrace(error, boundary)` elides everything up to *and including*
     *    `boundary` without counting anything, so the wrapper can be restructured freely.
     * 2. **A non-`Error` throw destroyed the original failure.** `e.stack` is `undefined` for a
     *    thrown string, so `.split` raised a `TypeError` from inside adorn's own error handling and
     *    the caller never saw what actually went wrong. Anything without a string `stack` is now
     *    left completely untouched and propagates as thrown.
     *
     * `Error.captureStackTrace` is V8-only. On other engines this is a no-op and the stack is left
     * as it is — a slightly noisier trace is strictly better than a corrupted one.
     *
     * @param error    the caught value; anything that is not a stack-carrying Error is ignored
     * @param boundary the frame to cut at, normally the installed wrapper
     */
    static attributeToCaller(error: unknown, boundary: Function): void {
        if (error === null || typeof error !== 'object') return;
        if (typeof (error as {stack?: unknown}).stack !== 'string') return;

        const capture = (
            Error as unknown as {
                captureStackTrace?: (target: object, constructorOpt?: Function) => void;
            }
        ).captureStackTrace;
        if (typeof capture !== 'function') return;

        capture(error as object, boundary);
    }

    /*
     * P1.4 — `OverrideObjectDefineProperty` was deleted here (DEC-005).
     *
     * It replaced the global `Object.defineProperty` with a one-shot no-op that restored itself on
     * first call, armed at the end of every first parameter decorator. Its only job was to swallow
     * the trailing `Object.defineProperty(target, key, r)` in tslib's `__decorate`, which would
     * otherwise restore the pre-decoration method descriptor and discard the wrapper the parameter
     * decorator had just assigned.
     *
     * It could not be deleted on its own. A parameter decorator's return value is ignored by the
     * language, so under the old design there was no other way to make the wrapper stick — removing
     * the patch first would have broken parameter decorators outright. Removal and re-architecture
     * were one task, in the order P1.2 -> P1.3 -> P1.4:
     *
     *   P1.2  MethodDecoratorFactory — a decorator that RETURNS a descriptor, which `__decorate`
     *         honours (`r = d(target, key, r) || r`), so no patching is needed.
     *   P1.3  parameter decorators record into ContractRegistry; `@Contract()` installs afterwards,
     *         by which point `__decorate`'s trailing write has already happened.
     *   P1.4  nothing writes to the method during member decoration any more, so there is nothing
     *         to protect. Deleted.
     *
     * Also closes BUG-8 (the method did not type-check on TypeScript >= 4.0 without a cast) and
     * BUG-2 (patching a global left a window in which any unrelated `defineProperty` was silently
     * swallowed).
     *
     * A test asserts `Object.defineProperty` is identity-stable across decoration, on both
     * `__decorate` branches.
     */
}
