/**
 * Jest configuration for adorn.
 *
 * Test framework is ts-jest, NOT Vitest — see DEC-004. Vitest transforms via
 * esbuild, and esbuild permanently ignores `emitDecoratorMetadata`, which this
 * library's legacy parameter decorators depend on. ts-jest runs the real
 * TypeScript compiler, so `experimentalDecorators` + `emitDecoratorMetadata`
 * behave exactly as they do in `npm run build`.
 */
module.exports = {
    testEnvironment: 'node',

    // Convention: test files are `*.test.ts`, under `test/`.
    // The glob is location-agnostic so colocated `src/**/*.test.ts` also works.
    testMatch: ['**/*.test.ts'],

    // `test/fixtures/` holds decorated classes that must be `require`d at a
    // controlled moment (not import-hoisted); they are not test files.
    // `.claude/` holds local agent worktrees (whole checkouts of this repo); their tests are not ours to run.
    // Anchored to <rootDir>: a worktree itself lives under `.claude/worktrees/`, so an unanchored pattern
    // would ignore every test when jest runs inside one.
    testPathIgnorePatterns: ['/node_modules/', '/dist/', '/test/fixtures/', '<rootDir>/\\.claude/'],

    setupFiles: ['<rootDir>/test/jest.setup.ts'],

    transform: {
        '^.+\\.tsx?$': [
            'ts-jest',
            {
                tsconfig: 'tsconfig.test.json',
            },
        ],
    },

    clearMocks: true,
};
