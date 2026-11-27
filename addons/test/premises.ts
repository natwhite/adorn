/**
 * `@adorn/test` — implication premise counts (DEC-108, Axiform handoff C2).
 *
 * An implication `Implies(p, q)` holds whenever `p` does not, so a fuzz run whose inputs never make `p` true
 * checks nothing about `q` and still reports clean. A relational clause is data (DEC-098), so the oracle can
 * find every `relation.implies` node in a method's effective pre- and postconditions and evaluate its `if`
 * child on the bindings the run already builds (`{args}` before the call, `{result, args, old?}` after it).
 * The result says "premise held on k of n" per implication, and a k of 0 is a warning.
 *
 * What it does not do: a closure clause is opaque (Q-3), so it is listed as "not counted", never guessed at.
 * A count is evidence about the generated inputs, not about correctness: k > 0 means the consequent was
 * evaluated k times, not that it is right (DEC-031, under-claim).
 */

import {constraintFromJSON, JsonValue, SerializedConstraint} from '../../src/Core/Descriptor';
import {Postcondition, Precondition} from '../../src/Core/ContractRegistry';

/** One implication's premise tally, as a result reports it. */
export interface PremiseCount {
    /** Which band the implication lives in: a precondition (`{args}`) or a postcondition (`{result, args}`). */
    readonly band: 'requires' | 'ensures';
    /** The whole clause the implication sits in (its description), so a nested implication can be found. */
    readonly clause: string;
    /** The implication's premise (its `if` child), described. */
    readonly premise: string;
    /** On how many of the {@link evaluated} cases the premise held. */
    readonly held: number;
    /** On how many cases the premise was evaluated. */
    readonly evaluated: number;
}

interface PremiseProbe {
    readonly band: 'requires' | 'ensures';
    readonly clause: string;
    readonly premise: string;
    readonly predicate: (bindings: unknown) => boolean;
    /** For an `ensures` probe: the clause's index in the postcondition band (its `old` slot). */
    readonly postIndex: number;
    readonly captures: boolean;
    held: number;
    evaluated: number;
}

/**
 * The mutable tally a run carries on its oracle context. `live` turns off at the first failing case, so
 * fast-check's shrink attempts and the classifying re-run are not counted: `evaluated` stays a count of the
 * generated cases the run reports.
 */
export interface PremiseTally {
    live: boolean;
    readonly probes: ReadonlyArray<PremiseProbe>;
    /** The clauses whose implications cannot be read (closures, or a consumer's own descriptor). */
    readonly notCounted: ReadonlyArray<string>;
}

const asRecord = (value: JsonValue | undefined): Record<string, JsonValue> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, JsonValue>)
        : undefined;

const asClause = (value: JsonValue | undefined): SerializedConstraint | undefined => {
    const node = asRecord(value);
    return node && typeof node.constraint === 'string' && asRecord(node.params)
        ? (node as unknown as SerializedConstraint)
        : undefined;
};

/**
 * Every `relation.implies` node in a serialised clause, walking only the built-in connectives' child
 * positions (`all`/`any` clauses, `not` clause, `implies` if/then), as `Core/relations` walks binding roots.
 */
export function implicationsOf(clause: SerializedConstraint, found: SerializedConstraint[] = []) {
    const params = asRecord(clause.params as JsonValue);
    if (!params) return found;
    const visit = (child: JsonValue | undefined) => {
        const node = asClause(child);
        if (node) implicationsOf(node, found);
    };
    switch (clause.constraint) {
        case 'relation.all':
        case 'relation.any':
            if (Array.isArray(params.clauses)) params.clauses.forEach(visit);
            break;
        case 'relation.not':
            visit(params.clause);
            break;
        case 'relation.implies':
            found.push(clause);
            visit(params.if);
            visit(params.then);
            break;
    }
    return found;
}

/** A clause adorn can read: reified from a built-in `relation.*` descriptor. */
function readable(clause: Precondition | Postcondition): boolean {
    return !!clause.relation && clause.relation.constraint.startsWith('relation.');
}

/**
 * Build the tally for one run. `countEnsures` is false in weak-invariant mode, where the postcondition band
 * is not checked, so its implications are neither counted nor listed.
 */
export function premiseTally(
    pres: ReadonlyArray<Precondition>,
    posts: ReadonlyArray<Postcondition>,
    countEnsures: boolean,
): PremiseTally {
    const probes: PremiseProbe[] = [];
    const notCounted: string[] = [];
    const add = (band: 'requires' | 'ensures', clause: Precondition | Postcondition, postIndex: number) => {
        const description =
            clause.description || `(anonymous closure ${band === 'requires' ? 'pre' : 'post'}condition)`;
        if (!readable(clause)) {
            notCounted.push(`${band}: ${description}`);
            return;
        }
        const {constraint, kind, params} = clause.relation!.toJSON();
        for (const node of implicationsOf({constraint, kind, params})) {
            const antecedent = constraintFromJSON(
                (node.params as Record<string, unknown>).if as SerializedConstraint,
            );
            probes.push({
                band,
                clause: description,
                premise: antecedent.describe(),
                predicate: antecedent.predicate,
                postIndex,
                captures: !!(clause as Postcondition).capture,
                held: 0,
                evaluated: 0,
            });
        }
    };
    pres.forEach(pre => add('requires', pre, -1));
    if (countEnsures) posts.forEach((post, i) => add('ensures', post, i));
    return {live: true, probes, notCounted};
}

/** A premise that throws did not hold: the relation's own evaluator treats a throw as a failed clause. */
function holds(probe: PremiseProbe, bindings: unknown): boolean {
    try {
        return probe.predicate(bindings) === true;
    } catch {
        return false;
    }
}

/** Count the `requires` premises on `{args}`, before the call can mutate the arguments. */
export function countRequires(tally: PremiseTally | undefined, args: ReadonlyArray<unknown>): void {
    if (!tally?.live) return;
    for (const probe of tally.probes) {
        if (probe.band !== 'requires') continue;
        probe.evaluated++;
        if (holds(probe, {args})) probe.held++;
    }
}

/** Count the `ensures` premises on the same bindings the postcondition band is checked against. */
export function countEnsures(
    tally: PremiseTally | undefined,
    result: unknown,
    args: ReadonlyArray<unknown>,
    olds?: ReadonlyArray<unknown>,
): void {
    if (!tally?.live) return;
    for (const probe of tally.probes) {
        if (probe.band !== 'ensures') continue;
        probe.evaluated++;
        const bindings = probe.captures
            ? {result, args, old: olds ? olds[probe.postIndex] : undefined}
            : {result, args};
        if (holds(probe, bindings)) probe.held++;
    }
}

/** The tally as a result reports it. */
export function premiseCounts(tally: PremiseTally): PremiseCount[] {
    return tally.probes.map(({band, clause, premise, held, evaluated}) => ({
        band,
        clause,
        premise,
        held,
        evaluated,
    }));
}

/** A warning per implication whose premise never held: it was never exercised. */
export function premiseWarnings(counts: ReadonlyArray<PremiseCount>, owner?: string): string[] {
    return counts
        .filter(c => c.held === 0)
        .map(
            c =>
                `${owner ? `${owner}: ` : ''}implication in ${c.band} "${c.clause}": its premise ` +
                `"${c.premise}" held on 0 of ${c.evaluated} cases, so the implication was never exercised ` +
                'and its consequent was never checked. A clean run says nothing about it; widen the ' +
                'generated inputs so the premise can hold (DEC-108).',
        );
}
