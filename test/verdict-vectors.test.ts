/**
 * adorn's verdict and relation vectors (DEC-111), run through all three enforcement paths.
 *
 * `test/vectors/verdict.json` pins the verdict a call gets from a contract: band order, the short circuit before
 * the body on a pre-call failure, blame, `capture`/`old`, and the value-free facts, under first-failure and
 * `evaluate: 'all'`. `test/vectors/relations.json` pins DEC-098's relation semantics (structural `Equal`, `NaN`,
 * incomparable ordering, missing paths). adorn owns both files (`test/vectors/PROVENANCE.md`).
 *
 * Every case runs through:
 *   - `contract.checked`, under first-failure and under `evaluate: 'all'` (every field of the expectation);
 *   - `contract()`, enforcing (first failure: what it throws and the violation event it emits);
 *   - the decorator weave, on a class built from the case (the same reading as `contract()`).
 * Each path must match the file, and the paths must match each other: the facts a verdict carries are the
 * facts each enforcing path emits for the same failure (DEC-091's no-drift test, as data).
 *
 * The `construction` key of verdict.json (DEC-127..129) runs on the constructor paths: constructor parameter
 * decorators with class-level `@Requires`/`@Ensures`, the `@Contract({construction})` spec, and a plain subclass.
 *
 * The `messages` group in verdict.json is current words, not a contract (DEC-039 freezes the registry reads,
 * not message templates). It is checked for shape and its drift is reported, never asserted.
 */

import {readFileSync} from 'fs';
import {join} from 'path';
import {
    contract,
    constraintFromJSON,
    CreateFieldDecorator,
    Ensures,
    getValueDisclosure,
    Optional,
    Requires,
    Returns,
    setContractDiagnosticsEnabled,
    setObservationSink,
    setValueDisclosure,
} from '../index';
import type {ContractSpec, ContractVerdict, SerializedConstraint, VerdictFailure} from '../index';
import {getObservationSink, RETURN_INDEX} from '../observe';
import type {ObservationEvent, ViolationFacts} from '../observe';
import {installContracts} from '../src/Adapters/legacy/ContractInstaller';
import {ParameterDecoratorFactory} from '../src/Adapters/legacy/ParameterDecoratorFactory';
import {resetConfiguration} from '../src/Core/Configuration';

// ---------------------------------------------------------------------------------------------------------------
// The file shapes
// ---------------------------------------------------------------------------------------------------------------

type Json = unknown;
// 'effects' (DEC-139) is a verdict band, but its cases live in 	est/vectors/effects.json (test/effects-vectors.test.ts).
type Band = 'params' | 'requires' | 'effects' | 'returns' | 'invariant' | 'ensures';
type PathName = 'checked' | 'contract' | 'decorator';
const PATHS: ReadonlyArray<PathName> = ['checked', 'contract', 'decorator'];

interface ClauseSpec {
    relation: SerializedConstraint;
    id?: string;
    capture?: 'args';
}
/** A slot (DEC-118): a serialised descriptor, or `{descriptor, optional?}` whose descriptor may be a stack. */
type SlotSpec =
    SerializedConstraint | {descriptor: SerializedConstraint | SerializedConstraint[]; optional?: boolean};
interface CaseSpec {
    params?: SlotSpec[];
    requires?: ClauseSpec[];
    returns?: SerializedConstraint;
    ensures?: ClauseSpec[];
    extraArgs?: 'allow';
}
type Body = {returns?: Json; throws?: true; mutate?: [Array<string | number>, Json]};
interface ExpectedFacts {
    constraint: string;
    params: Json;
    path?: Array<string | number>;
    rejectedBy?: SerializedConstraint;
}
interface ExpectedFailure {
    ok: false;
    band: Band;
    index: number;
    id?: string;
    facts: ExpectedFacts;
    blame: 'caller' | 'callee';
    value?: Json;
}
type Expected = {ok: true; value: Json} | {ok: false; band: 'body'} | ExpectedFailure;
interface VerdictCase {
    id: string;
    why: string;
    spec: CaseSpec;
    args: Json[];
    body: Body;
    expect: {first: Expected; all?: {failures: ExpectedFailure[]; value?: Json}};
    skip?: Partial<Record<PathName, string>>;
}
interface Group<C> {
    name: string;
    why: string;
    cases: C[];
}
interface MessageEntry {
    case: string;
    path: 'checked' | 'decorator';
    text: string;
}
interface VerdictFile {
    format: string;
    version: number;
    owner: string;
    groups: Array<Group<VerdictCase>>;
    messages: {status: string; why: string; cases: MessageEntry[]};
}
interface RelationCase {
    id: string;
    why: string;
    clause: SerializedConstraint;
    bindings: {args: Json[]; result?: Json};
    holds: boolean;
}
interface RelationFile {
    format: string;
    version: number;
    owner: string;
    groups: Array<Group<RelationCase>>;
}

const DEFINED: SerializedConstraint = {kind: 'generic', constraint: 'defined', params: {}};

/** The highest argument index a serialised clause reads (`{ref: ['args', i, ...]}` anywhere in it), or -1. */
function argumentsRead(json: Json): number {
    if (Array.isArray(json)) return Math.max(-1, ...json.map(argumentsRead));
    if (json === null || typeof json !== 'object') return -1;
    const record = json as Record<string, Json>;
    const ref = record.ref;
    const own = Array.isArray(ref) && ref[0] === 'args' && typeof ref[1] === 'number' ? ref[1] : -1;
    return Math.max(own, ...Object.values(record).map(argumentsRead));
}

const read = <T>(name: string): T => JSON.parse(readFileSync(join(__dirname, 'vectors', name), 'utf8')) as T;

// The harness method names four parameters and sets its `length` to the case's arity, so the install-time
// "parameter past the signature" diagnostic (DEC-115) would fire for every case with fewer; it is expected.
beforeAll(() => setContractDiagnosticsEnabled(false));
afterAll(() => setContractDiagnosticsEnabled(true));
const verdictFile = read<VerdictFile>('verdict.json');
const relationFile = read<RelationFile>('relations.json');

// ---------------------------------------------------------------------------------------------------------------
// Decoding: the `$adorn` tags carry the values JSON cannot hold
// ---------------------------------------------------------------------------------------------------------------

function decode(value: Json): unknown {
    if (Array.isArray(value)) return value.map(decode);
    if (value !== null && typeof value === 'object') {
        const record = value as Record<string, Json>;
        if ('$adorn' in record) {
            switch (record.$adorn) {
                case 'NaN':
                    return NaN;
                case 'Infinity':
                    return Infinity;
                case '-Infinity':
                    return -Infinity;
                case '-0':
                    return -0;
                case 'undefined':
                    return undefined;
                case 'date':
                    return new Date(String(record.value));
                default:
                    throw new Error(`unknown $adorn tag ${String(record.$adorn)}`);
            }
        }
        return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, decode(v)]));
    }
    return value;
}

// ---------------------------------------------------------------------------------------------------------------
// A case, built for each path
// ---------------------------------------------------------------------------------------------------------------

const BODY_ERROR = new Error('the vector body threw');

/** The body a case describes as data, recording whether it ran and what it returned. */
function makeBody(body: Body) {
    const trace = {ran: 0, returned: undefined as unknown};
    const fn = (...args: unknown[]): unknown => {
        trace.ran++;
        if (body.throws) throw BODY_ERROR;
        if (body.mutate) {
            const [path, value] = body.mutate;
            let target: any = args;
            for (const segment of path.slice(0, -1)) target = target[segment];
            target[path[path.length - 1]] = decode(value);
        }
        trace.returned = decode(body.returns);
        return trace.returned;
    };
    return {fn, trace};
}

const captureOf = (capture: ClauseSpec['capture']) => {
    if (capture === undefined) return undefined;
    if (capture === 'args') return (...args: unknown[]) => args;
    throw new Error(`unknown capture ${String(capture)}`);
};

/** A slot read as its stack and optionality. */
function slotOf(slot: SlotSpec): {stack: SerializedConstraint[]; optional: boolean} {
    if ('descriptor' in slot) {
        const stack = Array.isArray(slot.descriptor) ? slot.descriptor : [slot.descriptor];
        return {stack, optional: slot.optional === true};
    }
    return {stack: [slot], optional: false};
}

/** The case's spec, rehydrated with `constraintFromJSON`, in `contract()`'s shape. */
function functionalSpec(spec: CaseSpec): ContractSpec {
    return {
        ...(spec.params
            ? {
                  params: spec.params.map(p => {
                      if (!('descriptor' in p)) return constraintFromJSON(p);
                      const {stack, optional} = slotOf(p);
                      return {descriptor: stack.map(s => constraintFromJSON(s)), optional};
                  }),
              }
            : {}),
        ...(spec.requires
            ? {
                  requires: spec.requires.map(r => ({
                      relation: constraintFromJSON(r.relation),
                      ...(r.id !== undefined ? {id: r.id} : {}),
                  })),
              }
            : {}),
        ...(spec.returns ? {returns: constraintFromJSON(spec.returns)} : {}),
        ...(spec.ensures
            ? {
                  ensures: spec.ensures.map(e => {
                      const capture = captureOf(e.capture);
                      return {
                          relation: constraintFromJSON(e.relation),
                          ...(e.id !== undefined ? {id: e.id} : {}),
                          ...(capture ? {capture} : {}),
                      };
                  }),
              }
            : {}),
        ...(spec.extraArgs ? {extraArgs: spec.extraArgs} : {}),
    };
}

/**
 * The case as a decorated class: one parameter constraint per `params` slot, `@Requires`/`@Ensures` per clause,
 * `@Returns`, then `@Contract()`. Method decorators are applied in reverse, as `__decorate` applies a stack, so
 * the registry holds them in declaration order. `run` declares exactly one parameter per `params` slot (its
 * `length` is set to that count), so its signature is the spec's (DEC-115) and no decorated position is read as
 * optional (a position past `Function.length` is skip-if-undefined).
 */
function decoratedRun(spec: CaseSpec, body: (...args: unknown[]) => unknown) {
    const arity = spec.params?.length ?? 0;
    if (arity > 4) throw new Error('the decorator harness names four parameters');
    class Subject {
        run(a?: unknown, b?: unknown, c?: unknown, d?: unknown): unknown {
            // eslint-disable-next-line prefer-rest-params
            return body(...Array.prototype.slice.call(arguments));
        }
    }
    const proto = Subject.prototype;
    Object.defineProperty(proto.run, 'length', {value: arity, configurable: true});
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'run')!;
    (spec.params ?? []).forEach((p, i) => {
        const {stack, optional} = slotOf(p);
        for (const s of stack) {
            ParameterDecoratorFactory.CreateConstraintDecorator(constraintFromJSON(s))(proto, 'run', i);
        }
        if (optional) Optional()(proto, 'run', i);
    });
    for (const e of [...(spec.ensures ?? [])].reverse()) {
        const capture = captureOf(e.capture);
        Ensures({
            relation: constraintFromJSON(e.relation),
            ...(e.id !== undefined ? {id: e.id} : {}),
            ...(capture ? {capture} : {}),
        })(proto, 'run', descriptor);
    }
    if (spec.returns) Returns(constraintFromJSON(spec.returns))(proto, 'run', descriptor);
    for (const r of [...(spec.requires ?? [])].reverse()) {
        // @Requires takes no id (DEC-091: ids ride contract()'s spec); the id is not observable here anyway.
        Requires({relation: constraintFromJSON(r.relation)})(proto, 'run', descriptor);
    }
    installContracts(Subject, spec.extraArgs ? {extraArgs: spec.extraArgs} : undefined);
    const subject = new Subject();
    return (...args: unknown[]) => (subject.run as (...a: unknown[]) => unknown)(...args);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading each path back into the file's shape
// ---------------------------------------------------------------------------------------------------------------

/** What every path can say about a call, in the file's terms. */
interface Observed {
    verdict: Expected;
    /** The full facts, for the cross-path comparison. */
    facts?: ViolationFacts;
    message?: string;
}

const pinnedFacts = (facts: ViolationFacts): ExpectedFacts => ({
    constraint: facts.constraint,
    params: facts.params,
    ...(facts.path !== undefined ? {path: [...facts.path]} : {}),
    ...(facts.rejectedBy !== undefined ? {rejectedBy: facts.rejectedBy} : {}),
});

const failureShape = (f: VerdictFailure): ExpectedFailure => ({
    ok: false,
    band: f.band,
    index: f.index,
    ...(f.id !== undefined ? {id: f.id} : {}),
    facts: pinnedFacts(f.facts),
    blame: f.facts.blame,
});

function checkedShape(v: ContractVerdict): Expected & {failures?: ExpectedFailure[]} {
    if (v.ok) return {ok: true, value: v.value};
    if (v.band === 'body') {
        expect(v.error).toBe(BODY_ERROR);
        return {ok: false, band: 'body'};
    }
    return {
        ...failureShape(v),
        ...('value' in v ? {value: v.value} : {}),
        ...(v.failures ? {failures: v.failures.map(failureShape)} : {}),
    };
}

function runChecked(
    c: VerdictCase,
    evaluate: 'first' | 'all',
): Observed & {shape: ReturnType<typeof checkedShape>} {
    const {fn} = makeBody(c.body);
    const out = contract.checked(functionalSpec(c.spec), fn, {evaluate})(...c.args.map(decode)) as
        ContractVerdict | Promise<ContractVerdict>;
    if (out instanceof Promise) throw new Error('a sync body gave a promise of a verdict');
    const shape = checkedShape(out);
    const {failures, ...verdict} = shape;
    void failures;
    return {
        shape,
        verdict: verdict as Expected,
        ...(!out.ok && out.band !== 'body' ? {facts: out.facts, message: out.message} : {}),
    };
}

/** A clause slot of the spec, and its serialised identity, for reading a band and index back from facts. */
function slots(
    spec: CaseSpec,
): Array<{band: Band; index: number; id?: string; identity: SerializedConstraint}> {
    return [
        ...(spec.params ?? []).flatMap((p, index) =>
            slotOf(p).stack.map(identity => ({band: 'params' as const, index, identity})),
        ),
        ...(spec.requires ?? []).map((r, index) => ({
            band: 'requires' as const,
            index,
            identity: r.relation,
        })),
        ...(spec.returns ? [{band: 'returns' as const, index: RETURN_INDEX, identity: spec.returns}] : []),
        ...(spec.ensures ?? []).map((e, index) => ({band: 'ensures' as const, index, identity: e.relation})),
        // The signature (DEC-115): the check of the first position past `params`.
        ...(spec.extraArgs === 'allow'
            ? []
            : [
                  {
                      band: 'params' as const,
                      index: spec.params?.length ?? 0,
                      identity: {
                          kind: 'generic' as const,
                          constraint: 'signature.arity',
                          params: {max: spec.params?.length ?? 0},
                      },
                  },
              ]),
    ];
}

const sameIdentity = (a: {constraint: string; params: unknown}, b: {constraint: string; params: unknown}) =>
    a.constraint === b.constraint && JSON.stringify(a.params) === JSON.stringify(b.params);

/**
 * An enforcing path's first failure, read back as a verdict: the emitted facts give the rule and blame, the
 * clause whose identity matches gives the band and index (a params slot also matches `parameterIndex`), and
 * whether the body ran gives the value. A case whose facts match two slots is refused as ambiguous.
 */
function enforcedShape(
    c: VerdictCase,
    call: () => unknown,
    trace: {ran: number; returned: unknown},
): Observed {
    const events: ObservationEvent[] = [];
    const previous = getObservationSink();
    setObservationSink({record: e => events.push(e)});
    let outcome: {threw: false; value: unknown} | {threw: true; error: unknown};
    try {
        outcome = {threw: false, value: call()};
    } catch (error) {
        outcome = {threw: true, error};
    } finally {
        setObservationSink(previous ?? null);
    }
    const violations = events.flatMap(e => (e.kind === 'violation' ? [e.violation] : []));
    if (!outcome.threw) {
        expect(violations).toEqual([]);
        return {verdict: {ok: true, value: outcome.value}};
    }
    if (outcome.error === BODY_ERROR) {
        expect(violations).toEqual([]);
        return {verdict: {ok: false, band: 'body'}};
    }
    expect(violations).toHaveLength(1);
    const facts = violations[0];
    const matches = slots(c.spec).filter(
        s =>
            sameIdentity(s.identity, facts) &&
            (facts.blame === 'caller'
                ? s.band === 'params' || s.band === 'requires'
                : s.band === 'returns' || s.band === 'ensures') &&
            (s.band !== 'params' || facts.parameterIndex === s.index),
    );
    if (matches.length !== 1) {
        throw new Error(
            `case ${c.id}: the emitted facts match ${matches.length} clauses; make the case unambiguous`,
        );
    }
    return {
        verdict: {
            ok: false,
            band: matches[0].band,
            index: matches[0].index,
            facts: pinnedFacts(facts),
            blame: facts.blame,
            ...(trace.ran > 0 ? {value: trace.returned} : {}),
        },
        facts,
        message: (outcome.error as Error).message,
    };
}

function runContract(c: VerdictCase): Observed {
    const {fn, trace} = makeBody(c.body);
    const enforced = contract({...functionalSpec(c.spec), observe: {}}, fn);
    return enforcedShape(c, () => enforced(...c.args.map(decode)), trace);
}

function runDecorator(c: VerdictCase): Observed {
    const {fn, trace} = makeBody(c.body);
    const run = decoratedRun(c.spec, fn);
    return enforcedShape(c, () => run(...c.args.map(decode)), trace);
}

// ---------------------------------------------------------------------------------------------------------------
// Expectations, decoded
// ---------------------------------------------------------------------------------------------------------------

function decodedExpected(e: Expected): Expected {
    if ('value' in e) return {...e, value: decode(e.value)} as Expected;
    return e;
}

/** `ids` are not observable on the enforcing paths: they appear only on a verdict. */
const withoutId = (e: Expected): Expected => {
    if (e.ok || e.band === 'body') return e;
    const {id, ...rest} = e;
    void id;
    return rest;
};

function expectedAll(c: VerdictCase): Expected & {failures?: ExpectedFailure[]} {
    const first = decodedExpected(c.expect.first);
    if (!c.expect.all) {
        if (first.ok || first.band === 'body') return first;
        const {value, ...failure} = first;
        void value;
        return {...first, failures: [failure as ExpectedFailure]};
    }
    const {failures, value} = c.expect.all;
    return {
        ...failures[0],
        ...(value !== undefined ? {value: decode(value)} : {}),
        failures,
    };
}

/** The value a verdict carries is present exactly when the body ran; compare presence, then content. */
function expectSameVerdict(actual: Expected, expected: Expected, where: string): void {
    expect({where, hasValue: 'value' in actual}).toEqual({where, hasValue: 'value' in expected});
    expect({where, verdict: actual}).toEqual({where, verdict: expected});
}

/**
 * Facts every path must report identically for the same failure. `trust` (contract() has no trust levels and
 * reports `guard`; the weave reports the method's), `parameterName` and `parameterType` (each path names
 * parameters its own way) are left out; everything else is compared.
 */
const comparableFacts = (facts: ViolationFacts) => {
    const {trust, parameterName, parameterType, ...rest} = facts;
    void trust;
    void parameterName;
    void parameterType;
    return rest;
};

// ---------------------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------------------

const tally = {
    cases: {verdict: 0, relations: 0},
    runs: {checked: 0, contract: 0, decorator: 0} as Record<PathName, number>,
    skipped: [] as string[],
    idsNotObservable: 0,
    messagesChanged: [] as string[],
};

function runAllPaths(c: VerdictCase): Partial<Record<PathName, Observed>> {
    const first = decodedExpected(c.expect.first);
    const seen: Partial<Record<PathName, Observed>> = {};
    for (const path of PATHS) {
        const reason = c.skip?.[path];
        if (reason) {
            expect(typeof reason).toBe('string');
            tally.skipped.push(`${path}: ${c.id} (${reason})`);
            continue;
        }
        tally.runs[path]++;
        if (path === 'checked') {
            const once = runChecked(c, 'first');
            expectSameVerdict(once.verdict, first, `${c.id} checked first`);
            const all = runChecked(c, 'all');
            expect({where: `${c.id} checked all`, verdict: all.shape}).toEqual({
                where: `${c.id} checked all`,
                verdict: expectedAll(c),
            });
            if (all.shape.failures) {
                // failures[0] is the top-level failure, and agrees with first-failure on band order
                const {value, failures, ...top} = all.shape as ExpectedFailure & {
                    failures: ExpectedFailure[];
                };
                void value;
                expect(failures[0]).toEqual(top);
            }
            if (once.facts) {
                // Facts are value-free whatever the disclosure (DEC-035): opting in to values in messages
                // must not change them. The one exception is a caller-supplied key on the path (DEC-121): it is
                // `[REDACTED]` by default and disclosed under 'all', so those segments are compared masked.
                const previous = getValueDisclosure();
                setValueDisclosure('all');
                try {
                    const where = `${c.id} checked facts under disclosure`;
                    const disclosed = runChecked(c, 'first').facts;
                    const masked =
                        disclosed?.path && once.facts.path
                            ? {
                                  ...disclosed,
                                  path: disclosed.path.map((segment, i) =>
                                      once.facts?.path?.[i] === '[REDACTED]' ? '[REDACTED]' : segment,
                                  ),
                              }
                            : disclosed;
                    expect({where, facts: masked}).toEqual({where, facts: once.facts});
                } finally {
                    setValueDisclosure(previous);
                }
            }
            seen.checked = once;
        } else {
            const observed = path === 'contract' ? runContract(c) : runDecorator(c);
            if (!first.ok && first.band !== 'body' && first.id !== undefined) tally.idsNotObservable++;
            expectSameVerdict(observed.verdict, withoutId(first), `${c.id} ${path}`);
            seen[path] = observed;
        }
    }
    // The paths agree with each other on every comparable fact, not only on the pinned ones.
    const reference = seen.checked?.facts;
    if (reference) {
        for (const path of ['contract', 'decorator'] as const) {
            const other = seen[path]?.facts;
            if (other) {
                expect({where: `${c.id} ${path} facts`, facts: comparableFacts(other)}).toEqual({
                    where: `${c.id} ${path} facts`,
                    facts: comparableFacts(reference),
                });
            }
        }
        // contract() throws the verdict's message: the two share their failure builders.
        if (seen.contract) expect(seen.contract.message).toBe(seen.checked?.message);
    }
    return seen;
}

describe('the vector files', () => {
    it('name their format, version and owner', () => {
        // Version 2 (DEC-118): a slot is a descriptor or {descriptor, optional}; a version-1 reader accepts null.
        expect(verdictFile).toMatchObject({format: 'adorn.verdict-vectors', version: 2, owner: 'adorn'});
        expect(relationFile).toMatchObject({format: 'adorn.relation-vectors', version: 1, owner: 'adorn'});
    });

    it('have unique case ids', () => {
        const ids = [
            ...verdictFile.groups.flatMap(g => g.cases.map(c => c.id)),
            ...relationFile.groups.flatMap(g => g.cases.map(c => c.id)),
        ];
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('verdict vectors, on every enforcement path', () => {
    beforeEach(() => resetConfiguration());

    for (const group of verdictFile.groups) {
        describe(group.name, () => {
            for (const c of group.cases) {
                it(c.id, () => {
                    tally.cases.verdict++;
                    runAllPaths(c);
                });
            }
        });
    }
});

describe('relation vectors, as a clause on every enforcement path', () => {
    beforeEach(() => resetConfiguration());

    for (const group of relationFile.groups) {
        describe(group.name, () => {
            for (const r of group.cases) {
                it(r.id, () => {
                    tally.cases.relations++;
                    // The descriptor on its own, against the decoded bindings.
                    const bindings = decode(r.bindings);
                    expect(constraintFromJSON(r.clause).predicate(bindings)).toBe(r.holds);

                    // The same clause as a precondition (or a postcondition, when the bindings have a result).
                    const post = 'result' in r.bindings;
                    const band: Band = post ? 'ensures' : 'requires';
                    const c: VerdictCase = {
                        id: r.id,
                        why: r.why,
                        // One parameter per bound argument and per argument the clause reads, the signature the
                        // bindings call (DEC-115; a clause may not read past it, DEC-118): any value, `undefined`
                        // included (a binding may hold one, or be missing), so an optional Defined() slot.
                        spec: {
                            params: Array.from(
                                {length: Math.max(r.bindings.args.length, argumentsRead(r.clause) + 1)},
                                () => ({descriptor: DEFINED, optional: true}),
                            ),
                            [band]: [{relation: r.clause}],
                        },
                        args: r.bindings.args,
                        body: {returns: post ? r.bindings.result : 0},
                        expect: {
                            first: r.holds
                                ? {ok: true, value: post ? r.bindings.result : 0}
                                : {
                                      ok: false,
                                      band,
                                      index: 0,
                                      facts: {constraint: r.clause.constraint, params: r.clause.params},
                                      blame: post ? 'callee' : 'caller',
                                      ...(post ? {value: r.bindings.result} : {}),
                                  },
                        },
                    };
                    runAllPaths(c);
                });
            }
        });
    }
});

// ---------------------------------------------------------------------------------------------------------------
// Construction (DEC-127..129): the `construction` key of verdict.json, on the constructor paths
// ---------------------------------------------------------------------------------------------------------------

type ConstructionPath = 'decorator' | 'spec' | 'subclass';
type FieldSpec = SerializedConstraint | {descriptor: SerializedConstraint; optional?: boolean};
interface ConstructionCase {
    id: string;
    why: string;
    spec: {params?: SlotSpec[]; requires?: ClauseSpec[]; ensures?: ClauseSpec[]; extraArgs?: 'allow'};
    fields: Record<string, FieldSpec>;
    args: Json[];
    body: {assign?: Array<[string, Json]>; throws?: true};
    /** The verdict on the plain-subclass path, where it differs from `expect` (DEC-137). */
    expectPlainSubclass?: ConstructionCase['expect'];
    expect:
        | {ok: true; value: Json}
        | {ok: false; band: 'body'}
        | {
              ok: false;
              band: Band;
              index?: number;
              field?: string;
              facts: ExpectedFacts;
              blame: 'caller' | 'callee';
          };
}
const construction = (verdictFile as unknown as {construction: {groups: Array<Group<ConstructionCase>>}})
    .construction;

/** A class built from a construction case, on one constructor path. */
function constructionClass(c: ConstructionCase, path: ConstructionPath): new (...args: unknown[]) => object {
    const body = c.body;
    class Built {
        constructor() {
            if (body.throws) throw BODY_ERROR;
            for (const [field, value] of body.assign ?? []) {
                const v =
                    value && typeof value === 'object' && 'arg' in (value as object)
                        ? // eslint-disable-next-line prefer-rest-params
                          arguments[(value as {arg: number}).arg]
                        : decode(value);
                (this as Record<string, unknown>)[field] = v;
            }
        }
    }
    Object.defineProperty(Built, 'length', {value: c.spec.params?.length ?? 0, configurable: true});
    for (const [field, spec] of Object.entries(c.fields)) {
        const {descriptor, optional} =
            'descriptor' in spec ? spec : {descriptor: spec as SerializedConstraint, optional: false};
        CreateFieldDecorator(constraintFromJSON(descriptor))(Built.prototype, field);
        if (optional) Optional()(Built.prototype, field);
    }
    const options = c.spec.extraArgs ? {extraArgs: c.spec.extraArgs} : {};
    if (path === 'spec') {
        const spec = functionalSpec({
            params: c.spec.params,
            requires: c.spec.requires,
            ensures: c.spec.ensures,
        });
        const hasContract = !!(c.spec.params?.length || c.spec.requires?.length || c.spec.ensures?.length);
        return installContracts(Built, hasContract ? {...options, construction: spec} : options) as never;
    }
    (c.spec.params ?? []).forEach((p, i) => {
        const {stack, optional} = slotOf(p);
        for (const s of stack)
            ParameterDecoratorFactory.CreateConstraintDecorator(constraintFromJSON(s))(Built, undefined, i);
        if (optional) Optional()(Built, undefined, i);
    });
    for (const e of [...(c.spec.ensures ?? [])].reverse())
        (Ensures({relation: constraintFromJSON(e.relation)}) as ClassDecorator)(Built);
    for (const r of [...(c.spec.requires ?? [])].reverse())
        (Requires({relation: constraintFromJSON(r.relation)}) as ClassDecorator)(Built);
    const Wrapped = installContracts(Built, options) as unknown as new (...args: unknown[]) => object;
    if (path === 'decorator') return Wrapped;
    return class Sub extends Wrapped {};
}

/** Construct the case on one path and read the verdict back from what was thrown and emitted. */
function construct(c: ConstructionCase, path: ConstructionPath): ConstructionCase['expect'] {
    const C = constructionClass(c, path);
    const events: ObservationEvent[] = [];
    const previous = getObservationSink();
    setObservationSink({record: e => events.push(e)});
    let outcome: {threw: false; value: object} | {threw: true; error: unknown};
    try {
        outcome = {threw: false, value: new C(...c.args.map(decode))};
    } catch (error) {
        outcome = {threw: true, error};
    } finally {
        setObservationSink(previous ?? null);
    }
    const violations = events.flatMap(e => (e.kind === 'violation' ? [e.violation] : []));
    if (!outcome.threw) {
        expect(violations).toEqual([]);
        return {ok: true, value: JSON.parse(JSON.stringify(outcome.value))};
    }
    if (outcome.error === BODY_ERROR) return {ok: false, band: 'body'};
    expect(violations).toHaveLength(1);
    const facts = violations[0];
    const blame = facts.blame;
    const pinned = pinnedFacts(facts);
    if (facts.field !== undefined)
        return {ok: false, band: 'invariant', field: facts.field, facts: pinned, blame};
    if (blame === 'callee') {
        const index = (c.spec.ensures ?? []).findIndex(e => sameIdentity(e.relation, facts));
        return {ok: false, band: 'ensures', index, facts: pinned, blame};
    }
    if (facts.parameterIndex >= 0)
        return {ok: false, band: 'params', index: facts.parameterIndex, facts: pinned, blame};
    const index = (c.spec.requires ?? []).findIndex(r => sameIdentity(r.relation, facts));
    return {ok: false, band: 'requires', index, facts: pinned, blame};
}

describe('construction vectors (DEC-127..129), on every constructor path', () => {
    beforeEach(() => resetConfiguration());

    it('are present', () => {
        expect(construction.groups.flatMap(g => g.cases).length).toBeGreaterThan(10);
    });

    for (const group of construction.groups) {
        describe(group.name, () => {
            for (const c of group.cases) {
                for (const path of ['decorator', 'spec', 'subclass'] as const) {
                    it(`${c.id} (${path})`, () => {
                        // A plain subclass's verdict differs where the case says so (DEC-137).
                        const stated = (path === 'subclass' && c.expectPlainSubclass) || c.expect;
                        const expected = stated.ok ? {...stated, value: decode(stated.value)} : stated;
                        expect({where: `${c.id} ${path}`, verdict: construct(c, path)}).toEqual({
                            where: `${c.id} ${path}`,
                            verdict: expected,
                        });
                    });
                }
            }
        });
    }
});

describe('messages: current words, not a contract', () => {
    beforeEach(() => resetConfiguration());

    it('is marked as unpinned and refers to real cases', () => {
        expect(verdictFile.messages.status).toBe('current words, not a contract');
        const byId = new Map(verdictFile.groups.flatMap(g => g.cases.map(c => [c.id, c] as const)));
        for (const entry of verdictFile.messages.cases) {
            const c = byId.get(entry.case);
            expect({entry: entry.case, known: !!c}).toEqual({entry: entry.case, known: true});
            expect(typeof entry.text).toBe('string');
            // Reported, never asserted: the words may change in any release.
            const now = entry.path === 'checked' ? runChecked(c!, 'first').message : runDecorator(c!).message;
            if (now !== entry.text) tally.messagesChanged.push(`${entry.case} (${entry.path})`);
        }
    });
});

afterAll(() => {
    const lines = [
        `verdict vectors: ${tally.cases.verdict} verdict cases, ${tally.cases.relations} relation cases`,
        `runs per path: checked ${tally.runs.checked}, contract ${tally.runs.contract}, decorator ${tally.runs.decorator}`,
        `skipped: ${tally.skipped.length}${tally.skipped.length ? ` (${tally.skipped.join('; ')})` : ''}`,
        `failures whose id is not observable on an enforcing path: ${tally.idsNotObservable}`,
        `message texts that differ from the file's current words: ${tally.messagesChanged.length}` +
            (tally.messagesChanged.length ? ` (${tally.messagesChanged.join(', ')})` : ''),
    ];
    console.log(lines.join('\n'));
});
