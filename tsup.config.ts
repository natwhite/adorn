import {defineConfig} from 'tsup';

/**
 * ESM dual build — ADDITIVE (DEC-096).
 *
 * The CJS build stays the untouched `tsc` dist-mirror (`dist/index.js` + `dist/src/**` + `dist/addons/**` +
 * the CLI + the sensitive-flow detector), preserving every runtime-`require` path, the `bin`, and the
 * `tslib`-only isolation of the core graph. This pass adds one ESM bundle per entry point — the root, the four curated
 * subpaths, and the three add-ons — into `dist/esm/`, so a modern consumer's `import` resolves to real ESM a bundler can tree-shake, while
 * `require('adorn')` still resolves to the identical CJS. Types are shared: the `.d.ts` the CJS `tsc` already
 * emits are referenced by both `exports` conditions, so tsup emits no declarations here.
 *
 * One core per load (DEC-100): `splitting` puts every src module the entries share into `chunk-*.mjs` files the
 * entries import, so `adorn` + `adorn/introspection` (or any add-on) loaded together run ONE copy of each core
 * module, exactly as the CJS mirror does. Without it each entry inlined its own core, and module-local state that
 * is per-copy by design (the `defineConstraint` table, DEC-095) split between them: `normalise` from the subpath
 * could not rehydrate an identity the root had registered. A chunk holds only modules shared by its importers,
 * so the add-ons' optional peers stay in the add-on entries (DEC-096 isolation). `clean` empties `dist/esm`
 * first, so a rebuild never leaves a stale hashed chunk to be packed.
 *
 * A note on decorators and duplicated core: adorn authors legacy (experimental) TypeScript decorators, whose
 * SYNTAX esbuild transforms; adorn never reads its OWN decorator metadata (only a consumer's
 * `design:paramtypes`), so esbuild's lack of `emitDecoratorMetadata` is irrelevant to the shipped runtime
 * (DEC-004). A consumer mixing conditions — `adorn` through `require` and `adorn/otel` through `import` — still
 * has two core copies (one per build), which is SAFE because of the process-global singletons (DEC-095): both
 * copies share one registry/sink/config on `globalThis`.
 */
export default defineConfig({
    entry: {
        index: 'index.ts',
        // The DEC-097 curation subpaths — the same symbols, off the root barrel so they tree-shake out.
        schema: 'schema.ts',
        introspection: 'introspection.ts',
        observe: 'observe.ts',
        privacy: 'privacy.ts',
        'otel/index': 'addons/otel/index.ts',
        'test/index': 'addons/test/index.ts',
        'eslint/index': 'addons/eslint/index.ts',
        'effects/index': 'addons/effects/index.ts',
        // The run record and its replay (Hence DEC-404 to DEC-406).
        'record/index': 'addons/record/index.ts',
    },
    outDir: 'dist/esm',
    format: ['esm'],
    outExtension: () => ({js: '.mjs'}),
    target: 'es2019',
    platform: 'node',
    dts: false,
    sourcemap: false,
    clean: true,
    splitting: true,
    treeshake: true,
    // Never inline a dependency (tslib) or the add-ons' optional peers — the same externalisation the CJS
    // isolation guarantee relies on.
    external: [
        'tslib',
        '@opentelemetry/api',
        'fast-check',
        '@typescript-eslint/utils',
        'eslint',
        'typescript',
    ],
});
