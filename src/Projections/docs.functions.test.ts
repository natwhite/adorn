/**
 * Documentation of `contract()` functions (Hence DEC-418): `documentFunction` reads a function, or its stored snapshot,
 * into the documentation model, and `renderFunctionsMarkdown` renders it. `documentContracts()` holds classes only, so
 * before this a `contract()` function reached no document (Hence GAP-381 (4)(a)).
 */

import {contract} from '../Functional/contract';
import {Defined} from '../Contracts/value';
import {GreaterThanEqual as AtLeast} from '../Contracts/number';
import {Arg, GreaterThanEqual, Result} from '../Contracts/relation';
import {defineConstraint} from '../Core/Descriptor';
import {contractSnapshot} from './contractDiff';
import {documentContracts} from './docs';
import {documentFunction, renderFunctionsMarkdown} from './functionDocs';

const total = contract(
    {
        params: [
            {descriptor: Defined(), name: 'items'},
            {descriptor: AtLeast(0), name: 'floor', optional: true},
        ],
        requires: [
            {
                predicate: (items: number[]) => Array.isArray(items),
                description: 'items is a list of numbers',
                id: 'list',
            },
        ],
        returns: AtLeast(0),
        ensures: [GreaterThanEqual(Result(), Arg(1))],
        effects: [],
    },
    function total(items: number[], floor = 0): number {
        return Math.max(
            floor,
            items.reduce((a, b) => a + b, 0),
        );
    },
);

const save = contract(
    {
        params: [Defined(), Defined()],
        effects: [{world: 'files', access: ['write'], scope: {paths: ['backup.json']}}],
    },
    function save(_bag: unknown, _rows: unknown): void {},
);

const unstated = contract({params: [Defined()]}, function unstated(x: unknown) {
    return x;
});

describe('documentFunction (Hence DEC-418)', () => {
    it('reads parameters, names, optional positions, clauses, returns and effects from the contract', () => {
        const doc = documentFunction('total', total);
        expect(doc.signature).toBe('total(items, floor)');
        expect(doc.parameters.map(p => [p.name, p.nameSource, p.constraints.map(c => c.constraint)])).toEqual(
            [
                ['items', 'declared', ['defined']],
                ['floor', 'declared', ['min']],
            ],
        );
        expect(doc.optional).toEqual([1]);
        expect(doc.closures).toEqual([
            {band: 'requires', id: 'list', description: 'items is a list of numbers'},
        ]);
        expect(doc.pre).toEqual([]);
        expect(doc.post.map(c => c.expectation)).toEqual([AtLeast(0).describe()]);
        expect(doc.ensures?.map(c => c.expectation)).toEqual([GreaterThanEqual(Result(), Arg(1)).describe()]);
        expect(doc.effects).toEqual([]);
        expect(doc.installed).toBe(true);
        expect(doc.unknownConstraints).toEqual([]);
    });

    it('documents a stored snapshot (parsed JSON) exactly as the function', () => {
        const stored = JSON.parse(JSON.stringify(contractSnapshot(total)));
        expect(documentFunction('total', stored)).toEqual(documentFunction('total', total));
    });

    it('keeps "no effects", "effects not stated" and declared effects apart', () => {
        const md = renderFunctionsMarkdown([
            documentFunction('total', total),
            documentFunction('save', save),
            documentFunction('unstated', unstated),
        ]);
        expect(md).toContain('### total(items, floor)');
        expect(md).toContain('**Effects:** none; it reaches no world.');
        expect(md).toContain('- files: write at paths backup.json');
        expect(md).toContain('_Effects not stated._');
        expect(md).toContain('**May be absent:** `floor` (1)');
        expect(md).toContain('- requires (`list`): items is a list of numbers');
        expect(md).toContain(`| \`return\` | \`min\` | ${AtLeast(0).describe()} |`);
    });

    it('says a constraint it cannot rehydrate is not described, and lists it', () => {
        const local = defineConstraint<{n: number}>({
            kind: 'number',
            constraint: 'docsFunctionsTestOnly',
            derive:
                ({n}) =>
                v =>
                    v === n,
            describe: ({n}) => `exactly ${n}`,
        });
        const stored = JSON.parse(
            JSON.stringify(
                contractSnapshot(
                    contract({params: [local({n: 3})]}, function three(n: number) {
                        return n;
                    }),
                ),
            ),
        );
        stored.params[0].stack[0].constraint = 'notDefinedAnywhere';
        const doc = documentFunction('three', stored);
        expect(doc.unknownConstraints).toEqual(['notDefinedAnywhere']);
        expect(doc.parameters[0].constraints[0].expectation).toMatch(/not described/);
    });

    it('refuses what is not a contract() function or snapshot, and an empty name', () => {
        expect(() => documentFunction('f', function f() {})).toThrow(/contract\(\)/);
        expect(() => documentFunction('', total)).toThrow(/name the function/);
    });

    it('leaves documentContracts (classes) as it was', () => {
        expect(documentContracts().some(c => c.name === 'total')).toBe(false);
        expect(renderFunctionsMarkdown([])).toContain('_No contracted functions were given._');
    });
});
