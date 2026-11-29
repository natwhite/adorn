/**
 * DEC-121 — a key the CALLER chose is data, not schema. An exact `Fields`/`Shape` (DEC-114/116) refuses an
 * undeclared key at its path, and a `Dictionary` locates a bad value at its key; that key's NAME
 * (`'alice@example.com'`) reaches the value-free facts and every emission built from them, so it is redacted
 * there to the fixed `[REDACTED]` placeholder unless `setValueDisclosure('all')` (DEC-030/035/036), and a
 * `@Sensitive` site vetoes even that. The local `Verify.check` result keeps the key and lists its position in
 * `inputKeys`. Declared field names and array indices are schema and position: they are never redacted.
 */

import {
    ArrayContracts,
    Contract,
    contract,
    Enforce,
    NumberContracts,
    ObjectContracts,
    Sensitive,
    Shape,
    Verify,
} from '../index';
import type {ContractVerdict} from '../index';
import {violationFromCheck} from '../observe';
import {Returns} from '../src/MethodDecorators/Returns';
import {violationAttributes} from '../addons/otel/sink';
import {resetValueDisclosure, setValueDisclosure} from '../src/Core/redaction';
import {setObservationSink, ObservationEvent} from '../src/Core/Observation';
import {setViolationPolicy, resetConfiguration} from '../src/Core/Configuration';

const {Fields, Dictionary} = ObjectContracts;
const EMAIL = 'alice@example.com';

function sync<T>(v: ContractVerdict<T> | Promise<ContractVerdict<T>>): ContractVerdict<T> {
    if (v instanceof Promise) throw new Error('expected a synchronous verdict');
    return v;
}

function factsOf<T>(v: ContractVerdict<T>) {
    if (v.ok || v.band === 'body') throw new Error('expected a contract refusal');
    return v.facts;
}

afterEach(() => {
    resetValueDisclosure();
    resetConfiguration();
    setObservationSink(null);
    jest.restoreAllMocks();
});

describe('an undeclared key refused by an exact Fields', () => {
    const f = contract.checked(
        {params: [Fields({id: NumberContracts.Integer()})]},
        (x: {id: number}) => x.id,
    );

    it('is redacted in the facts and the OTel attribute by default', () => {
        const facts = factsOf(sync(f({id: 1, [EMAIL]: 'secret'} as never)));
        expect(facts.path).toEqual(['[REDACTED]']);
        expect(JSON.stringify(facts)).not.toContain(EMAIL);
        const attributes = violationAttributes(facts);
        expect(attributes['adorn.violation.path']).toBe('[REDACTED]');
        expect(JSON.stringify(attributes)).not.toContain(EMAIL);
    });

    it("is disclosed under setValueDisclosure('all')", () => {
        setValueDisclosure('all');
        expect(factsOf(sync(f({id: 1, [EMAIL]: 'secret'} as never))).path).toEqual([EMAIL]);
    });

    it('stays in the local Verify.check result, with its position in inputKeys', () => {
        const r = Verify.check(Fields({id: NumberContracts.Integer()}), 'x', {id: 1, [EMAIL]: 1});
        expect(!r.ok && r.path).toEqual([EMAIL]);
        expect(!r.ok && r.inputKeys).toEqual([0]);
        if (r.ok) return;
        expect(violationFromCheck(r).path).toEqual(['[REDACTED]']);
    });

    it('keeps the declared field names and array indices around it', () => {
        const nested = Fields({items: ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}))});
        const r = Verify.check(nested, 'x', {items: [{id: 1}, {id: 2, [EMAIL]: 1}]});
        expect(!r.ok && r.path).toEqual(['items', 1, EMAIL]);
        expect(!r.ok && r.inputKeys).toEqual([2]);
        if (r.ok) return;
        expect(violationFromCheck(r).path).toEqual(['items', 1, '[REDACTED]']);
    });

    it('a declared field failure is not redacted and lists no inputKeys', () => {
        const r = Verify.check(Fields({n: NumberContracts.Between(0, 10)}), 'x', {n: 11});
        expect(!r.ok && r.path).toEqual(['n']);
        expect(!r.ok && 'inputKeys' in r).toBe(false);
        if (r.ok) return;
        expect(violationFromCheck(r).path).toEqual(['n']);
    });
});

describe('a Dictionary key', () => {
    it('is redacted in the facts; a declared field below it is kept', () => {
        const dict = Dictionary(Fields({n: NumberContracts.Between(0, 10)}));
        const r = Verify.check(dict, 'x', {[EMAIL]: {n: 11}});
        expect(!r.ok && r.path).toEqual([EMAIL, 'n']);
        expect(!r.ok && r.inputKeys).toEqual([0]);
        if (r.ok) return;
        expect(violationFromCheck(r).path).toEqual(['[REDACTED]', 'n']);
    });

    it('nests: a Dictionary of Dictionaries redacts both keys', () => {
        const r = Verify.check(Dictionary(Dictionary(NumberContracts.Integer())), 'x', {a: {[EMAIL]: 1.5}});
        if (r.ok) throw new Error('expected a refusal');
        expect(r.inputKeys).toEqual([0, 1]);
        expect(violationFromCheck(r).path).toEqual(['[REDACTED]', '[REDACTED]']);
    });
});

describe('the decorator weave', () => {
    class Point {
        @Enforce.greaterThanEqual(0) x!: number;
    }

    function capture(): ObservationEvent[] {
        const events: ObservationEvent[] = [];
        setObservationSink({record: e => events.push(e)});
        setViolationPolicy('warn');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        return events;
    }

    function violationPaths(events: ObservationEvent[]) {
        return events.flatMap(e => (e.kind === 'violation' ? [e.violation.path] : []));
    }

    it('redacts an undeclared key on a parameter, unless disclosed; @Sensitive vetoes the disclosure', () => {
        @Contract()
        class Geo {
            move(@Shape(Point) to: unknown) {
                return to;
            }
            hide(@Sensitive() @Shape(Point) to: unknown) {
                return to;
            }
        }
        const events = capture();
        new Geo().move({x: 1, [EMAIL]: 2});
        setValueDisclosure('all');
        new Geo().move({x: 1, [EMAIL]: 2});
        new Geo().hide({x: 1, [EMAIL]: 2});
        expect(violationPaths(events)).toEqual([['[REDACTED]'], [EMAIL], ['[REDACTED]']]);
    });

    it('redacts a Dictionary key on a @Returns failure', () => {
        @Contract()
        class Store {
            @Returns(Dictionary(NumberContracts.Integer()))
            read(): unknown {
                return {[EMAIL]: 1.5};
            }
        }
        const events = capture();
        new Store().read();
        expect(violationPaths(events)).toEqual([['[REDACTED]']]);
    });
});

describe('Shape key order (DEC-116 doc)', () => {
    it("lists the class's own fields first, then the base class's", () => {
        class Base {
            @Enforce.greaterThanEqual(0) id!: number;
        }
        class Sub extends Base {
            @Enforce.greaterThanEqual(0) count!: number;
        }
        expect(Object.keys(ObjectContracts.Shape(Sub).toJSON().params.fields)).toEqual(['count', 'id']);
    });
});
