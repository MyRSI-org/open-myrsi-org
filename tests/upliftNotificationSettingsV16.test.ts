// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import {
    notificationSettingsV16Step, WHAT_REACHES_ME_BODY, WHAT_REACHES_ME_LINK, WHAT_REACHES_ME_TITLE,
} from '../lib/db/uplift/steps/notificationSettingsV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseBodyPlain, releaseBodyRuns, releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
// The step is 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { RELEASE_KEY } from '../lib/version';
import { parseAddress } from '../lib/addressable';
import { CATEGORY_DEFAULTS, MUTABLE_CATEGORIES } from '../lib/notificationPrefs';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';

// =============================================================================
// The release line that lands with the drawn defaults. Every member is told once that Org business and Trade stopped pushing
// to their devices, that the bell still has them, and where to turn them back on (the Settings tab, What reaches me). FYI
// only, writes nothing, reads nothing; generic words, no count.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000f5';
const org: UpliftOrg = { id: ORG, slug: 'quiet-org', name: 'Quiet Org', suspended: false };

/** The kinds the drawn defaults stopped pushing, in the words the line uses for them. */
const KIND_WORDS: Record<string, string> = { work: 'work', about_me: 'about me', ops_duty: 'operations', org_business: 'org business', trade: 'trade' };

describe('notification_settings.v16 is registered for this release, FYI, on the spine\'s `always` tag', () => {
    it('16.0 (the release line this build ships), under notices, owing nothing and writing nothing', () => {
        const step = UPLIFT_STEPS.find((s) => s.id === 'notification_settings.v16');
        expect(step).toBe(notificationSettingsV16Step);
        expect(step).toMatchObject({ release: RELEASE_KEY, module: 'notices', rule: 'D-1081', owedSources: [] });
        expect(step?.apply).toBeUndefined();
        expect(releaseNoticeTagReach('notices')).toEqual({ kind: 'always' });
    });
});

describe('the line', () => {
    it('one notice to every member (audience NULL), reading nothing, linked to the Settings tab', async () => {
        const store = makeRowStore({});
        const out = await notificationSettingsV16Step.plan({ org, db: guardDb(store.client, 'read', 'step notification_settings.v16') });
        expect(out.notices).toEqual([{
            module: 'notices', key: 'what_reaches_me', priority: 22, audiencePermission: null,
            title: WHAT_REACHES_ME_TITLE, body: WHAT_REACHES_ME_BODY,
            link: WHAT_REACHES_ME_LINK, linkLabel: 'Open What reaches me →',
        }]);
        expect(store.calls).toEqual([]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(out).toMatchObject({ carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
    });

    it('the link opens the me surface on Settings, where What reaches me is', () => {
        expect(parseAddress(WHAT_REACHES_ME_LINK)).toMatchObject({ view: 'me', tab: 'settings' });
    });

    it('names exactly the kinds the drawn defaults stopped pushing, says the bell still has them, and where to choose', () => {
        const plain = releaseBodyPlain(WHAT_REACHES_ME_BODY).toLowerCase();
        const quiet = MUTABLE_CATEGORIES.filter((c) => !CATEGORY_DEFAULTS[c].push);
        expect(quiet).toEqual(['org_business', 'trade']);
        for (const c of MUTABLE_CATEGORIES) {
            expect(plain.includes(KIND_WORDS[c]), `${c} named`).toBe(quiet.includes(c));
        }
        expect(plain).toContain('still arrive in the bell');
        expect(releaseBodyRuns(WHAT_REACHES_ME_BODY).filter((r) => r.strong).map((r) => r.text)).toEqual(['What reaches me']);
        expect(plain).toContain('settings');
    });

    it('generic words: no figure, no name, no em dash', () => {
        for (const words of [WHAT_REACHES_ME_TITLE, WHAT_REACHES_ME_BODY]) {
            expect(words).not.toMatch(/\d/);
            expect(words).not.toContain('—');
        }
    });
});

describe('through the runner', () => {
    const world = () => makeRowStore({ organizations: [orgRow(ORG, 'quiet-org')], release_notices: [], notifications: [], users: [] });
    const only = [notificationSettingsV16Step];

    it('a dry run writes nothing and reports one notice to every member', async () => {
        const store = world();
        const report = await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: only });
        const step = report.orgs[0].steps[0];
        expect(step).toMatchObject({ stepId: 'notification_settings.v16', status: 'ok', noticeAudiences: [null] });
        expect(step.notices.wouldWrite).toBe(1);
        expect(store.writes()).toEqual([]);
    });

    it('apply writes the one row, frozen: a second apply finds it present and writes nothing', async () => {
        const store = world();
        const notify = vi.fn();
        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: only });
        expect(store.tables.release_notices.map((r) => [r.module, r.key, r.audience_permission])).toEqual([['notices', 'what_reaches_me', null]]);
        const again = await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: only });
        expect(again.orgs[0].steps[0].notices).toMatchObject({ written: 0, alreadyPresent: 1 });
        expect(store.tables.release_notices).toHaveLength(1);
        expect(notify).not.toHaveBeenCalled();
    });
});
