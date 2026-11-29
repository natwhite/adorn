/**
 * The signature (DEC-115): a contract's signature is its typed parameter list, and by default enforcement refuses
 * a call that passes more arguments than it declares, in the params band, blaming the caller, with value-free
 * facts (`signature.arity`, `{max}`). A trailing `undefined` is not counted. `extraArgs: 'allow'` opts out. The
 * same rule runs on `contract()`, `contract.checked` and the decorator weave; the verdict vectors pin the shared
 * cases (`test/vectors/verdict.json`, group `signature`), this file the path-specific ones.
 */

/* eslint-disable adorn/justify-opt-out, adorn/contract-spec-shape, adorn/optional-matches-ts, adorn/typed-parameters -- this file pins the DEC-115 signature: the opt-out and arguments past the signature are its subject */
import 'reflect-metadata';
import {
    Contract,
    contract,
    Default,
    Defined,
    GreaterThanEqual,
    NumberContracts as N,
    Optional,
    Requires,
    Returns,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    setObservationSink,
    setViolationPolicy,
    Validate,
} from '../index';
import type {ContractVerdict} from '../index';
import type {ObservationEvent, ViolationFacts} from '../observe';
import {getObservationSink} from '../observe';
import {getParameterInstallFacts} from '../src/Core/ContractRegistry';
import {resetConfiguration} from '../src/Core/Configuration';
import {fuzzMethod} from '../addons/test/oracle';

const sync = <R>(v: ContractVerdict<R> | Promise<ContractVerdict<R>>): ContractVerdict<R> => {
    if (v instanceof Promise) throw new Error('expected a sync verdict');
    return v;
};
const throws = (f: () => unknown): unknown => {
    try {
        f();
    } catch (error) {
        return error;
    }
    return undefined;
};
/** The violation facts a call emits, read from the observation sink. */
function emitted(f: () => unknown): ViolationFacts[] {
    const events: ObservationEvent[] = [];
    const previous = getObservationSink();
    setObservationSink({record: e => events.push(e)});
    try {
        f();
    } catch {
        /* the refusal itself */
    } finally {
        setObservationSink(previous ?? null);
    }
    return events.flatMap(e => (e.kind === 'violation' ? [e.violation] : []));
}

afterEach(() => resetConfiguration());

describe('contract() and contract.checked', () => {
    const add = contract({params: [N.Finite(), N.Finite()]}, function add(a: number, b: number) {
        return a + b;
    });

    it('refuses an argument past params, before the body, naming the counts and never a value', () => {
        let ran = 0;
        const f = contract({params: [N.Finite()]}, (n: number) => (ran++, n));
        const error = throws(() => (f as (...a: unknown[]) => unknown)(1, 'secret')) as Error;
        expect(error.message).toMatch(/takes at most 1 argument but was called with 2 arguments/);
        expect(error.message).not.toMatch(/secret/);
        expect(ran).toBe(0);
        expect(add(1, 2)).toBe(3);
    });

    it('does not count a trailing undefined', () => {
        expect((add as (...a: unknown[]) => unknown)(1, 2, undefined, undefined)).toBe(3);
        expect(throws(() => (add as (...a: unknown[]) => unknown)(1, 2, undefined, 0))).toBeInstanceOf(Error);
    });

    it('reports the refusal in the params band at the first position past the signature, blaming the caller', () => {
        const v = sync(
            contract.checked({params: [N.Finite()]}, (n: number) => n)(...([1, 2] as unknown as [number])),
        );
        expect(v).toMatchObject({
            ok: false,
            band: 'params',
            index: 1,
            facts: {
                constraint: 'signature.arity',
                kind: 'generic',
                params: {max: 1},
                expectation: 'at most 1 argument',
                parameterIndex: 1,
                blame: 'caller',
            },
        });
        const facts = emitted(() =>
            contract(
                {params: [N.Finite()], observe: {}},
                (n: number) => n,
            )(...([1, 2] as unknown as [number])),
        );
        expect(facts).toHaveLength(1);
        expect(facts[0]).toEqual(v.ok === false && v.band !== 'body' ? v.facts : undefined);
    });

    it('a spec without params is a function of no arguments', () => {
        const nullary = contract({returns: N.Finite()}, () => 1);
        expect(nullary()).toBe(1);
        expect(throws(() => (nullary as (...a: unknown[]) => unknown)(1))).toBeInstanceOf(Error);
    });

    it("extraArgs: 'allow' opts out: an extra argument passes through, unchecked", () => {
        const seen: unknown[][] = [];
        const f = contract(
            {params: [N.Finite()], extraArgs: 'allow'},
            (...xs: unknown[]) => (seen.push(xs), 0),
        );
        f(1, 'x', {y: 2});
        expect(seen).toEqual([[1, 'x', {y: 2}]]);
        expect(
            sync(
                contract.checked(
                    {params: [N.Finite()], extraArgs: 'allow'},
                    (n: number) => n,
                )(...([1, 2] as unknown as [number])),
            ).ok,
        ).toBe(true);
    });

    it('a callback handed extra arguments by Array.prototype.map needs the opt-out', () => {
        const double = contract({params: [N.Finite()]}, (n: number) => n * 2);
        expect(throws(() => [1, 2].map(double))).toBeInstanceOf(Error); // map passes (value, index, array)
        expect([1, 2].map(n => double(n))).toEqual([2, 4]);
        const lenient = contract({params: [N.Finite()], extraArgs: 'allow'}, (n: number) => n * 2);
        expect([1, 2].map(lenient)).toEqual([2, 4]);
    });

    it('refuses at declaration a function that declares more parameters than params, and a bad extraArgs', () => {
        expect(() => contract({params: [N.Finite()]}, (a: number, b: number) => a + b)).toThrow(
            /declares 2 parameters but params has 1 slot/,
        );
        expect(() => contract.checked({}, (a: number) => a)).toThrow(/params has 0 slots/);
        // A default or a rest parameter is past Function.length: the declaration is accepted, the call refused.
        expect(() => contract({params: [N.Finite()]}, (a: number, b = 1) => a + b)).not.toThrow();
        expect(() => contract({params: [N.Finite()], extraArgs: 'maybe' as never}, (a: number) => a)).toThrow(
            /extraArgs must be 'refuse' or 'allow'/,
        );
        expect(() => contract({extraArgs: 'allow'}, (a: number, b: number) => a + b)).not.toThrow();
    });

    it("is routed through the violation policy: under 'warn' the call proceeds", () => {
        setViolationPolicy('warn');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const f = contract({params: [N.Finite()]}, (...xs: unknown[]) => xs.length);
            expect((f as (...a: unknown[]) => unknown)(1, 2)).toBe(2);
        } finally {
            warn.mockRestore();
        }
    });
});

describe('the decorator weave', () => {
    beforeAll(() => setContractDiagnosticsEnabled(false));
    afterAll(() => setContractDiagnosticsEnabled(true));
    const call = (o: object, key: string, ...args: unknown[]) =>
        (o as Record<string, (...a: unknown[]) => unknown>)[key](...args);

    it('refuses an argument past the signature, with the same facts as contract()', () => {
        @Contract()
        class Box {
            put(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        const box = new Box();
        expect(box.put(1)).toBe(1);
        expect(call(box, 'put', 1, undefined)).toBe(1);
        const error = throws(() => call(box, 'put', 1, 2)) as Error;
        expect(error.message).toMatch(
            /^Value Error: Box\.put takes at most 1 argument but was called with 2/,
        );
        const [facts] = emitted(() => call(box, 'put', 1, 2));
        expect(facts).toMatchObject({
            constraint: 'signature.arity',
            params: {max: 1},
            parameterIndex: 1,
            blame: 'caller',
        });
    });

    it('the signature is the typed positions (DEC-119), @Optional and @Default ones included', () => {
        @Contract()
        class Api {
            @Requires((a: number, b: number) => a < b)
            range(@Defined() a: number, @Defined() b: number) {
                return b - a;
            }
            // `retries` has a default (past Function.length); @Default marks it optional, @Defined types it.
            fetch(@GreaterThanEqual(0) id: number, @Default(3) @Defined() retries = 3) {
                return [id, retries];
            }
            // `tag` is @Optional.
            @Returns(N.Finite())
            count(@Defined() n: number, @Optional() @Defined() tag?: string) {
                return n + (tag ? 1 : 0);
            }
        }
        const api = new Api();
        expect(api.range(1, 2)).toBe(1);
        expect(api.fetch(1, 5)).toEqual([1, 5]);
        expect(api.count(1, 'x')).toBe(2);
        expect(getParameterInstallFacts(Api.prototype, 'range')).toMatchObject({
            signature: 2,
            extraArgs: 'refuse',
        });
        expect(getParameterInstallFacts(Api.prototype, 'fetch')).toMatchObject({signature: 2});
        expect(getParameterInstallFacts(Api.prototype, 'count')).toMatchObject({signature: 2});
        expect(throws(() => call(api, 'fetch', 1, 5, 6))).toBeInstanceOf(Error);
    });

    it('an untyped default parameter is past the signature: refused, with an install diagnostic naming it', () => {
        const messages: string[] = [];
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink(m => messages.push(m));
        try {
            @Contract()
            class Detector {
                detect(@GreaterThanEqual(0) page: number, timeoutMs = 30_000) {
                    return [page, timeoutMs];
                }
            }
            expect(new Detector().detect(1)).toEqual([1, 30_000]);
            expect(throws(() => new Detector().detect(1, 5_000))).toBeInstanceOf(Error);
            expect(messages.join('\n')).toMatch(
                /Detector\.detect: parameter 'timeoutMs' has no type, so it is past the method's signature/,
            );
        } finally {
            setContractDiagnosticsSink(null);
            setContractDiagnosticsEnabled(false);
        }
    });

    it("@Contract({extraArgs: 'allow'}) and @Validate({extraArgs: 'allow'}) opt out", () => {
        @Contract({extraArgs: 'allow'})
        class Open {
            put(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        expect(call(new Open(), 'put', 1, 'extra')).toBe(1);
        expect(getParameterInstallFacts(Open.prototype, 'put')).toMatchObject({extraArgs: 'allow'});

        class One {
            @Validate({extraArgs: 'allow'})
            open(@GreaterThanEqual(0) n: number) {
                return n;
            }
            @Validate()
            exact(@GreaterThanEqual(0) n: number) {
                return n;
            }
        }
        expect(call(new One(), 'open', 1, 'extra')).toBe(1);
        expect(throws(() => call(new One(), 'exact', 1, 'extra'))).toBeInstanceOf(Error);
        expect(() => Contract({extraArgs: 'sometimes' as never})(class {})).toThrow(/extraArgs/);
    });

    it('an override that declares fewer parameters keeps every position its ancestors constrain', () => {
        @Contract()
        class Base {
            run(@GreaterThanEqual(0) a: number, @GreaterThanEqual(0) b: number) {
                return a + b;
            }
        }
        @Contract()
        class Sub extends Base {
            run(a: number) {
                return a;
            }
        }
        expect(getParameterInstallFacts(Sub.prototype, 'run')).toMatchObject({signature: 2});
        expect(call(new Sub(), 'run', 1, 2)).toBe(1);
        expect(throws(() => call(new Sub(), 'run', 1, 2, 3))).toBeInstanceOf(Error);
    });

    it('a method with no contract is not installed, so nothing is enforced on it', () => {
        @Contract()
        class Plain {
            free(a: number) {
                return a;
            }
        }
        expect(call(new Plain(), 'free', 1, 2, 3)).toBe(1);
        expect(getParameterInstallFacts(Plain.prototype, 'free')).toBeUndefined();
    });

    it('the fuzzer never generates a position past the signature', () => {
        @Contract()
        class Detector {
            detect(@GreaterThanEqual(0) page: number, timeoutMs = 30_000) {
                return page + timeoutMs;
            }
        }
        const result = fuzzMethod({
            target: Detector,
            method: 'detect',
            subject: () => new Detector(),
            numRuns: 50,
        });
        expect(result.coverage).toHaveLength(1);
        expect(result.passed).toBe(true);
    });
});
