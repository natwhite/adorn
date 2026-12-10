/**
 * The settings lock (Hence DEC-417; Hence GAP-387 (2)): once a trusted bootstrap calls `lockSettings()`, code loaded
 * after it cannot change the enforcement mode, the violation policy or any other setting the lock covers, by a setter
 * or by writing adorn's process-global registry. In its own file: a lock lasts for the process (here, this file's
 * realm), so the test before the lock checks the setters still work, and every later test runs locked.
 */

import {
    contract,
    disableGuardEnforcement,
    enableGuardEnforcement,
    setAssertEnforcement,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    setDefaultTrust,
    setEnforcementMode,
    setObservationSink,
    setObservationVerbosity,
    setValueDisclosure,
    setViolationPolicy,
} from '../index';
import {lockSettings, settingsLocked} from '../observe';
import {
    getEnforcementMode,
    getViolationPolicy,
    resetConfiguration,
    setConfigurationSink,
} from '../src/Core/Configuration';
import {getObservationSink} from '../src/Core/Observation';
import {resetContractDiagnostics} from '../src/Adapters/legacy/ContractDiagnostics';
import {isContractDiagnosticsEnabled} from '../src/Core/diagnostics';
import {getValueDisclosure, resetValueDisclosure} from '../src/Core/redaction';
import {Defined} from '../src/Contracts/value';
import {GreaterThan} from '../src/Contracts/number';

describe('the settings lock (Hence DEC-417)', () => {
    it('leaves the setters working until it is called', () => {
        expect(settingsLocked()).toBe(false);
        setViolationPolicy('warn');
        expect(getViolationPolicy()).toBe('warn');
        setViolationPolicy('throw');
        setEnforcementMode('development');
        expect(getEnforcementMode()).toBe('development');
    });

    it('refuses every covered setter once locked, and keeps what was pinned', () => {
        const sink = {record: () => undefined};
        setObservationSink(sink);
        lockSettings();
        expect(settingsLocked()).toBe(true);
        const refused: Array<[string, () => void]> = [
            ['setEnforcementMode', () => setEnforcementMode('production')],
            ['setAssertEnforcement', () => setAssertEnforcement(false)],
            ['setDefaultTrust', () => setDefaultTrust('assert')],
            // adorn-allow: the call is refused by the lock, which is what this checks; the guard stays on
            ['disableGuardEnforcement', () => disableGuardEnforcement({confirm: true, reason: 'a test'})],
            ['enableGuardEnforcement', () => enableGuardEnforcement()],
            ['setViolationPolicy', () => setViolationPolicy('warn')],
            ['setObservationVerbosity', () => setObservationVerbosity('detailed')],
            ['setConfigurationSink', () => setConfigurationSink(() => undefined)],
            ['resetConfiguration', () => resetConfiguration()],
            ['setValueDisclosure', () => setValueDisclosure('all')],
            ['resetValueDisclosure', () => resetValueDisclosure()],
            ['setObservationSink', () => setObservationSink(null)],
            // DEC-162 (Hence REVIEW-45 finding 4): the diagnostics setters too.
            ['setContractDiagnosticsSink', () => setContractDiagnosticsSink(() => undefined)],
            ['setContractDiagnosticsEnabled', () => setContractDiagnosticsEnabled(false)],
            ['resetContractDiagnostics', () => resetContractDiagnostics()],
        ];
        for (const [name, call] of refused) {
            expect(call).toThrow(new RegExp(`^${name}: Adorn's settings are locked`));
        }
        expect(getEnforcementMode()).toBe('development');
        expect(getViolationPolicy()).toBe('throw');
        expect(getValueDisclosure()).toBe('none');
        expect(getObservationSink()).toBe(sink);
        lockSettings(); // again: nothing changes, nothing throws
        expect(settingsLocked()).toBe(true);
    });

    it('is not reached around through the process-global registry', () => {
        const registry = (globalThis as unknown as Record<symbol, Record<string, unknown>>)[
            Symbol.for('adorn.singletons.v1')
        ];
        const configuration = registry.configuration as {
            state: {onViolation: unknown; mode: unknown};
            sink: unknown;
        };
        // An ES module is strict, so each write throws rather than being ignored.
        expect(() => {
            configuration.state.onViolation = 'warn';
        }).toThrow(TypeError);
        expect(() => {
            configuration.state.mode = 'production';
        }).toThrow(TypeError);
        expect(() => {
            configuration.sink = () => undefined;
        }).toThrow(TypeError);
        expect(() => {
            registry.configuration = {state: {onViolation: 'warn'}};
        }).toThrow(TypeError);
        expect(() => {
            (registry.observation as {sink: unknown}).sink = null;
        }).toThrow(TypeError);
        expect(() => {
            (registry.settingsLock as {locked: boolean}).locked = false;
        }).toThrow(TypeError);
        expect(() => {
            registry.settingsLock = {locked: false};
        }).toThrow(TypeError);
        expect(() => {
            (registry.diagnostics as {enabled: boolean}).enabled = false;
        }).toThrow(TypeError);
        expect(() => {
            (registry.diagnostics as {sink: unknown}).sink = () => undefined;
        }).toThrow(TypeError);
        expect(() => {
            registry.diagnostics = {sink: null, enabled: false};
        }).toThrow(TypeError);
        expect(isContractDiagnosticsEnabled()).toBe(true);
        expect(getViolationPolicy()).toBe('throw');
        expect(settingsLocked()).toBe(true);
    });

    it('still enforces contracts while locked', () => {
        const positive = contract(
            {params: [Defined()], returns: GreaterThan(0)},
            function positive(n: number) {
                return n;
            },
        );
        expect(positive(2)).toBe(2);
        expect(() => positive(-1)).toThrow();
    });
});
