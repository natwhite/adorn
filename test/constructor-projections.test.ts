/**
 * The constructor in the projections (DEC-130): `contractSnapshot(Class, 'constructor')` and `contractDiff` (adding a
 * required constructor parameter is breaking), the `constructor` annotation of `schemaForClass`,
 * `toolSchemaForMethod(Class, 'constructor')`, and the constructor entry of the documents.
 */

import {
    Between,
    Contract,
    Describe,
    Enforce,
    Name,
    NotEmpty,
    Optional,
    RelationContracts as R,
    Requires,
    StringMinLength,
} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';
import {documentClass, renderMarkdown, schemaForClass, toolSchemaForMethod} from '../schema';

@Contract()
class AccountV1 {
    @Enforce.greaterThanEqual(0) balance: number;
    constructor(
        @Name('opening') @Between(0, 1000) opening: number,
        @Name('owner') @StringMinLength(3) owner: string,
    ) {
        this.balance = opening;
        void owner;
    }
}

@Contract()
class AccountV2 {
    @Enforce.greaterThanEqual(0) balance: number;
    constructor(
        @Name('opening') @Between(0, 1000) opening: number,
        @Name('owner') @StringMinLength(3) owner: string,
        @Name('currency') @StringMinLength(1) currency: string,
    ) {
        this.balance = opening;
        void owner;
        void currency;
    }
}

@Contract()
class AccountV3 {
    @Enforce.greaterThanEqual(0) balance: number;
    constructor(
        @Name('opening') @Between(0, 1000) opening: number,
        @Name('owner') @StringMinLength(3) owner: string,
        @Name('note') @Optional() @StringMinLength(1) note?: string,
    ) {
        this.balance = opening;
        void owner;
        void note;
    }
}

describe('the constructor snapshot and diff (DEC-130)', () => {
    it('snapshots the constructor contract as installed', () => {
        const snapshot = contractSnapshot(AccountV1, 'constructor');
        expect(snapshot.arity).toBe(2);
        expect(snapshot.extraArgs).toBe('refuse');
        expect(snapshot.params.map(p => p && p.name)).toEqual(['opening', 'owner']);
        expect(snapshot.params[0]!.stack[0].constraint).toBe('between');
        expect(snapshot.trust).toEqual({input: 'guard', output: 'assert'});
    });

    it('a new required constructor parameter is breaking, with a witness', () => {
        const diff = contractDiff(
            contractSnapshot(AccountV1, 'constructor'),
            contractSnapshot(AccountV2, 'constructor'),
        );
        expect(diff.verdict).toBe('breaking');
        const position = diff.positions.find(p => p.position === 'params[2]');
        expect(position?.verdict).toBe('breaking');
    });

    it('a new optional constructor parameter is compatible', () => {
        const diff = contractDiff(
            contractSnapshot(AccountV1, 'constructor'),
            contractSnapshot(AccountV3, 'constructor'),
        );
        expect(diff.verdict).toBe('compatible');
    });

    it("refuses (Class.prototype, 'constructor'), naming the class form (DEC-137)", () => {
        expect(() => contractSnapshot(AccountV1.prototype, 'constructor')).toThrow(
            'contractSnapshot: the constructor contract is read from the class, not its prototype: ' +
                "contractSnapshot(AccountV1, 'constructor') (DEC-130).",
        );
        expect(() => contractSnapshot({}, 'constructor')).toThrow(/read from the class, not its prototype/);
    });

    it('round-trips a stored constructor snapshot', () => {
        const stored = JSON.parse(JSON.stringify(contractSnapshot(AccountV1, 'constructor')));
        expect(contractDiff(stored, contractSnapshot(AccountV2, 'constructor')).verdict).toBe('breaking');
        expect(contractDiff(stored, contractSnapshot(AccountV1, 'constructor')).verdict).toBe('compatible');
    });

    it('an uncontracted constructor checks nothing', () => {
        @Contract()
        class Plain {
            run(@NotEmpty() a: string): string {
                return a;
            }
        }
        const snapshot = contractSnapshot(Plain, 'constructor');
        expect(snapshot.extraArgs).toBe('unknown');
        expect(snapshot.params).toEqual([]);
    });

    it('a construction @Requires is in the snapshot', () => {
        @Contract()
        @Requires(R.LessThan(R.Arg(0), R.Arg(1)))
        class Range {
            constructor(
                @Between(0, 10) readonly lo: number,
                @Between(0, 10) readonly hi: number,
            ) {}
        }
        expect(contractSnapshot(Range, 'constructor').requires).toHaveLength(1);
    });
});

describe('the constructor in schemas and documents (DEC-130)', () => {
    it('schemaForClass carries the constructor argument tuple as an annotation', () => {
        const schema = schemaForClass(AccountV1) as Record<string, unknown>;
        expect(schema['constructor']).toEqual({
            title: 'AccountV1.constructor',
            type: 'array',
            prefixItems: [
                {type: 'number', minimum: 0, maximum: 1000},
                {type: 'string', minLength: 3},
            ],
        });
        expect(schema.properties).toEqual({balance: {type: 'number', minimum: 0}});
    });

    it('toolSchemaForMethod(Class, "constructor") is a create tool', () => {
        const tool = toolSchemaForMethod(AccountV3, 'constructor');
        expect(tool.title).toBe('AccountV3.constructor');
        expect(Object.keys(tool.properties ?? {}).sort()).toEqual(['note', 'opening', 'owner']);
        expect(tool.required).toEqual(['opening', 'owner']);
        expect(tool.additionalProperties).toBe(false);
    });

    it('the tool schema refuses an undeclared constructor parameter name (DEC-124)', () => {
        @Contract()
        class Unnamed {
            constructor(@Describe('who') @NotEmpty() readonly who: string) {}
        }
        expect(() => toolSchemaForMethod(Unnamed, 'constructor')).toThrow(/no declared name: 0 \('who'\)/);
    });

    it('documents the constructor above the methods', () => {
        const doc = documentClass(AccountV3);
        expect(doc.construction?.signature).toBe('new AccountV3(opening, owner, note)');
        expect(doc.construction?.parameters.map(p => p.nameSource)).toEqual([
            'declared',
            'declared',
            'declared',
        ]);
        const markdown = renderMarkdown([doc]);
        expect(markdown).toMatch(/### new AccountV3\(opening, owner, note\)\n/);
        expect(markdown).not.toMatch(/new AccountV3[^\n]*_\(static\)_/);
    });
});
