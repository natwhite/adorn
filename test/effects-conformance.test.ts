/**
 * Conformance: the frame rule's public promise (DEC-139/DEC-190), exercised through ONLY adorn's published
 * surface — `contract` + `capabilities` from the package root — with no consumer-specific or Hence-specific
 * anything, and no Node add-on.
 *
 * An ordinary TypeScript consumer declares a scoped read, performs it through a supplied capability, and an
 * undeclared write is refused and blamed on the step. This is the general guarantee, independent of any one
 * downstream (the Hence-format reader lives, deprecated, in `adorn/effects`; nothing here touches it).
 */

import {Contracts, capabilities, contract} from '../index';
import type {Capabilities, EffectCapability} from '../index';

const one = [Contracts.defined()];
const readOnlyData: EffectCapability[] = [{world: 'files', access: ['read'], scope: {paths: ['data/**']}}];

/** A tiny in-memory files capability built from the PUBLIC `capabilities()` — no fixture, no Node, no Hence. */
// eslint-disable-next-line adorn/contract-coverage -- test helper: builds a synthetic capability bag, not a contracted step
function filesBag(initial: Record<string, string> = {}): {bag: Capabilities; store: Map<string, string>} {
    const store = new Map<string, string>(Object.entries(initial));
    const id = (p: string): string => p;
    const readSync = (p: string): string => {
        const v = store.get(p);
        if (v === undefined) throw new Error(`no such file: ${p}`);
        return v;
    };
    const bag = capabilities({
        files: {
            locate: id,
            locateEntry: id,
            exists: p => store.has(p),
            read: async p => readSync(p),
            readSync,
            write: async (p, d) => void store.set(p, d),
            writeSync: (p, d) => void store.set(p, d),
            remove: async p => void store.delete(p),
            removeSync: p => void store.delete(p),
        },
    });
    return {bag, store};
}

describe('frame-rule conformance — public surface, Hence-free (DEC-190)', () => {
    it('permits a declared scoped read performed through the supplied capability', () => {
        const readNote = contract({params: one, effects: readOnlyData}, (caps: Capabilities) =>
            caps.files!.readSync('data/note'),
        );
        expect(readNote(filesBag({'data/note': 'hello'}).bag)).toBe('hello');
    });

    it('refuses an undeclared write, blames the step, and leaves the write unperformed', () => {
        const {bag, store} = filesBag({'data/note': 'hello'});
        const sneakyWrite = contract(
            {params: one, effects: readOnlyData}, // declares only `read`
            (caps: Capabilities) => caps.files!.writeSync('data/note', 'tampered'),
        );
        expect(() => sneakyWrite(bag)).toThrow(/Effect not declared/);
        expect(store.get('data/note')).toBe('hello'); // the frame rule blocked the write before it ran
    });
});
