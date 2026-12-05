/**
 * The worlds DEC-143 added to the capability bag (`rows`, `service`, `messages`, `secrets`, `programs`, `memory`,
 * `person`), each use checked against the declared access and scope; and the two worlds adorn refuses to declare
 * (`device`, `component`: `not-enforced`). Every capability here is an in-memory fake: no real world is touched.
 */

import {Contracts, Effects, capabilities, contract, setValueDisclosure, setViolationPolicy} from '../index';
import type {Capabilities, EffectCapability} from '../index';
import {resetConfiguration} from '../src/Core/Configuration';
import {resetValueDisclosure} from '../src/Core/redaction';
import {henceContractEffects} from '../addons/effects';

const one = [Contracts.defined()];

afterEach(() => {
    resetConfiguration();
    resetValueDisclosure();
});

interface FakeWorld {
    readonly rows: Map<string, Map<unknown, unknown>>;
    readonly sent: Array<{channel: string; message: string}>;
    readonly requests: string[];
    readonly runs: Array<{executable: string; args: ReadonlyArray<string>}>;
    readonly memory: Map<string, unknown>;
    readonly told: string[];
    /** Every operation the raw capabilities performed, in order: what the guard let through. */
    readonly done: string[];
}

const fakeWorld = (): FakeWorld => ({
    rows: new Map([['notes', new Map<unknown, unknown>([['a', 'first']])]]),
    sent: [],
    requests: [],
    runs: [],
    memory: new Map<string, unknown>([['counter', 1]]),
    told: [],
    done: [],
});

function fakeCapabilities(w: FakeWorld): Capabilities {
    const table = (t: string) => {
        let rows = w.rows.get(t);
        if (!rows) {
            rows = new Map();
            w.rows.set(t, rows);
        }
        return rows;
    };
    return capabilities({
        rows: {
            get: async (t, key) => (w.done.push(`rows.get ${t}`), table(t).get(key)),
            query: async t => (w.done.push(`rows.query ${t}`), [...table(t).values()]),
            put: async (t, key, row, mode) => {
                w.done.push(`rows.put ${t} ${mode ?? 'upsert'}`);
                const rows = table(t);
                if (mode === 'create' && rows.has(key)) throw new Error('already there');
                if (mode === 'write' && !rows.has(key)) throw new Error('not there');
                rows.set(key, row);
            },
            remove: async (t, key) => void (w.done.push(`rows.remove ${t}`), table(t).delete(key)),
        },
        service: {
            request: async url => (
                w.done.push(`service.request ${url}`),
                w.requests.push(url),
                {status: 200, body: 'ok'}
            ),
        },
        messages: {
            send: async (channel, message) =>
                void (w.done.push(`messages.send ${channel}`), w.sent.push({channel, message})),
            receive: async channel => (w.done.push(`messages.receive ${channel}`), 'hello'),
        },
        secrets: {read: async name => (w.done.push(`secrets.read ${name}`), `value of ${name}`)},
        programs: {
            run: async (executable, args) => {
                w.done.push(`programs.run ${executable}`);
                w.runs.push({executable, args});
                return {status: 0, stdout: '', stderr: ''};
            },
        },
        memory: {
            has: o => w.memory.has(o),
            read: o => (w.done.push(`memory.read ${o}`), w.memory.get(o)),
            write: (o, value, mode) => {
                w.done.push(`memory.write ${o} ${mode ?? 'none'}`);
                if (mode === 'create' && w.memory.has(o)) throw new Error('already there');
                if (mode === 'write' && !w.memory.has(o)) throw new Error('not there');
                w.memory.set(o, value);
            },
            remove: o => void (w.done.push(`memory.remove ${o}`), w.memory.delete(o)),
        },
        person: {
            send: async (whom, message) =>
                void (w.done.push(`person.send ${whom}`), w.told.push(`${whom}: ${message}`)),
            receive: async whom => (w.done.push(`person.receive ${whom}`), 'yes'),
        },
    });
}

type Step = (caps: Capabilities) => unknown;

/** Run a step under `contract.checked` with the declared effects; the verdict and what the raw world saw. */
async function judge(
    effects: EffectCapability[],
    step: Step,
): Promise<{ok: boolean; band?: string; facts?: unknown; world: FakeWorld}> {
    const world = fakeWorld();
    const verdict = (await contract.checked({params: one, effects}, step)(fakeCapabilities(world))) as {
        ok: boolean;
        band?: string;
        facts?: unknown;
    };
    return {ok: verdict.ok, band: verdict.band, facts: verdict.facts, world};
}

describe('rows: the table is the place; put with no mode is judged as create and write (DEC-143)', () => {
    const READ: EffectCapability = {world: 'rows', access: ['read'], scope: {tables: ['notes']}};

    it('a declared read of a declared table passes', async () => {
        const r = await judge([READ], async caps => {
            await caps.rows!.get('notes', 'a');
            await caps.rows!.query('notes');
        });
        expect(r.ok).toBe(true);
        expect(r.world.done).toEqual(['rows.get notes', 'rows.query notes']);
    });

    it('a read of another table fails the effects band and is not done', async () => {
        const r = await judge([READ], caps => caps.rows!.get('accounts', 'a'));
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.done).toEqual([]);
    });

    it('a put with no mode needs create and write: write alone fails, and nothing is written', async () => {
        const r = await judge([{world: 'rows', access: ['write'], scope: {tables: ['notes']}}], caps =>
            caps.rows!.put('notes', 'a', 'changed'),
        );
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.rows.get('notes')!.get('a')).toBe('first');
        const both = await judge(
            [{world: 'rows', access: ['create', 'write'], scope: {tables: ['notes']}}],
            caps => caps.rows!.put('notes', 'b', 'second'),
        );
        expect(both.ok).toBe(true);
        expect(both.world.done).toEqual(['rows.put notes upsert']);
    });

    it("a put in 'write' mode needs only write, and the mode reaches the implementation", async () => {
        const r = await judge([{world: 'rows', access: ['write'], scope: {tables: ['notes']}}], caps =>
            caps.rows!.put('notes', 'a', 'changed', 'write'),
        );
        expect(r.ok).toBe(true);
        expect(r.world.done).toEqual(['rows.put notes write']);
        const create = await judge([{world: 'rows', access: ['write'], scope: {tables: ['notes']}}], caps =>
            caps.rows!.put('notes', 'z', 'new', 'create'),
        );
        expect(create).toMatchObject({ok: false, band: 'effects'});
    });

    it('a remove needs delete', async () => {
        const r = await judge(
            [{world: 'rows', access: ['create', 'write'], scope: {tables: ['notes']}}],
            caps => caps.rows!.remove('notes', 'a'),
        );
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.rows.get('notes')!.has('a')).toBe(true);
    });

    it('an unscoped rows capability reaches any table, with the access given', async () => {
        const r = await judge(
            [{world: 'rows', access: ['read'], scope: {unscoped: 'the tables are chosen at run time'}}],
            caps => caps.rows!.query('anything'),
        );
        expect(r.ok).toBe(true);
    });

    it('a table name is matched exactly, case included (fails closed)', async () => {
        const r = await judge([READ], caps => caps.rows!.get('Notes', 'a'));
        expect(r).toMatchObject({ok: false, band: 'effects'});
    });

    it('a mode that is not create or write is refused before anything is done', async () => {
        const r = await judge(
            [{world: 'rows', access: ['create', 'write'], scope: {tables: ['notes']}}],
            caps => caps.rows!.put('notes', 'a', 'x', 'append' as never),
        );
        expect(r.ok).toBe(false);
        expect(r.world.done).toEqual([]);
    });
});

describe('service: judged by host and port, send and receive, a world apart from network (DEC-143)', () => {
    it('a declared host passes; another host fails and is not reached', async () => {
        const decl: EffectCapability[] = [
            {world: 'service', access: ['receive', 'send'], scope: {hosts: ['api.example.test']}},
        ];
        expect((await judge(decl, caps => caps.service!.request('https://api.example.test/v1'))).ok).toBe(
            true,
        );
        const other = await judge(decl, caps => caps.service!.request('https://other.example.test/v1'));
        expect(other).toMatchObject({ok: false, band: 'effects'});
        expect(other.world.requests).toEqual([]);
    });

    it('a network capability does not give the service world', async () => {
        const r = await judge(
            [{world: 'network', access: ['receive', 'send'], scope: {hosts: ['api.example.test']}}],
            caps => caps.service!.request('https://api.example.test/v1'),
        );
        expect(r).toMatchObject({ok: false, band: 'effects'});
    });

    it('send alone does not give a request, which also receives', async () => {
        const r = await judge(
            [{world: 'service', access: ['send'], scope: {hosts: ['api.example.test']}}],
            caps => caps.service!.request('https://api.example.test/v1'),
        );
        expect(r).toMatchObject({ok: false, band: 'effects'});
    });
});

describe('messages: the channel is the place (DEC-143)', () => {
    const SEND: EffectCapability = {world: 'messages', access: ['send'], scope: {channels: ['orders']}};

    it('a send on a declared channel passes; on another, it fails and nothing is sent', async () => {
        const ok = await judge([SEND], caps => caps.messages!.send('orders', 'one'));
        expect(ok.ok).toBe(true);
        expect(ok.world.sent).toEqual([{channel: 'orders', message: 'one'}]);
        const other = await judge([SEND], caps => caps.messages!.send('audit', 'one'));
        expect(other).toMatchObject({ok: false, band: 'effects'});
        expect(other.world.sent).toEqual([]);
    });

    it('send does not give receive', async () => {
        const r = await judge([SEND], caps => caps.messages!.receive('orders'));
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.done).toEqual([]);
    });
});

describe('secrets: the name is the place, matched exactly; the value is never in a violation (DEC-143)', () => {
    const DECL: EffectCapability[] = [{world: 'secrets', access: ['read'], scope: {names: ['db-password']}}];

    it('a declared name is read; another is refused and not read', async () => {
        expect((await judge(DECL, caps => caps.secrets!.read('db-password'))).ok).toBe(true);
        const other = await judge(DECL, caps => caps.secrets!.read('signing-key'));
        expect(other).toMatchObject({ok: false, band: 'effects'});
        expect(other.world.done).toEqual([]);
        expect(other.facts).toMatchObject({
            constraint: 'undeclaredEffect',
            params: {world: 'secrets', access: 'read', operation: 'secrets.read', place: '[REDACTED]'},
        });
    });

    it('a name that differs only in case is another name (fails closed)', async () => {
        const r = await judge(DECL, caps => caps.secrets!.read('DB-PASSWORD'));
        expect(r).toMatchObject({ok: false, band: 'effects'});
    });
});

describe('programs: the executable as the step names it is the place (DEC-143)', () => {
    const GIT: EffectCapability[] = [{world: 'programs', access: ['run'], scope: {executables: ['git']}}];

    it('a declared executable runs; another is refused and not run', async () => {
        const ok = await judge(GIT, caps => caps.programs!.run('git', ['status']));
        expect(ok.ok).toBe(true);
        expect(ok.world.runs).toEqual([{executable: 'git', args: ['status']}]);
        const other = await judge(GIT, caps => caps.programs!.run('curl', ['https://example.test']));
        expect(other).toMatchObject({ok: false, band: 'effects'});
        expect(other.world.runs).toEqual([]);
    });

    it('a path to the declared program is another place: names are not resolved (fails closed)', async () => {
        const r = await judge(GIT, caps => caps.programs!.run('/usr/bin/git', []));
        expect(r).toMatchObject({ok: false, band: 'effects'});
    });

    it('the arguments are copied before the judgement, and must be strings', async () => {
        const args = ['status'];
        const ok = await judge(GIT, caps => {
            const pending = caps.programs!.run('git', args);
            args.push('--porcelain');
            return pending;
        });
        expect(ok.world.runs[0].args).toEqual(['status']);
        const bad = await judge(GIT, caps => caps.programs!.run('git', [1 as unknown as string]));
        expect(bad.ok).toBe(false);
        expect(bad.world.runs).toEqual([]);
    });

    it('a run the step does not await did not finish in the step', async () => {
        const r = await judge(GIT, caps => {
            void caps.programs!.run('git', ['status']);
            return 'returned';
        });
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.facts).toMatchObject({constraint: 'unfinishedEffect'});
    });
});

describe('memory: shared objects with writes semantics (DEC-143)', () => {
    it('changing an object that is there is write; making one is create', async () => {
        const WRITE: EffectCapability[] = [
            {world: 'memory', access: ['read', 'write'], scope: {objects: ['counter']}},
        ];
        const ok = await judge(WRITE, caps =>
            caps.memory!.write('counter', (caps.memory!.read('counter') as number) + 1),
        );
        expect(ok.ok).toBe(true);
        expect(ok.world.memory.get('counter')).toBe(2);
        expect(ok.world.done).toEqual(['memory.read counter', 'memory.write counter write']);
        const make = await judge([{world: 'memory', access: ['write'], scope: {objects: ['cache']}}], caps =>
            caps.memory!.write('cache', {}),
        );
        expect(make).toMatchObject({ok: false, band: 'effects'});
        expect(make.world.memory.has('cache')).toBe(false);
    });

    it('a write then restore of an undeclared object is still a violation', async () => {
        const r = await judge([{world: 'memory', access: ['read'], scope: {objects: ['counter']}}], caps => {
            const before = caps.memory!.read('counter');
            caps.memory!.write('counter', 99);
            caps.memory!.write('counter', before);
        });
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.memory.get('counter')).toBe(1);
    });

    it('has is a read of the object; remove needs delete', async () => {
        const r = await judge([{world: 'memory', access: ['read'], scope: {objects: ['other']}}], caps =>
            caps.memory!.has('counter'),
        );
        expect(r).toMatchObject({ok: false, band: 'effects'});
        const del = await judge(
            [{world: 'memory', access: ['delete'], scope: {objects: ['counter']}}],
            caps => caps.memory!.remove('counter'),
        );
        expect(del.ok).toBe(true);
        expect(del.world.memory.has('counter')).toBe(false);
    });
});

describe('person: the people told are the place (DEC-144; DEC-143 had access only)', () => {
    const ADA = 'the person whose notes these are';
    const TELL: EffectCapability[] = [{world: 'person', access: ['send'], scope: {people: [ADA]}}];

    it('send to a person in scope passes; receive is not given and is not done', async () => {
        const ok = await judge(TELL, caps => caps.person!.send(ADA, 'done'));
        expect(ok.ok).toBe(true);
        expect(ok.world.told).toEqual([`${ADA}: done`]);
        const ask = await judge(TELL, caps => caps.person!.receive(ADA));
        expect(ask).toMatchObject({ok: false, band: 'effects'});
        expect(ask.world.done).toEqual([]);
    });

    it('send to a person outside the scope fails and is not done; names match exactly', async () => {
        for (const whom of ['a neighbour', ADA.toUpperCase(), ` ${ADA}`]) {
            const r = await judge(TELL, caps => caps.person!.send(whom, 'done'));
            expect(r).toMatchObject({ok: false, band: 'effects'});
            expect(r.world.done).toEqual([]);
        }
    });

    it('unscoped gives any person the access', async () => {
        const r = await judge(
            [{world: 'person', access: ['receive'], scope: {unscoped: 'whoever is at the keyboard'}}],
            caps => caps.person!.receive('the person at the keyboard'),
        );
        expect(r.ok).toBe(true);
    });

    it('a violation redacts the person by default, as every other named place', () => {
        setValueDisclosure('none');
        const fn = contract({params: one, effects: TELL}, (caps: Capabilities) => caps.person!.receive(ADA));
        return expect(fn(fakeCapabilities(fakeWorld()))).rejects.toThrow(
            /person receive at \[REDACTED\] \(person\.receive\)/,
        );
    });

    it("a person capability with another world's scope member is refused at declaration", () => {
        expect(() =>
            contract(
                {params: one, effects: [{world: 'person', access: ['send'], scope: {names: ['ada']}}]},
                () => 1,
            ),
        ).toThrow(/scope member 'names' is not person's: 'people' or 'unscoped'/);
    });
});

describe('an empty declaration refuses every new world (DEC-139 with DEC-143)', () => {
    it.each<[string, Step]>([
        ['rows', caps => caps.rows!.query('notes')],
        ['service', caps => caps.service!.request('https://api.example.test/')],
        ['messages', caps => caps.messages!.send('orders', 'x')],
        ['secrets', caps => caps.secrets!.read('db-password')],
        ['programs', caps => caps.programs!.run('git', [])],
        ['memory', caps => caps.memory!.read('counter')],
        ['person', caps => caps.person!.send('x', 'x')],
    ])('%s', async (_world, step) => {
        const r = await judge([], step);
        expect(r).toMatchObject({ok: false, band: 'effects'});
        expect(r.world.done).toEqual([]);
    });
});

describe('the enforcing paths refuse the use (DEC-139 item 2)', () => {
    it('contract() throws and the row is not written', async () => {
        const world = fakeWorld();
        const fn = contract(
            {params: one, effects: [{world: 'rows', access: ['read'], scope: {tables: ['notes']}}]},
            (caps: Capabilities) => caps.rows!.put('notes', 'a', 'x', 'write'),
        );
        await expect(fn(fakeCapabilities(world))).rejects.toThrow(/Effect not declared/);
        expect(world.rows.get('notes')!.get('a')).toBe('first');
    });

    it("@Effects with the 'warn' policy lets the use go ahead, logged", async () => {
        setViolationPolicy('warn');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            class Step {
                @Effects([{world: 'messages', access: ['send'], scope: {channels: ['orders']}}])
                async run(caps: Capabilities) {
                    await caps.messages!.send('audit', 'x');
                }
            }
            const world = fakeWorld();
            await new Step().run(fakeCapabilities(world));
            expect(world.sent).toEqual([{channel: 'audit', message: 'x'}]);
            expect(warn.mock.calls.some(c => String(c[0]).includes('Effect not declared'))).toBe(true);
        } finally {
            warn.mockRestore();
        }
    });

    it('a member of a new world handed over outside its bag fails the call (DEC-142)', async () => {
        const world = fakeWorld();
        const verdict = (await contract.checked(
            {
                params: [Contracts.defined()],
                effects: [{world: 'secrets', access: ['read'], scope: {names: ['x']}}],
            },
            (opts: {secrets: unknown}) => opts,
        )({secrets: fakeCapabilities(world).secrets})) as {ok: boolean; band?: string};
        expect(verdict).toMatchObject({ok: false, band: 'effects'});
    });
});

describe('capabilities() checks the new members', () => {
    it('refuses a member missing an operation', () => {
        expect(() => capabilities({rows: {get: async () => 1}} as never)).toThrow(
            /rows\.query must be a function/,
        );
        expect(() => capabilities({memory: {read: () => 1}} as never)).toThrow(
            /memory\.has must be a function/,
        );
    });

    it('refuses device and component as bag members: there is no capability for them', () => {
        expect(() => capabilities({device: {}} as never)).toThrow(
            /'device' is not a capability adorn guards/,
        );
        expect(() => capabilities({component: {}} as never)).toThrow(
            /'component' is not a capability adorn guards/,
        );
    });
});

describe('device and component are refused at declaration: not enforced (DEC-143)', () => {
    const DEVICE = {
        world: 'device',
        access: ['write'],
        scope: {unscoped: 'which printer is not known here'},
    } as const;
    const COMPONENT = {world: 'component', access: ['send'], scope: {unscoped: 'the step beneath'}} as const;

    it.each([
        ['device', DEVICE],
        ['component', COMPONENT],
    ])('%s: contract(), contract.checked and @Effects refuse it', (world, cap) => {
        const text = new RegExp(`world '${world}' is not enforced by adorn \\(not-enforced\\).*DEC-143`);
        expect(() => contract({params: one, effects: [cap]}, () => 1)).toThrow(text);
        expect(() => contract.checked({params: one, effects: [cap]}, () => 1)).toThrow(text);
        expect(() => {
            class Step {
                @Effects([cap])
                run() {
                    return 1;
                }
            }
            return Step;
        }).toThrow(text);
    });

    it('a Hence contract that declares one is read, and refused when it is declared', () => {
        const file = {
            schema: 'hence.contract/0',
            capabilities: [{id: 'printer', ...DEVICE, kind: 'irreversible', order: 'sequence'}],
        };
        const effects = henceContractEffects(file);
        expect(effects).toHaveLength(1);
        expect(() => contract({params: one, effects}, () => 1)).toThrow(/not-enforced/);
    });
});
