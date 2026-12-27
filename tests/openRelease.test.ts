// A server that comes from 16.0.10 has a new version and no new briefing: the Changelog starts with this build, and the briefing and
// the set-up list stay the ones of the last release that has them (lib/version.ts RELEASE_KEY).
import { describe, expect, it } from 'vitest';
import { setupDecisionsFor } from '../lib/adminConsole/setupDecisions';
import { RELEASES } from '../lib/changelog/releases';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { APP_VERSION, RELEASE_KEY, releaseLineOf } from '../lib/version';
import { whatChangedHome } from '../lib/changelog/pageShape';

describe('a release without a briefing of its own', () => {
    it('the Changelog starts with this build', () => { expect(RELEASES[0].version).toBe(APP_VERSION); });
    it('the briefing is of a line that has one, and no step waits for another line', () => {
        expect(new Set(UPLIFT_STEPS.map((s) => s.release))).toEqual(new Set([RELEASE_KEY]));
        expect(setupDecisionsFor(RELEASE_KEY).length).toBeGreaterThan(0);
    });
    it('"What changed for you" stands with the release it tells of', () => {
        const home = whatChangedHome(RELEASES, RELEASE_KEY);
        expect(home).not.toBeNull();
        expect(releaseLineOf(home ?? '')).toBe(RELEASE_KEY);
    });
});
