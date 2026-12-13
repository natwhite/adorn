/**
 * `adorn/record` — a run's record and its replay (Hence DEC-404 to DEC-406).
 *
 * - {@link createRecorder}: a run recorder for the core's call recorder seam (`setCallRecorder` in `adorn/observe`),
 *   writing `hence.adorn-record/2`: every `contract()` call with its arguments, every band's verdict, each effects
 *   violation, each call's outcome, and every use of a recording bag.
 * - {@link recordingCapabilities}: a capability bag that records every use of the bag it wraps.
 * - {@link replay}: run code again with bags that answer from a record, and compare the new entries with it.
 * - {@link recordRun}: the trusted bootstrap of a recorded run; {@link openRecordFile} and {@link startRecording} are it
 *   in parts, for a runner that runs the code in another process (Hence DEC-410).
 * - {@link remoteRun} and {@link serveRemote}: a recorded or replayed run whose code is in a child process, its world
 *   uses performed and recorded by the host (Hence DEC-410).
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
    contractDigest,
} from './recorder';
export type {Recorder, RecorderOptions, RecordEntry, EntryKind, BagManifest} from './recorder';
export {recordingCapabilities, RECORDED_MEMBERS} from './bag';
export type {RecordingBagOptions} from './bag';
export {replay, startReplay, compareRecords, CallMatcher, ReplayRefused, ReplayStopped} from './replay';
export type {
    ReplayOptions,
    ReplayResult,
    StartedReplay,
    Divergence,
    DivergenceClass,
    PartlyCompared,
} from './replay';
export {recordRun, openRecordFile, startRecording, RecordRefused} from './bootstrap';
export type {RecordRunOptions, BootstrapBag, RecordFile, Recording} from './bootstrap';
export {remoteRun, serveRemote} from './remote';
export type {
    RemoteChannel,
    RemoteRun,
    RemoteRunOptions,
    RemoteHost,
    RemoteMessage,
    RemoteUse,
    RemoteAnswer,
} from './remote';
// DEC-178: the freeze record mode applies (DEC-172, DEC-176), for a process that runs a step without the recorder (a
// fuzzer's raw target) and must freeze as the run does.
export {encode, encodeError, decode, canonical, holdsOpaque, freezePlain} from './encode';
export type {Json} from './encode';
// The verifier's evaluator (DEC-169; Adorn DEC-168, Hence DEC-469): every band of a recorded call judged again from the
// record, by the band evaluator `contract()` runs, with the contracts loaded once and any number of calls judged.
export {
    createVerifier,
    stepsOfModule,
    callsOfRecord,
    verifyRecord,
    snapshotDigest,
    callAgain,
    rawTargetOf,
} from './verify';
export type {
    Verifier,
    VerifierSource,
    ContractFunction,
    RecordedCall,
    HostUse,
    ClaimedBand,
    CallVerdicts,
    VerifiedBand,
    BandVerdict,
    CalledAgain,
} from './verify';
