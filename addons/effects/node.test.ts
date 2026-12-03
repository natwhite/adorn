/**
 * `nodeCapabilities` over a real temporary directory (DEC-139): a declared write under `results/` lands, an
 * undeclared one to `other/` fails the effects band (blamed on the callee) and is not done, a write then restore
 * fails, and a scope is matched on the resolved real path, so a junction or symbolic link named like a declared
 * place but pointing elsewhere is judged by where it points.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {Contracts, Effects, contract} from '../../index';
import type {Capabilities, EffectCapability} from '../../index';
import {nodeCapabilities} from './index';

const RESULTS: EffectCapability[] = [
    {world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}},
];
const one = [Contracts.defined()];

let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-effects-'));
    fs.mkdirSync(path.join(root, 'results'));
    fs.mkdirSync(path.join(root, 'other'));
});

afterEach(() => {
    fs.rmSync(root, {recursive: true, force: true});
});

describe('nodeCapabilities: files (DEC-139)', () => {
    const writeTo = (target: string) => (caps: Capabilities) => {
        caps.files!.writeSync(target, 'synthetic');
        return target;
    };

    it('a declared write under results/ passes and lands', () => {
        const fn = contract({params: one, effects: RESULTS}, writeTo('results/out.txt'));
        expect(fn(nodeCapabilities({files: {root}}))).toBe('results/out.txt');
        expect(fs.readFileSync(path.join(root, 'results', 'out.txt'), 'utf8')).toBe('synthetic');
    });

    it('an undeclared write to other/x fails the effects band, blamed on the callee, and is not done', () => {
        const verdict = contract.checked(
            {params: one, effects: RESULTS},
            writeTo('other/x'),
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {
                constraint: 'undeclaredEffect',
                params: {world: 'files', access: 'create'},
                blame: 'callee',
            },
        });
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
        const fn = contract({params: one, effects: RESULTS}, writeTo('other/x'));
        expect(() => fn(nodeCapabilities({files: {root}}))).toThrow(/Effect not declared/);
    });

    it('a step declaring no effects that writes a file fails, on the decorator path too', () => {
        class Step {
            @Effects([])
            run(caps: Capabilities) {
                return writeTo('results/out.txt')(caps);
            }
        }
        expect(() => new Step().run(nodeCapabilities({files: {root}}))).toThrow(/declares no effects/);
        expect(fs.existsSync(path.join(root, 'results', 'out.txt'))).toBe(false);
    });

    it('a write then restore fails, though the file ends as it began', () => {
        fs.writeFileSync(path.join(root, 'other', 'x'), 'before');
        const verdict = contract.checked(
            {
                params: one,
                effects: [...RESULTS, {world: 'files', access: ['read'], scope: {paths: ['other/**']}}],
            },
            (caps: Capabilities) => {
                const before = caps.files!.readSync('other/x');
                try {
                    caps.files!.writeSync('other/x', 'after');
                } finally {
                    caps.files!.writeSync('other/x', before);
                }
            },
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'effects', facts: {params: {access: 'write'}}});
        expect(fs.readFileSync(path.join(root, 'other', 'x'), 'utf8')).toBe('before');
    });

    it('a path through a junction is judged by where it points (resolved real path, DEC-139 item 5)', () => {
        // `results/alias` looks like a declared place but is a junction (no privilege needed on Windows; a
        // directory symbolic link elsewhere) to `other/`.
        fs.symlinkSync(path.join(root, 'other'), path.join(root, 'results', 'alias'), 'junction');
        const verdict = contract.checked(
            {params: one, effects: RESULTS},
            writeTo('results/alias/x'),
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'effects'});
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });

    it('a path that leaves the root is outside every scope', () => {
        // The capability's root is `results/`, so `../escape.txt` would land in the test's own directory, which is
        // removed afterwards, never in the shared temporary directory.
        const verdict = contract.checked(
            {
                params: one,
                effects: [{world: 'files', access: ['create'], scope: {unscoped: 'synthetic: any file'}}],
            },
            writeTo('../escape.txt'),
        )(nodeCapabilities({files: {root: path.join(root, 'results')}}));
        expect(verdict).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {params: {place: 'outside the root'}},
        });
        expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
    });

    it('an awaited asynchronous write passes; one left pending does not finish in the step', async () => {
        const awaited = contract.checked({params: one, effects: RESULTS}, async (caps: Capabilities) => {
            await caps.files!.write('results/a.txt', '1');
        });
        await expect(awaited(nodeCapabilities({files: {root}}))).resolves.toMatchObject({ok: true});
        let late: Promise<void> | undefined;
        const left = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) => {
            late = caps.files!.write('results/b.txt', '1');
            return 0;
        });
        expect(left(nodeCapabilities({files: {root}}))).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {constraint: 'unfinishedEffect'},
        });
        await late;
    });
});

describe('nodeCapabilities: the other worlds (DEC-139)', () => {
    it('makes only the capabilities asked for', () => {
        expect(Object.keys(nodeCapabilities({clock: true}))).toEqual(['clock']);
        expect(Object.keys(nodeCapabilities({}))).toEqual([]);
    });

    it('an undeclared clock or random read fails; a declared one passes', () => {
        const caps = nodeCapabilities({clock: true, randomness: {source: 'seeded', seed: 7}});
        const read = (c: Capabilities) => [c.clock!.now(), c.randomness!.next()];
        expect(contract.checked({params: one, effects: []}, read)(caps)).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {params: {world: 'clock', place: 'wall'}},
        });
        expect(
            contract.checked(
                {params: one, effects: [{world: 'clock', access: ['read'], scope: {clocks: ['wall']}}]},
                read,
            )(caps),
        ).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {params: {world: 'randomness', place: 'seeded'}},
        });
        expect(
            contract.checked(
                {
                    params: one,
                    effects: [
                        {world: 'clock', access: ['read'], scope: {clocks: ['wall']}},
                        {world: 'randomness', access: ['read'], scope: {sources: ['seeded']}},
                    ],
                },
                read,
            )(caps),
        ).toMatchObject({ok: true});
    });

    it('a seeded source repeats its draws; the cryptographic one says what it is', () => {
        const a = nodeCapabilities({randomness: {source: 'seeded', seed: 7}}).randomness!;
        const b = nodeCapabilities({randomness: {source: 'seeded', seed: 7}}).randomness!;
        expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
        expect(nodeCapabilities({randomness: {source: 'cryptographic'}}).randomness!.source).toBe(
            'cryptographic',
        );
    });

    it('a log writer is required, not defaulted', () => {
        const lines: string[] = [];
        const caps = nodeCapabilities({
            observability: {write: (channel, message) => void lines.push(`${channel}: ${message}`)},
        });
        contract(
            {
                params: one,
                effects: [{world: 'observability', access: ['write'], scope: {channels: ['night']}}],
            },
            (c: Capabilities) => c.observability!.write('night', 'copied'),
        )(caps);
        expect(lines).toEqual(['night: copied']);
    });
});
