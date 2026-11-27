/**
 * Structural equality for relational clauses (DEC-098), in a module of its own so other parts of adorn can use
 * the one definition without it joining the `RelationContracts` namespace (`index.ts` imports `relation.ts` as
 * a namespace, so every export there is public). `Equal`/`NotEqual` use it; the `adorn/test` determinism oracle
 * (DEC-109) compares two runs' results with it.
 */
/** An object compared key by key: its prototype is `Object.prototype` or `null`. */
export function isPlainObject(value: object): boolean {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/**
 * Structural equality. Arrays compare element-wise and plain objects key-wise; a `Date` compares by
 * `getTime()`, so an invalid date equals nothing (as `NaN`); every other object compares by identity.
 * `seen` holds the pairs already under comparison, so a cyclic pair is not walked again (it is assumed equal
 * while its other parts decide) and a cyclic value cannot overflow the stack.
 */
export function same(a: unknown, b: unknown, seen: Map<object, Set<object>> = new Map()): boolean {
    if (a instanceof Date || b instanceof Date) {
        if (!(a instanceof Date && b instanceof Date)) return false;
        return a.getTime() === b.getTime();
    }
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const arrays = Array.isArray(a);
    if (arrays !== Array.isArray(b)) return false;
    if (!arrays && !(isPlainObject(a) && isPlainObject(b))) return false;

    let partners = seen.get(a);
    if (partners?.has(b)) return true;
    if (!partners) seen.set(a, (partners = new Set()));
    partners.add(b);

    if (arrays) {
        const left = a as unknown[];
        const right = b as unknown[];
        if (left.length !== right.length) return false;
        // An index loop, not `every`: `every` skips holes, so `[, 1]` equalled `[2, 1]` one way round and not
        // the other (RELEASE-REVIEW finding 6). A hole reads `undefined`, as a reference to it does.
        for (let i = 0; i < left.length; i++) {
            if (!same(left[i], right[i], seen)) return false;
        }
        return true;
    }
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    // The same set of own enumerable keys on both sides: equal counts, and every left key an own ENUMERABLE key
    // of the right (a non-enumerable own property on one side must not match, or Equal is not symmetric).
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every(k => Object.prototype.propertyIsEnumerable.call(right, k) && same(left[k], right[k], seen))
    );
}
