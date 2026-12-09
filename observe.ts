/**
 * `adorn/observe` — the observation plumbing (DEC-097).
 *
 * Reading the installed sink, the shared settlement classifier `settle`, the correlation-id sequence
 * `nextCallId`, a ready-made zero-dependency console sink, the check-failure → `ViolationFacts` translator, the
 * numeric-bound reading of those facts (`numericBoundOf`), and
 * the `ObservationSink` model a sink author binds to. INSTALLING a sink stays on the package root
 * (`setObservationSink`, a configuration verb like `setViolationPolicy`); constructing and reading observation
 * data lives here. Moved off root in the DEC-097 curation. Import from `adorn/observe`.
 */

export {getObservationSink, RETURN_INDEX, nextCallId} from './src/Core/Observation';
// prettier-ignore
export type {
    ObservationSink, Observation, ObservedParameter, ParameterDisclosure,
    ObservationEvent, ViolationFacts, EmittedValue, ErrorFacts,
    Attributes, AttributeValue, LogLevel, ObservationDetail, ObservationCall, SpanKind,
} from './src/Core/Observation';

// The run recorder seam (Hence DEC-404): opt-in, separate from the value-free sink. It is handed a `contract()` call's
// arguments, every band's outcome, each effects violation and the terminal outcome; `guardProbing` tells a bag that a
// call it answers is the frame's own probe. `adorn/record` is the recorder built on it.
export {setCallRecorder, getCallRecorder, guardProbing} from './src/Core/callRecorder';
// The settings lock (Hence DEC-417): a trusted bootstrap pins the enforcement mode, the violation policy and the other
// settings before it loads code it does not trust, as it locks the call recorder.
export {lockSettings, settingsLocked} from './src/Core/lockSettings';
export type {
    CallRecorder,
    BandOutcome,
    RecordedBand,
    RecordedEffect,
    CallOutcome,
} from './src/Core/callRecorder';

export {settle} from './src/Core/settle';
export type {Settlement, SettleKind} from './src/Core/settle';

export {
    consoleObservationSink,
    createConsoleObservationSink,
} from './src/Adapters/legacy/ObservationBehavior';

// Translate a functional `Verify.check` failure into `ViolationFacts` for the observation stream (DEC-074), so
// a non-decorator refusal emits as a `violation` event on the same stream the decorator weave feeds.
export {violationFromCheck} from './src/Validation/Verify';

// Read a violation's facts as a declared numeric bound — where, and which bound — or `undefined` (DEC-099).
export {numericBoundOf} from './src/Validation/bounds';
export type {NumericBound, BoundSide} from './src/Validation/bounds';
