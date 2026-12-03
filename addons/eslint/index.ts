/**
 * `adorn/eslint`: build-time contract compliance as a typescript-eslint plugin (DEC-132).
 *
 * ```js
 * // eslint.config.mjs
 * import tseslint from 'typescript-eslint';
 * import adorn from 'adorn/eslint';
 *
 * export default tseslint.config(
 *     ...tseslint.configs.recommended,
 *     {languageOptions: {parserOptions: {projectService: true, tsconfigRootDir: import.meta.dirname}}},
 *     adorn.configs.recommended, // or adorn.configs.strict, or ...adorn.boundary(['src/api/**'])
 *     adorn.configs.effects, // the frame rule's static half (DEC-140); adorn.effectsFiles([...]) for helper modules
 * );
 * ```
 *
 * Several rules read the type checker, so the config must be typed (`projectService` or `project`). The plugin's
 * dependencies are `@typescript-eslint/utils` and `eslint`, both optional peers, and `typescript`, which is not
 * declared (a typed lint needs the project's own compiler, and a peer range would conflict with it, DEC-132). Only
 * this subpath loads them, and the core (`require('adorn')`) never does (the isolation test, DEC-044/073).
 *
 * Every rule carries its `ADN` catalogue id in `meta.docs.adornId` and as the prefix of every message, shared with
 * the runtime diagnostic codes (DEC-131) and reserved for a planned .NET analyzer set. An opt-out of a strict default says why in an
 * `// adorn-allow: <reason>` comment (DEC-133), checked by `justify-opt-out`.
 */

import type {TSESLint} from '@typescript-eslint/utils';
import {noSensitiveToAdornSink} from '../../tools/sensitive-flow/rule';
import {clauseBelowValidate} from './rules/clause-below-validate';
import {contractCoverage} from './rules/contract-coverage';
import {contractSpecShape} from './rules/contract-spec-shape';
import {effectsDeclared} from './rules/effects-declared';
import {explicitLocale} from './rules/explicit-locale';
import {installerPresent} from './rules/installer-present';
import {justifyOptOut} from './rules/justify-opt-out';
import {noAmbientEffect} from './rules/no-ambient-effect';
import {noEscapeHatch} from './rules/no-escape-hatch';
import {noModuleState} from './rules/no-module-state';
import {noRecursion} from './rules/no-recursion';
import {noOptionalOnRequired, optionalMatchesTs} from './rules/optional-matches-ts';
import {pureClauses} from './rules/pure-clauses';
import {relationInSignature} from './rules/relation-in-signature';
import {shapeFieldsTyped} from './rules/shape-fields-typed';
import {typedParameters} from './rules/typed-parameters';

/**
 * ADN0505: the sensitive-flow rule (DEC-028), registered as built. Its core and its tests stay in
 * `tools/sensitive-flow`; here it gains the catalogue id and the message prefix every adorn rule carries.
 */
const sensitiveFlow = {
    ...noSensitiveToAdornSink,
    meta: {
        ...noSensitiveToAdornSink.meta,
        docs: {
            description: noSensitiveToAdornSink.meta.docs?.description ?? '',
            adornId: 'ADN0505',
            requiresTypeChecking: true,
            url: 'https://adorn-ts.dev/lint/no-sensitive-to-adorn-sink',
        },
        messages: {
            sensitiveReachesEmitter: `[ADN0505] ${noSensitiveToAdornSink.meta.messages.sensitiveReachesEmitter}`,
        },
    },
};

/** Every rule, by its kebab name (the config key is `adorn/<name>`). */
export const rules = {
    'typed-parameters': typedParameters,
    'relation-in-signature': relationInSignature,
    'optional-matches-ts': optionalMatchesTs,
    'no-optional-on-required': noOptionalOnRequired,
    'shape-fields-typed': shapeFieldsTyped,
    'justify-opt-out': justifyOptOut,
    'clause-below-validate': clauseBelowValidate,
    'contract-spec-shape': contractSpecShape,
    'installer-present': installerPresent,
    'no-sensitive-to-adorn-sink': sensitiveFlow,
    'contract-coverage': contractCoverage,
    'no-ambient-effect': noAmbientEffect,
    'no-escape-hatch': noEscapeHatch,
    'no-module-state': noModuleState,
    'explicit-locale': explicitLocale,
    'no-recursion': noRecursion,
    'pure-clauses': pureClauses,
    'effects-declared': effectsDeclared,
} satisfies Record<string, TSESLint.RuleModule<string, readonly unknown[]>>;

export type RuleName = keyof typeof rules;
type RuleLevels = Record<`adorn/${RuleName}`, TSESLint.SharedConfig.RuleEntry>;

/** The effects rules (DEC-140): off in `recommended` and `strict`, on in `configs.effects` and `effectsFiles()`. */
export const EFFECTS_RULE_NAMES = [
    'no-ambient-effect',
    'no-escape-hatch',
    'no-module-state',
    'explicit-locale',
    'no-recursion',
    'pure-clauses',
    'effects-declared',
] as const satisfies readonly RuleName[];
type EffectsRuleName = (typeof EFFECTS_RULE_NAMES)[number];
type EffectsRuleLevels = Record<`adorn/${EffectsRuleName}`, TSESLint.SharedConfig.RuleEntry>;

const effectsLevels = (entry: TSESLint.SharedConfig.RuleEntry): EffectsRuleLevels =>
    Object.fromEntries(EFFECTS_RULE_NAMES.map(n => [`adorn/${n}`, entry])) as EffectsRuleLevels;

/** The effects rules held off in `recommended` and `strict`: they are a separate opt-in (DEC-140). */
const EFFECTS_OFF = effectsLevels('off');

/**
 * `recommended`: the code is wrong whatever your style. Each rule moves a runtime refusal, or a contract that is
 * silently not enforced, to build time. The opt-out reason (ADN0099) and `@Optional()` on a TypeScript-required
 * parameter (ADN0008, owner decision T4) warn; contract coverage is off.
 */
export const recommendedRules: RuleLevels = {
    'adorn/typed-parameters': 'error',
    'adorn/relation-in-signature': 'error',
    'adorn/optional-matches-ts': ['error', {defaults: false}],
    'adorn/no-optional-on-required': 'warn',
    'adorn/shape-fields-typed': 'error',
    'adorn/justify-opt-out': 'warn',
    'adorn/clause-below-validate': 'error',
    'adorn/contract-spec-shape': 'error',
    'adorn/installer-present': 'error',
    'adorn/no-sensitive-to-adorn-sink': 'error',
    'adorn/contract-coverage': 'off',
    ...EFFECTS_OFF,
};

/**
 * `strict`: recommended plus the paradigm. Every rule is an error, a TypeScript default must be published with
 * `@Default()`, and every export that takes input has a contract (ADN0506, owner decision T6). adorn's own
 * `examples/` and `test/` pass it (owner decision T7).
 */
export const strictRules: RuleLevels = {
    'adorn/typed-parameters': 'error',
    'adorn/relation-in-signature': 'error',
    'adorn/optional-matches-ts': ['error', {defaults: true}],
    'adorn/no-optional-on-required': 'error',
    'adorn/shape-fields-typed': 'error',
    'adorn/justify-opt-out': 'error',
    'adorn/clause-below-validate': 'error',
    'adorn/contract-spec-shape': 'error',
    'adorn/installer-present': 'error',
    'adorn/no-sensitive-to-adorn-sink': 'error',
    'adorn/contract-coverage': 'error',
    ...EFFECTS_OFF,
};

/**
 * `effects`: the frame rule's static half (DEC-140). Each rule is an error in a file that declares a contracted step
 * (a `contract()`/`contract.checked()` call, or `@Effects`, `@Contract`, `@Validate`) and silent elsewhere: the
 * file reaches the world only through the step's capability bag (ADN0511), has no escape hatch (ADN0512), no hidden
 * mutable state (ADN0513), names its locale and time zone (ADN0514), does not recurse (ADN0515), keeps its clauses
 * pure (ADN0516), and declares every step's effects (ADN0517). There is no `adorn-allow` for these (Adorn DEC-139
 * decision 4). A pass is a static check of the files linted, never proof that a step has no other effect.
 */
export const effectsRules: EffectsRuleLevels = effectsLevels('error');

/** A flat-config object: what `configs.recommended`, `configs.strict` and `boundary()` hand ESLint. */
export interface AdornFlatConfig {
    name: string;
    files?: string[];
    plugins: {adorn: AdornPlugin};
    rules: RuleLevels | EffectsRuleLevels;
}

export interface AdornPlugin {
    meta: {name: string};
    rules: typeof rules;
    configs: {recommended: AdornFlatConfig; strict: AdornFlatConfig; effects: AdornFlatConfig};
    boundary: typeof boundary;
    effectsFiles: typeof effectsFiles;
}

// No `meta.version`: the subpath ships inside adorn, so the plugin's version is adorn's, and the CJS mirror and the
// ESM bundle sit at different depths below `package.json`, so neither can read it by a relative path.
const plugin = {meta: {name: 'adorn'}, rules} as AdornPlugin;
plugin.configs = {
    recommended: {name: 'adorn/recommended', plugins: {adorn: plugin}, rules: recommendedRules},
    strict: {name: 'adorn/strict', plugins: {adorn: plugin}, rules: strictRules},
    effects: {name: 'adorn/effects', plugins: {adorn: plugin}, rules: effectsRules},
};

/**
 * `boundary(globs)`: `recommended` everywhere, `strict` (contract coverage included) on the given files, such as
 * API handlers and LLM tool modules. Spread the result into a flat config: `...adorn.boundary(['src/api/**'])`.
 */
export function boundary(files: string[]): AdornFlatConfig[] {
    if (
        !Array.isArray(files) ||
        files.length === 0 ||
        files.some(f => typeof f !== 'string' || f.length === 0)
    ) {
        throw new TypeError(
            'adorn/eslint boundary(globs): pass a non-empty array of file globs, e.g. ["src/api/**"].',
        );
    }
    return [
        {name: 'adorn/recommended', plugins: {adorn: plugin}, rules: recommendedRules},
        {name: 'adorn/boundary', files: [...files], plugins: {adorn: plugin}, rules: strictRules},
    ];
}
plugin.boundary = boundary;

/**
 * `effectsFiles(globs)`: the effects rules on every file the globs reach, declaring a step or not (`{scope: 'all'}`),
 * for the modules a step calls into. Add it beside `configs.effects`: `adorn.effectsFiles(['src/steps/**'])`.
 */
export function effectsFiles(files: string[]): AdornFlatConfig {
    if (
        !Array.isArray(files) ||
        files.length === 0 ||
        files.some(f => typeof f !== 'string' || f.length === 0)
    ) {
        throw new TypeError(
            'adorn/eslint effectsFiles(globs): pass a non-empty array of file globs, e.g. ["src/steps/**"].',
        );
    }
    return {
        name: 'adorn/effects-files',
        files: [...files],
        plugins: {adorn: plugin},
        rules: effectsLevels(['error', {scope: 'all'}]),
    };
}
plugin.effectsFiles = effectsFiles;

export const configs = plugin.configs;
export default plugin;
