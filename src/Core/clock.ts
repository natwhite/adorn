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
