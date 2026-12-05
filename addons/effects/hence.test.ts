/**
 * A step bound to a Hence `hence.contract/0` file (DEC-139): its capabilities, read by `henceContractEffects`, are
 * the step's declared effects, enforced on each call. The files are copied byte for byte from Hence, or written by
 * Hence's compiler (DEC-144), as `test/vectors/PROVENANCE.md` records; their SHA-256 is checked here.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {Contracts, Effects, capabilities, contract} from '../../index';
import type {Capabilities} from '../../index';
import {contractSnapshot} from '../../src/Projections/contractDiff';
import {henceContractEffects, nodeCapabilities} from './index';

const VECTORS = path.join(__dirname, '..', '..', 'test', 'vectors', 'hence');
const COPIES: Record<string, string> = {
    'notes.copy@1.0.0.contract.json': 'db00d4da37f50f1098b8ff8fc8dd130eec5ef7dbaece8c04962d9fcb5b56d884',
    'notes.journal@1.0.0.contract.json': '7bc4a86999697ce1f43228187ab57602f2fbc49063f33388c72d693f9d42fea5',
    'notes.restore@1.0.0.contract.json': '6b48cd5ffc1ff32d329dd45c52aa6f155bfde816602ef3749823d146a776ca58',
    'notes.restore@1.0.0.layered.contract.json':
        '3418ea14b1474bb368f54de18babdd2e17048b530470cc2a4227e91548255420',
    'notes.journal@1.0.0.person.contract.json':
        'cb0fbf10025206cf307eef1d67ac455b3d900dd7c66dbe862a2f618082de86a8',
};
const load = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(VECTORS, name), 'utf8'));
const one = [Contracts.defined()];

describe('the copied hence.contract/0 files', () => {
    it.each(Object.entries(COPIES))('%s is the copy PROVENANCE.md records', (name, sha) => {
        const bytes = fs.readFileSync(path.join(VECTORS, name));
        expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(sha);
    });
});

describe('henceContractEffects (DEC-139)', () => {
    it('reads world, access and scope, and drops what an enforcer of the frame does not need', () => {
        expect(henceContractEffects(load('notes.copy@1.0.0.contract.json'))).toEqual([
            {
                id: 'notes',
                world: 'files',
                access: ['read'],
                scope: {
                    unscoped:
                        'the effect contract this was compiled from states no scope, and the compiler gives none',
                },
            },
            {
                id: 'backup',
                world: 'rows',
                access: ['create', 'read', 'write'],
                scope: {
                    unscoped:
                        'the effect contract this was compiled from states no scope, and the compiler gives none',
                },
            },
        ]);
    });

    it('refuses what is not a hence.contract/0 file, and a capability member the format does not define', () => {
        expect(() => henceContractEffects({schema: 'adorn.contract/1'})).toThrow(
            /schema is "adorn.contract\/1"/,
        );
        const file = load('notes.journal@1.0.0.contract.json') as {
            capabilities: Array<Record<string, unknown>>;
        };
        file.capabilities[0].reach = 'all';
        expect(() => henceContractEffects(file)).toThrow(/has the member 'reach'/);
    });
});

describe('the members Hence added to a capability are read (DEC-144; Hence DEC-168, DEC-171, DEC-174)', () => {
    const NO_SCOPE =
        'the effect contract this was compiled from states no scope, and the compiler gives none';

    it('operations (Hence DEC-174): the restore step, which uses get only, reads as rows read', () => {
        expect(henceContractEffects(load('notes.restore@1.0.0.contract.json'))).toEqual([
            {id: 'backup', world: 'rows', access: ['read'], scope: {unscoped: NO_SCOPE}},
        ]);
    });

    it('things (Hence DEC-171): the restore step compiled with its effects document', () => {
        expect(henceContractEffects(load('notes.restore@1.0.0.layered.contract.json'))).toEqual([
            {
                id: 'backup',
                world: 'rows',
                access: ['read'],
                scope: {
                    unscoped:
                        'the world things that list this binding in their bindings (backup (files)) are not of the kind it reaches (rows), so none states its scope',
                },
            },
        ]);
    });

    it('people (Hence DEC-168): a person capability scoped by the people told', () => {
        const effects = henceContractEffects(load('notes.journal@1.0.0.person.contract.json'));
        expect(effects).toEqual([
            {
                id: 'journal',
                world: 'person',
                access: ['send'],
                scope: {people: ['the person whose notes these are']},
            },
        ]);
        expect(() => contract({params: one, effects}, () => 1)).not.toThrow();
    });

    type Cap = Record<string, unknown>;
    const restore = (): {capabilities: Cap[]} =>
        load('notes.restore@1.0.0.contract.json') as {capabilities: Cap[]};
    const layered = (): {capabilities: Cap[]} =>
        load('notes.restore@1.0.0.layered.contract.json') as {capabilities: Cap[]};

    it.each<[string, (c: Cap) => void, RegExp]>([
        ['an empty list', c => (c.operations = []), /operations names no operation/],
        ['not a list', c => (c.operations = 'get'), /operations must be a list/],
        ['an empty name', c => (c.operations = ['']), /operations\[0\] is not a non-empty string/],
        [
            'a name the effect does not offer',
            c => (c.operations = ['query']),
            /'query' is not offered by its effect \(get, put\)/,
        ],
        ['a repeat', c => (c.operations = ['get', 'get']), /operations is not a set/],
        ['out of order', c => (c.operations = ['put', 'get']), /operations is not a set/],
        ['no effect beside it', c => delete c.effect, /states operations but carries no effect/],
    ])('operations refused as Hence refuses it: %s', (_what, change, message) => {
        const file = restore();
        change(file.capabilities[0]);
        expect(() => henceContractEffects(file)).toThrow(message);
    });

    it.each<[string, (c: Cap) => void, RegExp]>([
        ['an empty list', c => (c.things = []), /things names no world thing/],
        ['not a list', c => (c.things = 'backup'), /things must be a list/],
        ['a name not a string', c => (c.things = [1]), /things\[0\] is not a non-empty string/],
        ['a repeat', c => (c.things = ['backup', 'backup']), /things is not a set/],
    ])('things refused as Hence refuses it: %s', (_what, change, message) => {
        const file = layered();
        change(file.capabilities[0]);
        expect(() => henceContractEffects(file)).toThrow(message);
    });
});

describe('a step bound to notes.restore@1.0.0 (operations: get) is enforced accordingly', () => {
    const backupDrive = (done: string[]) =>
        capabilities({
            rows: {
                get: async (t: string) => (done.push(`get ${t}`), 'a copy'),
                query: async (t: string) => (done.push(`query ${t}`), []),
                put: async (t: string) => void done.push(`put ${t}`),
                remove: async (t: string) => void done.push(`remove ${t}`),
            },
        });
    const effects = () => henceContractEffects(load('notes.restore@1.0.0.contract.json'));

    it('reading a copy passes', async () => {
        const done: string[] = [];
        const step = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.rows!.get('copies', {name: 'n1', night: '2026-12-01'}),
        );
        expect(await step(backupDrive(done))).toMatchObject({ok: true, value: 'a copy'});
        expect(done).toEqual(['get copies']);
    });

    it('a query passes too: the operation names are not enforced, only the access they need (DEC-144 item 2)', async () => {
        const done: string[] = [];
        const step = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.rows!.query('copies'),
        );
        expect(await step(backupDrive(done))).toMatchObject({ok: true});
        expect(done).toEqual(['query copies']);
    });

    it('writing a copy fails and is not done: the binding states get only, so the access is read', async () => {
        const done: string[] = [];
        const step = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.rows!.put('copies', 'n1', 'changed', 'write'),
        );
        expect(await step(backupDrive(done))).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {params: {world: 'rows', access: 'write'}},
        });
        expect(done).toEqual([]);
    });
});

describe('a step bound to the person-scoped journal (Hence DEC-168) is enforced accordingly', () => {
    const OWNER = 'the person whose notes these are';
    const person = (told: string[]) =>
        capabilities({
            person: {
                send: async (whom: string, message: string) => void told.push(`${whom}: ${message}`),
                receive: async () => 'yes',
            },
        });
    const effects = () => henceContractEffects(load('notes.journal@1.0.0.person.contract.json'));

    it('telling the person the contract names passes', async () => {
        const told: string[] = [];
        const step = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.person!.send(OWNER, 'note copied'),
        );
        expect(await step(person(told))).toMatchObject({ok: true});
        expect(told).toEqual([`${OWNER}: note copied`]);
    });

    it('telling someone else fails and is not done', async () => {
        const told: string[] = [];
        const step = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.person!.send('a neighbour', 'note copied'),
        );
        expect(await step(person(told))).toMatchObject({ok: false, band: 'effects'});
        expect(told).toEqual([]);
    });
});

describe('a step bound to notes.copy@1.0.0 is enforced accordingly', () => {
    let root: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'adorn-hence-'));
        fs.mkdirSync(path.join(root, 'notes'));
        fs.writeFileSync(path.join(root, 'notes', 'n1.txt'), 'synthetic note');
    });
    afterEach(() => fs.rmSync(root, {recursive: true, force: true}));

    const effects = () => henceContractEffects(load('notes.copy@1.0.0.contract.json'));

    it('reading a note passes: the files capability gives read, unscoped', () => {
        const copy = contract({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.files!.readSync('notes/n1.txt'),
        );
        expect(copy(nodeCapabilities({files: {root}}))).toBe('synthetic note');
    });

    it('writing a file fails: the contract gives files read only', () => {
        const copy = contract.checked({params: one, effects: effects()}, (caps: Capabilities) =>
            caps.files!.writeSync('notes/n1.txt', 'changed'),
        );
        expect(copy(nodeCapabilities({files: {root}}))).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {params: {world: 'files', access: 'write'}, blame: 'callee'},
        });
        expect(fs.readFileSync(path.join(root, 'notes', 'n1.txt'), 'utf8')).toBe('synthetic note');
    });

    it('reading the clock fails: the contract declares no clock', () => {
        class Copy {
            @Effects(effects())
            run(caps: Capabilities) {
                return caps.clock!.now();
            }
        }
        expect(() => new Copy().run(nodeCapabilities({clock: true}))).toThrow(/declares no clock effect/);
    });

    it("the snapshot carries the file's capabilities as its effects", () => {
        const copy = contract({params: one, effects: effects()}, (_caps: Capabilities) => 0);
        expect(contractSnapshot(copy).effects!.map(e => `${e.id}:${e.world}:${e.access.join('/')}`)).toEqual([
            'notes:files:read',
            'backup:rows:create/read/write',
        ]);
    });
});

describe('a step bound to notes.journal@1.0.0', () => {
    it('writes to the record (observability write, unscoped) and may not touch files', () => {
        const lines: string[] = [];
        const caps = nodeCapabilities({observability: {write: (c, m) => void lines.push(`${c}: ${m}`)}});
        const journal = contract.checked(
            {params: one, effects: henceContractEffects(load('notes.journal@1.0.0.contract.json'))},
            (c: Capabilities) => {
                c.observability!.write('night', 'note copied');
                return 1;
            },
        );
        expect(journal(caps)).toMatchObject({ok: true, value: 1});
        expect(lines).toEqual(['night: note copied']);
    });
});
