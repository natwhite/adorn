/**
 * `toolSchemaForFunction` (DEC-126): the tool schema of a `contract()` function, projected from its named slots.
 *
 * A `contract()` spec already states each parameter's type (its slot's descriptor stack) and whether it may be
 * absent (`optional`). With a declared `name` per slot (DEC-123) it states everything a tool schema needs, so the
 * schema is a projection of the contract rather than a second declaration beside it:
 *
 * ```ts
 * const weather = contract(
 *     {params: [{descriptor: C.string.notEmpty(), name: 'location'}, {descriptor: C.number.between(1, 7), name: 'days', optional: true}]},
 *     (location: string, days = 3) => forecast(location, days),
 * );
 * toolSchemaForFunction(weather, {name: 'weather'});
 * ```
 *
 * The document is built by `toolSchemaFrom` from those slots, so the fragments, the DEC-029 merge, the
 * prescriptive tightening and the provider profile are the same code. A slot without a name is refused: a tool
 * schema keys each parameter by name (DEC-124). Mapping a model's named arguments back onto the positional call
 * stays the caller's job.
 */

import {contractMetaOf, contractMetaOfSpec, ContractSpec} from '../Functional/contract';
import type {ContractMeta} from '../Functional/contract';
import {ProviderProfileOptions, ToolParamSpec, ToolSchema, toolSchemaFrom} from './schema';

/** Options for {@link toolSchemaForFunction}. */
export interface ToolSchemaForFunctionOptions extends ProviderProfileOptions {
    /** The schema's `title` (the tool's name). Defaults to the wrapped function's name, when it has one. */
    readonly name?: string;
    /** The tool-level description, emitted as the schema's `description`. */
    readonly description?: string;
}

/**
 * The prescriptive tool schema of a `contract()` function, or of a {@link ContractSpec}, keyed by each slot's
 * declared `name` (DEC-126): `properties` from the slots' descriptor stacks, `required` from the slots that are not
 * `optional`, `additionalProperties: false`. Throws a `TypeError` naming every slot without a `name`.
 */
export function toolSchemaForFunction(
    source: ((...args: never[]) => unknown) | ContractSpec,
    options: ToolSchemaForFunctionOptions = {},
): ToolSchema {
    let meta: ContractMeta;
    let title = options.name;
    if (typeof source === 'function') {
        const read = contractMetaOf(source);
        if (!read) {
            throw new TypeError(
                'toolSchemaForFunction: expected a function built by contract(), or a ContractSpec. For a decorated ' +
                    'method use toolSchemaForMethod.',
            );
        }
        meta = read;
        if (title === undefined && meta.target.name) title = meta.target.name;
    } else if (source && typeof source === 'object') {
        meta = contractMetaOfSpec(source, 'toolSchemaForFunction');
    } else {
        throw new TypeError(
            'toolSchemaForFunction: expected a function built by contract(), or a ContractSpec',
        );
    }

    const unnamed = meta.slots.map((slot, i) => (slot.name === undefined ? i : -1)).filter(i => i >= 0);
    if (unnamed.length > 0) {
        throw new TypeError(
            `toolSchemaForFunction: params ${unnamed.map(i => `[${i}]`).join(', ')} ${unnamed.length === 1 ? 'has' : 'have'} ` +
                'no name. A tool schema keys each parameter by name (DEC-124): give each slot one, e.g. ' +
                "{descriptor: Contracts.string.notEmpty(), name: 'location'}.",
        );
    }

    const params: Record<string, ToolParamSpec> = {};
    for (const slot of meta.slots) {
        params[slot.name as string] = {descriptor: slot.stack, ...(slot.optional ? {optional: true} : {})};
    }
    const profile: ProviderProfileOptions = {
        ...(options.provider !== undefined ? {provider: options.provider} : {}),
        ...(options.strict !== undefined ? {strict: options.strict} : {}),
        ...(options.providerStrict !== undefined ? {providerStrict: options.providerStrict} : {}),
    };
    return toolSchemaFrom(
        {
            ...(title !== undefined ? {name: title} : {}),
            ...(options.description !== undefined ? {description: options.description} : {}),
            params,
        },
        profile,
    );
}
