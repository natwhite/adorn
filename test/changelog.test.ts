/**
 * The CHANGELOG's unreleased section reads as one list per heading, and its `ADN0510` entry states the condition the
 * diagnostic fires on, as `docs/decorators.md` does (0.5.0 re-review N4, N8).
 */

import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const changelog = readFileSync(join(__dirname, '..', 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n');
const start = changelog.indexOf('## [Unreleased]');
const unreleased = changelog.slice(start, changelog.indexOf('\n## [', start));

describe('CHANGELOG [Unreleased]', () => {
    it('keeps each heading one list: no blank line between two entries (N8)', () => {
        const sections = unreleased.split(/\n### /).slice(1);
        expect(sections.length).toBeGreaterThan(0);
        for (const section of sections) {
            const heading = section.slice(0, section.indexOf('\n'));
            const body = section.slice(heading.length).trim();
            expect({heading, split: /\n\n- /.test(body)}).toEqual({heading, split: false});
        }
    });

    it('says ADN0510 fires for an instance a static holds (N4)', () => {
        const entry = unreleased.split('\n- ').find(e => e.includes('`ADN0510`') && e.includes('diagnostic'));
        expect(entry).toBeDefined();
        expect(entry).toMatch(/static of a `@Contract\(\)` class that holds an instance/);
        expect(entry).toMatch(/does not keep in a static is not reported/);
        const decorators = readFileSync(join(__dirname, '..', 'docs', 'decorators.md'), 'utf8');
        expect(decorators).toMatch(
            /`ADN0510` \(an instance of the class held by a static, directly\s+or in an array\)/,
        );
    });
});
