/**
 * `@adorn/test` — implication premise counts (DEC-108, Axiform handoff C2).
 *
 * An implication `Implies(p, q)` holds whenever `p` does not, so a fuzz run whose inputs never make `p` true
 * checks nothing about `q` and still reports clean. A relational clause is data (DEC-098), so the oracle can
 * find every `relation.implies` node in a method's effective pre- and postconditions and evaluate its `if`
 * child on the bindings the run already builds (`{args}` before the call, `{result, args, old?}` after it).
 * The result says "premise held on k of n" per implication, and a k of 0 is a warning.
 *
 * A nested implication is counted only where the clause's evaluation actually reaches it, walking the clause
 * the way the connectives evaluate (`relation.ts`): an `Implies` consequent only when its premise held, an
 * `All` conjunct only while the earlier ones held, an `Any` disjunct only while the earlier ones failed, and a
 * postcondition clause only when the earlier postconditions held (the band stops at its first failure). So `n`
 * is how often the implication was reached and `k` how often its consequent was then evaluated. A `Not` child
 * is reached whenever the `Not` is, but its result is negated, so an implication under one carries `negated`.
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
    /** On how many of the {@link evaluated} cases the premise held, i.e. the consequent was evaluated. */
    readonly held: number;
    /**
     * On how many cases the implication was reached and its premise evaluated. For a nested implication this
     * can be fewer than the cases run: an enclosing premise that failed, or an earlier `Any` disjunct that held,
     * means the evaluation never got to it.
     */
    readonly evaluated: number;
    /** Present (`true`) when the implication sits under a `Not`: its consequent is evaluated, but negated. */
    readonly negated?: true;
}

interface PremiseProbe {
    readonly band: 'requires' | 'ensures';
    readonly clause: string;
    readonly premise: string;
    readonly negated: boolean;
    held: number;
    evaluated: number;
}

/** A readable clause compiled for a reachability walk that mirrors the connectives' own evaluation. */
type ClauseNode =
    | {readonly kind: 'all' | 'any'; readonly children: ReadonlyArray<ClauseNode>}
    | {readonly kind: 'not'; readonly child: ClauseNode}
    | {
          readonly kind: 'implies';
          readonly probe: PremiseProbe;
          readonly premise: ClauseNode;
          readonly then: ClauseNode;
      }
    | {readonly kind: 'leaf'; readonly predicate: (bindings: unknown) => unknown};

/** One top-level clause with implications in it: its walkable tree, and where it sits in its band. */
interface ClauseWalk {
    readonly band: 'requires' | 'ensures';
    readonly root: ClauseNode;
    /** For an `ensures` clause: its index in the postcondition band (its `old` slot). */
    readonly postIndex: number;
    readonly captures: boolean;
}

/**
 * The mutable tally a run carries on its oracle context. `live` turns off at the first failing case, so
 * fast-check's shrink attempts and the classifying re-run are not counted: `evaluated` stays a count of the
 * generated cases the run reports.
 */
export interface PremiseTally {
    live: boolean;
    readonly probes: ReadonlyArray<PremiseProbe>;
    /** The clauses that hold the probes, walked per case. */
    readonly walks: ReadonlyArray<ClauseWalk>;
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
    const walks: ClauseWalk[] = [];
    const notCounted: string[] = [];
    const add = (band: 'requires' | 'ensures', clause: Precondition | Postcondition, postIndex: number) => {
        const description =
            clause.description || `(anonymous closure ${band === 'requires' ? 'pre' : 'post'}condition)`;
        if (!readable(clause)) {
            notCounted.push(`${band}: ${description}`);
            return;
        }
        const {constraint, kind, params} = clause.relation!.toJSON();
        const before = probes.length;
        const root = compile({constraint, kind, params}, band, description, false, probes);
        if (probes.length > before) {
            walks.push({band, root, postIndex, captures: !!(clause as Postcondition).capture});
        }
    };
    pres.forEach(pre => add('requires', pre, -1));
    if (countEnsures) posts.forEach((post, i) => add('ensures', post, i));
    return {live: true, probes, walks, notCounted};
}

/**
 * Compile a serialised clause into a walkable tree, adding a probe per `relation.implies` in pre-order (the
 * node, then its `if`, then its `then`). Only the built-in connectives' child positions are walked (`all`/`any`
 * clauses, `not` clause, `implies` if/then), as `Core/relations` walks binding roots; anything else is a leaf,
 * evaluated with its own predicate.
 */
function compile(
    clause: SerializedConstraint,
    band: 'requires' | 'ensures',
    description: string,
    negated: boolean,
    probes: PremiseProbe[],
): ClauseNode {
    const params = asRecord(clause.params as JsonValue) ?? {};
    const sub = (child: JsonValue | undefined, under: boolean) => {
        const node = asClause(child);
        return node
            ? compile(node, band, description, under, probes)
            : ({kind: 'leaf', predicate: () => false} as const);
    };
    switch (clause.constraint) {
        case 'relation.all':
        case 'relation.any':
            if (Array.isArray(params.clauses)) {
                return {
                    kind: clause.constraint === 'relation.all' ? 'all' : 'any',
                    children: params.clauses.map(c => sub(c, negated)),
                };
            }
            break;
        case 'relation.not':
            return {kind: 'not', child: sub(params.clause, !negated)};
        case 'relation.implies': {
            const ifClause = asClause(params.if);
            const probe: PremiseProbe = {
                band,
                clause: description,
                premise: ifClause ? constraintFromJSON(ifClause).describe() : '(unreadable premise)',
                negated,
                held: 0,
                evaluated: 0,
            };
            probes.push(probe);
            return {
                kind: 'implies',
                probe,
                premise: sub(params.if, negated),
                then: sub(params.then, negated),
            };
        }
    }
    return {kind: 'leaf', predicate: constraintFromJSON(clause).predicate};
}

/**
 * Evaluate a compiled clause as its connectives do (`relation.ts`: `every`, `some`, `!`, `!p || q`), counting
 * each implication when the evaluation reaches it. A throw propagates, as it aborts the real evaluation too;
 * the caller treats it as the clause failing (the relation's own evaluator does), and nothing after it is reached.
 */
function walk(node: ClauseNode, bindings: unknown): boolean {
    switch (node.kind) {
        case 'leaf':
            return !!node.predicate(bindings);
        case 'all':
            return node.children.every(c => walk(c, bindings));
        case 'any':
            return node.children.some(c => walk(c, bindings));
        case 'not':
            return !walk(node.child, bindings);
        case 'implies':
            node.probe.evaluated++;
            if (!walk(node.premise, bindings)) return true;
            node.probe.held++;
            return walk(node.then, bindings);
    }
}

/** Walk one clause for its counts; a throw ends the walk, as it ends the real evaluation. */
function walkClause(node: ClauseNode, bindings: unknown): void {
    try {
        walk(node, bindings);
    } catch {
        // The clause failed here; what it did not reach stays uncounted.
    }
}

/**
 * Count the `requires` premises on `{args}`, before the call can mutate the arguments. Every generated case
 * satisfies the whole precondition band (the `preconditionGate` filter), so every clause is reached.
 */
export function countRequires(tally: PremiseTally | undefined, args: ReadonlyArray<unknown>): void {
    if (!tally?.live) return;
    for (const w of tally.walks) if (w.band === 'requires') walkClause(w.root, {args});
}

/**
 * Count the `ensures` premises on the same bindings the postcondition band is checked against. `reached` is how
 * many postcondition clauses the band evaluated on this case (it stops at its first failure, and evaluates none
 * when a `@Returns` descriptor failed first), so a clause after the failing one is not counted.
 */
export function countEnsures(
    tally: PremiseTally | undefined,
    result: unknown,
    args: ReadonlyArray<unknown>,
    olds: ReadonlyArray<unknown> | undefined,
    reached: number,
): void {
    if (!tally?.live) return;
    for (const w of tally.walks) {
        if (w.band !== 'ensures' || w.postIndex >= reached) continue;
        const bindings = w.captures
            ? {result, args, old: olds ? olds[w.postIndex] : undefined}
            : {result, args};
        walkClause(w.root, bindings);
    }
}

/** The tally as a result reports it. */
export function premiseCounts(tally: PremiseTally): PremiseCount[] {
    return tally.probes.map(({band, clause, premise, held, evaluated, negated}) => ({
        band,
        clause,
        premise,
        held,
        evaluated,
        ...(negated ? {negated: true as const} : {}),
    }));
}

/** A warning per implication whose premise never held (or that was never reached): it was never exercised. */
export function premiseWarnings(counts: ReadonlyArray<PremiseCount>, owner?: string): string[] {
    return counts
        .filter(c => c.held === 0)
        .map(
            c =>
                `${owner ? `${owner}: ` : ''}implication in ${c.band} "${c.clause}": its premise ` +
                (c.evaluated === 0
                    ? `"${c.premise}" was never reached (an enclosing clause never got to it), `
                    : `"${c.premise}" held on 0 of ${c.evaluated} cases, `) +
                'so the implication was never exercised and its consequent was never checked. A clean run ' +
                'says nothing about it; widen the generated inputs so the premise can hold (DEC-108).',
        );
}
