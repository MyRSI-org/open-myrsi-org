// The change log is written for the members of one org on its own server.
import { describe, it, expect } from 'vitest';
import { PERMISSION_WORDS, PREVIOUS_FROM, RELEASES } from '../lib/changelog/releases';
import { APP_VERSION } from '../lib/version';
import { compareVersions } from '../lib/changelog/compareVersions';

const lines = RELEASES.flatMap((r) => r.lines.map((l) => ({ version: r.version, ...l })));
const newest = RELEASES[0];

describe('the change log', () => {
    it('starts with the version this build is, then the other v16 releases, then 15.x as one list, newest first', () => {
        expect(newest.version).toBe(APP_VERSION);
        expect(RELEASES.find((r) => !r.version.startsWith('16.'))?.version).toBe(PREVIOUS_FROM);
        for (let i = 1; i < RELEASES.length; i += 1) expect(compareVersions(RELEASES[i - 1].version, RELEASES[i].version), RELEASES[i].version).toBeGreaterThan(0);
    });

    it('names each v16 line once, and says it in one short sentence', () => {
        const v16 = lines.filter((l) => l.version.startsWith('16.'));
        const keys = v16.map((l) => l.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const l of v16) {
            expect(l.key, l.lead).toMatch(/^open-/);
            expect(l.lead).toMatch(/\.$/);
            expect(l.lead.length, l.lead).toBeLessThanOrEqual(70);
            expect(l.body.length, l.lead).toBeLessThanOrEqual(200);
        }
    });

    it('asks only for permissions the page has words for', () => {
        for (const l of lines) if (l.permission !== null) expect(PERMISSION_WORDS, l.lead).toHaveProperty([l.permission]);
    });

    it('speaks of nothing a server of your own does not have, and has no em dash', () => {
        for (const l of lines) {
            const said = `${l.lead} ${l.body}`;
            expect(said, l.lead).not.toMatch(/—|billing|(?<!push )subscription|Master Control|portal|D\d\d-\d\d\d/i);
        }
    });

    it('sends nobody to schema.sql: it refuses a database that has data', () => {
        for (const l of lines) expect(`${l.lead} ${l.body}`, l.lead).not.toMatch(/re-?run(ning)? schema\.sql|Repair Database/i);
    });
});
