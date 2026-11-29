/**
 * The isolation guarantee for `adorn/eslint` (DEC-132, owner decision T1), the DEC-019/073 rule applied to the lint
 * plugin: its dependencies (`@typescript-eslint/*`, `eslint`) are optional peers that only this subpath loads. The
 * core (`index.ts`, the curated subpaths, `src/**`) imports none of them, the built core requires none of them, and
 * the plugin is not re-exported from the root. `typescript` stays where it already was: the CLI's lazy `require`
 * (`src/cli/check.ts`), never a static import of the library.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as adorn from '../../index';

const ROOT = path.resolve(__dirname, '..', '..');
const ENTRIES = ['index.ts', 'schema.ts', 'introspection.ts', 'observe.ts', 'privacy.ts'];

function walk(dir: string, ext: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, ext, out);
        else if (
            entry.name.endsWith(ext) &&
            !entry.name.endsWith('.test.ts') &&
            !entry.name.endsWith('.d.ts')
        )
            out.push(full);
    }
    return out;
}

const PEER_IMPORT =
    /(from\s+['"](@typescript-eslint\/[\w-]+|eslint)['"]|require\(\s*['"](@typescript-eslint\/[\w-]+|eslint)['"]\s*\))/;
const STATIC_TS_IMPORT = /^\s*import\s+(?!type\b)[^;]*from\s+['"]typescript['"]/m;

describe('the lint plugin stays out of core (DEC-132, T1)', () => {
    const coreSources = [...ENTRIES.map(e => path.join(ROOT, e)), ...walk(path.join(ROOT, 'src'), '.ts')];

    it('the plugin dependencies are installed as devDependencies (sanity)', () => {
        expect(() => require.resolve('@typescript-eslint/utils')).not.toThrow();
        expect(() => require.resolve('eslint')).not.toThrow();
    });

    it('no core source imports @typescript-eslint/* or eslint', () => {
        expect(coreSources.filter(f => PEER_IMPORT.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    });

    it('no core source statically imports typescript (the CLI loads it lazily)', () => {
        expect(coreSources.filter(f => STATIC_TS_IMPORT.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    });

    it('the plugin itself does import them (so the scan above can see such an import)', () => {
        expect(PEER_IMPORT.test(fs.readFileSync(path.join(__dirname, 'utils.ts'), 'utf8'))).toBe(true);
    });

    it('the built core (dist/index.js + dist/src) requires none of them; dist/addons/eslint does', () => {
        const distIndex = path.join(ROOT, 'dist', 'index.js');
        if (!fs.existsSync(distIndex)) return; // not built in this run; the source scan is the build-independent guarantee
        const REQUIRE = /require\(\s*['"](@typescript-eslint\/[\w-]+|eslint)['"]\s*\)/;
        const core = [
            distIndex,
            ...['schema', 'introspection', 'observe', 'privacy'].map(e => path.join(ROOT, 'dist', `${e}.js`)),
        ];
        const coreFiles = [...core, ...walk(path.join(ROOT, 'dist', 'src'), '.js')].filter(f =>
            fs.existsSync(f),
        );
        expect(coreFiles.filter(f => REQUIRE.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
        const plugin = path.join(ROOT, 'dist', 'addons', 'eslint', 'utils.js');
        if (fs.existsSync(plugin)) expect(REQUIRE.test(fs.readFileSync(plugin, 'utf8'))).toBe(true);
    });

    it('the plugin is not re-exported from the root index', () => {
        for (const name of ['rules', 'configs', 'boundary', 'recommendedRules', 'strictRules']) {
            expect(adorn).not.toHaveProperty(name);
        }
    });
});
