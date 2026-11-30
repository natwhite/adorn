/**
 * The members of an `adorn.contract/1` snapshot (DEC-136): a constructor snapshot carries `kind: 'constructor'`
 * (a function or method snapshot has no `kind`), a constructor diffs only against a constructor, and the reader
 * refuses a member the format does not define, by name, at every level.
 */

import 'reflect-metadata';
import {
    Between,
    Contract,
    contract,
    Ensures,
    Name,
    NumberContracts as N,
    RelationContracts as R,
    Requires,
    StringMinLength,
} from '../index';
import {contractDiff, contractSnapshot} from '../introspection';

@Contract()
class Account {
    constructor(
        @Name('opening') @Between(0, 1000) readonly opening: number,
        @Name('owner') @StringMinLength(3) readonly owner: string,
    ) {}

    @Requires(R.LessThan(R.Arg(0), 100))
    @Ensures(R.GreaterThanEqual(R.Result(), 0))
    deposit(@Between(0, 1000) amount: number): number {
        return amount;
    }
}

const stored = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('kind (DEC-136)', () => {
    it("a constructor snapshot carries kind: 'constructor'", () => {
        expect(contractSnapshot(Account, 'constructor').kind).toBe('constructor');
    });

    it('a method or function snapshot has no kind member', () => {
        expect('kind' in contractSnapshot(Account.prototype, 'deposit')).toBe(false);
        expect('kind' in contractSnapshot(contract({params: [N.Integer()]}, (x: number) => x))).toBe(false);
        expect('kind' in contractSnapshot({params: [N.Integer()]})).toBe(false);
    });

    it('a stored snapshot round-trips through JSON and the strict reader', () => {
        for (const snap of [
            contractSnapshot(Account, 'constructor'),
            contractSnapshot(Account.prototype, 'deposit'),
            contractSnapshot(
                contract({params: [N.Integer()], requires: [(x: number) => x > 0]}, (x: number) => x),
            ),
        ]) {
            const parsed = stored(snap);
            expect(contractSnapshot(parsed)).toEqual(parsed);
            expect(contractDiff(parsed, snap).verdict).not.toBe('breaking');
        }
    });

    it('refuses a diff between a constructor and a method, either way, stored or live', () => {
        const ctor = contractSnapshot(Account, 'constructor');
        const method = contractSnapshot(Account.prototype, 'deposit');
        const fn = contract({params: [N.Integer()]}, (x: number) => x);
        expect(() => contractDiff(ctor, method)).toThrow(TypeError);
        expect(() => contractDiff(method, ctor)).toThrow(
            /cannot compare a function or method with a constructor/,
        );
        expect(() => contractDiff(stored(ctor), fn)).toThrow(
            /cannot compare a constructor with a function or method/,
        );
        expect(() => contractDiff(fn, stored(ctor))).toThrow(TypeError);
    });

    it('refuses a kind the format does not define', () => {
        expect(() =>
            contractSnapshot({...stored(contractSnapshot(Account, 'constructor')), kind: 'method'}),
        ).toThrow(/\(kind\)/);
    });
});

describe('unknown members are refused (DEC-136)', () => {
    const base = () =>
        stored(contractSnapshot(Account.prototype, 'deposit')) as unknown as Record<string, any>;

    it('at the top level', () => {
        expect(() => contractSnapshot({...base(), extra: 1})).toThrow(TypeError);
        expect(() => contractSnapshot({...base(), extra: 1})).toThrow(/unknown member 'extra'/);
        expect(() => contractSnapshot({...base(), enabledWhn: 1})).toThrow(/unknown member 'enabledWhn'/);
    });

    it('in a params entry', () => {
        const snap = base();
        snap.params[0].optinal = true;
        expect(() => contractSnapshot(snap)).toThrow(/params\[0\]: unknown member 'optinal'/);
    });

    it('in a requires and an ensures entry', () => {
        const pre = base();
        pre.requires[0].note = 'x';
        expect(() => contractSnapshot(pre)).toThrow(/requires\[0\]: unknown member 'note'/);
        const post = base();
        post.ensures[0].captured = true;
        expect(() => contractSnapshot(post)).toThrow(/ensures\[0\]: unknown member 'captured'/);
    });

    it('in the trust record', () => {
        const snap = base();
        snap.trust.middle = 'guard';
        expect(() => contractSnapshot(snap)).toThrow(/trust: unknown member 'middle'/);
    });

    it("at a serialized descriptor's own level: a params stack, a relation, returns (N5)", () => {
        const stack = base();
        stack.params[0].stack[0].bound = 1;
        expect(() => contractSnapshot(stack)).toThrow(/params\[0\]\.stack\[0\]: unknown member 'bound'/);
        const relation = base();
        relation.requires[0].relation.note = 'x';
        expect(() => contractSnapshot(relation)).toThrow(
            /requires\[0\]\.relation\[0\]: unknown member 'note'/,
        );
        const returned = stored(
            contractSnapshot({params: [N.Integer()], returns: N.Integer()}),
        ) as unknown as Record<string, any>;
        expect(contractSnapshot(stored(returned))).toEqual(returned);
        returned.returns[0].extra = true;
        expect(() => contractSnapshot(returned)).toThrow(/returns\[0\]: unknown member 'extra'/);
    });

    it('refuses an enabledWhen that is not a positive integer (N5)', () => {
        for (const enabledWhen of ['1', true, 0, -1, 1.5, null]) {
            expect(() => contractSnapshot({...base(), enabledWhen})).toThrow(/\(enabledWhen\)/);
        }
        expect(contractSnapshot({...base(), enabledWhen: 2}).enabledWhen).toBe(2);
    });

    it('contractDiff reads a stored side through the same strict reader', () => {
        const live = contractSnapshot(Account.prototype, 'deposit');
        expect(() => contractDiff({...base(), extra: 1} as never, live)).toThrow(/unknown member 'extra'/);
    });
});
