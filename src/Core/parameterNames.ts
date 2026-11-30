/**
 * Parameter names (DEC-123): the one rule for what a name may be, and the one resolver every projection and both
 * weaves read.
 *
 * ## A parsed name may label; only a declared name may key
 *
 * A position has a DECLARED name when the contract states one: `@Name('location')` on a decorated parameter, or a
 * slot `{descriptor, name: 'location'}` in `contract()`. Otherwise it may have a PARSED name, read from the method's
 * source text when an adorn wrapper is built over it (`parseParameters`). A minifier renames parameters, and does
 * so differently from one build to the next, so a parsed name is a label only:
 *
 * - KEYS take declared names only: tool-schema property names and `required` (DEC-124), the snapshot's `name` and
 *   the diff's name band (DEC-125), and the OpenTelemetry attribute key `adorn.param.<name>`.
 * - LABELS take the declared name, else a trustworthy parsed one: violation messages, `ViolationFacts.parameterName`,
 *   documents, the telemetry report and the observation's `name`.
 *
 * {@link parameterNameOf} is the resolver; it says which kind of name it found, so a caller that keys can refuse a
 * parsed one. Because there is one resolver, the telemetry report and the emitted event cannot disagree on a name
 * (before DEC-123 they read the explicit and the recovered name in opposite orders).
 *
 * ## Layering (DEC-012)
 *
 * Core: it reads the registry's two name bands and knows no decorator.
 */

import {
    classOfConstructorHost,
    CONSTRUCTOR_KEY,
    ContractTarget,
    findConstructorHost,
    getEffectiveParameterName,
    getParsedParameterName,
    MethodKey,
} from './ContractRegistry';

/** The form a declared parameter name takes (DEC-123): a portable JSON key, attribute segment and identifier. */
export const PARAMETER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The longest declared parameter name (DEC-123). */
export const MAX_PARAMETER_NAME_LENGTH = 64;

/**
 * Refuse a name that may not be declared for a parameter (DEC-123), with a `TypeError` naming `where`: a non-empty
 * string matching {@link PARAMETER_NAME_PATTERN}, at most {@link MAX_PARAMETER_NAME_LENGTH} characters, and never
 * `__proto__` (the pattern admits it; as an object key it sets the prototype instead of a property). The same rule
 * applies to a `toolSchemaFrom` key (DEC-124). `$` is left out: it is not portable as an attribute segment.
 */
export function assertParameterName(name: unknown, where: string): asserts name is string {
    if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError(`${where}: a parameter name must be a non-empty string (DEC-123).`);
    }
    if (name === '__proto__') {
        throw new TypeError(
            `${where}: '__proto__' is not a parameter name: as an object key it sets the prototype, so a schema ` +
                'keyed by it would list it in required and drop it from properties (DEC-123).',
        );
    }
    if (name.length > MAX_PARAMETER_NAME_LENGTH) {
        throw new TypeError(
            `${where}: the parameter name '${name.slice(0, 16)}...' is ${name.length} characters; at most ` +
                `${MAX_PARAMETER_NAME_LENGTH} are allowed (DEC-123).`,
        );
    }
    if (!PARAMETER_NAME_PATTERN.test(name)) {
        throw new TypeError(
            `${where}: '${name}' is not a parameter name. A name is a letter or '_' followed by letters, digits or ` +
                "'_' (/^[A-Za-z_][A-Za-z0-9_]*$/), so it is a valid key for every tool-call provider and an " +
                'OpenTelemetry attribute segment (DEC-123).',
        );
    }
}

/** Where a resolved parameter name came from: the contract (`@Name`, a slot `name`) or the source text. */
export type ParameterNameSource = 'declared' | 'parsed';

/** A parameter's name and its source (DEC-123). Only a `'declared'` name may key a projection. */
export interface ResolvedParameterName {
    readonly name: string;
    readonly source: ParameterNameSource;
}

/**
 * The name of parameter `index` of `target[key]` (DEC-123): the declared name in force (`@Name`, nearest
 * declaration on the prototype chain), else the name the method's source gives it, else `undefined`. Pass
 * `Class.prototype` for an instance method, the class for a static one, and `(Class, 'constructor')` for a
 * constructor parameter (DEC-128: read from the class's constructor band, own-scoped).
 */
export function parameterNameOf(
    target: ContractTarget,
    key: MethodKey,
    index: number,
): ResolvedParameterName | undefined {
    if (key === CONSTRUCTOR_KEY && typeof target === 'function') {
        // The constructor band lives on a host of its own (DEC-128); a class with no constructor band has no name.
        const host = findConstructorHost(target as Function);
        return host === undefined ? undefined : parameterNameOf(host, key, index);
    }
    if (key === CONSTRUCTOR_KEY && classOfConstructorHost(target) === undefined) {
        // `(Class.prototype, 'constructor')` names the class, not a method: read as a method it would answer
        // `undefined` for every constructor. Refused with the spelling that reads it, as contractSnapshot refuses it.
        const owner = (target as {constructor?: unknown}).constructor;
        const name = typeof owner === 'function' && owner.name ? owner.name : 'Class';
        throw new TypeError(
            'parameterNameOf: a constructor parameter is read from the class, not its prototype: ' +
                `parameterNameOf(${name}, 'constructor', index) (DEC-130).`,
        );
    }
    const declared = getEffectiveParameterName(target, key, index);
    if (declared !== undefined) return {name: declared, source: 'declared'};
    const parsed = getParsedParameterName(target, key, index);
    if (parsed !== undefined) return {name: parsed, source: 'parsed'};
    return undefined;
}

/** The label of parameter `index`: its resolved name, or `arg{index}` where a string is needed (DEC-123). */
export function parameterLabelOf(target: ContractTarget, key: MethodKey, index: number): string {
    return parameterNameOf(target, key, index)?.name ?? `arg${index}`;
}
