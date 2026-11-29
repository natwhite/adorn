/**
 * `@Shape` — the closed-DTO compositional descriptor (DEC-055), and the recursive prescriptive
 * tightening in `toolSchemaForMethod`.
 *
 * `@Shape(FieldClass)` validates an object against `FieldClass`'s declared instance fields. Since DEC-116
 * it is an exact `Fields` descriptor, so its own `schema()` already carries `required` and
 * `additionalProperties:false`, and `toolSchemaForMethod` tightens nested objects recursively. These tests
 * pin the total predicate, the schema keywords, the empty-shape throw (MAJOR-3), and — the load-bearing
 * one — that the tool schema's `required` matches exactly what enforcement requires (no drift, DEC-006).
 * The exactness itself is pinned in `shape-exact.test.ts`.
 */

import {Shape, ArrayOf, Dictionary, Enforce, ObjectContracts, Contract, Verify, Name} from '../index';
import {toolSchemaForMethod, schemaForClass} from '../schema';

// A contracted field class, decorated BEFORE anything that `@Shape`s it (DEC-007 ordering).
class Point {
    @Enforce.greaterThanEqual(0) x!: number;
    @Enforce.greaterThanEqual(0) y!: number;
}

// A class with no contracted instance fields — the MAJOR-3 empty-shape case.
class Bare {}

describe('ObjectContracts.Shape — the descriptor (DEC-055)', () => {
    const shape = ObjectContracts.Shape(Point);

    it('accepts an object whose every field satisfies its constraints', () => {
        expect(shape.predicate({x: 1, y: 2})).toBe(true);
        expect(shape.predicate({x: 0, y: 0})).toBe(true);
    });

    it('requires every contracted field — a missing field is rejected (DEC-055/MAJOR-2)', () => {
        expect(shape.predicate({x: 1})).toBe(false); // y missing → total field predicate rejects undefined
        expect(shape.predicate({})).toBe(false);
    });

    it('rejects an invalid field value', () => {
        expect(shape.predicate({x: -1, y: 2})).toBe(false);
    });

    it('is total (BUG-4): rejects null, arrays, and non-objects', () => {
        expect(shape.predicate(null)).toBe(false);
        expect(shape.predicate(undefined)).toBe(false);
        expect(shape.predicate([1, 2])).toBe(false);
        expect(shape.predicate('x')).toBe(false);
    });

    it('projects what it enforces — required fields and additionalProperties:false (DEC-029, DEC-116)', () => {
        // A Shape is an exact `Fields`: it requires every non-optional field and refuses undeclared keys,
        // so both keywords reject nothing enforcement accepts.
        const s = shape.schema!();
        expect(s.type).toBe('object');
        expect(Object.keys(s.properties as object).sort()).toEqual(['x', 'y']);
        expect((s.required as string[]).slice().sort()).toEqual(['x', 'y']);
        expect(s.additionalProperties).toBe(false);
    });

    it('throws on a class with no contracted instance fields — no silent accept-any (MAJOR-3)', () => {
        expect(() => ObjectContracts.Shape(Bare)).toThrow(/no contracted instance fields/);
    });

    it('throws on a non-class', () => {
        expect(() => ObjectContracts.Shape(123 as never)).toThrow();
    });

    it('composes with Verify.check at an I/O boundary (DEC-053)', () => {
        expect(Verify.check(shape, 'point', {x: 1, y: 2}).ok).toBe(true);
        expect(Verify.check(shape, 'point', {x: 1}).ok).toBe(false);
    });
});

describe('@Shape — tool-schema tightening and schema/enforcement parity (DEC-055)', () => {
    @Contract()
    class Geo {
        move(@Name('to') @Shape(Point) to: {x: number; y: number}) {
            return to;
        }
    }

    it('tightens the nested object: required = every field, additionalProperties:false', () => {
        const schema = toolSchemaForMethod(Geo, 'move');
        const to = (schema.properties as Record<string, Record<string, unknown>>).to;
        expect(to.type).toBe('object');
        expect((to.required as string[]).slice().sort()).toEqual(['x', 'y']);
        expect(to.additionalProperties).toBe(false);
    });

    it('the tool schema `required` matches what enforcement requires (no drift, DEC-006)', () => {
        // Runtime rejects a missing field...
        expect(() => new Geo().move({x: 1} as never)).toThrow();
        // ...and the tool schema lists exactly that field as required.
        const schema = toolSchemaForMethod(Geo, 'move');
        const to = (schema.properties as Record<string, Record<string, unknown>>).to;
        expect(to.required).toContain('y');
    });

    it('schemaForClass describes the exact @Shape as enforced, no more (DEC-029, DEC-116)', () => {
        const classSchema = schemaForClass(Geo);
        const methods = classSchema.methods as Record<string, Record<string, unknown>>;
        const prefixItems = methods.move.prefixItems as Array<Record<string, unknown>>;
        const to = prefixItems[0];
        expect(to.type).toBe('object');
        expect((to.required as string[]).slice().sort()).toEqual(['x', 'y']);
        expect(to.additionalProperties).toBe(false);
        // Enforcement agrees with both keywords.
        expect(() => new Geo().move({x: 1, y: 2, z: 3} as never)).toThrow();
    });

    it('an open @Shape(Point, {extra: "allow"}) emits no additionalProperties descriptively', () => {
        @Contract()
        class OpenGeo {
            // adorn-allow: the open shape is the case under test
            move(@Name('to') @Shape(Point, {extra: 'allow'}) to: {x: number; y: number}) {
                return to;
            }
        }
        const methods = schemaForClass(OpenGeo).methods as Record<string, Record<string, unknown>>;
        const to = (methods.move.prefixItems as Array<Record<string, unknown>>)[0];
        expect('additionalProperties' in to).toBe(false);
        expect(new OpenGeo().move({x: 1, y: 2, z: 3} as never)).toEqual({x: 1, y: 2, z: 3});
        // The tool schema still closes it, prescriptively (DEC-055).
        const tool = (
            toolSchemaForMethod(OpenGeo, 'move').properties as Record<string, Record<string, unknown>>
        ).to;
        expect(tool.additionalProperties).toBe(false);
    });
});

describe('@Shape nests: the tightener descends arrays and dictionaries (DEC-055)', () => {
    @Contract()
    class Batch {
        points(@Name('list') @ArrayOf(ObjectContracts.Shape(Point)) list: Array<{x: number; y: number}>) {
            return list;
        }
        named(
            @Name('map')
            @Dictionary(ObjectContracts.Shape(Point))
            map: Record<string, {x: number; y: number}>,
        ) {
            return map;
        }
    }

    it('tightens a @Shape inside an @ArrayOf (items closed)', () => {
        const schema = toolSchemaForMethod(Batch, 'points');
        const list = (schema.properties as Record<string, Record<string, unknown>>).list;
        expect(list.type).toBe('array');
        const items = list.items as Record<string, unknown>;
        expect(items.type).toBe('object');
        expect(items.additionalProperties).toBe(false);
        expect((items.required as string[]).slice().sort()).toEqual(['x', 'y']);
    });

    it('tightens a @Shape inside a @Dictionary value, while the dictionary stays OPEN', () => {
        const schema = toolSchemaForMethod(Batch, 'named');
        const map = (schema.properties as Record<string, Record<string, unknown>>).map;
        expect(map.type).toBe('object');
        // The dictionary itself stays open (additionalProperties is a schema, not false)...
        expect(map.additionalProperties).not.toBe(false);
        const valueSchema = map.additionalProperties as Record<string, unknown>;
        // ...but its VALUE @Shape is tightened.
        expect(valueSchema.type).toBe('object');
        expect(valueSchema.additionalProperties).toBe(false);
        expect((valueSchema.required as string[]).slice().sort()).toEqual(['x', 'y']);
    });
});
