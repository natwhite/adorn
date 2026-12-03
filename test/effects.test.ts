/**
 * The frame rule (DEC-139) beyond the vectors: the reaction a policy may soften and the verdict it may not, the
 * trust levels the band ignores, the declaration's refusals, what an absent declaration means, the snapshot's
 * `effects` member and its diff, nested and interleaved steps, a use after the step, and what is not seen.
 */

import {
    Contracts,
    Effects,
    capabilities,
    contract,
    disableGuardEnforcement,
    setEnforcementMode,
    setValueDisclosure,
    setViolationPolicy,
} from '../index';
import type {Capabilities, EffectCapability} from '../index';
import {contractDiff, contractSnapshot} from '../src/Projections/contractDiff';
import {resetConfiguration} from '../src/Core/Configuration';
import {resetValueDisclosure} from '../src/Core/redaction';
import {memoryCapabilities, memoryWorld} from './fixtures/memoryCapabilities';

const RESULTS: EffectCapability[] = [
    {world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}},
];
const one = [Contracts.defined()];

afterEach(() => {
    resetConfiguration();
    resetValueDisclosure();
});

describe('a softened reaction never softens the verdict (DEC-139 item 2)', () => {
    const restore = (caps: Capabilities) => {
        const before = caps.files!.readSync('other/x');
        caps.files!.writeSync('other/x', 'changed');
        caps.files!.writeSync('other/x', before);
        return 'done';
    };

    it('a suppressing handler lets a write then restore go ahead, and still receives both violations', () => {
        const routed: Array<{facts: unknown; site: unknown}> = [];
        setViolationPolicy((v, site) => void routed.push({facts: (v as {facts: unknown}).facts, site}));
        const world = memoryWorld({'other/x': 'a'});
        const fn = contract(
            {
                params: one,
                effects: [...RESULTS, {world: 'files', access: ['read'], scope: {paths: ['other/**']}}],
            },
            restore,
        );
        expect(fn(memoryCapabilities(world))).toBe('done');
        // The world after equals the world before: an end-state comparison would see nothing.
        expect(Object.fromEntries(world.files)).toEqual({'other/x': 'a'});
        expect(routed).toHaveLength(2);
        expect(routed[0].facts).toMatchObject({
            constraint: 'undeclaredEffect',
            params: {access: 'write'},
            blame: 'callee',
        });
        expect(routed[0].site).toMatchObject({blame: 'callee'});
    });

    it("the 'warn' policy logs each violation and lets the call return", () => {
        setViolationPolicy('warn');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const world = memoryWorld({'other/x': 'a'});
            const fn = contract(
                {params: one, effects: [{world: 'files', access: ['read'], scope: {paths: ['other/**']}}]},
                restore,
            );
            expect(fn(memoryCapabilities(world))).toBe('done');
            const lines = warn.mock.calls
                .map(c => String(c[0]))
                .filter(l => l.includes('Effect not declared'));
            expect(lines).toHaveLength(2);
        } finally {
            warn.mockRestore();
        }
    });

    it('contract.checked on the same step fails the effects band whatever the policy', () => {
        setViolationPolicy('warn');
        const world = memoryWorld({'other/x': 'a'});
        const verdict = contract.checked(
            {params: one, effects: [{world: 'files', access: ['read'], scope: {paths: ['other/**']}}]},
            restore,
            {evaluate: 'all'},
        )(memoryCapabilities(world));
        expect(verdict).toMatchObject({ok: false, band: 'effects', index: 0});
        // The verdict refuses the use (it is not done), so the step stops at its first undeclared write.
        expect((verdict as {failures?: ReadonlyArray<unknown>}).failures).toHaveLength(1);
        expect(Object.fromEntries(world.files)).toEqual({'other/x': 'a'});
    });
});

describe('the band runs at every trust level (DEC-139 item 1)', () => {
    const write = (caps: Capabilities) => caps.files!.writeSync('other/x', '1');

    it('in production mode', () => {
        setEnforcementMode('production');
        const fn = contract({params: one, effects: RESULTS}, write);
        expect(() => fn(memoryCapabilities(memoryWorld()))).toThrow(/Effect not declared/);
    });

    it('with guard enforcement disabled', () => {
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        // adorn-allow: the test shows the effects band runs with guard contracts stripped (DEC-139 item 1)
        disableGuardEnforcement({confirm: true, reason: 'test: the effects band ignores it'});
        const fn = contract({params: one, effects: RESULTS}, write);
        expect(() => fn(memoryCapabilities(memoryWorld()))).toThrow(/Effect not declared/);
        class Step {
            @Effects(RESULTS)
            run(caps: Capabilities) {
                return write(caps);
            }
        }
        expect(() => new Step().run(memoryCapabilities(memoryWorld()))).toThrow(/Effect not declared/);
        (console.warn as jest.Mock).mockRestore();
    });
});

describe('the message names the place only under disclosure', () => {
    it('redacts the place by default and shows it with setValueDisclosure("all")', () => {
        const fn = contract({params: one, effects: RESULTS}, (caps: Capabilities) =>
            caps.files!.writeSync('other/x', '1'),
        );
        expect(() => fn(memoryCapabilities(memoryWorld()))).toThrow(
            'Effect not declared: anonymous used files create at [REDACTED] (files.writeSync); the contract declares files create/write (paths results/**) (DEC-139)',
        );
        setValueDisclosure('all');
        expect(() => fn(memoryCapabilities(memoryWorld()))).toThrow(
            /files create at other\/x \(files.writeSync\)/,
        );
    });
});

describe('the declaration is checked when it is made', () => {
    const declare = (effects: unknown) => () => contract({params: one, effects} as never, (_c: unknown) => 0);

    it.each([
        ['not a list', {world: 'files'}, /must be an array/],
        [
            'an unknown world',
            [{world: 'disk', access: ['read'], scope: {unscoped: 'x'}}],
            /not a kind of world/,
        ],
        [
            'an access the world does not admit',
            [{world: 'clock', access: ['write'], scope: {clocks: ['wall']}}],
            /not admitted by clock/,
        ],
        ['no access', [{world: 'files', access: [], scope: {paths: ['a']}}], /non-empty list/],
        [
            'an empty scope list',
            [{world: 'files', access: ['read'], scope: {paths: []}}],
            /never read as everything/,
        ],
        [
            'two scope members',
            [{world: 'files', access: ['read'], scope: {paths: ['a'], unscoped: 'b'}}],
            /exactly one member/,
        ],
        [
            "another world's scope member",
            [{world: 'files', access: ['read'], scope: {hosts: ['a']}}],
            /not files's/,
        ],
        [
            'an unscoped reason left empty',
            [{world: 'files', access: ['read'], scope: {unscoped: ' '}}],
            /in words/,
        ],
        [
            'a clock outside the closed set',
            [{world: 'clock', access: ['read'], scope: {clocks: ['cpu']}}],
            /not one of monotonic, wall/,
        ],
        [
            'a .. segment',
            [{world: 'files', access: ['read'], scope: {paths: ['results/../x']}}],
            /'\.\.' segment/,
        ],
        [
            'an unknown member',
            [{world: 'files', access: ['read'], scope: {paths: ['a']}, kind: 'read'}],
            /has the key 'kind'/,
        ],
        [
            'a repeated id',
            [
                {id: 'a', world: 'clock', access: ['read'], scope: {clocks: ['wall']}},
                {id: 'a', world: 'clock', access: ['read'], scope: {clocks: ['monotonic']}},
            ],
            /repeats 'a'/,
        ],
    ])('refuses %s', (_what, effects, message) => {
        expect(declare(effects)).toThrow(message);
    });

    it('@Effects refuses the same way, when the decorator is applied', () => {
        expect(() => Effects([{world: 'files', access: ['read'], scope: {paths: []}}])).toThrow(
            /never read as everything/,
        );
    });
});

describe('an absent declaration states nothing', () => {
    it('checks no use, and the snapshot carries no effects member (unknown, not empty)', () => {
        const world = memoryWorld();
        const fn = contract({params: one}, (caps: Capabilities) => caps.files!.writeSync('anywhere', '1'));
        expect(() => fn(memoryCapabilities(world))).not.toThrow();
        expect(world.files.get('anywhere')).toBe('1');
        expect('effects' in contractSnapshot(fn)).toBe(false);
    });

    it('an empty declaration is in the snapshot as []', () => {
        expect(
            contractSnapshot(contract({params: one, effects: []}, (_c: Capabilities) => 0)).effects,
        ).toEqual([]);
    });
});

describe('the adorn.contract/1 snapshot carries effects (DEC-139 item 3)', () => {
    const spec = {
        params: one,
        effects: [
            {id: 'out', world: 'files', access: ['write', 'create'], scope: {paths: ['results/**']}},
            {world: 'clock', access: ['read'], scope: {clocks: ['wall']}},
        ] as EffectCapability[],
    };

    it('from a contract() function, access sorted, and through JSON', () => {
        const snap = contractSnapshot(contract(spec, (_c: Capabilities) => 0));
        expect(snap.effects).toEqual([
            {id: 'out', world: 'files', access: ['create', 'write'], scope: {paths: ['results/**']}},
            {world: 'clock', access: ['read'], scope: {clocks: ['wall']}},
        ]);
        expect(contractSnapshot(JSON.parse(JSON.stringify(snap))).effects).toEqual(snap.effects);
    });

    it('from an @Effects method in force, and not from an override that drops it', () => {
        class Base {
            @Effects(spec.effects)
            run(_caps: Capabilities) {
                return 0;
            }
        }
        class Override extends Base {
            run(_caps: Capabilities) {
                return 1;
            }
        }
        class Inherits extends Base {}
        expect(contractSnapshot(Base.prototype, 'run').effects).toHaveLength(2);
        expect(contractSnapshot(Inherits.prototype, 'run').effects).toHaveLength(2);
        expect('effects' in contractSnapshot(Override.prototype, 'run')).toBe(false);
    });

    it('a stored snapshot with a bad effects member is refused, by name', () => {
        const snap = JSON.parse(JSON.stringify(contractSnapshot(contract(spec, (_c: Capabilities) => 0))));
        snap.effects[0].kind = 'reversible';
        expect(() => contractSnapshot(snap)).toThrow(/effects: .*has the key 'kind'/);
        snap.effects[0] = {world: 'files', access: ['read'], scope: {paths: []}};
        expect(() => contractSnapshot(snap)).toThrow(/never read as everything/);
    });

    it('contractDiff: a widened access is breaking, the same set compatible, other places unknown', () => {
        const base = {params: one, effects: RESULTS};
        const same = contractDiff(base, {params: one, effects: [...RESULTS]});
        expect(same.verdict).toBe('compatible');
        const narrowed = contractDiff(base, {
            params: one,
            effects: [{world: 'files', access: ['write'], scope: {paths: ['results/**']}}],
        });
        expect(narrowed.verdict).toBe('compatible');
        const widened = contractDiff(base, {
            params: one,
            effects: [...RESULTS, {world: 'clock', access: ['read'], scope: {clocks: ['wall']}}],
        });
        expect(widened.verdict).toBe('breaking');
        expect(widened.positions).toContainEqual(
            expect.objectContaining({band: 'effects', position: 'effects[1]', direction: 'widened-output'}),
        );
        const moved = contractDiff(base, {
            params: one,
            effects: [{world: 'files', access: ['create', 'write'], scope: {paths: ['results/a/*']}}],
        });
        expect(moved.verdict).toBe('unknown');
        expect(contractDiff(base, {params: one}).verdict).toBe('unknown');
    });
});

describe('frames compose and never share', () => {
    it('a step handing its guarded bag to a narrower step: the inner frame refuses what the outer allows', () => {
        const inner = contract({params: one, effects: []}, (caps: Capabilities) =>
            caps.files!.writeSync('results/x', '1'),
        );
        const outer = contract({params: one, effects: RESULTS}, (caps: Capabilities) => inner(caps));
        expect(() => outer(memoryCapabilities(memoryWorld()))).toThrow(/anonymous used files create/);
    });

    it('two interleaved calls are each judged by their own declaration', async () => {
        const step = (path: string) => async (caps: Capabilities) => {
            await new Promise(resolve => setTimeout(resolve, 0));
            await caps.files!.write(path, '1');
            return path;
        };
        const allowed = contract.checked({params: one, effects: RESULTS}, step('results/a'));
        const refused = contract.checked({params: one, effects: []}, step('results/b'));
        const caps = memoryCapabilities(memoryWorld());
        const [a, b] = await Promise.all([allowed(caps), refused(caps)]);
        expect(a).toMatchObject({ok: true});
        expect(b).toMatchObject({ok: false, band: 'effects'});
    });
});

describe('after the step', () => {
    it('a bag kept past the step is refused when used', () => {
        let kept: Capabilities | undefined;
        const fn = contract({params: one, effects: RESULTS}, (caps: Capabilities) => {
            kept = caps;
            return 0;
        });
        fn(memoryCapabilities(memoryWorld()));
        expect(() => kept!.files!.writeSync('results/late', '1')).toThrow(/Effect after the step/);
    });
});

describe('what is not seen', () => {
    it('a plain object that did not come from capabilities() is not guarded', () => {
        const world = memoryWorld();
        const plain = {
            files: {writeSync: (p: string, d: string) => void world.files.set(p, d)},
        } as unknown as Capabilities;
        const fn = contract({params: one, effects: []}, (caps: Capabilities) =>
            caps.files!.writeSync('x', '1'),
        );
        expect(() => fn(plain)).not.toThrow();
        expect(world.files.get('x')).toBe('1');
    });

    it("a copy of a bag's members is a capability outside its bag, and fails the call (DEC-142)", () => {
        const world = memoryWorld();
        const copy = {...memoryCapabilities(world)};
        const fn = contract.checked({params: one, effects: []}, (caps: Capabilities) =>
            caps.files!.writeSync('x', '1'),
        );
        expect(fn(copy)).toMatchObject({
            ok: false,
            band: 'effects',
            facts: {constraint: 'unguardedCapability'},
        });
        expect(world.files.has('x')).toBe(false);
    });

    it('capabilities() refuses a member it does not guard, or one missing an operation', () => {
        expect(() => capabilities({disk: {}} as never)).toThrow(/'disk' is not a capability adorn guards/);
        expect(() => capabilities({clock: {now: () => 0}} as never)).toThrow(
            /clock.monotonic must be a function/,
        );
    });
});
