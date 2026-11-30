// Executable-docs check (dogfood). Every `import ... from 'adorn...'` in the README and the published
// guides must resolve to a REAL export of the named entry point — verified against the PACKED artifact
// (`npm pack`), not source aliases — under three consumer module modes: ESM/NodeNext, CJS/Node16, and
// bundler. This is what stops a doc example from importing a symbol off the wrong entry point (exactly
// the DEC-097 subpath move that broke the 0.1.0 README hero import).
//
//   node scripts/docs/check-docs.mjs            # build, pack, build 3 fixtures, typecheck the imports
//   TGZ=/abs/path.tgz node scripts/docs/check-docs.mjs   # reuse an existing tarball (skip build+pack)
//
// It extracts only the IMPORT statements (not the illustrative bodies, which use stub placeholders), and
// typechecks each as its own module against the installed package's types. A moved/renamed/removed export,
// or an exports-map that forgets a subpath's types under one resolution mode, fails the build.
//
// Each fixture then RUNS the packed entry points together (packed-runtime.mjs, DEC-100): the root beside
// `adorn/introspection` and beside `adorn/observe`, and `adorn/introspection` alone, under both `import` and
// `require`. A build that gives two entry points separate copies of a shared table fails here.
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PROBES} from './packed-runtime.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const {version} = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, {encoding: 'utf8', ...opts});
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// npm ships as a .cmd shim on Windows, and Node 22 refuses to spawnSync a .cmd without a shell.
const runNpm = (args, opts = {}) => run(npm, args, {shell: process.platform === 'win32', ...opts});

// The published, reader-facing docs whose imports must stay runnable.
const DOC_FILES = [
    'README.md',
    'docs/decorators.md',
    'docs/schemas.md',
    'docs/functional-api.md',
    'docs/observability.md',
    'docs/add-ons.md',
    'docs/contract-diff.md',
];

// 1. Extract every adorn import statement from fenced ts/typescript and js/javascript/mjs/cjs code blocks
//    (handles multi-line import lists and `import type`). The `adorn/eslint` config example is a js block.
const blockRe = /```(?:ts|typescript|js|javascript|mjs|cjs)\r?\n([\s\S]*?)```/g;
// The import clause may span lines but never crosses another `from '...'`, so a non-adorn import above an adorn one
// (`import tseslint from 'typescript-eslint'`) is not swallowed into it.
const importRe =
    /^[ \t]*import\s+(?:type\s+)?(?:(?!\bfrom\s*['"])[\s\S])*?from\s*['"](adorn(?:\/[\w-]+)?)['"];?/gm;
const imports = [];
for (const rel of DOC_FILES) {
    const text = readFileSync(join(repo, rel), 'utf8');
    for (let bm; (bm = blockRe.exec(text));) {
        const block = bm[1];
        for (let im; (im = importRe.exec(block));) {
            imports.push({file: rel, specifier: im[1], statement: im[0].trim()});
        }
    }
}
if (imports.length === 0) {
    console.error('No adorn imports found in the docs — extraction is broken, failing loudly.');
    process.exit(1);
}
const specifiers = [...new Set(imports.map(i => i.specifier))].sort();
console.log(
    `Extracted ${imports.length} adorn import statement(s) across entry points: ${specifiers.join(', ')}`,
);
// Every published entry point is imported by at least one documented example, so a subpath whose guide example
// lives in a fence this script does not read (as `adorn/eslint`'s js block once did) fails here, not silently.
const {exports: exportMap} = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const entryPoints = Object.keys(exportMap)
    .filter(key => key !== './package.json')
    .map(key => (key === '.' ? 'adorn' : `adorn/${key.slice(2)}`));
const undocumented = entryPoints.filter(entry => !specifiers.includes(entry));
if (undocumented.length > 0) {
    console.error(
        `No documented example imports ${undocumented.join(', ')}: extraction missed a fence, failing loudly.`,
    );
    process.exit(1);
}

// 2. Build dist, then pack the tarball. We never parse npm's stdout: the `prepare` lifecycle script
//    prints to stdout during pack (even with --ignore-scripts on some npm versions), which would corrupt
//    a --json parse. Instead we pack into a fresh empty directory and find the single *.tgz by listing it.
let tgz = process.env.TGZ;
if (!tgz) {
    console.log('Building dist and packing the artifact...');
    runNpm(['run', 'build'], {cwd: repo, stdio: 'ignore'});
    const packDir = mkdtempSync(join(tmpdir(), 'adorn-pack-'));
    runNpm(['pack', '--pack-destination', packDir], {cwd: repo, stdio: 'ignore'});
    const tgzName = readdirSync(packDir).find(f => f.endsWith('.tgz'));
    if (!tgzName) {
        console.error('npm pack produced no .tgz in', packDir);
        process.exit(1);
    }
    tgz = join(packDir, tgzName);
}
tgz = resolve(tgz);
console.log('Artifact:', tgz, '\n');

// 3. Three consumer fixtures, each installing the packed artifact and typechecking the extracted imports.
const fixtures = [
    {name: 'esm-nodenext', type: 'module', module: 'NodeNext', moduleResolution: 'NodeNext'},
    {name: 'cjs-node16', type: 'commonjs', module: 'Node16', moduleResolution: 'Node16'},
    {name: 'bundler', type: 'module', module: 'ESNext', moduleResolution: 'Bundler'},
];
const tsc = join(repo, 'node_modules', 'typescript', 'bin', 'tsc');
const workRoot = mkdtempSync(join(tmpdir(), 'adorn-docs-'));
let failed = false;
for (const fx of fixtures) {
    const dir = join(workRoot, fx.name);
    mkdirSync(join(dir, 'src'), {recursive: true});
    writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({name: `fx-${fx.name}`, private: true, version: '0.0.0', type: fx.type}, null, 2),
    );
    writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: {
                    module: fx.module,
                    moduleResolution: fx.moduleResolution,
                    target: 'ES2020',
                    strict: true,
                    skipLibCheck: true,
                    noEmit: true,
                    esModuleInterop: true,
                    types: [],
                },
                include: ['src'],
            },
            null,
            2,
        ),
    );
    // One module per import statement, so identical symbols across blocks never collide as duplicates.
    imports.forEach((imp, i) =>
        writeFileSync(join(dir, 'src', `b${i}.ts`), `${imp.statement}\nexport {};\n`),
    );
    runNpm(['install', '--no-audit', '--no-fund', '--silent', tgz], {cwd: dir, stdio: 'ignore'});
    try {
        run(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], {cwd: dir});
        console.log(
            `PASS  ${fx.name.padEnd(12)} — ${imports.length} imports resolve (${fx.moduleResolution})`,
        );
        // The version is readable through the exports map, so a consumer can record which adorn it ran
        // without git. Checked at runtime under both the require and the import condition.
        const cjs = run(
            process.execPath,
            ['-e', "process.stdout.write(require('adorn/package.json').version)"],
            {cwd: dir},
        );
        const esm = run(
            process.execPath,
            [
                '--no-warnings',
                '--input-type=module',
                '-e',
                "const {default: p} = await import('adorn/package.json', {with: {type: 'json'}}); process.stdout.write(p.version)",
            ],
            {cwd: dir},
        );
        if (cjs !== version || esm !== version) {
            throw Object.assign(new Error('version mismatch'), {
                stdout: `adorn/package.json read ${cjs} / ${esm}, expected ${version}\n`,
            });
        }
        console.log(`PASS  ${fx.name.padEnd(12)} — adorn/package.json reads ${version} (require + import)`);
        // The entry points work together at runtime, not only resolve (DEC-100).
        for (const probe of PROBES) {
            writeFileSync(join(dir, probe.file), probe.source);
            try {
                run(process.execPath, [probe.file], {cwd: dir});
            } catch (e) {
                e.stdout = `${probe.file}:\n${e.stdout || ''}`;
                throw e;
            }
        }
        console.log(
            `PASS  ${fx.name.padEnd(12)} — ${PROBES.length} runtime probes over the packed entry points`,
        );
    } catch (e) {
        failed = true;
        console.log(`FAIL  ${fx.name} (${fx.moduleResolution})`);
        console.log((e.stdout || '') + (e.stderr || ''));
    }
}
rmSync(workRoot, {recursive: true, force: true});

if (failed) {
    console.error(
        '\nDocs import check FAILED — a documented import does not resolve, or a runtime probe failed, against the packed artifact.',
    );
    process.exit(1);
}
console.log(
    '\nDocs import check OK — every documented import resolves under ESM/NodeNext, CJS/Node16, and bundler, and the packed entry points run together.',
);
