/**
 * The signature check (DEC-115): a contract's signature is its typed parameter list, and by default a call that
 * passes more arguments than the signature declares is refused, in the params band, blaming the caller.
 *
 * One rule for every enforcement path: `contract()`, `contract.checked` and the decorator weave all count the
 * passed arguments with {@link passedCount} and build the facts with {@link signatureFacts}, and `contractDiff`
 * models acceptance with the same count, so the diff's reading of "what an old caller passes" is what
 * enforcement allowed, never something read from a function's source.
 *
 * A trailing `undefined` is not counted: an absent argument and an explicit `undefined` are the same value to
 * every check adorn runs (an optional position accepts both), so `f(a, undefined)` passes a one-parameter
 * signature. The opt-out, `extraArgs: 'allow'`, accepts any extra argument (a callback that `Array.prototype.map`
 * hands an index and the array, a function that forwards `...rest`).
 */

import type {ConstraintParams} from './Descriptor';

/** Whether a call may pass arguments past the signature: `'refuse'` (the default) or `'allow'`. */
export type ExtraArgs = 'refuse' | 'allow';

/** The `constraint` a signature refusal's facts carry. */
export const SIGNATURE_CONSTRAINT = 'signature.arity';

/** Check an `extraArgs` option and resolve its default; anything else is a declaration error. */
export function resolveExtraArgs(value: unknown, where: string): ExtraArgs {
    if (value === undefined || value === 'refuse') return 'refuse';
    if (value === 'allow') return 'allow';
    throw new TypeError(`${where}: extraArgs must be 'refuse' or 'allow', received ${String(value)}`);
}

/** How many arguments a call passes, a trailing run of `undefined` left out. */
export function passedCount(args: ReadonlyArray<unknown>): number {
    let n = args.length;
    while (n > 0 && args[n - 1] === undefined) n--;
    return n;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the signature expects, as `describe()` text: the facts' `expectation`. */
export const signatureExpectation = (max: number): string => `at most ${plural(max, 'argument')}`;

/**
 * The value-free facts of a signature refusal, without `trust`/`blame` (each enforcement site adds its own).
 * `parameterIndex` is the first position past the signature: the argument that should not be there.
 */
export function signatureFacts(max: number): {
    readonly constraint: string;
    readonly kind: 'generic';
    readonly params: ConstraintParams;
    readonly expectation: string;
    readonly parameterIndex: number;
} {
    return {
        constraint: SIGNATURE_CONSTRAINT,
        kind: 'generic',
        params: {max},
        expectation: signatureExpectation(max),
        parameterIndex: max,
    };
}

/**
 * The message a signature refusal throws. It names the counts, never an argument's value. It starts with
 * `Value Error:`, as a parameter refusal does: it is a contract violation the caller made.
 */
export function signatureMessage(name: string, max: number, received: number): string {
    return (
        `Value Error: ${name} takes ${signatureExpectation(max)} but was called with ${plural(received, 'argument')}. ` +
        "Declare every parameter in the contract's signature, or opt out with extraArgs: 'allow' (DEC-115)."
    );
}
