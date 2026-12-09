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
 * capability bag (`files`, `clock`, `randomness`, `environment`, `network`, `observability`, and since DEC-143 `rows`,
 * `service`, `messages`, `secrets`, `programs`, `memory`, `person`) its caller passes as an argument, made with
 * {@link capabilities}. `device` and `component` have no capability, and a declaration of either is refused
 * (`not-enforced`, DEC-143). Each call gets its own guarded copy of every bag argument, which checks
 * each use against the declared set before doing it, and logs it; the guard is in place before the preconditions and
 * `old` captures run. A bag, or a member of one, reachable from the arguments or `this` other than as a direct
 * argument cannot be guarded, so the call fails before it runs (DEC-142). A use outside the set is a violation of the
 * `effects` band, blamed on the callee, with writes semantics: a write to an undeclared place is a violation even when
 * it writes back what was there. A use still pending when the call settles did not finish in the step, and is a
 * violation too. Code that reaches the world without a capability (an `import 'fs'`) is not seen: closing those
 * channels is a lint's job, and a step that holds such an escape hatch has an unknown effect set, never an empty one.
 *
 * The band runs at every trust level and is never stripped (DEC-139 item 1). The `'warn'` policy or a suppressing
 * handler softens the reaction (the use goes ahead, logged), never the verdict (item 2).
 */

import {globalSlot} from './singletons';
import {asGuardProbe} from './callRecorder';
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
    | 'objects'
    | 'people';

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
    /**
     * Why adorn does not enforce this world (DEC-143): a capability over it is refused at declaration
     * (`not-enforced`), never accepted with no check behind it.
     */
    readonly notEnforced?: string;
}

const PLACES: ReadonlyArray<EffectAccess> = ['create', 'delete', 'read', 'write'];
const TALK: ReadonlyArray<EffectAccess> = ['receive', 'send'];

const WORLDS: Readonly<Record<EffectWorld, WorldRule>> = {
    files: {access: PLACES, member: 'paths'},
    rows: {access: PLACES, member: 'tables'},
    service: {access: TALK, member: 'hosts'},
    network: {access: TALK, member: 'hosts'},
    messages: {access: TALK, member: 'channels'},
    device: {
        access: PLACES,
        // Hence DEC-168 gave a device a scope member (`devices`); no operation says what a device use is (no adapter
        // reaches one, Hence GAP-170 (3)), so the refusal stands (DEC-144).
        notEnforced:
            'Hence names no operation for a device (no adapter reaches one, Hence GAP-170), so adorn has no device ' +
            'capability whose uses it could check',
    },
    clock: {access: ['read'], member: 'clocks', closed: ['monotonic', 'wall']},
    observability: {access: ['write'], member: 'channels'},
    person: {access: TALK, member: 'people'},
    environment: {access: ['read', 'write'], member: 'variables'},
    secrets: {access: ['read'], member: 'names'},
    randomness: {access: ['read'], member: 'sources', closed: ['cryptographic', 'seeded']},
    programs: {access: ['run'], member: 'executables'},
    memory: {access: PLACES, member: 'objects'},
    component: {
        access: TALK,
        notEnforced:
            'a step reaches a component beneath it by calling it, and that call is judged by the frame of the step it calls; ' +
            'how a step would name a component it talks to through the bag is not decided (Hence DEC-168 names its ' +
            'places, components, but not how a step reaches one other than by calling it), so adorn has no ' +
            'component capability whose uses it could check',
    },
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
        // A world adorn cannot check is refused, not accepted with nothing behind it (DEC-143): a declaration that
        // claimed it would read as enforced.
        if (rule.notEnforced) {
            throw new TypeError(
                `${where}: effects${at}.world '${world}' is not enforced by adorn (not-enforced): ${rule.notEnforced} (DEC-143)`,
            );
        }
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

/**
 * A host as `{host, port}`: `host` lower-cased, an IPv6 address in brackets as a URL writes it (`[::1]`), `port`
 * absent when none is given. A bracketed address may carry a port (`[::1]:8080`); an unbracketed one with more than
 * one `:` is an IPv6 address without a port (`::1`) (DEC-142).
 */
function splitHost(text: string): {readonly host: string; readonly port?: string} {
    const s = text.toLowerCase();
    if (s.startsWith('[')) {
        const close = s.indexOf(']');
        if (close !== -1) {
            const rest = s.slice(close + 1);
            const host = ipv6(s.slice(0, close + 1));
            return rest.startsWith(':') ? {host, port: rest.slice(1)} : {host};
        }
    }
    const colons = s.split(':').length - 1;
    if (colons > 1) return {host: ipv6(`[${s}]`)};
    if (colons === 1) {
        const colon = s.indexOf(':');
        return {host: s.slice(0, colon), port: s.slice(colon + 1)};
    }
    return {host: s};
}

/** An IPv6 address in the form a URL gives it (`[0:0:0:0:0:0:0:1]` is `[::1]`), or as written when it is not one. */
function ipv6(bracketed: string): string {
    try {
        return new URL(`http://${bracketed}/`).hostname;
    } catch {
        return bracketed;
    }
}

/** Whether a declared host (`host` or `host:port`) reaches the place `host:port` (or `host` when no port is known). */
function hostMatches(declared: string, place: string): boolean {
    const d = splitHost(declared);
    const p = splitHost(place);
    if (d.host !== p.host) return false;
    return d.port === undefined || d.port === p.port;
}

/** One use of a capability: what it did, where, through which operation. */
export interface EffectUse {
    /** `'any'` for a capability found where it cannot be guarded (DEC-142): any use of it would be unseen. */
    readonly world: EffectWorld | 'any';
    readonly access: EffectAccess | 'any';
    /**
     * The place: a root-relative real path for `files` (`undefined` when it resolves outside the capability's root),
     * `host:port` for `network`, a variable name, a log channel, `wall`/`monotonic`, `seeded`/`cryptographic`; for
     * an unguarded capability, where in the call it was found (`argument 0.caps`, `this.caps`).
     */
    readonly place: string | undefined;
    /** The capability operation, such as `files.write`. */
    readonly operation: string;
    /** The environment's names ignore case (Windows), so a variable is matched without it (DEC-142). */
    readonly caseless?: true;
}

function scopeAllows(effect: NormalEffect, use: EffectUse): boolean {
    // A files place outside the capability's root is outside every scope, `unscoped` included: the files world a
    // capability gives is its root, chosen by the caller who made it (DEC-139 decision 5, DEC-142).
    if (use.world === 'files' && use.place === undefined) return false;
    if ('unscoped' in effect.scope) return true;
    const member = Object.keys(effect.scope)[0];
    const places = (effect.scope as Record<string, ReadonlyArray<string>>)[member];
    const place = use.place as string;
    if (use.world === 'files') return places.some(p => glob(p).test(place));
    if (use.world === 'network' || use.world === 'service') return places.some(p => hostMatches(p, place));
    if (use.caseless) return places.some(p => p.toUpperCase() === place.toUpperCase());
    return places.indexOf(place) !== -1;
}

/** Whether the declared set permits one use: same world, the access given, the place in scope. */
export function permits(effects: ReadonlyArray<NormalEffect>, use: EffectUse): boolean {
    return effects.some(
        e =>
            e.world === use.world &&
            use.access !== 'any' &&
            e.access.indexOf(use.access) !== -1 &&
            scopeAllows(e, use),
    );
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

/**
 * How a write may change the world (DEC-142): `'create'` makes a file and fails if one is there; `'write'` changes a
 * file that is there and fails if none is. A guarded bag passes the access it judged, so the place cannot change
 * between the judgement and the write (a second concurrent create fails).
 */
export type FileWriteMode = 'create' | 'write';

/**
 * A file system rooted at one directory. Paths are relative to the root (or absolute); `locate` resolves one to its
 * real path, symbolic links and junctions resolved first (DEC-139 item 5), and returns it relative to the root's real
 * path with `/` separators, or `undefined` when it lies outside the root. A path that does not exist yet resolves
 * through its nearest existing ancestor. `locateEntry` is the place of the entry a path names: its parent resolved,
 * its final name kept, so a link is its own place, not its target's (what `remove` takes away, DEC-142). `write` to a
 * path that exists is a `write`; to one that does not, a `create`; `mode` makes the write fail when the path is not
 * as judged.
 */
export interface FilesCapability {
    locate(path: string): string | undefined;
    locateEntry(path: string): string | undefined;
    exists(path: string): boolean;
    read(path: string): Promise<string>;
    readSync(path: string): string;
    write(path: string, data: string, mode?: FileWriteMode): Promise<void>;
    writeSync(path: string, data: string, mode?: FileWriteMode): void;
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

/**
 * Environment variables: `get` reads one, `set` writes one. `namesIgnoreCase` says the environment's names ignore
 * case (Windows), so a declared `PATH` reaches `Path` (DEC-142); absent, names are matched exactly.
 */
export interface EnvironmentCapability {
    readonly namesIgnoreCase?: boolean;
    get(name: string): string | undefined;
    set(name: string, value: string): void;
}

/** What a network request sends. */
export interface NetworkRequest {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
}

/**
 * What a network request received, read in full before it settles. A redirect is not followed (DEC-142): its status
 * (3xx) comes back with `location`, and a step that follows it makes a new request, checked against its hosts.
 */
export interface NetworkResponse {
    readonly status: number;
    readonly body: string;
    readonly location?: string;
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
 * Tables of rows (DEC-143): the place is the table. `get` and `query` read; `remove` deletes a row. `put` with a mode
 * changes a row that is there (`'write'`) or makes one that is not (`'create'`), and the implementation must fail when
 * the row is not as stated; `put` with no mode may do either, so it is judged as both (`create` and `write`), as
 * Hence's `table.put` declares both. Keys, rows and filters are the implementation's: the guard reads only the table.
 */
export interface RowsCapability {
    get(table: string, key: unknown): Promise<unknown>;
    query(table: string, filter?: unknown): Promise<ReadonlyArray<unknown>>;
    put(table: string, key: unknown, row: unknown, mode?: FileWriteMode): Promise<void>;
    remove(table: string, key: unknown): Promise<void>;
}

/**
 * A remote service (DEC-143): `request` sends to a host and receives its answer (`send` and `receive`), judged by
 * `host:port` as the network is. The same shape as {@link NetworkCapability}; a separate world in Hence's vocabulary.
 */
export type ServiceCapability = NetworkCapability;

/** Message channels (DEC-143): `send` puts a message on a channel, `receive` takes the next one (or none). */
export interface MessagesCapability {
    send(channel: string, message: string): Promise<void>;
    receive(channel: string): Promise<string | undefined>;
}

/** Secrets (DEC-143): `read` returns a named secret. The place is the name, matched exactly; the value is never logged. */
export interface SecretsCapability {
    read(name: string): Promise<string>;
}

/** What a program run gave back: its exit status (`null` when a signal ended it) and its output. */
export interface ProgramResult {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

/**
 * Other programs (DEC-143): `run` starts an executable with arguments and waits for it to end. The place is the
 * executable exactly as the step names it (`git`, not the file it resolves to). What the program itself does is not
 * seen: the run is the use.
 */
export interface ProgramsCapability {
    run(executable: string, args: ReadonlyArray<string>): Promise<ProgramResult>;
}

/**
 * Shared state objects (DEC-143), in the process: `has` and `read` read one, `write` changes it (`'write'`) or makes
 * it (`'create'`), `remove` deletes it. Writes semantics as for files: with no mode the access is judged by whether the
 * object is there, and the write is done in the mode judged, so the implementation must fail when it is not as stated.
 */
export interface MemoryCapability {
    has(object: string): boolean;
    read(object: string): unknown;
    write(object: string, value: unknown, mode?: FileWriteMode): void;
    remove(object: string): void;
}

/**
 * A person (DEC-143, DEC-144): `send` tells them something, `receive` takes what they say. The place is the person,
 * named in the words the contract's `people` scope uses (Hence DEC-168), matched exactly.
 */
export interface PersonCapability {
    send(person: string, message: string): Promise<void>;
    receive(person: string): Promise<string>;
}

/**
 * The capability bag a step receives (DEC-139): one member per kind of world adorn can guard, each optional. A bag
 * passed to a contracted step must come from {@link capabilities}; a plain object is not recognised, so its uses are
 * not seen. It is guarded only as a direct argument: a bag (or one of its members) found anywhere else in the call's
 * arguments or on `this` fails the call (DEC-142). `device` and `component` have no member: adorn refuses to declare
 * them (DEC-143).
 */
export interface Capabilities {
    readonly files?: FilesCapability;
    readonly clock?: ClockCapability;
    readonly randomness?: RandomnessCapability;
    readonly environment?: EnvironmentCapability;
    readonly network?: NetworkCapability;
    readonly observability?: ObservabilityCapability;
    readonly rows?: RowsCapability;
    readonly service?: ServiceCapability;
    readonly messages?: MessagesCapability;
    readonly secrets?: SecretsCapability;
    readonly programs?: ProgramsCapability;
    readonly memory?: MemoryCapability;
    readonly person?: PersonCapability;
}

const OPERATIONS: Readonly<Record<keyof Capabilities, ReadonlyArray<string>>> = {
    files: [
        'locate',
        'locateEntry',
        'exists',
        'read',
        'readSync',
        'write',
        'writeSync',
        'remove',
        'removeSync',
    ],
    clock: ['now', 'monotonic'],
    randomness: ['next'],
    environment: ['get', 'set'],
    network: ['request'],
    observability: ['write'],
    rows: ['get', 'query', 'put', 'remove'],
    service: ['request'],
    messages: ['send', 'receive'],
    secrets: ['read'],
    programs: ['run'],
    memory: ['has', 'read', 'write', 'remove'],
    person: ['send', 'receive'],
};

/**
 * The brand every bag carries, a non-enumerable own member of the frozen bag: `Symbol.for`, so a bag made by one
 * loaded copy of adorn is recognised by another (DEC-095). It holds no reference to anything; it cannot be taken off
 * a frozen bag, and forging it only gets an object guarded (DEC-142).
 */
const BRAND = Symbol.for('adorn.effects.bag.v1');

/**
 * A guarded bag's innermost raw bag, for the guard's own queries (`locate`, `locateEntry`, `exists`), which are not
 * uses. Module-private, never on `globalThis` (DEC-142): step code reaching it would hold an unguarded bag. A bag
 * guarded by another loaded copy of adorn is not in it, so that copy's guard answers the queries, as uses.
 */
const RAW = new WeakMap<object, Capabilities>();

/** The world of every capability object a bag holds (raw or guarded), to find one handed over outside its bag. */
const MEMBERS = new WeakMap<object, keyof Capabilities>();

/** Brand, freeze and register a bag. */
function seal(bag: Record<string, unknown>): Capabilities {
    Object.defineProperty(bag, BRAND, {value: true});
    for (const key of Object.keys(bag)) MEMBERS.set(bag[key] as object, key as keyof Capabilities);
    return Object.freeze(bag) as Capabilities;
}

/**
 * Make a capability bag a contracted step can be handed (DEC-139). Every member must be a capability adorn knows
 * (`files`, `clock`, `randomness`, `environment`, `network`, `observability`; DEC-143: `rows`, `service`, `messages`,
 * `secrets`, `programs`, `memory`, `person`) with each of its operations; the bag is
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
        if (key === 'environment') {
            const fold = (cap as {namesIgnoreCase?: unknown}).namesIgnoreCase;
            if (fold !== undefined && typeof fold !== 'boolean') {
                throw new TypeError('capabilities: environment.namesIgnoreCase must be a boolean (DEC-142)');
            }
        }
    }
    return seal({...bag}) as C;
}

/** Whether `value` is a bag made by {@link capabilities} (or a guarded copy of one). */
export function isCapabilities(value: unknown): value is Capabilities {
    if (!value || typeof value !== 'object') return false;
    const brand = Object.getOwnPropertyDescriptor(value, BRAND);
    return !!brand && brand.value === true;
}

function rawOf(bag: Capabilities): Capabilities {
    return RAW.get(bag) ?? bag;
}

/** The most objects one call's arguments and `this` are walked through looking for a bag (DEC-142). */
export const REACH_LIMIT = 100_000;

/** A bag, or a member of one, found where a call cannot guard it. */
interface Unguarded {
    readonly where: string;
    readonly world: EffectWorld | 'any';
    readonly why: 'bag' | 'member' | 'limit' | 'unreadable';
}

const segment = (key: PropertyKey): string =>
    typeof key === 'symbol'
        ? `[${String(key)}]`
        : /^[A-Za-z_$][\w$]*$/.test(key as string)
          ? `.${key as string}`
          : `[${JSON.stringify(key)}]`;

/**
 * Every bag, or member of one, reachable from a call's arguments and `this` other than as a direct argument
 * (DEC-142). Walks own data members (getters are not run) of objects and arrays, the entries of a Map or Set, with
 * cycles cut; a function's closure, a getter, a WeakMap and a private `#field` cannot be looked into. Past
 * {@link REACH_LIMIT} objects, or where an object cannot be read (a Proxy that throws), it cannot decide, and says so.
 */
function findUnguarded(args: ReadonlyArray<unknown>, self: unknown): Unguarded[] {
    const found: Unguarded[] = [];
    const seen = new Set<object>();
    const stack: Array<[unknown, string]> = [];
    let stopped = false;
    const note = (value: unknown, where: string): boolean => {
        if (isCapabilities(value)) {
            found.push({where, world: 'any', why: 'bag'});
            return true;
        }
        const world = MEMBERS.get(value as object);
        if (world) {
            found.push({where, world: world as EffectWorld, why: 'member'});
            return true;
        }
        return false;
    };
    args.forEach((a, i) => {
        if (!a || typeof a !== 'object' || isCapabilities(a)) return;
        if (!note(a, `argument ${i}`)) stack.push([a, `argument ${i}`]);
    });
    if (self && self !== globalThis && (typeof self === 'object' || typeof self === 'function')) {
        if (!note(self, 'this')) stack.push([self, 'this']);
    }
    while (stack.length && !stopped) {
        const [value, where] = stack.pop() as [object, string];
        if (seen.has(value)) continue;
        seen.add(value);
        if (seen.size > REACH_LIMIT) {
            found.push({where, world: 'any', why: 'limit'});
            stopped = true;
            break;
        }
        const visit = (child: unknown, at: string): void => {
            if (!child || typeof child !== 'object') return;
            if (!note(child, at) && !seen.has(child)) stack.push([child, at]);
        };
        try {
            if (value instanceof Map) {
                for (const [k, v] of value) {
                    visit(k, `${where} (a Map key)`);
                    visit(v, `${where} (a Map value)`);
                }
                continue;
            }
            if (value instanceof Set) {
                for (const v of value) visit(v, `${where} (a Set entry)`);
                continue;
            }
            if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Date) continue;
            for (const key of Reflect.ownKeys(value)) {
                const d = Object.getOwnPropertyDescriptor(value, key);
                if (d && 'value' in d) visit(d.value, `${where}${segment(key)}`);
            }
        } catch {
            found.push({where, world: 'any', why: 'unreadable'});
        }
    }
    return found;
}

// ---------------------------------------------------------------------------
// The frame: one call's guard
// ---------------------------------------------------------------------------

/**
 * Why a use is a violation. `'unguarded'` (DEC-142): the call was handed a bag, or a member of one, where it cannot
 * be guarded (inside an argument, or on `this`), so its uses would not be seen; the call fails before the step runs.
 */
export type EffectViolationReason = 'undeclared' | 'unfinished' | 'after-step' | 'unguarded';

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

    /**
     * The arguments with every capability bag replaced by a guarded copy (a new array). A bag, or a member of one,
     * reachable from an argument or from `self` (the call's `this`) other than as a direct argument cannot be
     * guarded: each is recorded as an `'unguarded'` violation, not yet reported, and the caller fails the call before
     * the step runs (DEC-142).
     */
    guardArgs(args: ReadonlyArray<unknown>, self?: unknown): unknown[] {
        for (const u of findUnguarded(args, self)) {
            const operation =
                u.why === 'limit'
                    ? `call (more than ${REACH_LIMIT} objects reachable: not decided)`
                    : u.why === 'unreadable'
                      ? 'call (an object that could not be read: not decided)'
                      : u.why === 'member'
                        ? 'call (a capability outside its bag)'
                        : 'call (a capability bag that is not a direct argument)';
            this.violations.push({
                use: Object.freeze({world: u.world, access: 'any', place: u.where, operation}),
                reason: 'unguarded',
                refused: false,
                reported: false,
            });
        }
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
            caseless?: boolean,
        ): EffectUse =>
            Object.freeze({world, access, place, operation, ...(caseless ? {caseless: true as const} : {})});
        const text = (value: unknown, what: string): string => {
            if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
            return value;
        };
        if (bag.files) {
            const f = bag.files;
            const raw = base.files as FilesCapability;
            // The guard's own probes of the raw bag are marked as such (Hence DEC-404), so a recording bag can tell them
            // from the step's uses.
            const place = (p: unknown, op: string) => {
                const given = text(p, `files.${op}: the path`);
                return asGuardProbe(`files.${op}`, () => raw.locate(given));
            };
            // What `remove` takes away is the entry the path names, a link itself rather than its target (DEC-142).
            const entry = (p: unknown, op: string) => {
                const given = text(p, `files.${op}: the path`);
                return asGuardProbe(`files.${op}`, () => raw.locateEntry(given));
            };
            // Writes semantics (DEC-139): changing a place that exists is `write`, making one is `create`. A mode the
            // step states is the access judged; either way the write is done in that mode, so it fails rather than
            // turn into the other access between the judgement and the write (DEC-142).
            const changing = (p: unknown, mode: unknown): FileWriteMode => {
                if (mode === 'create' || mode === 'write') return mode;
                if (mode !== undefined)
                    throw new TypeError("files.write: the mode must be 'create' or 'write'");
                const given = text(p, 'files.write: the path');
                return asGuardProbe('files.write', () => raw.exists(given)) ? 'write' : 'create';
            };
            out.files = Object.freeze({
                locate: (p: string) =>
                    this.runSync([use('files', 'read', place(p, 'locate'), 'files.locate')], () =>
                        f.locate(p),
                    ),
                locateEntry: (p: string) =>
                    this.runSync([use('files', 'read', entry(p, 'locateEntry'), 'files.locateEntry')], () =>
                        f.locateEntry(p),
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
                write: (p: string, d: string, mode?: FileWriteMode) => {
                    const access = changing(p, mode);
                    return this.runAsync([use('files', access, place(p, 'write'), 'files.write')], () =>
                        f.write(p, d, access),
                    );
                },
                writeSync: (p: string, d: string, mode?: FileWriteMode) => {
                    const access = changing(p, mode);
                    return this.runSync(
                        [use('files', access, place(p, 'writeSync'), 'files.writeSync')],
                        () => f.writeSync(p, d, access),
                    );
                },
                remove: (p: string) =>
                    this.runAsync([use('files', 'delete', entry(p, 'remove'), 'files.remove')], () =>
                        f.remove(p),
                    ),
                removeSync: (p: string) =>
                    this.runSync([use('files', 'delete', entry(p, 'removeSync'), 'files.removeSync')], () =>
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
            const fold = (base.environment as EnvironmentCapability).namesIgnoreCase === true;
            out.environment = Object.freeze({
                ...(fold ? {namesIgnoreCase: true} : {}),
                get: (name: string) =>
                    this.runSync(
                        [
                            use(
                                'environment',
                                'read',
                                text(name, 'environment.get: the name'),
                                'environment.get',
                                fold,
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
                                fold,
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
        // The worlds DEC-143 added. A use's place is the table, host, channel, name, executable, object or person
        // (DEC-144) the step names.
        const writing = (mode: unknown, op: string): FileWriteMode | undefined => {
            if (mode === undefined || mode === 'create' || mode === 'write') return mode;
            throw new TypeError(`${op}: the mode must be 'create' or 'write'`);
        };
        if (bag.rows) {
            const r = bag.rows;
            const table = (t: unknown, op: string) => text(t, `rows.${op}: the table`);
            out.rows = Object.freeze({
                get: (t: string, key: unknown) =>
                    this.runAsync([use('rows', 'read', table(t, 'get'), 'rows.get')], () => r.get(t, key)),
                query: (t: string, filter?: unknown) =>
                    this.runAsync([use('rows', 'read', table(t, 'query'), 'rows.query')], () =>
                        r.query(t, filter),
                    ),
                // With no mode the row may be made or changed, so both are judged (DEC-143); a stated mode is the
                // access judged, and the implementation fails when the row is not as stated.
                put: (t: string, key: unknown, row: unknown, mode?: FileWriteMode) => {
                    const place = table(t, 'put');
                    const stated = writing(mode, 'rows.put');
                    const accesses: EffectAccess[] = stated ? [stated] : ['create', 'write'];
                    return this.runAsync(
                        accesses.map(a => use('rows', a, place, 'rows.put')),
                        () => r.put(t, key, row, stated),
                    );
                },
                remove: (t: string, key: unknown) =>
                    this.runAsync([use('rows', 'delete', table(t, 'remove'), 'rows.remove')], () =>
                        r.remove(t, key),
                    ),
            } satisfies RowsCapability);
        }
        if (bag.service) {
            const s = bag.service;
            out.service = Object.freeze({
                request: (url: string, init?: NetworkRequest) => {
                    const place = hostPlace(text(url, 'service.request: the url'), 'service.request');
                    return this.runAsync(
                        [
                            use('service', 'send', place, 'service.request'),
                            use('service', 'receive', place, 'service.request'),
                        ],
                        () => s.request(url, init),
                    );
                },
            } satisfies ServiceCapability);
        }
        if (bag.messages) {
            const m = bag.messages;
            const channel = (c: unknown, op: string) => text(c, `messages.${op}: the channel`);
            out.messages = Object.freeze({
                send: (c: string, message: string) =>
                    this.runAsync([use('messages', 'send', channel(c, 'send'), 'messages.send')], () =>
                        m.send(c, message),
                    ),
                receive: (c: string) =>
                    this.runAsync(
                        [use('messages', 'receive', channel(c, 'receive'), 'messages.receive')],
                        () => m.receive(c),
                    ),
            } satisfies MessagesCapability);
        }
        if (bag.secrets) {
            const s = bag.secrets;
            out.secrets = Object.freeze({
                read: (name: string) =>
                    this.runAsync(
                        [use('secrets', 'read', text(name, 'secrets.read: the name'), 'secrets.read')],
                        () => s.read(name),
                    ),
            } satisfies SecretsCapability);
        }
        if (bag.programs) {
            const p = bag.programs;
            out.programs = Object.freeze({
                run: (executable: string, args: ReadonlyArray<string>) => {
                    const place = text(executable, 'programs.run: the executable');
                    if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) {
                        throw new TypeError('programs.run: the arguments must be a list of strings');
                    }
                    // The arguments are copied before the judgement, so the step cannot change them after it.
                    const fixed = Object.freeze([...args]);
                    return this.runAsync([use('programs', 'run', place, 'programs.run')], () =>
                        p.run(executable, fixed),
                    );
                },
            } satisfies ProgramsCapability);
        }
        if (bag.memory) {
            const m = bag.memory;
            const raw = base.memory as MemoryCapability;
            const object = (o: unknown, op: string) => text(o, `memory.${op}: the object`);
            out.memory = Object.freeze({
                has: (o: string) =>
                    this.runSync([use('memory', 'read', object(o, 'has'), 'memory.has')], () => m.has(o)),
                read: (o: string) =>
                    this.runSync([use('memory', 'read', object(o, 'read'), 'memory.read')], () => m.read(o)),
                // Writes semantics as for files (DEC-139, DEC-142): changing an object that is there is `write`,
                // making one is `create`; the write is done in the mode judged.
                write: (o: string, value: unknown, mode?: FileWriteMode) => {
                    const place = object(o, 'write');
                    const access =
                        writing(mode, 'memory.write') ??
                        (asGuardProbe('memory.write', () => raw.has(place)) ? 'write' : 'create');
                    return this.runSync([use('memory', access, place, 'memory.write')], () =>
                        m.write(o, value, access),
                    );
                },
                remove: (o: string) =>
                    this.runSync([use('memory', 'delete', object(o, 'remove'), 'memory.remove')], () =>
                        m.remove(o),
                    ),
            } satisfies MemoryCapability);
        }
        if (bag.person) {
            const p = bag.person;
            const whom = (w: unknown, op: string) => text(w, `person.${op}: the person`);
            out.person = Object.freeze({
                send: (person: string, message: string) =>
                    this.runAsync([use('person', 'send', whom(person, 'send'), 'person.send')], () =>
                        p.send(person, message),
                    ),
                receive: (person: string) =>
                    this.runAsync([use('person', 'receive', whom(person, 'receive'), 'person.receive')], () =>
                        p.receive(person),
                    ),
            } satisfies PersonCapability);
        }
        const guarded = seal(out);
        RAW.set(guarded, base);
        return guarded;
    }
}

/** `host:port` of a URL, the port made explicit for `http`/`https`; the host alone when no port is known. */
function hostPlace(url: string, operation = 'network.request'): string {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new TypeError(`${operation}: the url is not an absolute URL`);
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
    if (use.place === undefined) {
        if (use.world === 'files') return 'outside the root';
        return REDACTED;
    }
    if (use.world === 'clock' || use.world === 'randomness') return use.place;
    return getValueDisclosure() === 'all' ? use.place : REDACTED;
};

/** What the declaration allows in one world, in words: the expectation a violation reports. */
export function describeDeclared(effects: ReadonlyArray<NormalEffect>, world: EffectWorld | 'any'): string {
    if (effects.length === 0) return 'no effects';
    const inWorld = world === 'any' ? effects : effects.filter(e => e.world === world);
    if (inWorld.length === 0) return `no ${world} effect`;
    return inWorld
        .map(e => {
            const member = Object.keys(e.scope)[0];
            const where =
                member === 'unscoped'
                    ? 'unscoped'
                    : `${member} ${((e.scope as Record<string, ReadonlyArray<string>>)[member] ?? []).join(', ')}`;
            return `${e.world} ${e.access.join('/')} (${where})`;
        })
        .join('; ');
}

const CONSTRAINT: Readonly<Record<EffectViolationReason, string>> = {
    undeclared: 'undeclaredEffect',
    unfinished: 'unfinishedEffect',
    'after-step': 'effectAfterStep',
    unguarded: 'unguardedCapability',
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
    if (v.reason === 'unguarded') {
        return (
            `Capability not guarded: ${site} was handed a capability at ${shownPlace(v.use)} (${operation}); ` +
            `pass the bag made by capabilities() as a direct argument, so each use is checked against ${allowed} (DEC-142)`
        );
    }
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
