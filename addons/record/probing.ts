/**
 * Whether a bag use is the frame guard's own probe (Hence DEC-404 item 3), for a bag answering in this process or for
 * one answering a use asked for by a run in another process (Hence DEC-410).
 *
 * In one process the core says it: `guardProbing()` names the operation the guard is judging. When the run is in a
 * child process, its guard probes there, and the child says so with the use it sends; the host answering it sets that
 * here for the use's length. The host's own state is in the host's process, where the child cannot reach it.
 */

import {guardProbing} from '../../observe';

let remote: {readonly for: string | undefined} | undefined;

/** The operation the guard is judging with the use being answered, or `undefined` when the program asked for it. */
export function probingNow(): string | undefined {
    return remote ? remote.for : guardProbing();
}

/** Answer a use asked for by a run in another process: `forOperation` is what its guard was judging, if anything. */
export function answeringRemote<T>(forOperation: string | undefined, run: () => T): T {
    const before = remote;
    remote = {for: forOperation};
    try {
        return run();
    } finally {
        remote = before;
    }
}
