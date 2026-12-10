/**
 * The method fuzzers' `onCase` (DEC-184; Hence ADORN-RESIDUE, GAP-530 (6)): `fuzzMethod`, `fuzzMethodAsync`,
 * `fuzzClass` and `fuzzClassAsync` tell every case as `fuzzFunction` does (DEC-171), with its receiver and, when adorn
 * built the receiver, the constructor arguments, so a class-shaped code's fuzz can be judged again elsewhere. Fails on
 * `5f3b31c`, where the method path never calls `onCase`.
 */

import {Between, Contract, NumberContracts, Returns} from '../../index';
import {
    fuzzClassAsync,
    fuzzMethod,
    fuzzMethodAsync,
    type FuzzCaseReporter,
    type FuzzMethodCase,
} from './index';

interface Case {
    args: unknown[];
    context: FuzzMethodCase;
    outcome?: {kind: 'return'; value: unknown} | {kind: 'throw'; error: unknown};
    finding?: {type: string; message: string} | null;
}

function collect(): {
    cases: Case[];
    onCase: (args: ReadonlyArray<unknown>, context: FuzzMethodCase) => FuzzCaseReporter;
} {
    const cases: Case[] = [];
    return {
        cases,
        onCase: (args, context) => {
            const c: Case = {args: [...args], context};
            cases.push(c);
            return {settled: o => void (c.outcome = o), judged: f => void (c.finding = f)};
        },
    };
}

@Contract()
class Shifter {
    base: number;
    constructor(@Between(0, 10) base: number) {
        this.base = base;
    }
    @Returns(NumberContracts.GreaterThanEqual(0))
    shift(@Between(0, 100) n: number): number {
        return Math.round(n) - 1 + this.base * 0;
    }
    @Returns(NumberContracts.GreaterThanEqual(0))
    async later(@Between(0, 100) n: number): Promise<number> {
        return Math.round(n) - 1;
    }
    static twice(@Between(0, 10) n: number): number {
        return n * 2;
    }
}

describe('onCase on the method fuzzers (DEC-184)', () => {
    it.each([
        ['fuzzMethod', (o: object) => Promise.resolve(fuzzMethod({target: Shifter, method: 'shift', ...o}))],
        ['fuzzMethodAsync', (o: object) => fuzzMethodAsync({target: Shifter, method: 'later', ...o})],
    ] as const)(
        '%s tells every case, its receiver and constructor arguments, how it settled, and its finding',
        async (_n, fuzz) => {
            const {cases, onCase} = collect();
            const result = await fuzz({seed: 7, numRuns: 50, onCase});
            expect(result.passed).toBe(false);
            expect(cases.length).toBeGreaterThan(0);
            for (const c of cases) {
                expect(c.outcome).toBeDefined();
                expect(c.context.isStatic).toBe(false);
                expect(c.context.receiver).toBeInstanceOf(Shifter);
                // adorn built the receiver from generated constructor arguments (DEC-130), which the case carries.
                expect(c.context.constructorArgs).toHaveLength(1);
                expect((c.context.receiver as Shifter).base).toBe(c.context.constructorArgs![0]);
            }
            for (const c of cases.filter(x => x.finding !== undefined && x.outcome?.kind === 'return')) {
                const value = (c.outcome as {value: number}).value;
                expect(c.finding === null).toBe(value >= 0);
            }
            expect(cases.some(c => c.finding && c.finding.type)).toBe(true);
        },
    );

    it('a static method is told with the class as its receiver and no constructor arguments', () => {
        const {cases, onCase} = collect();
        const result = fuzzMethod({target: Shifter, method: 'twice', seed: 3, numRuns: 20, onCase});
        expect(result.passed).toBe(true);
        expect(cases.length).toBeGreaterThanOrEqual(20);
        for (const c of cases) {
            expect(c.context).toEqual({receiver: Shifter, isStatic: true});
            expect(c.outcome).toEqual({kind: 'return', value: (c.args[0] as number) * 2});
        }
    });

    it('a subject factory is the receiver, and no constructor arguments are told', () => {
        const {cases, onCase} = collect();
        fuzzMethod({
            target: Shifter,
            method: 'shift',
            subject: () => new Shifter(1),
            seed: 5,
            numRuns: 10,
            onCase,
        });
        expect(cases.length).toBeGreaterThan(0);
        for (const c of cases) expect(c.context.constructorArgs).toBeUndefined();
    });

    it('fuzzClassAsync passes onCase to every method it fuzzes', async () => {
        const {cases, onCase} = collect();
        await fuzzClassAsync(Shifter, {seed: 9, numRuns: 10, onCase});
        const receivers = new Set(cases.map(c => (c.context.isStatic ? 'static' : 'instance')));
        expect(receivers).toEqual(new Set(['static', 'instance']));
    });

    it('control: without onCase the run is the same', () => {
        const a = fuzzMethod({target: Shifter, method: 'shift', seed: 5, numRuns: 20});
        const b = fuzzMethod({
            target: Shifter,
            method: 'shift',
            seed: 5,
            numRuns: 20,
            onCase: () => undefined,
        });
        expect(JSON.stringify(a.finding)).toBe(JSON.stringify(b.finding));
        expect(a.passed).toBe(b.passed);
    });
});
