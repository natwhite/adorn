/**
 * `adorn/effects` — the frame rule's Node side (DEC-139).
 *
 * The core declares and enforces a step's effect capabilities (`contract({effects})`, `@Effects`, `capabilities`);
 * this add-on supplies what touches Node: {@link nodeCapabilities}, capability implementations over `fs`, the clocks,
 * `crypto`, `process.env`, `fetch` and a log writer. It consumes only the package root (DEC-045) and has no
 * dependency: `fs`, `path` and `crypto` are Node built-ins, kept out of the core graph, which stays `{tslib}`-only
 * (DEC-044), as `isolation.test.ts` asserts.
 *
 * It also still re-exports {@link henceContractEffects}, a reader of a Hence `hence.contract/0` file's capabilities —
 * but that reader is **deprecated** (DEC-190): reading one consumer's private file format does not belong on adorn's
 * general surface. The translation into adorn's effect descriptors is the consumer's (Hence's) concern; the export is
 * kept for one deprecation cycle and will be removed once Hence confirms nothing imports it.
 *
 * @example
 *   import {contract, Contracts} from 'adorn';
 *   import {nodeCapabilities} from 'adorn/effects';
 *
 *   const step = contract(
 *     {params: [Contracts.defined()], effects: [{world: 'files', access: ['read'], scope: {paths: ['data/**']}}]},
 *     (caps) => caps.files!.readSync('data/note'),
 *   );
 *   step(nodeCapabilities({files: {root: workDir}}));
 */

export {nodeCapabilities} from './node';
export type {NodeCapabilityOptions} from './node';
// Deprecated (DEC-190): a reader of Hence's `hence.contract/0` file format does not belong on adorn's general
// surface. Kept for a deprecation cycle; the translation into adorn effect descriptors is the consumer's (Hence's)
// concern. To be removed once Hence confirms no remaining imports.
export {henceContractEffects, HENCE_CONTRACT_SCHEMA} from './hence';
