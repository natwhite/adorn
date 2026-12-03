/**
 * ADN0514 `explicit-locale`: text and dates are formatted and compared in a stated locale and time zone, never the
 * host's (DEC-140; Hence's checkable-code R-08, the locale half; ADN0511 covers `process.env`).
 *
 * Reported: `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString`, `toLocaleUpperCase`, `toLocaleLowerCase`
 * and `localeCompare` with no locale argument (or `undefined`); an `Intl` formatter, collator or segmenter made with
 * no locale; `Intl.DateTimeFormat` with options written in place that name no `timeZone`; and, when the config is
 * typed, a `Date` formatted by `toLocale*String` with no `timeZone` option and a `Date`'s local-time reads
 * (`getHours()`, `toString()` ...), which use the host's time zone. Without types only `getTimezoneOffset()` is read,
 * the one such name no other type has. Options built elsewhere are not read; a stated locale is not checked for being
 * one the host has.
 */

import type {TSESTree} from '@typescript-eslint/utils';
import {createRule} from '../utils';
import {
    DEFAULT_SCOPE,
    effectsScoped,
    globalName,
    globalReferences,
    memberOf,
    own,
    SCOPE_SCHEMA,
    staticProperty,
    type ScopeOptions,
} from '../effects-scope';

/** The locale-sensitive methods and the index of their locale argument. */
const LOCALE_ARGUMENT: Readonly<Record<string, number>> = {
    toLocaleString: 0,
    toLocaleDateString: 0,
    toLocaleTimeString: 0,
    toLocaleUpperCase: 0,
    toLocaleLowerCase: 0,
    localeCompare: 1,
};

const INTL = new Set([
    'DateTimeFormat',
    'NumberFormat',
    'Collator',
    'PluralRules',
    'RelativeTimeFormat',
    'ListFormat',
    'DisplayNames',
    'Segmenter',
    'DurationFormat',
]);

/** A `Date`'s reads in the host's time zone, and the form that does not depend on it. */
const LOCAL_TIME: Readonly<Record<string, string>> = {
    getFullYear: 'getUTCFullYear()',
    getMonth: 'getUTCMonth()',
    getDate: 'getUTCDate()',
    getDay: 'getUTCDay()',
    getHours: 'getUTCHours()',
    getMinutes: 'getUTCMinutes()',
    getSeconds: 'getUTCSeconds()',
    getMilliseconds: 'getUTCMilliseconds()',
    setFullYear: 'setUTCFullYear()',
    setMonth: 'setUTCMonth()',
    setDate: 'setUTCDate()',
    setHours: 'setUTCHours()',
    setMinutes: 'setUTCMinutes()',
    setSeconds: 'setUTCSeconds()',
    setMilliseconds: 'setUTCMilliseconds()',
    toString: 'toISOString()',
    toDateString: 'toISOString()',
    toTimeString: 'toISOString()',
    getTimezoneOffset: 'a time zone passed in',
};

const isUndefined = (n: TSESTree.Node | undefined) =>
    !n || (n.type === 'Identifier' && n.name === 'undefined');

/**
 * Options that leave the time zone to the host: none, `undefined`, or an object literal with no `timeZone` and no
 * spread. Options built elsewhere cannot be read, so they are not reported.
 */
const hostTimeZone = (n: TSESTree.Node | undefined) =>
    isUndefined(n) ||
    (n!.type === 'ObjectExpression' &&
        !n!.properties.some(
            p =>
                p.type === 'SpreadElement' ||
                (!p.computed &&
                    ((p.key.type === 'Identifier' && p.key.name === 'timeZone') ||
                        (p.key.type === 'Literal' && p.key.value === 'timeZone'))),
        ));

/** The Date methods whose output depends on the time zone, and the index of their options argument. */
const DATE_FORMAT_OPTIONS: Readonly<Record<string, number>> = {
    toLocaleString: 1,
    toLocaleDateString: 1,
    toLocaleTimeString: 1,
};

export const explicitLocale = createRule<ScopeOptions, 'locale' | 'timeZone'>({
    name: 'explicit-locale',
    meta: {
        type: 'problem',
        docs: {
            description:
                'Formatting and comparison name their locale; dates are read in UTC or a stated time zone.',
            adornId: 'ADN0514',
        },
        schema: SCOPE_SCHEMA,
        messages: {
            locale:
                "[ADN0514] '{{name}}' with no locale uses the host's: the result depends on the machine. Pass the " +
                "locale ('en-US', or one the caller supplies).",
            timeZone:
                "[ADN0514] '{{name}}' reads the date in the host's time zone: the result depends on the machine. Use " +
                '{{instead}}.',
        },
    },
    defaultOptions: DEFAULT_SCOPE,
    create(context, [options]) {
        return effectsScoped(context, options, (report, t) => {
            const isDate = (n: TSESTree.Node): boolean => {
                if (!t.checker || !t.services.esTreeNodeToTSNodeMap) return false;
                const type = t.checker.getTypeAtLocation(t.services.esTreeNodeToTSNodeMap.get(n));
                return type.getSymbol()?.name === 'Date';
            };
            return {
                CallExpression(n) {
                    if (n.callee.type !== 'MemberExpression') return;
                    const name = staticProperty(n.callee);
                    if (name === null) return;
                    const at = own(LOCALE_ARGUMENT, name);
                    if (at !== undefined && isUndefined(n.arguments[at])) {
                        report({node: n.callee.property, messageId: 'locale', data: {name}});
                        return;
                    }
                    const opts = own(DATE_FORMAT_OPTIONS, name);
                    if (opts !== undefined && hostTimeZone(n.arguments[opts]) && isDate(n.callee.object)) {
                        report({
                            node: n.callee.property,
                            messageId: 'timeZone',
                            data: {name, instead: "a stated `timeZone` option ('UTC', or one passed in)"},
                        });
                        return;
                    }
                    const instead = own(LOCAL_TIME, name);
                    if (instead && (name === 'getTimezoneOffset' || isDate(n.callee.object)))
                        report({node: n.callee.property, messageId: 'timeZone', data: {name, instead}});
                },
                'Program:exit'() {
                    for (const id of globalReferences(context)) {
                        const g = globalName(context, id);
                        if (!g || g.name !== 'Intl') continue;
                        const m = memberOf(g.node);
                        const kind = m ? staticProperty(m) : null;
                        if (!m || kind === null || !INTL.has(kind)) continue;
                        const p = m.parent;
                        if (
                            p &&
                            (p.type === 'NewExpression' || p.type === 'CallExpression') &&
                            p.callee === m &&
                            isUndefined(p.arguments[0])
                        )
                            report({node: m, messageId: 'locale', data: {name: `Intl.${kind}`}});
                        else if (
                            kind === 'DateTimeFormat' &&
                            p &&
                            (p.type === 'NewExpression' || p.type === 'CallExpression') &&
                            p.callee === m &&
                            hostTimeZone(p.arguments[1])
                        )
                            report({
                                node: m,
                                messageId: 'timeZone',
                                data: {
                                    name: 'Intl.DateTimeFormat',
                                    instead: "a stated `timeZone` option ('UTC', or one passed in)",
                                },
                            });
                    }
                },
            };
        });
    },
});
