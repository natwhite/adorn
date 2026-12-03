/**
 * A reader of the capabilities in a Hence `hence.contract/0` file (DEC-139): the closed set of effects a step may
 * have, as `contract({effects})` and `@Effects` take them.
 *
 * Only the capabilities are read. Each is `{id, world, access, scope}` plus members an enforcer of the frame does not
 * need (`kind`, `order`, `defaulted`, `effect`: whether changes can be undone, how calls compare, the effect
 * contract's terms), which are dropped once `kind` and `order` are checked (DEC-142: a `read` capability that gives
 * `write`, `create`, `delete` or `run` is refused, as Hence's reader refuses it); a member the format does not define
 * is refused, so a newer file is never misread. `defaulted` and `effect` are not checked here. The vocabulary
 * (worlds, access per world, scope members) is checked where the list is declared, by the same rule
 * `contract({effects})` applies. Ports, clauses and cases are Hence's, not read here.
 */

import type {EffectCapability} from '../../index';

/** The `schema` a `hence.contract/0` file carries. */
export const HENCE_CONTRACT_SCHEMA = 'hence.contract/0';

/** The members a `hence.contract/0` capability may carry (Hence `docs/contract-format.md` §4). */
const MEMBERS: ReadonlySet<string> = new Set([
    'id',
    'world',
    'access',
    'scope',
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
 * The effect capabilities of a parsed `hence.contract/0` file, in its order. Throws when the value is not such a
 * file, or a capability lacks `id`, `world`, `access` or `scope`, or carries a member the format does not define.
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
            return {
                id: cap.id,
                world: cap.world,
                access: cap.access,
                scope: cap.scope,
            } as EffectCapability;
        }),
    );
}
