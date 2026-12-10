/**
 * `adorn/introspection` — the registry read surface + the shared evaluators (DEC-097).
 *
 * "What is declared / what is in force here", plus the oracles a fuzzer or stateful-sequence driver runs —
 * the SAME functions enforcement runs, so an oracle flags an input exactly when the enforced wrapper would (no
 * drift). This is advanced / tooling surface, moved off the package root in the DEC-097 curation. The registry
 * WRITERS stay internal (Q-6): a caller with one could record a contract the enforcement path never sees.
 * Import from `adorn/introspection`.
 */

// prettier-ignore
export {
    getContracts, getContract, getContractedClasses, getContractsForClass,
    getFieldContract, getFieldContracts, getFieldContractsForClass,
    getEffectiveFieldConstraints, getEffectiveFieldContract,
    getEffectiveContract, getEffectiveParameterConstraints,
    getEffectivePostconditions, getEffectivePreconditions, getEffectiveEnablednessGuards,
} from './src/Core/ContractRegistry';
export type {EnablednessGuard, EnablednessPredicate} from './src/Core/ContractRegistry';

// Parameter names (DEC-123): the one resolver every projection reads. A 'declared' name may key; a 'parsed' one
// (from source text, renamed by a minifier) only labels.
export {parameterNameOf} from './src/Core/parameterNames';
export type {ParameterNameSource, ResolvedParameterName} from './src/Core/parameterNames';

export {evaluatePostconditions} from './src/Core/Postconditions';
export type {PostconditionResult} from './src/Core/Postconditions';
export {evaluatePreconditions} from './src/Core/Preconditions';
export type {PreconditionResult} from './src/Core/Preconditions';
export {evaluateEnabledness} from './src/Core/Enabledness';
export type {EnablednessResult} from './src/Core/Enabledness';

// Relational-clause normal form (DEC-105): tooling that compares clauses as data, not authoring.
export {normalise, sameNormalForm} from './src/Contracts/normalise';

// Descriptor implication (DEC-112) and the contract diff on it (DEC-113): tooling that compares two contracts as
// data (is a release's change breaking?), next to the normal form it reuses.
export {fragmentImplies} from './src/Core/implication';
export type {FragmentLike, ImplicationAnswer} from './src/Core/implication';
export {contractDiff, contractSnapshot} from './src/Projections/contractDiff';
export type {
    ClauseSnapshot,
    ContractDiff,
    ContractDiffOptions,
    ContractSnapshot,
    DiffBand,
    DiffPosition,
    DiffSide,
    DiffVerdict,
    ParamSnapshot,
} from './src/Projections/contractDiff';

// The bands of a recorded call judged again (DEC-169, Hence DEC-469): the core of the out-of-process verifier, which
// `adorn/record` builds on. Tooling that re-checks a recorded call against its frozen contract, so not the root.
export {judgeBands, loadStep, stepsOfModule} from './src/Functional/verifier';
// The raw target a `contract()` wrapper wraps (DEC-179): a fuzz case, made on it, is called again on it by a verifier.
export {contractTargetOf} from './src/Functional/contract';
export type {
    BandVerdict,
    ContractFunction,
    HostUse,
    LoadedStep,
    RecordedCallValues,
    RecordedValue,
    RefusedUse,
    VerifiedBand,
    VerifierSource,
} from './src/Functional/verifier';
// `normalise` rehydrates the whole built-in vocabulary (a `Satisfies` over any descriptor, a time comparison),
// and an identity is only rehydratable once its defining module has been evaluated. A tool that imports just
// this subpath (a CI diff of two serialised clauses) has loaded nothing else, so the built-in vocabulary is
// loaded here for its registrations (DEC-100). A consumer's own identities still need their own module imported.
import './src/Contracts/array';
import './src/Contracts/boolean';
import './src/Contracts/enum';
import './src/Contracts/nullable';
import './src/Contracts/number';
import './src/Contracts/object';
import './src/Contracts/relation';
import './src/Contracts/string';
import './src/Contracts/time';
import './src/Contracts/value';
export type {ClauseLike} from './src/Contracts/normalise';
