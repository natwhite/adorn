/**
 * Functional `enabledWhen` (DEC-192) — the `contract()` twin of the `@EnabledWhen` method decorator (DEC-089),
 * wired as a GENERAL runtime primitive through the SAME `evaluateEnabledness` oracle.
 *
 * These pin that a disabled free-function call behaves EXACTLY as a disabled method call: a guard that reads
 * the receiver (`self` = `this`) gates the call before the body (caller-blamed "Not enabled"); a guard that
 * cleanly returns `false` is a caller error routed through the violation policy (so `'warn'` can proceed),
 * while a guard that THROWS propagates unchanged as an author defect (the deliberate divergence from
 * `@Requires`); enabledness runs AFTER the per-position checks; and the functional and method paths agree.
 */

import {
    contract,
    Contract,
    EnabledWhen,
    GreaterThanEqual,
    NumberContracts,
    setViolationPolicy,
} from '../index';
import {contractSnapshot} from '../src/Projections/contractDiff';
import {resetConfiguration} from '../src/Core/Configuration';

interface Wallet {
    balance: number;
}

/** The functional twin of the method `@EnabledWhen((self, amount) => amount <= self.balance, '…')`. */
const withdraw = contract(
    {
        params: [NumberContracts.GreaterThanEqual(1)],
        enabledWhen: [
            {
                predicate: (self: Wallet, amount: number) => amount <= self.balance,
                description: 'balance covers the amount',
            },
        ],
    },
    function withdraw(this: Wallet, amount: number): number {
        this.balance -= amount;
        return this.balance;
    },
);

beforeEach(resetConfiguration);
afterEach(resetConfiguration);

describe('functional enabledWhen — runtime enforcement (DEC-192)', () => {
    it('runs the function when the guard holds, reading receiver state via `this`', () => {
        const w: Wallet = {balance: 100};
        expect(withdraw.call(w, 50)).toBe(50);
        expect(w.balance).toBe(50);
    });

    it('throws a caller-blamed "Not enabled" naming the description when the guard returns false', () => {
        expect(() => withdraw.call({balance: 100}, 200)).toThrow('Not enabled');
        expect(() => withdraw.call({balance: 100}, 200)).toThrow('balance covers the amount');
    });

    it('does not run the body when not enabled — the state is unchanged (guard ran before the body)', () => {
        const w: Wallet = {balance: 100};
        expect(() => withdraw.call(w, 200)).toThrow();
        expect(w.balance).toBe(100);
    });

    it('a guard that THROWS propagates unchanged as an author defect — not rewritten to "Not enabled"', () => {
        const act = contract(
            {
                enabledWhen: [
                    (self: {ready: boolean}) => {
                        if (!self.ready) throw new Error('GUARD BOOM');
                        return true;
                    },
                ],
            },
            function act(this: {ready: boolean}): string {
                return 'done';
            },
        );
        expect(() => act.call({ready: false})).toThrow('GUARD BOOM');
        // The author defect is surfaced as-is; it is NOT the caller-blamed "Not enabled" message.
        expect(() => act.call({ready: false})).not.toThrow('Not enabled');
        // A guard that holds lets the body run.
        expect(act.call({ready: true})).toBe('done');
    });

    it("under setViolationPolicy('warn'), a not-enabled call proceeds into the body (suppressed, not thrown)", () => {
        setViolationPolicy('warn');
        const w: Wallet = {balance: 100};
        // The guard returns false, but 'warn' suppresses the throw and the body runs, mutating state.
        expect(withdraw.call(w, 200)).toBe(-100);
        expect(w.balance).toBe(-100);
    });

    it('runs enabledness AFTER the per-position checks — a bad argument is reported first, not "Not enabled"', () => {
        // amount 0 fails @GreaterThanEqual(1) (per-position) before the guard ever runs.
        expect(() => withdraw.call({balance: 100}, 0)).toThrow();
        expect(() => withdraw.call({balance: 100}, 0)).not.toThrow('Not enabled');
    });

    it('surfaces the guard count on the functional contract snapshot (parity with the method path)', () => {
        const snap = contractSnapshot(withdraw) as {enabledWhen?: number};
        expect(snap.enabledWhen).toBe(1);
    });
});

describe('functional enabledWhen matches a method @EnabledWhen exactly (no drift, DEC-006/DEC-089/DEC-192)', () => {
    @Contract()
    class MethodWallet {
        constructor(public balance: number) {}

        @EnabledWhen(
            (self: MethodWallet, amount: number) => amount <= self.balance,
            'balance covers the amount',
        )
        withdraw(@GreaterThanEqual(1) amount: number): number {
            this.balance -= amount;
            return this.balance;
        }
    }

    it('enabled call: both return balance - amount and mutate state identically', () => {
        const m = new MethodWallet(100);
        const w: Wallet = {balance: 100};
        expect(m.withdraw(40)).toBe(withdraw.call(w, 40));
        expect(m.balance).toBe(w.balance);
    });

    it('disabled call: both throw "Not enabled" with the same description and leave state unchanged', () => {
        const m = new MethodWallet(100);
        const w: Wallet = {balance: 100};
        expect(() => m.withdraw(500)).toThrow('Not enabled');
        expect(() => withdraw.call(w, 500)).toThrow('Not enabled');
        expect(() => m.withdraw(500)).toThrow('balance covers the amount');
        expect(() => withdraw.call(w, 500)).toThrow('balance covers the amount');
        expect(m.balance).toBe(100);
        expect(w.balance).toBe(100);
    });
});
