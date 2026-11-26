/**
 * DEC-107 — `Fields(fields, {extra: 'reject'})`: an opt-in EXACT object. Once every declared field holds, an own
 * enumerable key that `fields` does not declare is refused, localized to that key. Width subtyping stays the
 * default, byte-for-byte: a default descriptor's JSON and schema are what 0.2.0 emitted.
 */

import {
    ArrayContracts,
    contract,
    Contracts,
    NullableContracts,
    NumberContracts,
    ObjectContracts,
    RelationContracts as R,
    StringContracts,
    Verify,
} from '../index';
import type {ContractVerdict, FieldsOptions} from '../index';
import {constraintFromJSON} from '../src/Core/Descriptor';
import {numericBoundOf, RETURN_INDEX} from '../observe';
import {schemaForClass, toolSchemaFrom} from '../schema';
import {normalise, sameNormalForm} from '../src/Contracts/normalise';
import {CreateFieldDecorator, defineConstraint} from '../index';

const {Fields} = ObjectContracts;

function sync<T>(v: ContractVerdict<T> | Promise<ContractVerdict<T>>): ContractVerdict<T> {
    if (v instanceof Promise) throw new Error('expected a synchronous verdict');
    return v;
}

const spec = () => ({
    id: StringContracts.NotEmpty(),
    name: {descriptor: StringContracts.NotEmpty(), optional: true},
});

describe('Fields — the default is unchanged (width subtyping)', () => {
    // The 0.2.0 serialised form, written out so a change to the default is a visible diff here.
    const V020_JSON =
        '{"kind":"generic","constraint":"fields","params":{"fields":{"id":{"stack":[{"kind":"string",' +
        '"constraint":"notEmpty","params":{"minLength":1}}]},"name":{"stack":[{"kind":"string","constraint":"notEmpty",' +
        '"params":{"minLength":1}}],"optional":true}}}}';

    it('serialises exactly as 0.2.0 did, omitted or {extra: "allow"}', () => {
        expect(JSON.stringify(Fields(spec()))).toBe(V020_JSON);
        expect(JSON.stringify(Fields(spec(), {extra: 'allow'}))).toBe(V020_JSON);
        expect(JSON.stringify(Fields(spec(), {}))).toBe(V020_JSON);
    });

    it('emits the 0.2.0 schema, with no additionalProperties', () => {
        const schema = Fields(spec()).schema?.();
        expect(schema).toEqual({
            type: 'object',
            properties: {id: {type: 'string', minLength: 1}, name: {type: 'string', minLength: 1}},
            required: ['id'],
        });
        expect(schema && 'additionalProperties' in schema).toBe(false);
    });

    it('accepts extra keys and describes itself as before', () => {
        const d = Fields(spec());
        expect(Verify.check(d, 'x', {id: 'a', debug: true}).ok).toBe(true);
        expect(d.describe()).toBe('an object with fields id, name?');
    });

    it('stored JSON with no `extra` rehydrates unchanged', () => {
        const back = constraintFromJSON(JSON.parse(V020_JSON));
        expect(JSON.stringify(back)).toBe(V020_JSON);
        expect(back.predicate({id: 'a', debug: 1})).toBe(true);
    });
});

describe('Fields — {extra: "reject"} refuses undeclared keys', () => {
    const exact = Fields(spec(), {extra: 'reject'});

    it('stores extra: "reject" and describes itself as exact', () => {
        expect(exact.toJSON().params.extra).toBe('reject');
        expect(exact.describe()).toBe('an exact object with fields id, name?');
    });

    it('refuses an extra key with a localized path, expected and rejectedBy', () => {
        const r = Verify.check(exact, 'item', {id: 'a', debug: true});
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.constraint).toBe('fields');
        expect(r.path).toEqual(['debug']);
        expect(r.expected).toBe("no field 'debug' (exact object with fields id, name?)");
        expect(r.rejectedBy).toEqual(exact.toJSON());
    });

    it('reports the first extra key in own-key order', () => {
        const r = Verify.check(exact, 'item', {zeta: 1, id: 'a', alpha: 2});
        expect(!r.ok && r.path).toEqual(['zeta']);
    });

    it('checks declared fields first: a bad declared field is reported, not the extra key', () => {
        const r = Verify.check(exact, 'item', {debug: true, id: ''});
        expect(!r.ok && r.path).toEqual(['id']);
        const missing = Verify.check(exact, 'item', {debug: true});
        expect(!missing.ok && missing.path).toEqual(['id']);
    });

    it('a declared optional key, present or absent, is never extra', () => {
        expect(exact.predicate({id: 'a'})).toBe(true);
        expect(exact.predicate({id: 'a', name: 'n'})).toBe(true);
        expect(exact.predicate({id: 'a', name: undefined})).toBe(true);
    });

    it('counts own enumerable string keys only', () => {
        const withSymbol = {id: 'a', [Symbol('s')]: 1};
        expect(exact.predicate(withSymbol)).toBe(true);
        const hidden = {id: 'a'};
        Object.defineProperty(hidden, 'debug', {value: 1, enumerable: false});
        expect(exact.predicate(hidden)).toBe(true);
        const inherited = Object.create({debug: 1}) as {id?: string};
        inherited.id = 'a';
        expect(exact.predicate(inherited)).toBe(true);
        // An own enumerable key holding `undefined` is still a key.
        expect(exact.predicate({id: 'a', debug: undefined})).toBe(false);
    });

    it('rejects an unknown mode in the options', () => {
        expect(() => Fields(spec(), {extra: 'strict'} as unknown as FieldsOptions)).toThrow(
            /unknown extra mode/,
        );
        expect(() => Fields(spec(), null as unknown as FieldsOptions)).toThrow(TypeError);
    });

    it('Contracts.object passes the options through', () => {
        const d = Contracts.object({id: StringContracts.NotEmpty()}, {extra: 'reject'});
        expect(d.predicate({id: 'a', debug: 1})).toBe(false);
    });
});

describe('Fields — exactness is per descriptor', () => {
    it('ArrayOf(exact Fields) localizes to [index, key]', () => {
        const list = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}, {extra: 'reject'}));
        const r = Verify.check(list, 'items', [{id: 1}, {id: 2, debug: true}]);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.path).toEqual([1, 'debug']);
        expect(r.expected).toBe("no field 'debug' (exact object with fields id)");
        expect(r.rejectedBy?.constraint).toBe('fields');
        expect(r.rejectedBy?.params.extra).toBe('reject');
    });

    it('an exact outer object does not make a nested Fields exact', () => {
        const outer = Fields({inner: Fields({id: NumberContracts.Integer()})}, {extra: 'reject'});
        expect(outer.predicate({inner: {id: 1, debug: true}})).toBe(true);
        const r = Verify.check(outer, 'o', {inner: {id: 1}, debug: true});
        expect(!r.ok && r.path).toEqual(['debug']);
    });

    it('a nested exact Fields inside a default one localizes deep', () => {
        const outer = Fields({inner: Fields({id: NumberContracts.Integer()}, {extra: 'reject'})});
        expect(outer.predicate({inner: {id: 1}, other: 1})).toBe(true);
        const r = Verify.check(outer, 'o', {inner: {id: 1, debug: true}});
        expect(!r.ok && r.path).toEqual(['inner', 'debug']);
    });

    it('Nullable(exact Fields) keeps the refusal', () => {
        const d = NullableContracts.Nullable(Fields({id: NumberContracts.Integer()}, {extra: 'reject'}));
        expect(d.predicate(null)).toBe(true);
        expect(d.predicate({id: 1, debug: 1})).toBe(false);
    });
});

describe('Fields — exact refusals through contract() verdicts', () => {
    const Item = Fields({id: NumberContracts.Integer()}, {extra: 'reject'});

    it('band "params": the caller sent the extra key', () => {
        const f = contract.checked({params: [ArrayContracts.ArrayOf(Item)]}, (_items: unknown) => 'ok');
        const v = sync(f([{id: 1, debug: true}]));
        expect(v.ok).toBe(false);
        if (v.ok || v.band === 'body') throw new Error('expected a contract verdict');
        expect(v.band).toBe('params');
        expect(v.index).toBe(0);
        expect(v.facts.blame).toBe('caller');
        expect(v.facts.path).toEqual([0, 'debug']);
        expect(v.facts.rejectedBy).toEqual(Item.toJSON());
        expect(numericBoundOf(v.facts)).toBeUndefined();
    });

    it('band "returns": the callee returned the extra key', () => {
        const f = contract.checked({returns: Item}, () => ({id: 1, debug: true}));
        const v = sync(f());
        expect(v.ok).toBe(false);
        if (v.ok || v.band === 'body') throw new Error('expected a contract verdict');
        expect(v.band).toBe('returns');
        expect(v.index).toBe(RETURN_INDEX);
        expect(v.facts.blame).toBe('callee');
        expect(v.facts.path).toEqual(['debug']);
        expect(numericBoundOf(v.facts)).toBeUndefined();
    });

    it('the enforcing contract() throws on the extra key', () => {
        const f = contract({params: [Item]}, (_item: unknown) => 'ok');
        expect(f({id: 1})).toBe('ok');
        expect(() => f({id: 1, debug: true})).toThrow();
    });
});

describe('Fields — JSON round trip and rehydration', () => {
    it('an exact descriptor round-trips and still refuses extras', () => {
        const d = Fields(spec(), {extra: 'reject'});
        const back = constraintFromJSON(JSON.parse(JSON.stringify(d)));
        expect(JSON.stringify(back)).toBe(JSON.stringify(d));
        expect(back.predicate({id: 'a'})).toBe(true);
        expect(back.predicate({id: 'a', debug: 1})).toBe(false);
        expect(back.schema?.()).toEqual(d.schema?.());
    });

    it('a stored extra: "allow" is refused: the default is stored only as an omitted key', () => {
        const stored = Fields(spec()).toJSON();
        expect(() => constraintFromJSON({...stored, params: {...stored.params, extra: 'allow'}})).toThrow(
            /"allow" is not a stored extra mode/,
        );
    });

    it.each([['strict'], ['constructor'], ['toString'], [true], [null], [1]])(
        'an unknown stored extra %p throws at rehydration',
        mode => {
            const stored = Fields(spec()).toJSON();
            expect(() =>
                constraintFromJSON({
                    ...stored,
                    params: {...stored.params, extra: mode},
                } as unknown as typeof stored),
            ).toThrow(/is not a stored extra mode/);
        },
    );
});

describe('Fields — schema', () => {
    it('an exact Fields emits additionalProperties:false; a default one does not', () => {
        expect(Fields(spec(), {extra: 'reject'}).schema?.()).toEqual({
            type: 'object',
            properties: {id: {type: 'string', minLength: 1}, name: {type: 'string', minLength: 1}},
            required: ['id'],
            additionalProperties: false,
        });
        const nested = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}, {extra: 'reject'}));
        expect(nested.schema?.()).toMatchObject({type: 'array', items: {additionalProperties: false}});
        const open = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}));
        expect('additionalProperties' in (open.schema?.().items as object)).toBe(false);
    });

    it('a class field carries the exact keyword into the descriptive schema', () => {
        const ExactBody = CreateFieldDecorator(Fields({id: NumberContracts.Integer()}, {extra: 'reject'}));
        class Holder {
            @ExactBody
            body: unknown = {id: 1};
        }
        const schema = schemaForClass(Holder) as {properties: {body: Record<string, unknown>}};
        expect(schema.properties.body.additionalProperties).toBe(false);
    });

    it('the tool schema still closes and tightens, writing the keyword once', () => {
        const inner = Fields({tag: StringContracts.NotEmpty()}); // default: tightened by the projection
        const schema = toolSchemaFrom({
            name: 'save',
            description: 'Save items.',
            params: {
                item: Fields({id: NumberContracts.Integer(), meta: inner}, {extra: 'reject'}),
                list: ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}, {extra: 'reject'})),
            },
        });
        const item = schema.properties.item as Record<string, any>;
        expect(item).toEqual({
            type: 'object',
            properties: {
                id: {type: 'integer'},
                meta: {
                    type: 'object',
                    properties: {tag: {type: 'string', minLength: 1}},
                    required: ['tag'],
                    additionalProperties: false,
                },
            },
            required: ['id', 'meta'],
            additionalProperties: false,
        });
        expect((schema.properties.list as Record<string, any>).items.additionalProperties).toBe(false);
        // Written once: the serialised schema has the keyword exactly once per closed object.
        const text = JSON.stringify(schema);
        expect(text.match(/"additionalProperties"/g)).toHaveLength(4);
    });

    it('a consumer fragment that is closed but has no required passes through as in 0.2.0', () => {
        const fragment = {
            type: 'object',
            properties: {a: {type: 'string'}, b: {type: 'object', properties: {c: {type: 'number'}}}},
            additionalProperties: false,
        };
        const closedNoRequired = defineConstraint<{tag: string}>({
            kind: 'generic',
            constraint: 'test.closedNoRequired',
            derive: () => (value: unknown) => typeof value === 'object' && value !== null,
            describe: () => 'a closed consumer object',
            schema: () => fragment,
        });
        const schema = toolSchemaFrom({
            name: 'take',
            description: 'Take.',
            params: {body: closedNoRequired({tag: 'x'})},
        });
        const body = schema.properties.body as Record<string, unknown>;
        expect(body.required).toBeUndefined();
        expect(body).toEqual(fragment);
    });

    it('OpenAI strict accepts an exact Fields', () => {
        const schema = toolSchemaFrom(
            {
                name: 'save',
                description: 'Save.',
                params: {
                    item: Fields(
                        {
                            id: NumberContracts.Integer(),
                            note: {
                                descriptor: NullableContracts.Nullable(StringContracts.NotEmpty()),
                                optional: true,
                            },
                        },
                        {extra: 'reject'},
                    ),
                },
            },
            {provider: 'openai', strict: true},
        );
        const item = schema.properties.item as Record<string, any>;
        expect(item.additionalProperties).toBe(false);
        expect(item.required).toEqual(['id', 'note']);
    });
});

describe('Fields — normal form (DEC-105)', () => {
    it('{extra: "allow"} and omitted have the same normal form', () => {
        const a = R.Satisfies(R.Arg(0), Fields(spec(), {extra: 'allow'}));
        const b = R.Satisfies(R.Arg(0), Fields(spec()));
        expect(sameNormalForm(a, b)).toBe(true);
        const c = R.Satisfies(R.Arg(0), Fields(spec(), {extra: 'reject'}));
        expect(sameNormalForm(a, c)).toBe(false);
        expect(normalise(c).predicate({args: [{id: 'a', debug: 1}]})).toBe(false);
    });
});
