/**
 * DEC-188: `nodeCapabilities({files: {root, readsRoot: false}})` never reads the root folder for a path with no link
 * on the way, and answers every place as `readsRoot: true` does; a link, a junction, a root reached through one, or a
 * path that leaves the root is judged against the root's real path, as before.
 * DEC-189: `programs.env` is the program's whole environment.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {Contracts, contract} from '../../index';
import type {Capabilities, EffectCapability} from '../../index';
import {nodeCapabilities} from './index';

const one = [Contracts.defined()];

let base: string;
let root: string;

beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-reads-root-')));
    root = path.join(base, 'root');
    fs.mkdirSync(path.join(root, 'results'), {recursive: true});
    fs.mkdirSync(path.join(root, 'other'));
    fs.mkdirSync(path.join(base, 'outside'));
    fs.writeFileSync(path.join(root, 'results', 'a.txt'), 'synthetic a');
    fs.writeFileSync(path.join(root, 'other', 'b.txt'), 'synthetic b');
    fs.writeFileSync(path.join(base, 'outside', 'c.txt'), 'synthetic c');
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(base, {recursive: true, force: true});
});

/** Every path the file system was asked to resolve or stat while `run` ran. */
function touched(run: () => void): string[] {
    const seen: string[] = [];
    const real = fs.realpathSync.native;
    const realSpy = jest.spyOn(fs.realpathSync, 'native').mockImplementation(((
        p: fs.PathLike,
        o?: unknown,
    ) => {
        seen.push(String(p));
        return real(p, o as never);
    }) as typeof fs.realpathSync.native);
    const lstat = fs.lstatSync;
    // The module object itself: the namespace import's members are getters, which cannot be spied on.
    const lstatSpy = jest.spyOn(require('fs') as typeof fs, 'lstatSync').mockImplementation(((
        p: fs.PathLike,
        o?: unknown,
    ) => {
        seen.push(String(p));
        return lstat(p, o as never);
    }) as typeof fs.lstatSync);
    try {
        run();
    } finally {
        realSpy.mockRestore();
        lstatSpy.mockRestore();
    }
    return seen;
}

const link = (target: string, at: string) =>
    fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

describe('nodeCapabilities: files.readsRoot (DEC-188)', () => {
    it('making the bag reads nothing with readsRoot: false, and the root with the default (control)', () => {
        expect(touched(() => nodeCapabilities({files: {root, readsRoot: false}}))).toEqual([]);
        expect(touched(() => nodeCapabilities({files: {root}}))).toEqual([root]);
    });

    it('a file, and a file to be made in a folder, are located without reading the root', () => {
        const files = nodeCapabilities({files: {root, readsRoot: false}}).files!;
        const seen = touched(() => {
            expect(files.locate('results/a.txt')).toBe('results/a.txt');
            expect(files.locate('results/new.txt')).toBe('results/new.txt');
            expect(files.locateEntry('results/a.txt')).toBe('results/a.txt');
        });
        expect(seen).not.toContain(root);
        expect(seen.every(p => p.startsWith(path.join(root, 'results')))).toBe(true);
    });

    it('answers every place as the default does', () => {
        link(path.join(root, 'other'), path.join(root, 'results', 'inner'));
        link(path.join(base, 'outside'), path.join(root, 'results', 'away'));
        const paths = [
            'results/a.txt',
            'results/new.txt',
            'results/deeper/new.txt',
            'results/inner/b.txt',
            'results/inner/new.txt',
            'results/away/c.txt',
            'results/away/new.txt',
            'results/../other/b.txt',
            '../outside/c.txt',
            '../root/results/a.txt',
            '.',
            path.join(root, 'results', 'a.txt'),
            path.join(base, 'outside', 'c.txt'),
        ];
        const lazy = nodeCapabilities({files: {root, readsRoot: false}}).files!;
        const eager = nodeCapabilities({files: {root}}).files!;
        for (const p of paths) {
            expect([p, lazy.locate(p)]).toEqual([p, eager.locate(p)]);
            expect([p, lazy.locateEntry(p)]).toEqual([p, eager.locateEntry(p)]);
        }
        expect(lazy.locate('results/away/c.txt')).toBeUndefined();
        expect(lazy.locate('results/inner/b.txt')).toBe('other/b.txt');
        expect(lazy.locateEntry('results/away')).toBe('results/away');
    });

    it('a root reached through a link is resolved, and answers as the default does', () => {
        const alias = path.join(base, 'alias');
        link(root, alias);
        const lazy = nodeCapabilities({files: {root: alias, readsRoot: false}}).files!;
        const eager = nodeCapabilities({files: {root: alias}}).files!;
        const seen = touched(() => expect(lazy.locate('results/a.txt')).toBe('results/a.txt'));
        expect(seen).toContain(alias);
        for (const p of ['results/a.txt', 'results/new.txt', '../outside/c.txt', '../root/other/b.txt'])
            expect([p, lazy.locate(p)]).toEqual([p, eager.locate(p)]);
        expect(lazy.readSync('results/a.txt')).toBe('synthetic a');
    });

    it('a declared step reads and writes through it, and a junction to an undeclared folder is still refused', () => {
        const effects: EffectCapability[] = [
            {world: 'files', access: ['read', 'create', 'write'], scope: {paths: ['results/**']}},
        ];
        link(path.join(root, 'other'), path.join(root, 'results', 'alias'));
        const copy = contract({params: one, effects}, (caps: Capabilities) => {
            caps.files!.writeSync('results/out.txt', caps.files!.readSync('results/a.txt'));
            return 'done';
        });
        expect(copy(nodeCapabilities({files: {root, readsRoot: false}}))).toBe('done');
        expect(fs.readFileSync(path.join(root, 'results', 'out.txt'), 'utf8')).toBe('synthetic a');
        const through = contract({params: one, effects}, (caps: Capabilities) =>
            caps.files!.writeSync('results/alias/b.txt', 'changed'),
        );
        expect(() => through(nodeCapabilities({files: {root, readsRoot: false}}))).toThrow(
            /Effect not declared/,
        );
        expect(fs.readFileSync(path.join(root, 'other', 'b.txt'), 'utf8')).toBe('synthetic b');
    });

    it('refuses a readsRoot that is not a boolean', () => {
        expect(() => nodeCapabilities({files: {root, readsRoot: 'no' as never}})).toThrow(
            /files\.readsRoot must be a boolean/,
        );
    });
});

describe('nodeCapabilities: programs.env (DEC-189)', () => {
    const node = process.execPath;
    const show =
        'process.stdout.write(JSON.stringify([process.env.ADORN_GIVEN_189 ?? null, process.env[process.argv[1]] === undefined ? null : process.argv[1]]))';
    const effects: EffectCapability[] = [{world: 'programs', access: ['run'], scope: {executables: [node]}}];
    const runShow = contract({params: one, effects}, (caps: Capabilities) =>
        caps.programs!.run(node, ['-e', show, MARK]),
    );

    // A variable of this process's real environment stands for it (Jest's process.env is a copy, which a program does
    // not inherit). Not PATH on Windows: libuv copies PATH and ten others from the parent when env lacks them.
    const MARK = process.platform === 'win32' ? 'OS' : 'PATH';

    it('a program started with env sees exactly it, not this process environment', async () => {
        const result = await runShow(
            nodeCapabilities({programs: {cwd: os.tmpdir(), env: {ADORN_GIVEN_189: 'given'}}}),
        );
        expect(JSON.parse(result.stdout)).toEqual(['given', null]);
    });

    it('without env it inherits this process environment (control)', async () => {
        const result = await runShow(nodeCapabilities({programs: {cwd: os.tmpdir()}}));
        expect(JSON.parse(result.stdout)).toEqual([null, MARK]);
    });

    it('the environment is copied when the bag is made', async () => {
        const env: Record<string, string> = {ADORN_GIVEN_189: 'first'};
        const caps = nodeCapabilities({programs: {cwd: os.tmpdir(), env}});
        env.ADORN_GIVEN_189 = 'changed';
        expect(JSON.parse((await runShow(caps)).stdout)).toEqual(['first', null]);
    });

    it('refuses an env that is not an object of strings', () => {
        expect(() => nodeCapabilities({programs: {cwd: os.tmpdir(), env: {A: 1 as never}}})).toThrow(
            /programs\.env\.A must be a string/,
        );
        expect(() => nodeCapabilities({programs: {cwd: os.tmpdir(), env: [] as never}})).toThrow(
            /programs\.env must be an object of strings/,
        );
    });
});
