/**
 * The soundness runner: `npm run soundness -- [--seeds 1,2,3] [--scale 1] [--only a,b] [--modes exact,mixed]
 * [--max-len 6] [--quiet] [--list]`. Prints one line per configuration (unless --quiet) and a summary table,
 * writes the repro lines of every unsound result to `scripts/soundness/findings/`, and exits 1 when any fuzzer
 * found a false `compatible` or a false `implies` (or a diff that threw, or a round trip that changed a verdict).
 * A bad witness (a `breaking` the wrappers do not bear out) is reported, and fails the run only with --strict.
 */
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';
import {Mode, MODES} from './common';
import {formatSummary, FUZZERS, runSuite, unsoundOf} from './suite';

function parse(argv: ReadonlyArray<string>): Record<string, string | true> {
    const out: Record<string, string | true> = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
        const [key, inline] = a.slice(2).split('=', 2);
        if (inline !== undefined) out[key] = inline;
        else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
        else out[key] = true;
    }
    return out;
}

const list = (v: string | true | undefined): string[] | undefined =>
    typeof v === 'string'
        ? v
              .split(',')
              .map(s => s.trim())
              .filter(Boolean)
        : undefined;

function main(): number {
    const args = parse(process.argv.slice(2));
    if (args.list) {
        for (const f of FUZZERS)
            console.log(`${f.name.padEnd(16)} ${f.about} (${f.runs} cases per configuration)`);
        return 0;
    }
    const seeds = (list(args.seeds) ?? ['1', '2', '3']).map(s => {
        const n = Number(s);
        if (!Number.isInteger(n)) throw new Error(`--seeds: ${s} is not an integer`);
        return n;
    });
    const only = list(args.only);
    for (const name of only ?? []) {
        if (!FUZZERS.some(f => f.name === name))
            throw new Error(`--only: no fuzzer named ${name} (see --list)`);
    }
    const modes = list(args.modes) as Mode[] | undefined;
    for (const m of modes ?? [])
        if (!MODES.includes(m)) throw new Error(`--modes: ${m} is not one of ${MODES.join(', ')}`);
    const scale = typeof args.scale === 'string' ? Number(args.scale) : 1;
    const maxLen = typeof args['max-len'] === 'string' ? Number(args['max-len']) : 6;
    const quiet = args.quiet === true;

    const started = Date.now();
    const summary = runSuite({
        seeds,
        scale,
        only,
        modes,
        maxLen,
        onRun: (name, cfg, result, ms) => {
            if (quiet) return;
            const n = unsoundOf(result.counts, result.failures);
            console.log(
                `${name} seed=${cfg.seed} mode=${cfg.mode} related=${cfg.related} runs=${cfg.runs}: ` +
                    `pairs ${result.counts.pairs ?? 0}, unsound ${n}, bad witness ${result.counts.badWitness ?? 0} (${ms} ms)`,
            );
        },
    });
    console.log('');
    console.log(
        `soundness: seeds ${seeds.join(',')}, scale ${scale}, ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    console.log(formatSummary(summary));

    const failing = summary.fuzzers.filter(f => f.failures.length > 0);
    if (failing.length) {
        const dir = join(__dirname, 'findings');
        mkdirSync(dir, {recursive: true});
        for (const f of failing) {
            const file = join(dir, `${f.name}-seeds-${seeds.join('_')}.txt`);
            writeFileSync(file, f.failures.join('\n') + '\n');
            console.log(`${f.name}: ${f.failures.length} repro line(s) written to ${file}`);
        }
    }
    const strict = args.strict === true;
    if (summary.unsound > 0) {
        console.log(`UNSOUND: ${summary.unsound} false result(s). See the findings above.`);
        return 1;
    }
    if (strict && summary.badWitness > 0) {
        console.log(`--strict: ${summary.badWitness} bad witness(es).`);
        return 1;
    }
    console.log('No false compatible and no false implies.');
    return 0;
}

try {
    process.exitCode = main();
} catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
}
