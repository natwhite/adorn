/**
 * The `adorn/eslint` plugin object: every rule is registered with its ADN id and message prefix, and the
 * `recommended`, `strict` and `boundary(globs)` presets enable what DEC-132 says they enable.
 */

import {ESLint} from 'eslint';
import * as fs from 'fs';
import * as path from 'path';
import plugin, {
    boundary,
    configs,
    EFFECTS_RULE_NAMES,
    effectsFiles,
    effectsRules,
    recommendedRules,
    rules,
    strictRules,
} from './index';
import {FIXTURES} from './tester';

/**
 * The typed parser options for linting text as `fixtures/file.ts`. `disallowAutomaticSingleRunInference` keeps
 * typescript-estree from inferring a single CLI run from `CI=true` (which GitHub Actions sets): in that mode it
 * builds the program from the files on disk, so the placeholder `fixtures/file.ts` is type-checked instead of the
 * text handed to `lintText`, and every typed rule sees nothing. `@typescript-eslint/rule-tester` sets the same flag.
 */
const typedParserOptions = {
    project: './tsconfig.json',
    tsconfigRootDir: FIXTURES,
    disallowAutomaticSingleRunInference: true,
};

describe('the adorn/eslint plugin (DEC-132)', () => {
    it('every rule carries an ADN id, and every message is prefixed with it', () => {
        for (const [name, rule] of Object.entries(rules)) {
            const docs = rule.meta.docs as {adornId?: string};
            expect([name, docs.adornId]).toEqual([name, expect.stringMatching(/^ADN0(0\d\d|5\d\d)$/)]);
            for (const message of Object.values(rule.meta.messages)) {
                expect([name, message.startsWith(`[${docs.adornId}] `)]).toEqual([name, true]);
            }
        }
    });

    it('the ids are the catalogue ids (docs/research/ts-lint-research.md §b), TS-only rules in ADN05xx (T3)', () => {
        const ids = Object.fromEntries(
            Object.entries(rules).map(([n, r]) => [n, (r.meta.docs as {adornId: string}).adornId]),
        );
        expect(ids).toEqual({
            'typed-parameters': 'ADN0001',
            'relation-in-signature': 'ADN0005',
            'optional-matches-ts': 'ADN0008',
            'no-optional-on-required': 'ADN0008',
            'shape-fields-typed': 'ADN0010',
            'justify-opt-out': 'ADN0099',
            'clause-below-validate': 'ADN0501',
            'contract-spec-shape': 'ADN0502',
            'installer-present': 'ADN0503',
            'no-sensitive-to-adorn-sink': 'ADN0505',
            'contract-coverage': 'ADN0506',
            'no-ambient-effect': 'ADN0511',
            'no-escape-hatch': 'ADN0512',
            'no-module-state': 'ADN0513',
            'explicit-locale': 'ADN0514',
            'no-recursion': 'ADN0515',
            'pure-clauses': 'ADN0516',
            'effects-declared': 'ADN0517',
        });
    });

    it("the main eslint.config.mjs registers exactly the plugin's rule names (so disable comments resolve there)", () => {
        const source = fs.readFileSync(path.join(__dirname, '..', '..', 'eslint.config.mjs'), 'utf8');
        const list = /const ADORN_RULE_NAMES = \[([\s\S]*?)\];/.exec(source);
        expect(list).not.toBeNull();
        const names = [...list![1].matchAll(/'([\w-]+)'/g)].map(m => m[1]).sort();
        expect(names).toEqual(Object.keys(rules).sort());
    });

    it('both presets configure every rule, and nothing else', () => {
        const all = Object.keys(rules)
            .map(r => `adorn/${r}`)
            .sort();
        expect(Object.keys(recommendedRules).sort()).toEqual(all);
        expect(Object.keys(strictRules).sort()).toEqual(all);
    });

    it('recommended: T4 warns, ADN0099 warns, coverage off; strict: every rule an error, defaults published', () => {
        expect(recommendedRules['adorn/no-optional-on-required']).toBe('warn');
        expect(recommendedRules['adorn/justify-opt-out']).toBe('warn');
        expect(recommendedRules['adorn/contract-coverage']).toBe('off');
        expect(recommendedRules['adorn/optional-matches-ts']).toEqual(['error', {defaults: false}]);
        const effects = new Set(EFFECTS_RULE_NAMES.map(n => `adorn/${n}`));
        for (const [rule, level] of Object.entries(strictRules)) {
            // The effects rules are a separate opt-in (DEC-140): off in both presets.
            const expected = effects.has(rule) ? 'off' : 'error';
            expect([rule, Array.isArray(level) ? level[0] : level]).toEqual([rule, expected]);
        }
        for (const rule of effects)
            expect([rule, recommendedRules[rule as keyof typeof recommendedRules]]).toEqual([rule, 'off']);
        expect(strictRules['adorn/optional-matches-ts']).toEqual(['error', {defaults: true}]);
    });

    it('the presets are flat-config objects that carry the plugin', () => {
        expect(configs.recommended.plugins.adorn).toBe(plugin);
        expect(configs.strict.plugins.adorn).toBe(plugin);
        expect(plugin.configs).toBe(configs);
        expect(plugin.meta.name).toBe('adorn');
    });

    it('boundary(globs): recommended everywhere, strict on the given files; bad globs refused', () => {
        const [everywhere, scoped] = boundary(['src/api/**']);
        expect(everywhere.files).toBeUndefined();
        expect(everywhere.rules).toEqual(recommendedRules);
        expect(scoped.files).toEqual(['src/api/**']);
        expect(scoped.rules).toEqual(strictRules);
        expect(plugin.boundary).toBe(boundary);
        expect(() => boundary([])).toThrow(TypeError);
        expect(() => boundary(['' as string])).toThrow(TypeError);
    });

    it('effects: every effects rule an error, nothing else; effectsFiles(globs) judges every file it reaches', () => {
        expect(configs.effects.plugins.adorn).toBe(plugin);
        expect(Object.keys(effectsRules).sort()).toEqual(EFFECTS_RULE_NAMES.map(n => `adorn/${n}`).sort());
        for (const level of Object.values(effectsRules)) expect(level).toBe('error');
        expect(configs.effects.rules).toBe(effectsRules);
        const scoped = effectsFiles(['src/steps/**']);
        expect(scoped.files).toEqual(['src/steps/**']);
        for (const level of Object.values(scoped.rules)) expect(level).toEqual(['error', {scope: 'all'}]);
        expect(plugin.effectsFiles).toBe(effectsFiles);
        expect(() => effectsFiles([])).toThrow(TypeError);
        expect(() => effectsFiles(['' as string])).toThrow(TypeError);
    });

    it('loads in ESLint and reports through the strict preset with type information', async () => {
        const eslint = new ESLint({
            cwd: FIXTURES,
            overrideConfigFile: true,
            overrideConfig: [
                {
                    files: ['**/*.ts'],
                    languageOptions: {
                        parser: require('@typescript-eslint/parser'),
                        parserOptions: typedParserOptions,
                    },
                },
                configs.strict as never,
            ],
        });
        const source =
            "import {Contract, GreaterThan} from '../../../index';\n" +
            '@Contract() export class A { run(@GreaterThan(0) n: number, label: string) { return [n, label]; } }\n';
        const [result] = await eslint.lintText(source, {filePath: path.join(FIXTURES, 'file.ts')});
        expect(result.messages.map(m => [m.ruleId, m.message.slice(0, 9)])).toEqual([
            ['adorn/typed-parameters', '[ADN0001]'],
        ]);
    });

    it('justify-opt-out (ADN0099): an eslint-disable of an adorn rule needs a -- reason', async () => {
        const eslint = new ESLint({
            cwd: FIXTURES,
            overrideConfigFile: true,
            overrideConfig: [
                {
                    files: ['**/*.ts'],
                    languageOptions: {
                        parser: require('@typescript-eslint/parser'),
                        parserOptions: typedParserOptions,
                    },
                    linterOptions: {reportUnusedDisableDirectives: 'off'},
                },
                configs.strict as never,
            ],
        });
        const lint = async (source: string) =>
            (await eslint.lintText(source, {filePath: path.join(FIXTURES, 'file.ts')}))[0].messages.map(
                m => m.ruleId,
            );
        expect(
            await lint('// eslint-disable-next-line adorn/typed-parameters\nexport const c = 1;\n'),
        ).toEqual(['adorn/justify-opt-out']);
        expect(
            await lint(
                '// eslint-disable-next-line adorn/typed-parameters -- pins the refusal\nexport const c = 1;\n',
            ),
        ).toEqual([]);
        expect(
            await lint('/* eslint-disable adorn/contract-spec-shape, no-console */\nexport const c = 1;\n'),
        ).toEqual(['adorn/justify-opt-out']);
        // A disable of a non-adorn rule is not adorn's business.
        expect(await lint('// eslint-disable-next-line no-console\nexport const c = 1;\n')).toEqual([]);
    });
});
