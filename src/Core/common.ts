// Custom decorator type wrappers

export type AdornClassDecorator = ClassDecorator;
export type AdornPropertyDecorator = PropertyDecorator;
export type AdornMethodDecorator = MethodDecorator;
export type AdornParameterDecorator = ParameterDecorator;

const STRIP_COMMENTS =
    /(\/\/.*$)|(\/\*[\s\S]*?\*\/)|(\s*=[^,)]*(('(?:\\'|[^'\r\n])*')|("(?:\\"|[^"\r\n])*"))|(\s*=[^,)]*))/gm;
const ARGUMENT_NAMES = /([^\s,]+)/g;

const CLOSE: Readonly<Record<string, string>> = {'(': ')', '[': ']', '{': '}'};

/**
 * What a `/` after the previous token is: the start of a regular expression, a division, or not certain.
 * Only a reading that is certain is used; an uncertain one makes the scan give up (RE-REVIEW-040 F2).
 */
type Slash = 'regex' | 'div' | 'unknown';

/** After one of these single-character punctuators an operand must follow, so a `/` opens a regex. */
const OPERAND_NEXT = '=,:;?!~&|^*%<>+-/';
/** Keywords after which an operand follows (when not a property name after `.`): a `/` opens a regex. */
const REGEX_KEYWORDS = new Set([
    'typeof',
    'void',
    'delete',
    'in',
    'instanceof',
    'new',
    'return',
    'throw',
    'case',
    'do',
    'else',
]);
/** Keywords that are operands themselves: a `/` after one divides. */
const OPERAND_KEYWORDS = new Set(['this', 'super', 'null', 'true', 'false']);
/**
 * Other reserved and contextual words: a `/` after one is not certain (`yield` and `await` are keywords or
 * identifiers depending on the enclosing function, `if (...)` and friends start a statement).
 */
const UNCERTAIN_WORDS = new Set([
    'yield',
    'await',
    'async',
    'of',
    'let',
    'static',
    'get',
    'set',
    'break',
    'continue',
    'debugger',
    'default',
    'export',
    'extends',
    'finally',
    'for',
    'function',
    'if',
    'import',
    'switch',
    'try',
    'var',
    'while',
    'with',
    'class',
    'const',
    'enum',
    'catch',
]);
const WORD_CHAR = /[A-Za-z0-9_$]/;

/** A cursor over JavaScript source that steps over whole tokens: strings, templates, regexes, bracket groups. */
class SourceScan {
    i = 0;
    /** How a `/` after the previous token reads. At the start, and after `(`, an operand follows. */
    slash: Slash = 'regex';
    /** The previous token was a member-access `.`: a word now is a property name, never a keyword. */
    private memberDot = false;

    constructor(private readonly src: string) {}

    /** Whitespace and comments. */
    skipTrivia(): void {
        const s = this.src;
        for (;;) {
            const c = s[this.i];
            if (c !== undefined && /\s/.test(c)) this.i++;
            else if (c === '/' && s[this.i + 1] === '/') {
                const end = s.indexOf('\n', this.i);
                this.i = end < 0 ? s.length : end + 1;
            } else if (c === '/' && s[this.i + 1] === '*') {
                const end = s.indexOf('*/', this.i + 2);
                this.i = end < 0 ? s.length : end + 2;
            } else return;
        }
    }

    /** At an opening bracket or quote: past its matching close. `false` when it is unterminated or mismatched. */
    skipBalanced(): boolean {
        return this.skipToken();
    }

    /**
     * Past one token. `false` when the source ends inside it, or when it is a `/` that cannot be read with
     * certainty as either a division or a regular expression (the caller then gives up rather than guess).
     */
    skipToken(): boolean {
        const s = this.src;
        const c = s[this.i];
        if (c === undefined) return false;
        // A non-ASCII character (an identifier letter such as `Δ` or `é`, a joiner such as U+200C), a `\` (a
        // unicode escape in an identifier, `\u{e9}in`) or a `#` (a private name, `this.#typeof`) can continue or
        // start a word this ASCII word rule does not read, so the word before a `/` (`Δin` is an identifier, not
        // the keyword `in`) is not certain: give up (RE-REVIEW-2-040 F2). Inside a string, template or regex,
        // whose own skip already delimits it, they are never reached here. Whitespace (non-ASCII included) and
        // comments are trivia, skipped before a token.
        if (c === '\\' || c === '#' || c.charCodeAt(0) > 0x7f) return false;
        const afterDot = this.memberDot;
        this.memberDot = false;
        if (CLOSE[c]) {
            this.i++;
            this.slash = 'regex';
            return this.skipUntil(CLOSE[c]);
        }
        if (c === "'" || c === '"') return this.skipQuoted(c);
        if (c === '`') return this.skipTemplate();
        if (c === '/') {
            if (this.slash === 'unknown') return false;
            if (this.slash === 'regex') return this.skipRegex();
            this.i++;
            this.slash = 'regex'; // a division operator: an operand follows
            return true;
        }
        if (WORD_CHAR.test(c)) {
            const start = this.i;
            while (this.i < s.length && WORD_CHAR.test(s[this.i])) this.i++;
            const word = s.slice(start, this.i);
            this.slash =
                /[0-9]/.test(c) || afterDot || OPERAND_KEYWORDS.has(word)
                    ? 'div' // a number, a property name, or an operand keyword
                    : REGEX_KEYWORDS.has(word)
                      ? 'regex'
                      : UNCERTAIN_WORDS.has(word)
                        ? 'unknown'
                        : 'div'; // an identifier
            return true;
        }
        if (c === '.') {
            if (s.startsWith('...', this.i)) {
                this.i += 3;
                this.slash = 'regex'; // spread: an operand follows
            } else {
                this.i++;
                this.slash = 'unknown'; // member access: a property name follows; a `/` here is not read
                this.memberDot = true;
            }
            return true;
        }
        if ((c === '+' || c === '-') && s[this.i + 1] === c) {
            // `++`/`--`: postfix (`a++ / 2` divides) or prefix (`++/x/.lastIndex` is a regex): not certain.
            this.i += 2;
            this.slash = 'unknown';
            return true;
        }
        this.i++;
        // Any other ASCII character (`@`, ...) is not read: a `/` after it is not certain.
        this.slash = OPERAND_NEXT.includes(c) ? 'regex' : 'unknown';
        return true;
    }

    /** Past a separator the caller handles itself (a top-level `,`): an operand follows it. */
    separator(): void {
        this.i++;
        this.slash = 'regex';
        this.memberDot = false;
    }

    private skipUntil(close: string): boolean {
        for (;;) {
            this.skipTrivia();
            const c = this.src[this.i];
            if (c === undefined) return false;
            if (c === close) {
                this.i++;
                // `]` ends an operand (an array literal or a member access). `)` and `}` may end an operand
                // (a `/` then divides) or a statement header or block (a `/` then opens a regex): not certain.
                this.slash = close === ']' ? 'div' : 'unknown';
                this.memberDot = false;
                return true;
            }
            if (c === ')' || c === ']' || c === '}') return false;
            if (!this.skipToken()) return false;
        }
    }

    private skipQuoted(quote: string): boolean {
        const s = this.src;
        for (this.i++; this.i < s.length; this.i++) {
            if (s[this.i] === '\\') this.i++;
            else if (s[this.i] === quote) {
                this.i++;
                this.slash = 'div'; // a string literal is an operand
                return true;
            }
        }
        return false;
    }

    private skipTemplate(): boolean {
        const s = this.src;
        for (this.i++; this.i < s.length;) {
            const c = s[this.i];
            if (c === '\\') this.i += 2;
            else if (c === '`') {
                this.i++;
                this.slash = 'div'; // a template literal is an operand
                return true;
            } else if (c === '$' && s[this.i + 1] === '{') {
                this.i += 2;
                this.slash = 'regex'; // a substitution starts with an operand
                if (!this.skipUntil('}')) return false;
            } else this.i++;
        }
        return false;
    }

    private skipRegex(): boolean {
        const s = this.src;
        let inClass = false;
        for (this.i++; this.i < s.length; this.i++) {
            const c = s[this.i];
            if (c === '\\') this.i++;
            else if (c === '\n') return false;
            else if (c === '[') inClass = true;
            else if (c === ']') inClass = false;
            else if (c === '/' && !inClass) {
                this.i++;
                while (this.i < s.length && /[a-z]/i.test(s[this.i])) this.i++;
                this.slash = 'div'; // a regex literal is an operand
                return true;
            }
        }
        return false;
    }
}

export abstract class DecoratorFactory {
    static getParamNames(func: Function): string[] {
        const fnStr = func.toString().replace(STRIP_COMMENTS, '');
        const result = fnStr.slice(fnStr.indexOf('(') + 1, fnStr.indexOf(')')).match(ARGUMENT_NAMES);
        return result === null ? [] : result;
    }

    /**
     * How many parameters a function DECLARES, read from its source; `null` when the source cannot say.
     *
     * `Function.length` is not that count: it stops at the first default parameter and leaves out a rest
     * parameter, so `(name, retries = 3) => ...` has `length` 1. This scans the parameter list instead,
     * skipping strings, templates, comments, regular expressions and bracketed default values, and counts the
     * top-level parameters, defaulted ones included.
     *
     * `null` means any number of arguments may be read: a rest parameter, a function that reads `arguments`
     * (also what a down-levelled rest parameter compiles to), native or bound code, or a source this scan does
     * not recognise. A caller that needs an upper bound must then treat every position as possibly read.
     *
     * The scan is a lexer, not a parser, and never guesses: a `/` in the parameter list whose reading (division
     * or the start of a regular expression) is not certain from the token before it, such as one after `)`,
     * `}`, `++` or a contextual keyword, gives `null` rather than a count that may be short. It reads ASCII
     * words only, so a parameter list with a non-ASCII character, a `\` or a `#` outside a string, template or
     * regular expression (where a word may run on: `Δin`, `\u{e9}in`, `this.#typeof`) also gives `null`, as does
     * a source that may name `arguments` without spelling it (a unicode escape, a direct `eval`).
     */
    static getDeclaredArity(func: Function): number | null {
        let src: string;
        try {
            src = String(func.toString());
        } catch {
            return null;
        }
        if (src.includes('[native code]')) return null;
        const scan = new SourceScan(src);
        // Up to the parameter list: a name, keywords (`async`, `function`, `get`, `*`), or a computed key.
        for (;;) {
            scan.skipTrivia();
            const c = src[scan.i];
            if (c === undefined || c === '{' || c === ')') return null;
            if (c === '(') break;
            if (c === '=' && src[scan.i + 1] === '>') {
                // `x => ...`: one parameter, no parentheses.
                return /\barguments\b/.test(src.slice(scan.i)) ? null : 1;
            }
            if (c === '[' || c === "'" || c === '"' || c === '`') {
                if (!scan.skipBalanced()) return null;
                continue;
            }
            scan.i++;
        }
        // `arguments` read anywhere, the parameter list included (`b = arguments[2]`), reads every position.
        // So does a body that may name it without those letters: a unicode escape (`arguments`) or a direct
        // `eval`, which can read `arguments` from a string.
        if (/\barguments\b|\\u|\beval\b/.test(src)) return null;
        scan.separator(); // past `(`
        let count = 0;
        let inParam = false;
        for (;;) {
            scan.skipTrivia();
            const c = src[scan.i];
            if (c === undefined) return null;
            if (c === ')') {
                if (inParam) count++;
                scan.i++;
                break;
            }
            if (c === ',') {
                if (inParam) count++;
                inParam = false;
                scan.separator();
                continue;
            }
            if (!inParam && src.startsWith('...', scan.i)) return null; // a rest parameter
            inParam = true;
            // A token the scan cannot read with certainty (a `/` that may divide or open a regex) gives up.
            if (!scan.skipToken()) return null;
        }
        return Math.max(count, func.length);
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
