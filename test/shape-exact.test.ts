/**
 * DEC-116 — `@Shape(FieldClass)` is EXACT by default, with `{extra: 'allow'}` as the opt-out (mirroring DEC-114
 * for `Fields`). A `Shape` is now a `Fields` descriptor built from the class's declared fields: every instance
 * field carrying a field constraint, base classes' included; an `@Optional()` field may be absent. An
 * undecorated class field leaves no data, so it is not part of the shape, and a value carrying it is refused
 * until the field is declared (with a type, e.g. `@CreateFieldDecorator(Contracts.string.str())`).
 */

/* eslint-disable adorn/justify-opt-out, adorn/shape-fields-typed -- this file pins DEC-116: the opt-out and the refusal of an undecorated field are its subject */
import {
    ArrayContracts,
    Contract,
    Contracts,
    CreateFieldDecorator,
    Enforce,
    NumberContracts,
    ObjectContracts,
    Optional,
    Shape,
    StringContracts,
    Verify,
} from '../index';
import {fragmentImplies} from '../introspection';
import {schemaForClass, toolSchemaFrom} from '../schema';
import {sameNormalForm} from '../src/Contracts/normalise';
import {constraintFromJSON} from '../src/Core/Descriptor';

const {Fields} = ObjectContracts;

class Point {
    @Enforce.greaterThanEqual(0) x!: number;
    @Enforce.greaterThanEqual(0) y!: number;
}

describe('Shape — the default is exact', () => {
    const shape = ObjectContracts.Shape(Point);

    it('refuses an undeclared key with a localized path, expected and rejectedBy', () => {
        expect(shape.predicate({x: 1, y: 2})).toBe(true);
        const r = Verify.check(shape, 'point', {x: 1, y: 2, z: 3});
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.constraint).toBe('fields');
        expect(r.path).toEqual(['z']);
        expect(r.expected).toBe("no field 'z' (exact object with fields x, y)");
        expect(r.rejectedBy).toEqual(shape.toJSON());
    });

    it('checks declared fields first: a bad declared field is reported, not the extra key', () => {
        const r = Verify.check(shape, 'point', {z: 3, x: -1, y: 2});
        expect(!r.ok && r.path).toEqual(['x']);
    });

    it('describes itself as exact', () => {
        expect(shape.describe()).toBe('an exact object with fields x, y');
    });

    it('is stored as the same data as the equivalent Fields literal (one form per meaning)', () => {
        const literal = Fields({
            x: NumberContracts.GreaterThanEqual(0),
            y: NumberContracts.GreaterThanEqual(0),
        });
        expect(JSON.stringify(shape)).toBe(JSON.stringify(literal));
        expect(shape.toJSON().constraint).toBe('fields');
        expect('extra' in shape.toJSON().params).toBe(false);
        expect(sameNormalForm(shape, literal)).toBe(true);
        expect(JSON.stringify(ObjectContracts.Shape(Point, {}))).toBe(JSON.stringify(shape));
        expect(JSON.stringify(ObjectContracts.Shape(Point, {extra: 'reject'}))).toBe(JSON.stringify(shape));
    });

    it('round-trips through JSON and stays exact', () => {
        const back = constraintFromJSON(JSON.parse(JSON.stringify(shape)));
        expect(back.predicate({x: 1, y: 2})).toBe(true);
        expect(back.predicate({x: 1, y: 2, z: 3})).toBe(false);
    });

    it("refuses a stored 0.3.0 'shape' descriptor, naming the fix", () => {
        const legacy = {
            kind: 'generic' as const,
            constraint: 'shape',
            params: {fields: {x: [NumberContracts.GreaterThanEqual(0).toJSON()]}},
        };
        expect(() => constraintFromJSON(legacy)).toThrow(/retired constraint identity.*'fields' descriptor/);
    });

    it('rejects an unknown or malformed extra option', () => {
        expect(() => ObjectContracts.Shape(Point, {extra: 'strict' as never})).toThrow(
            /Shape: unknown extra mode "strict"/,
        );
        expect(() => ObjectContracts.Shape(Point, null as never)).toThrow(/Shape: options must be an object/);
    });

    it('the decorator form refuses an extra key at the call boundary', () => {
        @Contract()
        class Geo {
            move(@Shape(Point) to: {x: number; y: number}) {
                return to;
            }
        }
        expect(new Geo().move({x: 1, y: 2})).toEqual({x: 1, y: 2});
        expect(() => new Geo().move({x: 1, y: 2, z: 3} as never)).toThrow();
    });
});

describe('Shape — {extra: "allow"} opts out', () => {
    const open = ObjectContracts.Shape(Point, {extra: 'allow'});

    it('accepts extra keys and still requires and validates declared ones', () => {
        expect(open.predicate({x: 1, y: 2, z: 3})).toBe(true);
        expect(open.predicate({x: 1, z: 3})).toBe(false);
        expect(open.predicate({x: -1, y: 2})).toBe(false);
        expect(open.describe()).toBe('an object with fields x, y');
    });

    it("is stored as extra: 'allow', the same data as an open Fields literal", () => {
        expect(open.toJSON().params.extra).toBe('allow');
        const literal = Fields(
            {x: NumberContracts.GreaterThanEqual(0), y: NumberContracts.GreaterThanEqual(0)},
            {extra: 'allow'},
        );
        expect(JSON.stringify(open)).toBe(JSON.stringify(literal));
        expect(sameNormalForm(open, ObjectContracts.Shape(Point))).toBe(false);
    });

    it('emits no additionalProperties descriptively; the tool schema closes it prescriptively', () => {
        expect('additionalProperties' in open.schema!()).toBe(false);
        const tool = toolSchemaFrom({params: {at: open}});
        const at = (tool.properties as Record<string, Record<string, unknown>>).at;
        expect(at.additionalProperties).toBe(false);
    });
});

describe('Shape — the key set is the declared fields', () => {
    it('an undecorated class field is not part of the shape, so a value carrying it is refused', () => {
        class Event {
            @Enforce.notEmpty() id!: string;
            createdAt!: string; // no decorator: no data, so the shape cannot see it
        }
        const r = Verify.check(ObjectContracts.Shape(Event), 'event', {id: 'a', createdAt: '2026-01-01'});
        expect(!r.ok && r.path).toEqual(['createdAt']);
    });

    it('declaring the field with a bare type puts it in the shape', () => {
        class Event {
            @Enforce.notEmpty() id!: string;
            @CreateFieldDecorator(Contracts.string.str()) createdAt!: string;
        }
        const shape = ObjectContracts.Shape(Event);
        expect(shape.predicate({id: 'a', createdAt: '2026-01-01'})).toBe(true);
        expect(shape.predicate({id: 'a', createdAt: 1})).toBe(false);
        expect(shape.predicate({id: 'a'})).toBe(false); // declared and not optional, so required
    });

    it('a symbol-keyed field is an authoring error', () => {
        const key = Symbol('tag');
        class Tagged {
            @Enforce.notEmpty() id!: string;
            @Enforce.notEmpty() [key]!: string;
        }
        expect(() => ObjectContracts.Shape(Tagged)).toThrow(/symbol-keyed/);
    });
});

describe('Shape — @Optional() fields (DEC-116)', () => {
    class Profile {
        @Enforce.notEmpty() id!: string;
        @Optional() @CreateFieldDecorator(StringContracts.Str()) nickname?: string;
    }

    it('may be absent or undefined, is validated when present, and is never an extra key', () => {
        const shape = ObjectContracts.Shape(Profile);
        expect(shape.predicate({id: 'a'})).toBe(true);
        expect(shape.predicate({id: 'a', nickname: undefined})).toBe(true);
        expect(shape.predicate({id: 'a', nickname: 'b'})).toBe(true);
        expect(shape.predicate({id: 'a', nickname: 1})).toBe(false);
        expect(shape.predicate({nickname: 'b'})).toBe(false);
        expect(shape.describe()).toBe('an exact object with fields id, nickname?');
    });

    it('is dropped from the schema `required`, matching enforcement', () => {
        const s = ObjectContracts.Shape(Profile).schema!();
        expect(s.required).toEqual(['id']);
        expect(Object.keys(s.properties as object)).toEqual(['id', 'nickname']);
        expect(s.additionalProperties).toBe(false);
    });

    it('is satisfied by undefined at the field accessor, which still checks a present value', () => {
        const p = new Profile();
        expect(() => {
            p.nickname = undefined;
        }).not.toThrow();
        expect(() => {
            (p as {nickname: unknown}).nickname = 1;
        }).toThrow();
        // A required field still refuses undefined.
        expect(() => {
            (p as {id: unknown}).id = undefined;
        }).toThrow();
    });

    it('an @Optional() field with no type is an authoring error', () => {
        class Untyped {
            @Enforce.notEmpty() id!: string;
            @Optional() note?: string;
        }
        expect(() => ObjectContracts.Shape(Untyped)).toThrow(
            /Untyped\.note is marked @Optional\(\) but declares no type/,
        );
    });

    it('is required-wins: a subclass cannot make a constrained base field optional', () => {
        class Base {
            @Enforce.notEmpty() name!: string;
        }
        class Sub extends Base {
            @Optional() name!: string;
        }
        expect(ObjectContracts.Shape(Sub).predicate({})).toBe(false);
        expect(() => {
            (new Sub() as {name: unknown}).name = undefined;
        }).toThrow();
    });
});

describe('Shape — inheritance and nesting', () => {
    class Base {
        @Enforce.notEmpty() id!: string;
    }
    class Sub extends Base {
        @Enforce.greaterThanEqual(0) count!: number;
    }

    it('a subclass shape is the base fields plus its own; the base shape refuses the subclass key', () => {
        expect(ObjectContracts.Shape(Sub).predicate({id: 'a', count: 1})).toBe(true);
        expect(ObjectContracts.Shape(Sub).predicate({count: 1})).toBe(false);
        const r = Verify.check(ObjectContracts.Shape(Base), 'base', {id: 'a', count: 1});
        expect(!r.ok && r.path).toEqual(['count']);
    });

    it('a nested shape is exact on its own: the path reaches the inner extra key', () => {
        class Line {
            @Enforce.shape(Point) from!: Point;
            @Enforce.shape(Point, {extra: 'allow'}) to!: Point;
        }
        const line = ObjectContracts.Shape(Line);
        const r = Verify.check(line, 'line', {from: {x: 0, y: 0, z: 1}, to: {x: 1, y: 1}});
        expect(!r.ok && r.path).toEqual(['from', 'z']);
        // The inner open shape lets its extra key pass; the outer exact one does not open it or vice versa.
        expect(line.predicate({from: {x: 0, y: 0}, to: {x: 1, y: 1, z: 1}})).toBe(true);
        expect(line.predicate({from: {x: 0, y: 0}, to: {x: 1, y: 1}, extra: 1})).toBe(false);
    });

    it('ArrayOf(Shape) localizes an extra key to the element', () => {
        const list = ArrayContracts.ArrayOf(ObjectContracts.Shape(Point));
        const r = Verify.check(list, 'points', [
            {x: 0, y: 0},
            {x: 1, y: 1, z: 2},
        ]);
        expect(!r.ok && r.path).toEqual([1, 'z']);
    });

    it('schemaForClass carries the exact keyword for a Shape field', () => {
        class Holder {
            @Enforce.shape(Point) at!: Point;
        }
        const fields = schemaForClass(Holder).properties as Record<string, Record<string, unknown>>;
        expect(fields.at.additionalProperties).toBe(false);
        expect((fields.at.required as string[]).slice().sort()).toEqual(['x', 'y']);
    });
});

describe('Shape — implication reads it as an object (DEC-112)', () => {
    it('an exact shape implies an open shape over the same fields, not the reverse', () => {
        const exact = ObjectContracts.Shape(Point);
        const open = ObjectContracts.Shape(Point, {extra: 'allow'});
        expect(fragmentImplies(exact, open).verdict).toBe('implies');
        const back = fragmentImplies(open, exact);
        expect(back.verdict).toBe('does-not-imply');
    });
});
