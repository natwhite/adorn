/**
 * The DEC-044/DEC-045 isolation guarantee for `adorn/record` (Hence DEC-405): the add-on reaches Node (`fs`, `crypto`,
 * `async_hooks`) and stays out of the core. No core file imports it; its production code reaches adorn only through the
 * package root, `adorn/observe` and the `adorn/effects` add-on; its names are not on the root; it is a subpath export
 * with a build entry.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as adorn from '../../index';

const ROOT = path.resolve(__dirname, '..', '..');

function walk(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
}

describe('adorn/record stays out of core (DEC-044, Hence DEC-405)', () => {
    it('no file under src/ and not index.ts or observe.ts imports the add-on', () => {
        const files = [
            path.join(ROOT, 'index.ts'),
            path.join(ROOT, 'observe.ts'),
            ...walk(path.join(ROOT, 'src')),
        ];
        expect(files.filter(f => /addons\/record/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    });

    it('no core file imports async_hooks', () => {
        const files = [path.join(ROOT, 'index.ts'), ...walk(path.join(ROOT, 'src'))].filter(
            f => !f.endsWith('.test.ts'),
        );
        expect(files.filter(f => /['"](node:)?async_hooks['"]/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    });

    it("the add-on's production code reaches adorn only through the root, adorn/observe, adorn/introspection and adorn/effects", () => {
        for (const f of walk(__dirname).filter(x => !x.endsWith('.test.ts'))) {
            const imports = [...fs.readFileSync(f, 'utf8').matchAll(/from\s+'([^']+)'/g)].map(m => m[1]);
            for (const i of imports.filter(x => x.startsWith('.'))) {
                expect(
                    ['../../index', '../../observe', '../../introspection', '../effects'].includes(i) ||
                        i.startsWith('./'),
                ).toBe(true);
            }
        }
    });

    it('the add-on is not re-exported from the root index', () => {
        for (const name of [
            'createRecorder',
            'recordingCapabilities',
            'replay',
            'recordRun',
            'setCallRecorder',
        ]) {
            expect(adorn).not.toHaveProperty(name);
        }
    });

    it('the add-on is a subpath export with a build entry, and the core runtime dependencies are unchanged', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        expect(pkg.exports['./record'].require).toBe('./dist/addons/record/index.js');
        expect(pkg.exports['./record'].import).toBe('./dist/esm/record/index.mjs');
        expect(fs.readFileSync(path.join(ROOT, 'tsup.config.ts'), 'utf8')).toMatch(
            /'record\/index': 'addons\/record\/index.ts'/,
        );
        expect(Object.keys(pkg.dependencies || {})).toEqual(['tslib']);
    });
});
