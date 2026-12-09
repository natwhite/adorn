/**
 * DEC-157: Adorn's own timing reads the clock through the reference `./clock` captured when Adorn loaded, so a host
 * that pins the global clocks afterwards (Hence's run child makes `performance`, `Date.now` and `new Date()` throw
 * before it loads the code it runs) does not stop `settle`, `@Time` or the `completed` event's `durationMs`.
 */

import {monotonicNow} from './clock';
import {settle, Settlement} from './settle';
import {now as completedNow} from '../Adapters/legacy/enforcementChecks';

/** Run `body` with `performance` and `Date.now` throwing, as a host pins them; put both back after. */
function withPinnedClocks(body: () => void): void {
    const perf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    const dateNow = Date.now;
    Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        get() {
            throw new TypeError('pinned: performance');
        },
    });
    Date.now = () => {
        throw new TypeError('pinned: Date.now');
    };
    try {
        body();
    } finally {
        Date.now = dateNow;
        if (perf) Object.defineProperty(globalThis, 'performance', perf);
        else delete (globalThis as {performance?: unknown}).performance;
    }
}

describe('Adorn’s clock is captured when Adorn loads (DEC-157)', () => {
    it('reads a monotonic number', () => {
        const a = monotonicNow();
        const b = monotonicNow();
        expect(typeof a).toBe('number');
        expect(b).toBeGreaterThanOrEqual(a);
    });

    it('keeps settle and the completed event’s clock working once the global clocks are pinned', () => {
        const seen: Settlement<number>[] = [];
        let completed: number | undefined;
        withPinnedClocks(() => {
            // The pins hold for anything that looks the clock up by name.
            expect(() => performance.now()).toThrow('pinned: performance');
            expect(() => Date.now()).toThrow('pinned: Date.now');
            settle(
                () => 1,
                s => seen.push(s),
            );
            completed = completedNow();
        });
        expect(seen).toHaveLength(1);
        expect(typeof seen[0].durationMs).toBe('number');
        expect(typeof completed).toBe('number');
    });
});
