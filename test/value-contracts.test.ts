/**
 * `ValueContracts.Defined()` and `ValueContracts.Func()` (DEC-117): the predicate over a battery, the phrase, the
 * schema fragments (exact over JSON instances, DEC-029) alone, under `Nullable`, in `Fields` and in a tool schema,
 * the JSON round trip, and the facade's identity.
 */

import {
    constraintFromJSON,
    Contracts,
    NullableContracts,
    ObjectContracts,
    StringContracts,
    ValueContracts,
    Verify,
} from '../index';
import {toolSchemaFrom} from '../schema';

const {Defined, Func} = ValueContracts;

class Store {
    get(): number {
        return 1;
    }
}

const BATTERY: Array<[string, unknown]> = [
    ['undefined', undefined],
    ['null', null],
    ['0', 0],
    ['NaN', NaN],
    ['empty string', ''],
    ['false', false],
    ['an object', {a: 1}],
    ['an array', [1]],
    ['a class instance', new Store()],
    ['a function', () => 1],
    ['a class', Store],
    ['a symbol', Symbol('s')],
    ['a bigint', BigInt(1)],
];

describe('Defined()', () => {
    it.each(BATTERY)('%s: accepted exactly when it is not undefined', (_label, value) => {
        expect(Defined().predicate(value)).toBe(value !== undefined);
    });

    it('states its type', () => {
        expect(Defined().describe()).toBe('any value except undefined');
        expect(Defined().toJSON()).toEqual({kind: 'generic', constraint: 'defined', params: {}});
    });

    it('projects to {}: every JSON value is defined', () => {
        expect(Defined().schema!()).toEqual({});
        expect(NullableContracts.Nullable(Defined()).predicate(null)).toBe(true);
        expect(ObjectContracts.Fields({id: StringContracts.Str(), meta: Defined()}).schema!()).toEqual({
            type: 'object',
            properties: {id: {type: 'string'}, meta: {}},
            required: ['id', 'meta'],
            additionalProperties: false,
        });
    });

    it('is a required tool property: enforcement refuses a missing one', () => {
        expect(toolSchemaFrom({name: 't', params: {payload: Defined()}})).toMatchObject({
            type: 'object',
            properties: {payload: {}},
            required: ['payload'],
            additionalProperties: false,
        });
    });

    it('narrows through Verify.check', () => {
        const r = Verify.check(Defined(), 'x', 5 as unknown);
        expect(r.ok).toBe(true);
        const bad = Verify.check(Defined(), 'x', undefined);
        expect(bad.ok).toBe(false);
        if (!bad.ok) expect(bad.message).toMatch(/any value except undefined/);
    });
});

describe('Func()', () => {
    it.each(BATTERY)('%s: accepted exactly when it is a function', (_label, value) => {
        expect(Func().predicate(value)).toBe(typeof value === 'function');
    });

    it('states its type', () => {
        expect(Func().describe()).toBe('a function');
        expect(Func().toJSON()).toEqual({kind: 'generic', constraint: 'function', params: {}});
    });

    it('projects to {not: {}}: no JSON value is a function', () => {
        expect(Func().schema!()).toEqual({not: {}});
        expect(toolSchemaFrom({name: 't', params: {cb: Func()}})).toMatchObject({
            type: 'object',
            properties: {cb: {not: {}}},
            required: ['cb'],
            additionalProperties: false,
        });
        // Exactly null from JSON, which is what enforcement accepts from a JSON instance.
        expect(toolSchemaFrom({name: 't', params: {cb: NullableContracts.Nullable(Func())}})).toMatchObject({
            type: 'object',
            properties: {cb: {anyOf: [{not: {}}, {type: 'null'}]}},
            required: ['cb'],
            additionalProperties: false,
        });
    });
});

describe('both', () => {
    it('round-trip through JSON', () => {
        for (const d of [Defined(), Func()]) {
            const back = constraintFromJSON(JSON.parse(JSON.stringify(d)));
            expect(back.constraint).toBe(d.constraint);
            expect(back.predicate(undefined)).toBe(d.predicate(undefined));
            expect(back.predicate(() => 1)).toBe(true);
        }
    });

    it('are the facade members', () => {
        expect(Contracts.defined).toBe(ValueContracts.Defined);
        expect(Contracts.func).toBe(ValueContracts.Func);
    });
});
