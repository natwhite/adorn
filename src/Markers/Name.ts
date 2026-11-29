/**
 * `@Name('x')` — the declared name of a parameter (DEC-123): the name callers and projections use for that
 * position. Record-only, index-keyed and own-scoped, the twin of `@Describe`, so it survives minification.
 *
 * ## Why a parameter needs one
 *
 * adorn otherwise reads a parameter's name from the method's source text, and a minifier renames parameters (to
 * different letters in two builds of the same source). A parsed name may label a message or a document; only a
 * declared name may key something a reader depends on:
 *
 * - `toolSchemaForMethod` keys each property by the declared name and refuses a projected parameter without one
 *   (DEC-124);
 * - the contract snapshot records declared names and the diff reports renaming one as breaking (DEC-125);
 * - the OpenTelemetry attribute `adorn.param.<name>` uses the declared name, else the parameter index.
 *
 * ```ts
 * @Contract()
 * class WeatherTool {
 *     @Tool('Look up a weather forecast.')
 *     getWeather(@Name('location') @NotEmpty() location: string, @Name('days') @Between(1, 7) days: number) {}
 * }
 * ```
 *
 * ## Rules (all refused at declaration or install, never at call time)
 *
 * - the name matches `/^[A-Za-z_][A-Za-z0-9_]*$/`, is at most 64 characters, and is not `__proto__`;
 * - one `@Name` per position, and a name used once within a signature (inherited declarations included);
 * - `@Name` does not type a parameter (DEC-119): give the position a constraint too.
 *
 * On a subclass override the nearest declaration wins, so an override may rename a position.
 */

import {MethodKey, recordParameterName} from '../Core/ContractRegistry';
import {assertParameterName} from '../Core/parameterNames';

/**
 * The method key a constructor parameter's name is recorded under. A constructor-parameter decorator receives
 * `propertyKey === undefined`; a dedicated symbol keeps such markings from colliding with a method literally named
 * `'constructor'`, as `@Describe` and `@Telemetry` do.
 */
const CONSTRUCTOR_PARAMETERS: unique symbol = Symbol('adorn.name.constructor');

/**
 * Declare the name of a parameter (record-only, DEC-123). Keys the parameter in a tool schema, the contract
 * snapshot and telemetry attributes, and labels it in messages and documents.
 */
export function Name(
    name: string,
): (target: object, propertyKey?: MethodKey, parameterIndex?: number) => void {
    assertParameterName(name, '@Name(name)');

    return function (target: object, propertyKey?: MethodKey, parameterIndex?: number): void {
        if (typeof parameterIndex !== 'number') {
            throw new TypeError('@Name() must be applied to a parameter.');
        }
        const key: MethodKey = propertyKey ?? CONSTRUCTOR_PARAMETERS;
        recordParameterName(target, key, parameterIndex, name);
    };
}
