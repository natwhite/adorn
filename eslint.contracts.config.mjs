// @ts-check
/**
 * The typed contract lint over adorn's own `examples/` and `test/` (DEC-134, owner decision T7).
 *
 * `npm run lint:contracts` runs `adorn/eslint`'s `strict` preset, loaded through the package's own `adorn/eslint`
 * subpath (Node's self-reference), so it dogfoods the built plugin exactly as a consumer loads it: run it after
 * `npm run build`. It is separate from `eslint.config.mjs`, which stays non-typed for the rest of the tree (GAP-5);
 * only these two folders pay for a type-checked program, and only the adorn rules run here.
 *
 * `examples/` teach style, so they pass with no opt-outs. `test/` pins refusals on purpose, so each deliberate
 * violation says why: an `// adorn-allow: <reason>` comment for an opt-out of a strict default, or an
 * `eslint-disable ... -- <reason>` for a test of the refused form itself (both checked by ADN0099).
 */
import tseslint from 'typescript-eslint';
import adorn from 'adorn/eslint';

const files = ['examples/**/*.ts', 'test/**/*.ts'];

export default tseslint.config(
    {ignores: ['**/dist/**', 'node_modules/**', 'coverage/**', '.claude/**']},
    {
        // The parser and the typescript-eslint plugin (no rules), so a disable comment naming one of its rules in a
        // test file still resolves.
        ...tseslint.configs.base,
        files,
        languageOptions: {
            ...tseslint.configs.base.languageOptions,
            parserOptions: {project: './tsconfig.test.json', tsconfigRootDir: import.meta.dirname},
        },
        // The main config owns the other rules' directives; here only the adorn rules run.
        linterOptions: {reportUnusedDisableDirectives: 'off'},
    },
    {...adorn.configs.strict, files},
);
