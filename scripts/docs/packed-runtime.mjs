// Runtime probes over the PACKED artifact (DEC-100), run by check-docs.mjs in each consumer fixture.
//
// The import check proves every documented symbol resolves; these prove the entry points WORK TOGETHER once
// loaded, under both the `import` and the `require` condition. Each probe is a separate Node process that
// loads a combination of entry points, runs real calls, and exits non-zero with the list of what differed.
// The combinations are the ones a split build can break: a subpath that rehydrates the vocabulary
// (`normalise` from `adorn/introspection`) beside the root that defined it, the same subpath loaded alone,
// and `numericBoundOf` from `adorn/observe` reading facts the root produced. One more walks the packed ESM
// import graph, so the shared chunks never pull an add-on's optional peer into a core entry (DEC-096).
//
// The probe bodies are ordinary functions serialised with `toString()` into the fixture, so they must stay
// self-contained (no closure over this module) and plain JavaScript.

// A time comparison, a Satisfies over a string format, and a Fields/ArrayOf composite, as serialised JSON.
const TIME = {
    kind: 'generic',
    constraint: 'relation.time',
    params: {type: 'date', op: 'lt', left: {ref: ['args', 0]}, right: {ref: ['args', 1]}},
};
const SAT_UUID = {
    kind: 'generic',
    constraint: 'relation.satisfies',
    params: {operand: {ref: ['args', 0]}, descriptor: {kind: 'string', constraint: 'uuid', params: {}}},
};
const SAT_COMPOSITE = {
    kind: 'generic',
    constraint: 'relation.satisfies',
    params: {
        operand: {ref: ['args', 0]},
        descriptor: {
            kind: 'generic',
            constraint: 'fields',
            params: {
                fields: {
                    items: {
                        stack: [
                            {
                                kind: 'generic',
                                constraint: 'arrayOf',
                                params: {
                                    item: {kind: 'number', constraint: 'between', params: {min: 0, max: 10}},
                                },
                            },
                        ],
                    },
                },
            },
        },
    },
};

// Two stored contract snapshots (DEC-113): the return's `total` loses its lower bound between them.
const RETURNS_V1 = {
    kind: 'generic',
    constraint: 'fields',
    params: {
        fields: {
            id: {stack: [{kind: 'string', constraint: 'uuid', params: {}}]},
            total: {stack: [{kind: 'number', constraint: 'min', params: {min: 0}}]},
        },
    },
};
const SNAP_V1 = {
    format: 'adorn.contract/1',
    arity: 1,
    extraArgs: 'refuse',
    params: [{stack: [{kind: 'number', constraint: 'between', params: {min: 0, max: 10}}]}],
    requires: [],
    returns: [RETURNS_V1],
    ensures: [],
};
const SNAP_V2 = {
    format: 'adorn.contract/1',
    arity: 1,
    extraArgs: 'refuse',
    params: [{stack: [{kind: 'number', constraint: 'finite', params: {}}]}],
    requires: [],
    returns: [
        {
            ...RETURNS_V1,
            params: {
                fields: {
                    ...RETURNS_V1.params.fields,
                    total: {stack: [{kind: 'number', constraint: 'finite', params: {}}]},
                },
            },
        },
    ],
    ensures: [],
};
/* eslint-disable no-undef -- the bodies run in the fixture, where `expect` is defined by the wrapper */

// root + adorn/introspection: normalise clauses the root built, and their JSON, and the result still checks.
// The consumer-defined identity is registered through the ROOT's `defineConstraint`, so it rehydrates through
// the subpath only if both entry points share one definition table (one loaded copy of the core).
function withIntrospection(root, intro) {
    const {RelationContracts: R, TimeContracts: T, StringContracts: S, NumberContracts: N} = root;
    const {ObjectContracts: O, ArrayContracts: A} = root;
    const even = root.defineConstraint({
        kind: 'number',
        constraint: 'probe.even',
        derive: () => value => typeof value === 'number' && value % 2 === 0,
        describe: () => 'an even number',
    });
    const clauses = {
        'Satisfies(consumer-defined)': [R.Satisfies(R.Arg(0), even({})), {args: [3]}, false],
        'relation.time': [T.LessThan('date', R.Arg(0), R.Arg(1)), {args: ['2026-01-01', '2026-01-02']}, true],
        'Satisfies(uuid)': [R.Satisfies(R.Arg(0), S.Uuid()), {args: ['not-a-uuid']}, false],
        'Satisfies(Fields/ArrayOf)': [
            R.Satisfies(R.Arg(0), O.Fields({items: A.ArrayOf(N.Between(0, 10))})),
            {args: [{items: [1, 20]}]},
            false,
        ],
    };
    for (const [label, [clause, bindings, holds]] of Object.entries(clauses)) {
        expect(`normalise(${label}).predicate`, () => intro.normalise(clause).predicate(bindings), holds);
        expect(
            `sameNormalForm(${label}, its JSON)`,
            () => intro.sameNormalForm(clause, JSON.parse(JSON.stringify(clause))),
            true,
        );
    }
}

// adorn/introspection alone: normalise serialised JSON whose identities no other entry point loaded.
function introspectionOnly(intro, json) {
    expect(
        'normalise(relation.time JSON).describe',
        () => intro.normalise(json.TIME).describe(),
        'args[0] < args[1], as dates',
    );
    expect(
        'normalise(Satisfies(uuid) JSON).predicate',
        () => intro.normalise(json.SAT_UUID).predicate({args: ['x']}),
        false,
    );
    expect(
        'normalise(Satisfies(Fields/ArrayOf) JSON).predicate',
        () => intro.normalise(json.SAT_COMPOSITE).predicate({args: [{items: [1, 2]}]}),
        true,
    );
}

// root + adorn/observe: numericBoundOf reads the facts of the root's contract.checked verdicts.
function withObserve(root, observe) {
    const {RelationContracts: R, TimeContracts: T, StringContracts: S, NumberContracts: N, contract} = root;
    const {ObjectContracts: O, ArrayContracts: A} = root;
    // A spec without params declares an any-value slot per argument: params is the signature (DEC-115), and every
    // slot is typed (DEC-118); optional, since a relation binding may hold undefined.
    const anyValue = {descriptor: root.ValueContracts.Defined(), optional: true};
    const facts = (spec, ...args) => {
        const verdict = contract.checked(
            {...spec, params: spec.params ?? args.map(() => anyValue)},
            x => x,
        )(...args);
        if (verdict.ok) throw new Error('expected a refusal');
        return verdict.facts;
    };
    const composite = facts({params: [O.Fields({items: A.ArrayOf(N.Between(0, 10))})]}, {items: [1, 20]});
    expect('numericBoundOf(Fields/ArrayOf)', () => observe.numericBoundOf(composite), {
        path: ['args', 0, 'items', 1],
        lower: {limit: 0, inclusive: true},
        upper: {limit: 10, inclusive: true},
    });
    const bound = facts({requires: [R.Satisfies(R.Arg(0, 'n'), N.GreaterThan(0))]}, {n: -1});
    expect('numericBoundOf(Satisfies(GreaterThan))', () => observe.numericBoundOf(bound), {
        path: ['args', 0, 'n'],
        lower: {limit: 0, inclusive: false},
    });
    const uuid = facts({requires: [R.Satisfies(R.Arg(0), S.Uuid())]}, 'x');
    expect('Satisfies(uuid) facts.constraint', () => uuid.constraint, 'relation.satisfies');
    expect('numericBoundOf(Satisfies(uuid))', () => observe.numericBoundOf(uuid), undefined);
    const time = facts({requires: [T.LessThan('date', R.Arg(0), R.Arg(1))]}, '2026-01-02', '2026-01-01');
    expect('relation.time facts.constraint', () => time.constraint, 'relation.time');
    expect('numericBoundOf(relation.time)', () => observe.numericBoundOf(time), undefined);
}

// root + adorn/introspection: the contract diff (DEC-113) and the implication engine (DEC-112) over contracts the
// root built, a stored snapshot of one, and a consumer-defined identity read by identity through the subpath.
function withContractDiff(root, intro) {
    const {contract, NumberContracts: N, StringContracts: S, ObjectContracts: O, RelationContracts: R} = root;
    const id = x => x;
    const v1 = contract({params: [O.Fields({n: N.Between(0, 10)})], returns: S.Uuid()}, id);
    const narrower = contract({params: [O.Fields({n: N.Between(0, 5)})], returns: S.Uuid()}, id);
    const moved = contract(
        {
            params: [O.Fields({n: N.Finite()})],
            requires: [R.Satisfies(R.Arg(0, 'n'), N.Between(0, 10))],
            returns: S.Uuid(),
        },
        id,
    );
    expect('contractDiff narrowed', () => intro.contractDiff(v1, narrower).positions[0], {
        position: 'params[0]',
        band: 'params',
        index: 0,
        verdict: 'breaking',
        direction: 'narrowed-input',
        witness: {args: [{n: 10}]},
    });
    expect('contractDiff moved into requires', () => intro.contractDiff(v1, moved).verdict, 'compatible');
    const stored = JSON.parse(JSON.stringify(intro.contractSnapshot(v1)));
    expect('contractDiff stored snapshot', () => intro.contractDiff(stored, narrower).verdict, 'breaking');
    const even = root.defineConstraint({
        kind: 'number',
        constraint: 'probe.diff-even',
        derive: () => value => typeof value === 'number' && value % 2 === 0,
        describe: () => 'an even number',
    });
    expect('fragmentImplies by identity', () => intro.fragmentImplies(even({}), even({})).verdict, 'implies');
    expect('fragmentImplies witness', () => intro.fragmentImplies(N.Integer(), even({})), {
        verdict: 'does-not-imply',
        witness: 1,
    });
}

// adorn/introspection alone: diff two stored snapshots whose identities no other entry point loaded.
function contractDiffOnly(intro, json) {
    expect('contractDiff(stored, stored)', () => intro.contractDiff(json.SNAP_V1, json.SNAP_V2).positions, [
        {position: 'params[0]', band: 'params', index: 0, verdict: 'compatible'},
        {
            position: 'returns',
            band: 'returns',
            verdict: 'breaking',
            direction: 'widened-output',
            witness: {result: {id: '00000000-0000-4000-8000-000000000000', total: -1}, args: [0]},
        },
    ]);
}

// DEC-096 isolation under split chunks: walk the static import graph of each packed ESM entry. No core entry
// may reach an add-on's optional peer; each add-on must reach its own (which also proves the walk sees imports).
function esmIsolation(fs, path) {
    const esm = path.join(path.dirname(require.resolve('adorn/package.json')), 'dist', 'esm');
    const importRe = /(?:^|[\s;])(?:import|export)\s*(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g;
    const reach = entry => {
        const seen = new Set();
        const bare = new Set();
        const visit = file => {
            if (seen.has(file)) return;
            seen.add(file);
            for (const m of fs.readFileSync(file, 'utf8').matchAll(importRe)) {
                if (m[1].startsWith('.')) visit(path.resolve(path.dirname(file), m[1]));
                else bare.add(m[1]);
            }
        };
        visit(path.join(esm, entry));
        return bare;
    };
    const peers = ['fast-check', '@opentelemetry/api', '@typescript-eslint/utils', 'eslint', 'typescript'];
    for (const entry of ['index.mjs', 'schema.mjs', 'introspection.mjs', 'observe.mjs', 'privacy.mjs']) {
        expect(`${entry} reaches no add-on peer`, () => peers.filter(p => reach(entry).has(p)), []);
    }
    expect('test/index.mjs reaches fast-check', () => reach('test/index.mjs').has('fast-check'), true);
    expect(
        'otel/index.mjs reaches @opentelemetry/api',
        () => reach('otel/index.mjs').has('@opentelemetry/api'),
        true,
    );
    expect(
        'eslint/index.mjs reaches @typescript-eslint/utils',
        () => reach('eslint/index.mjs').has('@typescript-eslint/utils'),
        true,
    );
}

/* eslint-enable no-undef */

// Runs `fn`, compares its result to `want` structurally, and records a miss; prints and exits at the end.
const HARNESS = `
const misses = [];
function expect(label, fn, want) {
    let got;
    try { got = fn(); } catch (e) { got = 'THROWS ' + e.message; }
    if (JSON.stringify(got) !== JSON.stringify(want)) {
        misses.push(label + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
    }
}
function finish() {
    if (misses.length) { console.log(misses.join('\\n')); process.exit(1); }
}
`;

const JSON_FIXTURES = `const json = ${JSON.stringify({TIME, SAT_UUID, SAT_COMPOSITE, SNAP_V1, SNAP_V2})};`;

/** The probe files to write into a fixture: `{file, source}`, run with `node <file>` from the fixture. */
export const PROBES = [
    {
        file: 'probe-introspection.mjs',
        source: `import * as root from 'adorn';\nimport * as intro from 'adorn/introspection';\n${HARNESS}${withIntrospection}\nwithIntrospection(root, intro);\nfinish();\n`,
    },
    {
        file: 'probe-introspection.cjs',
        source: `const root = require('adorn');\nconst intro = require('adorn/introspection');\n${HARNESS}${withIntrospection}\nwithIntrospection(root, intro);\nfinish();\n`,
    },
    {
        file: 'probe-introspection-only.mjs',
        source: `import * as intro from 'adorn/introspection';\n${HARNESS}${JSON_FIXTURES}\n${introspectionOnly}\nintrospectionOnly(intro, json);\nfinish();\n`,
    },
    {
        file: 'probe-introspection-only.cjs',
        source: `const intro = require('adorn/introspection');\n${HARNESS}${JSON_FIXTURES}\n${introspectionOnly}\nintrospectionOnly(intro, json);\nfinish();\n`,
    },
    {
        file: 'probe-observe.mjs',
        source: `import * as root from 'adorn';\nimport * as observe from 'adorn/observe';\n${HARNESS}${withObserve}\nwithObserve(root, observe);\nfinish();\n`,
    },
    {
        file: 'probe-observe.cjs',
        source: `const root = require('adorn');\nconst observe = require('adorn/observe');\n${HARNESS}${withObserve}\nwithObserve(root, observe);\nfinish();\n`,
    },
    {
        file: 'probe-contract-diff.mjs',
        source: `import * as root from 'adorn';\nimport * as intro from 'adorn/introspection';\n${HARNESS}${withContractDiff}\nwithContractDiff(root, intro);\nfinish();\n`,
    },
    {
        file: 'probe-contract-diff.cjs',
        source: `const root = require('adorn');\nconst intro = require('adorn/introspection');\n${HARNESS}${withContractDiff}\nwithContractDiff(root, intro);\nfinish();\n`,
    },
    {
        file: 'probe-contract-diff-only.mjs',
        source: `import * as intro from 'adorn/introspection';\n${HARNESS}${JSON_FIXTURES}\n${contractDiffOnly}\ncontractDiffOnly(intro, json);\nfinish();\n`,
    },
    {
        file: 'probe-contract-diff-only.cjs',
        source: `const intro = require('adorn/introspection');\n${HARNESS}${JSON_FIXTURES}\n${contractDiffOnly}\ncontractDiffOnly(intro, json);\nfinish();\n`,
    },
    {
        file: 'probe-esm-isolation.cjs',
        source: `${HARNESS}${esmIsolation}\nesmIsolation(require('node:fs'), require('node:path'));\nfinish();\n`,
    },
];
