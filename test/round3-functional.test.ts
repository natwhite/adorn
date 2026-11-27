/**
 * Voice-agent Round 3 functional-surface additions (DEC-074): `violationFromCheck` (L11) and
 * `createConsoleObservationSink` (L12).
 */

import {Verify, ObjectContracts, StringContracts, NumberContracts} from '../index';
import {violationFromCheck, createConsoleObservationSink, consoleObservationSink} from '../observe';
import type {CheckResult, CheckFailure} from '../index';
import type {Observation, ObservationEvent} from '../observe';

const shape = ObjectContracts.Fields({
    name: StringContracts.NotEmpty(),
    age: NumberContracts.Between(0, 120),
});

// Narrow a CheckResult to its failure arm, throwing if it unexpectedly succeeded. Since DEC-079 (strict)
// the `if (r.ok) throw` guard narrows `r` for us — no cast.
function asFail(r: CheckResult<unknown>): CheckFailure {
    if (r.ok) throw new Error('expected a failed CheckResult');
    return r;
}

describe('L11 — violationFromCheck maps a failed CheckResult onto ViolationFacts', () => {
    it('carries constraint/kind and the outer rule expectation, with boundary defaults', () => {
        const r = asFail(Verify.check(shape, 'args', {age: 30})); // name missing → localized
        const facts = violationFromCheck(r, {parameter: 'args'});
        expect(facts.constraint).toBe(r.constraint);
        expect(facts.kind).toBe(r.kind);
        expect(facts.parameterName).toBe('args');
        expect(facts.parameterIndex).toBe(0);
        expect(facts.trust).toBe('guard'); // boundary posture
        expect(facts.blame).toBe('caller');
        // The checked descriptor's own params, forwarded since DEC-099 (they were `{}` before).
        expect(facts.params).toEqual(shape.params);
        // The outer rule's describe(), as the decorator weave reports it (DEC-111), not the localized phrase.
        expect(facts.expectation).toBe(shape.describe());
    });

    it('honours explicit trust/blame/index overrides', () => {
        const r = asFail(Verify.check(StringContracts.NotEmpty(), 'x', ''));
        const facts = violationFromCheck(r, {index: 2, trust: 'assert', blame: 'callee'});
        expect(facts.parameterIndex).toBe(2);
        expect(facts.trust).toBe('assert');
        expect(facts.blame).toBe('callee');
        expect(facts.parameterName).toBeUndefined();
    });

    it('forwards the localized path of a compositional failure (axiform §4)', () => {
        // A bad nested field localizes: the oracle computes `path`, and the facts must now carry it so a
        // sink can say WHICH field failed without re-running Verify.check.
        const r = asFail(Verify.check(shape, 'args', {name: 'ok', age: 999})); // age out of range
        expect(r.path).toBeDefined();
        expect(r.path && r.path.length).toBeGreaterThan(0);
        const facts = violationFromCheck(r, {parameter: 'args'});
        expect(facts.path).toEqual(r.path);
    });

    it('omits path when the failure is not localized (a primitive constraint)', () => {
        const r = asFail(Verify.check(StringContracts.NotEmpty(), 'x', ''));
        expect(r.path).toBeUndefined();
        expect(violationFromCheck(r, {}).path).toBeUndefined();
    });
});

describe('L12 — createConsoleObservationSink writes through a configurable stream', () => {
    const observation: Observation = {
        owner: 'reminders',
        member: 'schedule',
        name: 'reminders.schedule',
        isStatic: false,
        detail: 'always',
        kind: 'internal',
        parameters: [],
    };
    const completed: ObservationEvent = {
        kind: 'completed',
        observation,
        callId: 0,
        durationMs: 12,
        outcome: 'returned',
        settled: true,
    };

    it('routes each event line to the provided writer, not console.log', () => {
        const lines: string[] = [];
        const sink = createConsoleObservationSink(line => lines.push(line));
        sink.record?.(completed);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('[adorn:observe]');
        expect(lines[0]).toContain('reminders.schedule');
    });

    it('a throwing writer never fails the observed call', () => {
        const sink = createConsoleObservationSink(() => {
            throw new Error('stream closed');
        });
        expect(() => sink.record?.(completed)).not.toThrow();
    });

    it('the ready-made consoleObservationSink still works (default writer)', () => {
        expect(() => consoleObservationSink.record?.(completed)).not.toThrow();
    });
});
