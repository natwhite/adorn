/**
 * A method snapshot states what was installed, and the diff's proofs hold for what each version enforces
 * (DEC-120): a capturing clause is never proved by its words; an override that was never installed enforces
 * nothing; a clause recorded after installation is refused at declaration; the snapshot records trust, so a
 * change that enforces more in production is not `compatible`; reading a snapshot runs no getter.
 */

import 'reflect-metadata';
import {
    contract,
    Contract,
    Defined,
    defineConstraint,
    Ensures,
    GreaterThan,
    NumberContracts as N,
    Optional,
    RelationContracts as R,
    Requires,
    Returns,
    setContractDiagnosticsEnabled,
    setEnforcementMode,
    Validate,
    ValueContracts,
} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';
import {getParameterInstallFacts, recordPrecondition} from '../src/Core/ContractRegistry';

const ok = (f: () => unknown): boolean => {
    try {
        f();
        return true;
    } catch {
        return false;
    }
};
const call = (o: object, key: string, ...args: unknown[]) =>
    (o as Record<string, (...a: unknown[]) => unknown>)[key](...args);
const stored = <T>(v: T): T => JSON.parse(JSON.stringify(v));

beforeAll(() => setContractDiagnosticsEnabled(false));
afterAll(() => setContractDiagnosticsEnabled(true));

describe('a capturing clause is never proved by its words (DEC-120, FINAL-REVIEW-A F1)', () => {
    // A consumer relation that reads `old` through its own predicate: the same words, a different capture.
    const ResultIsOld = defineConstraint<Record<string, never>>({
        constraint: 'test.resultIsOld',
        kind: 'generic',
        derive: () => (b: unknown) => (b as {result: unknown}).result === (b as {old: unknown}).old,
        describe: () => 'the result is the captured value',
    })({});

    it('on contract(): live and stored', () => {
        const before = contract(
            {
                params: [ValueContracts.Defined()],
                ensures: [{relation: ResultIsOld, capture: (a: {x: number}) => a.x}],
            },
            (a: {x: number; y: number}) => a.x,
        );
        const after = contract(
            {
                params: [ValueContracts.Defined()],
                ensures: [{relation: ResultIsOld, capture: (a: {y: number}) => a.y}],
            },
            (a: {x: number; y: number}) => a.y,
        );
        // The old guarantee (result === arg.x) does not hold for the new version.
        expect(after({x: 1, y: 2})).not.toBe(1);
        expect(contractDiff(before, after).verdict).not.toBe('compatible');
        const json = contractDiff(stored(contractSnapshot(before)), stored(contractSnapshot(after)));
        expect(json.verdict).not.toBe('compatible');
    });

    it('on decorated methods', () => {
        const make = (pick: (a: {x: number; y: number}) => number) => {
            @Contract()
            class Svc {
                @Ensures({relation: ResultIsOld, capture: pick})
                run(@Defined() a: {x: number; y: number}) {
                    return a.y;
                }
            }
            return Svc;
        };
        const Old = make(a => a.x);
        const New = make(a => a.y);
        const d = contractDiff(
            contractSnapshot(Old.prototype, 'run'),
            contractSnapshot(New.prototype, 'run'),
        );
        expect(d.verdict).not.toBe('compatible');
    });
});

describe('an override that was never installed enforces nothing (DEC-120, F2a)', () => {
    it('its snapshot does not borrow an ancestor’s install facts, and the diff is not compatible', () => {
        @Contract()
        class Base {
            m(@Optional() @GreaterThan(0) a?: number) {
                return a;
            }
        }
        class Sub extends Base {
            m(a?: number) {
                return a;
            }
        }
        @Contract()
        class Base2 {
            m(@Optional() @GreaterThan(0) a?: number) {
                return a;
            }
        }
        @Contract()
        class Sub2 extends Base2 {
            m(a?: number) {
                return a;
            }
        }
        // Sub's override shadows Base's wrapper and was never installed: it accepts anything.
        expect(ok(() => call(new Sub(), 'm', -1, 9))).toBe(true);
        expect(ok(() => call(new Sub2(), 'm', -1))).toBe(false);
        expect(contractSnapshot(Sub.prototype, 'm')).toMatchObject({extraArgs: 'unknown'});
        const d = contractDiff(contractSnapshot(Sub.prototype, 'm'), contractSnapshot(Sub2.prototype, 'm'));
        expect(d.verdict).toBe('breaking');
        const witness = d.positions.find(p => p.verdict === 'breaking')!.witness!.args!;
        expect(ok(() => call(new Sub(), 'm', ...witness))).toBe(true);
        expect(ok(() => call(new Sub2(), 'm', ...witness))).toBe(false);

        // Against a new version that lets extra arguments through, only the parameter says it: the uninstalled
        // old version accepted `-1`, which the new one refuses. Read as its declared contract, it diffed compatible.
        // adorn-allow: a new version that lets extra arguments through is the case under test
        @Contract({extraArgs: 'allow'})
        class Base3 {
            m(@Optional() @GreaterThan(0) a?: number) {
                return a;
            }
        }
        const open = contractDiff(
            contractSnapshot(Sub.prototype, 'm'),
            contractSnapshot(Base3.prototype, 'm'),
        );
        expect(open.verdict).toBe('breaking');
        const p = open.positions.find(x => x.position === 'params[0]')!;
        expect(ok(() => call(new Sub(), 'm', ...p.witness!.args!))).toBe(true);
        expect(ok(() => call(new Base3(), 'm', ...p.witness!.args!))).toBe(false);
    });
});

describe('what was installed, not what the registry holds later (DEC-120, F2b)', () => {
    it('a clause written above @Validate() is refused when it records, installed or not', () => {
        const rel = R.GreaterThan(R.Arg(0), 5);
        expect(() => {
            class Svc {
                // eslint-disable-next-line adorn/clause-below-validate -- pins the refusal of a clause recorded after the install
                @Requires(rel)
                @Validate()
                m(@GreaterThan(0) a: number) {
                    return a;
                }
            }
            return Svc;
        }).toThrow(/a precondition \(@Requires\) was recorded for Svc\.m after its contract was installed/);
        expect(() => {
            class Svc {
                // eslint-disable-next-line adorn/clause-below-validate -- pins the refusal of a clause recorded after the install
                @Returns(N.Finite())
                @Validate()
                m() {
                    return 1;
                }
            }
            return Svc;
        }).toThrow(
            // Nothing was installed (a nullary method with no other clause): sealed, so the message says when.
            /a return constraint \(@Returns\) was recorded for Svc\.m after @Validate\(\) ran,/,
        );
        // Below @Validate() it is enforced.
        class Below {
            @Validate()
            @Requires(rel)
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        expect(ok(() => new Below().m(1))).toBe(false);
    });

    it('an install that throws records no install facts (FINAL2-A F2)', () => {
        class Locked {
            // eslint-disable-next-line adorn/installer-present -- pins that an uninstalled method records no install facts
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        Object.defineProperty(Locked.prototype, 'm', {configurable: false});
        expect(() => Contract()(Locked)).toThrow(/non-configurable/);
        // Nothing was installed, so nothing may claim it was: the snapshot reads the method as never installed.
        expect(getParameterInstallFacts(Locked.prototype, 'm')).toBeUndefined();
        expect(contractSnapshot(Locked.prototype, 'm')).toMatchObject({extraArgs: 'unknown'});
    });

    it('a clause recorded on a subclass that inherits an installed method is not in its snapshot', () => {
        @Contract()
        class Base {
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        class Sub extends Base {}
        recordPrecondition(Sub.prototype, 'm', {
            relation: R.GreaterThan(R.Arg(0), 5),
            predicate: () => false,
        });
        // A call reaches Base's wrapper, which never read Sub's clause.
        expect(ok(() => new Sub().m(1))).toBe(true);
        expect(contractSnapshot(Sub.prototype, 'm').requires).toEqual([]);
    });
});

describe('the snapshot records trust (DEC-120, F3)', () => {
    afterEach(() => setEnforcementMode('auto'));

    it("'assert' to 'guard' is breaking: production refused nothing before", () => {
        @Contract({trust: 'assert'})
        class Before {
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        @Contract()
        class After {
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        expect(contractSnapshot(Before.prototype, 'm').trust).toEqual({input: 'assert', output: 'assert'});
        expect(contractSnapshot(After.prototype, 'm').trust).toEqual({input: 'guard', output: 'assert'});
        const d = contractDiff(
            contractSnapshot(Before.prototype, 'm'),
            contractSnapshot(After.prototype, 'm'),
        );
        expect(d.verdict).toBe('breaking');
        const p = d.positions.find(x => x.position === 'trust.input')!;
        expect(p).toMatchObject({band: 'trust', verdict: 'breaking', direction: 'narrowed-input'});
        setEnforcementMode('production');
        expect(ok(() => call(new Before(), 'm', ...p.witness!.args!))).toBe(true);
        expect(ok(() => call(new After(), 'm', ...p.witness!.args!))).toBe(false);
        // The reverse, and a stored snapshot, read the same way.
        setEnforcementMode('auto');
        expect(
            contractDiff(contractSnapshot(After.prototype, 'm'), contractSnapshot(Before.prototype, 'm'))
                .verdict,
        ).toBe('compatible');
        expect(
            contractDiff(
                stored(contractSnapshot(Before.prototype, 'm')),
                contractSnapshot(After.prototype, 'm'),
            ).verdict,
        ).toBe('breaking');
    });

    it("an output check moving from contract() (always enforced) to a method ('assert') is not compatible", () => {
        const before = contract(
            {params: [N.Finite()], returns: N.GreaterThan(0)},
            (a: number) => Math.abs(a) + 1,
        );
        @Contract()
        class After {
            @Returns(N.GreaterThan(0))
            m(@Defined() a: number) {
                return Math.abs(a) + 1;
            }
        }
        const d = contractDiff(before, contractSnapshot(After.prototype, 'm'));
        expect(d.positions.find(p => p.position === 'trust.output')?.verdict).toBe('breaking');
    });

    it('a malformed stored trust is refused', () => {
        @Contract()
        class Svc {
            m(@GreaterThan(0) a: number) {
                return a;
            }
        }
        const bad = {
            ...stored(contractSnapshot(Svc.prototype, 'm')),
            trust: {input: 'sometimes', output: 'assert'},
        };
        expect(() => contractSnapshot(bad)).toThrow(/trust/);
    });
});

describe('reading a snapshot runs no getter (DEC-120, F5)', () => {
    it('reads the property descriptor', () => {
        let reads = 0;
        class Svc {
            get m() {
                reads++;
                return () => 1;
            }
        }
        expect(() => contractSnapshot(Svc.prototype, 'm')).toThrow(/not a method with a recorded contract/);
        expect(reads).toBe(0);
    });
});
