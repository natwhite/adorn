/**
 * The documentation projection — the first of the four artifacts DEC-006 promises from one
 * contract declaration.
 *
 * Documentation is deliberately built first (ISSUES.md IDEA-7, plan §9). It is the safest of the
 * four: it needs only `constraint` + `params` + `describe()` from a descriptor, plus enumeration
 * from the registry. There is no oracle problem (postconditions, IDEA-4) and no generator problem
 * (arbitraries for hand-written predicates, Q-3). If this projection works, the architecture is
 * proven end to end at the lowest available risk.
 *
 * ## Layering (DEC-012, plan §2)
 *
 * This module imports from `Core/` only. It must **never** import a decorator type or reach into
 * adapter specifics — not `target`/`propertyKey`, not a stage-3 context, not `__decorate`
 * behaviour. A projection that binds to an adapter turns "four artifacts from one declaration"
 * into "four artifacts from the *legacy* syntax", stranding every consumer on standard decorators.
 * That is the precise reach problem DEC-003 exists to solve.
 *
 * The practical test: everything below reads the registry and descriptors. Swap the legacy
 * per-parameter adapter for a method-level `@Contract({...})` on standard decorators and not one
 * line here changes.
 *
 * ## Two steps, and the seam between them
 *
 * 1. **Extract** — walk the registry into a plain-data model (`ClassDoc` / `MethodDoc` /
 *    `ParameterDoc` / `ConstraintDoc`). Nothing markdown-specific happens here.
 * 2. **Render** — turn that model into markdown.
 *
 * **The seam for the other three projections is step 1.** `documentClass` / `documentContracts`
 * answer "what contracts exist, on what, with what params" — which is exactly the question a JSON
 * Schema emitter, an arbitrary bridge, and a fuzz driver each start from. They diverge only in
 * what they read off the descriptor:
 *
 * | Projection      | Reads from the descriptor        | Blocked on                       |
 * |-----------------|----------------------------------|----------------------------------|
 * | docs (here)     | `constraint`, `params`, `describe()` | nothing                      |
 * | schema          | `schema()` (optional hook)       | built: src/Projections/schema.ts |
 * | arbitraries     | `arbitrary()` (optional hook)    | `fast-check` is not a dependency |
 * | fuzz            | `arbitrary()` + `post`           | postconditions (IDEA-4)          |
 *
 * Note `ConstraintDoc` carries `params` even though the markdown renderer never prints them —
 * `describe()` already states the bound in prose, so printing `{"min":0}` beside "a number greater
 * than or equal to 0" is noise *in a document*. It is not noise in the model: `params` is precisely
 * what a schema projection reads. Keeping it in step 1 and dropping it in step 2 is what makes the
 * seam real rather than asserted.
 *
 * When a second projection lands, these extraction functions move to their own module unchanged.
 * They are not there already because a shared-model module with exactly one consumer is the
 * premature abstraction plan risk 10 and DEC-010 both warn about at this layer.
 *
 * ## Deliberately not built here
 *
 * No JSON Schema or OpenAPI emitter, no test generation, no arbitraries. Documentation only.
 *
 * ## Two contract bands: methods and fields (GAP-9)
 *
 * The registry records methods and fields in separate bands, and this module renders both. Until the
 * field band existed, `@Enforce.positive()` was enforced at runtime and **absent from every generated
 * document** — the DEC-011 failure shape exactly: an artifact that looks complete and is not.
 *
 * Fields are read through `getFieldContractsForClass`, which owns the two-key-band rule its method
 * twin does (DEC-018): a static field's contracts live on the constructor, an instance field's on the
 * prototype, and a projection walking only one silently drops half of them.
 *
 * A field is deliberately **not** modelled as a degenerate method. It has no parameters, no arity and
 * no pre/post, so {@link FieldDoc} carries a name and a constraint list rather than a `ParameterDoc[]`
 * — and unlike a parameter, its name is never an `argN` fallback, because a field's registry key *is*
 * its name. There is consequently no `nameSource` to carry.
 *
 * ## What this module does not invent
 *
 * Names and types reach the registry from the **real decorator path** now. `ParameterDecoratorFactory`
 * records the same recovered names its violation messages are built from — one computation, both
 * artifacts (BUG-14) — and the field factory records `design:type` when the toolchain emitted one.
 *
 * Where a toolchain supplies neither, this module renders the absence rather than a plausible guess.
 * `emitDecoratorMetadata` is unavailable under esbuild permanently (DEC-004), so the Type column is
 * empty rather than inferred from a first assigned value; and minification degrades recovered
 * parameter names to single letters (SMELL-1), which now propagates into documents. That propagation
 * is the **accepted trade, not a regression**: a document saying `s` about a check that also says `s`
 * is honest, whereas the `arg0`-versus-`sku` disagreement it replaced was two artifacts from one
 * declaration contradicting each other — precisely what DEC-006 exists to prevent. `ParameterDoc.nameSource`
 * says `'parsed'` for such a name, and a parameter declared with `@Name` keeps its name in every build (DEC-123).
 *
 * The renderer surfaces `installed: false` prominently for the same reason: per plan §8, a contract
 * recorded but never installed is unenforced *and* would be silently wrong in a generated artifact.
 * Silently absent from documentation is worse than unenforced at runtime, because nothing ever
 * throws to reveal it.
 */

import {
    constraintFromJSON,
    ConstraintDescriptor,
    ConstraintKind,
    ConstraintParams,
    SerializedConstraint,
} from '../Core/Descriptor';
import type {EffectCapability} from '../Core/effects';
import {contractSnapshot} from './contractDiff';
import type {ClauseSnapshot} from './contractDiff';
import {parameterNameOf} from '../Core/parameterNames';
import {
    ClassFieldContract,
    ClassMethodContract,
    CONSTRUCTOR_KEY,
    ContractTarget,
    findConstructorHost,
    getContractedClasses,
    getEffectiveContract,
    getContractsForClass,
    getEffectiveMethodDescription,
    getEffectiveParameterDescription,
    getEffectivePostconditions,
    getEffectivePreconditions,
    getFieldContractsForClass,
    MethodKey,
    Postcondition,
    Precondition,
} from '../Core/ContractRegistry';

// ---------------------------------------------------------------------------
// The model — step 1's output. Plain data, no markdown.
// ---------------------------------------------------------------------------

/** One constraint, flattened to what a projection reads. */
export interface ConstraintDoc {
    /** Identity — `'min'`, `'minLength'`, … This is what documentation *names*. */
    readonly constraint: string;
    /** Domain: `'number' | 'string' | 'generic'`. */
    readonly kind: ConstraintKind;
    /**
     * The params the descriptor was built from. Unused by the markdown renderer; carried because
     * this is what a schema projection reads. See the seam note in the module header.
     */
    readonly params: ConstraintParams;
    /** The descriptor's own human phrase, e.g. `a number greater than or equal to 0`. */
    readonly expectation: string;
}

/** One contracted parameter position. */
export interface ParameterDoc {
    readonly index: number;
    /**
     * The parameter's label (DEC-123): its declared name (`@Name`), else the name the method's source gives it,
     * else `arg{index}`. Always has a value; {@link nameSource} says which.
     */
    readonly name: string;
    /**
     * Where {@link name} came from: `'declared'` (`@Name`, stable across builds), `'parsed'` (the source text, which
     * a minifier renames) or `'none'` (the positional `arg{index}` fallback). Replaces `nameRecovered`, which
     * reported a minified letter as recovered.
     */
    readonly nameSource: 'declared' | 'parsed' | 'none';
    /**
     * `design:paramtypes` name, when one was recorded. **Advisory only** — the emitter erases
     * interfaces, unions, and generics to `Object`, so a doc reader must not treat this as the
     * declared type.
     */
    readonly typeName?: string;
    /**
     * The `@Describe('…')` natural-language description in force on this parameter (Q-30), or absent when
     * none was declared. Present rather than defaulted-empty, exactly as {@link typeName} is, so an
     * un-described parameter renders no Description cell.
     */
    readonly description?: string;
    readonly constraints: ReadonlyArray<ConstraintDoc>;
}

/** One contracted method. */
export interface MethodDoc {
    /** `String(key)` — a symbol key renders as `Symbol(name)`. */
    readonly name: string;
    /**
     * The `@Tool('…')` tool-level description in force on this method (Q-30), or absent when none was
     * declared. Heads the method's rendered section. Present rather than defaulted-empty, so an
     * un-described method renders no heading line.
     */
    readonly description?: string;
    /** Recorded against the constructor rather than the prototype. */
    readonly isStatic: boolean;
    /**
     * e.g. `Task.send(message, count)`.
     *
     * Built from positions `0..maxContractedIndex`, because the registry only records positions
     * that were decorated — it has no source of the method's true arity. A method whose last
     * parameter carries no constraint therefore shows a signature shorter than the real one, and
     * an undecorated position *before* a decorated one shows as `argN`.
     */
    readonly signature: string;
    /**
     * Whether an installer has attached an enforcement wrapper. `false` means the contract is
     * recorded but **not enforced** — see the renderer's warning treatment.
     */
    readonly installed: boolean;
    /** Ordered by parameter index. Only positions with a registry entry appear. */
    readonly parameters: ReadonlyArray<ParameterDoc>;
    /**
     * The cross-parameter preconditions that are REIFIED (DEC-098): each `@Requires`/`requires` relation, in
     * enforcement order, rendered as the "Requires" list. A `@Requires` *closure* is absent — it has no
     * identity to project (SMELL-14) — so it stays enforced-but-unprojectable, as before.
     */
    readonly pre: ReadonlyArray<ConstraintDoc>;
    /**
     * The postconditions that are REIFIED relations over the result and the arguments (DEC-098), in
     * enforcement order, rendered as the "Ensures" list. `@Returns` (the return value alone) stays in
     * {@link post}; an `@Ensures` closure stays absent. Optional so a hand-built model (which
     * {@link renderMarkdown} accepts) from before DEC-098 still type-checks; {@link documentClass} always sets it.
     */
    readonly ensures?: ReadonlyArray<ConstraintDoc>;
    /**
     * The reified `@Returns` band (DEC-033) — descriptor-shaped return-value postconditions. Populated
     * from `entry.contract.post` and **rendered** as the "Returns" table (see `renderReturns`). A
     * `@Ensures` *closure* postcondition is deliberately absent: it has no identity or params to
     * project (SMELL-14), so it is enforced-but-unprojectable by design.
     */
    readonly post: ReadonlyArray<ConstraintDoc>;
}

/**
 * One contracted field (GAP-9).
 *
 * Not a {@link MethodDoc} with one parameter: a field has no arity and no pre/post, so folding the two
 * together would ship permanently-empty slots and force a reader to disambiguate before reading —
 * the same reasoning that keeps the registry's two bands apart.
 */
export interface FieldDoc {
    /** `String(key)` — a symbol key renders as `Symbol(name)`. */
    readonly name: string;
    /** Recorded against the constructor rather than the prototype. */
    readonly isStatic: boolean;
    /**
     * `design:type` name, when one was recorded. **Advisory only**, exactly as
     * {@link ParameterDoc.typeName} is, and **absent entirely** under a transpile-only toolchain.
     * Never inferred from an assigned value — an absent type is rendered as absent.
     */
    readonly typeName?: string;
    /** Whether an installer has attached the validating accessor. */
    readonly installed: boolean;
    /** In declaration order — the field adapter normalises `__decorate`'s reversal at record time. */
    readonly constraints: ReadonlyArray<ConstraintDoc>;
}

/** One contracted class. */
export interface ClassDoc {
    readonly name: string;
    /**
     * The constructor contract (DEC-130), when the constructor is contracted: its signature reads
     * `new Account(opening, owner, note)`, and it renders above the methods. Absent otherwise, and optional so a
     * hand-built model from before DEC-130 still type-checks.
     */
    readonly construction?: MethodDoc;
    /** Instance methods first, then statics; alphabetical within each group. */
    readonly methods: ReadonlyArray<MethodDoc>;
    /** Instance fields first, then statics; alphabetical within each group. */
    readonly fields: ReadonlyArray<FieldDoc>;
}

// ---------------------------------------------------------------------------
// Step 1 — extraction
// ---------------------------------------------------------------------------

/**
 * Build the documentation model for one class, across **both** contract bands.
 *
 * The two-key-band walk — instance members on `constructor.prototype`, statics on `constructor`
 * itself — is not done here. It lives in `getContractsForClass` / `getFieldContractsForClass`
 * (DEC-018), which is the whole point of those APIs: a rule that four projections must each
 * re-derive, and whose omission produces a plausible-looking document missing every static rather
 * than an error, belongs in the registry once.
 *
 * Returns a `ClassDoc` with empty `methods` and `fields` when nothing is recorded — callers render
 * the empty case rather than having to special-case a `null`.
 */
export function documentClass(constructor: Function): ClassDoc {
    if (typeof constructor !== 'function') {
        throw new TypeError('documentClass: expected a constructor function');
    }

    const name = constructor.name || '(anonymous class)';

    const methods = getContractsForClass(constructor).map((entry: ClassMethodContract) =>
        toMethodDoc(name, entry),
    );
    const fields = getFieldContractsForClass(constructor).map(toFieldDoc);

    // Deterministic ordering. Decoration order is not source order — parameter decorators are
    // evaluated right-to-left and members bottom-up — so registry insertion order is arbitrary
    // enough that sorting is both more predictable for a reader and stable across runs, which
    // keeps a regenerated document from producing spurious diffs. Fields sort by the same rule as
    // methods, so the two sections read alike.
    methods.sort(byBandThenName);
    fields.sort(byBandThenName);

    const construction = constructorDoc(name, constructor);
    return construction ? {name, construction, methods, fields} : {name, methods, fields};
}

/**
 * The constructor's model (DEC-130), read from the constructor band (DEC-128) when it records a constructor
 * contract: a parameter constraint, or a construction `requires`/`ensures`.
 */
function constructorDoc(className: string, constructor: Function): MethodDoc | undefined {
    const host = findConstructorHost(constructor);
    const contract = host ? getEffectiveContract(host, CONSTRUCTOR_KEY) : undefined;
    if (!host || !contract) return undefined;
    const doc = toMethodDoc(className, {key: CONSTRUCTOR_KEY, contract, isStatic: true, target: host});
    const constrained = doc.parameters.some(p => p.constraints.length > 0);
    if (!constrained && doc.pre.length === 0 && (doc.ensures ?? []).length === 0) return undefined;
    const signature = `new ${className}(${doc.parameters.map(p => p.name).join(', ')})`;
    return {...doc, signature};
}

/** Instance members before statics, alphabetical within each band. */
function byBandThenName(a: {isStatic: boolean; name: string}, b: {isStatic: boolean; name: string}): number {
    if (a.isStatic !== b.isStatic) return a.isStatic ? 1 : -1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Build the documentation model for every class in the enumerable registry (DEC-011) — the
 * question a `WeakMap` cannot answer, and the reason the enumerable companion `Set` exists.
 *
 * **Limitation, inherent to runtime introspection (DEC-007):** this reflects only what has been
 * imported and evaluated. A class nothing imports is invisible, so a documentation run needs an
 * entry point that imports the modules to be documented. A static analyser would not need one;
 * that trade was accepted deliberately in exchange for no build-tool lock-in.
 *
 * Order follows the registry's own registration order rather than being sorted, since that is the
 * order the enumeration API defines.
 */
export function documentContracts(): ClassDoc[] {
    return getContractedClasses().map(documentClass);
}

function toMethodDoc(className: string, entry: ClassMethodContract): MethodDoc {
    const name = String(entry.key);
    const parameters = entry.contract.params.map(parameter =>
        toParameterDoc(parameter, entry.target, entry.key),
    );

    const doc: MethodDoc = {
        name,
        isStatic: entry.isStatic,
        signature: buildSignature(className, name, parameters),
        installed: entry.contract.installed,
        parameters,
        pre: relationDocs(getEffectivePreconditions(entry.target, entry.key)),
        post: entry.contract.post.map(toConstraintDoc),
        ensures: relationDocs(getEffectivePostconditions(entry.target, entry.key)),
    };

    // `@Tool('…')` (Q-30): the tool-level description, read off the same target the contract resolved
    // from, absent when none was declared (so an un-described method's model is byte-identical).
    const description = getEffectiveMethodDescription(entry.target, entry.key);
    return typeof description === 'string' ? {...doc, description} : doc;
}

/**
 * Flatten one registry field entry.
 *
 * No name fallback and no `nameSource`: the registry key *is* the field's name, so the whole
 * `argN` problem parameters have simply does not arise here.
 */
function toFieldDoc(entry: ClassFieldContract): FieldDoc {
    const doc: FieldDoc = {
        name: String(entry.key),
        isStatic: entry.isStatic,
        installed: entry.contract.installed,
        constraints: entry.contract.constraints.map(toConstraintDoc),
    };

    // Same treatment as a parameter's `type`: a live `Function` is not serialisable, so only its
    // name crosses into the model, and it is *absent* rather than undefined when the toolchain
    // emitted none. Nothing here infers a type from anything else.
    const type = entry.contract.type;
    if (type && typeof type.name === 'string' && type.name.length > 0) {
        return {...doc, typeName: type.name};
    }
    return doc;
}

function toParameterDoc(
    parameter: {
        readonly index: number;
        readonly name?: string;
        readonly type?: Function;
        readonly constraints: ReadonlyArray<ConstraintDescriptor>;
    },
    target: ContractTarget,
    key: MethodKey,
): ParameterDoc {
    // The one resolver (DEC-123), so the document names a position as the violation message does.
    const named = parameterNameOf(target, key, parameter.index);

    let doc: ParameterDoc = {
        index: parameter.index,
        name: named ? named.name : `arg${parameter.index}`,
        nameSource: named ? named.source : 'none',
        constraints: parameter.constraints.map(toConstraintDoc),
    };

    // `type` is a live `Function` and is not serialisable, so only its name crosses into the model.
    // Absent rather than undefined when unknown, matching how the descriptor treats its own
    // optional hooks.
    if (parameter.type && typeof parameter.type.name === 'string' && parameter.type.name.length > 0) {
        doc = {...doc, typeName: parameter.type.name};
    }

    // `@Describe('…')` (Q-30): the parameter description, read off the same target the contract resolved
    // from. Absent when none was declared, so an un-described parameter's model is byte-identical.
    const description = getEffectiveParameterDescription(target, key, parameter.index);
    if (typeof description === 'string') doc = {...doc, description};

    return doc;
}

/**
 * Flatten a descriptor to the data a document needs.
 *
 * `expectation` comes from the descriptor's own `describe()`, which is derived from `params` by the
 * same definition that derived the predicate (DEC-010). That is what makes generated documentation
 * trustworthy: it cannot describe a bound the enforcement does not check, because both come from
 * one source. Documentation that *looks* authoritative while disagreeing with enforcement is Q-4,
 * the worst failure mode this whole goal introduces.
 */
function toConstraintDoc(descriptor: ConstraintDescriptor): ConstraintDoc {
    return {
        constraint: descriptor.constraint,
        kind: descriptor.kind,
        params: descriptor.params,
        expectation: descriptor.describe(),
    };
}

/**
 * The reified clauses of a pre/postcondition band (DEC-098). The expectation is the clause's `description`,
 * which is the relation's own `describe()` unless the author gave one, so the document says what the violation
 * message says.
 */
function relationDocs(clauses: ReadonlyArray<Precondition | Postcondition>): ConstraintDoc[] {
    return clauses.flatMap(clause =>
        clause.relation
            ? [
                  {
                      ...toConstraintDoc(clause.relation),
                      expectation: clause.description ?? clause.relation.describe(),
                  },
              ]
            : [],
    );
}

function buildSignature(
    className: string,
    methodName: string,
    parameters: ReadonlyArray<ParameterDoc>,
): string {
    let highest = -1;
    parameters.forEach(parameter => {
        if (parameter.index > highest) highest = parameter.index;
    });

    const slots: string[] = [];
    for (let index = 0; index <= highest; index++) {
        const match = parameters.find(parameter => parameter.index === index);
        slots.push(match ? match.name : `arg${index}`);
    }

    return `${className}.${methodName}(${slots.join(', ')})`;
}

// ---------------------------------------------------------------------------
// Step 2 — markdown rendering
// ---------------------------------------------------------------------------

export interface MarkdownOptions {
    /** Top-level heading. Defaults to `Contracts`. */
    readonly title?: string;
}

const DEFAULT_TITLE = 'Contracts';

/**
 * Render a documentation model as markdown.
 *
 * Constraint `params` are deliberately not printed: `expectation` is those params already stated in
 * prose, so printing both is redundant *in a document*. The model keeps them for the projections
 * that read them — see the seam note in the module header.
 */
export function renderMarkdown(classes: ReadonlyArray<ClassDoc>, options?: MarkdownOptions): string {
    const title = (options && options.title) || DEFAULT_TITLE;
    const lines: string[] = [`# ${title}`, ''];

    if (classes.length === 0) {
        lines.push('_No contracted classes are registered._');
        lines.push('');
        // Not a footnote: an empty document is the expected result of forgetting to import the
        // modules being documented, and that is indistinguishable from "there are no contracts"
        // unless it is said out loud (DEC-007).
        lines.push(
            'Contracts are discovered at runtime, so a class is only visible once the module ' +
                'declaring it has been imported and evaluated.',
        );
        return lines.join('\n') + '\n';
    }

    classes.forEach(classDoc => {
        lines.push(`## ${classDoc.name}`, '');

        // Keyed on **both** bands. Keying on `methods` alone reported a field-only class as having
        // no contracts at all — a document that looks complete and is not, produced by the very
        // module whose job is to prevent that (DEC-011).
        if (classDoc.methods.length === 0 && classDoc.fields.length === 0 && !classDoc.construction) {
            lines.push('_No contracts recorded._', '');
            return;
        }

        // The constructor first (DEC-130): it is how an instance comes to exist.
        if (classDoc.construction) renderMethod(classDoc.construction, lines);
        classDoc.methods.forEach(method => renderMethod(method, lines));
        renderFields(classDoc.fields, lines);
    });

    return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/**
 * Walk the registry and render it in one call — the entry point a documentation script uses.
 *
 * Equivalent to `renderMarkdown(documentContracts(), options)`.
 */
export function generateMarkdown(options?: MarkdownOptions): string {
    return renderMarkdown(documentContracts(), options);
}

function renderMethod(method: MethodDoc, lines: string[]): void {
    const statically = method.isStatic && method.name !== CONSTRUCTOR_KEY ? ' _(static)_' : '';
    lines.push(`### ${method.signature}${statically}`, '');

    // `@Tool('…')` (Q-30) heads the section when present — additive, so an un-described method renders
    // exactly as before.
    if (typeof method.description === 'string') {
        lines.push(`_${escapeCell(method.description)}_`, '');
    }

    if (!method.installed) {
        // Loud on purpose. An uninstalled contract is recorded but not enforced, so this document
        // would otherwise describe a guarantee that does not hold at runtime (plan §8, risk 1).
        lines.push(
            '> **Not enforced.** Contracts are recorded for this method but no enforcement ' +
                'wrapper is installed.',
            '',
        );
    }

    const hasConstraints = method.parameters.some(parameter => parameter.constraints.length > 0);
    if (hasConstraints) {
        // `@Describe('…')` adds a Description column ONLY when some parameter carries one (Q-30), so the
        // common no-description table keeps its exact four-column shape.
        const described = method.parameters.some(parameter => typeof parameter.description === 'string');
        lines.push(
            described
                ? '| Parameter | Type | Constraint | Expectation | Description |'
                : '| Parameter | Type | Constraint | Expectation |',
            described ? '| --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- |',
        );

        method.parameters.forEach(parameter => {
            parameter.constraints.forEach(constraint => {
                const row =
                    `| \`${escapeCell(parameter.name)}\` (${parameter.index}) ` +
                    `| ${parameter.typeName ? '`' + escapeCell(parameter.typeName) + '`' : '—'} ` +
                    `| \`${escapeCell(constraint.constraint)}\` ` +
                    `| ${escapeCell(constraint.expectation)} |`;
                lines.push(
                    described
                        ? `${row} ${parameter.description ? escapeCell(parameter.description) : '—'} |`
                        : row,
                );
            });
        });

        lines.push('');
    } else if (method.post.length === 0 && method.pre.length === 0 && !method.ensures?.length) {
        // No parameter constraints AND no reified pre/postcondition — say so plainly. A method that carries
        // only a `@Returns` or a reified `@Requires`/`@Ensures` skips this line and renders those below
        // instead, so it is never reported as having no contracts.
        lines.push('_No parameter constraints recorded._', '');
    }

    renderClauses('Requires', method.pre, lines);
    renderReturns(method.post, lines);
    renderClauses('Ensures', method.ensures ?? [], lines);
}

/**
 * Render a band of reified relational clauses (DEC-098) as a short list under a bold label. A list rather
 * than a table: a clause relates several values, so there is no single parameter or return column to key a
 * row on. Emitted only when the band is non-empty.
 */
function renderClauses(label: string, clauses: ReadonlyArray<ConstraintDoc>, lines: string[]): void {
    if (clauses.length === 0) return;
    lines.push(`**${label}**`, '');
    clauses.forEach(clause => lines.push(`- ${clause.expectation}`));
    lines.push('');
}

/**
 * Render the reified `@Returns` contract (DEC-033) as its own small table, after the parameter table.
 *
 * Driven by `method.post` — the projectable postcondition band the registry has carried since P1.1 and
 * DEC-033 finally writes to via `@Returns(<descriptor>)`. A `@Ensures` *closure* postcondition is
 * deliberately absent here: it carries no identity or params to tabulate (SMELL-14), so it is
 * enforced-but-unprojectable by design, exactly as a `CreateSimpleDecorator` closure is. This keeps a
 * `@Returns`-only method from being enforced-but-undocumented — the DEC-016 asymmetry. Emitted only
 * when the band is non-empty; there is no parameter-index column, because a return has no index.
 */
function renderReturns(post: ReadonlyArray<ConstraintDoc>, lines: string[]): void {
    if (post.length === 0) return;

    lines.push('| Return | Constraint | Expectation |', '| --- | --- | --- |');

    post.forEach(constraint => {
        lines.push(
            `| \`return\` ` +
                `| \`${escapeCell(constraint.constraint)}\` ` +
                `| ${escapeCell(constraint.expectation)} |`,
        );
    });

    lines.push('');
}

/**
 * Fields render as **one table for the class**, not a heading each.
 *
 * A method gets a `###` heading because it has a signature to head a section with; a field has only a
 * name, so per-field headings would be pure noise. The table reuses the parameter table's shape and
 * its one-row-per-constraint rule, minus the parameter index — the column that has no field analogue.
 */
function renderFields(fields: ReadonlyArray<FieldDoc>, lines: string[]): void {
    if (fields.length === 0) return;

    lines.push('### Fields', '');

    const unenforced = fields.filter(field => !field.installed);
    if (unenforced.length > 0) {
        // The same loud treatment a recorded-but-uninstalled method gets, for the same reason. Named
        // individually rather than as a blanket banner because one table can hold both enforced and
        // unenforced fields, and a reader must be able to tell which rows describe a guarantee that
        // does not actually hold at runtime.
        lines.push(
            '> **Not enforced.** Contracts are recorded for ' +
                unenforced.map(field => `\`${escapeCell(field.name)}\``).join(', ') +
                ' but no validating accessor is installed.',
            '',
        );
    }

    // A field entry can exist carrying only a reflected type — `setFieldMetadata` creates one — so
    // the constraint-free case is reachable and gets the parameter table's treatment rather than an
    // empty table with a header and no rows.
    if (!fields.some(field => field.constraints.length > 0)) {
        lines.push('_No field constraints recorded._', '');
        return;
    }

    lines.push('| Field | Type | Constraint | Expectation |', '| --- | --- | --- | --- |');

    fields.forEach(field => {
        field.constraints.forEach(constraint => {
            lines.push(
                `| \`${escapeCell(field.name)}\`${field.isStatic ? ' _(static)_' : ''} ` +
                    `| ${field.typeName ? '`' + escapeCell(field.typeName) + '`' : '—'} ` +
                    `| \`${escapeCell(constraint.constraint)}\` ` +
                    `| ${escapeCell(constraint.expectation)} |`,
            );
        });
    });

    lines.push('');
}

/**
 * A constraint's `describe()` is author-supplied prose and may contain a `|` — a `matches`
 * constraint over `^a|b$` is the obvious case — which would silently split a table row.
 */
function escapeCell(value: string): string {
    return value.replace(/\|/g, '\\|');
}

// ---------------------------------------------------------------------------
// contract() functions (Hence DEC-418)
// ---------------------------------------------------------------------------

/**
 * One `contract()` function's documentation (Hence DEC-418): what {@link documentFunction} reads from its
 * {@link contractSnapshot}. A {@link MethodDoc} plus what a function's contract states that a method's model does not
 * carry: optional positions, the clauses given as closures (named, since they are checked but cannot be read), and the
 * declared effects.
 */
export interface FunctionDoc extends MethodDoc {
    /** The positions an absent argument may leave out. */
    readonly optional: ReadonlyArray<number>;
    /**
     * The checks given as closures: enforced at runtime, not readable as data, so neither documented nor fuzzed beyond
     * their presence. `band` says where; `description` and `id` are the author's, when given.
     */
    readonly closures: ReadonlyArray<{
        readonly band: 'params' | 'requires' | 'ensures';
        readonly index?: number;
        readonly id?: string;
        readonly description?: string;
    }>;
    /**
     * The declared effects, each `{id?, world, access, scope}`. `[]` states that the function reaches no world; absent
     * when the contract states nothing about effects (unknown, never read as none).
     */
    readonly effects?: ReadonlyArray<EffectCapability>;
    /** Constraint identities this process could not rehydrate (the module defining them was not imported). */
    readonly unknownConstraints: ReadonlyArray<string>;
}

/**
 * Build the documentation model of one `contract()` function (Hence DEC-418), from the function itself or from its
 * stored {@link contractSnapshot} (parsed JSON included), so a document can be rendered from a record without running
 * the code. `name` is the name the document gives it (an export name, a step name).
 *
 * Every constraint is rehydrated with `constraintFromJSON` and described by its own `describe()`, the phrase its
 * violation message uses; a clause's author-given `description` wins, as in {@link documentClass}. A constraint this
 * process does not define is listed in `unknownConstraints` and rendered as not described, never guessed.
 */
export function documentFunction(name: string, source: unknown): FunctionDoc {
    if (typeof name !== 'string' || name.length === 0) {
        throw new TypeError('documentFunction: name the function (a non-empty string)');
    }
    const snapshot = contractSnapshot(source);
    if (snapshot.kind === 'constructor') {
        throw new TypeError(
            'documentFunction: a constructor contract is documented with its class (documentClass)',
        );
    }
    const unknown: string[] = [];
    const docOf = (serialized: SerializedConstraint): ConstraintDoc => {
        try {
            return toConstraintDoc(constraintFromJSON(serialized));
        } catch {
            unknown.push(serialized.constraint);
            return {
                constraint: serialized.constraint,
                kind: serialized.kind,
                params: serialized.params,
                expectation: `not described: '${serialized.constraint}' is not defined in this process`,
            };
        }
    };
    const closures: Array<FunctionDoc['closures'][number]> = [];
    const parameters: ParameterDoc[] = snapshot.params.map((p, index) => {
        if (p?.closures) {
            for (let k = 0; k < p.closures; k++) closures.push({band: 'params', index});
        }
        return {
            index,
            name: p?.name ?? `arg${index}`,
            nameSource: p?.name !== undefined ? 'declared' : 'none',
            constraints: p ? p.stack.map(docOf) : [],
        };
    });
    const clauses = (band: 'requires' | 'ensures', list: ReadonlyArray<ClauseSnapshot>): ConstraintDoc[] =>
        list.flatMap(clause => {
            if ('closure' in clause) {
                closures.push({
                    band,
                    ...(clause.id !== undefined ? {id: clause.id} : {}),
                    ...(clause.description !== undefined ? {description: clause.description} : {}),
                });
                return [];
            }
            const doc = docOf(clause.relation);
            return [clause.description !== undefined ? {...doc, expectation: clause.description} : doc];
        });
    const pre = clauses('requires', snapshot.requires);
    const ensures = clauses('ensures', snapshot.ensures);
    const doc: FunctionDoc = {
        name,
        isStatic: false,
        signature: `${name}(${parameters.map(p => p.name).join(', ')})`,
        installed: true,
        parameters,
        pre,
        post: (snapshot.returns ?? []).map(docOf),
        ensures,
        optional: snapshot.params.flatMap((p, i) => (p?.optional === true ? [i] : [])),
        closures,
        unknownConstraints: [...new Set(unknown)],
    };
    return snapshot.effects !== undefined ? {...doc, effects: snapshot.effects} : doc;
}

/**
 * Render `contract()` functions' documentation as markdown (Hence DEC-418), in the order given: each function as
 * {@link renderMarkdown} renders a method, then its optional positions, its closure clauses and its effects.
 */
export function renderFunctionsMarkdown(
    functions: ReadonlyArray<FunctionDoc>,
    options?: MarkdownOptions,
): string {
    const title = (options && options.title) || DEFAULT_TITLE;
    const lines: string[] = [`# ${title}`, ''];
    if (functions.length === 0) {
        lines.push('_No contracted functions were given._');
        return lines.join('\n') + '\n';
    }
    functions.forEach(fn => {
        renderMethod(fn, lines);
        if (fn.optional.length > 0) {
            const named = fn.optional.map(
                i => `\`${escapeCell(fn.parameters[i]?.name ?? `arg${i}`)}\` (${i})`,
            );
            lines.push(`**May be absent:** ${named.join(', ')}`, '');
        }
        if (fn.closures.length > 0) {
            lines.push('**Also checked, not readable as data**', '');
            fn.closures.forEach(c => {
                const where = c.band === 'params' ? `parameter ${c.index}` : c.band;
                const id = c.id !== undefined ? ` (\`${escapeCell(c.id)}\`)` : '';
                lines.push(`- ${where}${id}: ${c.description ?? 'a closure with no description'}`);
            });
            lines.push('');
        }
        if (fn.effects === undefined) {
            lines.push('_Effects not stated._', '');
        } else if (fn.effects.length === 0) {
            lines.push('**Effects:** none; it reaches no world.', '');
        } else {
            lines.push('**Effects**', '');
            fn.effects.forEach(e => lines.push(`- ${describeEffect(e)}`));
            lines.push('');
        }
    });
    return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/** `files: read, write at backup.json` — a capability in one line, its scope as declared. */
function describeEffect(effect: EffectCapability): string {
    const scope = effect.scope as Record<string, unknown>;
    const where =
        typeof scope.unscoped === 'string'
            ? `anywhere (unscoped: ${scope.unscoped})`
            : Object.entries(scope)
                  .map(([member, places]) => `${member} ${(places as ReadonlyArray<string>).join(', ')}`)
                  .join('; ');
    const id = effect.id !== undefined ? ` (\`${escapeCell(effect.id)}\`)` : '';
    return `${effect.world}${id}: ${effect.access.join(', ')} at ${where}`;
}
