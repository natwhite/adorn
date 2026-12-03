/**
 * A step bound to a Hence `hence.contract/0` file (DEC-139): its capabilities, read by `henceContractEffects`, are
 * the step's declared effects, enforced on each call. The files are copied byte for byte from Hence
 * (`test/vectors/PROVENANCE.md`), and their SHA-256 is checked here.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {Contracts, Effects, contract} from '../../index';
import type {Capabilities} from '../../index';
import {contractSnapshot} from '../../src/Projections/contractDiff';
import {henceContractEffects, nodeCapabilities} from './index';

const VECTORS = path.join(__dirname, '..', '..', 'test', 'vectors', 'hence');
const COPIES: Record<string, string> = {
    'notes.copy@1.0.0.contract.json': 'db00d4da37f50f1098b8ff8fc8dd130eec5ef7dbaece8c04962d9fcb5b56d884',
    'notes.journal@1.0.0.contract.json': '7bc4a86999697ce1f43228187ab57602f2fbc49063f33388c72d693f9d42fea5',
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
