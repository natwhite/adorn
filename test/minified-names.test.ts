/**
 * A minified build (DEC-123, DEC-124): a fixture compiled in-process by the esbuild in `node_modules` with
 * `minify: true`, adorn kept external, so only the user's code is renamed. A minifier renames parameters (to
 * different letters per build), so a tool schema keyed by a parsed name changed with the build; keyed by declared
 * names it is the same minified or not, and an undeclared parameter is refused rather than keyed by a letter.
 */

import {transformSync} from 'esbuild';
import * as adorn from '../index';
import * as schema from '../schema';
import * as privacy from '../privacy';
import {setObservationSink} from '../index';
import type {ObservationEvent} from '../observe';
import {parseParameters} from '../src/Core/common';

const FIXTURE = `
import {Contract, Name, NotEmpty, OneOf, GreaterThanEqual, LessThanEqual, Observe, Telemetry, Tool} from 'adorn';

@Contract()
export class WeatherTool {
    @Tool('Look up a weather forecast.')
    getWeather(
        @Name('location') @NotEmpty() location: string,
        @Name('unit') @OneOf(['celsius', 'fahrenheit']) unit: string,
        @Name('days') @GreaterThanEqual(1) @LessThanEqual(7) days: number,
    ): string {
        return location + unit + days;
    }
}

@Contract()
export class Bare {
    lookup(@NotEmpty() location: string): string {
        return location;
    }
}

export class Accounts {
    @Observe()
    transfer(@Name('accountId') @Telemetry.value() accountId: string, @Telemetry.value() amount: number): void {
        void accountId;
        void amount;
    }
}
`;

/** Compile and evaluate the fixture, minified or not, against this checkout's adorn. */
/** A class the fixture exports: a constructor whose prototype holds its methods. */
type FixtureClass = (abstract new (...args: never[]) => object) & {
    prototype: Record<string, (...a: never[]) => unknown>;
};

function load(minify: boolean): Record<string, FixtureClass> {
    const {code} = transformSync(FIXTURE, {
        loader: 'ts',
        format: 'cjs',
        minify,
        target: 'es2020',
        tsconfigRaw: {compilerOptions: {experimentalDecorators: true}},
    });
    const modules: Record<string, unknown> = {adorn};
    const module = {exports: {} as Record<string, FixtureClass>};
    const requireShim = (id: string) => {
        if (!(id in modules)) throw new Error(`fixture required ${id}`);
        return modules[id];
    };
    new Function('require', 'module', 'exports', code)(requireShim, module, module.exports);
    return module.exports;
}

describe('a minified build keeps its tool-schema keys (DEC-124)', () => {
    const plain = load(false);
    const minified = load(true);

    it('the minifier did rename the parameters (the premise)', () => {
        const names = parseParameters(minified.WeatherTool.prototype.getWeather).names;
        expect(names).toHaveLength(3);
        expect(names).not.toContain('location');
        expect(parseParameters(plain.WeatherTool.prototype.getWeather).names).toEqual([
            'location',
            'unit',
            'days',
        ]);
    });

    it('keys equal the declared names, minified or not', () => {
        const a = schema.toolSchemaForMethod(plain.WeatherTool, 'getWeather');
        const b = schema.toolSchemaForMethod(minified.WeatherTool, 'getWeather');
        expect(Object.keys(b.properties ?? {}).sort()).toEqual(['days', 'location', 'unit']);
        expect(b.required).toEqual(['location', 'unit', 'days']);
        // Identical apart from the title, which carries the (renamed) class name.
        expect({...b, title: 'x'}).toEqual({...a, title: 'x'});
    });

    it('an undeclared parameter is refused, never keyed by a minified letter', () => {
        expect(() => schema.toolSchemaForMethod(minified.Bare, 'lookup')).toThrow(/no declared name: 0/);
    });
});

describe('a minified build: the telemetry report equals the observation event (DEC-123)', () => {
    let events: ObservationEvent[] = [];
    beforeEach(() => {
        events = [];
        setObservationSink({record: e => events.push(e)});
    });
    afterEach(() => setObservationSink(null));

    it('names each position alike in the report and the event', () => {
        const {Accounts} = load(true);
        new (Accounts as unknown as new () => {transfer(a: string, b: number): void})().transfer('acc', 5);
        const completed = events.find(e => e.kind === 'completed') as Extract<
            ObservationEvent,
            {kind: 'completed'}
        >;
        const emitted = (completed.values ?? []).map(v => ({
            index: v.index,
            name: v.name,
            source: v.nameSource,
        }));
        const reported = privacy
            .telemetryForClass(Accounts)
            .classes[0].methods[0].positions.map(p => ({index: p.index, name: p.name, source: p.nameSource}));
        expect(emitted).toEqual(reported);
        // The declared one keeps its name; the other is a minified label, marked parsed, so it keys nothing.
        expect(emitted[0]).toEqual({index: 0, name: 'accountId', source: 'declared'});
        expect(emitted[1].source).toBe('parsed');
        expect(emitted[1].name).not.toBe('amount');
    });
});
