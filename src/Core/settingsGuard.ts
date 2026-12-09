/**
 * Whether Adorn's settings are locked for this process (Hence DEC-417), read by every setter `lockSettings` covers.
 *
 * Kept apart from `lockSettings` so the setters' modules (`Configuration`, `Observation`, `redaction`) import only this
 * slot, and `lockSettings` imports them: no cycle.
 */

import {globalSlot, lockSlot} from './singletons';

const SLOT = globalSlot('settingsLock', () => ({locked: false}));

/** Whether {@link markSettingsLocked} has run in this process. */
export function settingsLocked(): boolean {
    return SLOT.locked;
}

/** Throw when the settings are locked: the first line of every covered setter. */
export function refuseIfSettingsLocked(setter: string): void {
    if (SLOT.locked)
        throw new TypeError(`${setter}: Adorn's settings are locked for this process (Hence DEC-417)`);
}

/** Lock the flag itself: its binding read-only, the slot pinned. Internal to `lockSettings`. */
export function markSettingsLocked(): void {
    if (SLOT.locked) return;
    Object.defineProperty(SLOT, 'locked', {value: true, writable: false, configurable: false});
    lockSlot('settingsLock');
}
