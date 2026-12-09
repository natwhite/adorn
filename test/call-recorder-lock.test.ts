/**
 * The locked call recorder (Hence DEC-410; Hence REVIEW-40 finding 2): once a trusted bootstrap installs a recorder with
 * `{lock: true}`, no code in the process can remove, replace or hide it, by `setCallRecorder` or by writing adorn's
 * process-global registry. In its own file: a lock lasts for the process (here, this file's realm).
 */

import {contract} from '../index';
import type {CallRecorder} from '../observe';
import {getCallRecorder, setCallRecorder} from '../observe';
import {Defined} from '../src/Contracts/value';

describe('a locked call recorder (Hence DEC-410)', () => {
    const steps: string[] = [];
    const recorder: CallRecorder = {
        enter: c => void steps.push(c.name),
        within: (_id, run) => run(),
        band: () => undefined,
        effect: () => undefined,
        settle: () => undefined,
    };

    it('refuses to lock nothing', () => {
        expect(() => setCallRecorder(null, {lock: true})).toThrow(/no recorder to lock/);
    });

    it('stays installed against setCallRecorder and against writes to the registry, and still hears every call', () => {
        setCallRecorder(recorder, {lock: true});
        expect(() => setCallRecorder(null)).toThrow(/locked/);
        expect(() => setCallRecorder({...recorder}, {lock: true})).toThrow(/locked/);
        const registry = (globalThis as unknown as Record<symbol, Record<string, {recorder: unknown}>>)[
            Symbol.for('adorn.singletons.v1')
        ];
        // What REVIEW-40's realization did to hide a step: an ES module is strict, so the write throws.
        expect(() => {
            'use strict';
            registry.callRecorder.recorder = null;
        }).toThrow(TypeError);
        expect(() => {
            registry.callRecorder = {recorder: null};
        }).toThrow(TypeError);
        expect(() =>
            Object.defineProperty(globalThis, Symbol.for('adorn.singletons.v1'), {value: {}}),
        ).toThrow(TypeError);
        expect(getCallRecorder()).toBe(recorder);
        const writeRows = contract({params: [Defined()]}, function writeRows(n: number) {
            return n;
        });
        writeRows(1);
        expect(steps).toEqual(['writeRows']);
    });
});
