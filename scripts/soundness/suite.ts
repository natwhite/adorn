/**
 * The soundness suite: which fuzzers run, under which configurations, and the summary. `run.ts` is its command
 * line; `test/soundness-smoke.test.ts` runs a small seeded slice of it under jest.
 */
import {setContractDiagnosticsEnabled} from '../../index';
import {resetConfiguration, setConfigurationSink} from '../../src/Core/Configuration';
import {Mode, MODES, RunConfig, RunResult, UNSOUND_KEYS, WITNESS_KEYS} from './common';
import * as arity from './diff-arity';
import * as decorated from './diff-decorated';
import * as input from './diff-input';
import * as nested from './diff-nested';
import * as output from './diff-output';
import * as implies from './implies';

export interface Fuzzer {
    readonly name: string;
    readonly about: string;
    /** Cases per configuration at scale 1. */
    readonly runs: number;
    /** Whether the extraArgs mode and RELATED vary its configurations; when false it runs once per seed. */
    readonly modal: boolean;
    /** Whether its result depends on the seed; when false it runs once. */
    readonly seeded: boolean;
    readonly run: (cfg: RunConfig) => RunResult;
}

export const FUZZERS: ReadonlyArray<Fuzzer> = [
    {
        name: 'diff-arity',
        about: 'contract() versions of body arity 0-3, numeric rules',
        runs: 120,
        modal: true,
        seeded: true,
        run: arity.run,
    },
    {
        name: 'diff-input',
        about: 'input side, rich descriptors and relation clauses',
        runs: 100,
        modal: true,
        seeded: true,
        run: input.run,
    },
    {
        name: 'diff-output',
        about: 'both sides, returns and ensures over the result',
        runs: 80,
        modal: true,
        seeded: true,
        run: output.run,
    },
    {
        name: 'diff-decorated',
        about: 'contract(), specs, forwarding and decorated methods, trust',
        runs: 30,
        modal: true,
        seeded: true,
        run: decorated.run,
    },
    {
        name: 'diff-nested',
        about: 'contract() nested up to three layers',
        runs: 300,
        modal: false,
        seeded: true,
        run: nested.run,
    },
    {
        name: 'implies-stacks',
        about: 'fragmentImplies over random stacks, live and JSON',
        runs: 4000,
        modal: false,
        seeded: true,
        run: implies.runStacks,
    },
    {
        name: 'implies-fields',
        about: 'fragmentImplies over every pair of a Fields/Shape set',
        runs: 1,
        modal: false,
        seeded: false,
        run: implies.runFields,
    },
];

export interface SuiteOptions {
    readonly seeds: ReadonlyArray<number>;
    /** Multiplies each fuzzer's runs. */
    readonly scale?: number;
    readonly only?: ReadonlyArray<string>;
    readonly modes?: ReadonlyArray<Mode>;
    readonly maxLen?: number;
    /** Called after each configuration, for progress output. */
    readonly onRun?: (fuzzer: string, cfg: RunConfig, result: RunResult, ms: number) => void;
}

export interface FuzzerSummary {
    readonly name: string;
    readonly configs: number;
    readonly counts: Record<string, number>;
    readonly unsound: number;
    readonly badWitness: number;
    /** Repro lines, each prefixed with the configuration that found it. */
    readonly failures: string[];
}

export interface SuiteSummary {
    readonly fuzzers: FuzzerSummary[];
    readonly unsound: number;
    readonly badWitness: number;
}

/**
 * How many unsound results a run found: one per repro line that is not a bad witness. A false compatible pushes
 * one line per side of a pair, though it may raise several counters (the live and the JSON reading, the overall
 * verdict); a counter raised without a line still counts once.
 */
export const unsoundOf = (counts: Record<string, number>, failures: ReadonlyArray<string>): number => {
    const lines = failures.filter(l => !/\bBAD (INPUT |OUTPUT )?WITNESS\b/.test(l)).length;
    return Math.max(lines, UNSOUND_KEYS.some(k => (counts[k] ?? 0) > 0) ? 1 : 0);
};

/** Run the suite. Each configuration starts from the default configuration, diagnostics off. */
export function runSuite(options: SuiteOptions): SuiteSummary {
    const scale = options.scale ?? 1;
    const modes = options.modes ?? MODES;
    const maxLen = options.maxLen ?? 6;
    const chosen = FUZZERS.filter(f => !options.only || options.only.includes(f.name));
    const out: FuzzerSummary[] = [];
    for (const f of chosen) {
        const counts: Record<string, number> = {};
        const failures: string[] = [];
        let configs = 0;
        const seeds = f.seeded ? options.seeds : options.seeds.slice(0, 1);
        const shapes: Array<{mode: Mode; related: boolean}> = f.modal
            ? modes.flatMap(mode => [false, true].map(related => ({mode, related})))
            : [{mode: 'exact', related: false}];
        for (const seed of seeds) {
            for (const {mode, related} of shapes) {
                resetConfiguration();
                setConfigurationSink(() => undefined);
                setContractDiagnosticsEnabled(false);
                const cfg: RunConfig = {
                    seed,
                    runs: Math.max(1, Math.round(f.runs * scale)),
                    mode,
                    related,
                    maxLen,
                };
                const started = Date.now();
                const result = f.run(cfg);
                configs++;
                for (const [k, n] of Object.entries(result.counts)) counts[k] = (counts[k] ?? 0) + n;
                const where = f.modal ? `seed=${seed} mode=${mode} related=${related}` : `seed=${seed}`;
                failures.push(...result.failures.map(line => `[${f.name} ${where}] ${line}`));
                options.onRun?.(f.name, cfg, result, Date.now() - started);
            }
        }
        resetConfiguration();
        out.push({
            name: f.name,
            configs,
            counts,
            unsound: unsoundOf(counts, failures),
            badWitness: WITNESS_KEYS.reduce((n, k) => n + (counts[k] ?? 0), 0),
            failures,
        });
    }
    return {
        fuzzers: out,
        unsound: out.reduce((n, f) => n + f.unsound, 0),
        badWitness: out.reduce((n, f) => n + f.badWitness, 0),
    };
}

/** The summary as table rows: one per fuzzer. */
export function formatSummary(summary: SuiteSummary): string {
    const c = (f: FuzzerSummary, k: string) => f.counts[k] ?? 0;
    const rows = summary.fuzzers.map(f => {
        const diff = f.name.startsWith('diff-');
        const checked = diff ? c(f, 'inChecked') + c(f, 'outChecked') : c(f, 'pairs');
        const claims = diff
            ? `compatible ${c(f, 'compatibleLive')} (inputs ${c(f, 'inCompatLive')}, outputs ${c(f, 'outCompatLive')}), breaking ${c(f, 'breakingLive')}, unknown ${c(f, 'unknownLive')}`
            : `implies ${c(f, 'implies')}, does-not-imply ${c(f, 'doesNotImply')}, unknown ${c(f, 'unknown')}`;
        return [
            f.name,
            String(f.configs),
            String(c(f, 'pairs')),
            String(checked),
            claims,
            String(f.unsound),
            String(f.badWitness),
        ];
    });
    const head = ['fuzzer', 'configs', 'pairs', 'calls checked', 'verdicts (live)', 'unsound', 'bad witness'];
    const all = [head, ...rows];
    const widths = head.map((_, i) => Math.max(...all.map(r => r[i].length)));
    const line = (r: string[]) => r.map((x, i) => x.padEnd(widths[i])).join('  ');
    return [line(head), line(widths.map(w => '-'.repeat(w))), ...rows.map(line)].join('\n');
}
