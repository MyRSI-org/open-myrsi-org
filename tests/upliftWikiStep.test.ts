// @vitest-environment node
import { describe, it, expect } from 'vitest';

// =============================================================================
// The Wiki uplift step (lib/db/uplift/steps/wiki.ts). FYI only, 16.0, the wiki tag (module reach), registered last. One
// notice to every reader, only where the Wiki is on and the org holds a page (or the Clients line applies): "Your N pages
// look as they did." ONLY where every page is open (level 0, no caveat), else "Every page looks as it did." with no number
// (never a part of the wiki counted as if it were all of it, never a count some reader may not read), the two taps, and
// "Clients no longer read the Wiki." ONLY where the org's system Client role held wiki:view. Run as a dry plan over the
// guarded read handle.
// =============================================================================

import {
    wikiV16Step, wikiV16Notices, wikiMarksBody, countWikiPages, WIKI_CLIENTS_LINE, WIKI_LINK, WIKI_MARKS_KEY,
} from '../lib/db/uplift/steps/wiki';
import { guardDb } from '../lib/db/uplift/context';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, releaseBodyPlain } from '../lib/releaseNotices';
import { isNotificationLink } from '../lib/notificationSpine';
import { makeRowStore, orgRow, systemRoleRows, type Row } from './fixtures/upliftRowStore';

const ORG = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const org: UpliftOrg = { id: ORG, slug: 'library', name: 'Library', suspended: false };
const VIEW = 801;
const pid = (i: number) => `e0000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`;
const page = (i: number, level: number | null, organizationId = ORG): Row => ({ id: pid(i), organization_id: organizationId, title: `Secret page ${i}`, classification_level: level });

/** ORG: Client 11 · Member 12 · Dispatcher 13 · Admin 14. Five pages: three open, one above level 0, one under a caveat. */
const seed = (o: { clientsRead?: boolean; wiki?: boolean | undefined; pages?: Row[] } = {}): Record<string, Row[]> => ({
    organizations: [
        { ...orgRow(ORG, 'library'), features: o.wiki === undefined ? {} : { wiki: { enabled: o.wiki } } },
        { ...orgRow(OTHER, 'other'), features: {} },
    ],
    permissions: [{ id: VIEW, name: 'wiki:view' }],
    roles: [...systemRoleRows(ORG, 11), ...systemRoleRows(OTHER, 21)],
    // The other org's Client role reading the Wiki never puts the line in this org's notice.
    role_permissions: [{ role_id: 12, permission_id: VIEW }, { role_id: 21, permission_id: VIEW }, ...(o.clientsRead ? [{ role_id: 11, permission_id: VIEW }] : [])],
    wiki_pages: o.pages ?? [page(1, 0), page(2, null), page(3, 0), page(4, 2), page(5, 0), page(6, 0, OTHER), page(7, 0, OTHER)],
    wiki_page_limiting_markers: [{ page_id: pid(5), marker_id: 3 }, { page_id: pid(5), marker_id: 4 }, { page_id: pid(6), marker_id: 3 }],
    release_notices: [],
    notifications: [],
});

/** Every page of this org open (another org's page beside them is never counted). */
const OPEN_ONLY = [page(1, 0), page(2, null), page(3, 0), page(6, 0, OTHER)];

const plan = async (s: Record<string, Row[]>) => {
    const store = makeRowStore(s);
    const out = await wikiV16Step.plan({ org, db: guardDb(store.client, 'read', 't') });
    return { store, out };
};

describe('the notice', () => {
    it('to every reader: every page counted where every page is open (the taps named in the title alone), and no Clients line where the Client role did not read the Wiki', async () => {
        const { store, out } = await plan(seed({ pages: OPEN_ONLY }));
        expect(out.notices).toEqual([{
            module: 'wiki', key: WIKI_MARKS_KEY, priority: 60, audiencePermission: 'wiki:view',
            title: 'Readers can mark a page helpful or out of date',
            body: '**Your 3 pages look as they did.**',
            link: WIKI_LINK, linkLabel: 'Open the Wiki →',
        }]);
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
        expect(isNotificationLink(WIKI_LINK)).toBe(true);
        expect(out.notices[0].body).not.toContain(WIKI_CLIENTS_LINE);
        expect(out.notices[0].body).not.toMatch(/Secret page/);
        expect(store.calls.filter((c) => c.verb !== 'select')).toEqual([]);
    });

    it('the Clients line only where this org\'s system Client role held wiki:view', async () => {
        const { out } = await plan(seed({ clientsRead: true, pages: OPEN_ONLY }));
        expect(releaseBodyPlain(out.notices[0].body)).toBe('Your 3 pages look as they did. Clients no longer read the Wiki.');
        expect(releaseNoticeDraftProblems(out.notices[0])).toEqual([]);
    });

    it('a number only when it is the whole wiki: a classified or caveated page takes the number out, never a smaller N', async () => {
        const store = makeRowStore(seed());
        // Five of this org's pages (another org's never counted), three of them open.
        expect(await countWikiPages(guardDb(store.client, 'read', 't'), ORG)).toEqual({ pages: 5, openPages: 3 });
        const mixed = await plan(seed());
        expect(mixed.out.notices[0].body).toBe('**Every page looks as it did.**');
        expect(mixed.out.notices[0].body).not.toMatch(/\d/);
        const one = await plan(seed({ pages: [page(1, 0), page(4, 3)] }));
        expect(releaseBodyPlain(one.out.notices[0].body)).toBe('Every page looks as it did.');
        const single = await plan(seed({ pages: [page(1, 0)] }));
        expect(releaseBodyPlain(single.out.notices[0].body)).toBe('Your 1 page looks as it did.');
    });

    it('nothing while the Wiki is off; an org whose every page is classified or caveated still hears of the taps; with no page, only for the Clients line', async () => {
        expect((await plan(seed({ wiki: false, clientsRead: true }))).out.notices).toEqual([]);
        expect((await plan(seed({ wiki: true }))).out.notices).toHaveLength(1);
        const taps = ['Every page looks as it did.'];
        expect((await plan(seed({ pages: [page(4, 2)] }))).out.notices.map((n) => releaseBodyPlain(n.body))).toEqual(taps);
        expect((await plan(seed({ pages: [page(5, 0)] }))).out.notices.map((n) => releaseBodyPlain(n.body))).toEqual(taps);
        // Only another org's page: this org holds none.
        expect((await plan(seed({ pages: [page(6, 0, OTHER)] }))).out.notices).toEqual([]);
        const clientsOnly = await plan(seed({ pages: [], clientsRead: true }));
        expect(clientsOnly.out.notices.map((n) => n.body)).toEqual(['Clients no longer read the Wiki.']);
        expect(wikiV16Notices({ on: false, pages: 9, openPages: 9, clientsRead: true })).toEqual([]);
        expect(wikiMarksBody({ pages: 1200, openPages: 1200, clientsRead: false })).toContain('Your 1,200 pages');
        expect(wikiMarksBody({ pages: 1200, openPages: 1199, clientsRead: false })).not.toMatch(/\d/);
    });
});

describe('the step', () => {
    it('is registered after academy.v16, for 16.0, under the wiki tag (module reach), owing nothing and writing nothing', () => {
        expect(UPLIFT_STEPS.at(-10)).toBe(wikiV16Step);
        expect(wikiV16Step).toMatchObject({ id: 'wiki.v16', release: '16.0', module: 'wiki', rule: 'D-88', owedSources: [] });
        expect(wikiV16Step.apply).toBeUndefined();
        expect(releaseNoticeTagReach('wiki')).toEqual({ kind: 'module', moduleKey: 'wiki' });
    });

    it('an org whose Client role cannot be placed is refused, never told its Clients did not read the Wiki', async () => {
        const s = seed({ clientsRead: true, pages: OPEN_ONLY });
        // Four system roles, none named Client and the other three not each named once: the Client cannot be placed.
        s.roles = s.roles.map((r) => (r.id === 11 ? { ...r, name: 'Customers' } : r.id === 12 ? { ...r, name: 'Members' } : r));
        await expect(plan(s)).rejects.toThrow(/Client role could not be placed/);
        // An org with no roles at all has no Client: no Clients line, and the step answers.
        const none = seed({ pages: OPEN_ONLY });
        none.roles = none.roles.filter((r) => r.organization_id !== ORG);
        expect((await plan(none)).out.notices[0].body).not.toContain(WIKI_CLIENTS_LINE);
    });

    it('an org-scoped read throws without an org', async () => {
        const store = makeRowStore(seed());
        await expect(countWikiPages(guardDb(store.client, 'read', 't'), '')).rejects.toThrow('organizationId is required');
    });
});
