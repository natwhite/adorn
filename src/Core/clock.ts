import {settingsLocked} from './settingsGuard';

/**
 * Adorn's own clock (DEC-157): the highest-resolution monotonic clock available, read through a reference captured when
 * this module loads. `performance.now()` is monotonic and sub-millisecond, which matters because plenty of settled work
 * takes under 1ms; `Date.now()` is the wall-clock fallback.
 *
 * Captured, not looked up per call: a host that runs code it does not trust may pin the global clocks after Adorn is
 * loaded and before the code is (Hence's run child makes `performance`, `Date.now` and `new Date()` throw), so that the
 * code reads the clock only through its capability bag. Adorn's own timing (`settle`, `@Time`, the `completed` event's
 * `durationMs`) keeps working there. A host that replaces `performance` later is not seen; nothing in Adorn relies on it.
 */
export const monotonicNow: () => number = (() => {
    const perf = typeof performance !== 'undefined' ? performance : undefined;
    if (perf && typeof perf.now === 'function') return perf.now.bind(perf);
    const dateNow = Date.now;
    return () => dateNow();
})();

/**
 * A duration handed to the code Adorn runs (DEC-159; Hence DEC-457, GAP-417 (1)): `contract.checked()`'s verdict carries
 * `durationMs`, read from the clock above. A host that pins the global clocks and locks Adorn's settings (`lockSettings`)
 * before it loads code it does not trust means that code to read the clock only through its capability bag, so once the
 * settings are locked the verdict's `durationMs` is withheld: reading it throws. Before the lock it is the number.
 */
export function withDuration<T extends object>(
    target: T,
    durationMs: number,
): T & {readonly durationMs: number} {
    if (!settingsLocked()) return Object.assign(target, {durationMs});
    return Object.defineProperty(target, 'durationMs', {
        enumerable: true,
        configurable: false,
        get(): never {
            throw new TypeError(WITHHELD('durationMs'));
        },
    }) as T & {readonly durationMs: number};
}

/** The message a withheld clock read throws (DEC-159). */
export const WITHHELD = (what: string): string =>
    `${what}: Adorn withholds its clock from the code once its settings are locked (Hence DEC-417, DEC-457); read the clock through the capability bag`;
