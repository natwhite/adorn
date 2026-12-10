/**
 * DEC-159: once a host locks Adorn's settings (`lockSettings`, Hence DEC-417), Adorn's clock is withheld from the code
 * it runs. Before DEC-159 a `@Time` sink of the code's own, `setTimingSink`, and a `contract.checked()` verdict's
 * `durationMs` each handed that code a monotonic clock reading (Hence ADORN-SWEEP, GAP-417 (1)): the host had pinned
 * `performance` and `Date.now`, and Adorn's captured clock (DEC-157) read past the pins.
 *
 * The lock cannot be undone, so this file locks once, after the unlocked cases (each jest file has its own global).
 */

import {contract} from '../Functional/contract';
import {setTimingSink, Time, type TimingRecord} from '../MethodDecorators/Time';
import {lockSettings} from './lockSettings';

/** Apply `@Time(options)` to a method by hand (a legacy decorator call) and run it once. */
function timed(options?: Parameters<typeof Time>[0]): number {
    class C {
        m(): number {
            return 1;
        }
    }
    const d = Object.getOwnPropertyDescriptor(C.prototype, 'm')!;
    const r = (Time(options) as (t: object, k: string, d: PropertyDescriptor) => PropertyDescriptor | void)(
        C.prototype,
        'm',
        d,
    );
    if (r) Object.defineProperty(C.prototype, 'm', r);
    return new C().m();
}

describe('Adorn withholds its clock from the code once the settings are locked (DEC-159)', () => {
    it('before the lock: a sink and a checked verdict carry the duration', () => {
        const got: TimingRecord[] = [];
        timed({sink: r => got.push(r)});
        expect(typeof got[0].durationMs).toBe('number');
        setTimingSink(r => got.push(r));
        timed();
        expect(got).toHaveLength(2);
        setTimingSink(null);
        const v = contract.checked({extraArgs: 'allow'}, (n: number) => n + 1)(1) as {
            ok: boolean;
            durationMs: number;
        };
        expect(v.ok).toBe(true);
        expect(typeof v.durationMs).toBe('number');
    });

    it('after the lock: setTimingSink and @Time({sink}) throw; a verdict keeps its outcome and withholds durationMs', () => {
        lockSettings();
        expect(() => setTimingSink(() => {})).toThrow(/locked/);
        expect(() => timed({sink: () => {}})).toThrow(/withholds its clock/);
        const ok = contract.checked({extraArgs: 'allow'}, (n: number) => n + 1)(1) as {
            ok: boolean;
            value: number;
            durationMs: number;
        };
        expect(ok.ok).toBe(true);
        expect(ok.value).toBe(2);
        expect(() => ok.durationMs).toThrow(/withholds its clock/);
        const body = contract.checked({}, () => {
            throw new Error('x');
        })() as unknown as {ok: boolean; band: string; durationMs: number};
        expect(body.band).toBe('body');
        expect(() => body.durationMs).toThrow(/withholds its clock/);
        const failed = contract.checked(
            {extraArgs: 'allow', ensures: [(r: number) => r > 5]},
            (n: number) => n,
        )(1) as {ok: boolean; band: string; durationMs: number};
        expect(failed.ok).toBe(false);
        expect(failed.band).toBe('ensures');
        expect(() => failed.durationMs).toThrow(/withholds its clock/);
    });

    it('after the lock: @Time with no sink of its own still runs the method', () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            expect(timed()).toBe(1);
        } finally {
            log.mockRestore();
        }
    });
});
