/**
 * The trusted bootstrap of a recorded run (Hence DEC-405, amended by Hence DEC-410).
 *
 * Generated code does not install its own recording: the bootstrap does, before the first contracted call, and writes
 * the record after the run, outside every recorded bag, so the record never records itself and a program's "compute
 * before the first write" is untouched. It pins the enforcement mode to `'development'` and the violation policy to
 * `'throw'`, so a run's checks never depend on `NODE_ENV`.
 *
 * The record file is the bootstrap's alone (Hence DEC-410): {@link openRecordFile} opens it exclusively before anything
 * of the run is loaded, so a file already there refuses the run instead of being written beside or kept; it must lie
 * outside every bag's root; and the record is written through that one descriptor. A failure to write it is an error,
 * never a warning on standard error that a passing run would hide.
 *
 * {@link startRecording} is the same bootstrap without the run, for a runner that runs the code in another process
 * and answers its uses there (`serveRemote`, Hence DEC-410).
 */

import * as fs from 'fs';
import * as path from 'path';
import type {Capabilities, FilesCapability} from '../../index';
import {setEnforcementMode, setViolationPolicy} from '../../index';
import {setCallRecorder} from '../../observe';
import {nodeCapabilities} from '../effects';
import {recordingCapabilities, rolePath} from './bag';
import type {Json} from './encode';
import {createRecorder, serialiseRecord, type Recorder, type RecordEntry} from './recorder';

/** One bag the bootstrap makes: a files world rooted at `root`, and which of its paths are the run's input or output. */
export interface BootstrapBag {
    readonly root: string;
    readonly roles?: Readonly<Record<string, 'input' | 'output'>>;
    /**
     * Only the paths `roles` names can be used (Hence DEC-410): any other is refused with `EACCES`, and the refusal is
     * recorded. For a bag rooted above other things, such as a runner's own folder.
     */
    readonly onlyRoles?: boolean;
    /**
     * Whether the files world reads the root folder itself (`nodeCapabilities`' `files.readsRoot`, DEC-188; default
     * `true`). `false` lets a runtime that grants file by file grant the bag's files without its root.
     */
    readonly readsRoot?: boolean;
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
    /**
     * Where the record is written (its folder is made). It is opened before the run and must not be there yet, nor lie
     * under a bag's root. Absent: the record is only returned.
     */
    readonly out?: string;
}

/** A run refused before it started: its record file is already there, cannot be made, or lies inside a bag. */
export class RecordRefused extends Error {
    constructor(why: string) {
        super(`record: ${why}`);
        this.name = 'RecordRefused';
    }
}

/** A record file opened for one record (Hence DEC-410). */
export interface RecordFile {
    readonly path: string;
    /** Write the record through the descriptor opened first, and close it. Throws when it cannot. */
    write(entries: ReadonlyArray<RecordEntry>): void;
    /** Close it without writing (the run was refused): the empty file stays, as evidence that the run was started. */
    close(): void;
}

/**
 * Open `out` for the record, exclusively, before anything of the run is loaded (Hence DEC-410). A file already there
 * is refused ({@link RecordRefused}): it was not written by this bootstrap, so it is never kept or written beside.
 */
export function openRecordFile(out: string): RecordFile {
    let fd: number;
    try {
        fs.mkdirSync(path.dirname(out), {recursive: true});
        fd = fs.openSync(out, 'wx');
    } catch (e) {
        const code = (e as {code?: string}).code;
        throw new RecordRefused(
            code === 'EEXIST'
                ? `the record file is already there before the run: ${out}`
                : `the record file cannot be made at ${out}: ${(e as Error).message}`,
        );
    }
    let open = true;
    const close = () => {
        if (open) {
            open = false;
            fs.closeSync(fd);
        }
    };
    return {
        path: out,
        write(entries) {
            if (!open) throw new Error('record: the record file was already written or closed');
            try {
                const bytes = Buffer.from(serialiseRecord(entries), 'utf8');
                fs.ftruncateSync(fd, 0);
                let at = 0;
                while (at < bytes.length) at += fs.writeSync(fd, bytes, at, bytes.length - at, at);
                fs.fsyncSync(fd);
            } finally {
                close();
            }
        },
        close,
    };
}

/** Whether `inner` lies at or under `root`. */
function under(root: string, inner: string): boolean {
    const rel = path.relative(path.resolve(root), path.resolve(inner));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A files capability that refuses every path but the ones `roles` names (Hence DEC-410). */
function onlyRolePaths(
    files: FilesCapability,
    roles: Readonly<Record<string, unknown>>,
    bag: string,
): FilesCapability {
    const allowed = new Set(Object.keys(roles).map(rolePath));
    const check = (p: string): void => {
        if (!allowed.has(rolePath(String(p))))
            throw Object.assign(
                new Error(`the bag ${bag} reaches only ${[...allowed].join(' and ')}, not ${String(p)}`),
                {code: 'EACCES'},
            );
    };
    const guarded =
        <A extends unknown[], R>(f: (p: string, ...rest: A) => R) =>
        (p: string, ...rest: A): R => {
            check(p);
            return f(p, ...rest);
        };
    const later =
        <A extends unknown[], R>(f: (p: string, ...rest: A) => Promise<R>) =>
        (p: string, ...rest: A): Promise<R> => {
            try {
                check(p);
            } catch (e) {
                return Promise.reject(e);
            }
            return f(p, ...rest);
        };
    return {
        locate: guarded(p => files.locate(p)),
        locateEntry: guarded(p => files.locateEntry(p)),
        exists: guarded(p => files.exists(p)),
        read: later(p => files.read(p)),
        readSync: guarded(p => files.readSync(p)),
        write: later((p, d: string, m?: Parameters<FilesCapability['write']>[2]) => files.write(p, d, m)),
        writeSync: guarded((p, d: string, m?: Parameters<FilesCapability['writeSync']>[2]) =>
            files.writeSync(p, d, m),
        ),
        remove: later(p => files.remove(p)),
        removeSync: guarded(p => files.removeSync(p)),
    };
}

/** A recording, started: its bags, its recorder, and how to finish it. */
export interface Recording {
    readonly bags: Readonly<Record<string, Capabilities>>;
    readonly recorder: Recorder;
    /** The finished record (call once). */
    finish(end: {readonly exitCode: number; readonly error?: unknown}): RecordEntry[];
}

/**
 * Start a recording without running anything (Hence DEC-410): pin the mode and policy, make the recorder and the
 * recording bags. The caller runs the code, here (with the recorder installed) or in another process (`serveRemote`).
 */
export function startRecording(options: Omit<RecordRunOptions, 'run' | 'out'>): Recording {
    setEnforcementMode('development');
    setViolationPolicy('throw');
    const recorder = createRecorder({
        build: options.build,
        header: {enforcementMode: 'development', violationPolicy: 'throw', ...(options.header ?? {})},
    });
    const bags: Record<string, Capabilities> = {};
    for (const [id, spec] of Object.entries(options.bags)) {
        const node = nodeCapabilities({
            files: {root: spec.root, ...(spec.readsRoot !== undefined ? {readsRoot: spec.readsRoot} : {})},
        });
        const inner: Capabilities = spec.onlyRoles
            ? {files: onlyRolePaths(node.files!, spec.roles ?? {}, id)}
            : node;
        bags[id] = recordingCapabilities(inner, recorder, {
            bag: id,
            root: spec.root,
            ...(spec.roles ? {roles: spec.roles} : {}),
            // The wrapped bag is the world itself: each files use says where it was (DEC-170).
            placed: true,
        });
    }
    return {bags, recorder, finish: end => recorder.finish(end)};
}

/**
 * Run `options.run` recorded. Returns the exit code and the record. With `out`, the record file is opened before the
 * run and refused if it is there already or lies under a bag's root ({@link RecordRefused}, and nothing is run); a
 * failure to write it is thrown after the run.
 */
export async function recordRun(
    options: RecordRunOptions,
): Promise<{exitCode: number; record: RecordEntry[]}> {
    if (options.out) {
        for (const [id, spec] of Object.entries(options.bags)) {
            if (under(spec.root, options.out))
                throw new RecordRefused(
                    `the record file ${options.out} lies under the bag ${id}'s root ${spec.root}`,
                );
        }
    }
    const file = options.out ? openRecordFile(options.out) : undefined;
    let recording: Recording;
    try {
        recording = startRecording(options);
    } catch (e) {
        file?.close();
        throw e;
    }
    setCallRecorder(recording.recorder);
    let exitCode: number;
    let error: unknown;
    try {
        const result = await options.run(recording.bags);
        exitCode = typeof result === 'number' ? result : 0;
    } catch (e) {
        exitCode = 1;
        error = e;
    } finally {
        setCallRecorder(null);
    }
    const record = recording.finish({exitCode, ...(error !== undefined ? {error} : {})});
    file?.write(record);
    return {exitCode, record};
}
