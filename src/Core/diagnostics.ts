/**
 * The shared development-mode diagnostic sink (hoisted to Core, round-4 §2.3 / plan C-1).
 *
 * Two callers emit diagnostics: the Adapter's missing-`@Contract()` warning (`ContractDiagnostics.ts`)
 * and now the descriptor-first tool-schema projection's unsatisfiable-stack diagnostic (`toolSchemaFrom`
 * in `Projections/schema.ts`). A projection must NOT import from an adapter (the layering guard), so the
 * sink primitive lives here in Core where both can reach it. Crucially it is ONE sink and ONE enabled
 * flag: a test that swaps the sink via `setContractDiagnosticsSink` sees diagnostics from BOTH paths —
 * if the projection emitted to a different sink than the setter targets, the spy would be dead (the exact
 * trap C-1 flags). `ContractDiagnostics.ts` re-exports these so its public surface is unchanged.
 */

import {refuseIfSettingsLocked} from './settingsGuard';
import {globalSlot, lockSlot} from './singletons';

/**
 * The stable code of a development diagnostic (DEC-131). Codes share the `ADN` catalogue the build-time lint
 * (`adorn/eslint`) uses, and that a planned .NET analyzer set is to share, so one id names one problem wherever it is found:
 *
 * - `ADN0001`: a parameter of a contracted method has no type (a defaulted or rest parameter past the signature).
 * - `ADN0002`: an unsatisfiable constraint stack (a container stacked with a primitive enum/const).
 * - `ADN0502`: a `contract()` required slot that a defaulted parameter's default can never reach.
 * - `ADN0503`: parameter constraints on a class no `@Contract()`/`@Validate()` installs.
 * - `ADN0507`: a `@Telemetry` opt-in overridden by `@Sensitive` (the value stays redacted).
 * - `ADN0508`: a parameter decorator on a rest parameter, which types only the first argument it collects (DEC-119).
 * - `ADN0509`: a contracted class field defined with [[Define]] semantics on a class no construction wrapper covers,
 *   so the field contract is bypassed on every instance (DEC-129).
 * - `ADN0510`: a static of a `@Contract()` class holds an instance its static initialiser or static block constructed
 *   before the construction wrapper was installed, so nothing was checked at that construction (DEC-137).
 *
 * The message text is unchanged by the code and stays free text; a host routes or counts by `code`.
 */
export type DiagnosticCode =
    'ADN0001' | 'ADN0002' | 'ADN0502' | 'ADN0503' | 'ADN0507' | 'ADN0508' | 'ADN0509' | 'ADN0510';

/** A development diagnostic as data: its stable {@link DiagnosticCode} and its human-readable message. */
export interface AdornDiagnostic {
    readonly code: DiagnosticCode;
    readonly message: string;
}

/**
 * Where warnings go. Swappable so tests can assert on them and hosts can route them. The second argument carries
 * the structured form (DEC-131); a sink that reads only the message keeps working.
 */
export type DiagnosticSink = (message: string, diagnostic: AdornDiagnostic) => void;

/**
 * Process-global diagnostics state (DEC-095): the swappable sink and the enabled flag, in one shared slot so a
 * dual-loaded adorn has ONE sink a test can spy on and ONE enabled flag. Both are reassigned at runtime, so
 * they are read and written through `DIAG`. See `./singletons`.
 */
const DIAG = globalSlot('diagnostics', () => ({sink: null as DiagnosticSink | null, enabled: true}));

/**
 * Development mode is the default; only an explicit `NODE_ENV=production` opts out. Read per call rather
 * than cached at module load, so a host that sets it late still gets the behaviour it asked for.
 */
export function diagnosticsActive(): boolean {
    if (!DIAG.enabled) return false;
    const env = typeof process !== 'undefined' && process && process.env ? process.env.NODE_ENV : undefined;
    return env !== 'production';
}

/** Emit through the sink (or `console.warn`), guarded so a diagnostic never becomes the failure it reports. */
export function emitDiagnostic(code: DiagnosticCode, message: string): void {
    try {
        if (DIAG.sink) {
            DIAG.sink(message, Object.freeze({code, message}));
        } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn(message);
        }
    } catch {
        // A diagnostic must never become the failure it is reporting on.
    }
}

/**
 * Emit a one-off development-mode diagnostic through the shared sink. Silenced in production and when
 * diagnostics are disabled. Used by the missing-`@Contract()` `@Sensitive`-veto surfacing (DEC-036) and by
 * the unsatisfiable-stack diagnostic on both the installer and the `toolSchemaFrom` paths (round-4 §2.3).
 */
export function reportDiagnostic(code: DiagnosticCode, message: string): void {
    if (!diagnosticsActive()) return;
    emitDiagnostic(code, message);
}

/** Route warnings somewhere other than `console.warn`. Pass `null` to restore the default. */
export function setContractDiagnosticsSink(next: DiagnosticSink | null): void {
    refuseIfSettingsLocked('setContractDiagnosticsSink');
    DIAG.sink = next;
}

/**
 * Turn the diagnostic off entirely. An escape hatch for noise, not a correctness switch: silencing does
 * not install or fix anything.
 */
export function setContractDiagnosticsEnabled(next: boolean): void {
    refuseIfSettingsLocked('setContractDiagnosticsEnabled');
    DIAG.enabled = next;
}

export function isContractDiagnosticsEnabled(): boolean {
    return DIAG.enabled;
}

/** Test support — reset the sink and enabled flag to their defaults (the pending set lives Adapter-side). */
export function resetDiagnosticsState(): void {
    refuseIfSettingsLocked('resetContractDiagnostics');
    DIAG.sink = null;
    DIAG.enabled = true;
}

/**
 * Pin the diagnostics state for the rest of the process (DEC-162, Hence REVIEW-45 finding 4): the sink and the switch
 * read-only, and the process-global slot pinned, so a write to adorn's registry does not reach around the setters
 * either. Internal to `lockSettings`.
 */
export function pinDiagnostics(): void {
    if (Object.getOwnPropertyDescriptor(DIAG, 'sink')?.writable === false) return;
    Object.defineProperty(DIAG, 'sink', {value: DIAG.sink, writable: false, configurable: false});
    Object.defineProperty(DIAG, 'enabled', {value: DIAG.enabled, writable: false, configurable: false});
    Object.preventExtensions(DIAG);
    lockSlot('diagnostics');
}
