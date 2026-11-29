/**
 * DEC-114 (reversing DEC-107's opt-in default) — `Fields(fields)` is an EXACT object by default: once every
 * declared field holds, an own enumerable key that `fields` does not declare is refused, localized to that key.
 * `Fields(fields, {extra: 'allow'})` opts out (width subtyping). The exact default is stored as an omitted key;
 * the stored opt-out is `extra: 'allow'`; the 0.3.0 stored spelling `extra: 'reject'` is refused with its fix.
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

// The exact default's serialised form (no `extra` key), written out so a change to the stored form is a visible
// diff here. It is also byte-identical to a 0.3.0 DEFAULT descriptor, which meant an open object then.
const EXACT_JSON =
    '{"kind":"generic","constraint":"fields","params":{"fields":{"id":{"stack":[{"kind":"string",' +
    '"constraint":"notEmpty","params":{"minLength":1}}]},"name":{"stack":[{"kind":"string","constraint":"notEmpty",' +
    '"params":{"minLength":1}}],"optional":true}}}}';

describe('Fields — the default is exact', () => {
    const exact = Fields(spec());

    it('stores the default as an omitted key: omitted, {} and {extra: "reject"} are one form', () => {
        expect(JSON.stringify(exact)).toBe(EXACT_JSON);
        expect(JSON.stringify(Fields(spec(), {}))).toBe(EXACT_JSON);
        expect(JSON.stringify(Fields(spec(), {extra: 'reject'}))).toBe(EXACT_JSON);
        expect('extra' in exact.toJSON().params).toBe(false);
    });

    it('describes itself as exact', () => {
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

    it('Contracts.object is exact by default and passes the options through', () => {
        expect(Contracts.object({id: StringContracts.NotEmpty()}).predicate({id: 'a', debug: 1})).toBe(false);
        // adorn-allow: the opt-out is what this case passes through
        const open = Contracts.object({id: StringContracts.NotEmpty()}, {extra: 'allow'});
        expect(open.predicate({id: 'a', debug: 1})).toBe(true);
    });
});

describe('Fields — {extra: "allow"} opts out (width subtyping)', () => {
    const open = Fields(spec(), {extra: 'allow'});

    it('stores extra: "allow" and describes itself as an object', () => {
        expect(open.toJSON().params.extra).toBe('allow');
        expect(open.describe()).toBe('an object with fields id, name?');
    });

    it('accepts extra keys, still requiring the declared ones', () => {
        expect(Verify.check(open, 'x', {id: 'a', debug: true}).ok).toBe(true);
        const missing = Verify.check(open, 'x', {debug: true});
        expect(!missing.ok && missing.path).toEqual(['id']);
    });

    it('emits no additionalProperties in its schema', () => {
        const schema = open.schema?.();
        expect(schema).toEqual({
            type: 'object',
            properties: {id: {type: 'string', minLength: 1}, name: {type: 'string', minLength: 1}},
            required: ['id'],
        });
        expect(schema && 'additionalProperties' in schema).toBe(false);
    });
});

describe('Fields — exactness and openness are per descriptor', () => {
    it('ArrayOf(Fields) localizes to [index, key]', () => {
        const list = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}));
        const r = Verify.check(list, 'items', [{id: 1}, {id: 2, debug: true}]);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.path).toEqual([1, 'debug']);
        expect(r.expected).toBe("no field 'debug' (exact object with fields id)");
        expect(r.rejectedBy?.constraint).toBe('fields');
        expect(r.rejectedBy && 'extra' in r.rejectedBy.params).toBe(false);
    });

    it('an open outer object does not open a nested Fields', () => {
        const outer = Fields({inner: Fields({id: NumberContracts.Integer()})}, {extra: 'allow'});
        expect(outer.predicate({inner: {id: 1}, other: 1})).toBe(true);
        const r = Verify.check(outer, 'o', {inner: {id: 1, debug: true}});
        expect(!r.ok && r.path).toEqual(['inner', 'debug']);
    });

    it('an exact outer object does not close a nested open Fields', () => {
        const outer = Fields({inner: Fields({id: NumberContracts.Integer()}, {extra: 'allow'})});
        expect(outer.predicate({inner: {id: 1, debug: true}})).toBe(true);
        const r = Verify.check(outer, 'o', {inner: {id: 1}, debug: true});
        expect(!r.ok && r.path).toEqual(['debug']);
    });

    it('Nullable(Fields) keeps the refusal', () => {
        const d = NullableContracts.Nullable(Fields({id: NumberContracts.Integer()}));
        expect(d.predicate(null)).toBe(true);
        expect(d.predicate({id: 1, debug: 1})).toBe(false);
    });
});

describe('Fields — exact refusals through contract() verdicts', () => {
    const Item = Fields({id: NumberContracts.Integer()});

    it('band "params": the caller sent the extra key', () => {
        const f = contract.checked({params: [ArrayContracts.ArrayOf(Item)]}, (_items: unknown) => 'ok');
        const v = sync(f([{id: 1, debug: true}]));
        expect(v.ok).toBe(false);
        if (v.ok || v.band === 'body') throw new Error('expected a contract verdict');
        expect(v.band).toBe('params');
        expect(v.index).toBe(0);
        expect(v.facts.blame).toBe('caller');
        // The undeclared key's name is caller data: redacted in the facts (DEC-121).
        expect(v.facts.path).toEqual([0, '[REDACTED]']);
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
        expect(v.facts.path).toEqual(['[REDACTED]']);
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
        const d = Fields(spec());
        const back = constraintFromJSON(JSON.parse(JSON.stringify(d)));
        expect(JSON.stringify(back)).toBe(EXACT_JSON);
        expect(back.predicate({id: 'a'})).toBe(true);
        expect(back.predicate({id: 'a', debug: 1})).toBe(false);
        expect(back.schema?.()).toEqual(d.schema?.());
    });

    it('an open descriptor round-trips and still accepts extras', () => {
        const d = Fields(spec(), {extra: 'allow'});
        const back = constraintFromJSON(JSON.parse(JSON.stringify(d)));
        expect(JSON.stringify(back)).toBe(JSON.stringify(d));
        expect(back.predicate({id: 'a', debug: 1})).toBe(true);
        expect(back.schema?.()).toEqual(d.schema?.());
    });

    it('stored JSON with no `extra` (a 0.3.0 default included) rehydrates as exact', () => {
        const back = constraintFromJSON(JSON.parse(EXACT_JSON));
        expect(back.predicate({id: 'a'})).toBe(true);
        expect(back.predicate({id: 'a', debug: 1})).toBe(false);
    });

    it('a stored extra: "reject" (the 0.3.0 exact spelling) is refused, naming the fix', () => {
        const stored = Fields(spec()).toJSON();
        expect(() => constraintFromJSON({...stored, params: {...stored.params, extra: 'reject'}})).toThrow(
            /0\.3\.0 spelling of an exact object.*remove it/,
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
    it('a default Fields emits additionalProperties:false; an open one does not', () => {
        expect(Fields(spec()).schema?.()).toEqual({
            type: 'object',
            properties: {id: {type: 'string', minLength: 1}, name: {type: 'string', minLength: 1}},
            required: ['id'],
            additionalProperties: false,
        });
        const nested = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}));
        expect(nested.schema?.()).toMatchObject({type: 'array', items: {additionalProperties: false}});
        const open = ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()}, {extra: 'allow'}));
        expect('additionalProperties' in (open.schema?.().items as object)).toBe(false);
    });

    it('a class field carries the keyword into the descriptive schema only when exact', () => {
        const ExactBody = CreateFieldDecorator(Fields({id: NumberContracts.Integer()}));
        const OpenBody = CreateFieldDecorator(Fields({id: NumberContracts.Integer()}, {extra: 'allow'}));
        class Holder {
            @ExactBody
            body: unknown = {id: 1};

            @OpenBody
            loose: unknown = {id: 1};
        }
        const schema = schemaForClass(Holder) as {properties: Record<string, Record<string, unknown>>};
        expect(schema.properties.body.additionalProperties).toBe(false);
        expect('additionalProperties' in schema.properties.loose).toBe(false);
    });

    it('the tool schema closes and tightens both modes, writing the keyword once', () => {
        const inner = Fields({tag: StringContracts.NotEmpty()}, {extra: 'allow'}); // closed prescriptively
        const schema = toolSchemaFrom({
            name: 'save',
            description: 'Save items.',
            params: {
                item: Fields({id: NumberContracts.Integer(), meta: inner}),
                list: ArrayContracts.ArrayOf(Fields({id: NumberContracts.Integer()})),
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

    it.each([
        ['exact', undefined],
        ['open', {extra: 'allow'} as const],
    ])('OpenAI strict accepts a %s Fields', (_label, options) => {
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
                        options,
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
    it('omitted and {extra: "reject"} have one normal form; {extra: "allow"} another', () => {
        const a = R.Satisfies(R.Arg(0), Fields(spec()));
        const b = R.Satisfies(R.Arg(0), Fields(spec(), {extra: 'reject'}));
        expect(sameNormalForm(a, b)).toBe(true);
        const c = R.Satisfies(R.Arg(0), Fields(spec(), {extra: 'allow'}));
        expect(sameNormalForm(a, c)).toBe(false);
        expect(normalise(a).predicate({args: [{id: 'a', debug: 1}]})).toBe(false);
        expect(normalise(c).predicate({args: [{id: 'a', debug: 1}]})).toBe(true);
    });
});
