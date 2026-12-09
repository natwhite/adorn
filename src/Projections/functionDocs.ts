/**
 * Documentation of `contract()` functions (Hence DEC-418; Adorn DEC-151). `documentContracts()` walks the registry of
 * contracted classes, which holds no `contract()` function; this reads a function, or its stored
 * {@link contractSnapshot}, into the same documentation model and renders it with `docs.ts`'s method renderer.
 *
 * Kept apart from `docs.ts`, which imports from `Core/` only (DEC-012): this reads a snapshot, a projection of its own.
 */

import {constraintFromJSON, SerializedConstraint} from '../Core/Descriptor';
import type {EffectCapability} from '../Core/effects';
import {contractSnapshot} from './contractDiff';
import type {ClauseSnapshot} from './contractDiff';
import {DEFAULT_TITLE, escapeCell, renderMethod, toConstraintDoc} from './docs';
import type {ConstraintDoc, MarkdownOptions, MethodDoc, ParameterDoc} from './docs';
/**
 * One `contract()` function's documentation (Hence DEC-418): what {@link documentFunction} reads from its
 * {@link contractSnapshot}. A {@link MethodDoc} plus what a function's contract states that a method's model does not
 * carry: optional positions, the clauses given as closures (named, since they are checked but cannot be read), and the
 * declared effects.
 */
export interface FunctionDoc extends MethodDoc {
    /** The positions an absent argument may leave out. */
    readonly optional: ReadonlyArray<number>;
    /**
     * The checks given as closures: enforced at runtime, not readable as data, so neither documented nor fuzzed beyond
     * their presence. `band` says where; `description` and `id` are the author's, when given.
     */
    readonly closures: ReadonlyArray<{
        readonly band: 'params' | 'requires' | 'ensures';
        readonly index?: number;
        readonly id?: string;
        readonly description?: string;
    }>;
    /**
     * The declared effects, each `{id?, world, access, scope}`. `[]` states that the function reaches no world; absent
     * when the contract states nothing about effects (unknown, never read as none).
     */
    readonly effects?: ReadonlyArray<EffectCapability>;
    /** Constraint identities this process could not rehydrate (the module defining them was not imported). */
    readonly unknownConstraints: ReadonlyArray<string>;
}

/**
 * Build the documentation model of one `contract()` function (Hence DEC-418), from the function itself or from its
 * stored {@link contractSnapshot} (parsed JSON included), so a document can be rendered from a record without running
 * the code. `name` is the name the document gives it (an export name, a step name).
 *
 * Every constraint is rehydrated with `constraintFromJSON` and described by its own `describe()`, the phrase its
 * violation message uses; a clause's author-given `description` wins, as in {@link documentClass}. A constraint this
 * process does not define is listed in `unknownConstraints` and rendered as not described, never guessed.
 */
export function documentFunction(name: string, source: unknown): FunctionDoc {
    if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError('documentFunction: name the function (a non-empty string)');
    }
    const snapshot = contractSnapshot(source);
    if (snapshot.kind === 'constructor') {
        throw new TypeError(
            'documentFunction: a constructor contract is documented with its class (documentClass)',
        );
    }
    const unknown: string[] = [];
    const docOf = (serialized: SerializedConstraint): ConstraintDoc => {
        try {
            return toConstraintDoc(constraintFromJSON(serialized));
        } catch {
            unknown.push(serialized.constraint);
            return {
                constraint: serialized.constraint,
                kind: serialized.kind,
                params: serialized.params,
                expectation: `not described: '${serialized.constraint}' is not defined in this process`,
            };
        }
    };
    const closures: Array<FunctionDoc['closures'][number]> = [];
    const parameters: ParameterDoc[] = snapshot.params.map((p, index) => {
        if (p?.closures) {
            for (let k = 0; k < p.closures; k++) closures.push({band: 'params', index});
        }
        return {
            index,
            name: p?.name ?? `arg${index}`,
            nameSource: p?.name !== undefined ? 'declared' : 'none',
            constraints: p ? p.stack.map(docOf) : [],
        };
    });
    const clauses = (band: 'requires' | 'ensures', list: ReadonlyArray<ClauseSnapshot>): ConstraintDoc[] =>
        list.flatMap(clause => {
            if ('closure' in clause) {
                closures.push({
                    band,
                    ...(clause.id !== undefined ? {id: clause.id} : {}),
                    ...(clause.description !== undefined ? {description: clause.description} : {}),
                });
                return [];
            }
            const doc = docOf(clause.relation);
            return [clause.description !== undefined ? {...doc, expectation: clause.description} : doc];
        });
    const pre = clauses('requires', snapshot.requires);
    const ensures = clauses('ensures', snapshot.ensures);
    const doc: FunctionDoc = {
        name,
        isStatic: false,
        signature: `${name}(${parameters.map(p => p.name).join(', ')})`,
        installed: true,
        parameters,
        pre,
        post: (snapshot.returns ?? []).map(docOf),
        ensures,
        optional: snapshot.params.flatMap((p, i) => (p?.optional === true ? [i] : [])),
        closures,
        unknownConstraints: [...new Set(unknown)],
    };
    return snapshot.effects !== undefined ? {...doc, effects: snapshot.effects} : doc;
}

/**
 * Render `contract()` functions' documentation as markdown (Hence DEC-418), in the order given: each function as
 * {@link renderMarkdown} renders a method, then its optional positions, its closure clauses and its effects.
 */
export function renderFunctionsMarkdown(
    functions: ReadonlyArray<FunctionDoc>,
    options?: MarkdownOptions,
): string {
    const title = (options && options.title) || DEFAULT_TITLE;
    const lines: string[] = [`# ${title}`, ''];
    if (functions.length === 0) {
        lines.push('_No contracted functions were given._');
        return lines.join('\n') + '\n';
    }
    functions.forEach(fn => {
        renderMethod(fn, lines);
        if (fn.optional.length > 0) {
            const named = fn.optional.map(
                i => `\`${escapeCell(fn.parameters[i]?.name ?? `arg${i}`)}\` (${i})`,
            );
            lines.push(`**May be absent:** ${named.join(', ')}`, '');
        }
        if (fn.closures.length > 0) {
            lines.push('**Also checked, not readable as data**', '');
            fn.closures.forEach(c => {
                const where = c.band === 'params' ? `parameter ${c.index}` : c.band;
                const id = c.id !== undefined ? ` (\`${escapeCell(c.id)}\`)` : '';
                lines.push(`- ${where}${id}: ${c.description ?? 'a closure with no description'}`);
            });
            lines.push('');
        }
        if (fn.effects === undefined) {
            lines.push('_Effects not stated._', '');
        } else if (fn.effects.length === 0) {
            lines.push('**Effects:** none; it reaches no world.', '');
        } else {
            lines.push('**Effects**', '');
            fn.effects.forEach(e => lines.push(`- ${describeEffect(e)}`));
            lines.push('');
        }
    });
    return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/** `files: read, write at backup.json` — a capability in one line, its scope as declared. */
function describeEffect(effect: EffectCapability): string {
    const scope = effect.scope as Record<string, unknown>;
    const where =
        typeof scope.unscoped === 'string'
            ? `anywhere (unscoped: ${scope.unscoped})`
            : Object.entries(scope)
                  .map(([member, places]) => `${member} ${(places as ReadonlyArray<string>).join(', ')}`)
                  .join('; ');
    const id = effect.id !== undefined ? ` (\`${escapeCell(effect.id)}\`)` : '';
    return `${effect.world}${id}: ${effect.access.join(', ')} at ${where}`;
}
