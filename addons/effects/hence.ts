/**
 * A reader of the capabilities in a Hence `hence.contract/0` file (DEC-139): the closed set of effects a step may
 * have, as `contract({effects})` and `@Effects` take them.
 *
 * Only the capabilities are read. Each is `{id, world, access, scope}` plus members an enforcer of the frame does not
 * need (`kind`, `order`, `defaulted`, `effect`: whether changes can be undone, how calls compare, the effect
 * contract's terms; `operations`, the effect's operations the step uses through the binding, Hence DEC-174; `things`,
 * the world things of the program the binding reaches, Hence DEC-171), which are dropped once checked (DEC-142: a
 * `read` capability that gives `write`, `create`, `delete` or `run` is refused, as Hence's reader refuses it; DEC-144:
 * `operations` and `things` are held to the shape Hence's reader holds them to). A member the format does not define
 * is refused, so a newer file is never misread. `defaulted` and `effect` are not checked here, nor whether `access` is
 * exactly what the stated operations need (Hence's operation table, which adorn does not hold). The vocabulary (worlds,
 * access per world, scope members) is checked where the list is declared, by the same rule `contract({effects})`
 * applies. Ports, clauses and cases (`instance`, `stepsOf`) are Hence's, not read here.
 */

import type {EffectCapability} from '../../index';

/**
 * The `schema` a `hence.contract/0` file carries.
 *
 * @deprecated Moving out of adorn (DEC-190). adorn should not carry a reader of one named consumer's private
 * file format on its public surface; the dependency belongs the other way — Hence translates `hence.contract/0`
 * into adorn's general effect descriptors (its DENO-REALIZE path already generates adorn step declarations).
 * Kept as a deprecation for now; to be removed once Hence confirms nothing still imports it.
 */
export const HENCE_CONTRACT_SCHEMA = 'hence.contract/0';

/** The members a `hence.contract/0` capability may carry (Hence `docs/contract-format.md` §4). */
const MEMBERS: ReadonlySet<string> = new Set([
    'id',
    'world',
    'access',
    'operations',
    'scope',
    'things',
    'kind',
    'order',
    'defaulted',
    'effect',
]);

/** The members the format requires of a capability (Hence `docs/contract-format.md` §4). */
const REQUIRED: ReadonlyArray<string> = ['id', 'world', 'access', 'scope', 'kind', 'order'];

/** Whether a capability's changes can be undone (Hence DEC-055). */
const KINDS: ReadonlyArray<string> = ['read', 'reversible', 'irreversible'];

/** How calls through a capability compare. */
const ORDERS: ReadonlyArray<string> = ['sequence', 'multiset'];

/** The access a `read` capability may not give (Hence DEC-055 item 4). */
const CHANGING: ReadonlyArray<string> = ['write', 'create', 'delete', 'run'];

const isRecord = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A non-empty set of names as Hence's reader holds one (Hence `docs/contract-format.md` §4): a list of non-empty
 * strings, sorted by code unit with no repeat. Returns the names; `bad` throws.
 */
function nameSet(
    value: unknown,
    at: string,
    none: string,
    bad: (what: string) => never,
): ReadonlyArray<string> {
    if (!Array.isArray(value)) return bad(`${at} must be a list`);
    if (value.length === 0) return bad(`${at} names no ${none}: leave it out when none is stated`);
    value.forEach((n: unknown, j: number) => {
        if (typeof n !== 'string' || n === '') bad(`${at}[${j}] is not a non-empty string`);
    });
    const names = value as string[];
    for (let j = 1; j < names.length; j++) {
        // `<` on strings compares UTF-16 code units, the order Hence's sets are written in.
        if (!(names[j - 1] < names[j]))
            bad(`${at} is not a set: sorted by code unit, with no repeat (at ${j})`);
    }
    return names;
}

/**
 * The effect capabilities of a parsed `hence.contract/0` file, in its order. Throws when the value is not such a
 * file, or a capability lacks `id`, `world`, `access` or `scope`, or carries a member the format does not define.
 *
 * @deprecated Moving out of adorn (DEC-190) — see {@link HENCE_CONTRACT_SCHEMA}. Reading a specific consumer's
 * file format is an adapter concern, not part of adorn's general surface; Hence owns the translation of its
 * contract files into adorn's effect descriptors. Deprecated now, to be removed once Hence confirms no imports.
 */
export function henceContractEffects(file: unknown): ReadonlyArray<EffectCapability> {
    const bad = (what: string): never => {
        throw new TypeError(`henceContractEffects: not a ${HENCE_CONTRACT_SCHEMA} file (${what}) (DEC-139)`);
    };
    if (!isRecord(file)) return bad('expected an object');
    if (file.schema !== HENCE_CONTRACT_SCHEMA) return bad(`schema is ${JSON.stringify(file.schema)}`);
    if (!Array.isArray(file.capabilities)) return bad('capabilities must be a list');
    return Object.freeze(
        file.capabilities.map((cap: unknown, i: number): EffectCapability => {
            if (!isRecord(cap)) return bad(`capabilities[${i}] must be an object`);
            for (const key of Object.keys(cap)) {
                if (!MEMBERS.has(key)) bad(`capabilities[${i}] has the member '${key}'`);
            }
            for (const key of REQUIRED) {
                if (!(key in cap)) bad(`capabilities[${i}] has no ${key}`);
            }
            // The members an enforcer drops are still read as the format states them, so a file Hence's own reader
            // refuses is refused here too (DEC-142): a `kind` and an `order` from their closed sets, and a `read`
            // that gives a changing access (`kind-disagrees-access`, Hence DEC-055 item 4).
            if (typeof cap.kind !== 'string' || KINDS.indexOf(cap.kind) === -1) {
                bad(`capabilities[${i}].kind is not one of ${KINDS.join(', ')}`);
            }
            if (typeof cap.order !== 'string' || ORDERS.indexOf(cap.order) === -1) {
                bad(`capabilities[${i}].order is not one of ${ORDERS.join(', ')}`);
            }
            if (
                cap.kind === 'read' &&
                Array.isArray(cap.access) &&
                cap.access.some(a => typeof a === 'string' && CHANGING.indexOf(a) !== -1)
            ) {
                bad(
                    `capabilities[${i}] is kind 'read' but gives ${CHANGING.join('/')} access (kind-disagrees-access)`,
                );
            }
            // Hence DEC-174 (OP-USE): the operations of its effect the step uses through the binding. When stated,
            // Hence has already narrowed `access` to what they need, so `access` is what is enforced (DEC-144).
            if ('operations' in cap) {
                const at = `capabilities[${i}].operations`;
                const used = nameSet(cap.operations, at, 'operation', bad);
                if (!('effect' in cap))
                    bad(`capabilities[${i}] states operations but carries no effect that offers them`);
                const offered =
                    isRecord(cap.effect) && isRecord(cap.effect.operations)
                        ? cap.effect.operations
                        : undefined;
                if (offered) {
                    used.forEach((u, j) => {
                        if (!Object.prototype.hasOwnProperty.call(offered, u)) {
                            bad(
                                `${at}[${j}] '${u}' is not offered by its effect (${Object.keys(offered).sort().join(', ')})`,
                            );
                        }
                    });
                }
            }
            // Hence DEC-171 (BINDING-WORLD): the world things the binding reaches, words for a reader, not places.
            if ('things' in cap) nameSet(cap.things, `capabilities[${i}].things`, 'world thing', bad);
            return {
                id: cap.id,
                world: cap.world,
                access: cap.access,
                scope: cap.scope,
            } as EffectCapability;
        }),
    );
}
