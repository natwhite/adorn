/**
 * `adorn/record` — a run's record and its replay (Hence DEC-404 to DEC-406).
 *
 * - {@link createRecorder}: a run recorder for the core's call recorder seam (`setCallRecorder` in `adorn/observe`),
 *   writing `hence.adorn-record/0`: every `contract()` call with its arguments, every band's verdict, each effects
 *   violation, each call's outcome, and every use of a recording bag.
 * - {@link recordingCapabilities}: a capability bag that records every use of the bag it wraps.
 * - {@link replay}: run code again with bags that answer from a record, and compare the new entries with it.
 * - {@link recordRun}: the trusted bootstrap of a recorded run.
 *
 * The record holds values in the clear. It is for runs on synthetic data; a run on real data would need redaction,
 * which this add-on does not do.
 */

export {
    createRecorder,
    readRecord,
    serialiseRecord,
    sha256,
    RecordInvalid,
    RECORD_SCHEMA,
    ENTRY_KINDS,
    NONDETERMINISM_SOURCES,
} from './recorder';
export type {Recorder, RecorderOptions, RecordEntry, EntryKind, BagManifest} from './recorder';
export {recordingCapabilities, RECORDED_MEMBERS} from './bag';
export type {RecordingBagOptions} from './bag';
export {replay, compareRecords, CallMatcher, ReplayRefused, ReplayStopped} from './replay';
export type {ReplayOptions, ReplayResult, Divergence, DivergenceClass} from './replay';
export {recordRun} from './bootstrap';
export type {RecordRunOptions, BootstrapBag} from './bootstrap';
export {encode, decode, canonical} from './encode';
export type {Json} from './encode';
