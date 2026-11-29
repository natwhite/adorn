/**
 * Explicit parameter names (DEC-123..126): `@Name` and the slot `name`, the one resolver (`parameterNameOf`), the
 * rule "a parsed name may label; only a declared name may key", and the pre-existing name bugs it closes.
 */

import 'reflect-metadata';
import {
    Contract,
    Contracts,
    Defined,
    Describe,
    GreaterThan,
    GreaterThanEqual,
    LessThanEqual,
    Name,
    NotEmpty,
    Observe,
    OneOf,
    Optional,
    Telemetry,
    Tool,
    Validate,
    contract,
    setContractDiagnosticsEnabled,
    setContractDiagnosticsSink,
    flushContractDiagnostics,
    setObservationSink,
} from '../index';
import {toolSchemaForMethod, toolSchemaFrom, toolSchemaForFunction, documentClass} from '../schema';
import {contractDiff, contractSnapshot, parameterNameOf} from '../introspection';
import {telemetryForClass} from '../privacy';
import type {ObservationEvent} from '../observe';
import {parseParameters} from '../src/Core/common';
import {resetContractDiagnostics} from '../src/Adapters/legacy/ContractDiagnostics';

const call = (o: object, key: string, ...args: unknown[]) =>
    (o as Record<string, (...a: unknown[]) => unknown>)[key](...args);

/** The thrown error of `fn`, for asserting on its message and facts together. */
function thrown(fn: () => unknown): {
    message: string;
    facts?: {parameterName?: string; parameterIndex?: number};
} {
    try {
        fn();
    } catch (error) {
        return error as {message: string};
    }
    throw new Error('expected a throw');
}

beforeAll(() => setContractDiagnosticsEnabled(false));
afterAll(() => setContractDiagnosticsEnabled(true));

describe('the parse labels, and reads defaults and destructuring correctly (bug a)', () => {
    it('reads the names of a parameter list with defaults that contain commas and parentheses', () => {
        // The regular expression read this list as `a, b, 2`: `2` came out of `Math.max(1, 2)`.
        expect(
            parseParameters(function (a: number, b = Math.max(1, 2), c?: number) {
                return [a, b, c];
            }).names,
        ).toEqual(['a', 'b', 'c']);
        expect(
            parseParameters(function (
                a = 'x, y',
                b = `(${1}, ${[2, 3]})`,
                c = {d: [1, 2]},
                e = (f: number) => f,
            ) {
                return [a, b, c, e];
            }).names,
        ).toEqual(['a', 'b', 'c', 'e']);
        expect(parseParameters((x: number) => x).names).toEqual(['x']);
    });

    it('names nothing when the list holds a parameter it cannot name (destructuring)', () => {
        const parsed = parseParameters(function ({a, b}: {a: number; b: number}, c: number) {
            return a + b + c;
        });
        // `{a` and `b}` used to be two "names" for one parameter; now the whole list is distrusted.
        expect(parsed.names).toEqual([]);
        expect(parsed.count).toBe(2);
    });

    it('splits off a rest parameter', () => {
        const parsed = parseParameters(function (a: number, ...rest: number[]) {
            return a + rest.length;
        });
        expect(parsed).toMatchObject({names: ['a'], count: 1, rest: 'rest'});
    });

    it('a default with a call no longer names a later parameter "2" or "1" anywhere', () => {
        @Contract()
        class Search {
            find(
                @NotEmpty() query: string,
                // eslint-disable-next-line adorn/optional-matches-ts -- the default with a call is the parse case under test (bug a)
                @Optional() @GreaterThan(0) limit = Math.max(10, 1),
                @Optional() @NotEmpty() cursor?: string,
            ) {
                return [query, limit, cursor];
            }
        }
        const failure = thrown(() => new Search().find('q', 5, ''));
        expect(failure.message).toMatch(/Search\.find\(query, limit, cursor\) parameter 'cursor'/);
        expect(failure.facts?.parameterName).toBe('cursor');
        expect(documentClass(Search).methods[0].parameters.map(p => p.name)).toEqual([
            'query',
            'limit',
            'cursor',
        ]);
        // The tool schema never keys by a parsed name, so it can no longer emit the key "1": it refuses instead.
        expect(() => toolSchemaForMethod(Search, 'find')).toThrow(/no declared name: 0 \('query'\)/);
    });

    it('an untrustworthy parse labels a decorated position arg{i}, never a fragment such as {a', () => {
        @Contract()
        class Geo2 {
            move(@Defined() {x, y}: {x: number; y: number}, @GreaterThan(0) speed: number) {
                return x + y + speed;
            }
        }
        const failure = thrown(() => new Geo2().move({x: 1, y: 2}, 0));
        expect(failure.message).toMatch(/Geo2\.move\(arg0, arg1\) parameter 'arg1'/);
        expect(failure.facts?.parameterName).toBeUndefined();
        expect(documentClass(Geo2).methods[0].parameters.map(p => [p.name, p.nameSource])).toEqual([
            ['arg0', 'none'],
            ['arg1', 'none'],
        ]);
    });
});

describe('@Name records a declared name (DEC-123)', () => {
    it('is read by the resolver as declared, and a parse as parsed', () => {
        @Contract()
        class Weather {
            get(@Name('location') @NotEmpty() where: string, @GreaterThanEqual(1) days: number) {
                return where + days;
            }
        }
        expect(parameterNameOf(Weather.prototype, 'get', 0)).toEqual({name: 'location', source: 'declared'});
        expect(parameterNameOf(Weather.prototype, 'get', 1)).toEqual({name: 'days', source: 'parsed'});
        expect(parameterNameOf(Weather.prototype, 'get', 2)).toBeUndefined();
    });

    it('labels the violation message and the facts, and the document says where the name came from', () => {
        @Contract()
        class Weather {
            get(@Name('location') @NotEmpty() where: string, @GreaterThanEqual(1) days: number) {
                return where + days;
            }
        }
        const failure = thrown(() => new Weather().get('', 1));
        expect(failure.message).toMatch(/Weather\.get\(location, days\) parameter 'location'/);
        expect(failure.facts).toMatchObject({parameterName: 'location', parameterIndex: 0});
        const params = documentClass(Weather).methods[0].parameters;
        expect(params.map(p => [p.name, p.nameSource])).toEqual([
            ['location', 'declared'],
            ['days', 'parsed'],
        ]);
    });

    it('the nearest declaration wins: a subclass override may rename a position', () => {
        @Contract()
        class Base {
            run(@Name('first') @NotEmpty() a: string) {
                return a;
            }
        }
        @Contract()
        class Sub extends Base {
            override run(@Name('renamed') @NotEmpty() a: string) {
                return a;
            }
        }
        expect(parameterNameOf(Sub.prototype, 'run', 0)?.name).toBe('renamed');
        expect(parameterNameOf(Base.prototype, 'run', 0)?.name).toBe('first');
        // An override that declares nothing reads the inherited name.
        @Contract()
        class Quiet extends Base {
            override run(a: string) {
                return a;
            }
        }
        expect(parameterNameOf(Quiet.prototype, 'run', 0)).toEqual({name: 'first', source: 'declared'});
    });

    it('does not type a parameter (DEC-119): @Name alone is refused at install', () => {
        expect(() => {
            @Contract()
            class Svc {
                // eslint-disable-next-line adorn/typed-parameters -- @Name alone is the untyped case under test
                run(@Name('id') id: string, @NotEmpty() b: string) {
                    return id + b;
                }
            }
            return Svc;
        }).toThrow(/untyped parameter: 'id' \(index 0\) \(marked, but not typed\)/);
    });
});

describe('a declared name is refused at declaration when it is not a name (DEC-123)', () => {
    it.each([
        ['', /non-empty string/],
        ['1st', /not a parameter name/],
        ['a-b', /not a parameter name/],
        ['a$', /not a parameter name/],
        ['__proto__', /'__proto__' is not a parameter name/],
        ['x'.repeat(65), /65 characters; at most 64/],
    ])('@Name(%j)', (name, message) => {
        expect(() => Name(name)).toThrow(message);
    });

    it('accepts 64 characters and an underscore start', () => {
        expect(() => Name('x'.repeat(64))).not.toThrow();
        expect(() => Name('_private')).not.toThrow();
    });

    it('refuses two names on one position, and one name on two positions', () => {
        expect(() => {
            class Svc {
                // eslint-disable-next-line adorn/installer-present -- the refusal happens at declaration, before any installer
                run(@Name('a') @Name('b') @NotEmpty() x: string) {
                    return x;
                }
            }
            return Svc;
        }).toThrow(/parameter 0 is named twice \('b' and 'a'\)/);
        expect(() => {
            class Svc {
                // eslint-disable-next-line adorn/installer-present -- the refusal happens at declaration, before any installer
                run(@Name('same') @NotEmpty() x: string, @Name('same') @NotEmpty() y: string) {
                    return x + y;
                }
            }
            return Svc;
        }).toThrow(/names parameters 0 and 1 both 'same'/);
    });

    it('refuses an inherited duplicate at install', () => {
        class Base {
            // eslint-disable-next-line adorn/installer-present -- a base class left uninstalled on purpose; the subclass installs
            run(@Name('id') @NotEmpty() a: string, @NotEmpty() b: string) {
                return a + b;
            }
        }
        expect(() => {
            @Contract()
            class Sub extends Base {
                override run(a: string, @Name('id') @NotEmpty() b: string) {
                    return a + b;
                }
            }
            return Sub;
        }).toThrow(/names parameters 0 and 1 both 'id' \(an inherited @Name included\)/);
    });

    it('refuses application anywhere but a parameter', () => {
        const decorator = Name('x') as unknown as (t: object, k?: string, i?: number) => void;
        expect(() => decorator({}, 'm')).toThrow(/must be applied to a parameter/);
    });
});

describe('toolSchemaForMethod keys on declared names only (DEC-124)', () => {
    it('refuses a projected parameter with no declared name, naming each and the fix', () => {
        @Contract()
        class WeatherTool {
            @Tool('Look up a weather forecast.')
            getWeather(
                @NotEmpty() location: string,
                @Name('unit') @OneOf(['celsius', 'fahrenheit']) unit: string,
                @GreaterThanEqual(1) days: number,
            ) {
                return location + unit + days;
            }
        }
        expect(() => toolSchemaForMethod(WeatherTool, 'getWeather')).toThrow(
            "toolSchemaForMethod: WeatherTool.getWeather has parameters with no declared name: 0 ('location'), " +
                "2 ('days'). A tool schema keys each parameter by name, and a name read from the method's source is " +
                "renamed by a minifier (DEC-124). Fix: add @Name('...') to each, e.g. @Name('location') @NotEmpty() " +
                'location: string.',
        );
    });

    it('projects the declared names, whatever the source calls the parameters', () => {
        @Contract()
        class WeatherTool {
            @Tool('Look up a weather forecast.')
            getWeather(
                @Name('location') @NotEmpty() s: string,
                @Name('unit') @OneOf(['celsius', 'fahrenheit']) o: string,
                @Name('days') @GreaterThanEqual(1) @LessThanEqual(7) n: number,
            ) {
                return s + o + n;
            }
        }
        expect(JSON.parse(JSON.stringify(toolSchemaForMethod(WeatherTool, 'getWeather')))).toEqual({
            title: 'WeatherTool.getWeather',
            description: 'Look up a weather forecast.',
            type: 'object',
            properties: {
                days: {type: 'number', minimum: 1, maximum: 7},
                location: {type: 'string', minLength: 1},
                unit: {type: 'string', enum: ['celsius', 'fahrenheit']},
            },
            required: ['location', 'unit', 'days'],
            additionalProperties: false,
        });
    });

    it('a @Describe-only position needs a name too: arg{i} is gone from tool schemas', () => {
        class Notes {
            @Tool('Note.')
            add(@Describe('free text') text: string) {
                return text;
            }
        }
        expect(() => toolSchemaForMethod(Notes, 'add')).toThrow(/no declared name: 0 \('text'\)/);
        class Named {
            @Tool('Note.')
            add(@Name('text') @Describe('free text') text: string) {
                return text;
            }
        }
        expect(toolSchemaForMethod(Named, 'add').properties).toEqual({text: {description: 'free text'}});
    });
});

describe('toolSchemaFrom validates its keys (DEC-124, bug c)', () => {
    it('refuses an own __proto__ key, which made the schema unsatisfiable', () => {
        // `JSON.parse` makes `__proto__` an OWN key, so `Object.keys` lists it; `properties['__proto__'] = ...` then set
        // the prototype instead, and the schema required a property it did not list.
        const params = JSON.parse('{"__proto__": 0, "query": 0}');
        params.query = Contracts.string.notEmpty();
        Object.defineProperty(params, '__proto__', {
            value: Contracts.string.notEmpty(),
            enumerable: true,
            configurable: true,
            writable: true,
        });
        expect(Object.keys(params)).toEqual(['__proto__', 'query']);
        expect(() => toolSchemaFrom({params})).toThrow(/'__proto__' is not a parameter name/);
    });

    it('refuses a key that is not a parameter name', () => {
        expect(() => toolSchemaFrom({params: {'a-b': Contracts.string.notEmpty()}})).toThrow(
            /toolSchemaFrom: params key 'a-b': 'a-b' is not a parameter name/,
        );
    });

    it('a spec that carries a name must be listed under it, so one slot literal serves contract() and the schema', () => {
        const location = {descriptor: Contracts.string.notEmpty(), name: 'location'} as const;
        const days = {
            descriptor: [Contracts.number.greaterThanEqual(1), Contracts.number.lessThanEqual(7)],
            name: 'days',
            optional: true,
        } as const;
        // eslint-disable-next-line adorn/contract-spec-shape -- days is optional: the rule does not read a slot through a const binding
        const weather = contract({params: [location, days]}, (where: string, n = 3) => `${where}:${n}`);
        expect(weather('Oslo')).toBe('Oslo:3');
        expect(
            JSON.parse(JSON.stringify(toolSchemaFrom({name: 'weather', params: {location, days}}))),
        ).toEqual({
            title: 'weather',
            type: 'object',
            properties: {
                days: {type: 'number', minimum: 1, maximum: 7},
                location: {type: 'string', minLength: 1},
            },
            required: ['location'],
            additionalProperties: false,
        });
        expect(() => toolSchemaFrom({params: {where: location}})).toThrow(
            /params\['where'\] carries name 'location'/,
        );
    });
});

describe('contract() slot names (DEC-123)', () => {
    it('label the message and fill facts.parameterName; an unnamed slot stays arg{i}', () => {
        const f = contract(
            {params: [{descriptor: Contracts.string.notEmpty(), name: 'city'}, Contracts.number.finite()]},
            (city: string, n: number) => city + n,
        );
        const named = contract.checked(
            {params: [{descriptor: Contracts.string.notEmpty(), name: 'city'}, Contracts.number.finite()]},
            (city: string, n: number) => city + n,
        );
        expect(() => f('', 1)).toThrow(/city expected a non-empty string/);
        const verdict = named('', 1) as {ok: false; facts: {parameterName?: string}};
        expect(verdict.facts.parameterName).toBe('city');
        const unnamed = named('x', NaN) as {ok: false; message: string; facts: {parameterName?: string}};
        expect(unnamed.message).toMatch(/^Value Error: arg1 /);
        expect(unnamed.facts.parameterName).toBeUndefined();
    });

    it('refuses an invalid or repeated slot name at declaration', () => {
        expect(() =>
            contract({params: [{descriptor: Contracts.defined(), name: '9'}]}, (_a: unknown) => 0),
        ).toThrow(/contract\(\): params\[0\]\.name: '9' is not a parameter name/);
        expect(() =>
            contract(
                {
                    params: [
                        {descriptor: Contracts.defined(), name: 'a'},
                        {descriptor: Contracts.defined(), name: 'a'},
                    ],
                },
                (_a: unknown, _b: unknown) => 0,
            ),
        ).toThrow(/params\[0\] and params\[1\] are both named 'a'/);
    });

    it('composition keeps the outer name and falls back to the inner one', () => {
        const inner = contract(
            {
                params: [
                    {descriptor: Contracts.string.str(), name: 'inner0'},
                    {descriptor: Contracts.string.str(), name: 'inner1'},
                ],
            },
            (a: string, b: string) => a + b,
        );
        const outer = contract(
            {params: [{descriptor: Contracts.string.notEmpty(), name: 'outer0'}, Contracts.string.str()]},
            inner,
        );
        const snapshot = contractSnapshot(outer);
        expect(snapshot.params.map(p => p?.name)).toEqual(['outer0', 'inner1']);
    });
});

describe('toolSchemaForFunction projects a contract() function from its named slots (DEC-126)', () => {
    const location = {descriptor: Contracts.string.notEmpty(), name: 'location'} as const;
    const days = {descriptor: Contracts.number.between(1, 7), name: 'days', optional: true} as const;

    it('keys by slot name, required from optional, and equals toolSchemaFrom over the same slots', () => {
        // eslint-disable-next-line adorn/contract-spec-shape -- days is optional: the rule does not read a slot through a const binding
        const weather = contract({params: [location, days]}, function weather(where: string, n = 3) {
            return `${where}:${n}`;
        });
        const schema = toolSchemaForFunction(weather, {description: 'Forecast.'});
        expect(schema).toEqual(
            toolSchemaFrom({name: 'weather', description: 'Forecast.', params: {location, days}}),
        );
        expect(schema.required).toEqual(['location']);
        // A spec projects the same; the title comes from the option.
        expect(
            toolSchemaForFunction({params: [location, days]}, {name: 'weather', description: 'Forecast.'}),
        ).toEqual(schema);
    });

    it('refuses an unnamed slot, and anything that is not a contract() function or a spec', () => {
        const f = contract({params: [location, Contracts.number.finite()]}, (a: string, b: number) => a + b);
        expect(() => toolSchemaForFunction(f)).toThrow(/params \[1\] has no name/);
        expect(() => toolSchemaForFunction((() => 0) as never)).toThrow(/built by contract\(\)/);
    });
});

describe('the snapshot carries declared names; the diff has a name band (DEC-125)', () => {
    const spec = (a: string, b?: string) => ({
        params: [
            {descriptor: Contracts.string.str(), ...(a ? {name: a} : {})},
            {descriptor: Contracts.string.str(), ...(b ? {name: b} : {})},
        ],
    });

    it('a decorated method records the declared names as installed, never a parsed one', () => {
        @Contract()
        class Svc {
            run(@Name('city') @NotEmpty() a: string, @NotEmpty() b: string) {
                return a + b;
            }
        }
        const snapshot = contractSnapshot(Svc.prototype, 'run');
        expect(snapshot.params.map(p => p?.name)).toEqual(['city', undefined]);
        expect(JSON.parse(JSON.stringify(snapshot)).params[1]).not.toHaveProperty('name');
    });

    it('renaming or removing a declared name is breaking; adding one is compatible', () => {
        const renamed = contractDiff(spec('location'), spec('city'));
        expect(renamed.verdict).toBe('breaking');
        expect(renamed.positions.find(p => p.band === 'name')).toEqual({
            position: 'name[0]',
            band: 'name',
            index: 0,
            verdict: 'breaking',
            direction: 'renamed-input',
            witness: {name: {before: 'location', after: 'city'}},
        });
        const removed = contractDiff(spec('location'), spec(''));
        expect(removed.positions.find(p => p.band === 'name')?.witness).toEqual({
            name: {before: 'location', after: null},
        });
        const added = contractDiff(spec(''), spec('location'));
        expect(added.verdict).toBe('compatible');
        expect(added.positions.find(p => p.band === 'name')?.verdict).toBe('compatible');
        // A reorder that keeps the names reads as two renames: conservative, never a false compatible.
        const swapped = contractDiff(spec('a', 'b'), spec('b', 'a'));
        expect(swapped.positions.filter(p => p.band === 'name' && p.verdict === 'breaking')).toHaveLength(2);
    });

    it("{calls: 'positional'} reads names as labels", () => {
        const diff = contractDiff(spec('location'), spec('city'), {calls: 'positional'});
        expect(diff.verdict).toBe('compatible');
        expect(diff.positions.find(p => p.band === 'name')).toMatchObject({
            verdict: 'compatible',
            reason: 'positional callers',
        });
        expect(() => contractDiff(spec('a'), spec('a'), {calls: 'loud' as never})).toThrow(/calls must be/);
    });

    it('round-trips through stored JSON, and refuses a malformed or repeated stored name', () => {
        const stored = JSON.parse(JSON.stringify(contractSnapshot(spec('location', 'days'))));
        expect(contractSnapshot(stored).params.map((p: {name?: string} | null) => p?.name)).toEqual([
            'location',
            'days',
        ]);
        expect(contractDiff(stored, spec('city', 'days')).verdict).toBe('breaking');
        const bad = JSON.parse(JSON.stringify(stored));
        bad.params[0].name = 'not a name';
        expect(() => contractSnapshot(bad)).toThrow(/params\[0\]\.name/);
        const repeated = JSON.parse(JSON.stringify(stored));
        repeated.params[1].name = 'location';
        expect(() => contractSnapshot(repeated)).toThrow(/params\[1\]\.name repeats 'location'/);
    });

    it('a decorated rename across two classes is breaking', () => {
        @Contract()
        class V1 {
            run(@Name('location') @NotEmpty() a: string) {
                return a;
            }
        }
        @Contract()
        class V2 {
            run(@Name('city') @NotEmpty() a: string) {
                return a;
            }
        }
        const diff = contractDiff(
            contractSnapshot(V1.prototype, 'run'),
            contractSnapshot(V2.prototype, 'run'),
        );
        expect(diff.verdict).toBe('breaking');
    });
});

describe('the telemetry report and the emitted event name a position alike (bug b)', () => {
    let events: ObservationEvent[];
    beforeEach(() => {
        events = [];
        setObservationSink({record: e => events.push(e)});
    });
    afterEach(() => setObservationSink(null));

    it('one resolver: the declared name, else the parsed one, in both', () => {
        class Accounts {
            @Observe()
            transfer(
                @Name('accountId') @Telemetry.value() a: string,
                @Telemetry.value() amount: number,
                @Telemetry.redact('length') memo: string,
            ): void {
                void [a, amount, memo];
            }
        }
        new Accounts().transfer('acc-1', 5, 'lunch');
        const completed = events.find(e => e.kind === 'completed') as Extract<
            ObservationEvent,
            {kind: 'completed'}
        >;
        const emitted = (completed.values ?? []).map(v => [v.index, v.name, v.nameSource]);
        expect(emitted).toEqual([
            [0, 'accountId', 'declared'],
            [1, 'amount', 'parsed'],
            [2, 'memo', 'parsed'],
        ]);
        const report = telemetryForClass(Accounts).classes[0].methods[0].positions;
        expect(report.map(p => [p.index, p.name, p.nameSource])).toEqual([
            [0, 'accountId', 'declared'],
            [1, 'amount', 'parsed'],
            [2, 'memo', 'parsed'],
        ]);
    });

    it('the report agrees before any call is made', () => {
        class Ledger {
            @Observe()
            post(@Name('entryId') @Telemetry.value() e: string, @Telemetry.value() total: number): void {
                void [e, total];
            }
        }
        expect(telemetryForClass(Ledger).classes[0].methods[0].positions.map(p => p.name)).toEqual([
            'entryId',
            'total',
        ]);
    });
});

describe('@Validate() dismisses the pending warning when decorating throws (NIT)', () => {
    afterEach(() => {
        setContractDiagnosticsSink(null);
        setContractDiagnosticsEnabled(false);
        resetContractDiagnostics();
    });

    it('covers the decoration in the install try, not only the planning', () => {
        const messages: string[] = [];
        setContractDiagnosticsEnabled(true);
        setContractDiagnosticsSink(m => messages.push(m));
        const proto = {};
        NotEmpty()(proto, 'run', 0);
        // A method whose own keys cannot be read: building the wrapper (copying its identity) throws.
        const method = new Proxy(
            function run(a: string) {
                return a;
            },
            {
                ownKeys() {
                    throw new Error('boom: own keys');
                },
            },
        );
        expect(() =>
            Validate()(proto, 'run', {value: method, writable: true, configurable: true, enumerable: false}),
        ).toThrow(/boom: own keys/);
        flushContractDiagnostics();
        expect(messages.join('\n')).not.toMatch(/NOT being enforced/);
    });
});

describe('a method decorator still enforces with names from @Name on @Validate()', () => {
    it('labels a @Validate() message by the declared name', () => {
        class Svc {
            @Validate()
            run(@Name('city') @NotEmpty() a: string) {
                return a;
            }
        }
        expect(() => call(new Svc(), 'run', '')).toThrow(/Svc\.run\(city\) parameter 'city'/);
    });
});
