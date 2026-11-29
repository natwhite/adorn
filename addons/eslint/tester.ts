/**
 * Shared typed RuleTester for the `adorn/eslint` rule tests (not a test file). Each case is linted as
 * `fixtures/file.ts` inside the `fixtures/tsconfig.json` program, and imports adorn from the repository root through
 * {@link HEADER}, so the rules see adorn's real declarations.
 */

import * as path from 'path';
import {RuleTester} from '@typescript-eslint/rule-tester';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

export const FIXTURES = path.join(__dirname, 'fixtures');
export const FILE = path.join(FIXTURES, 'file.ts');

export const ruleTester = new RuleTester({
    languageOptions: {
        parserOptions: {project: './tsconfig.json', tsconfigRootDir: FIXTURES},
    },
});

/** Every adorn name the cases use, imported from the repository root (so the rules resolve them to adorn). */
export const HEADER =
    'import {Contract, Validate, Requires, Ensures, Returns, EnabledWhen, Optional, Default, Sensitive, Describe, ' +
    'Telemetry, Observe, Defined, GreaterThan, NotEmpty, Shape, Enforce, CreateFieldDecorator, contract, ' +
    'disableGuardEnforcement, NumberContracts as N, StringContracts as S, RelationContracts as R, ' +
    "ObjectContracts as O, ValueContracts as V} from '../../../index';\n" +
    'void [Contract, Validate, Requires, Ensures, Returns, EnabledWhen, Optional, Default, Sensitive, Describe, ' +
    'Telemetry, Observe, Defined, GreaterThan, NotEmpty, Shape, Enforce, CreateFieldDecorator, contract, ' +
    'disableGuardEnforcement, N, S, R, O, V];\n';

/** A case's code with the import header, linted as the fixture file. */
// The RuleTester resolves the file name against `tsconfigRootDir`, so it is given relative.
export const code = (body: string): {code: string; filename: string} => ({
    code: HEADER + body,
    filename: 'file.ts',
});
