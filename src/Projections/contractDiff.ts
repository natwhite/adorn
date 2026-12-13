/**
 * The contract diff (DEC-113): is a change to a contract breaking? It compares two versions of a function or
 * method contract (or of one descriptor) on the {@link fragmentImplies} engine (DEC-112) and answers, position by
 * position, `compatible`, `breaking` (with a witness and a direction), or `unknown` (with a reason).
 *
 * ## What "breaking" means
 *
 * A caller of the old version sends inputs the old contract accepts and relies on what it guarantees. So:
 *
 * - **Input** (`params`, `requires`): every call the old contract accepts must still be accepted. Each position
 *   of the NEW input contract (each parameter, each `requires` clause) is checked against everything the OLD
 *   input contract says. A position that refuses an old-valid call has **narrowed the input**.
 * - **Output** (`returns`, `ensures`): every guarantee the old contract made must still hold. Each position of
 *   the OLD output contract is checked against everything the NEW one guarantees, for calls both accept. A
 *   guarantee the new contract no longer implies has **widened the output**.
 *
 * ## The signature (DEC-115)
 *
 * A contract's signature is its typed parameter list, and enforcement refuses a call that passes more
 * arguments than it declares (a trailing `undefined` not counted), unless the contract opted out with
 * `extraArgs: 'allow'`. A snapshot records both: `arity` (the signature's length) and `extraArgs`. So what an
 * old caller passes is what the old version's enforcement let through, never something read from the
 * function's source: past the old signature, a position is absent (`undefined`) when the old version refuses
 * extra arguments, and any value when it allowed them (or, for a method that was never installed, when
 * nothing was enforced: `extraArgs: 'unknown'`). A new parameter that refuses `undefined` is therefore
 * breaking, and a new optional one is not. On the new side, a version that refuses extra arguments has one
 * more input position, `signature`: it breaks when an old caller may pass an argument past the new signature
 * (a dropped parameter, or an old version that allowed extra arguments). This is applied when two snapshots are
 * diffed, so a stored snapshot is read by the same rule.
 *
 * ## How a position is decided
 *
 * The producer side (the old input, or the new output with the inputs both accept) is read into a reading of
 * the call's bindings: one {@link Dom} per argument, and one for the result. Parameter stacks are read exactly;
 * a relation clause adds what it states about a reference (`Satisfies(ref, d)`, a comparison of a reference
 * with a literal, and `All` of those); everything else is left out, which only widens the producer (safe).
 * A consumer position is `compatible` when it is proved: a parameter stack contains the producer's reading of
 * its argument; a relation clause has the same normal form (DEC-105) as a producer clause, or its references'
 * readings are contained in what it requires (`All` needs every child, `Any` one). It is `breaking` when a
 * candidate call (or call and result) passes every real check of the producer side and fails the real check
 * of the consumer position: the witness has been run through the same evaluators enforcement runs. Otherwise
 * `unknown`. A closure is never proved; it can only be shown breaking, by running it on a witness.
 *
 * A clause with a `capture` is never matched by normal form, and is not a producer clause to match against
 * (DEC-120): each version's `capture` is its own closure, so the same words can read different snapshots, and a
 * consumer relation may read `old` through its own predicate without spelling an `Old(...)` reference.
 *
 * ## What was installed (DEC-120)
 *
 * A decorated method's snapshot is read from what its installer recorded when it built the wrapper (stacks,
 * optional positions, clauses, guards, signature, trust), never from the registry's later state; a method that
 * was never installed (`extraArgs: 'unknown'`) enforces nothing and is read as checking nothing. The trust each
 * side's checks ran under is in the snapshot, so a change that makes production enforce more input checks, or
 * fewer output checks, is a `trust` position. Process configuration (`disableGuardEnforcement()`, the `'warn'`
 * policy, a suppressing handler) applies to both versions alike and is outside the diff.
 *
 * The witness is synthetic: a value this module built from the params, never a caller's data (DEC-035/036
 * concern emitted facts; a witness is not one).
 */

import {
    ConstraintDescriptor,
    ConstraintParams,
    constraintFromJSON,
    SerializedConstraint,
    unknownParamKey,
} from '../Core/Descriptor';
import {
    candidates,
    Dom,
    fragmentImplies,
    FragmentLike,
    isEmpty,
    liftPath,
    meet,
    pointDom,
    projectPath,
    rangeDom,
    readDescriptor,
    readStack,
    run,
    stackPredicate,
    subset,
    TOP,
    unknownReason,
    withUndefined,
} from '../Core/implication';
import {
    CONSTRUCTOR_KEY,
    constructorHostOf,
    getEffectiveContract,
    getEffectiveEnablednessGuards,
    getEffectiveParameterName,
    getEffectiveParameterOptional,
    getEffectivePostconditions,
    getEffectivePreconditions,
    getEffectiveReturnConstraints,
    getParameterInstallFacts,
    MethodKey,
    Postcondition,
    Precondition,
} from '../Core/ContractRegistry';
import type {ContractTrust} from '../Core/Configuration';
import {assertParameterName} from '../Core/parameterNames';
import {evaluatePreconditions} from '../Core/Preconditions';
import {evaluatePostconditions} from '../Core/Postconditions';
import {captureOldState} from '../Core/prestate';
import {
    isBuiltInRelation,
    isDescriptor,
    relationalPostcondition,
    relationalPrecondition,
} from '../Core/relations';
import {passedCount} from '../Core/signature';
import {effectsToJSON, methodEffectsInForce, normaliseEffects, type EffectCapability} from '../Core/effects';
import {contractMetaOf, contractMetaOfSpec, ContractSpec} from '../Functional/contract';
import type {ContractMeta} from '../Functional/contract';
import {normalise, sameNormalForm} from '../Contracts/normalise';
import {Arg, Result, Satisfies} from '../Contracts/relation';

// ---------------------------------------------------------------------------
// The snapshot: a contract as data
// ---------------------------------------------------------------------------

/** The `format` tag a snapshot carries, so stored JSON says what it is. */
export const CONTRACT_SNAPSHOT_FORMAT = 'adorn.contract/1';

/** One parameter position. */
export interface ParamSnapshot {
    /** The descriptor stack checked at this position (a conjunction), serialised. */
    readonly stack: ReadonlyArray<SerializedConstraint>;
    /**
     * `true` when an absent (`undefined`) argument skips the checks (`@Optional`, or a default parameter).
     * `'unknown'` when it may: the method was never installed, so a default parameter could not be read.
     */
    readonly optional?: true | 'unknown';
    /** How many hand-written closure checks also run here (`CreateSimpleDecorator`); they cannot be read. */
    readonly closures?: number;
    /**
     * The position's DECLARED name (DEC-125): a `contract()` slot's `name`, or a decorated parameter's `@Name` as
     * installed. A name read from source text is never recorded. A named caller (a model sending tool arguments)
     * depends on it, so the diff reports renaming or removing one (band `'name'`).
     */
    readonly name?: string;
}

/** One `requires` or `ensures` clause: a relation as data, or a closure (which only its presence states). */
export type ClauseSnapshot =
    | {
          readonly relation: SerializedConstraint;
          readonly capture?: true;
          readonly id?: string;
          readonly description?: string;
      }
    | {readonly closure: true; readonly capture?: true; readonly id?: string; readonly description?: string};

/**
 * A contract as plain, serialisable data: what {@link contractSnapshot} reads from a `contract()` function, a
 * {@link ContractSpec}, or a decorated method. Store `JSON.stringify(snapshot)` with a release and diff the
 * parsed JSON against the next one. A snapshot built in this process also keeps its closures (unserialised),
 * so a witness can be checked against them; parsed JSON keeps only the fact that a closure was there.
 */
export interface ContractSnapshot {
    readonly format: typeof CONTRACT_SNAPSHOT_FORMAT;
    /**
     * What the contract is a contract of (DEC-136): `'constructor'` for `contractSnapshot(Class, 'constructor')`,
     * absent for a function or a method. {@link contractDiff} refuses to compare a constructor with a function or
     * method: a constructor's caller is `new`, not a call, so neither version's callers are the other's.
     */
    readonly kind?: 'constructor';
    /**
     * The signature's length (DEC-115): how many arguments a call may pass. For a `contract()` function or a
     * {@link ContractSpec}, `params.length`; for a decorated method, what the installer enforces (the
     * parameters `Function.length` counts and every position a parameter decorator marks).
     */
    readonly arity: number;
    /**
     * What enforcement does with a call past `arity`: `'refuse'` (the default) refuses it, so a position past
     * the signature is absent for every accepted call; `'allow'` lets it through, so such a position may hold any
     * value; `'unknown'` for a method that was never installed (nothing was enforced), read as `'allow'`.
     */
    readonly extraArgs: 'refuse' | 'allow' | 'unknown';
    /**
     * Per position, at most `arity` of them; `null` is a position with nothing checked (a decorated method's
     * unchecked position, or a snapshot stored from a `contract()` `null` slot before DEC-118 refused them).
     * Read as any value, which is what such a position enforced.
     */
    readonly params: ReadonlyArray<ParamSnapshot | null>;
    readonly requires: ReadonlyArray<ClauseSnapshot>;
    /** The return descriptor stack; absent when the result is not checked by a descriptor. */
    readonly returns?: ReadonlyArray<SerializedConstraint>;
    readonly ensures: ReadonlyArray<ClauseSnapshot>;
    /** How many `@EnabledWhen` guards (state-reading closures) the method carries. */
    readonly enabledWhen?: number;
    /**
     * The trust each side of an installed method's checks runs under (DEC-008, DEC-120): `input` for the parameter
     * checks, the signature, `requires` and the guards; `output` for `returns` and `ensures`. `'assert'` checks are
     * stripped in production, so a change from `'assert'` to `'guard'` enforces more there. Absent for a
     * `contract()` function, whose checks run in every mode. Process configuration (`disableGuardEnforcement()`,
     * the `'warn'` violation policy, a suppressing handler) is outside every snapshot.
     */
    readonly trust?: {readonly input: ContractTrust; readonly output: ContractTrust};
    /**
     * The declared effect capabilities (DEC-139), each `{id?, world, access, scope}`, `access` sorted: what the
     * frame rule enforces on each call. `[]` states that the step has no effects; absent when the contract states
     * nothing about effects (unknown, never read as none). Present for a `contract()` function or spec with `effects`,
     * and for a method whose implementation in force carries `@Effects`.
     */
    readonly effects?: ReadonlyArray<EffectCapability>;
}

/** The live evaluators behind a snapshot built in this process, keyed by the clause object. */
const LIVE_PRE = new WeakMap<object, Precondition>();
const LIVE_POST = new WeakMap<object, Postcondition>();

function freezeDeep<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.values(value as object).forEach(freezeDeep);
        Object.freeze(value);
    }
    return value;
}

function clauseOf(
    entry: Precondition | Postcondition,
    relationOverride?: ConstraintDescriptor<ConstraintParams, unknown>,
): ClauseSnapshot {
    const relation = relationOverride ?? entry.relation;
    const capture = 'capture' in entry && typeof entry.capture === 'function';
    const meta = {
        ...(capture ? {capture: true as const} : {}),
        ...(entry.id !== undefined ? {id: entry.id} : {}),
        ...(entry.description !== undefined ? {description: entry.description} : {}),
    };
    return relation ? {relation: relation.toJSON(), ...meta} : {closure: true, ...meta};
}

function snapshotFromMeta(meta: ContractMeta): ContractSnapshot {
    const {pres, posts} = meta;
    // The slots as `contract()` normalised and enforces them (DEC-118): every position is typed, and an optional
    // one is skipped for an absent argument, exactly what `optional: true` states.
    const params = meta.slots.map(s => ({
        stack: s.stack.map(d => d.toJSON()),
        ...(s.optional ? {optional: true as const} : {}),
        ...(s.name !== undefined ? {name: s.name} : {}),
    }));
    // The signature is `params` (DEC-115), as `contract()` enforces it.
    const arity = meta.signature.max;
    const extraArgs = meta.signature.extraArgs;
    // A bare non-relation descriptor in `requires`/`ensures` keeps its pre-DEC-098 meaning, `predicate(...args)`
    // / `predicate(result, ...args)`. Its predicate receives every argument, so it is read as checking only the
    // first argument / the result (`Satisfies(Arg(0), d)` / `Satisfies(Result(), d)`) only when nothing else
    // can reach it: a signature that refuses extra arguments and has at most one parameter (`requires`) or none
    // (`ensures`, whose predicate also receives the arguments after the result). Otherwise it is a closure (a
    // consumer's predicate may read a later argument), never proved.
    const exact = extraArgs === 'refuse';
    const bare = (entry: unknown) => isDescriptor(entry) && !isBuiltInRelation(entry);
    const requires = pres.map((p, i) => {
        const entry = meta.entries.requires[i];
        const clause = clauseOf(
            p,
            bare(entry) && exact && arity <= 1 ? Satisfies(Arg(0), entry as ConstraintDescriptor) : undefined,
        );
        LIVE_PRE.set(clause, p);
        return clause;
    });
    const ensures = posts.map((p, i) => {
        const entry = meta.entries.ensures[i];
        const clause = clauseOf(
            p,
            bare(entry) && exact && arity === 0
                ? Satisfies(Result(), entry as ConstraintDescriptor)
                : undefined,
        );
        LIVE_POST.set(clause, p);
        return clause;
    });
    const snapshot: ContractSnapshot = {
        format: CONTRACT_SNAPSHOT_FORMAT,
        arity,
        extraArgs,
        params,
        requires,
        ...(meta.returns.length ? {returns: meta.returns.map(d => d.toJSON())} : {}),
        ensures,
        ...(meta.guards.length ? {enabledWhen: meta.guards.length} : {}),
        ...(meta.effects ? {effects: effectsToJSON(meta.effects)} : {}),
    };
    return freezeDeep(snapshot);
}

/** Whether `key` is a method (a function-valued data property) on `target`'s chain, read without running a getter. */
function hasMethod(target: object, key: MethodKey): boolean {
    for (let cursor: object | null = target; cursor !== null; cursor = Object.getPrototypeOf(cursor)) {
        const descriptor = Object.getOwnPropertyDescriptor(cursor, key);
        if (descriptor) return typeof descriptor.value === 'function';
    }
    return false;
}

/**
 * A decorated method's snapshot (DEC-120). When the method was installed, it is read from the install facts: the
 * stacks, optional positions, clauses, guards, signature and trust the wrapper was built from, so it states what
 * is enforced, not what the registry holds now. A method that was never installed (no facts on the host that owns
 * it, an override included) enforces nothing: its declared contract is read from the registry, `extraArgs` is
 * `'unknown'`, and the diff reads it as checking nothing.
 */
function snapshotOfMethod(target: object, key: MethodKey, kind?: 'constructor'): ContractSnapshot {
    const facts = getParameterInstallFacts(target, key);
    const installed = facts?.installed;
    const method = getEffectiveContract(target, key);
    const pres = installed ? installed.pres : getEffectivePreconditions(target, key);
    const posts = installed ? installed.posts : getEffectivePostconditions(target, key);
    const returns = installed ? installed.returns : getEffectiveReturnConstraints(target, key);
    const guards = installed ? installed.guards : getEffectiveEnablednessGuards(target, key);
    const declared = installed ? installed.params : (method?.params ?? []);
    const effects = methodEffectsInForce(target, key);
    if (
        !facts &&
        !method &&
        pres.length === 0 &&
        posts.length === 0 &&
        returns.length === 0 &&
        guards.length === 0 &&
        !effects
    ) {
        if (!hasMethod(target, key)) {
            throw new TypeError(`contractSnapshot: ${String(key)} is not a method with a recorded contract`);
        }
    }
    const closureIndices = facts ? facts.closureIndices : [];
    // The checked positions: a descriptor stack or a hand-written check (a captured name alone is not one).
    const indices = [...declared.filter(p => p.constraints.length > 0).map(p => p.index), ...closureIndices];
    const size = indices.length ? Math.max(...indices) + 1 : 0;
    const params: Array<ParamSnapshot | null> = [];
    for (let i = 0; i < size; i++) {
        const stack = (declared.find(p => p.index === i)?.constraints ?? []).map(c => c.toJSON());
        const closures = closureIndices.filter(c => c === i).length;
        if (stack.length === 0 && closures === 0) {
            params.push(null);
            continue;
        }
        const optional: true | 'unknown' | undefined = installed
            ? installed.optionalIndices.indexOf(i) !== -1
                ? true
                : undefined
            : getEffectiveParameterOptional(target, key, i) || (facts && i >= facts.arity)
              ? true
              : facts
                ? undefined
                : 'unknown';
        // The declared name (DEC-125): as installed when the method was, else as declared now. Never a parsed one.
        const name = installed
            ? installed.params.find(p => p.index === i)?.name
            : getEffectiveParameterName(target, key, i);
        params.push({
            stack,
            ...(optional ? {optional} : {}),
            ...(closures ? {closures} : {}),
            ...(name !== undefined ? {name} : {}),
        });
    }
    const requires = pres.map(p => {
        const clause = clauseOf(p);
        LIVE_PRE.set(clause, p);
        return clause;
    });
    const ensures = posts.map(p => {
        const clause = clauseOf(p);
        LIVE_POST.set(clause, p);
        return clause;
    });
    // The signature the installer enforces (DEC-115); before installation nothing is enforced.
    const snapshot: ContractSnapshot = {
        format: CONTRACT_SNAPSHOT_FORMAT,
        ...(kind ? {kind} : {}),
        arity: facts ? Math.max(facts.signature, size) : size,
        extraArgs: facts ? facts.extraArgs : 'unknown',
        params,
        requires,
        ...(returns.length ? {returns: returns.map(r => r.toJSON())} : {}),
        ensures,
        ...(guards.length ? {enabledWhen: guards.length} : {}),
        ...(installed ? {trust: {input: installed.inputTrust, output: installed.outputTrust}} : {}),
        ...(effects ? {effects: effectsToJSON(effects)} : {}),
    };
    return freezeDeep(snapshot);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const isSerialized = (v: unknown): v is SerializedConstraint =>
    isRecord(v) && typeof v.constraint === 'string' && typeof v.kind === 'string' && isRecord(v.params);

/**
 * Whether a value claims to be a snapshot: it carries the format tag. Such a value is then read strictly by
 * {@link validated}, never as a {@link ContractSpec}, so a stored snapshot with a stray member is refused rather than
 * misread.
 */
function isSnapshot(v: unknown): v is ContractSnapshot {
    return isRecord(v) && v.format === CONTRACT_SNAPSHOT_FORMAT;
}

/** The members a snapshot, a params entry, a clause entry and the trust record may carry (DEC-136). */
const SNAPSHOT_MEMBERS: ReadonlySet<string> = new Set([
    'format',
    'kind',
    'arity',
    'extraArgs',
    'params',
    'requires',
    'returns',
    'ensures',
    'enabledWhen',
    'trust',
    'effects',
]);
const PARAM_MEMBERS: ReadonlySet<string> = new Set(['stack', 'optional', 'closures', 'name']);
const CLAUSE_MEMBERS: ReadonlySet<string> = new Set(['relation', 'closure', 'capture', 'id', 'description']);
const TRUST_MEMBERS: ReadonlySet<string> = new Set(['input', 'output']);
const SERIALIZED_MEMBERS: ReadonlySet<string> = new Set(['kind', 'constraint', 'params']);

/**
 * Check a stored snapshot's shape; a malformed one throws rather than being read as something it is not. A member
 * the format does not define is refused, by name (DEC-136): a misspelt or newer member would otherwise be dropped
 * without a word, and the diff would read a contract that is not the one stored.
 */
function validated(v: ContractSnapshot): ContractSnapshot {
    const bad = (what: string): never => {
        throw new TypeError(`contractSnapshot: not a valid ${CONTRACT_SNAPSHOT_FORMAT} snapshot (${what})`);
    };
    const known = (record: object, members: ReadonlySet<string>, where: string) => {
        for (const member of Object.keys(record)) {
            if (!members.has(member)) bad(`${where}unknown member '${member}'`);
        }
    };
    // A serialized descriptor is read at its own level: `kind`, `constraint`, `params`. Its params members are
    // checked against the keys the constraint's definition declares (FIX050-10): a definition that declares
    // `paramKeys` refuses a key it does not define, so a misspelt or stale params key is rejected rather than kept
    // as data meaning nothing. A definition that declares no `paramKeys` (a custom constraint) is left unchecked.
    const knownSerialized = (list: ReadonlyArray<unknown>, where: string) =>
        list.forEach((d, i) => {
            known(d as object, SERIALIZED_MEMBERS, `${where}[${i}]: `);
            const {constraint, params} = d as SerializedConstraint;
            const unknownKey = unknownParamKey(constraint, params);
            if (unknownKey !== undefined) bad(`${where}[${i}].params: unknown member '${unknownKey}'`);
        });
    known(v, SNAPSHOT_MEMBERS, '');
    if (v.kind !== undefined && v.kind !== 'constructor') bad('kind');
    if (typeof v.arity !== 'number' || !Number.isInteger(v.arity) || v.arity < 0) bad('arity');
    if (v.extraArgs !== 'refuse' && v.extraArgs !== 'allow' && v.extraArgs !== 'unknown') bad('extraArgs');
    if (!Array.isArray(v.params) || !Array.isArray(v.requires) || !Array.isArray(v.ensures)) bad('bands');
    if (v.params.length > v.arity) bad('params past arity');
    const names = new Set<string>();
    v.params.forEach((p, i) => {
        if (p === null) return;
        if (!isRecord(p) || !Array.isArray(p.stack) || !p.stack.every(isSerialized)) bad(`params[${i}]`);
        known(p, PARAM_MEMBERS, `params[${i}]: `);
        knownSerialized(p.stack, `params[${i}].stack`);
        if (p.optional !== undefined && p.optional !== true && p.optional !== 'unknown')
            bad(`params[${i}].optional`);
        if (p.name !== undefined) {
            // A stored name is a declared one (DEC-125): it takes the rule `@Name` does, and is unique.
            try {
                assertParameterName(p.name, 'contractSnapshot');
            } catch {
                bad(`params[${i}].name`);
            }
            if (names.has(p.name)) bad(`params[${i}].name repeats '${p.name}'`);
            names.add(p.name);
        }
    });
    for (const [band, clauses] of [
        ['requires', v.requires],
        ['ensures', v.ensures],
    ] as const) {
        clauses.forEach((c, i) => {
            const ok =
                isRecord(c) &&
                (isSerialized((c as {relation?: unknown}).relation) ||
                    (c as {closure?: unknown}).closure === true);
            if (!ok) bad(`${band}[${i}]`);
            known(c, CLAUSE_MEMBERS, `${band}[${i}]: `);
            const relation = (c as {relation?: unknown}).relation;
            if (relation !== undefined) knownSerialized([relation], `${band}[${i}].relation`);
        });
    }
    if (v.returns !== undefined && (!Array.isArray(v.returns) || !v.returns.every(isSerialized)))
        bad('returns');
    if (v.returns !== undefined) knownSerialized(v.returns, 'returns');
    if (
        v.enabledWhen !== undefined &&
        (typeof v.enabledWhen !== 'number' || !Number.isInteger(v.enabledWhen) || v.enabledWhen < 1)
    )
        bad('enabledWhen');
    const isTrust = (t: unknown) => t === 'guard' || t === 'assert';
    if (v.trust !== undefined && (!isRecord(v.trust) || !isTrust(v.trust.input) || !isTrust(v.trust.output)))
        bad('trust');
    if (v.trust !== undefined) known(v.trust, TRUST_MEMBERS, 'trust: ');
    // The effects member is read by the rule `contract({effects})` declares with (DEC-139): an unknown member of a
    // capability, an unknown world or an empty scope list is refused, not dropped.
    if (v.effects !== undefined) {
        try {
            normaliseEffects(v.effects, 'snapshot');
        } catch (e) {
            bad(`effects: ${(e as Error).message}`);
        }
    }
    return v;
}

/**
 * A contract as data (DEC-113).
 *
 * - `contractSnapshot(fn)`: a function built by `contract()`.
 * - `contractSnapshot(spec)`: a {@link ContractSpec}, normalised exactly as `contract()` normalises it.
 * - `contractSnapshot(target, key)`: a decorated method, read from the registry as it is in force (inherited
 *   clauses included). Pass `Class.prototype` for an instance method, the class for a static one. Install the
 *   class (`@Contract()`) first: until then a default parameter's optionality is `'unknown'`.
 * - `contractSnapshot(Class, 'constructor')`: the constructor contract (DEC-130), with `arity` the constructor's
 *   signature, so adding a required constructor parameter diffs as breaking. The field invariant is not in it.
 *   It carries `kind: 'constructor'` (DEC-136). `(Class.prototype, 'constructor')` throws, naming this spelling.
 * - `contractSnapshot(snapshot)`: a snapshot, or its parsed JSON, checked and returned. A member the format does
 *   not define, at the top level or in a params, clause or trust entry, is refused by name (DEC-136).
 */
export function contractSnapshot(source: unknown, key?: MethodKey): ContractSnapshot {
    if (key !== undefined) {
        if (!source || (typeof source !== 'object' && typeof source !== 'function')) {
            throw new TypeError('contractSnapshot: the target must be a prototype or a class');
        }
        // `(Class, 'constructor')` is the constructor band (DEC-128, DEC-130), read from the class's constructor
        // host: what the construction wrapper was installed with. An uncontracted constructor checks nothing.
        if (key === CONSTRUCTOR_KEY && typeof source === 'function') {
            return snapshotOfMethod(constructorHostOf(source as Function), key, 'constructor');
        }
        // `(Class.prototype, 'constructor')` names the class itself, not a method: read as a method it is an empty
        // snapshot, and a diff of two of them is `compatible` across any constructor change. Refused, with the
        // spelling that reads the constructor contract.
        if (key === CONSTRUCTOR_KEY) {
            const owner = (source as {constructor?: unknown}).constructor;
            const name = typeof owner === 'function' && owner.name ? owner.name : 'Class';
            throw new TypeError(
                `contractSnapshot: the constructor contract is read from the class, not its prototype: ` +
                    `contractSnapshot(${name}, 'constructor') (DEC-130).`,
            );
        }
        return snapshotOfMethod(source as object, key);
    }
    if (isSnapshot(source)) return validated(source);
    if (typeof source === 'function') {
        const meta = contractMetaOf(source);
        if (!meta) {
            throw new TypeError(
                'contractSnapshot: a function must come from contract(); for a decorated method pass (Class.prototype, key)',
            );
        }
        return snapshotFromMeta(meta);
    }
    if (isRecord(source)) {
        // A spec states its whole signature (DEC-115), so it snapshots exactly as its contract() function does,
        // normalised by the same declaration rules (DEC-118).
        return snapshotFromMeta(contractMetaOfSpec(source as ContractSpec, 'contractSnapshot'));
    }
    throw new TypeError(
        'contractSnapshot: expected a contract() function, a ContractSpec, a snapshot, or (target, key)',
    );
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

export type DiffVerdict = 'compatible' | 'breaking' | 'unknown';

export type DiffBand =
    | 'params'
    | 'signature'
    | 'name'
    | 'requires'
    | 'returns'
    | 'ensures'
    | 'enabledWhen'
    | 'trust'
    | 'value'
    | 'effects';

/** One position's answer. */
export interface DiffPosition {
    /**
     * `params[0]`, `signature`, `requires[1]` (of the NEW contract), `returns`, `ensures[0]` (of the OLD one),
     * `enabledWhen`, `trust.input`, `trust.output`, `value`. `signature` (index: the new arity) is the new version's
     * refusal of an argument past its signature (DEC-115), present when it refuses extra arguments. `trust.input`
     * is present when the old version's input checks were stripped in production (`'assert'`) and the new
     * version's are not; `trust.output` when the new version's output checks are stripped and the old version's
     * were not (DEC-120).
     */
    readonly position: string;
    readonly band: DiffBand;
    readonly index?: number;
    readonly verdict: DiffVerdict;
    /**
     * On `breaking`: whether the new version refuses an old-valid input, no longer guarantees an old promise, or
     * renamed (or dropped the name of) a parameter a named caller passes by name (`'renamed-input'`, DEC-125).
     */
    readonly direction?: 'narrowed-input' | 'widened-output' | 'renamed-input';
    /**
     * On `breaking`: the synthetic call that shows it, already run through the real checks. `{args}` for an input
     * position, `{result, args}` for an output one, `{value}` for a single descriptor, `{name: {before, after}}` for a
     * renamed parameter (`after` is `null` when the new version declares no name there).
     */
    readonly witness?: {
        readonly args?: ReadonlyArray<unknown>;
        readonly result?: unknown;
        readonly value?: unknown;
        readonly name?: {readonly before: string; readonly after: string | null};
    };
    /** On `unknown`: why neither a proof nor a checked witness was found. */
    readonly reason?: string;
}

export interface ContractDiff {
    /** `breaking` if any position is, else `unknown` if any position is, else `compatible`. */
    readonly verdict: DiffVerdict;
    readonly positions: ReadonlyArray<DiffPosition>;
}

export interface ContractDiffOptions {
    /**
     * For a single-descriptor diff: whether the descriptor is an input (a parameter: narrowing breaks callers,
     * the default) or an output (a return: widening breaks them).
     */
    readonly as?: 'input' | 'output';
    /**
     * How callers pass arguments (DEC-125). `'named'`, the default, reads a declared parameter name as part of the
     * contract: renaming or removing one is `breaking` (band `'name'`), since a named caller (a model sending tool
     * arguments) passes it by name. `'positional'` reads names as labels: a changed name is `compatible`, with the
     * reason `'positional callers'`.
     */
    readonly calls?: 'named' | 'positional';
}

/** What {@link contractDiff} compares: a contract in any form {@link contractSnapshot} reads, or a descriptor. */
export type DiffSide = ContractSnapshot | ContractSpec | ((...args: never[]) => unknown) | FragmentLike;

function overall(positions: ReadonlyArray<DiffPosition>): DiffVerdict {
    if (positions.some(p => p.verdict === 'breaking')) return 'breaking';
    if (positions.some(p => p.verdict === 'unknown')) return 'unknown';
    return 'compatible';
}

const isFragment = (v: unknown): boolean =>
    Array.isArray(v) ||
    isSerialized(v) ||
    (isDescriptor(v) && typeof (v as {kind?: unknown}).kind === 'string');

// ---------------------------------------------------------------------------
// Positions and clauses as evaluators
// ---------------------------------------------------------------------------

type Tri = boolean | undefined;

/** Whether a position accepts `v`: `undefined` when it cannot be told (a closure, an unknown default). */
function positionAccepts(p: ParamSnapshot | null | undefined, v: unknown): Tri {
    if (!p) return true;
    if (v === undefined && p.optional === true) return true;
    const pred = stackPredicate(p.stack);
    const stack = pred ? run(pred, v) : undefined;
    if (stack === false) return v === undefined && p.optional === 'unknown' ? undefined : false;
    if (stack === undefined) return undefined;
    return p.closures || (v === undefined && p.optional === 'unknown') ? undefined : true;
}

/** The precondition behind a clause: the live one, or one rebuilt from its relation. */
function preOf(c: ClauseSnapshot): Precondition | undefined {
    const live = LIVE_PRE.get(c);
    if (live) return live;
    if (!('relation' in c)) return undefined;
    try {
        return relationalPrecondition(constraintFromJSON(c.relation), {}, 'contractDiff');
    } catch {
        return undefined;
    }
}

function postOf(c: ClauseSnapshot): Postcondition | undefined {
    const live = LIVE_POST.get(c);
    if (live) return live;
    if (!('relation' in c) || c.capture) return undefined;
    try {
        return relationalPostcondition(constraintFromJSON(c.relation), {}, 'contractDiff');
    } catch {
        return undefined;
    }
}

function preHolds(c: ClauseSnapshot, args: ReadonlyArray<unknown>): Tri {
    const pre = preOf(c);
    return pre ? evaluatePreconditions([pre], args).ok : undefined;
}

function postHolds(c: ClauseSnapshot, result: unknown, args: ReadonlyArray<unknown>): Tri {
    const post = postOf(c);
    if (!post) return undefined;
    let olds: ReadonlyArray<unknown> | undefined;
    try {
        olds = captureOldState([post], args);
    } catch {
        return undefined;
    }
    return evaluatePostconditions([post], result, args, olds).ok;
}

const all = (xs: Tri[]): Tri =>
    xs.some(x => x === false) ? false : xs.every(x => x === true) ? true : undefined;

/** Whether a call fits the signature: past it, only `undefined`, when the version refuses extra arguments. */
const signatureHolds = (s: ContractSnapshot, args: ReadonlyArray<unknown>): boolean =>
    s.extraArgs !== 'refuse' || passedCount(args) <= s.arity;

/**
 * Whether a snapshot's checks are enforced at all. A decorated method that was never installed (`extraArgs:
 * 'unknown'`, DEC-115/120) enforces nothing: every call reaches its body and nothing checks its result, so its
 * declared contract states nothing an old caller was held to or could rely on.
 */
const enforced = (s: ContractSnapshot): boolean => s.extraArgs !== 'unknown';

function inputAccepts(s: ContractSnapshot, args: ReadonlyArray<unknown>): Tri {
    if (!enforced(s)) return true;
    const n = Math.max(s.params.length, args.length);
    const checks: Tri[] = [signatureHolds(s, args)];
    for (let i = 0; i < n; i++) checks.push(positionAccepts(s.params[i], args[i]));
    s.requires.forEach(c => checks.push(preHolds(c, args)));
    return all(checks);
}

function outputHolds(s: ContractSnapshot, result: unknown, args: ReadonlyArray<unknown>): Tri {
    if (!enforced(s)) return true;
    const checks: Tri[] = [];
    if (s.returns) {
        const pred = stackPredicate(s.returns);
        checks.push(pred ? run(pred, result) : undefined);
    }
    s.ensures.forEach(c => checks.push(postHolds(c, result, args)));
    return all(checks);
}

// ---------------------------------------------------------------------------
// The reading of the bindings
// ---------------------------------------------------------------------------

interface Bindings {
    args: Dom[];
    result: Dom;
}

type Ref = ReadonlyArray<string | number>;

/** A reference and the values a clause requires it to read, when the clause is exactly that. */
interface Fact {
    readonly ref: Ref;
    readonly dom: Dom;
}

const isRef = (v: unknown): v is {ref: Ref} => isRecord(v) && Array.isArray(v.ref);
const isValue = (v: unknown): v is {value: unknown} => isRecord(v) && 'value' in v && !('ref' in v);

/** A comparison of a reference with a primitive literal, as the values the reference may read. */
function compareFact(op: unknown, ref: Ref, literal: unknown): Fact | undefined {
    if (op === 'eq') {
        const dom = pointDom(literal);
        return dom && literal !== undefined ? {ref, dom} : undefined;
    }
    if (typeof literal !== 'number' || !Number.isFinite(literal)) return undefined;
    const range = {lo: -Infinity, loInc: true, hi: Infinity, hiInc: true, int: false};
    if (op === 'lt') return {ref, dom: rangeDom({...range, hi: literal, hiInc: false})};
    if (op === 'le') return {ref, dom: rangeDom({...range, hi: literal})};
    if (op === 'gt') return {ref, dom: rangeDom({...range, lo: literal, loInc: false})};
    if (op === 'ge') return {ref, dom: rangeDom({...range, lo: literal})};
    return undefined;
}

const MIRROR: Readonly<Record<string, string>> = {eq: 'eq', lt: 'gt', le: 'ge', gt: 'lt', ge: 'le'};

/** The single fact a clause states exactly (`Satisfies(ref, d)`, a reference against a literal). */
function atomicFact(node: SerializedConstraint): Fact | undefined {
    const p = node.params;
    if (node.constraint === 'relation.satisfies' && isRef(p.operand) && isSerialized(p.descriptor)) {
        return {ref: p.operand.ref, dom: readDescriptor(p.descriptor)};
    }
    if (node.constraint === 'relation.compare') {
        if (isRef(p.left) && isValue(p.right)) return compareFact(p.op, p.left.ref, p.right.value);
        if (isValue(p.left) && isRef(p.right) && typeof p.op === 'string' && MIRROR[p.op]) {
            return compareFact(MIRROR[p.op], p.right.ref, p.left.value);
        }
    }
    return undefined;
}

/** Every fact a clause states, for the producer side: the exact ones, and those of an `All`'s children. */
function producerFacts(node: SerializedConstraint): Fact[] {
    if (node.constraint === 'relation.all' && Array.isArray(node.params.clauses)) {
        return (node.params.clauses as unknown[]).filter(isSerialized).flatMap(producerFacts);
    }
    const fact = atomicFact(node);
    return fact ? [fact] : [];
}

function argIndex(ref: Ref): number | undefined {
    return ref[0] === 'args' && typeof ref[1] === 'number' ? ref[1] : undefined;
}

function applyFact(b: Bindings, fact: Fact): void {
    const index = argIndex(fact.ref);
    if (index !== undefined) {
        while (b.args.length <= index) b.args.push(TOP);
        b.args[index] = meet(b.args[index], liftPath(fact.ref.slice(2), fact.dom));
    } else if (fact.ref[0] === 'result') {
        b.result = meet(b.result, liftPath(fact.ref.slice(1), fact.dom));
    }
}

function readRef(b: Bindings, ref: Ref): Dom {
    const index = argIndex(ref);
    if (index !== undefined) return projectPath(b.args[index] ?? TOP, ref.slice(2));
    if (ref[0] === 'result') return projectPath(b.result, ref.slice(1));
    return TOP; // `old`: the capture is a closure, so its snapshot is not read
}

/** The reading of a parameter position. A closure check is left out (the producer side may ignore it). */
function paramDom(p: ParamSnapshot | null | undefined, side: 'producer' | 'consumer'): Dom {
    if (!p) return TOP;
    const dom = readStack(p.stack);
    return p.optional === true || (p.optional === 'unknown' && side === 'producer')
        ? withUndefined(dom)
        : dom;
}

/** One past the highest `Arg(k)` written anywhere in a contract's relation clauses: the positions to examine. */
function clauseRefs(s: ContractSnapshot): number {
    let n = 0;
    const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (isRecord(v)) {
            if (isRef(v) && v.ref[0] === 'args' && typeof v.ref[1] === 'number')
                n = Math.max(n, v.ref[1] + 1);
            Object.values(v).forEach(walk);
        }
    };
    for (const c of [...s.requires, ...s.ensures]) if ('relation' in c) walk(c.relation);
    return n;
}

/** Only `undefined`: what a position past a signature that refuses extra arguments holds in an accepted call. */
const absent = (): Dom => ({undef: []});

/**
 * The argument positions a diff examines: every position either version declares or any clause names. When the
 * new version refuses extra arguments and the old one did not, one more position is added, past both signatures
 * and every position a clause names: no fact reaches it, so the old version reads it as any value, and an old
 * caller's extra argument there is examined against the new `signature` position.
 */
function positionCount(before: ContractSnapshot, after: ContractSnapshot): number {
    const count = Math.max(before.arity, after.arity, clauseRefs(before), clauseRefs(after));
    return after.extraArgs === 'refuse' && before.extraArgs !== 'refuse' ? count + 1 : count;
}

/**
 * The calls an input contract accepts, read over `count` arguments (DEC-115): inside the signature each
 * position reads its stack (a position with nothing checked, any value); past it, only `undefined` when the
 * version refuses extra arguments, any value when it allows them or was never installed. Then the `requires`
 * facts apply. The same reading serves the old version (what an old caller passes) and the new one (what it
 * admits): both are what enforcement lets through, so neither is read from a function's source.
 */
function inputReading(s: ContractSnapshot, count: number): Bindings {
    const b: Bindings = {args: [], result: TOP};
    if (!enforced(s)) {
        for (let i = 0; i < count; i++) b.args.push(TOP);
        return b;
    }
    for (let i = 0; i < count; i++)
        b.args.push(
            i < s.arity ? paramDom(s.params[i], 'producer') : s.extraArgs === 'refuse' ? absent() : TOP,
        );
    s.requires.forEach(c => 'relation' in c && producerFacts(c.relation).forEach(f => applyFact(b, f)));
    return b;
}

/** What survives the body: a primitive cannot be mutated, an array or object can (postconditions read post-state). */
function afterBody(dom: Dom): Dom {
    if (dom === TOP) return TOP;
    return {...dom, ...(dom.arr ? {arr: TOP.arr} : {}), ...(dom.obj ? {obj: TOP.obj} : {})};
}

const readsOld = (node: SerializedConstraint) => JSON.stringify(node).includes('"ref":["old"');

function sameForm(a: SerializedConstraint, b: SerializedConstraint): boolean {
    try {
        return sameNormalForm(a, b);
    } catch {
        return false;
    }
}

/** A producer clause holds, and so does each child of an `All` it is. */
function flattenAll(clauses: ReadonlyArray<SerializedConstraint>): SerializedConstraint[] {
    return clauses.flatMap(c =>
        c.constraint === 'relation.all' && Array.isArray(c.params.clauses)
            ? flattenAll((c.params.clauses as unknown[]).filter(isSerialized))
            : [c],
    );
}

/**
 * `a < b` implies `a <= b` on the same operands: the strict ordering holds only on a comparable pair, where the
 * weak one holds too. Read on the normal forms, so `GreaterThan(b, a)` counts as `LessThan(a, b)`.
 */
function strictGivesWeak(producer: SerializedConstraint, node: SerializedConstraint): boolean {
    try {
        const p = normalise(producer).toJSON();
        const n = normalise(node).toJSON();
        return (
            p.constraint === 'relation.compare' &&
            n.constraint === 'relation.compare' &&
            p.params.op === 'lt' &&
            n.params.op === 'le' &&
            JSON.stringify(p.params.left) === JSON.stringify(n.params.left) &&
            JSON.stringify(p.params.right) === JSON.stringify(n.params.right)
        );
    } catch {
        return false;
    }
}

/**
 * The relations of a band's clauses that a producer side states as data. A clause with a `capture` is left out
 * (DEC-120): it is checked against an `old` its own closure builds, so its relation says nothing that can be
 * compared with another version's, whatever its words, and a consumer descriptor may read `old` through its own
 * predicate without spelling an `Old(...)` reference.
 */
function producerRelations(clauses: ReadonlyArray<ClauseSnapshot>): SerializedConstraint[] {
    return flattenAll(clauses.flatMap(c => ('relation' in c && !c.capture ? [c.relation] : [])));
}

/**
 * Proved from the producer: the same normal form as a producer clause, or its facts contained in the reading.
 * `byForm` is `false` for a consumer clause with a `capture` (DEC-120): its check reads an `old` its own closure
 * builds, which no normal form states, so only the facts it spells (never an `old` reference, read as any value)
 * can prove it.
 */
function proves(
    node: SerializedConstraint,
    b: Bindings,
    producer: ReadonlyArray<SerializedConstraint>,
    byForm = true,
): boolean {
    if (
        byForm &&
        !readsOld(node) &&
        producer.some(p => !readsOld(p) && (sameForm(p, node) || strictGivesWeak(p, node)))
    ) {
        return true;
    }
    const children = Array.isArray(node.params.clauses)
        ? (node.params.clauses as unknown[]).filter(isSerialized)
        : [];
    if (node.constraint === 'relation.all' && children.length > 0)
        return children.every(c => proves(c, b, producer, byForm));
    if (node.constraint === 'relation.any' && children.length > 0)
        return children.some(c => proves(c, b, producer, byForm));
    const fact = atomicFact(node);
    return !!fact && subset(readRef(b, fact.ref), fact.dom);
}

// ---------------------------------------------------------------------------
// Witness search
// ---------------------------------------------------------------------------

const MAX_TRIES = 600;

/** A member of each argument's reading that the contract's own position accepts, where one can be found. */
function baseArgs(b: Bindings, s: ContractSnapshot, count: number): unknown[] {
    const out: unknown[] = [];
    for (let i = 0; i < count; i++) {
        const options = candidates(b.args[i] ?? TOP).slice(0, 40);
        out.push(options.find(v => positionAccepts(s.params[i], v) === true) ?? options[0]);
    }
    return out;
}

/** Trailing absent arguments past the old arity are left off, as an old caller leaves them off. */
function trim(args: unknown[], arity: number): unknown[] {
    const out = [...args];
    while (out.length > arity && out[out.length - 1] === undefined) out.pop();
    return out;
}

/** Candidate argument tuples: the base, then each position varied over its reading (towards `hints` first). */
function* argTuples(
    b: Bindings,
    base: unknown[],
    hints: ReadonlyMap<number, Dom>,
    focus?: number,
): Generator<unknown[]> {
    yield base;
    const order =
        focus !== undefined
            ? [focus, ...base.keys()].filter((v, i, a) => a.indexOf(v) === i)
            : [...base.keys()];
    for (const i of order) {
        for (const v of candidates(b.args[i] ?? TOP, hints.get(i)).slice(0, 120)) {
            const t = [...base];
            t[i] = v;
            yield t;
        }
    }
}

function hintsOf(node: SerializedConstraint | undefined): Map<number, Dom> {
    const out = new Map<number, Dom>();
    if (!node) return out;
    for (const f of producerFacts(node)) {
        const i = argIndex(f.ref);
        if (i !== undefined) out.set(i, liftPath(f.ref.slice(2), f.dom));
    }
    return out;
}

function resultHint(node: SerializedConstraint | undefined): Dom | undefined {
    if (!node) return undefined;
    const facts = producerFacts(node).filter(f => f.ref[0] === 'result');
    return facts.length
        ? facts.reduce<Dom>((d, f) => meet(d, liftPath(f.ref.slice(1), f.dom)), TOP)
        : undefined;
}

// ---------------------------------------------------------------------------
// The diff
// ---------------------------------------------------------------------------

function diffDescriptors(before: FragmentLike, after: FragmentLike, as: 'input' | 'output'): ContractDiff {
    const answer = as === 'input' ? fragmentImplies(before, after) : fragmentImplies(after, before);
    const position: DiffPosition =
        answer.verdict === 'implies'
            ? {position: 'value', band: 'value', verdict: 'compatible'}
            : answer.verdict === 'does-not-imply'
              ? {
                    position: 'value',
                    band: 'value',
                    verdict: 'breaking',
                    direction: as === 'input' ? 'narrowed-input' : 'widened-output',
                    witness: {value: answer.witness},
                }
              : {position: 'value', band: 'value', verdict: 'unknown', reason: answer.reason};
    return {verdict: overall([position]), positions: [position]};
}

const UNPROVED_CLOSURE =
    'a closure is never proved (it carries no data to read), and no candidate call refused by it was accepted by every check of the other side';

function inputPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    // A new version that was never installed refuses nothing (DEC-120).
    if (!enforced(after)) return [];
    const count = positionCount(before, after);
    const reading = inputReading(before, count);
    const producerClauses = enforced(before) ? producerRelations(before.requires) : [];
    const base = baseArgs(reading, before, count);
    const out: DiffPosition[] = [];

    const search = (rejects: (args: unknown[]) => Tri, hints: Map<number, Dom>, focus?: number) => {
        let tries = 0;
        for (const t of argTuples(reading, base, hints, focus)) {
            if (++tries > MAX_TRIES) break;
            const args = trim(t, before.arity);
            if (inputAccepts(before, args) === true && rejects(args) === true) return args;
        }
        return undefined;
    };

    for (let i = 0; i < count; i++) {
        const p = after.params[i];
        if (!p) continue;
        const position = `params[${i}]`;
        const consumer = paramDom(p, 'consumer');
        const producer = reading.args[i];
        if (!p.closures && subset(producer, consumer)) {
            out.push({position, band: 'params', index: i, verdict: 'compatible'});
            continue;
        }
        const witness = search(
            args => {
                const accepted = positionAccepts(p, args[i]);
                return accepted === undefined ? undefined : !accepted;
            },
            new Map([[i, consumer]]),
            i,
        );
        out.push(
            witness
                ? {
                      position,
                      band: 'params',
                      index: i,
                      verdict: 'breaking',
                      direction: 'narrowed-input',
                      witness: {args: witness},
                  }
                : {
                      position,
                      band: 'params',
                      index: i,
                      verdict: 'unknown',
                      reason: p.closures
                          ? `${UNPROVED_CLOSURE} (a hand-written check runs at this position)`
                          : unknownReason(producer, consumer),
                  },
        );
    }

    // The new signature (DEC-115): a new version that refuses extra arguments refuses an old call that passes
    // one past its arity. Proved when every examined position past it reads only `undefined` for old callers
    // (past an old signature that refused extra arguments, every later position does too, so the examined
    // ones are all of them); otherwise a witness is an old call with a present argument there.
    if (after.extraArgs === 'refuse' && count > after.arity) {
        const past = reading.args.slice(after.arity);
        if (past.every(d => subset(d, absent()))) {
            out.push({position: 'signature', band: 'signature', index: after.arity, verdict: 'compatible'});
        } else {
            const witness = search(args => !signatureHolds(after, args), new Map(), after.arity);
            out.push(
                witness
                    ? {
                          position: 'signature',
                          band: 'signature',
                          index: after.arity,
                          verdict: 'breaking',
                          direction: 'narrowed-input',
                          witness: {args: witness},
                      }
                    : {
                          position: 'signature',
                          band: 'signature',
                          index: after.arity,
                          verdict: 'unknown',
                          reason: `not proved: an old caller may pass an argument past the new signature (${after.arity}), and no candidate old call that does was found`,
                      },
            );
        }
    }

    after.requires.forEach((c, j) => {
        const position = `requires[${j}]`;
        if ('relation' in c && proves(c.relation, reading, producerClauses, !c.capture)) {
            out.push({position, band: 'requires', index: j, verdict: 'compatible'});
            return;
        }
        const node = 'relation' in c ? c.relation : undefined;
        const witness = search(args => {
            const held = preHolds(c, args);
            return held === undefined ? undefined : !held;
        }, hintsOf(node));
        out.push(
            witness
                ? {
                      position,
                      band: 'requires',
                      index: j,
                      verdict: 'breaking',
                      direction: 'narrowed-input',
                      witness: {args: witness},
                  }
                : {
                      position,
                      band: 'requires',
                      index: j,
                      verdict: 'unknown',
                      reason: node
                          ? 'not proved: no clause of the old contract has the same normal form, and what this clause reads is not contained in what the old contract states; no candidate call it refuses passed every old check'
                          : UNPROVED_CLOSURE,
                  },
        );
    });
    return out;
}

function outputPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    // An old version that was never installed guaranteed nothing (DEC-120).
    if (!enforced(before)) return [];
    if (!before.returns && before.ensures.length === 0) return [];
    const count = positionCount(before, after);
    const old = inputReading(before, count);
    // What old callers pass, met with what the new version admits: each is what its enforcement lets through.
    const next = inputReading(after, count);
    // The calls both contracts accept, at entry; then what the body may leave of them.
    const entry: Bindings = {args: old.args.map((d, i) => meet(d, next.args[i] ?? TOP)), result: TOP};
    // No call both versions accept: no old caller reaches the new body, so no old guarantee is relied on.
    if (entry.args.some(d => isEmpty(d))) {
        const vacuous = (position: string, band: DiffBand, index?: number): DiffPosition => ({
            position,
            band,
            ...(index !== undefined ? {index} : {}),
            verdict: 'compatible',
        });
        return [
            ...(before.returns ? [vacuous('returns', 'returns')] : []),
            ...before.ensures.map((_c, j) => vacuous(`ensures[${j}]`, 'ensures', j)),
        ];
    }
    // A new version that was never installed guarantees nothing about its result (DEC-120).
    const guaranteed = enforced(after);
    const reading: Bindings = {
        args: entry.args.map(afterBody),
        result: guaranteed ? readStack(after.returns ?? []) : TOP,
    };
    if (guaranteed)
        after.ensures.forEach(
            c => 'relation' in c && producerFacts(c.relation).forEach(f => applyFact(reading, f)),
        );
    const producerClauses = guaranteed ? producerRelations(after.ensures) : [];
    const base = trim(baseArgs(entry, before, count), before.arity);
    const baseOk = inputAccepts(before, base) === true && inputAccepts(after, base) === true;

    const search = (
        rejects: (result: unknown, args: unknown[]) => Tri,
        hint: Dom | undefined,
        argHints: Map<number, Dom>,
    ) => {
        if (!baseOk && argHints.size === 0) return undefined;
        let tries = 0;
        const tuples = [...argTuples(entry, base, argHints)].slice(0, 40);
        for (const t of tuples) {
            const args = trim(t, before.arity);
            if (inputAccepts(before, args) !== true || inputAccepts(after, args) !== true) continue;
            for (const result of candidates(reading.result, hint).slice(0, 200)) {
                if (++tries > MAX_TRIES * 2) return undefined;
                if (outputHolds(after, result, args) === true && rejects(result, args) === true)
                    return {result, args};
            }
        }
        return undefined;
    };

    const out: DiffPosition[] = [];
    if (before.returns) {
        const consumer = readStack(before.returns);
        if (subset(reading.result, consumer)) {
            out.push({position: 'returns', band: 'returns', verdict: 'compatible'});
        } else {
            const pred = stackPredicate(before.returns);
            const witness = pred
                ? search(
                      result => {
                          const held = run(pred, result);
                          return held === undefined ? undefined : !held;
                      },
                      consumer,
                      new Map(),
                  )
                : undefined;
            out.push(
                witness
                    ? {
                          position: 'returns',
                          band: 'returns',
                          verdict: 'breaking',
                          direction: 'widened-output',
                          witness,
                      }
                    : {
                          position: 'returns',
                          band: 'returns',
                          verdict: 'unknown',
                          reason: unknownReason(reading.result, consumer),
                      },
            );
        }
    }
    before.ensures.forEach((c, j) => {
        const position = `ensures[${j}]`;
        if ('relation' in c && proves(c.relation, reading, producerClauses, !c.capture)) {
            out.push({position, band: 'ensures', index: j, verdict: 'compatible'});
            return;
        }
        const node = 'relation' in c ? c.relation : undefined;
        const witness = search(
            (result, args) => {
                const held = postHolds(c, result, args);
                return held === undefined ? undefined : !held;
            },
            resultHint(node),
            hintsOf(node),
        );
        out.push(
            witness
                ? {
                      position,
                      band: 'ensures',
                      index: j,
                      verdict: 'breaking',
                      direction: 'widened-output',
                      witness,
                  }
                : {
                      position,
                      band: 'ensures',
                      index: j,
                      verdict: 'unknown',
                      reason: node
                          ? readsOld(node)
                              ? 'not proved: the clause reads Old(...), and each version captures its own snapshot with a closure'
                              : 'not proved: no clause of the new contract has the same normal form, and what this clause reads is not contained in what the new contract guarantees; no candidate result it refuses passed every new check'
                          : UNPROVED_CLOSURE,
                  },
        );
    });
    return out;
}

/** Whether a side's checks are stripped in production: an installed method's `'assert'` trust (DEC-008). */
const stripped = (s: ContractSnapshot, side: 'input' | 'output'): boolean =>
    enforced(s) && s.trust !== undefined && s.trust[side] === 'assert';

/**
 * The trust positions (DEC-120). The other positions compare what each version checks when its checks run; trust
 * says when they run. An `'assert'` check is stripped in production, so:
 *
 * - `trust.input`: the old version's input checks were `'assert'` and the new version's are not. In production an
 *   old caller was refused nothing, so any call the new version refuses breaks one. Breaking with such a call as
 *   the witness, or `unknown` when none is found.
 * - `trust.output`: the new version's output checks are `'assert'` and the old version's were not. In production
 *   nothing checks the new result, so any result the old version's checks refuse may now be returned. Breaking with
 *   such a result for a call both versions accept, or `unknown`.
 *
 * Process configuration is outside the diff: `disableGuardEnforcement()` strips `'guard'` checks, and the `'warn'`
 * violation policy or a suppressing handler lets every violation through, in both versions alike.
 */
/**
 * The effects a new version declares, against the old version's (DEC-139). The declared set is a promise to the
 * caller ("nothing else changes"), so a new version may narrow it, never widen it. Per new capability: an access to a
 * world the old version did not give at all is `breaking` (widened output); places not literally among the old
 * version's (glob containment is not decided) are `unknown`. Declaring effects where the old version stated none adds
 * a promise; stating none where the old one did is `unknown`.
 */
function effectsPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    if (!before.effects) return [];
    if (!after.effects) {
        return [
            {
                position: 'effects',
                band: 'effects',
                verdict: 'unknown',
                reason: 'the old version declares its effects and the new version states none',
            },
        ];
    }
    const placesOf = (scope: EffectCapability['scope']): [string, ReadonlyArray<string> | undefined] => {
        const member = Object.keys(scope)[0];
        const value = (scope as Record<string, unknown>)[member];
        return [member, Array.isArray(value) ? (value as string[]) : undefined];
    };
    const out: DiffPosition[] = [];
    after.effects.forEach((cap, index) => {
        const position = `effects[${index}]`;
        const [member, places] = placesOf(cap.scope);
        let verdict: DiffVerdict | undefined;
        for (const access of cap.access) {
            const giving = before.effects!.filter(
                b => b.world === cap.world && b.access.indexOf(access) !== -1,
            );
            if (giving.length === 0) {
                verdict = 'breaking';
                break;
            }
            const covered = giving.some(b => {
                const [bMember, bPlaces] = placesOf(b.scope);
                if (bMember === 'unscoped') return true;
                return bMember === member && !!places && places.every(p => bPlaces!.indexOf(p) !== -1);
            });
            if (!covered) verdict = 'unknown';
        }
        if (verdict === 'breaking') {
            out.push({position, band: 'effects', index, verdict, direction: 'widened-output'});
        } else if (verdict === 'unknown') {
            out.push({
                position,
                band: 'effects',
                index,
                verdict,
                reason: "the new version's places are not literally among the old version's; whether one pattern contains another is not decided",
            });
        }
    });
    return out;
}

function trustPositions(before: ContractSnapshot, after: ContractSnapshot): DiffPosition[] {
    const out: DiffPosition[] = [];
    const count = positionCount(before, after) + 1;
    const anyCall: Bindings = {args: Array.from({length: count}, () => TOP), result: TOP};

    const checksInput =
        after.params.some(p => !!p) || after.requires.length > 0 || after.extraArgs === 'refuse';
    if (stripped(before, 'input') && !stripped(after, 'input') && enforced(after) && checksInput) {
        let witness: unknown[] | undefined;
        let tries = 0;
        for (const t of argTuples(anyCall, baseArgs(anyCall, after, count), new Map())) {
            if (++tries > MAX_TRIES) break;
            const args = trim(t, 0);
            if (inputAccepts(after, args) === false) {
                witness = args;
                break;
            }
        }
        out.push(
            witness
                ? {
                      position: 'trust.input',
                      band: 'trust',
                      verdict: 'breaking',
                      direction: 'narrowed-input',
                      witness: {args: witness},
                  }
                : {
                      position: 'trust.input',
                      band: 'trust',
                      verdict: 'unknown',
                      reason: "the old version's input checks are 'assert' (stripped in production) and the new version's are not; no call the new version refuses was found",
                  },
        );
    }

    const checksOutput = !!before.returns || before.ensures.length > 0;
    if (stripped(after, 'output') && !stripped(before, 'output') && enforced(before) && checksOutput) {
        const both = (args: unknown[]) =>
            inputAccepts(before, args) === true && inputAccepts(after, args) === true;
        let witness: {result: unknown; args: unknown[]} | undefined;
        let tries = 0;
        for (const t of argTuples(anyCall, baseArgs(anyCall, before, count), new Map())) {
            if (witness || tries > MAX_TRIES) break;
            const args = trim(t, 0);
            if (!both(args)) continue;
            for (const result of candidates(TOP).slice(0, 120)) {
                if (++tries > MAX_TRIES) break;
                if (outputHolds(before, result, args) === false) {
                    witness = {result, args};
                    break;
                }
            }
        }
        out.push(
            witness
                ? {
                      position: 'trust.output',
                      band: 'trust',
                      verdict: 'breaking',
                      direction: 'widened-output',
                      witness,
                  }
                : {
                      position: 'trust.output',
                      band: 'trust',
                      verdict: 'unknown',
                      reason: "the new version's output checks are 'assert' (stripped in production) and the old version's were not; no call both accept with a result the old checks refuse was found",
                  },
        );
    }
    return out;
}

/**
 * The name positions (DEC-125): one `name[i]` per position where the old version declares a name or the new one
 * does. Only declared names take part (a snapshot never records a parsed one). The old name kept is `compatible`;
 * a name added where there was none is `compatible`; the old name renamed or dropped is `breaking`
 * (`renamed-input`, witness `{name: {before, after}}`), since a named caller passes the argument by that name. A
 * reorder that keeps the names reads as two renames: a conservative `breaking`, never a false `compatible`. Under
 * `{calls: 'positional'}` a changed name is `compatible` with the reason `'positional callers'`.
 */
function namePositions(
    before: ContractSnapshot,
    after: ContractSnapshot,
    calls: 'named' | 'positional',
): DiffPosition[] {
    const out: DiffPosition[] = [];
    const count = Math.max(before.params.length, after.params.length);
    for (let i = 0; i < count; i++) {
        const old = before.params[i]?.name;
        const next = after.params[i]?.name;
        if (old === undefined && next === undefined) continue;
        const position = `name[${i}]`;
        if (old === undefined || old === next) {
            out.push({position, band: 'name', index: i, verdict: 'compatible'});
        } else if (calls === 'positional') {
            out.push({position, band: 'name', index: i, verdict: 'compatible', reason: 'positional callers'});
        } else {
            out.push({
                position,
                band: 'name',
                index: i,
                verdict: 'breaking',
                direction: 'renamed-input',
                witness: {name: {before: old, after: next ?? null}},
            });
        }
    }
    return out;
}

/**
 * Whether a change from `before` to `after` is breaking (DEC-113).
 *
 * Each side is a contract — a `contract()` function, a {@link ContractSpec}, a {@link ContractSnapshot} or its
 * parsed JSON (take a method's with `contractSnapshot(Class.prototype, 'method')`) — or, on both sides, a
 * single descriptor (or its JSON, or a stack), compared as an input by default (`{as: 'output'}` for a return).
 * A constructor snapshot (`kind: 'constructor'`) diffs only against another constructor snapshot; a constructor
 * against a function or method throws a `TypeError` (DEC-136). See the module comment for what each position means and how it is decided.
 */
export function contractDiff(
    before: DiffSide,
    after: DiffSide,
    options: ContractDiffOptions = {},
): ContractDiff {
    const fragments = [isFragment(before), isFragment(after)];
    if (fragments[0] || fragments[1]) {
        if (!(fragments[0] && fragments[1])) {
            throw new TypeError('contractDiff: compare two contracts, or two descriptors, not one of each');
        }
        return diffDescriptors(before as FragmentLike, after as FragmentLike, options.as ?? 'input');
    }
    const calls = options.calls ?? 'named';
    if (calls !== 'named' && calls !== 'positional') {
        throw new TypeError(`contractDiff: calls must be 'named' or 'positional', received ${String(calls)}`);
    }
    const b = contractSnapshot(before);
    const a = contractSnapshot(after);
    // A constructor and a function or method are different kinds of contract (DEC-136): `new` is not a call, so
    // what one version's callers pass says nothing about the other's. Refused rather than read as a change.
    if (b.kind !== a.kind) {
        const kindOf = (s: ContractSnapshot) =>
            s.kind === 'constructor' ? 'a constructor' : 'a function or method';
        throw new TypeError(
            `contractDiff: cannot compare ${kindOf(b)} with ${kindOf(a)}; diff two constructors, or two functions or methods`,
        );
    }
    const positions = [
        ...inputPositions(b, a),
        ...namePositions(b, a, calls),
        ...outputPositions(b, a),
        ...trustPositions(b, a),
        ...effectsPositions(b, a),
    ];
    if (a.enabledWhen) {
        positions.push({
            position: 'enabledWhen',
            band: 'enabledWhen',
            verdict: 'unknown',
            reason: 'the new version has @EnabledWhen guards: they read object state with a closure, which is never read',
        });
    }
    return {verdict: overall(positions), positions};
}
