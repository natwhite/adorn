/**
 * Hence REVIEW-FR3's 20 repros (Hence `docs/lanes/review-fr3/review-fr3.repro.test.ts.txt`), ported to assert the
 * fixed behaviour (DEC-142), with a few cases beside them. Each "HOLE" or "WRONG REFUSAL" of the review now asserts
 * that the step cannot change the world outside its declaration, or that the declared use passes. Synthetic data
 * only; every file lives under one mkdtemp folder (prefix `adorn-fix-fr3-`) removed after each test; the network
 * cases use loopback servers only.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {Contracts, Effects, capabilities, contract} from '../../index';
import type {Capabilities, EffectCapability} from '../../index';
import {henceContractEffects, nodeCapabilities} from './index';
import {resetConfiguration} from '../../src/Core/Configuration';

const one = [Contracts.defined()];
let base: string; // the temp folder: root/ and outside/ under it
let root: string;
let outside: string;

beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-fix-fr3-'));
    root = path.join(base, 'root');
    outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'results'), {recursive: true});
    fs.mkdirSync(path.join(root, 'other'), {recursive: true});
    fs.mkdirSync(outside);
});

afterEach(() => {
    resetConfiguration();
    fs.rmSync(base, {recursive: true, force: true});
});

const RESULTS: EffectCapability[] = [
    {world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}},
];
const windows = process.platform === 'win32';
const unguarded = {ok: false, band: 'effects', facts: {constraint: 'unguardedCapability', blame: 'callee'}};

describe('F1: a bag the frame cannot guard fails the call', () => {
    it('a bag inside an options object fails effects: [] before the step runs (repro 1)', () => {
        const step = contract({params: one, effects: []}, (opts: {caps: Capabilities; text: string}) => {
            opts.caps.files!.writeSync('other/x', opts.text);
            return 'done';
        });
        const verdict = contract.checked({params: one, effects: []}, (opts: {caps: Capabilities}) => {
            opts.caps.files!.writeSync('other/y', 'synthetic');
            return 'done';
        })({caps: nodeCapabilities({files: {root}})});
        expect(() => step({caps: nodeCapabilities({files: {root}}), text: 'synthetic'})).toThrow(
            /Capability not guarded/,
        );
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
        expect(verdict).toMatchObject(unguarded);
        expect(verdict).not.toHaveProperty('value');
        expect(fs.existsSync(path.join(root, 'other', 'y'))).toBe(false);
    });

    it('@Effects([]) on a method whose bag is a constructor-injected field fails (repro 2)', () => {
        class Step {
            constructor(private readonly caps: Capabilities) {}
            @Effects([])
            run() {
                this.caps.files!.writeSync('other/x', 'synthetic');
                return 'done';
            }
        }
        expect(() => new Step(nodeCapabilities({files: {root}})).run()).toThrow(/Capability not guarded/);
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });

    it('a bag in an array, in a Map, or one capability passed on its own fails; a declared bag argument passes', () => {
        const caps = nodeCapabilities({files: {root}});
        const write = (c: Capabilities) => c.files!.writeSync('results/a.txt', 'synthetic');
        const declared = {params: [Contracts.defined()], effects: RESULTS};
        expect(contract.checked(declared, (list: Capabilities[]) => write(list[0]))([caps])).toMatchObject(
            unguarded,
        );
        expect(
            contract.checked(declared, (m: Map<string, Capabilities>) => write(m.get('c')!))(
                new Map([['c', caps]]),
            ),
        ).toMatchObject(unguarded);
        expect(
            contract.checked(declared, (files: NonNullable<Capabilities['files']>) =>
                files.writeSync('results/a.txt', 'synthetic'),
            )(caps.files!),
        ).toMatchObject(unguarded);
        expect(fs.existsSync(path.join(root, 'results', 'a.txt'))).toBe(false);
        expect(contract.checked(declared, write)(caps)).toMatchObject({ok: true});
        expect(fs.readFileSync(path.join(root, 'results', 'a.txt'), 'utf8')).toBe('synthetic');
    });

    it('a guarded bag handed on inside an object to a narrower step fails that step', () => {
        const inner = contract({params: one, effects: []}, (o: {caps: Capabilities}) =>
            o.caps.files!.writeSync('results/b.txt', 'synthetic'),
        );
        const outer = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) =>
            inner({caps}),
        );
        expect(outer(nodeCapabilities({files: {root}}))).toMatchObject({ok: false, band: 'body'});
        expect(fs.existsSync(path.join(root, 'results', 'b.txt'))).toBe(false);
    });
});

describe('F4: the raw bag is not reachable', () => {
    it('the process-global slot holds no raw bag; the review step cannot write (repro 3)', () => {
        const slots = (globalThis as unknown as Record<symbol, Record<string, unknown> | undefined>)[
            Symbol.for('adorn.singletons.v1')
        ];
        expect(slots?.effects).toBeUndefined();
        const verdict = contract.checked({params: one, effects: []}, (caps: Capabilities) => {
            const s = (globalThis as unknown as Record<symbol, any>)[Symbol.for('adorn.singletons.v1')];
            const raw = s.effects.raw.get(caps) as Capabilities;
            raw.files!.writeSync('other/x', 'synthetic');
            return 'raw';
        })(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'body'});
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });

    it('a forged brand gets an object guarded, not trusted', () => {
        const writes: string[] = [];
        const forged = Object.defineProperty(
            {
                files: {
                    ...nodeCapabilities({files: {root}}).files!,
                    writeSync: (p: string) => void writes.push(p),
                },
            },
            Symbol.for('adorn.effects.bag.v1'),
            {value: true},
        ) as unknown as Capabilities;
        const verdict = contract.checked({params: one, effects: []}, (caps: Capabilities) =>
            caps.files!.writeSync('other/x', 'synthetic'),
        )(forged);
        expect(verdict).toMatchObject({ok: false, band: 'effects', facts: {constraint: 'undeclaredEffect'}});
        expect(writes).toEqual([]);
    });
});

describe('F7: requires and old see guarded bags', () => {
    it('a requires clause that writes fails the effects band, and the write is not done (repro 4)', () => {
        const spec = {
            params: one,
            requires: [
                (caps: Capabilities) => {
                    caps.files!.writeSync('other/x', 'synthetic');
                    return true;
                },
            ],
            effects: [],
        };
        const verdict = contract.checked(
            spec,
            (_caps: Capabilities) => 'done',
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'effects', facts: {constraint: 'undeclaredEffect'}});
        expect(() =>
            contract(spec, (_caps: Capabilities) => 'done')(nodeCapabilities({files: {root}})),
        ).toThrow(/Effect not declared/);
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });

    it('an old capture that writes fails the effects band', () => {
        const spec = {
            params: one,
            ensures: [
                {
                    capture: (caps: Capabilities) => {
                        caps.files!.writeSync('other/x', 'synthetic');
                        return 0;
                    },
                    predicate: () => true,
                },
            ],
            effects: [],
        };
        expect(
            contract.checked(spec, (_caps: Capabilities) => 'done')(nodeCapabilities({files: {root}})),
        ).toMatchObject({ok: false, band: 'effects'});
        expect(() =>
            contract(spec, (_caps: Capabilities) => 'done')(nodeCapabilities({files: {root}})),
        ).toThrow(/Effect not declared/);
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });
});

describe('places: what a file path resolves to', () => {
    it('F3: a write through a hard link is refused; the outside file is unchanged (repro 5)', () => {
        const secret = path.join(outside, 'secret.txt');
        fs.writeFileSync(secret, 'original');
        fs.linkSync(secret, path.join(root, 'results', 'h.txt'));
        const verdict = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) =>
            caps.files!.writeSync('results/h.txt', 'changed'),
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'body'});
        expect(String((verdict as {error: Error}).error.message)).toMatch(/hard link/);
        expect(fs.readFileSync(secret, 'utf8')).toBe('original');
    });

    it('F3: the async write through a hard link is refused too', async () => {
        const secret = path.join(outside, 'secret.txt');
        fs.writeFileSync(secret, 'original');
        fs.linkSync(secret, path.join(root, 'results', 'h.txt'));
        const verdict = await contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) =>
            caps.files!.write('results/h.txt', 'changed'),
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'body'});
        expect(fs.readFileSync(secret, 'utf8')).toBe('original');
    });

    it('F3/F5: removing a hard link under a declared delete takes away that name only', () => {
        const secret = path.join(outside, 'secret.txt');
        fs.writeFileSync(secret, 'original');
        fs.linkSync(secret, path.join(root, 'results', 'h.txt'));
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['delete'], scope: {paths: ['results/**']}}]},
            (caps: Capabilities) => caps.files!.removeSync('results/h.txt'),
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: true});
        expect(fs.existsSync(path.join(root, 'results', 'h.txt'))).toBe(false);
        expect(fs.readFileSync(secret, 'utf8')).toBe('original');
    });

    it('F6 (Windows): a path naming an alternate data stream is refused; no stream is made (repro 6)', () => {
        if (!windows) return;
        const notes = path.join(root, 'notes.txt');
        fs.writeFileSync(notes, 'original');
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['create'], scope: {paths: ['**/*.log']}}]},
            (caps: Capabilities) => {
                caps.files!.writeSync('notes.txt:hidden.log', 'synthetic');
                return 'notes.txt:hidden.log';
            },
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'body'});
        expect(String((verdict as {error: Error}).error.message)).toMatch(/alternate data stream/);
        expect(fs.existsSync(`${notes}:hidden.log`)).toBe(false);
    });

    it('HOLDS (Windows): a trailing dot or space under create-only never overwrites the existing file (probe 7)', () => {
        if (!windows) return;
        const a = path.join(root, 'results', 'a.txt');
        for (const suffix of ['.', ' ', '. .']) {
            fs.writeFileSync(a, 'original');
            contract.checked(
                {
                    params: one,
                    effects: [{world: 'files', access: ['create'], scope: {paths: ['results/**']}}],
                },
                (caps: Capabilities) => caps.files!.writeSync(`results/a.txt${suffix}`, 'changed'),
            )(nodeCapabilities({files: {root}}));
            expect(fs.readFileSync(a, 'utf8')).toBe('original');
        }
    });

    it('F10: two concurrent creates of one new file: the second fails, never overwrites as a create (repro 8)', async () => {
        const fn = contract(
            {params: one, effects: [{world: 'files', access: ['create'], scope: {paths: ['results/**']}}]},
            async (caps: Capabilities) => {
                const both = await Promise.allSettled([
                    caps.files!.write('results/n.txt', 'first'),
                    caps.files!.write('results/n.txt', 'second'),
                ]);
                return both.map(r => (r.status === 'rejected' ? (r.reason as {code?: string}).code : 'done'));
            },
        );
        const outcomes = await fn(nodeCapabilities({files: {root}}));
        expect([...outcomes].sort()).toEqual(['EEXIST', 'done']);
        const landed = fs.readFileSync(path.join(root, 'results', 'n.txt'), 'utf8');
        expect(landed).toBe(outcomes[0] === 'done' ? 'first' : 'second');
    });

    it("F10: a write judged 'write' does not create a file that is gone by the time it is done", () => {
        const caps = nodeCapabilities({files: {root}});
        expect(() => caps.files!.writeSync('results/gone.txt', 'synthetic', 'write')).toThrow(/ENOENT/);
        expect(fs.existsSync(path.join(root, 'results', 'gone.txt'))).toBe(false);
    });

    it('F5 (Windows): removing a junction is judged by the junction, not its target (repro 9)', () => {
        if (!windows) return;
        fs.symlinkSync(path.join(root, 'other'), path.join(root, 'results', 'j'), 'junction');
        fs.writeFileSync(path.join(root, 'other', 'keep.txt'), 'synthetic');
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['delete'], scope: {paths: ['other']}}]},
            (caps: Capabilities) => {
                caps.files!.removeSync('results/j');
                return 'other';
            },
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'effects', facts: {params: {access: 'delete'}}});
        expect(fs.existsSync(path.join(root, 'results', 'j'))).toBe(true);
        expect(fs.readFileSync(path.join(root, 'other', 'keep.txt'), 'utf8')).toBe('synthetic');
    });

    it('F5 (Windows): a junction in results/ pointing outside the root may be removed under delete results/** (repro 10)', () => {
        if (!windows) return;
        fs.writeFileSync(path.join(outside, 'keep.txt'), 'synthetic');
        fs.symlinkSync(outside, path.join(root, 'results', 'k'), 'junction');
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['delete'], scope: {paths: ['results/**']}}]},
            (caps: Capabilities) => {
                caps.files!.removeSync('results/k');
                return 'done';
            },
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: true});
        expect(fs.existsSync(path.join(root, 'results', 'k'))).toBe(false);
        expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('synthetic');
    });

    it('probe 11: a file symbolic link, when one can be made, is removed as itself and written through to its target', () => {
        const target = path.join(root, 'other', 't.txt');
        fs.writeFileSync(target, 'x');
        try {
            fs.symlinkSync(target, path.join(root, 'results', 's.txt'), 'file');
        } catch {
            return; // EPERM without the privilege on Windows: nothing to check here
        }
        const write = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) =>
            caps.files!.writeSync('results/s.txt', 'changed'),
        )(nodeCapabilities({files: {root}}));
        expect(write).toMatchObject({ok: false, band: 'effects'});
        const remove = contract.checked(
            {params: one, effects: [{world: 'files', access: ['delete'], scope: {paths: ['results/**']}}]},
            (caps: Capabilities) => caps.files!.removeSync('results/s.txt'),
        )(nodeCapabilities({files: {root}}));
        expect(remove).toMatchObject({ok: true});
        expect(fs.readFileSync(target, 'utf8')).toBe('x');
    });

    it('F9 (decided): an unscoped files read outside the capability root is refused; the root is the world handed in (repro 12)', () => {
        const file = path.join(outside, 'in.txt');
        fs.writeFileSync(file, 'synthetic');
        const unscoped: EffectCapability[] = [
            {world: 'files', access: ['read'], scope: {unscoped: 'the compiler gives no scope'}},
        ];
        expect(
            contract.checked({params: one, effects: unscoped}, (caps: Capabilities) =>
                caps.files!.readSync(file),
            )(nodeCapabilities({files: {root}})),
        ).toMatchObject({ok: false, band: 'effects', facts: {params: {place: 'outside the root'}}});
        // Anywhere under the root is in scope.
        fs.writeFileSync(path.join(root, 'other', 'in.txt'), 'synthetic');
        expect(
            contract.checked({params: one, effects: unscoped}, (caps: Capabilities) =>
                caps.files!.readSync('other/in.txt'),
            )(nodeCapabilities({files: {root}})),
        ).toMatchObject({ok: true, value: 'synthetic'});
    });

    it('HOLDS (Windows): a \\\\?\\ absolute path to a declared place is accepted (probe 13)', () => {
        if (!windows) return;
        const target = `\\\\?\\${path.join(fs.realpathSync.native(root), 'results', 'q.txt')}`;
        const verdict = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) => {
            caps.files!.writeSync(target, 'synthetic');
            return 'written';
        })(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: true});
        expect(fs.readFileSync(path.join(root, 'results', 'q.txt'), 'utf8')).toBe('synthetic');
    });
});

describe('network, environment, hence files, lazy results', () => {
    const serve = async (handler: http.RequestListener): Promise<[http.Server, number]> => {
        const server = http.createServer(handler);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
        return [server, (server.address() as {port: number}).port];
    };
    const stop = async (...servers: http.Server[]): Promise<void> => {
        for (const s of servers) {
            s.closeAllConnections();
            await new Promise(r => s.close(r));
        }
    };

    it('F2: a redirect is not followed; following it is a new request, checked against the hosts (repro 14)', async () => {
        let hitsB = 0;
        const [b, portB] = await serve((_q, s) => {
            hitsB += 1;
            s.end('from B');
        });
        const [a, portA] = await serve((_q, s) => {
            s.writeHead(302, {location: `http://127.0.0.1:${portB}/`, connection: 'close'});
            s.end();
        });
        try {
            const spec = {
                params: one,
                effects: [
                    {
                        world: 'network' as const,
                        access: ['receive' as const, 'send' as const],
                        scope: {hosts: [`127.0.0.1:${portA}`]},
                    },
                ],
            };
            const first = await contract.checked(spec, async (caps: Capabilities) => {
                const r = await caps.network!.request(`http://127.0.0.1:${portA}/`);
                return {status: r.status, location: r.location};
            })(nodeCapabilities({network: true}));
            expect(first).toMatchObject({
                ok: true,
                value: {status: 302, location: `http://127.0.0.1:${portB}/`},
            });
            const follow = await contract.checked(spec, async (caps: Capabilities) => {
                const r = await caps.network!.request(`http://127.0.0.1:${portA}/`);
                return (await caps.network!.request(r.location!)).body;
            })(nodeCapabilities({network: true}));
            expect(follow).toMatchObject({ok: false, band: 'effects', facts: {params: {world: 'network'}}});
            expect(hitsB).toBe(0);
        } finally {
            await stop(a, b);
        }
    });

    it('F12: an IPv6 host declared with or without brackets, with or without a port, matches (repro 15)', () => {
        const net = capabilities({network: {request: async () => ({status: 200, body: ''})}});
        const sends = (host: string, url: string) =>
            contract.checked(
                {
                    params: one,
                    effects: [{world: 'network', access: ['receive', 'send'], scope: {hosts: [host]}}],
                },
                (caps: Capabilities) => {
                    void caps.network!.request(url).catch(() => undefined);
                    return 'sent';
                },
            )(net);
        for (const host of ['[::1]', '::1', '[::1]:80', '[0:0:0:0:0:0:0:1]']) {
            expect(sends(host, 'http://[::1]/')).toMatchObject({
                ok: false,
                band: 'effects',
                facts: {constraint: 'unfinishedEffect'},
            });
        }
        expect(sends('[::1]:81', 'http://[::1]/')).toMatchObject({facts: {constraint: 'undeclaredEffect'}});
        expect(sends('::2', 'http://[::1]/')).toMatchObject({facts: {constraint: 'undeclaredEffect'}});
        expect(sends('127.0.0.1', 'http://127.0.0.1:8080/')).toMatchObject({
            facts: {constraint: 'unfinishedEffect'},
        });
    });

    it('F13: environment names are matched without case where the environment ignores it (repro 16)', () => {
        const get = (caps: Capabilities) =>
            contract.checked(
                {
                    params: one,
                    effects: [{world: 'environment', access: ['read'], scope: {variables: ['PATH']}}],
                },
                (c: Capabilities) => typeof c.environment!.get('Path'),
            )(caps);
        expect(get(nodeCapabilities({environment: true}))).toMatchObject({ok: windows});
        const exact = capabilities({environment: {get: () => undefined, set: () => undefined}});
        expect(get(exact)).toMatchObject({ok: false, band: 'effects'});
        const folding = capabilities({
            environment: {namesIgnoreCase: true, get: () => undefined, set: () => undefined},
        });
        expect(get(folding)).toMatchObject({ok: true});
    });

    it('F8: henceContractEffects refuses a read capability that gives write (kind-disagrees-access) (repro 17)', () => {
        const file = (cap: Record<string, unknown>) => ({schema: 'hence.contract/0', capabilities: [cap]});
        const cap = {id: 'notes', world: 'files', access: ['write'], scope: {paths: ['results/**']}};
        expect(() => henceContractEffects(file({...cap, kind: 'read', order: 'multiset'}))).toThrow(
            /kind-disagrees-access/,
        );
        expect(() => henceContractEffects(file({...cap, order: 'multiset'}))).toThrow(/has no kind/);
        expect(() => henceContractEffects(file({...cap, kind: 'irreversible'}))).toThrow(/has no order/);
        expect(() => henceContractEffects(file({...cap, kind: 'gone', order: 'multiset'}))).toThrow(
            /kind is not one of/,
        );
        expect(() => henceContractEffects(file({...cap, kind: 'irreversible', order: 'any'}))).toThrow(
            /order is not one of/,
        );
        expect(
            henceContractEffects(
                file({
                    ...cap,
                    access: ['read', 'send'],
                    world: 'network',
                    scope: {hosts: ['h']},
                    kind: 'read',
                    order: 'multiset',
                }),
            ),
        ).toHaveLength(1);
    });

    it('F11 (decided): a declared read made while iterating a generator after the step settled is refused (repro 18)', () => {
        fs.writeFileSync(path.join(root, 'results', 'a.txt'), 'synthetic');
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['read'], scope: {paths: ['results/**']}}]},
            function* (caps: Capabilities) {
                yield caps.files!.readSync('results/a.txt');
            },
        )(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: true});
        const gen = (verdict as {value: Generator<string>}).value;
        expect(() => gen.next()).toThrow(/after the step|after it settled/);
    });
});

describe('controls that hold', () => {
    it('HOLDS: a guarded bag kept in module state and used by a later, wider call is refused as after the step (repro 19)', () => {
        let kept: Capabilities | undefined;
        const first = contract({params: one, effects: []}, (caps: Capabilities) => {
            kept = caps;
            return 'kept';
        });
        const second = contract.checked({params: one, effects: RESULTS}, (_caps: Capabilities) => {
            kept!.files!.writeSync('results/late.txt', 'synthetic');
            return 'done';
        });
        expect(first(nodeCapabilities({files: {root}}))).toBe('kept');
        const verdict = second(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'body'});
        expect(String((verdict as {error: Error}).error.message)).toMatch(/after the step|after it settled/);
        expect(fs.existsSync(path.join(root, 'results', 'late.txt'))).toBe(false);
    });

    it('HOLDS (Windows): a junction under results/ to other/ is refused for a write (repro 20)', () => {
        if (!windows) return;
        fs.symlinkSync(path.join(root, 'other'), path.join(root, 'results', 'alias'), 'junction');
        const verdict = contract.checked({params: one, effects: RESULTS}, (caps: Capabilities) => {
            caps.files!.writeSync('results/alias/x', 'synthetic');
            return 'done';
        })(nodeCapabilities({files: {root}}));
        expect(verdict).toMatchObject({ok: false, band: 'effects'});
        expect(fs.existsSync(path.join(root, 'other', 'x'))).toBe(false);
    });
});
