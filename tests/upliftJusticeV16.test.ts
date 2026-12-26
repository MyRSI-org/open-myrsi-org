// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    justiceV16Step, justiceCensus, justiceV16Notices, JUSTICE_ADDED_KEY, POWERLESS_KEY, OFFICES_LINK, JUSTICE_ADDED_BODY, powerlessBody,
} from '../lib/db/uplift/steps/justiceV16';
import { governmentV16Step } from '../lib/db/uplift/steps/governmentV16';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach } from '../lib/releaseNotices';
import { isNotificationLink } from '../lib/notificationSpine';
import { makeRowStore, orgRow, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The Justice uplift step (lib/db/uplift/steps/justiceV16.ts)
// =============================================================================
// After government.v16 (appended). A report and two release notices (tag `government`, module reach; gov:admin; counts and a link):
// Justice was added, off here; N offices in a judicial branch can't judge cases yet. Only for an org that has a government.
// It writes nothing and owes nothing (fyi only: the registry's owed-work tripwire is untouched).

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const org: UpliftOrg = { id: ORG, slug: 'court', name: 'Court', suspended: false };

const office = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, branch_id: 60, archived_at: null, can_judge: false, ...over });

/** Branch 60 Judicial (live), 61 Executive, 62 Judicial archived; 63 another org's Judicial. */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'court'), orgRow(OTHER, 'other')],
    government_branches: [
        { id: 60, organization_id: ORG, branch_type: 'Judicial', archived_at: null },
        { id: 61, organization_id: ORG, branch_type: 'Executive', archived_at: null },
        { id: 62, organization_id: ORG, branch_type: 'Judicial', archived_at: '2026-09-01T00:00:00.000Z' },
        { id: 63, organization_id: OTHER, branch_type: 'Judicial', archived_at: null },
    ],
    government_positions: [
        office(1),                                            // judicial, cannot judge: counted
        office(2),                                            // judicial, cannot judge: counted
        office(3, { can_judge: true }),                       // judges already
        office(4, { archived_at: '2026-09-02T00:00:00.000Z' }), // abolished
        office(5, { branch_id: 61 }),                         // not judicial
        office(6, { branch_id: 62 }),                         // in an archived judicial branch
        { ...office(7, { branch_id: 63 }), organization_id: OTHER },
    ],
    release_notices: [],
});

describe('the step', () => {
    it('is registered for 16.0 after government.v16 (appended: the registry is append-only; academy.v16 came after it), owing nothing, under the government tag', () => {
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids.indexOf(justiceV16Step.id)).toBeGreaterThan(ids.indexOf(governmentV16Step.id));
        expect(justiceV16Step).toMatchObject({ id: 'justice.v16', release: '16.0', module: 'government', owedSources: [] });
        expect(justiceV16Step.apply).toBeUndefined();
        expect(releaseNoticeTagReach('government')).toEqual({ kind: 'module', moduleKey: 'government' });
    });
});

describe('the census (reads only, this org only)', () => {
    it("counts the live offices in a live judicial branch that can't judge", async () => {
        const store = makeRowStore(seed());
        expect(await justiceCensus(guardDb(store.client, 'read', 't'), ORG)).toEqual({ anyOffice: true, powerlessJudicialOffices: 2 });
        expect(store.writes()).toEqual([]);
    });

    it('an org with no office has no government: nothing more is read and nothing is said', async () => {
        const store = makeRowStore({ ...seed(), government_positions: [] });
        const out = await justiceV16Step.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out.notices).toEqual([]);
        expect(store.calls.map((c) => c.table)).toEqual(['government_positions']);
    });
});

describe('the notices', () => {
    it('Justice added (gov:admin) and the powerless count (gov:admin, linking the offices); each a valid draft', async () => {
        const store = makeRowStore(seed());
        const out = await justiceV16Step.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out.notices.map((n) => [n.key, n.audiencePermission])).toEqual([[JUSTICE_ADDED_KEY, 'gov:admin'], [POWERLESS_KEY, 'gov:admin']]);
        expect(out.notices[0].body).toBe(JUSTICE_ADDED_BODY);
        // Its switch is on Modules, so the link goes there (day-one notices row 12).
        expect(out.notices[0]).toMatchObject({ link: '?view=admin&page=modules', linkLabel: 'Open Modules →' });
        expect(out.notices[1]).toMatchObject({ body: "2 offices in a judicial branch can't judge cases yet.", link: OFFICES_LINK });
        for (const n of out.notices) {
            expect(releaseNoticeDraftProblems(n)).toEqual([]);
            expect(isNotificationLink(n.link)).toBe(true);
        }
        expect(store.writes()).toEqual([]);
    });

    it('no powerless office: only Justice added; one office reads in the singular', () => {
        expect(justiceV16Notices({ anyOffice: true, powerlessJudicialOffices: 0 }).map((n) => n.key)).toEqual([JUSTICE_ADDED_KEY]);
        expect(powerlessBody(1)).toBe("1 office in a judicial branch can't judge cases yet.");
    });
});
