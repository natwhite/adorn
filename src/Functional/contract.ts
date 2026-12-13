/**
 * `contract()` — the functional twin of the contract & observation decorators (voice-agent L9, DEC-074).
 *
 * ## Why this exists
 *
 * adorn already gives three decorator jobs a functional form — `@Tool` → `toolSchemaFrom`, the markers →
 * `ToolParamSpec`, per-parameter contracts → `Verify.check`. This is the fourth: `@Contract` + `@Requires`
 * + `@Ensures` + `@Returns` + `@Observe`, available as a function, so a codebase with **zero classes** (an
 * LLM tool-runner, a reducer, a functional service) can enforce a contract on a plain function without a
 * decoration point. It completes the descriptor-first surface; it is not a new paradigm (decorators remain
 * the ergonomic front-end, and are themselves thin adapters over these same descriptors).
 *
 * ## No drift, by construction (DEC-006 / DEC-010)
 *
 * Every check here is the SAME oracle the decorator weave runs — per-parameter and return descriptors via
 * `Verify.check` (the descriptor's own predicate + message), preconditions via {@link evaluatePreconditions},
 * postconditions via {@link evaluatePostconditions}. There is not one re-implemented comparison. `settle`
 * (the shared classifier `@Time`/`@Observe` use) times the call and awaits an async result before the
 * return/postcondition band runs, so `contract()` and the decorator path cannot disagree.
 *
 * ## Enforcement order (matches `@Contract` installed outermost, DEC-043/DEC-015)
 *
 * per-parameter (left to right) → the signature (no argument past `params`, DEC-115) → preconditions → **call**
 * → return descriptor (reified band first, DEC-033) → postconditions. A precondition failure throws before the body runs (no `completed` event); a
 * postcondition failure throws after it returns (a `completed` event, then a `violation`). A throw from the
 * body itself skips the postconditions, exactly as a decorated method does.
 *
 * ## Failure surfacing — routed through the violation policy (DEC-080)
 *
 * A violation is routed through `setViolationPolicy` exactly as the decorator weave routes one, so a
 * functional contract honours `'warn'`/a handler too (the audit's INC-3/INC-4 parity gap). By default it
 * throws a plain `Error` carrying the descriptor's (redacted) message — the same thing `Verify.that` throws;
 * `'warn'` logs and proceeds (into the body for a precondition, returning the settled value for a
 * postcondition); a handler takes control. `ViolationError` stays package-internal (facts reach a consumer
 * through the sink, not a typed catch). When `observe` is set, the structured {@link ViolationFacts} are ALSO
 * emitted as a `violation` event on the installed {@link getObservationSink} **before** the policy runs, so a
 * sink sees every violation regardless of how control flow is routed (seeing ≠ emitting, DEC-036) — via
 * {@link violationFromCheck} for a descriptor failure (L11, what lets a functional refusal be counted like a
 * decorated one).
 */

import type {ConstraintDescriptor, ConstraintParams} from '../Core/Descriptor';
import {Verify} from '../Validation/Verify';
import {evaluatePreconditions} from '../Core/Preconditions';
import {evaluatePostconditions} from '../Core/Postconditions';
import {captureOldState} from '../Core/prestate';
import {reportDiagnostic} from '../Core/diagnostics';
import {assertParameterName} from '../Core/parameterNames';
import {
    checkSlots,
    effectsFailure,
    ensuresFailure,
    judgeEffects,
    judgeEnsures,
    judgeParams,
    judgeRequires,
    judgeReturns,
    judgeSignature,
    paramFailure,
    requiresFailure,
    returnsFailure,
    signatureFailure,
} from './bands';
import {
    argumentsReferenced,
    isBuiltInRelation,
    isDescriptor,
    looksLikeDescriptor,
    notMadeHere,
    relationalPostcondition,
    relationalPrecondition,
} from '../Core/relations';
import {applyViolationPolicy, DEFAULT_TRUST, type ViolationSite} from '../Core/Configuration';
import type {Precondition, Postcondition, EnablednessGuard} from '../Core/ContractRegistry';
import {evaluateEnabledness, enablednessMessage} from '../Core/Enabledness';
import {settle, Settlement} from '../Core/settle';
import {withDuration} from '../Core/clock';
import {ExtraArgs, passedCount, resolveExtraArgs} from '../Core/signature';
import {
    EffectFrame,
    effectFacts,
    effectMessage,
    normaliseEffects,
    type EffectCapability,
    type EffectViolation,
    type NormalEffect,
} from '../Core/effects';
import {
    getObservationSink,
    nextCallId,
    Attributes,
    Observation,
    ObservationCall,
    ViolationFacts,
    RETURN_INDEX,
    SpanKind,
} from '../Core/Observation';
import {askToWrite, getCallRecorder, type BandOutcome, type CallOutcome} from '../Core/callRecorder';

/** Any descriptor. */
type AnyDescriptor = ConstraintDescriptor<ConstraintParams, unknown>;

/**
 * One parameter of the signature (DEC-118): a descriptor, or `{descriptor, optional?, name?}`, the shape `Fields`
 * fields and `toolSchemaFrom` params take. `descriptor` may be a stack (a conjunction, checked in order). An optional
 * slot is satisfied by an absent or `undefined` argument; a present value (`null` included) is checked by the whole
 * stack. A required slot may not follow an optional one. A parameter adorn cannot type further is
 * `Contracts.defined()` (any value except `undefined`). `name` declares the parameter's name (DEC-123): it labels
 * violation messages and facts, keys the snapshot and `toolSchemaForFunction`, and is unique within the signature.
 */
export type ParamSlot =
    | AnyDescriptor
    | {
          readonly descriptor: AnyDescriptor | ReadonlyArray<AnyDescriptor>;
          readonly optional?: boolean;
          readonly name?: string;
      };

/** A slot as enforcement reads it (DEC-118): its stack, whether an absent argument satisfies it, its name (DEC-123). */
export interface Slot {
    readonly stack: ReadonlyArray<AnyDescriptor>;
    readonly optional: boolean;
    /** The declared name (DEC-123), when the slot states one. */
    readonly name?: string;
}

/** A function of any shape — the thing {@link contract} wraps, returning one of the same signature. */
type AnyFn = (...args: any[]) => any;

/**
 * The object form a `requires`/`ensures` entry may take: a predicate of the band's shape plus an optional
 * human `description` and an optional stable `id`. Spec-local (not the registry's `Precondition`/
 * `Postcondition`) so the predicate's `result`/args stay `any` — a caller annotates them without a cast
 * (axiform feedback 2026-10-18 §7) — and so `id` (§5) rides the authoring surface. Normalised to the
 * registry shapes by {@link toPrecondition}/{@link toPostcondition}; the `any`-param predicate is assignable
 * to the registry band's `unknown`-param predicate, so there is no runtime or drift difference.
 */
interface SpecClause<P> {
    readonly predicate: P;
    readonly description?: string;
    readonly id?: string;
}

/**
 * The capturing form of an `ensures` entry (axiform feedback 2026-10-18 §9): a `capture(...args)` run at call
 * ENTRY whose deep-cloned, frozen result is handed to the predicate as a leading `old` — so a postcondition
 * can compare against pre-mutation state that a body-mutating argument would otherwise have overwritten. The
 * predicate reads `(result, old, ...args)`; `old` is typed `any` so the author annotates it (`old: Foo`)
 * without a cast. See `Core/prestate` for the snapshot semantics (cloneable data only; non-cloneable throws).
 */
interface CapturingPostcondition {
    readonly capture: (...args: any[]) => any;
    readonly predicate: (result: any, old: any, ...args: any[]) => boolean;
    readonly description?: string;
    readonly id?: string;
}

/**
 * A REIFIED clause (DEC-098): a descriptor checked against the call's bindings — `{args}` in `requires`,
 * `{result, args, old?}` in `ensures` — instead of a closure. Passed in this form (a built-in `relation.*`
 * clause may also be passed bare), which also takes an `id`, a
 * `description` (defaulting to the relation's own `describe()`), or, in `ensures`, a `capture` whose snapshot
 * the relation reads as `old`.
 */
interface RelationClause {
    readonly relation: AnyDescriptor;
    readonly description?: string;
    readonly id?: string;
}

interface CapturingRelationClause extends RelationClause {
    readonly capture?: (...args: any[]) => any;
}

/**
 * The declarative contract for {@link contract}. Every field is optional. `params` is **positional** and is the
 * function's **signature** (DEC-115): one typed slot per parameter the function accepts (DEC-118), a descriptor or
 * `{descriptor, optional: true}`. A call that passes more arguments than `params` has slots is refused, unless
 * `extraArgs: 'allow'`; an absent `params` is a function that takes no arguments.
 */
export interface ContractSpec {
    /**
     * The signature: one {@link ParamSlot} per parameter, positional. Every slot is typed (DEC-118): a `null`,
     * `undefined` or a hole is refused at declaration; `Contracts.defined()` is the type of a value adorn cannot
     * type further. A trailing `undefined` argument is not counted against the signature.
     */
    readonly params?: ReadonlyArray<ParamSlot>;
    /**
     * Whether a call may pass arguments past `params` (DEC-115). `'refuse'`, the default, refuses such a call in
     * the params band, blaming the caller; `'allow'` passes them through unchecked (a callback handed extra
     * arguments by `Array.prototype.map`, a function that forwards `...rest`).
     */
    readonly extraArgs?: ExtraArgs;
    /**
     * Cross-parameter preconditions, `@Requires`-shaped: `(...args) => boolean`, `{predicate, description?, id?}`,
     * or a relation over `{args}` as `{relation, description?, id?}` (DEC-098). A built-in `RelationContracts`
     * clause may also be passed bare; any other bare descriptor is the `{predicate}` form, called as
     * `predicate(...args)`, exactly as before DEC-098.
     */
    readonly requires?: ReadonlyArray<
        | ((...args: any[]) => boolean)
        | SpecClause<(...args: any[]) => boolean>
        | AnyDescriptor
        | RelationClause
    >;
    /**
     * Postconditions, `@Ensures`-shaped: `(result, ...args) => boolean`, or `{predicate, description?, id?}`.
     * `result` is typed `any` (not the registry band's `unknown`) in BOTH forms, so a caller may annotate it
     * — `(r: Foo) => …` or `{predicate: (r: Foo) => …}` — without a cast (axiform feedback 2026-10-18 §7: the
     * object form formerly reused `Postcondition`'s `result: unknown`, so an annotated predicate that
     * type-checked as a bare function failed to type-check as `{predicate}`). The runtime check is unchanged.
     * A relation over `{result, args, old?}` is accepted too, as `{relation, capture?, description?, id?}`
     * (DEC-098). A built-in `RelationContracts` clause may also be passed bare; any other bare descriptor is the
     * `{predicate}` form, called as `predicate(result, ...args)`, exactly as before DEC-098.
     */
    readonly ensures?: ReadonlyArray<
        | ((result: any, ...args: any[]) => boolean)
        | SpecClause<(result: any, ...args: any[]) => boolean>
        | CapturingPostcondition
        | AnyDescriptor
        | CapturingRelationClause
    >;
    /** Reified return descriptor, `@Returns`-shaped — checked before the closure `ensures`. */
    readonly returns?: AnyDescriptor;
    /**
     * When present, wrap the call in an observation `scope` and emit `completed`/`violation` events. `attributes`
     * (DEC-187) are low-cardinality span attributes carried on the `completed` event, so they land on the one
     * span (DEC-078) — the channel a generated declaration uses to tag a step's span with its own ids (e.g.
     * Hence's `hence.*`), distinct from the disclosure-gated value renderings.
     */
    readonly observe?: {readonly kind?: SpanKind; readonly name?: string; readonly attributes?: Attributes};
    /**
     * The step's effect capabilities (the frame rule, DEC-139): each `{world, access, scope}`. Every capability bag
     * (made by `capabilities()`) the call is handed as a direct argument is guarded, before the preconditions run, and
     * a use outside this set fails the `effects` band, blamed on the callee, even when the body catches the refusal.
     * A bag, or a member of one, found anywhere else in the arguments or on `this` cannot be guarded, so the call
     * fails the `effects` band before it runs (DEC-142); a bag reached through a closure or a module variable is not
     * seen at all. `[]` declares that the step has no effects; an absent `effects` states nothing and is not checked.
     * Runs at every trust level.
     */
    readonly effects?: ReadonlyArray<EffectCapability>;
    /**
     * State-reading enabledness guards — the functional twin of the `@EnabledWhen` method decorator (DEC-089,
     * DEC-192). Each is a predicate `(self, ...args) => boolean` that gates *enabledness*: it returns `true`
     * when the call is enabled in the current state. It is wired through the SAME {@link evaluateEnabledness}
     * oracle the method decorator and the stateful-sequence driver use, so method, functional and fuzzer
     * enabledness cannot drift (DEC-006/DEC-089). An entry is a bare predicate, or `{predicate, description?}`
     * where `description` is the human phrase shown in the "Not enabled" message.
     *
     * At the installed wrapper, `self` is the call's receiver (`this`), exactly as the method decorator binds it
     * — so a disabled free-function call behaves exactly as a disabled method call: a guard that cleanly returns
     * `false` throws a caller-blamed `"Not enabled:"` error routed through the violation policy (`'warn'`/a handler
     * can suppress it and let the call proceed), while a guard that THROWS propagates unchanged as an author defect
     * (the deliberate divergence from `@Requires`). `fuzzSequenceOf` (`adorn/test`) binds `self` to the evolving
     * state argument instead — the `statePosition: 'this'` symmetry of DEC-192. Evaluated LAST in the pre-call gate
     * (after `params`/`requires`), on already-validated arguments; not consulted by `contract.checked` (DEC-192).
     */
    readonly enabledWhen?: ReadonlyArray<
        | ((self: any, ...args: any[]) => boolean)
        | {readonly predicate: (self: any, ...args: any[]) => boolean; readonly description?: string}
    >;
}

/**
 * The band a {@link ContractVerdict} failure occurred in — the enforcement order, minus `'body'` (a throw
 * from the function itself, which is its own verdict arm). `'invariant'` is a construction's field invariant
 * (DEC-129), checked after the constructor body and before `ensures`; a `contract()` function never reports it.
 * `'effects'` (DEC-139) is a use of a capability outside the declared set, or one left pending when the call
 * settled; it is reported before the body arm and the output bands, since a refused use may be why the body threw.
 */
export type VerdictBand = 'params' | 'requires' | 'effects' | 'returns' | 'invariant' | 'ensures';

/**
 * One failing clause in a {@link ContractVerdict}: the value-free {@link ViolationFacts} (including the
 * localized `path` for a compositional descriptor, axiform §4) plus the band, the position WITHIN the band,
 * the clause's declared `id` if any (§5), and the redacted `message` — everything an evidence record needs,
 * as data, with no throw.
 */
export interface VerdictFailure {
    readonly band: VerdictBand;
    /**
     * Position within the band: the argument index for `params`, the clause index for `requires`/`ensures`,
     * `RETURN_INDEX` for the single `returns` descriptor.
     */
    readonly index: number;
    /** The clause's declared `id` (a `{predicate, id}` entry in `requires`/`ensures`), if it carried one. */
    readonly id?: string;
    readonly facts: ViolationFacts;
    /** The redacted message the enforcing form would have thrown. */
    readonly message: string;
}

/**
 * The per-call verdict {@link ContractFn.checked} returns INSTEAD of throwing (axiform feedback 2026-10-18
 * §1/§2) — the structured outcome as data, with NO global state: it never routes through `setViolationPolicy`
 * and never emits to the observation sink. The SAME bands the enforcing {@link contract} runs, surfaced
 * rather than thrown, through the SAME oracles (no drift).
 *
 * - `{ok: true, value, durationMs}` — every band held; `value` is the settled return.
 * - `{ok: false, band: 'params'|'requires'|'returns'|'ensures', index, id?, facts, message, value?, failures?}`
 *   — a contract band failed. The top-level fields are the FIRST failure; `value` is the settled return for a
 *   `returns`/`ensures` failure (the body ran) and ABSENT for a `params`/`requires` failure (the body did not
 *   run). With `{evaluate: 'all'}`, `failures` lists every failure in the evaluated bands (`failures[0]` equals
 *   the top-level fields); without it only the first is reported.
 * - `{ok: false, band: 'body', error, durationMs}` — the function itself threw/rejected; the throw is captured
 *   (never swallowed, never re-thrown), and the `returns`/`ensures` bands are skipped, exactly as enforcement
 *   skips them on a body throw.
 */
export type ContractVerdict<R = unknown> =
    | {readonly ok: true; readonly value: R; readonly durationMs: number}
    | ({
          readonly ok: false;
          readonly durationMs: number;
          readonly value?: R;
          readonly failures?: ReadonlyArray<VerdictFailure>;
      } & VerdictFailure)
    | {readonly ok: false; readonly band: 'body'; readonly error: unknown; readonly durationMs: number};

/**
 * The metadata a {@link contract} wrapper carries about itself, kept in a private store keyed by the returned function
 * ({@link CONTRACT_META}, DEC-160) so the spec is no longer closure-captured and unreadable (voice-agent L19). It
 * makes a functional contract introspectable by exactly the parties the decorator path exposes a class
 * to: `contractSpecOf(fn)` recovers what a function *promises*, and the fuzzer (`@adorn/test`) reads the
 * raw target plus the normalised precondition/postcondition bands so it can fuzz a `contract()` function
 * the way `fuzzMethod` fuzzes a decorated one — checking the bands as an independent oracle (DEC-034).
 */
export interface ContractMeta {
    /**
     * The declaration as written — what {@link contractSpecOf} hands back for introspection. Around another
     * `contract()` function it is the outer spec; every other field is the composed contract (DEC-118).
     */
    readonly spec: ContractSpec;
    /**
     * The unwrapped function, so a driver can invoke it without the wrapper's own enforcement in the way (the
     * innermost one, when `contract()` wraps a `contract()` function).
     */
    readonly target: AnyFn;
    /** The `requires` band, normalised to {@link Precondition}s (the same the wrapper enforces). */
    readonly pres: ReadonlyArray<Precondition>;
    /** The `ensures` band, normalised to {@link Postcondition}s (the same the wrapper enforces). */
    readonly posts: ReadonlyArray<Postcondition>;
    /**
     * The `enabledWhen` band, normalised to {@link EnablednessGuard}s (DEC-192) — the same guards the wrapper
     * evaluates and that `fuzzSequenceOf` reads off a `contract()` function to decide which commands are enabled.
     */
    readonly guards: ReadonlyArray<EnablednessGuard>;
    /** The signature's slots, normalised (DEC-118): what the params band enforces. */
    readonly slots: ReadonlyArray<Slot>;
    /** The signature's length and what a call past it gets (DEC-115). */
    readonly signature: {readonly max: number; readonly extraArgs: ExtraArgs};
    /** The return descriptor stack (empty when the result is not checked by a descriptor). */
    readonly returns: ReadonlyArray<AnyDescriptor>;
    /** The `requires`/`ensures` entries as written, index-aligned with `pres`/`posts` (a snapshot reads a bare one). */
    readonly entries: {readonly requires: ReadonlyArray<unknown>; readonly ensures: ReadonlyArray<unknown>};
    /**
     * The declared effect capabilities, normalised (DEC-139); absent when the contract states none. Around another
     * `contract()` function: the one declared set when only one side declares; absent when both do and differ (the
     * frame enforced is then both sets in turn, which one list cannot state).
     */
    readonly effects?: ReadonlyArray<NormalEffect>;
}

/** Two declared sets as one list: equal when their JSON is (the normal form sorts access). */
function composeEffects(
    outer: ReadonlyArray<NormalEffect> | undefined,
    inner: ReadonlyArray<NormalEffect> | undefined,
): ReadonlyArray<NormalEffect> | undefined {
    if (!outer) return inner;
    if (!inner) return outer;
    return JSON.stringify(outer) === JSON.stringify(inner) ? outer : undefined;
}

/** Whether every descriptor of a stack accepts `undefined` (each predicate is derived from data, so it is pure). */
function acceptsUndefined(stack: ReadonlyArray<AnyDescriptor>): boolean {
    return stack.every(d => {
        try {
            return d.predicate(undefined) === true;
        } catch {
            return false;
        }
    });
}

/**
 * One position of two nested contracts, exactly. A slot accepts `v` when it is optional and `v` is `undefined`, or
 * its stack accepts `v`; the conjunction of two is a slot again: both stacks in order, optional exactly when
 * `undefined` passes both sides. A present value then meets both stacks, as at run time; and when the composed slot
 * is not optional, some side refuses `undefined` with its stack, so the composed stack refuses it too. A missing
 * side (a position past an allowing signature's slots) accepts anything.
 */
function composeSlot(outer: Slot | undefined, inner: Slot | undefined): Slot | undefined {
    if (!outer) return inner;
    if (!inner) return outer;
    const optional =
        (outer.optional || acceptsUndefined(outer.stack)) &&
        (inner.optional || acceptsUndefined(inner.stack));
    // The name a caller of the composed function uses is the outer one; the inner one stands when the outer has none.
    const name = outer.name ?? inner.name;
    return Object.freeze({
        stack: Object.freeze([...outer.stack, ...inner.stack]),
        optional,
        ...(name !== undefined ? {name} : {}),
    });
}

/**
 * The contract a `contract()` wrapper around another `contract()` function enforces (FINAL-REVIEW-A F2c, DEC-118):
 * the conjunction, since a call reaches the body only through both. Preconditions run outer then inner, so their
 * order is kept; postconditions and return checks run inner then outer. The signature accepts a call when each
 * side does: under two exact signatures the shorter one, under one exact signature that one, and when both allow
 * extra arguments, the longer one, with extra arguments allowed. The raw `target` is the innermost function.
 */
function composeMeta(outer: ContractMeta, inner: ContractMeta): ContractMeta {
    const o = outer.signature;
    const i = inner.signature;
    const refusing = [o, i].filter(s => s.extraArgs === 'refuse');
    const signature = refusing.length
        ? {max: Math.min(...refusing.map(s => s.max)), extraArgs: 'refuse' as const}
        : {max: Math.max(o.max, i.max), extraArgs: 'allow' as const};
    const longest = Math.max(outer.slots.length, inner.slots.length);
    const width = refusing.length ? signature.max : longest;
    // A slot past the composed exact signature is dropped, which is sound only when absence satisfies it: in every
    // call the signature accepts, that argument is `undefined`. A required slot whose stack refuses `undefined`
    // there refuses every call, so the composed contract would claim calls the nested wrappers refuse (FINAL2-A F1).
    for (let k = width; k < longest; k++) {
        for (const [side, slot] of [
            ['outer', outer.slots[k]],
            ['inner', inner.slots[k]],
        ] as const) {
            if (!slot || slot.optional || acceptsUndefined(slot.stack)) continue;
            throw new TypeError(
                `adorn: contract() around a contract() function accepts no call: the ${side} contract requires ` +
                    `argument ${k}, but the composed signature takes at most ${width} argument${width === 1 ? '' : 's'}, ` +
                    `so argument ${k} must be absent. Give the other contract a slot for it, make the ${side} slot ` +
                    "optional, or pass extraArgs: 'allow' on the contract with the shorter signature (DEC-118).",
            );
        }
    }
    const slots: Slot[] = [];
    for (let k = 0; k < width; k++) {
        const slot = composeSlot(outer.slots[k], inner.slots[k]);
        if (slot) slots.push(slot);
    }
    const composed: ContractMeta = {
        spec: outer.spec,
        target: inner.target,
        pres: [...outer.pres, ...inner.pres],
        posts: [...inner.posts, ...outer.posts],
        guards: [...outer.guards, ...inner.guards],
        slots: Object.freeze(slots),
        signature,
        returns: [...inner.returns, ...outer.returns],
        entries: {
            requires: [...outer.entries.requires, ...inner.entries.requires],
            ensures: [...inner.entries.ensures, ...outer.entries.ensures],
        },
    };
    const effects = composeEffects(outer.effects, inner.effects);
    if (effects) (composed as {effects?: ReadonlyArray<NormalEffect>}).effects = effects;
    // An outer clause may read a position the inner signature refuses: the same defect, on the composed signature.
    if (signature.extraArgs === 'refuse') {
        refuseReadsPastSignature(
            composed.pres,
            composed.posts,
            signature.max,
            'contract() around a contract() function',
        );
    }
    return composed;
}

/**
 * Where {@link ContractMeta} is kept: a module-private store keyed by the wrapper (DEC-160, Hence REVIEW-45 findings 1
 * and 2). It used to be a configurable property of the wrapper, which the code that made the wrapper could find with
 * `Object.getOwnPropertySymbols` and rewrite: a `returns` list spliced after the first call, a `target` swapped for a
 * decoy the fuzzer then ran. A `WeakMap` no code outside this module can reach holds it instead, and every entry is
 * frozen through (`freezeMeta`), so what the fuzzer, a snapshot, the docs and a record's contract digest read is what
 * the wrapper enforces, from `contract()` on.
 */
const CONTRACT_META = new WeakMap<object, ContractMeta>();

/**
 * Freeze a meta through every level Adorn made (DEC-160): the meta, its band lists and each clause in them, the
 * `entries` lists (copies of the spec's, so the caller's own arrays stay theirs), the signature, the slots and effects.
 * A descriptor is already frozen (`createDescriptor`); a consumer's predicate function and the `spec` object as written
 * are the consumer's and are not frozen (nothing that checks or describes the contract reads them after this).
 */
function freezeMeta(meta: ContractMeta): ContractMeta {
    const clauses = <T extends object>(list: ReadonlyArray<T>): ReadonlyArray<T> =>
        Object.freeze(list.map(c => (c && typeof c === 'object' ? Object.freeze(c) : c)));
    return Object.freeze({
        ...meta,
        pres: clauses(meta.pres),
        posts: clauses(meta.posts),
        guards: clauses(meta.guards),
        slots: Object.freeze([...meta.slots]),
        signature: Object.freeze({...meta.signature}),
        returns: Object.freeze([...meta.returns]),
        entries: Object.freeze({
            requires: Object.freeze([...meta.entries.requires]),
            ensures: Object.freeze([...meta.entries.ensures]),
        }),
        ...(meta.effects ? {effects: Object.freeze([...meta.effects])} : {}),
    });
}

/**
 * Recover the full {@link ContractMeta} of a {@link contract} wrapper, or `undefined` for any other value.
 * Package-internal (the raw `target` is not something a downstream consumer needs); the fuzzer reads it. The meta is
 * frozen through, and is the one the wrapper enforces (DEC-160).
 */
export function contractMetaOf(fn: unknown): ContractMeta | undefined {
    return typeof fn === 'function' ? CONTRACT_META.get(fn) : undefined;
}

/**
 * The function a {@link contract} wrapper wraps, with no band enforced, or `undefined` for any other value (DEC-179). What
 * a fuzzer runs (DEC-034); a verifier that calls a fuzz case again calls the same. On `adorn/introspection`.
 */
export function contractTargetOf(fn: unknown): ((...args: unknown[]) => unknown) | undefined {
    return contractMetaOf(fn)?.target as ((...args: unknown[]) => unknown) | undefined;
}

/**
 * Recover the {@link ContractSpec} a {@link contract} wrapper enforces — what the function *promises* —
 * or `undefined` if `fn` was not produced by `contract()`. The public half of {@link contractMetaOf}: it
 * closes voice-agent L19's "the spec is closure-captured and unreadable by anyone, adorn's own fuzzer
 * included" — a consumer holding only the wrapped function can now read its contract back.
 */
export function contractSpecOf(fn: unknown): ContractSpec | undefined {
    return contractMetaOf(fn)?.spec;
}

/**
 * The {@link ContractMeta} a spec declares, normalised exactly as {@link contract} normalises it (its slots refused
 * or accepted by the same rules), with no function wrapped: what `contractSnapshot(spec)` reads. Package-internal.
 */
export function contractMetaOfSpec(spec: ContractSpec, where: string): ContractMeta {
    return metaOf(spec, undefined, where);
}

/** The meta of `contract(spec, fn)` before it is composed with an inner contract's and frozen. */
function declareOwn(spec: ContractSpec, fn: AnyFn): ContractMeta {
    return metaOf(spec, fn, 'contract()');
}

/**
 * The spec's fields, each read once (DEC-164). A spec is the consumer's object: a getter on it could answer the bands
 * one list and the snapshot another (`requires` was read once for the bands and again for `entries`, which the
 * snapshot reads). Every field is read here, once, and the `requires`/`ensures` lists copied, so everything built from
 * the spec is built from one reading.
 */
function readSpec(spec: ContractSpec, where: string): ContractSpec {
    if (spec === null || typeof spec !== 'object')
        throw new TypeError(
            `${where}: the spec must be an object, received ${spec === null ? 'null' : typeof spec}`,
        );
    const list = <T>(v: ReadonlyArray<T> | undefined): ReadonlyArray<T> | undefined =>
        Array.isArray(v) ? Object.freeze(Array.from(v as ReadonlyArray<T>)) : v;
    const {params, extraArgs, requires, ensures, returns, observe, effects, enabledWhen} = spec;
    const read: {-readonly [K in keyof ContractSpec]: ContractSpec[K]} = {};
    if (params !== undefined) read.params = params;
    if (extraArgs !== undefined) read.extraArgs = extraArgs;
    if (requires !== undefined) read.requires = list(requires);
    if (ensures !== undefined) read.ensures = list(ensures);
    if (returns !== undefined) read.returns = returns;
    if (observe !== undefined) read.observe = observe;
    if (effects !== undefined) read.effects = effects;
    if (enabledWhen !== undefined) read.enabledWhen = list(enabledWhen);
    return Object.freeze(read);
}

/**
 * The `returns` band (DEC-164): a descriptor this copy of adorn made, or nothing. It was taken as written, unchecked, so
 * a copy of a real descriptor with its `predicate` replaced was the check while its `toJSON` described the real one to
 * the snapshot, the digest, the docs and the fuzzer (Hence REVIEW-46 finding 1).
 */
function returnsOf(returns: unknown, where: string): ReadonlyArray<AnyDescriptor> {
    if (!returns) return [];
    if (isDescriptor(returns)) return [returns];
    if (looksLikeDescriptor(returns)) throw notMadeHere(`${where}: returns`);
    throw new TypeError(
        `${where}: returns must be a constraint descriptor (e.g. NumberContracts.GreaterThanEqual(0)); a closure ` +
            'postcondition goes in ensures (DEC-164)',
    );
}

/** The meta a spec declares, read once (DEC-164): `fn` is the wrapped function, absent for a spec alone. */
function metaOf(spec: ContractSpec, fn: AnyFn | undefined, where: string): ContractMeta {
    const read = readSpec(spec, where);
    const pres = (read.requires || []).map(toPrecondition);
    const posts = (read.ensures || []).map(toPostcondition);
    const guards = (read.enabledWhen || []).map(e => toGuard(e, where));
    const {slots, max, extraArgs, effects} = declare(read, fn, where, pres, posts);
    return {
        spec,
        target: fn ?? (() => undefined),
        pres,
        posts,
        guards,
        slots,
        signature: {max, extraArgs},
        returns: returnsOf(read.returns, where),
        entries: {requires: read.requires ?? [], ensures: read.ensures ?? []},
        ...(effects ? {effects} : {}),
    };
}

/** A bare entry shaped like a descriptor that adorn did not make is refused, not run as a closure (DEC-164). */
function refuseCopiedDescriptor(entry: unknown, where: string): void {
    if (looksLikeDescriptor(entry)) throw notMadeHere(where);
    if (entry && typeof entry === 'object' && 'relation' in entry) {
        const relation = (entry as {relation?: unknown}).relation;
        if (!isDescriptor(relation) && looksLikeDescriptor(relation)) throw notMadeHere(`${where}: relation`);
    }
}

const toPrecondition = (entry: NonNullable<ContractSpec['requires']>[number]): Precondition => {
    if (typeof entry === 'function') return {predicate: entry};
    refuseCopiedDescriptor(entry, 'contract() requires');
    // A descriptor also has a `predicate`. Only a built-in `relation.*` one is a bare relation; any other keeps
    // its pre-DEC-098 meaning, a `{predicate}` clause called as `predicate(...args)` (a consumer's relation is
    // passed as `{relation: d}`).
    if (isBuiltInRelation(entry)) return relationalPrecondition(entry, {}, 'contract() requires');
    if ('relation' in entry) {
        return relationalPrecondition(
            entry.relation,
            {description: entry.description, id: entry.id},
            'contract() requires',
        );
    }
    return {predicate: entry.predicate, description: entry.description, id: entry.id};
};

const toPostcondition = (entry: NonNullable<ContractSpec['ensures']>[number]): Postcondition => {
    if (typeof entry === 'function') return {predicate: entry};
    refuseCopiedDescriptor(entry, 'contract() ensures');
    // As in `toPrecondition`: any other bare descriptor stays a `{predicate}` clause, `predicate(result, ...args)`.
    if (isBuiltInRelation(entry)) return relationalPostcondition(entry, {}, 'contract() ensures');
    if ('relation' in entry) {
        return relationalPostcondition(
            entry.relation,
            {description: entry.description, id: entry.id, capture: entry.capture},
            'contract() ensures',
        );
    }
    const capture = 'capture' in entry ? entry.capture : undefined;
    return {
        predicate: entry.predicate,
        description: entry.description,
        id: entry.id,
        ...(capture ? {capture} : {}),
    };
};

/**
 * Normalise one `enabledWhen` entry (DEC-192) to an {@link EnablednessGuard} — a bare `(self, ...args) => boolean`
 * predicate, or `{predicate, description?}`. The `band: 'enabledness'` tag makes it the SAME stored shape the
 * `@EnabledWhen` decorator records, so {@link evaluateEnabledness} (and the sequence driver) read one kind of guard.
 */
const toGuard = (
    entry: NonNullable<ContractSpec['enabledWhen']>[number],
    where: string,
): EnablednessGuard => {
    if (typeof entry === 'function') return {predicate: entry, band: 'enabledness'};
    if (entry === null || typeof entry !== 'object' || typeof entry.predicate !== 'function') {
        throw new TypeError(
            `${where}: enabledWhen expects a (self, ...args) => boolean predicate or {predicate, description?}`,
        );
    }
    return {
        predicate: entry.predicate,
        ...(entry.description !== undefined ? {description: entry.description} : {}),
        band: 'enabledness',
    };
};

function effectHandle(effect: EffectCapability): string {
    return effect.id || `${effect.world}:${[...effect.access].join('+')}`;
}

function makeObservation(
    observe: {kind?: SpanKind; name?: string},
    fn: AnyFn,
    effects: ReadonlyArray<EffectCapability> | undefined,
): Observation {
    const name = observe.name || fn.name || 'anonymous';
    const dot = name.indexOf('.');
    // The declared effects' handles (DEC-187), so a sink can source `hence.effects` from the capabilities adorn
    // already holds. Each is the capability's `id`, or `world:access` when it declared none. Absent when the step
    // declared no effects; the full structured capabilities stay on the contract snapshot.
    const handles = effects && effects.length ? effects.map(effectHandle) : undefined;
    return {
        owner: dot > 0 ? name.slice(0, dot) : '',
        member: dot > 0 ? name.slice(dot + 1) : name,
        name,
        isStatic: false,
        detail: 'always',
        kind: observe.kind || 'internal',
        parameters: [],
        ...(handles ? {effects: handles} : {}),
    };
}

// ---------------------------------------------------------------------------
// Per-call verdict (axiform §1): the shared failure builders + the pure evaluator `contract.checked` uses.
//
// Both the enforcing path (below) and `contract.checked` construct their failures HERE, so a verdict's
// facts/message/band/index/id are byte-identical to what enforcement emits and throws — the no-drift
// guarantee extends past the shared `Verify.check`/`evaluatePreconditions`/`evaluatePostconditions` oracles to
// the failure DATA itself. Only the SURFACING differs: enforcement emits + routes through the violation policy
// (may throw); `checked` records into the verdict and never touches global state.
// ---------------------------------------------------------------------------

/** How to give a slot a type, shared by every slot refusal (DEC-118). */
const SLOT_FIX =
    'give the slot a descriptor that states its type, such as Contracts.number.finite(), Contracts.string.str(), ' +
    'Contracts.object({...}) or Contracts.func(), or Contracts.defined() for a value adorn cannot type (any value ' +
    'except undefined)';

/** The keys a slot object may have. `description` and `default` are refused: no projection reads them here. */
const SLOT_KEYS = new Set(['descriptor', 'optional', 'name']);

/**
 * Read slot `i` (DEC-118): a descriptor, or `{descriptor, optional?}` whose `descriptor` is one descriptor or a
 * non-empty stack of them. Anything else is a declaration error, so a malformed slot is never reported at call time
 * (a closure slot used to fail on the first call with `constraint.predicate is not a function`).
 */
function slotAt(params: ReadonlyArray<unknown>, i: number, where: string): Slot {
    const at = `${where}: params[${i}]`;
    if (!(i in params)) {
        throw new TypeError(`${at} is a hole. Every parameter is typed (DEC-118): ${SLOT_FIX}.`);
    }
    const slot = params[i];
    if (slot === null) {
        throw new TypeError(
            `${at} is null. Every parameter is typed (DEC-118): ${SLOT_FIX}. A null slot accepted any value, ` +
                'undefined included; {descriptor: Contracts.defined(), optional: true} keeps exactly that meaning.',
        );
    }
    if (slot === undefined)
        throw new TypeError(`${at} is undefined. Every parameter is typed (DEC-118): ${SLOT_FIX}.`);
    if (isDescriptor(slot)) return {stack: [slot], optional: false};
    if (looksLikeDescriptor(slot)) throw notMadeHere(at);
    if (typeof slot === 'function') {
        throw new TypeError(
            `${at} is a function, not a descriptor. A slot is data, not a predicate (DEC-010, DEC-118): ${SLOT_FIX}. ` +
                'A parameter that is itself a function is Contracts.func().',
        );
    }
    if (Array.isArray(slot)) {
        throw new TypeError(
            `${at} is an array. A stack of descriptors at one position is written {descriptor: [a, b]} (DEC-118).`,
        );
    }
    if (typeof slot !== 'object') {
        throw new TypeError(`${at} is ${typeof slot}, not a descriptor (DEC-118): ${SLOT_FIX}.`);
    }
    for (const key of Object.keys(slot)) {
        if (!SLOT_KEYS.has(key)) {
            const why =
                key === 'description' || key === 'default'
                    ? `nothing reads a slot's ${key} from a contract() spec, so it would be a claim no projection honours`
                    : 'a slot is {descriptor, optional?, name?}';
            throw new TypeError(`${at} has the key '${key}': ${why} (DEC-118).`);
        }
    }
    const {descriptor, optional, name} = slot as {descriptor?: unknown; optional?: unknown; name?: unknown};
    if (optional !== undefined && typeof optional !== 'boolean') {
        throw new TypeError(`${at}.optional must be a boolean, received ${typeof optional} (DEC-118).`);
    }
    if (name !== undefined) assertParameterName(name, `${at}.name`);
    const stack: unknown[] = Array.isArray(descriptor) ? [...descriptor] : [descriptor];
    if (stack.length === 0) {
        throw new TypeError(
            `${at}.descriptor is an empty stack, which types nothing (DEC-118): ${SLOT_FIX}.`,
        );
    }
    stack.forEach((d, k) => {
        if (!isDescriptor(d)) {
            const name = Array.isArray(descriptor) ? `${at}.descriptor[${k}]` : `${at}.descriptor`;
            if (looksLikeDescriptor(d)) throw notMadeHere(name);
            throw new TypeError(`${name} is not a descriptor (DEC-118): ${SLOT_FIX}.`);
        }
    });
    return {
        stack: stack as AnyDescriptor[],
        optional: optional === true,
        ...(name !== undefined ? {name: name as string} : {}),
    };
}

/**
 * The slots a spec declares (DEC-118), normalised once at declaration: what both enforcement loops, the verdict
 * loop, the snapshot and the fuzzer read, so the three cannot drift. A required slot after an optional one is
 * refused: positionally, a slot after an omitted one can be reached only by passing `undefined` explicitly, so
 * "optional" in the middle of a list would only mean "accepts undefined" (TypeScript refuses `?` there too, TS1016).
 */
function slotsOf(spec: ContractSpec, where: string): ReadonlyArray<Slot> {
    const params: unknown = spec.params ?? [];
    if (!Array.isArray(params)) {
        throw new TypeError(`${where}: params must be an array of slots, one per parameter (DEC-118)`);
    }
    const slots: Slot[] = [];
    let firstOptional = -1;
    const named = new Map<string, number>();
    for (let i = 0; i < params.length; i++) {
        const slot = slotAt(params, i, where);
        if (slot.name !== undefined) {
            const first = named.get(slot.name);
            if (first !== undefined) {
                throw new TypeError(
                    `${where}: params[${first}] and params[${i}] are both named '${slot.name}'. A declared name is ` +
                        'unique within a signature (DEC-123): rename one.',
                );
            }
            named.set(slot.name, i);
        }
        if (slot.optional) {
            if (firstOptional < 0) firstOptional = i;
        } else if (firstOptional >= 0) {
            throw new TypeError(
                `${where}: params[${i}] is required but follows the optional params[${firstOptional}]. A caller can ` +
                    `omit only trailing arguments: move params[${i}] before params[${firstOptional}], or make it ` +
                    'optional (DEC-118).',
            );
        }
        slots.push(
            Object.freeze({
                stack: Object.freeze([...slot.stack]),
                optional: slot.optional,
                ...(slot.name !== undefined ? {name: slot.name} : {}),
            }),
        );
    }
    return Object.freeze(slots);
}

/**
 * Refuse a reified clause that reads an argument past an exact signature (FINAL-REVIEW-B F4b, DEC-118). Under
 * `extraArgs: 'refuse'` such an argument is `undefined` in every accepted call, so the clause is decided by absence
 * alone: `GreaterThan(Arg(1), 0)` on a one-parameter signature refuses every call. A closure clause cannot be read,
 * and a consumer's relation reports no references, so only the built-in vocabulary is checked.
 */
function refuseReadsPastSignature(
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
    max: number,
    where: string,
): void {
    for (const [band, clauses] of [
        ['requires', pres],
        ['ensures', posts],
    ] as const) {
        clauses.forEach((clause, j) => {
            if (!clause.relation) return;
            const past = argumentsReferenced(clause.relation).find(i => i >= max);
            if (past === undefined) return;
            throw new TypeError(
                `${where}: ${band}[${j}] reads Arg(${past}), but the signature has ${max} parameter${max === 1 ? '' : 's'} ` +
                    'and refuses extra arguments, so that argument is undefined in every call the contract accepts ' +
                    `(DEC-115, DEC-118). Give argument ${past} a params slot, or pass extraArgs: 'allow'.`,
            );
        });
    }
}

/** What a spec declares about its parameters, read once when a function is wrapped. */
interface Declared {
    readonly slots: ReadonlyArray<Slot>;
    readonly max: number;
    readonly extraArgs: ExtraArgs;
    /** The declared effect capabilities (DEC-139), normalised; absent when the spec states none. */
    readonly effects?: ReadonlyArray<NormalEffect>;
}

/**
 * The signature a spec declares (DEC-115, DEC-118), checked once when the function is wrapped. A function whose
 * `length` (its parameters before the first default or rest) exceeds `params` declares a parameter the
 * contract does not, and every call that passes it would be refused, so that is refused here, naming the fix.
 */
function declare(
    spec: ContractSpec,
    fn: AnyFn | undefined,
    where: string,
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
): Declared {
    const extraArgs = resolveExtraArgs(spec.extraArgs, where);
    const slots = slotsOf(spec, where);
    const max = slots.length;
    if (extraArgs === 'refuse') refuseReadsPastSignature(pres, posts, max, where);
    const effects = spec.effects === undefined ? undefined : normaliseEffects(spec.effects, where);
    const declared = {slots, max, extraArgs, ...(effects ? {effects} : {})};
    if (fn === undefined) return declared;
    if (extraArgs === 'refuse' && typeof fn === 'function' && fn.length > max) {
        throw new TypeError(
            `${where}: ${fn.name || 'the function'} declares ${fn.length} parameter${fn.length === 1 ? '' : 's'} but params has ${max} ` +
                `slot${max === 1 ? '' : 's'}, so every call passing the others would be refused (DEC-115). Give each ` +
                "parameter a params slot (a descriptor, or Contracts.defined() for a value adorn cannot type), or pass extraArgs: 'allow'.",
        );
    }
    // The DEC-086 footgun, as a development diagnostic (not a refusal: a rest parameter has the same `length`, and
    // `length` does not say which one it is). A required slot at or past `length` may be a defaulted parameter,
    // whose slot then refuses `undefined`, so the default can never apply.
    if (typeof fn === 'function' && fn.length < max) {
        const first = slots.findIndex((s, i) => i >= fn.length && !s.optional);
        if (first >= 0) {
            reportDiagnostic(
                'ADN0502',
                `[adorn] ${where}: params[${first}] is required, but ${fn.name || 'the function'} has ` +
                    `${fn.length} parameter${fn.length === 1 ? '' : 's'} before its first default or rest parameter. ` +
                    'If that parameter has a default, its slot refuses undefined, so the default never applies: make ' +
                    'the slot optional ({descriptor, optional: true}) (DEC-118).\n' +
                    '  (adorn development-mode diagnostic; silenced in production / setContractDiagnosticsEnabled(false).)',
            );
        }
    }
    return declared;
}

/**
 * Assemble a failure verdict from the collected failures. `failures[0]` is surfaced at the top level; the full
 * list rides `failures` only in `evaluate:'all'` mode. `ran` distinguishes a post-call failure (the body ran —
 * carry `value`, even when it is `undefined`) from a pre-call one (no body ran, so no value).
 */
function failureVerdict<R>(
    failures: ReadonlyArray<VerdictFailure>,
    ran: boolean,
    value: R | undefined,
    durationMs: number,
    all: boolean,
): ContractVerdict<R> {
    const first = failures[0];
    const verdict: Record<string, unknown> = {
        ok: false,
        band: first.band,
        index: first.index,
        facts: first.facts,
        message: first.message,
    };
    withDuration(verdict, durationMs); // DEC-159: withheld from the code once the settings are locked
    if (first.id !== undefined) verdict.id = first.id;
    if (ran) verdict.value = value;
    if (all) verdict.failures = failures;
    return verdict as ContractVerdict<R>;
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
    !!value &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as {then?: unknown}).then === 'function';

/**
 * The pure per-call evaluator behind {@link ContractFn.checked}. Runs the bands in enforcement order and
 * returns a {@link ContractVerdict} — it NEVER throws for a contract violation, NEVER consults
 * `setViolationPolicy`, and NEVER emits to the observation sink (the "no global state" axiform §1 asks for). A
 * pre-call failure (params/requires) short-circuits the body: the body is never run on input the contract
 * rejects (evidence integrity, and it matches the enforcing path, which throws before the body on a
 * precondition). The settled value/duration come from the shared {@link settle} classifier, so sync and async
 * are classified exactly as `contract()`/`@Time` classify them. An Observable return is out of scope (this
 * form is sync/Promise-oriented): the stream passes through as the value with the post-bands unchecked.
 */
function evaluateToVerdict<R>(
    fn: AnyFn,
    declared: Declared,
    returns: ReadonlyArray<AnyDescriptor>,
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
    thisArg: unknown,
    args: any[],
    evaluate: 'first' | 'all',
    signature: {readonly max: number; readonly extraArgs: ExtraArgs; readonly name: string},
): ContractVerdict<R> | Promise<ContractVerdict<R>> {
    const all = evaluate === 'all';
    const pre: VerdictFailure[] = [];

    // 0. The frame (DEC-139): every capability bag argument is guarded for this call, before any contract code runs,
    //    so a precondition or an `old` capture is judged too (DEC-142). Here a use outside the declared set is
    //    refused (it throws into the code that made it, and is not done): a verdict never lets one through.
    const effects = declared.effects;
    const frame = effects
        ? new EffectFrame(effects, v => {
              throw new Error(effectMessage(v, effects, signature.name));
          })
        : undefined;
    // The effects failures so far, every one marked reported; empty without a frame.
    const effectsFailures = (): VerdictFailure[] =>
        frame && effects
            ? frame.violations.map((v, i) => {
                  v.reported = true;
                  return effectsFailure(i, v, effects, signature.name);
              })
            : [];
    // A pre-call failure: no body runs, and the frame settles, so a bag a clause kept is refused later.
    const preCall = (failures: ReadonlyArray<VerdictFailure>, report: boolean): ContractVerdict<R> => {
        frame?.close();
        return failureVerdict<R>(failures, false, undefined, 0, report);
    };
    if (frame) {
        args = frame.guardArgs(args, thisArg);
        // A bag the frame cannot guard fails the call before anything runs (DEC-142).
        if (frame.violations.length) {
            const failures = effectsFailures();
            return preCall(all ? failures : failures.slice(0, 1), all);
        }
    }

    // 1. Per-parameter slots (positional, left to right; an absent optional one skipped, DEC-118).
    checkSlots(declared.slots, args, (i, r) => {
        pre.push(paramFailure(i, r, declared.slots[i].name));
        return all;
    });
    if (pre.length && !all) return preCall(pre, false);

    // 1b. The signature (DEC-115): no argument past `params`. Last in the params band, as the check of the first
    //     position past the signature.
    const passed = passedCount(args);
    if (signature.extraArgs === 'refuse' && passed > signature.max) {
        pre.push(signatureFailure(signature.max, passed, signature.name));
        if (!all) return preCall(pre, false);
    }

    // 2. Cross-parameter preconditions — the SAME evaluator enforcement runs. Per-clause in `all` mode (to
    //    report every failing requirement with its index), the batch call in `first` mode (stops at the first,
    //    matching enforcement). `evaluatePreconditions` is total — it catches a predicate throw — so running it
    //    after a param failure in `all` mode is safe. A clause's use outside the declared set is refused, and fails
    //    the effects band before the requires failure it caused (DEC-142).
    if (pres.length) {
        if (all) {
            for (let i = 0; i < pres.length; i++) {
                const rr = evaluatePreconditions([pres[i]], args);
                if (!rr.ok) pre.push(requiresFailure(i, pres[i], rr.error));
            }
            pre.push(...effectsFailures());
        } else {
            const rr = evaluatePreconditions(pres, args);
            const refused = effectsFailures();
            if (refused.length) return preCall(refused.slice(0, 1), false);
            if (!rr.ok) {
                pre.push(requiresFailure(pres.indexOf(rr.failed), rr.failed, rr.error));
                return preCall(pre, false);
            }
        }
    }

    // A pre-call failure (reachable only in `all` mode here — `first` mode returned above): do NOT run the body.
    if (pre.length) return preCall(pre, all);

    // Pre-state snapshot (axiform §9), captured BEFORE the body so a postcondition's `old` is entry-state. A
    // capture's use outside the declared set fails the call before the body runs (DEC-142).
    let olds: ReadonlyArray<unknown> | undefined;
    try {
        olds = posts.length ? captureOldState(posts, args) : undefined;
    } catch (error) {
        // A capture's throw propagates (author setup, not a check), unless it is the refusal of a use: then the
        // effects band fails below.
        if (!frame || frame.violations.length === 0) {
            frame?.close();
            throw error;
        }
    }
    if (frame && frame.violations.length) {
        const refused = effectsFailures();
        return preCall(all ? refused : refused.slice(0, 1), all);
    }

    // 3. Run the body (timed, async-aware via the shared classifier). The verdict is built in `onSettle`,
    //    which fires once when the call settles — synchronously for a sync body, later for a promise.
    let verdict: ContractVerdict<R> | undefined;
    const onSettle = (s: Settlement<unknown>): void => {
        const post: VerdictFailure[] = [];
        // 3b. The effects band, before the body arm: a use the body caught the refusal of still fails, and a refused
        //     use may be why the body threw. A use still pending now did not finish in the step.
        if (frame && effects) {
            frame.close();
            frame.violations.forEach((v, i) => {
                v.reported = true;
                post.push(effectsFailure(i, v, effects, signature.name));
            });
            if (post.length && (!all || s.outcome !== 'returned')) {
                verdict = failureVerdict<R>(
                    all ? post : post.slice(0, 1),
                    s.outcome === 'returned',
                    s.outcome === 'returned' ? (s.value as R) : undefined,
                    s.durationMs,
                    all,
                );
                return;
            }
        }
        if (s.outcome !== 'returned') {
            verdict = withDuration({ok: false as const, band: 'body' as const, error: s.error}, s.durationMs);
            return; // a body throw skips the post bands, exactly as the enforcing path does
        }
        const result = s.value as R;

        // 4. Reified return descriptor (checked first, DEC-033).
        for (const descriptor of returns) {
            const rr = Verify.check(descriptor, 'return', result);
            if (!rr.ok) {
                post.push(returnsFailure(rr));
                if (!all) {
                    verdict = failureVerdict<R>(post, true, result, s.durationMs, false);
                    return;
                }
                break;
            }
        }

        // 5. Closure postconditions — the SAME evaluator enforcement runs, with the entry-captured `olds`.
        if (posts.length) {
            if (all) {
                for (let i = 0; i < posts.length; i++) {
                    const pr = evaluatePostconditions([posts[i]], result, args, olds ? [olds[i]] : undefined);
                    if (!pr.ok) post.push(ensuresFailure(i, posts[i], pr.error));
                }
            } else {
                const pr = evaluatePostconditions(posts, result, args, olds);
                if (!pr.ok) post.push(ensuresFailure(posts.indexOf(pr.failed), pr.failed, pr.error));
            }
        }

        verdict =
            post.length > 0
                ? failureVerdict<R>(post, true, result, s.durationMs, all)
                : withDuration({ok: true as const, value: result}, s.durationMs);
    };

    let out: unknown;
    try {
        out = settle(() => fn.apply(thisArg, args), onSettle);
    } catch {
        // A synchronous body throw: `settle` handed the settlement to `onSettle` (which set the `body` verdict)
        // and then re-threw. We swallow that re-throw — the throw IS the verdict here, not an escape.
        return verdict as ContractVerdict<R>;
    }
    if (isThenable(out)) {
        // Async: `onSettle` fires when the promise settles, BEFORE this continuation runs, so the verdict is
        // built either way. A rejection is a captured `band:'body'` verdict — never a propagated rejection.
        return Promise.resolve(out).then(
            () => verdict as ContractVerdict<R>,
            () => verdict as ContractVerdict<R>,
        );
    }
    // Sync return (verdict set by `onSettle`), or an Observable passthrough (settle fires `onSettle` only on
    // subscription, which has not happened): the stream is handed back as the value, post-bands unchecked.
    return verdict ?? withDuration({ok: true as const, value: out as R}, 0);
}

/**
 * Wrap `fn` with the contract in `spec`, returning a function of the same signature. See the module header
 * for the enforcement order and no-drift guarantee. The public entry point is the {@link contract} value
 * below (this impl plus its `.checked` twin).
 */
function contractImpl<F extends AnyFn>(spec: ContractSpec, fn: F): F {
    askToWrite('contract');
    // The bands the wrapper enforces are the frozen lists its meta holds (DEC-160): one set of objects, out of reach.
    const own = freezeMeta(declareOwn(spec, fn));
    const {pres, posts, guards, slots, returns, effects} = own;
    const {max, extraArgs} = own.signature;
    const observe = spec.observe;
    const observation = observe ? makeObservation(observe, fn, spec.effects) : undefined;

    // The site a violation is routed to (DEC-080). `contract()` now consults `setViolationPolicy` exactly
    // as the decorator weave does, so `'warn'`/a handler governs a functional contract too — the parity the
    // audit's INC-3/INC-4 named. Owner/member are derived from `observe.name` or `fn.name` (best-effort;
    // an anonymous fn yields ''/'anonymous'); trust is the process default (`contract()` models no trust
    // level of its own — a precondition still blames the caller, a postcondition the callee).
    const siteName = (observe && observe.name) || fn.name || 'anonymous';
    const siteDot = siteName.indexOf('.');
    const siteOwner = siteDot > 0 ? siteName.slice(0, siteDot) : '';
    const siteMember = siteDot > 0 ? siteName.slice(siteDot + 1) : siteName;
    const callerSite: ViolationSite = {
        owner: siteOwner,
        member: siteMember,
        trust: DEFAULT_TRUST,
        blame: 'caller',
    };
    const calleeSite: ViolationSite = {
        owner: siteOwner,
        member: siteMember,
        trust: DEFAULT_TRUST,
        blame: 'callee',
    };

    const wrapped = function (this: unknown, ...args: any[]): any {
        const sink = observe ? getObservationSink() : undefined;
        // The run recorder (Hence DEC-404): told of the call before the first band, of each band evaluated, and of the
        // outcome after the last; it is handed the arguments as passed, which the sink never is.
        const recorder = getCallRecorder();
        const callId = observe || recorder ? nextCallId() : 0;
        const self = this;
        // The arguments as `enter` is given them; `checking` is handed the same array before the body (DEC-163).
        let given = recorder ? [...args] : undefined;
        // The call's outcome is reported once (DEC-165), from the one classification `settle` made of the result, after
        // the post bands: the value the bands judged and the caller receives, or the error the caller is thrown. It
        // used to be reported by reading the result's `then` again after the bands, which a getter could answer
        // differently, and through callbacks the result's own code was handed and could call twice.
        let reported: CallOutcome | undefined;
        const report = (outcome: CallOutcome): void => {
            if (reported || !recorder) return;
            reported = outcome;
            recorder.settle(callId, outcome);
        };
        if (recorder) {
            recorder.enter({callId, name: siteName, args: given!, contract: wrapped});
            // DEC-180: a recorder with `handOut` says what the caller receives, once the call has settled: the outcome
            // reported, or, for a result handed back before it settled (a stream), that result as a returned value.
            const handOut = recorder.handOut ? recorder.handOut.bind(recorder) : undefined;
            const handTo = (outcome: CallOutcome): unknown => {
                const handed = handOut!(callId, outcome);
                if (handed.outcome === 'threw') throw handed.error;
                return handed.value;
            };
            let out: unknown;
            try {
                // DEC-180: a recorder with `handIn` may give the call other arguments to run on (fresh copies of what it
                // recorded); the bands, the body and `checking` are then given those.
                if (recorder.handIn) {
                    const fresh = recorder.handIn(callId, given!, self);
                    if (fresh !== undefined) {
                        args = [...fresh];
                        given = fresh as unknown[];
                    }
                }
                out = recorder.within(callId, evaluate);
            } catch (error) {
                report({outcome: 'threw', error});
                if (!handOut) throw error;
                return handTo(reported!);
            }
            if (!handOut) return out;
            if (reported) return handTo(reported);
            // An asynchronous call: the promise `settle` made resolves or rejects after the outcome was reported.
            if (out instanceof Promise)
                return out.then(
                    () => handTo(reported ?? {outcome: 'returned', value: out}),
                    () => handTo(reported ?? {outcome: 'returned', value: out}),
                );
            return handTo({outcome: 'returned', value: out});
        }
        return evaluate();

        function evaluate(): unknown {
            const banded = (outcome: BandOutcome): void => recorder?.band(callId, outcome);
            const emitViolation = (facts: ViolationFacts): void => {
                if (sink && observation)
                    sink.record?.({kind: 'violation', observation, callId, violation: facts});
            };

            // 0. The frame (DEC-139): every capability bag argument is guarded for this call, before any contract code
            //    runs, so a precondition or an `old` capture is judged too (DEC-142). A use outside the declared set is
            //    reported when it happens and routed through the policy: a throw refuses it (it is not done);
            //    `'warn'`/a suppressing handler lets it go ahead, logged. Never gated by trust (DEC-139 item 1).
            const frame = effects ? new EffectFrame(effects, v => reportEffect(v)) : undefined;
            const thrown = new Set<unknown>();
            const reportEffect = (v: EffectViolation): void => {
                v.reported = true;
                const facts = effectFacts(v, effects as ReadonlyArray<NormalEffect>);
                emitViolation(facts);
                // The value-free facts ride the error to the policy, so a handler can record the verdict it softens.
                const error = Object.assign(
                    new Error(effectMessage(v, effects as ReadonlyArray<NormalEffect>, siteName)),
                    {
                        facts,
                    },
                );
                try {
                    applyViolationPolicy(error, calleeSite);
                } catch (e) {
                    v.refused = true;
                    thrown.add(e);
                    throw e;
                } finally {
                    recorder?.effect(callId, {use: v.use, reason: v.reason, refused: v.refused});
                }
            };
            // A use refused inside a precondition or an `old` capture (which catch it as a failed clause) fails the
            // effects band there and then, before the body runs.
            const raiseRefused = (): void => {
                const refused = frame && frame.violations.find(v => v.refused);
                if (refused)
                    applyViolationPolicy(new Error(effectMessage(refused, effects!, siteName)), calleeSite);
            };
            try {
                if (frame) {
                    args = frame.guardArgs(args, self);
                    // A bag the frame cannot guard fails the call before anything runs (DEC-142).
                    if (frame.violations.length)
                        banded(judgeEffects(effects!, 0, frame.violations, siteName).outcome);
                    for (const v of frame.violations) reportEffect(v);
                }
                return callGuarded(self);
            } catch (error) {
                // A call refused before or in its step: the frame settles, so a bag kept from it is refused later.
                frame?.close();
                throw error;
            }

            function callGuarded(self: unknown): unknown {
                // 1. Per-parameter slots, left to right (declaration order; an absent optional one skipped, DEC-118).
                // Every band's outcome comes from the band evaluator (`./bands`, DEC-169), the one the out-of-process
                // verifier runs on a record's values, so the two cannot drift.
                const params = judgeParams(slots, args);
                if (params.failures.length === 0) banded(params.outcome);
                params.failures.forEach((f, k) => {
                    emitViolation(f.facts);
                    if (k === 0) banded(params.outcome);
                    // Route through the policy (DEC-080): throws by default, or `'warn'`/a handler proceeds — into the
                    // body with the offending argument. The violation event above already fired, regardless (seeing ≠
                    // emitting, DEC-036).
                    applyViolationPolicy(new Error(f.message), callerSite);
                });

                // 1b. The signature (DEC-115).
                const signature = judgeSignature({max, extraArgs}, args, siteName);
                if (signature) {
                    const f = signature.failures[0];
                    if (f) emitViolation(f.facts);
                    banded(signature.outcome);
                    if (f) applyViolationPolicy(new Error(f.message), callerSite);
                }

                // 2. Cross-parameter preconditions — the same oracle @Requires runs.
                if (pres.length) {
                    const pre = judgeRequires(pres, args);
                    banded(pre.outcome);
                    raiseRefused();
                    if (pre.failures.length) {
                        const f = pre.failures[0];
                        emitViolation(f.facts);
                        // Policy-routed (DEC-080): `'warn'`/a handler falls through into the call below.
                        applyViolationPolicy(new Error(f.message), callerSite);
                    }
                }

                // 2b. `enabledWhen` state guards (DEC-192) — the functional twin of `@EnabledWhen`, run LAST in the
                //     pre-call gate (after per-position and `requires`) on already-validated args, through the SAME
                //     `evaluateEnabledness` oracle the method decorator and the sequence driver use (no drift,
                //     DEC-006/DEC-089). `self` is the call's receiver (`this`), exactly as the method binds it.
                if (guards.length) {
                    const verdict = evaluateEnabledness(guards, self, args);
                    if (!verdict.ok) {
                        if (verdict.error !== undefined) {
                            // The guard threw — an author defect. Surface it unchanged (like the method path): do NOT
                            // rewrite blame, do NOT route through the violation policy, do NOT suppress under `'warn'`.
                            throw verdict.error;
                        }
                        // A clean `false`: the call is legitimately not enabled in this state → caller-blamed
                        // "Not enabled", emitted to the sink (low-fidelity `_OTHER`, like `@Requires`) and routed
                        // through the policy so `'warn'`/a handler can proceed into the body.
                        const error = new Error(enablednessMessage(siteOwner, siteMember, verdict.failed));
                        emitViolation({
                            constraint: '_OTHER',
                            kind: 'generic',
                            params: {},
                            expectation: verdict.failed.description || '',
                            parameterIndex: RETURN_INDEX,
                            trust: callerSite.trust,
                            blame: 'caller',
                        });
                        applyViolationPolicy(error, callerSite);
                    }
                }

                // Pre-state snapshot (axiform §9): capture BEFORE the body runs, so a postcondition's `old` reflects
                // entry-state even if the body mutates an argument. Computed here (after the pre-call gate, which does
                // not mutate args) and read in the postcondition band below.
                const olds = posts.length ? captureOldState(posts, args) : undefined;
                raiseRefused();

                // 3. Call, timed and async-aware. The return/postcondition band runs on the SETTLED value; an
                // onSettle throw propagates (sync) or rejects the returned promise (async) — that IS the enforcement.
                const onSettle = (s: Settlement<unknown>): void => {
                    // The value the post bands judge, before any of them runs a clause on it (DEC-163).
                    if (s.outcome === 'returned') recorder?.checking?.(callId, 'result', s.value);
                    if (sink && observation) {
                        sink.record?.({
                            kind: 'completed',
                            observation,
                            callId,
                            durationMs: s.durationMs,
                            outcome: s.outcome,
                            settled: s.settled,
                            ...(observe && observe.attributes ? {attributes: observe.attributes} : {}),
                        });
                    }
                    if (frame && effects) {
                        // 3b. The effects band (DEC-139), before the post bands. A use left pending did not finish in the
                        //     step: reported now. A refused use whose throw the body caught (or replaced) is raised again,
                        //     so catching the refusal never hides it; a softened one stays softened.
                        frame.close();
                        banded(judgeEffects(effects, frame.uses.length, frame.violations, siteName).outcome);
                        for (const v of frame.violations) if (!v.reported) reportEffect(v);
                        const refused = frame.violations.find(v => v.refused);
                        if (refused && !(s.outcome === 'threw' && thrown.has(s.error))) {
                            applyViolationPolicy(
                                new Error(effectMessage(refused, effects, siteName)),
                                calleeSite,
                            );
                        }
                    }
                    if (s.outcome !== 'returned') return; // the body threw — a throw skips postconditions
                    const result = s.value;

                    // 4. Return descriptor (reified band first, DEC-033).
                    if (returns.length) {
                        const ret = judgeReturns(returns, result);
                        const f = ret.failures[0];
                        if (f) emitViolation(f.facts);
                        banded(ret.outcome);
                        // Policy-routed (DEC-080): under `'warn'`/a suppressing handler, `onSettle` does not throw, so
                        // `settle` returns the (contract-violating) value — as the decorator does.
                        if (f) applyViolationPolicy(new Error(f.message), calleeSite);
                    }

                    // 5. Closure postconditions — the same oracle @Ensures runs.
                    if (posts.length) {
                        const post = judgeEnsures(posts, result, args, olds);
                        if (!post.failures.length) banded(post.outcome);
                        else {
                            const f = post.failures[0];
                            emitViolation(f.facts);
                            banded(post.outcome);
                            // Policy-routed (DEC-080): `'warn'`/a suppressing handler returns the value.
                            applyViolationPolicy(new Error(f.message), calleeSite);
                        }
                    }
                };

                // The preconditions and `old` captures have run: a recorder checks the arguments are still as entered.
                recorder?.checking?.(callId, 'args', given);
                // The outcome reported once the post bands have run (DEC-165): a band that throws is what the caller
                // receives, so it is the outcome; otherwise the settlement `settle` classified.
                const settled = (s: Settlement<unknown>): void => {
                    try {
                        onSettle(s);
                    } catch (error) {
                        report({outcome: 'threw', error});
                        throw error;
                    }
                    report(
                        s.outcome === 'returned'
                            ? {outcome: 'returned', value: s.value}
                            : {outcome: 'threw', error: s.error},
                    );
                };
                const invoke = (): unknown => settle(() => fn.apply(self, args), settled);
                if (sink && sink.scope && observation) {
                    const call: ObservationCall = {observation, thisArg: self, values: [], callId};
                    return sink.scope(call, invoke);
                }
                return invoke();
            }
        }
    };

    // Make the wrapper carry the wrapped function's identity (voice-agent L19/L22): its `name` (a bare
    // `const wrapped = function () {}` reports `"wrapped"`, so a fuzz report could not say what it fuzzed)
    // AND its arity (`length`). A `(...args) => …` wrapper has `length` 0, which erases the signature every
    // arity-aware caller reads — `Function.prototype.bind`, currying helpers, argument-count assertions,
    // and a fuzzer inferring how many positions to generate (L22). Both are restored here; then the spec +
    // raw target + normalised bands are hung off a non-enumerable symbol (invisible to any key-walk) so the
    // spec is no longer closure-captured and unreadable.
    Object.defineProperty(wrapped, 'name', {value: fn.name, configurable: true});
    Object.defineProperty(wrapped, 'length', {value: fn.length, configurable: true});
    // A `contract()` function wrapped again (FINAL-REVIEW-A F2c): the outer wrapper calls the inner one, so a call
    // is accepted only when both contracts accept it. The meta states that conjunction, so `contractSnapshot` and
    // the fuzzer read both contracts, not only the outer one. Kept in the private store, frozen (DEC-160).
    const inner = contractMetaOf(fn);
    CONTRACT_META.set(wrapped, inner ? freezeMeta(composeMeta(own, inner)) : own);

    return wrapped as F;
}

/**
 * The verdict type {@link ContractFn.checked} yields for a function of return type `R`: a bare
 * {@link ContractVerdict} for a sync function, a promise of one for an async (thenable-returning) function.
 */
type CheckedResult<R> = [R] extends [Promise<infer U>] ? Promise<ContractVerdict<U>> : ContractVerdict<R>;

/** The checked twin of a function `F`: the same parameters, a {@link ContractVerdict} in place of the return. */
export type CheckedFn<F extends AnyFn> = (...args: Parameters<F>) => CheckedResult<ReturnType<F>>;

/** The callable `contract` value: the enforcing wrapper, plus `.checked` — its verdict-returning twin. */
export interface ContractFn {
    <F extends AnyFn>(spec: ContractSpec, fn: F): F;
    /**
     * The non-throwing twin of {@link contract} (axiform feedback 2026-10-18 §1): wraps `fn` so each call
     * returns a {@link ContractVerdict} — the structured per-call outcome as DATA — instead of throwing. No
     * global state: it never routes through `setViolationPolicy` and never emits to the observation sink, so
     * it is safe for async and concurrent callers (the gaps the sink-swap workaround had). `{evaluate: 'all'}`
     * reports every failure in the evaluated bands via `failures`, rather than only the first.
     */
    readonly checked: <F extends AnyFn>(
        spec: ContractSpec,
        fn: F,
        options?: {readonly evaluate?: 'first' | 'all'},
    ) => CheckedFn<F>;
}

function checked<F extends AnyFn>(
    spec: ContractSpec,
    fn: F,
    options?: {readonly evaluate?: 'first' | 'all'},
): CheckedFn<F> {
    const read = readSpec(spec, 'contract.checked()');
    const pres = (read.requires || []).map(toPrecondition);
    const posts = (read.ensures || []).map(toPostcondition);
    const declared = declare(read, fn, 'contract.checked()', pres, posts);
    const {max, extraArgs} = declared;
    const returns = returnsOf(read.returns, 'contract.checked()');
    const evaluate: 'first' | 'all' = options && options.evaluate === 'all' ? 'all' : 'first';
    // Named as the enforcing wrapper names its site, so the two throw and report the same message.
    const signature = {max, extraArgs, name: (read.observe && read.observe.name) || fn.name || 'anonymous'};
    const run = function (this: unknown, ...args: any[]): ContractVerdict | Promise<ContractVerdict> {
        return evaluateToVerdict(fn, declared, returns, pres, posts, this, args, evaluate, signature);
    };
    // Carry the wrapped function's identity, exactly as the enforcing wrapper does (voice-agent L19/L22).
    Object.defineProperty(run, 'name', {value: fn.name, configurable: true});
    Object.defineProperty(run, 'length', {value: fn.length, configurable: true});
    return run as CheckedFn<F>;
}

/**
 * `contract(spec, fn)` ENFORCES a contract on a plain function — throwing (or routing through
 * `setViolationPolicy`) on a violation, and emitting to the observation sink when `observe` is set.
 * `contract.checked(spec, fn)` is its non-throwing twin (axiform §1): it returns a {@link ContractVerdict} —
 * the per-call outcome as data — with no global state. Both run the SAME bands through the SAME oracles, and
 * construct any failure through the SAME builders, so a verdict and a thrown/emitted violation cannot disagree.
 */
export const contract: ContractFn = Object.assign(contractImpl, {checked});
