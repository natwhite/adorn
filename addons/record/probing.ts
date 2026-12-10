/**
 * Whether a bag use is the frame guard's own probe (Hence DEC-404 item 3), for a bag answering in this process or for
 * one answering a use asked for by a run in another process (Hence DEC-410).
 *
 * In one process the core says it: `guardProbing()` names the operation the guard is judging. When the run is in a
 * child process, its guard probes there, and the child says so with the use it sends; the host answering it sets that
 * here for the use's length. The host's own state is in the host's process, where the child cannot reach it.
 */

import {guardProbing} from '../../observe';

let remote: {readonly for: string | undefined; readonly pending?: number} | undefined;

/** The operation the guard is judging with the use being answered, or `undefined` when the program asked for it. */
export function probingNow(): string | undefined {
    return remote ? remote.for : guardProbing();
}

/**
 * The id the other process gave the use being answered when it asked for it through an asynchronous member (DEC-170):
 * it later says, with that id, when the use finished there. `undefined` for a use asked for synchronously, or in this
 * process.
 */
export function remotePendingNow(): number | undefined {
    return remote?.pending;
}

/**
 * Answer a use asked for by a run in another process: `forOperation` is what its guard was judging, if anything;
 * `pending` is the id it gave a use asked for through an asynchronous member (DEC-170).
 */
export function answeringRemote<T>(forOperation: string | undefined, run: () => T, pending?: number): T {
    const before = remote;
    remote = {for: forOperation, ...(pending !== undefined ? {pending} : {})};
    try {
        return run();
    } finally {
        remote = before;
    }
}
