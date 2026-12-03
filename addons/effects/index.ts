/**
 * `adorn/effects` — the frame rule's Node side (DEC-139).
 *
 * The core declares and enforces a step's effect capabilities (`contract({effects})`, `@Effects`, `capabilities`);
 * this add-on supplies what touches Node: {@link nodeCapabilities}, capability implementations over `fs`, the clocks,
 * `crypto`, `process.env`, `fetch` and a log writer, and {@link henceContractEffects}, a reader of the capabilities in
 * a Hence `hence.contract/0` file. It consumes only the package root (DEC-045) and has no dependency: `fs`, `path` and
 * `crypto` are Node built-ins, kept out of the core graph, which stays `{tslib}`-only (DEC-044), as
 * `isolation.test.ts` asserts.
 *
 * @example
 *   import {contract} from 'adorn';
 *   import {henceContractEffects, nodeCapabilities} from 'adorn/effects';
 *
 *   const step = contract({params: [Contracts.defined()], effects: henceContractEffects(file)}, (caps) => ...);
 *   step(nodeCapabilities({files: {root: workDir}}));
 */

export {nodeCapabilities} from './node';
export type {NodeCapabilityOptions} from './node';
export {henceContractEffects, HENCE_CONTRACT_SCHEMA} from './hence';
