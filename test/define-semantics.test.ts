/**
 * Field contracts under `useDefineForClassFields` (DEC-129): a fixture compiled in-process by the TypeScript in
 * `node_modules` with `target: ES2022` and `useDefineForClassFields: true` (TypeScript's default from ES2022), so
 * each field declaration is a native class field: `[[DefineOwnProperty]]` on the new instance, which shadows
 * adorn's prototype accessor. `@Contract()`'s construction wrapper puts the accessor back at the end of
 * construction, checking the value; a class no wrapper covers is reported (`ADN0509`).
 */

import * as ts from 'typescript';
import * as adorn from '../index';
import {flushContractDiagnostics, setContractDiagnosticsEnabled, setContractDiagnosticsSink} from '../index';
import type {AdornDiagnostic} from '../index';

const FIXTURE = `
import {Contract, Enforce, GreaterThanEqual, Optional} from 'adorn';

@Contract()
export class Wrapped {
    @Enforce.greaterThanEqual(0) balance: number;
    @Optional() @Enforce.minLength(1) note?: string;
    constructor(opening: number) {
        this.balance = opening;
    }
}

@Contract()
export class Initialised {
    @Enforce.greaterThanEqual(0) count = -1;
}

@Contract()
export class Checked {
    @Enforce.greaterThanEqual(0) balance: number;
    constructor(@GreaterThanEqual(0) opening: number) {
        this.balance = opening;
    }
}

export class Bare {
    @Enforce.greaterThanEqual(0) balance = 0;
}
`;

type Ctor = new (...args: unknown[]) => Record<string, unknown>;

function load(useDefineForClassFields: boolean): Record<string, Ctor> {
    const {outputText} = ts.transpileModule(FIXTURE, {
        compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.CommonJS,
            experimentalDecorators: true,
            useDefineForClassFields,
        },
    });
    const module = {exports: {} as Record<string, Ctor>};
    const requireShim = (id: string) => {
        if (id !== 'adorn') throw new Error(`fixture required ${id}`);
        return adorn;
    };
    new Function('require', 'module', 'exports', outputText)(requireShim, module, module.exports);
    return module.exports;
}

describe('field contracts under useDefineForClassFields (DEC-129)', () => {
    let diagnostics: AdornDiagnostic[] = [];
    let fixture: Record<string, Ctor>;

    beforeAll(() => {
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink((_message, diagnostic) => diagnostics.push(diagnostic));
        fixture = load(true);
    });
    afterAll(() => {
        setContractDiagnosticsSink(null);
        setContractDiagnosticsEnabled(true);
    });

    it('compiles each field as a native class field (the premise)', () => {
        const {outputText} = ts.transpileModule(FIXTURE, {
            compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                experimentalDecorators: true,
                useDefineForClassFields: true,
            },
        });
        expect(outputText).toMatch(/^\s*balance;$/m);
        // Without the wrapper, the instance's own data property shadows adorn's accessor.
        const bare = new fixture.Bare();
        expect('value' in Object.getOwnPropertyDescriptor(bare, 'balance')!).toBe(true);
    });

    it('a wrapped class puts the accessor back, so later writes are checked', () => {
        const w = new fixture.Wrapped(5);
        const own = Object.getOwnPropertyDescriptor(w, 'balance')!;
        expect(typeof own.get).toBe('function');
        expect(() => {
            w.balance = -5;
        }).toThrow(/Wrapped\.balance expected a number greater than or equal to 0/);
        expect(w.balance).toBe(5);
        expect(JSON.parse(JSON.stringify(w))).toEqual({balance: 5});
    });

    it('a value the constructor stored in the shadowing field is checked at the end of construction', () => {
        expect(() => new fixture.Wrapped(-1)).toThrow(
            /Wrapped\.balance expected a number greater than or equal to 0/,
        );
        expect(() => new fixture.Initialised()).toThrow(
            /Initialised\.count expected a number greater than or equal/,
        );
    });

    it('the constructor contract and the invariant run as under set semantics', () => {
        expect(() => new fixture.Checked(-1)).toThrow(/Checked\.constructor\(opening\) parameter 'opening'/);
        expect(new fixture.Checked(2).balance).toBe(2);
    });

    it('reports a class no construction wrapper covers (ADN0509)', () => {
        flushContractDiagnostics();
        const codes = diagnostics.filter(d => d.code === 'ADN0509');
        expect(codes).toHaveLength(1);
        expect(codes[0].message).toMatch(
            /\[adorn\] Bare: field 'balance' is a class field defined with \[\[Define\]\]/,
        );
        // Still bypassed: the diagnostic says so, it does not fix it.
        const bare = new fixture.Bare();
        bare.balance = -1;
        expect(bare.balance).toBe(-1);
    });

    it('under set semantics nothing is reported', async () => {
        diagnostics = [];
        load(false);
        await Promise.resolve();
        expect(diagnostics.filter(d => d.code === 'ADN0509')).toEqual([]);
    });
});
