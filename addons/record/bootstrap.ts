/**
 * The trusted bootstrap of a recorded run (Hence DEC-405).
 *
 * Generated code does not install its own recording: the bootstrap does, before the first contracted call, and writes
 * the record after the run, outside every recorded bag, so the record never records itself and a program's "compute
 * before the first write" is untouched. It pins the enforcement mode to `'development'` and the violation policy to
 * `'throw'`, so a run's checks never depend on `NODE_ENV`. A failure to write the record is reported on standard error
 * and never changes the exit code: the record is diagnostic.
 */

import * as fs from 'fs';
import * as path from 'path';
import type {Capabilities} from '../../index';
import {setEnforcementMode, setViolationPolicy} from '../../index';
import {setCallRecorder} from '../../observe';
import {nodeCapabilities} from '../effects';
import {recordingCapabilities} from './bag';
import type {Json} from './encode';
import {createRecorder, serialiseRecord, type RecordEntry} from './recorder';

/** One bag the bootstrap makes: a files world rooted at `root`, and which of its paths are the run's input or output. */
export interface BootstrapBag {
    readonly root: string;
    readonly roles?: Readonly<Record<string, 'input' | 'output'>>;
}

/** What to run, and where its record goes. */
export interface RecordRunOptions {
    /** The bags to make, by id. Each is a files world only: no clock, randomness, environment, network or programs. */
    readonly bags: Readonly<Record<string, BootstrapBag>>;
    /** The program's entry: given the bags, its result is the exit code (`undefined` is 0; a throw is 1). */
    readonly run: (bags: Readonly<Record<string, Capabilities>>) => unknown;
    /** The identity of the code run (hashes, entry and export), for a replay to check. */
    readonly build: Json;
    /** Other header fields. */
    readonly header?: {readonly [key: string]: Json};
    /** Where the record is written (its folder is made). Absent: the record is only returned. */
    readonly out?: string;
    /** Where a failure to write the record is told. */
    readonly warn?: (message: string) => void;
}

/** Run `options.run` recorded. Returns the exit code and the record. */
export async function recordRun(
    options: RecordRunOptions,
): Promise<{exitCode: number; record: RecordEntry[]}> {
    setEnforcementMode('development');
    setViolationPolicy('throw');
    const recorder = createRecorder({
        build: options.build,
        header: {enforcementMode: 'development', violationPolicy: 'throw', ...(options.header ?? {})},
    });
    const bags: Record<string, Capabilities> = {};
    for (const [id, spec] of Object.entries(options.bags)) {
        bags[id] = recordingCapabilities(nodeCapabilities({files: {root: spec.root}}), recorder, {
            bag: id,
            root: spec.root,
            ...(spec.roles ? {roles: spec.roles} : {}),
        });
    }
    setCallRecorder(recorder);
    let exitCode: number;
    let error: unknown;
    try {
        const result = await options.run(bags);
        exitCode = typeof result === 'number' ? result : 0;
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(null);
    }
    const record = recorder.finish({exitCode, ...(error !== undefined ? {error} : {})});
    if (options.out) {
        try {
            fs.mkdirSync(path.dirname(options.out), {recursive: true});
            fs.writeFileSync(options.out, serialiseRecord(record), {encoding: 'utf8', flag: 'wx'});
        } catch (e) {
            (options.warn ?? (m => process.stderr.write(`${m}\n`)))(
                `adorn/record: the record was not written to ${options.out}: ${(e as Error).message}`,
            );
        }
    }
    return {exitCode, record};
}
