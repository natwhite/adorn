/**
 * `nodeCapabilities`' programs and memory (DEC-143): a declared run of Node itself (`process.execPath`, no shell)
 * happens and returns its status and output, an undeclared executable is not started; shared objects in the caller's
 * map follow writes semantics, and a write is done in the mode judged.
 */

import * as os from 'os';
import {Contracts, contract} from '../../index';
import type {Capabilities} from '../../index';
import {nodeCapabilities} from './index';

const one = [Contracts.defined()];

describe('nodeCapabilities: programs (DEC-143)', () => {
    const node = process.execPath;

    it('a declared executable runs with no shell and gives back its status and output', async () => {
        const fn = contract(
            {params: one, effects: [{world: 'programs', access: ['run'], scope: {executables: [node]}}]},
            (caps: Capabilities) =>
                caps.programs!.run(node, ['-e', 'process.stdout.write("ran"); process.exit(3)']),
        );
        const result = await fn(nodeCapabilities({programs: {cwd: os.tmpdir()}}));
        expect(result).toEqual({status: 3, stdout: 'ran', stderr: ''});
    });

    it('an undeclared executable is refused and not started', async () => {
        const fn = contract(
            {params: one, effects: [{world: 'programs', access: ['run'], scope: {executables: ['git']}}]},
            (caps: Capabilities) => caps.programs!.run(node, ['-e', 'process.exit(0)']),
        );
        await expect(fn(nodeCapabilities({programs: {cwd: os.tmpdir()}}))).rejects.toThrow(
            /Effect not declared/,
        );
    });

    it('an executable that cannot be started rejects the use', async () => {
        const missing = 'adorn-no-such-program-143';
        const fn = contract(
            {params: one, effects: [{world: 'programs', access: ['run'], scope: {executables: [missing]}}]},
            (caps: Capabilities) => caps.programs!.run(missing, []),
        );
        await expect(fn(nodeCapabilities({programs: {cwd: os.tmpdir()}}))).rejects.toThrow(/ENOENT/);
    });

    it('needs the directory it runs in', () => {
        expect(() => nodeCapabilities({programs: {cwd: ''}})).toThrow(/programs\.cwd must be a path/);
    });
});

describe('nodeCapabilities: memory (DEC-143)', () => {
    it('a declared write changes an object in the shared map; an undeclared one is not done', () => {
        const store = new Map<string, unknown>([['counter', 1]]);
        const bump = contract(
            {
                params: one,
                effects: [{world: 'memory', access: ['read', 'write'], scope: {objects: ['counter']}}],
            },
            (caps: Capabilities) =>
                caps.memory!.write('counter', (caps.memory!.read('counter') as number) + 1),
        );
        bump(nodeCapabilities({memory: {store}}));
        expect(store.get('counter')).toBe(2);
        const other = contract(
            {
                params: one,
                effects: [{world: 'memory', access: ['read', 'write'], scope: {objects: ['counter']}}],
            },
            (caps: Capabilities) => caps.memory!.write('cache', 1),
        );
        expect(() => other(nodeCapabilities({memory: {store}}))).toThrow(/Effect not declared/);
        expect(store.has('cache')).toBe(false);
    });

    it('a stated mode the object does not match fails in the implementation', () => {
        const store = new Map<string, unknown>([['counter', 1]]);
        const fn = contract(
            {params: one, effects: [{world: 'memory', access: ['create'], scope: {objects: ['counter']}}]},
            (caps: Capabilities) => caps.memory!.write('counter', 5, 'create'),
        );
        expect(() => fn(nodeCapabilities({memory: {store}}))).toThrow(/already there/);
        expect(store.get('counter')).toBe(1);
    });

    it('needs the map that holds the objects', () => {
        expect(() => nodeCapabilities({memory: {store: {} as never}})).toThrow(/memory\.store must be a Map/);
    });
});
