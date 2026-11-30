/**
 * The construction wrapper (DEC-127): the validating subclass `@Contract()` returns when there is something to check
 * at construction.
 *
 * ## Why a subclass
 *
 * A legacy class decorator may return a replacement class, and TypeScript binds the class name (and every reference
 * inside the class body) to it. A subclass keeps `instanceof`, `name`, `length`, `new.target` inside the constructor,
 * instance `#private` members, `design:paramtypes` (read through the constructor chain), and `a.constructor === Account`.
 * A `Proxy` with a `construct` trap was rejected: reflect-metadata lookups miss it, `new a.constructor()` escapes the
 * check, and the registry's prototype walks skip the target. A `static #private` member does not survive any wrapper
 * (the class body's self-references read it off the wrapper, which lacks the brand): `{construction: 'none'}` keeps
 * such a class as written.
 *
 * ## What `new` checks, in order (DEC-128, DEC-129)
 *
 * 1. the parameter checks and the signature (the params band), then `@Requires` on the class, under the class's trust,
 *    blaming the caller (for a `super(...)` call, the subclass);
 * 2. the constructor itself (`super(...args)`);
 * 3. at the end of the most-derived wrapper only: the field accessors put back where a class field definition
 *    replaced them (define semantics), then the field invariant, under `'assert'`, blaming the callee;
 * 4. `@Ensures` on the class, `Result(...)` reading the new instance, under `'assert'`, blaming the callee.
 *
 * The invariant runs before `@Ensures`, so a postcondition reads a well-formed instance. A wrapper runs the invariant
 * only when it is the nearest wrapper at or above `new.target`: inside `new Sub()` (Sub contracted) the base wrapper
 * checks the base constructor's contract on the `super(...)` arguments and leaves the invariant to Sub's wrapper,
 * which checks every field on the chain once Sub's constructor has run.
 *
 * Under a plain (uncontracted) subclass the base wrapper is the nearest, but it runs as `super(...)` returns, before
 * the subclass's constructor body and field initialisers, which may still assign a base field. So there it refuses
 * only an established field holding an invalid value, and passes over one still `undefined` (DEC-137); an assignment
 * the subclass makes later goes through the field's accessor, which checks the value. The subclass's own
 * `@Contract()` restores the full invariant at the end of its constructor.
 *
 * A constructor that returns a different object (`return {...}`) hands that object to the wrapper as `this`: the
 * class's field accessors are put on it and the invariant is read from it, as from an instance (DEC-137).
 */

import {
    CONSTRUCTOR_KEY,
    isConstructionWrapper,
    Postcondition,
    Precondition,
} from '../../Core/ContractRegistry';
import {ContractTrust, applyViolationPolicy, shouldEnforce, ViolationSite} from '../../Core/Configuration';
import {captureOldState} from '../../Core/prestate';
import {evaluatePreconditions, preconditionMessage} from '../../Core/Preconditions';
import {evaluatePostconditions, postconditionMessage} from '../../Core/Postconditions';
import {clauseIdentity} from '../../Core/relations';
import {checkInstanceInvariant, InvariantFailure, markConstructionBand} from '../../Core/invariants';
import {REDACTED, shouldDiscloseValue} from '../../Core/redaction';
import {
    getObservationSink,
    nextCallId,
    NOOP_SINK,
    Observation,
    ObservationSink,
    RETURN_INDEX,
    ViolationFacts,
} from '../../Core/Observation';
import {ViolationError} from '../../Core/ViolationError';
import {InvocationContext} from './MethodDecoratorFactory';
import {rearmInstanceFields} from './FieldDecoratorFactory';
import {emitCompleted, emitViolation, now, ownerNameOf, POSTCONDITION_TRUST} from './enforcementChecks';

/** What the installer planned for a construction (DEC-127). An uncontracted constructor plans no checks. */
export interface ConstructionPlan {
    /** The constructor host (DEC-128): the registry target of the constructor band. */
    readonly host: object;
    /** The parameter checks and the signature, or `undefined` when there are none. */
    readonly enforce: ((context: InvocationContext) => void) | undefined;
    readonly pres: ReadonlyArray<Precondition>;
    readonly posts: ReadonlyArray<Postcondition>;
    /** The trust the parameter checks, the signature and `@Requires` run under. */
    readonly trust: ContractTrust;
}

/** What `enter` hands `leave` for one construction. */
interface ConstructionState {
    readonly sink: ObservationSink;
    readonly observing: boolean;
    readonly callId: number;
    readonly started: number;
    readonly olds: ReadonlyArray<unknown> | undefined;
}

/** Build the validating subclass of `original` (DEC-127). */
export function buildConstructionWrapper(original: Function, plan: ConstructionPlan): Function {
    const {enforce, pres, posts, trust} = plan;
    const owner = ownerNameOf(original);
    const member = CONSTRUCTOR_KEY;
    const callerSite: ViolationSite = {owner, member, trust, blame: 'caller'};
    const calleeSite: ViolationSite = {owner, member, trust: POSTCONDITION_TRUST, blame: 'callee'};
    const prototype: object | undefined = original.prototype;

    // The site facts of a construction, fixed for the life of the wrapper (DEC-128): `Account.constructor`, a
    // member of the class itself.
    const siteObservation: Observation = {
        owner,
        member,
        name: `${owner}.${member}`,
        isStatic: true,
        detail: 'always',
        kind: 'internal',
        parameters: [],
    };
    Object.freeze(siteObservation.parameters);
    Object.freeze(siteObservation);

    const observe = (state: ConstructionState, facts: ViolationFacts, error: unknown) => {
        if (state.observing) emitViolation(state.sink, siteObservation, facts, error, state.callId);
    };

    // The nearest construction wrapper at or above each `new.target` seen, so the invariant runs once, at the end
    // of the most-derived contracted constructor.
    // (wrapper is the class built below; these closures run only during a construction, after it exists.)
    const nearest = new WeakMap<Function, boolean>();
    const isNearest = (newTarget: Function): boolean => {
        let answer = nearest.get(newTarget);
        if (answer === undefined) {
            answer = false;
            for (let c: unknown = newTarget; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
                if (isConstructionWrapper(c) || c === wrapper) {
                    answer = c === wrapper;
                    break;
                }
            }
            nearest.set(newTarget, answer);
        }
        return answer;
    };

    const enter = (args: any[]): ConstructionState => {
        const sink = getObservationSink();
        const observing = sink !== NOOP_SINK;
        const state: ConstructionState = {
            sink,
            observing,
            callId: observing ? nextCallId() : 0,
            started: observing ? now() : 0,
            olds: undefined,
        };
        if ((enforce || pres.length > 0) && shouldEnforce(trust)) {
            if (enforce) {
                try {
                    enforce({
                        target: plan.host,
                        propertyKey: member,
                        original,
                        wrapper,
                        thisArg: undefined,
                        args,
                    });
                } catch (violation) {
                    if (violation instanceof ViolationError) {
                        observe(state, {...violation.facts, trust, blame: 'caller'}, violation);
                    }
                    markConstructionBand(violation, 'params', wrapper);
                    applyViolationPolicy(violation, callerSite);
                }
            }
            if (pres.length > 0) checkRequires(state, args);
        }
        // Pre-state for a capturing `@Ensures` (DEC-092), read before the constructor body can mutate an argument.
        if (posts.length > 0 && shouldEnforce(POSTCONDITION_TRUST)) {
            return {...state, olds: captureOldState(posts, args)};
        }
        return state;
    };

    const checkRequires = (state: ConstructionState, args: any[]) => {
        const outcome = evaluatePreconditions(pres, args);
        if (outcome.ok || !outcome.failed) return;
        const error = new Error(preconditionMessage(owner, member, outcome.failed));
        observe(
            state,
            {...clauseIdentity(outcome.failed), parameterIndex: RETURN_INDEX, trust, blame: 'caller'},
            error,
        );
        markConstructionBand(error, 'requires', wrapper);
        applyViolationPolicy(error, callerSite);
    };

    const leave = (instance: object, args: any[], newTarget: Function, state: ConstructionState) => {
        if (prototype && isNearest(newTarget)) {
            // Structural, and in every mode: a field a class field definition replaced is put back on adorn's
            // accessor, its value checked by the field's own (guard) check.
            try {
                rearmInstanceFields(instance, prototype);
            } catch (error) {
                markConstructionBand(error, 'invariant', wrapper);
                throw error;
            }
            if (shouldEnforce(POSTCONDITION_TRUST)) {
                // Under a plain (uncontracted) subclass, `super(...)` is returning and the subclass's constructor has
                // yet to run: it may still assign a base field, through the accessor, which checks the value. So only
                // an established field is checked here (DEC-137); the subclass's own @Contract() checks the rest.
                const plainSubclass = newTarget !== wrapper;
                const failure = checkInstanceInvariant(instance, prototype, {establishedOnly: plainSubclass});
                if (failure) refuseInvariant(state, failure, newTarget);
            }
        }
        if (posts.length > 0 && shouldEnforce(POSTCONDITION_TRUST)) {
            const outcome = evaluatePostconditions(posts, instance, args, state.olds);
            if (!outcome.ok && outcome.failed) {
                const error = new Error(postconditionMessage(owner, member, outcome.failed, instance));
                observe(
                    state,
                    {
                        ...clauseIdentity(outcome.failed),
                        parameterIndex: RETURN_INDEX,
                        trust: POSTCONDITION_TRUST,
                        blame: 'callee',
                    },
                    error,
                );
                markConstructionBand(error, 'ensures', wrapper);
                applyViolationPolicy(error, calleeSite);
            }
        }
        if (state.observing) {
            emitCompleted(state.sink, siteObservation, now() - state.started, 'returned', true, state.callId);
        }
    };

    const refuseInvariant = (state: ConstructionState, failure: InvariantFailure, newTarget: Function) => {
        const field = typeof failure.field === 'symbol' ? failure.field.toString() : String(failure.field);
        const expectation = failure.constraint.describe();
        // The class being constructed, which is not this wrapper's class under a plain subclass (DEC-137). An
        // unestablished field is refused only when this wrapper's class is the one constructed, so `site` names the
        // most-derived class either way.
        const site =
            newTarget === wrapper
                ? `${owner}.constructor`
                : `${owner}.constructor (constructing ${ownerNameOf(newTarget)})`;
        const message = failure.unestablished
            ? `Invariant Error: ${site} did not establish field '${field}': expected ${expectation}, ` +
              'but it is undefined. Assign it in the constructor, or mark it @Optional() (DEC-129).'
            : `Invariant Error: ${site} left field '${field}' invalid: expected ${expectation} but ` +
              `received ${shouldDiscloseValue(failure.sensitive) ? String(failure.value) : REDACTED} (DEC-129).`;
        const error = new ViolationError(message, {
            constraint: failure.constraint.constraint,
            kind: failure.constraint.kind,
            params: failure.constraint.params,
            expectation,
            field,
            parameterIndex: RETURN_INDEX,
        });
        observe(state, {...error.facts, trust: POSTCONDITION_TRUST, blame: 'callee'}, error);
        markConstructionBand(error, 'invariant', wrapper);
        applyViolationPolicy(error, calleeSite);
    };

    const Base = original as new (...args: any[]) => object;
    const wrapper: Function = class extends Base {
        constructor(...args: any[]) {
            const state = enter(args);
            super(...args);
            leave(this, args, new.target, state);
        }
    };

    // The class a reader sees: the original's name and parameter count. Not `toString`: a subclass would inherit an
    // override and report the base class's source as its own.
    Object.defineProperty(wrapper, 'name', {value: original.name, configurable: true});
    Object.defineProperty(wrapper, 'length', {value: original.length, configurable: true});
    return wrapper;
}
