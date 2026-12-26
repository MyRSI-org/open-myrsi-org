import { describe, it, expect } from 'vitest';
import {
    eventsV16Step, eventsV16Notices, EVENTS_TAB_AUDIENCE, EVENTS_TAB_KEY, EVENTS_TAB_LINK,
} from '../lib/db/uplift/steps/eventsV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { isNotificationLink } from '../lib/notificationSpine';
import { makeRowStore, orgRow, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// v16 Events EB: the Events uplift step (lib/db/uplift/steps/eventsV16.ts). Registered last, for 16.0, under the operations tag
// (module reach), owing nothing and writing nothing. One FYI notice to operations:create where Operations is on; none where it
// is off. Past tense, no counts, a link to the tab.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000a1';
const org: UpliftOrg = { id: ORG, slug: 'lyra', name: 'Lyra', suspended: false };
const seed = (on: boolean | undefined): Record<string, Row[]> => ({
    organizations: [{ ...orgRow(ORG, 'lyra'), features: on === undefined ? {} : { operations: { enabled: on } } }],
    release_notices: [],
});
const read = (store: ReturnType<typeof makeRowStore>) => guardDb(store.client, 'read', 't');

describe('the step', () => {
    it('is registered once, before roles.client_set (appended last), for 16.0, under the operations tag, owing nothing, with no apply', () => {
        expect(UPLIFT_STEPS.at(-4)).toBe(eventsV16Step);
        expect(UPLIFT_STEPS.filter((s) => s.id === 'events.v16')).toHaveLength(1);
        expect(eventsV16Step).toMatchObject({ id: 'events.v16', release: '16.0', module: 'operations', owedSources: [] });
        expect(eventsV16Step.apply).toBeUndefined();
        expect(releaseNoticeTagReach('operations')).toEqual({ kind: 'module', moduleKey: 'operations' });
    });
});

describe('plan', () => {
    it('Operations on: one notice to operations:create, and nothing written', async () => {
        const store = makeRowStore(seed(true));
        const out = await eventsV16Step.plan({ org, db: read(store) });
        expect(out.notices.map((n) => [n.key, n.audiencePermission])).toEqual([[EVENTS_TAB_KEY, EVENTS_TAB_AUDIENCE]]);
        expect(out).toMatchObject({ carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
        expect(store.writes()).toEqual([]);
    });

    it('Operations off: no notice (module reach would drop it; it is never written)', async () => {
        const store = makeRowStore(seed(false));
        expect((await eventsV16Step.plan({ org, db: read(store) })).notices).toEqual([]);
    });

    it('an org row it cannot find fails the org, never a guess', async () => {
        const store = makeRowStore({ organizations: [], release_notices: [] });
        await expect(eventsV16Step.plan({ org, db: read(store) })).rejects.toThrow('the organisation row was not found');
    });
});

describe('the words', () => {
    it('a valid draft: past tense, a link to the tab, no count and no name', () => {
        const [n] = eventsV16Notices(true);
        expect(releaseNoticeDraftProblems(n)).toEqual([]);
        expect(isNotificationLink(EVENTS_TAB_LINK)).toBe(true);
        expect(n.title).toBe('Operations gained an Events tab');
        expect(n.body).toMatch(/^In v16, /);
        expect(n.body).not.toContain('—');
    });
});
