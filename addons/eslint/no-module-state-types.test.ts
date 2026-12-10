/**
 * `no-module-state` reads the receiver (DEC-185; Hence ADORN-RESIDUE, GAP-550 (4)), typed and untyped:
 * - its false positive: a module binding whose own method is named `set` or `push` and changes nothing was reported as
 *   a collection changed in place; now the binding's type (typed) or its `const` initializer (untyped) says the method
 *   is its own;
 * - its alias false negative: a module collection handed on from inside a function (`const m = cache; m.set(...)`,
 *   `f(cache)` where `f` changes it) was not reported; now handing it on is.
 * Each `invalid` case passes on `5f3b31c` (nothing reported, or a false positive the `valid` cases show), so the suite
 * fails there.
 */

import {RuleTester} from '@typescript-eslint/rule-tester';
import {ruleTester} from './tester';
import {noModuleState} from './rules/no-module-state';

const HEADER =
    "import {Contracts, contract} from '../../../index';\n" +
    "import type {Capabilities} from '../../../index';\n" +
    'export const step = contract({params: [Contracts.defined()], effects: []}, (caps: Capabilities) => caps);\n';
const inScope = (body: string) => ({code: HEADER + body, filename: 'file.ts'});

/** The same rule with typescript-eslint's parser and no program: what a gate that reads no types runs. */
const untypedTester = new RuleTester();

const cases = {
    valid: [
        // The false positive (GAP-550 (4)): the binding's own `set` and `push`, which read no `this`.
        inScope(
            'const box = {set: (x: number): number => x * 2, push(x: number): number { return x + 1; }};\n' +
                'export const f = (x: number) => box.set(x) + box.push(x);\n',
        ),
        // A frozen table handed to a helper, a copy handed on, a member read, iteration, a reading built-in.
        inScope(
            'const DAYS = Object.freeze([31, 28, 31]);\nconst ROWS = [1, 2, 3];\nconst sum = (xs: readonly number[]) => xs.length;\n' +
                'export const f = () => { let n = sum(DAYS) + sum([...ROWS]) + ROWS[0] + JSON.stringify(ROWS).length + new Set(ROWS).size;\n' +
                '    for (const r of ROWS) n += r;\n    return n; };\n',
        ),
        // At the top level a value is not handed on from a call: no-module-state judges functions.
        inScope('const ROWS = [1];\nexport const ALIAS = ROWS;\n'),
        // A collection local to the call, handed on: not module state.
        inScope(
            'const keep = (m: Map<string, number>) => m.set("a", 1);\nexport const f = () => { const m = new Map<string, number>(); keep(m); return m; };\n',
        ),
    ],
    invalid: [
        // The alias false negative (GAP-550 (4)): a module collection changed through a name the rule did not follow.
        {
            ...inScope(
                'const cache = new Map<string, number>();\nexport const f = (k: string) => { const m = cache; m.set(k, 1); };\n',
            ),
            errors: [{messageId: 'moduleAlias' as const, data: {name: 'cache'}}],
        },
        // ... and through a helper that changes its argument.
        {
            ...inScope(
                'const seen: number[] = [];\nconst add = (xs: number[], x: number) => xs.push(x);\nexport function g(x: number) { add(seen, x); return seen; }\n',
            ),
            errors: [
                {messageId: 'moduleAlias' as const, data: {name: 'seen'}},
                {messageId: 'moduleAlias' as const, data: {name: 'seen'}},
            ],
        },
        // An object literal handed on (shorthand) and an object's own method that reads `this` (it changes the binding).
        {
            ...inScope(
                'const state = {n: 0, set(x: number) { this.n = x; return this.n; }};\n' +
                    'export const h = (x: number) => { state.set(x); return {state}; };\n',
            ),
            errors: [
                {messageId: 'moduleMutation' as const, data: {method: 'set', name: 'state'}},
                {messageId: 'moduleAlias' as const, data: {name: 'state'}},
            ],
        },
        // Control: a real collection's `set` is still reported.
        {
            ...inScope(
                'const relay = new Map<string, number>();\nexport const r = (k: string) => { relay.set(k, 1); };\n',
            ),
            errors: [{messageId: 'moduleMutation' as const, data: {method: 'set', name: 'relay'}}],
        },
    ],
};

ruleTester.run('no-module-state reads the receiver, typed (DEC-185)', noModuleState, cases);
untypedTester.run('no-module-state reads the receiver, untyped (DEC-185)', noModuleState, cases);

// Typed only: a binding whose type TypeScript states, where the initializer says nothing.
ruleTester.run('no-module-state reads a stated type (DEC-185)', noModuleState, {
    valid: [
        // The class's own `set`, declared in this file, reads no `this`: the checker reads the instance's type, where
        // the initializer (`new Box()`) says nothing.
        inScope(
            'class Box { set(x: number): number { return x; } }\nconst box = new Box();\nexport const f = (x: number) => box.set(x);\n',
        ),
    ],
    invalid: [
        // A stated Map type behind a factory: a collection, changed in place and handed on.
        {
            ...inScope(
                'const make = (): Map<string, number> => new Map();\nconst table: Map<string, number> = make();\n' +
                    'const keep = (m: Map<string, number>) => m;\nexport const f = (k: string) => { table.set(k, 1); keep(table); };\n',
            ),
            errors: [
                {messageId: 'moduleMutation' as const, data: {method: 'set', name: 'table'}},
                {messageId: 'moduleAlias' as const, data: {name: 'table'}},
            ],
        },
    ],
});
