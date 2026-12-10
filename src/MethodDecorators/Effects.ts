/**
 * `@Effects([...])` (DEC-139): the frame rule on a decorated method, the twin of `contract({effects})`.
 *
 * The method's capability-bag arguments (made by `capabilities()`) are guarded for each call; a bag held anywhere
 * else (inside an argument, or in a field of `this`) cannot be guarded and fails the call (DEC-142). A use outside the
 * declared set is reported when it happens and routed through the violation policy, blamed on the callee: the
 * default `'throw'` refuses it (the use is not done), `'warn'` or a suppressing handler lets it go ahead, logged. A
 * refused use the method caught is raised again when the call settles, and a use still pending then did not finish in
 * the step. `@Effects([])` declares that the method has no effects.
 *
 * It enforces by itself, like `@Time`: no `@Contract()` is needed, and it runs at every trust level, never stripped in
 * production (DEC-139 item 1). The declaration is recorded for `contractSnapshot`.
 */

import {askToWrite, askedOnApply} from '../Core/callRecorder';
import {CreateMethodDecorator} from '../Adapters/legacy/MethodDecoratorFactory';
import {applyViolationPolicy, DEFAULT_TRUST, type ViolationSite} from '../Core/Configuration';
import {
    EffectFrame,
    effectFacts,
    effectMessage,
    normaliseEffects,
    recordMethodEffects,
    type EffectCapability,
    type EffectViolation,
} from '../Core/effects';
import {settle} from '../Core/settle';

/** The owner name of a decoration target: the class for a static, the prototype's constructor otherwise. */
function ownerName(target: object): string {
    if (typeof target === 'function') return target.name;
    const ctor = (target as {constructor?: {name?: string}}).constructor;
    return (ctor && ctor.name) || '';
}

/**
 * Declare a method's effect capabilities and enforce them on every call (DEC-139). Each entry is
 * `{world, access, scope}`, as in `contract({effects})`; the list is checked when the decorator is applied.
 */
export function Effects(effects: ReadonlyArray<EffectCapability>): MethodDecorator {
    askToWrite('@Effects');
    const declared = normaliseEffects(effects, '@Effects');
    const behaviour = CreateMethodDecorator((context, proceed) => {
        const owner = ownerName(context.target);
        const member = String(context.propertyKey);
        const site: ViolationSite = {owner, member, trust: DEFAULT_TRUST, blame: 'callee'};
        const name = owner ? `${owner}.${member}` : member;
        const thrown = new Set<unknown>();
        const report = (v: EffectViolation): void => {
            v.reported = true;
            // The value-free facts ride the error to the policy, so a handler can record the verdict it softens.
            const error = Object.assign(new Error(effectMessage(v, declared, name)), {
                facts: effectFacts(v, declared),
            });
            try {
                applyViolationPolicy(error, site);
            } catch (e) {
                v.refused = true;
                thrown.add(e);
                throw e;
            }
        };
        const frame = new EffectFrame(declared, report);
        // The method's `this` is searched too: a bag held in a field (`this.caps`) cannot be guarded, so the call
        // fails before the method runs (DEC-142).
        const guarded = frame.guardArgs(context.args, context.thisArg);
        try {
            for (const v of frame.violations) report(v);
        } catch (error) {
            frame.close();
            throw error;
        }
        for (let i = 0; i < guarded.length; i++) context.args[i] = guarded[i];
        return settle(proceed, s => {
            frame.close();
            for (const v of frame.violations) if (!v.reported) report(v);
            const refused = frame.violations.find(v => v.refused);
            if (refused && !(s.outcome === 'threw' && thrown.has(s.error))) {
                applyViolationPolicy(new Error(effectMessage(refused, declared, name)), site);
            }
        });
    });
    return askedOnApply(
        '@Effects',
        function (target: object, propertyKey: string | symbol, descriptor: PropertyDescriptor) {
            recordMethodEffects(target, propertyKey, declared);
            return behaviour(target, propertyKey, descriptor);
        },
    ) as MethodDecorator;
}
