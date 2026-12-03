/**
 * The DEC-044/DEC-045 isolation guarantee for `adorn/effects` (DEC-139): the add-on reaches Node (`fs`, `path`,
 * `crypto`) and must keep it out of the core. No file under `src/` and not `index.ts` imports the add-on; the add-on's
 * production code imports adorn only through the package root; its names do not leak onto the root; and the core
 * runtime dependency set stays `{tslib}`.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as adorn from '../../index';

const ROOT = path.resolve(__dirname, '..', '..');

function walk(dir: string, ext: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, ext, out);
        else if (entry.name.endsWith(ext)) out.push(full);
    }
    return out;
}

describe('adorn/effects stays out of core (DEC-044, DEC-139)', () => {
    it('no file under src/ and not index.ts imports the add-on', () => {
        const files = [path.join(ROOT, 'index.ts'), ...walk(path.join(ROOT, 'src'), '.ts')];
        const offenders = files.filter(f => /addons\/effects/.test(fs.readFileSync(f, 'utf8')));
        expect(offenders).toEqual([]);
    });

    it('no core file imports fs, path, crypto or child_process', () => {
        const IMPORT_RE =
            /(from\s+['"](node:)?(fs|path|crypto|child_process)['"]|require\(\s*['"](node:)?(fs|path|crypto|child_process)['"]\s*\))/;
        const files = [path.join(ROOT, 'index.ts'), ...walk(path.join(ROOT, 'src'), '.ts')].filter(
            f => !f.endsWith('.test.ts') && !f.includes(`${path.sep}cli${path.sep}`),
        );
        const offenders = files.filter(f => IMPORT_RE.test(fs.readFileSync(f, 'utf8')));
        expect(offenders).toEqual([]);
    });

    it("the add-on's production code imports adorn only through the package root (DEC-045)", () => {
        const files = walk(__dirname, '.ts').filter(f => !f.endsWith('.test.ts'));
        for (const f of files) {
            const text = fs.readFileSync(f, 'utf8');
            expect(text).not.toMatch(/from\s+['"]\.\.\/\.\.\/src\//);
        }
    });

    it('the add-on is not re-exported from the root index', () => {
        for (const name of ['nodeCapabilities', 'henceContractEffects', 'HENCE_CONTRACT_SCHEMA']) {
            expect(adorn).not.toHaveProperty(name);
        }
    });

    it('the core runtime dependency set is unchanged: {tslib} only', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        expect(Object.keys(pkg.dependencies || {})).toEqual(['tslib']);
    });

    it('the add-on is a subpath export with a build entry', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        expect(pkg.exports['./effects'].require).toBe('./dist/addons/effects/index.js');
        expect(fs.readFileSync(path.join(ROOT, 'tsup.config.ts'), 'utf8')).toMatch(
            /'effects\/index': 'addons\/effects\/index.ts'/,
        );
    });
});
