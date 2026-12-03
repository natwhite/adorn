/**
 * A reader of the capabilities in a Hence `hence.contract/0` file (DEC-139): the closed set of effects a step may
 * have, as `contract({effects})` and `@Effects` take them.
 *
 * Only the capabilities are read. Each is `{id, world, access, scope}` plus members an enforcer of the frame does not
 * need (`kind`, `order`, `defaulted`, `effect`: whether changes can be undone, how calls compare, the effect
 * contract's terms), which are dropped; a member the format does not define is refused, so a newer file is never
 * misread. The vocabulary (worlds, access per world, scope members) is checked where the list is declared, by the
 * same rule `contract({effects})` applies. Ports, clauses and cases are Hence's, not read here.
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
            for (const key of ['id', 'world', 'access', 'scope']) {
                if (!(key in cap)) bad(`capabilities[${i}] has no ${key}`);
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
