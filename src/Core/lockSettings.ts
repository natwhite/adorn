/**
 * `lockSettings()` (Hence DEC-417; Hence GAP-387 (2)): a trusted bootstrap pins Adorn's settings before it loads code
 * it does not trust, so that code cannot change how its own contracts are enforced or observed.
 *
 * After the call, for the rest of the process:
 * - these setters throw a `TypeError` naming the lock: `setEnforcementMode`, `setAssertEnforcement`, `setDefaultTrust`,
 *   `disableGuardEnforcement`, `enableGuardEnforcement`, `setViolationPolicy`, `setObservationVerbosity`,
 *   `setConfigurationSink`, `resetConfiguration`, `setValueDisclosure`, `resetValueDisclosure`, `setObservationSink`,
 *   and the diagnostics setters `setContractDiagnosticsSink`, `setContractDiagnosticsEnabled` and
 *   `resetContractDiagnostics` (DEC-162);
 * - the configuration state is frozen and its process-global slot pinned, and the observation sink's binding is
 *   read-only, so a write to adorn's registry on `globalThis` does not reach around the setters either (an ES module
 *   is strict, so such a write throws).
 *
 * - Adorn's clock is withheld from the code (DEC-159): `setTimingSink` throws, `@Time` given a `sink` of its own throws,
 *   and reading a `contract.checked()` verdict's `durationMs` throws.
 *
 * - the diagnostics sink and switch are read-only and their slot pinned (DEC-162).
 *
 * Not covered: the class enumeration switch (`setClassEnumerationEnabled`). It changes no verdict and nothing a call
 * recorder hears, nor hands over a clock reading. The call recorder has its own lock (`setCallRecorder(r, {lock:
 * true})`, Hence DEC-410). The lock cannot be undone: there is no unlock.
 *
 * A setting changed BEFORE the lock stays as it was set: lock after pinning what you mean to pin.
 */

import {freezeConfiguration} from './Configuration';
import {pinDiagnostics} from './diagnostics';
import {pinObservationSink} from './Observation';
import {markSettingsLocked, settingsLocked} from './settingsGuard';

export {settingsLocked};

/** Lock Adorn's settings for the rest of the process. Calling it again does nothing. */
export function lockSettings(): void {
    if (settingsLocked()) return;
    markSettingsLocked();
    freezeConfiguration();
    pinObservationSink();
    pinDiagnostics();
}
