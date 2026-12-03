/**
 * The frame rule (DEC-139): a step changes, and reads outside its inputs, only the world its contract declares.
 *
 * ## The declaration
 *
 * `effects` lists the capabilities a step has, each `{world, access, scope}` in the vocabulary of Hence's
 * `hence.contract/0` (Hence DEC-055): a kind of world (`files`, `clock`, `network`, ...), the access it gives (`read`,
 * `write`, `create`, `delete`, `send`, `receive`, `run`, each admitted by only some worlds), and a scope: the places
 * it reaches (`{paths: ['results/**']}`), or `{unscoped: '<why, in words>'}`. An empty list claims the step has no
 * effects. An absent `effects` states nothing: it is not checked, and a snapshot does not claim it is empty.
 *
 * ## How a use is seen
 *
 * Not by patching `fs`, `Date.now` or `fetch`: a patched global cannot say which of two interleaved steps made a call
 * (DEC-027, the 5/5 boundary failures), and adorn reads the clock itself. A step reaches the world through a
 * capability bag (`files`, `clock`, `randomness`, `environment`, `network`, `observability`) its caller passes as an
 * argument, made with {@link capabilities}. Each call gets its own guarded copy of every bag argument, which checks
 * each use against the declared set before doing it, and logs it. A use outside the set is a violation of the
 * `effects` band, blamed on the callee, with writes semantics: a write to an undeclared place is a violation even when
 * it writes back what was there. A use still pending when the call settles did not finish in the step, and is a
 * violation too. Code that reaches the world without a capability (an `import 'fs'`) is not seen: closing those
 * channels is a lint's job, and a step that holds such an escape hatch has an unknown effect set, never an empty one.
 *
 * The band runs at every trust level and is never stripped (DEC-139 item 1). The `'warn'` policy or a suppressing
 * handler softens the reaction (the use goes ahead, logged), never the verdict (item 2).
 */

import {globalSlot} from './singletons';
import {RETURN_INDEX, type ViolationFacts} from './Observation';
import {getValueDisclosure, REDACTED} from './redaction';

// ---------------------------------------------------------------------------
// The vocabulary (Hence DEC-055, `docs/contract-format.md` §4)
// ---------------------------------------------------------------------------

/** The kinds of world a capability may reach (Hence DEC-055 item 1). */
export type EffectWorld =
    | 'files'
    | 'rows'
    | 'service'
    | 'network'
    | 'messages'
    | 'device'
    | 'clock'
    | 'observability'
    | 'person'
    | 'environment'
    | 'secrets'
    | 'randomness'
    | 'programs'
    | 'memory'
    | 'component';

/** What a capability lets a step do to its places (Hence DEC-055 item 2). `create` is not implied by `write`. */
export type EffectAccess = 'read' | 'write' | 'create' | 'delete' | 'send' | 'receive' | 'run';

/** The member a scope names its places under, per world. */
export type EffectScopeMember =
    | 'paths'
    | 'tables'
    | 'hosts'
    | 'channels'
    | 'clocks'
    | 'sources'
    | 'variables'
    | 'names'
    | 'executables'
    | 'objects';

/**
 * Where a capability reaches: exactly one member, the world's own scope member with a non-empty list of places, or
 * `unscoped` with the reason in words. An empty list is refused, never read as "everything".
 */
export type EffectScope =
    {readonly unscoped: string} | {readonly [M in EffectScopeMember]?: ReadonlyArray<string>};

/** One declared capability. `id` names it (a `hence.contract/0` binding id); nothing else reads it. */
export interface EffectCapability {
    readonly id?: string;
    readonly world: EffectWorld;
    readonly access: ReadonlyArray<EffectAccess>;
    readonly scope: EffectScope;
}

interface WorldRule {
    readonly access: ReadonlyArray<EffectAccess>;
    readonly member?: EffectScopeMember;
    /** A closed set of places (clocks, random sources): nondeterminism declared as world things. */
    readonly closed?: ReadonlyArray<string>;
}

const PLACES: ReadonlyArray<EffectAccess> = ['create', 'delete', 'read', 'write'];
const TALK: ReadonlyArray<EffectAccess> = ['receive', 'send'];

const WORLDS: Readonly<Record<EffectWorld, WorldRule>> = {
    files: {access: PLACES, member: 'paths'},
    rows: {access: PLACES, member: 'tables'},
    service: {access: TALK, member: 'hosts'},
    network: {access: TALK, member: 'hosts'},
    messages: {access: TALK, member: 'channels'},
    device: {access: PLACES},
    clock: {access: ['read'], member: 'clocks', closed: ['monotonic', 'wall']},
    observability: {access: ['write'], member: 'channels'},
    person: {access: TALK},
    environment: {access: ['read', 'write'], member: 'variables'},
    secrets: {access: ['read'], member: 'names'},
    randomness: {access: ['read'], member: 'sources', closed: ['cryptographic', 'seeded']},
    programs: {access: ['run'], member: 'executables'},
    memory: {access: PLACES, member: 'objects'},
    component: {access: TALK},
};

const CAPABILITY_MEMBERS: ReadonlySet<string> = new Set(['id', 'world', 'access', 'scope']);

/** A declared capability as enforcement reads it: validated, `access` sorted, frozen. */
export interface NormalEffect {
    readonly id?: string;
    readonly world: EffectWorld;
    readonly access: ReadonlyArray<EffectAccess>;
    readonly scope: EffectScope;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Read an `effects` declaration (DEC-139), refusing anything that is not one: an unknown world, an access the world
 * does not admit, a scope with no member, two members, an empty list, a place outside a closed set, a path pattern
 * with a `..` segment or a backslash, a repeated id. Returns the normal form, frozen.
 */
export function normaliseEffects(value: unknown, where: string): ReadonlyArray<NormalEffect> {
    const bad = (what: string): never => {
        throw new TypeError(`${where}: effects${what} (DEC-139)`);
    };
    if (!Array.isArray(value))
        bad(' must be an array of capabilities; [] declares that the step has no effects');
    const ids = new Set<string>();
    const out = (value as unknown[]).map((entry, i): NormalEffect => {
        const at = `[${i}]`;
        if (!isRecord(entry)) return bad(`${at} must be {world, access, scope}`);
        for (const key of Object.keys(entry)) {
            if (!CAPABILITY_MEMBERS.has(key))
                bad(`${at} has the key '${key}': a capability is {id?, world, access, scope}`);
        }
        const {id, world, access, scope} = entry as Record<string, unknown>;
        if (id !== undefined) {
            if (typeof id !== 'string' || id === '') bad(`${at}.id must be a non-empty string`);
            if (ids.has(id as string)) bad(`${at}.id repeats '${String(id)}'`);
            ids.add(id as string);
        }
        if (typeof world !== 'string' || !Object.prototype.hasOwnProperty.call(WORLDS, world)) {
            return bad(
                `${at}.world '${String(world)}' is not a kind of world (${Object.keys(WORLDS).join(', ')})`,
            );
        }
        const rule = WORLDS[world as EffectWorld];
        if (!Array.isArray(access) || access.length === 0) {
            return bad(`${at}.access must be a non-empty list: a capability that gives no access is not one`);
        }
        const seen = new Set<string>();
        for (const a of access) {
            if (typeof a !== 'string' || rule.access.indexOf(a as EffectAccess) === -1) {
                bad(`${at}.access '${String(a)}' is not admitted by ${world} (${rule.access.join(', ')})`);
            }
            if (seen.has(a)) bad(`${at}.access repeats '${a}'`);
            seen.add(a);
        }
        if (!isRecord(scope))
            return bad(`${at}.scope must be {${rule.member ?? 'unscoped'}: ...} or {unscoped: '<why>'}`);
        const members = Object.keys(scope);
        if (members.length !== 1) bad(`${at}.scope must have exactly one member, received ${members.length}`);
        const member = members[0];
        if (member === 'unscoped') {
            const why = scope.unscoped;
            if (typeof why !== 'string' || why.trim() === '') {
                bad(`${at}.scope.unscoped must say why the scope is not known, in words`);
            }
        } else {
            if (member !== rule.member) {
                bad(
                    `${at}.scope member '${member}' is not ${world}'s: ` +
                        (rule.member
                            ? `'${rule.member}' or 'unscoped'`
                            : `${world} has no scope member, only 'unscoped'`),
                );
            }
            const places = scope[member];
            if (!Array.isArray(places) || places.length === 0) {
                bad(
                    `${at}.scope.${member} must be a non-empty list: an empty list is refused, never read as everything`,
                );
            }
            const placeSeen = new Set<string>();
            for (const p of places as unknown[]) {
                if (typeof p !== 'string' || p === '')
                    bad(`${at}.scope.${member} holds a place that is not a non-empty string`);
                if (placeSeen.has(p as string)) bad(`${at}.scope.${member} repeats '${String(p)}'`);
                placeSeen.add(p as string);
                if (rule.closed && rule.closed.indexOf(p as string) === -1) {
                    bad(`${at}.scope.${member} '${String(p)}' is not one of ${rule.closed.join(', ')}`);
                }
                if (world === 'files') {
                    const pattern = p as string;
                    if (pattern.indexOf('\\') !== -1)
                        bad(`${at}.scope.paths '${pattern}' uses a backslash: write '/'`);
                    if (pattern.split('/').some(s => s === '..' || s === '.')) {
                        bad(
                            `${at}.scope.paths '${pattern}' has a '.' or '..' segment: a pattern names places under the root`,
                        );
                    }
                }
            }
        }
        return Object.freeze({
            ...(id !== undefined ? {id: id as string} : {}),
            world: world as EffectWorld,
            access: Object.freeze([...(access as EffectAccess[])].sort()),
            scope: Object.freeze(
                member === 'unscoped'
                    ? {unscoped: scope.unscoped as string}
                    : {[member]: Object.freeze([...(scope[member] as string[])])},
            ) as EffectScope,
        });
    });
    return Object.freeze(out);
}

/** The declaration as plain JSON, for a snapshot: what was declared, in the normal form. */
export function effectsToJSON(effects: ReadonlyArray<NormalEffect>): ReadonlyArray<EffectCapability> {
    return effects.map(e => {
        const member = Object.keys(e.scope)[0];
        const value = (e.scope as Record<string, unknown>)[member];
        return {
            ...(e.id !== undefined ? {id: e.id} : {}),
            world: e.world,
            access: [...e.access],
            scope: {[member]: Array.isArray(value) ? [...value] : value} as EffectScope,
        };
    });
}

// ---------------------------------------------------------------------------
// Scope matching
// ---------------------------------------------------------------------------

const GLOBS = new Map<string, RegExp>();

/**
 * A path pattern as a matcher over a root-relative, `/`-separated real path (DEC-139 item 5): `*` is any run of
 * characters within one segment, `?` one such character, `**` as a whole segment any number of segments (none
 * included), a trailing `/` everything under it. A leading `/` anchors at the root, which every pattern is anyway.
 * Case is significant: the path matched is the resolved real one, in the case the file system reports.
 */
function glob(pattern: string): RegExp {
    const cached = GLOBS.get(pattern);
    if (cached) return cached;
    let p = pattern.replace(/^\/+/, '');
    if (p.endsWith('/')) p += '**';
    let re = '';
    for (let i = 0; i < p.length;) {
        if (p.startsWith('**', i)) {
            const start = i === 0 || p[i - 1] === '/';
            const next = p[i + 2];
            if (start && next === '/') {
                re += '(?:[^/]+/)*';
                i += 3;
                continue;
            }
            if (start && next === undefined) {
                re += '.*';
                i += 2;
                continue;
            }
            re += '[^/]*';
            i += 2;
            continue;
        }
        const c = p[i];
        if (c === '*') re += '[^/]*';
        else if (c === '?') re += '[^/]';
        else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        i += 1;
    }
    const compiled = new RegExp(`^${re}$`);
    GLOBS.set(pattern, compiled);
    return compiled;
}

/** Whether a declared host (`host` or `host:port`) reaches the place `host:port` (or `host` when no port is known). */
function hostMatches(declared: string, place: string): boolean {
    const d = declared.toLowerCase();
    if (d.indexOf(':') !== -1) return d === place;
    const colon = place.lastIndexOf(':');
    return (colon === -1 ? place : place.slice(0, colon)) === d;
}

/** One use of a capability: what it did, where, through which operation. */
export interface EffectUse {
    readonly world: EffectWorld;
    readonly access: EffectAccess;
    /**
     * The place: a root-relative real path for `files` (`undefined` when it resolves outside the capability's root),
     * `host:port` for `network`, a variable name, a log channel, `wall`/`monotonic`, `seeded`/`cryptographic`.
     */
    readonly place: string | undefined;
    /** The capability operation, such as `files.write`. */
    readonly operation: string;
}

function scopeAllows(effect: NormalEffect, use: EffectUse): boolean {
    // A files place outside the capability's root is outside every scope: the capability reaches only its root.
    if (use.world === 'files' && use.place === undefined) return false;
    if ('unscoped' in effect.scope) return true;
    const member = Object.keys(effect.scope)[0];
    const places = (effect.scope as Record<string, ReadonlyArray<string>>)[member];
    const place = use.place as string;
    if (use.world === 'files') return places.some(p => glob(p).test(place));
    if (use.world === 'network' || use.world === 'service') return places.some(p => hostMatches(p, place));
    return places.indexOf(place) !== -1;
}

/** Whether the declared set permits one use: same world, the access given, the place in scope. */
export function permits(effects: ReadonlyArray<NormalEffect>, use: EffectUse): boolean {
    return effects.some(
        e => e.world === use.world && e.access.indexOf(use.access) !== -1 && scopeAllows(e, use),
    );
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

/**
 * A file system rooted at one directory. Paths are relative to the root (or absolute); `locate` resolves one to its
 * real path, symbolic links and junctions resolved first (DEC-139 item 5), and returns it relative to the root's real
 * path with `/` separators, or `undefined` when it lies outside the root. A path that does not exist yet resolves
 * through its nearest existing ancestor. `write` to a path that exists is a `write`; to one that does not, a `create`.
 */
export interface FilesCapability {
    locate(path: string): string | undefined;
    exists(path: string): boolean;
    read(path: string): Promise<string>;
    readSync(path: string): string;
    write(path: string, data: string): Promise<void>;
    writeSync(path: string, data: string): void;
    remove(path: string): Promise<void>;
    removeSync(path: string): void;
}

/** Time: `now()` reads the `wall` clock (milliseconds since the epoch), `monotonic()` the `monotonic` one. */
export interface ClockCapability {
    now(): number;
    monotonic(): number;
}

/** A random source: `next()` draws a number in [0, 1) from it. `source` says which kind of source it is. */
export interface RandomnessCapability {
    readonly source: 'seeded' | 'cryptographic';
    next(): number;
}

/** Environment variables: `get` reads one, `set` writes one. */
export interface EnvironmentCapability {
    get(name: string): string | undefined;
    set(name: string, value: string): void;
}

/** What a network request sends. */
export interface NetworkRequest {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
}

/** What a network request received, read in full before it settles. */
export interface NetworkResponse {
    readonly status: number;
    readonly body: string;
}

/** The network: `request` sends to a host and receives its answer (both `send` and `receive`). */
export interface NetworkCapability {
    request(url: string, init?: NetworkRequest): Promise<NetworkResponse>;
}

/** Logs: `write` adds a line to a channel. */
export interface ObservabilityCapability {
    write(channel: string, message: string): void;
}

/**
 * The capability bag a step receives (DEC-139): one member per kind of world adorn can guard, each optional. A bag
 * passed to a contracted step must come from {@link capabilities}; a plain object is not recognised, so its uses are
 * not seen.
 */
export interface Capabilities {
    readonly files?: FilesCapability;
    readonly clock?: ClockCapability;
    readonly randomness?: RandomnessCapability;
    readonly environment?: EnvironmentCapability;
    readonly network?: NetworkCapability;
    readonly observability?: ObservabilityCapability;
}

const OPERATIONS: Readonly<Record<keyof Capabilities, ReadonlyArray<string>>> = {
    files: ['locate', 'exists', 'read', 'readSync', 'write', 'writeSync', 'remove', 'removeSync'],
    clock: ['now', 'monotonic'],
    randomness: ['next'],
    environment: ['get', 'set'],
    network: ['request'],
    observability: ['write'],
};

/** Process-global (DEC-095): a bag made by one loaded copy of adorn is recognised by another. */
const BAGS = globalSlot('effects', () => ({
    bags: new WeakSet<object>(),
    /** A guarded bag's innermost raw bag, for the guard's own queries (`locate`, `exists`), which are not uses. */
    raw: new WeakMap<object, Capabilities>(),
}));

/**
 * Make a capability bag a contracted step can be handed (DEC-139). Every member must be a capability adorn knows
 * (`files`, `clock`, `randomness`, `environment`, `network`, `observability`) with each of its operations; the bag is
 * frozen. A call to a step whose contract declares `effects` checks every use of a bag argument against the
 * declaration.
 */
export function capabilities<C extends Capabilities>(bag: C): C {
    if (!isRecord(bag)) throw new TypeError('capabilities: expected an object of capabilities (DEC-139)');
    for (const key of Object.keys(bag)) {
        const ops = OPERATIONS[key as keyof Capabilities];
        if (!ops) {
            throw new TypeError(
                `capabilities: '${key}' is not a capability adorn guards (${Object.keys(OPERATIONS).join(', ')}) (DEC-139)`,
            );
        }
        const cap = (bag as Record<string, unknown>)[key];
        if (!cap || typeof cap !== 'object')
            throw new TypeError(`capabilities: ${key} must be an object (DEC-139)`);
        for (const op of ops) {
            if (typeof (cap as Record<string, unknown>)[op] !== 'function') {
                throw new TypeError(`capabilities: ${key}.${op} must be a function (DEC-139)`);
            }
        }
        if (key === 'randomness') {
            const source = (cap as {source?: unknown}).source;
            if (source !== 'seeded' && source !== 'cryptographic') {
                throw new TypeError(
                    "capabilities: randomness.source must be 'seeded' or 'cryptographic' (DEC-139)",
                );
            }
        }
    }
    const made = Object.freeze({...bag});
    BAGS.bags.add(made);
    return made as C;
}

/** Whether `value` is a bag made by {@link capabilities} (or a guarded copy of one). */
export function isCapabilities(value: unknown): value is Capabilities {
    return !!value && typeof value === 'object' && BAGS.bags.has(value as object);
}

function rawOf(bag: Capabilities): Capabilities {
    return BAGS.raw.get(bag) ?? bag;
}

// ---------------------------------------------------------------------------
// The frame: one call's guard
// ---------------------------------------------------------------------------

/** Why a use is a violation. */
export type EffectViolationReason = 'undeclared' | 'unfinished' | 'after-step';

/** One violation of the frame, in the order it happened. */
export interface EffectViolation {
    readonly use: EffectUse;
    readonly reason: EffectViolationReason;
    /** `true` when the reaction threw, so the use was not done. */
    refused: boolean;
    /** `true` once the violation has been reported (routed, or turned into a verdict). */
    reported: boolean;
}

/**
 * What happens at a violation, chosen by the path: the enforcing paths route it through the violation policy (a
 * throw refuses the use; `'warn'` lets it go ahead, logged); `contract.checked` refuses it. Throw to refuse.
 */
export type EffectReaction = (violation: EffectViolation) => void;

/**
 * One call's frame: the declared set, a guarded copy of each capability bag it was handed, the log of every use, the
 * violations, and the uses still pending. Built per call, so two interleaved calls never share one (DEC-027).
 */
export class EffectFrame {
    readonly uses: EffectUse[] = [];
    readonly violations: EffectViolation[] = [];
    private readonly pending = new Set<EffectUse>();
    private closed = false;

    constructor(
        readonly declared: ReadonlyArray<NormalEffect>,
        private readonly react: EffectReaction,
    ) {}

    /** The arguments with every capability bag replaced by a guarded copy (a new array). */
    guardArgs(args: ReadonlyArray<unknown>): unknown[] {
        return args.map(a => (isCapabilities(a) ? this.guard(a) : a));
    }

    /**
     * Settle the frame: every use still pending did not finish in the step and is a violation (not yet reported); a
     * use after this is a violation too, reported through the reaction when it happens.
     */
    close(): void {
        if (this.closed) return;
        this.closed = true;
        for (const use of this.pending)
            this.violations.push({use, reason: 'unfinished', refused: false, reported: false});
        this.pending.clear();
    }

    private violate(use: EffectUse, reason: EffectViolationReason): void {
        const v: EffectViolation = {use, reason, refused: false, reported: true};
        this.violations.push(v);
        try {
            this.react(v);
        } catch (error) {
            v.refused = true;
            throw error;
        }
    }

    private check(uses: ReadonlyArray<EffectUse>): void {
        for (const use of uses) {
            this.uses.push(use);
            if (this.closed) this.violate(use, 'after-step');
            else if (!permits(this.declared, use)) this.violate(use, 'undeclared');
        }
    }

    private runSync<T>(uses: ReadonlyArray<EffectUse>, perform: () => T): T {
        this.check(uses);
        return perform();
    }

    private runAsync<T>(uses: ReadonlyArray<EffectUse>, perform: () => Promise<T>): Promise<T> {
        try {
            this.check(uses);
        } catch (error) {
            return Promise.reject(error);
        }
        const marker = uses[0];
        this.pending.add(marker);
        let started: Promise<T>;
        try {
            started = Promise.resolve(perform());
        } catch (error) {
            this.pending.delete(marker);
            return Promise.reject(error);
        }
        return started.then(
            value => {
                this.pending.delete(marker);
                return value;
            },
            error => {
                this.pending.delete(marker);
                throw error;
            },
        );
    }

    private guard(bag: Capabilities): Capabilities {
        const base = rawOf(bag);
        const out: Record<string, unknown> = {};
        const use = (
            world: EffectWorld,
            access: EffectAccess,
            place: string | undefined,
            operation: string,
        ) => Object.freeze({world, access, place, operation});
        const text = (value: unknown, what: string): string => {
            if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
            return value;
        };
        if (bag.files) {
            const f = bag.files;
            const raw = base.files as FilesCapability;
            const place = (p: unknown, op: string) => raw.locate(text(p, `files.${op}: the path`));
            // Writes semantics (DEC-139): changing a place that exists is `write`, making one is `create`.
            const changing = (p: unknown) =>
                raw.exists(text(p, 'files.write: the path')) ? 'write' : 'create';
            out.files = Object.freeze({
                locate: (p: string) =>
                    this.runSync([use('files', 'read', place(p, 'locate'), 'files.locate')], () =>
                        f.locate(p),
                    ),
                exists: (p: string) =>
                    this.runSync([use('files', 'read', place(p, 'exists'), 'files.exists')], () =>
                        f.exists(p),
                    ),
                read: (p: string) =>
                    this.runAsync([use('files', 'read', place(p, 'read'), 'files.read')], () => f.read(p)),
                readSync: (p: string) =>
                    this.runSync([use('files', 'read', place(p, 'readSync'), 'files.readSync')], () =>
                        f.readSync(p),
                    ),
                write: (p: string, d: string) =>
                    this.runAsync([use('files', changing(p), place(p, 'write'), 'files.write')], () =>
                        f.write(p, d),
                    ),
                writeSync: (p: string, d: string) =>
                    this.runSync([use('files', changing(p), place(p, 'writeSync'), 'files.writeSync')], () =>
                        f.writeSync(p, d),
                    ),
                remove: (p: string) =>
                    this.runAsync([use('files', 'delete', place(p, 'remove'), 'files.remove')], () =>
                        f.remove(p),
                    ),
                removeSync: (p: string) =>
                    this.runSync([use('files', 'delete', place(p, 'removeSync'), 'files.removeSync')], () =>
                        f.removeSync(p),
                    ),
            } satisfies FilesCapability);
        }
        if (bag.clock) {
            const c = bag.clock;
            out.clock = Object.freeze({
                now: () => this.runSync([use('clock', 'read', 'wall', 'clock.now')], () => c.now()),
                monotonic: () =>
                    this.runSync([use('clock', 'read', 'monotonic', 'clock.monotonic')], () => c.monotonic()),
            } satisfies ClockCapability);
        }
        if (bag.randomness) {
            const r = bag.randomness;
            const source = (base.randomness as RandomnessCapability).source;
            out.randomness = Object.freeze({
                source,
                next: () =>
                    this.runSync([use('randomness', 'read', source, 'randomness.next')], () => r.next()),
            } satisfies RandomnessCapability);
        }
        if (bag.environment) {
            const e = bag.environment;
            out.environment = Object.freeze({
                get: (name: string) =>
                    this.runSync(
                        [
                            use(
                                'environment',
                                'read',
                                text(name, 'environment.get: the name'),
                                'environment.get',
                            ),
                        ],
                        () => e.get(name),
                    ),
                set: (name: string, value: string) =>
                    this.runSync(
                        [
                            use(
                                'environment',
                                'write',
                                text(name, 'environment.set: the name'),
                                'environment.set',
                            ),
                        ],
                        () => e.set(name, value),
                    ),
            } satisfies EnvironmentCapability);
        }
        if (bag.network) {
            const n = bag.network;
            out.network = Object.freeze({
                request: (url: string, init?: NetworkRequest) => {
                    const place = hostPlace(text(url, 'network.request: the url'));
                    return this.runAsync(
                        [
                            use('network', 'send', place, 'network.request'),
                            use('network', 'receive', place, 'network.request'),
                        ],
                        () => n.request(url, init),
                    );
                },
            } satisfies NetworkCapability);
        }
        if (bag.observability) {
            const o = bag.observability;
            out.observability = Object.freeze({
                write: (channel: string, message: string) =>
                    this.runSync(
                        [
                            use(
                                'observability',
                                'write',
                                text(channel, 'observability.write: the channel'),
                                'observability.write',
                            ),
                        ],
                        () => o.write(channel, message),
                    ),
            } satisfies ObservabilityCapability);
        }
        const guarded = Object.freeze(out) as Capabilities;
        BAGS.bags.add(guarded);
        BAGS.raw.set(guarded, base);
        return guarded;
    }
}

/** `host:port` of a URL, the port made explicit for `http`/`https`; the host alone when no port is known. */
function hostPlace(url: string): string {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new TypeError('network.request: the url is not an absolute URL');
    }
    const host = parsed.hostname.toLowerCase();
    const port =
        parsed.port || (parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '');
    return port ? `${host}:${port}` : host;
}

// ---------------------------------------------------------------------------
// Facts and messages
// ---------------------------------------------------------------------------

/** Places from a closed vocabulary (clocks, random sources) are not data; every other place is redacted by default. */
const shownPlace = (use: EffectUse): string => {
    if (use.place === undefined) return use.world === 'files' ? 'outside the root' : REDACTED;
    if (use.world === 'clock' || use.world === 'randomness') return use.place;
    return getValueDisclosure() === 'all' ? use.place : REDACTED;
};

/** What the declaration allows in one world, in words: the expectation a violation reports. */
export function describeDeclared(effects: ReadonlyArray<NormalEffect>, world: EffectWorld): string {
    if (effects.length === 0) return 'no effects';
    const inWorld = effects.filter(e => e.world === world);
    if (inWorld.length === 0) return `no ${world} effect`;
    return inWorld
        .map(e => {
            const member = Object.keys(e.scope)[0];
            const where =
                member === 'unscoped'
                    ? 'unscoped'
                    : `${member} ${((e.scope as Record<string, ReadonlyArray<string>>)[member] ?? []).join(', ')}`;
            return `${world} ${e.access.join('/')} (${where})`;
        })
        .join('; ');
}

const CONSTRAINT: Readonly<Record<EffectViolationReason, string>> = {
    undeclared: 'undeclaredEffect',
    unfinished: 'unfinishedEffect',
    'after-step': 'effectAfterStep',
};

/** The value-free facts of an effects violation: blamed on the callee, at guard trust (it is never stripped). */
export function effectFacts(v: EffectViolation, declared: ReadonlyArray<NormalEffect>): ViolationFacts {
    return {
        constraint: CONSTRAINT[v.reason],
        kind: 'generic',
        params: {
            world: v.use.world,
            access: v.use.access,
            operation: v.use.operation,
            place: shownPlace(v.use),
        },
        expectation: describeDeclared(declared, v.use.world),
        parameterIndex: RETURN_INDEX,
        trust: 'guard',
        blame: 'callee',
    };
}

/** The message an effects violation is reported with. The place is redacted unless disclosure is on. */
export function effectMessage(
    v: EffectViolation,
    declared: ReadonlyArray<NormalEffect>,
    site: string,
): string {
    const {world, access, operation} = v.use;
    const what = `${world} ${access} at ${shownPlace(v.use)} (${operation})`;
    const allowed = describeDeclared(declared, world);
    if (v.reason === 'unfinished') {
        return `Effect not finished in the step: ${site} left ${what} pending when it settled (DEC-139)`;
    }
    if (v.reason === 'after-step') {
        return `Effect after the step: ${site} used ${what} after it settled (DEC-139)`;
    }
    return `Effect not declared: ${site} used ${what}; the contract declares ${allowed} (DEC-139)`;
}

// ---------------------------------------------------------------------------
// Decorated methods: what each declares, for the snapshot
// ---------------------------------------------------------------------------

const METHODS = globalSlot(
    'effects-methods',
    () => new WeakMap<object, Map<PropertyKey, ReadonlyArray<NormalEffect>>>(),
);

/** Record the effects `@Effects` declared on `target[key]` (the prototype, or the class for a static). */
export function recordMethodEffects(
    target: object,
    key: PropertyKey,
    effects: ReadonlyArray<NormalEffect>,
): void {
    let byKey = METHODS.get(target);
    if (!byKey) {
        byKey = new Map();
        METHODS.set(target, byKey);
    }
    byKey.set(key, effects);
}

/**
 * The effects declared on the method in force at `target[key]`: those of the nearest object on the chain that owns
 * the key, or `undefined` when that object declared none (an override without `@Effects` states nothing).
 */
export function methodEffectsInForce(
    target: object,
    key: PropertyKey,
): ReadonlyArray<NormalEffect> | undefined {
    for (let cursor: object | null = target; cursor !== null; cursor = Object.getPrototypeOf(cursor)) {
        const recorded = METHODS.get(cursor)?.get(key);
        if (recorded) return recorded;
        if (Object.prototype.hasOwnProperty.call(cursor, key)) return undefined;
    }
    return undefined;
}
