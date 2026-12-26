// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    governmentV16Step, governmentCensus, clearAutoDerived, isAutoDerived, governmentV16Notices,
    GOVERNMENT_NOTICE_MODULE, TIERED_KEY, SEAT_AUTHORITY_KEY, GRANTS_CLEARED_KEY, OVERFILLED_KEY, grantsClearedBody,
} from '../lib/db/uplift/steps/governmentV16';
import { rolesStep } from '../lib/db/uplift/steps/roles';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeDraftProblems, releaseNoticeTagReach, RELEASE_BODY_EMPHASIS } from '../lib/releaseNotices';
import { makeRowStore, orgRow, type Row } from './fixtures/upliftRowStore';

// =============================================================================
// The government uplift step (lib/db/uplift/steps/governmentV16.ts)
// =============================================================================
// BEFORE roles (the roles census then reads the offices as this step leaves them). plan() counts: the auto-derived office
// lists (a non-empty subset of {gov:elected_official, gov:manage}) that apply() clears to {}, the other lists kept, the
// overfilled offices and double chamber seats (nothing changed), the offices whose flags now act and the members seated
// in them, and the elections under way for a seat with power that is not elected. Four release notices, tag `government`
// (module reach), past tense, counts and a link, never names. No owed work.

const ORG = '00000000-0000-4000-8000-0000000000f1';
const OTHER = '00000000-0000-4000-8000-0000000000f2';
const org: UpliftOrg = { id: ORG, slug: 'gov', name: 'Gov', suspended: false };
const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

const office = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, branch_id: 50, fill_method: 'Elected', max_holders: 5, archived_at: null, permissions_granted: [],
    can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, ...over,
});
const seat = (id: number, positionId: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, ended_at: null, term_ends_at: null, ...over,
});
const member = (id: number, deletedAt: string | null = null): Row => ({ id, organization_id: ORG, deleted_at: deletedAt });

/**
 * Offices: 1 auto ['gov:elected_official'] (votes), 2 auto both names (proposes), 3 kept ['hr:view'], 4 kept mixed,
 * 5 empty, a Legislative chamber 50 with 1 and 2; 6 an Appointed seat that votes (unelectable) with a running election;
 * 7 overfilled (max 1, two live seats); 8 abolished (auto, still counted for clearing); 9 another org's (auto).
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'gov'), orgRow(OTHER, 'other')],
    government_branches: [{ id: 50, organization_id: ORG, branch_type: 'Legislative' }, { id: 51, organization_id: ORG, branch_type: 'Executive' }],
    government_positions: [
        office(1, { permissions_granted: ['gov:elected_official'], can_vote_legislation: true }),
        office(2, { permissions_granted: ['gov:manage', 'gov:elected_official'], can_propose_legislation: true }),
        office(3, { branch_id: 51, permissions_granted: ['hr:view'] }),
        office(4, { branch_id: 51, permissions_granted: ['gov:elected_official', 'hr:view'] }),
        office(5, { branch_id: 51 }),
        office(6, { branch_id: 51, fill_method: 'Appointed', can_vote_legislation: true }),
        office(7, { branch_id: 51, max_holders: 1 }),
        office(8, { archived_at: iso(NOW - DAY), permissions_granted: ['gov:manage'] }),
        { ...office(9, { permissions_granted: ['gov:elected_official'] }), organization_id: OTHER },
    ],
    government_position_holders: [
        seat(11, 1, 101), seat(12, 2, 101),                  // 101: two seats in chamber 50
        seat(13, 1, 102),
        seat(14, 1, 103, { term_ends_at: iso(NOW - DAY) }),  // lapsed
        seat(15, 2, 104, { ended_at: iso(NOW - DAY) }),      // ended
        seat(16, 1, 105),                                    // a member who left
        seat(17, 7, 106), seat(18, 7, 107),                  // overfilled
        seat(19, 6, 108),
        { ...seat(20, 9, 201), organization_id: OTHER },
    ],
    users: [member(101), member(102), member(103), member(104), member(105, iso(NOW - DAY)), member(106), member(107), member(108), { id: 201, organization_id: OTHER, deleted_at: null }],
    government_elections: [
        { id: 40, organization_id: ORG, position_id: 6, status: 'Candidacy' },
        { id: 41, organization_id: ORG, position_id: 6, status: 'Concluded' },
        { id: 42, organization_id: ORG, position_id: 1, status: 'Voting' },
    ],
    release_notices: [],
    notifications: [],
});

describe('the step runs before roles', () => {
    it('is registered, for 16.0, owing nothing, ahead of the roles step (whose office census reads what it leaves)', () => {
        const ids = UPLIFT_STEPS.map((s) => s.id);
        expect(ids.indexOf(governmentV16Step.id)).toBeGreaterThanOrEqual(0);
        expect(ids.indexOf(governmentV16Step.id)).toBeLessThan(ids.indexOf(rolesStep.id));
        expect(governmentV16Step).toMatchObject({ release: '16.0', module: 'government', owedSources: [] });
        expect(releaseNoticeTagReach(GOVERNMENT_NOTICE_MODULE)).toEqual({ kind: 'module', moduleKey: 'government' });
    });
});

describe('the census (plan, reads only)', () => {
    it('counts what v16 changes and what it leaves, in this org only', async () => {
        const store = makeRowStore(seed());
        const c = await governmentCensus(guardDb(store.client, 'read', 't'), ORG, iso(NOW));
        expect(c.autoDerivedIds).toEqual([1, 2, 8]);
        expect(c.keptIds).toEqual([3, 4]);
        expect(c.liveOffices).toBe(7);
        expect(c.overfilledOffices).toBe(1);
        expect(c.doubleChamberMembers).toBe(1);
        // Flags act on 1, 2 and 6; held by 101, 102 and 108 (not the lapsed 103, the ended 104 or the departed 105).
        expect(c.flaggedOffices).toBe(3);
        expect(c.seatedInFlagged).toBe(3);
        // Office 6 is Appointed and votes: its Candidacy election can never seat anyone (the Concluded one is done).
        expect(c.unelectableElections).toBe(1);
        expect(store.writes()).toEqual([]);
    });

    it('the auto-derived test: a non-empty list of only the two v15 names', () => {
        expect(isAutoDerived(['gov:elected_official'])).toBe(true);
        expect(isAutoDerived(['gov:manage', 'gov:elected_official', 'gov:manage'])).toBe(true);
        expect(isAutoDerived([])).toBe(false);
        expect(isAutoDerived(['gov:elected_official', 'hr:view'])).toBe(false);
        expect(isAutoDerived(null)).toBe(false);
    });

    it('an org with no office counts nothing and reads nothing more', async () => {
        const store = makeRowStore({ ...seed(), government_positions: [] });
        const c = await governmentCensus(guardDb(store.client, 'read', 't'), ORG, iso(NOW));
        expect(c).toMatchObject({ anyOffice: false, liveOffices: 0, autoDerivedIds: [], flaggedOffices: 0 });
        expect(store.calls.map((x) => x.table)).toEqual(['government_positions']);
    });

    it('plan() reports the clear as carried, the kept lists as unmatched ids, and says a dry run clears nothing', async () => {
        const store = makeRowStore(seed());
        const out = await governmentV16Step.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out.carried).toBe(3);
        expect(out.unmatched).toEqual({ count: 2, ids: ['3', '4'] });
        expect(out.defaulted.map((d) => d.what)).toEqual(expect.arrayContaining([expect.stringMatching(/in a dry run nothing is cleared/)]));
        expect(store.writes()).toEqual([]);
    });
});

describe('apply() clears only the auto-derived lists, in this org, and only while they are still auto-derived', () => {
    it('clears 1, 2 and 8; keeps 3, 4 and 5; never another org\'s', async () => {
        const store = makeRowStore(seed());
        const out = await governmentV16Step.apply!({ org, db: guardDb(store.client, 'read', 't'), write: guardDb(store.client, 'step', 't') }, { notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
        const lists = Object.fromEntries(store.tables.government_positions.map((p) => [p.id, p.permissions_granted]));
        expect(lists).toMatchObject({ 1: [], 2: [], 3: ['hr:view'], 4: ['gov:elected_official', 'hr:view'], 5: [], 8: [], 9: ['gov:elected_official'] });
        expect(out.carried).toBe(3);
        // A re-run clears nothing more.
        const again = await governmentV16Step.apply!({ org, db: guardDb(store.client, 'read', 't'), write: guardDb(store.client, 'step', 't') }, out);
        expect(again.carried).toBe(0);
    });

    it('a list an administrator changed after the read is left as it is (the write is guarded on the auto set)', async () => {
        const store = makeRowStore(seed());
        store.tables.government_positions.find((p) => p.id === 2)!.permissions_granted = ['gov:manage', 'hr:view'];
        expect(await clearAutoDerived(guardDb(store.client, 'step', 't'), ORG, [1, 2])).toBe(1);
        expect(store.tables.government_positions.find((p) => p.id === 2)!.permissions_granted).toEqual(['gov:manage', 'hr:view']);
    });

    it('an id of another org\'s office, handed in, is never cleared: the write is this org\'s rows only', async () => {
        const store = makeRowStore(seed());
        expect(await clearAutoDerived(guardDb(store.client, 'step', 't'), ORG, [9])).toBe(0);
        expect(store.tables.government_positions.find((p) => p.id === 9)!.permissions_granted).toEqual(['gov:elected_official']);
    });

    it('throws on a missing org before touching the database', async () => {
        const store = makeRowStore(seed());
        await expect(clearAutoDerived(guardDb(store.client, 'step', 't'), '', [1])).rejects.toThrow(/organizationId is required/);
        await expect(governmentCensus(guardDb(store.client, 'read', 't'), '')).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
});

describe('the four release notices', () => {
    it('every draft is one the runner and the table accept, and none names a member, an office or a figure but counts', async () => {
        const store = makeRowStore(seed());
        const c = await governmentCensus(guardDb(store.client, 'read', 't'), ORG, iso(NOW));
        const drafts = governmentV16Notices(c);
        expect(drafts.map((d) => [d.key, d.audiencePermission])).toEqual([
            [TIERED_KEY, 'gov:view'], [SEAT_AUTHORITY_KEY, 'gov:admin'], [GRANTS_CLEARED_KEY, 'gov:admin'], [OVERFILLED_KEY, 'gov:admin'],
        ]);
        for (const d of drafts) {
            expect(releaseNoticeDraftProblems(d), d.key).toEqual([]);
            expect(d.module).toBe('government');
            expect(d.body.startsWith('When v16 arrived'), d.key).toBe(true);
            expect(d.body.split(RELEASE_BODY_EMPHASIS).length === 1 || d.body.split(RELEASE_BODY_EMPHASIS).length === 3, d.key).toBe(true);
            expect(d.action ?? null).toBeNull();
            expect(`${d.title} ${d.body}`).not.toMatch(/Captain|Senate|Ana|Bo /);
            expect(`${d.title} ${d.body}`).not.toMatch(/—/);
        }
        expect(drafts[1].body).toBe('When v16 arrived, the power to bring bills, hold votes, issue orders and call elections moved to the seats. 3 offices had those powers, held by 3 members. 1 election under way could no longer seat anyone: its office carries power and is not elected, so it needed cancelling or voiding, or its office made elected.');
        expect(drafts[2].body).toContain('3 offices had their automatic permission entries cleared');
        expect(grantsClearedBody(1)).toContain('1 office had its automatic permission entries cleared');
        expect(drafts[2].body).toContain('**Offices granted nothing until someone attached powers.**');
        expect(drafts[3].body).toBe('When v16 arrived, 1 office held more members than seats, and 1 member held two seats in one chamber. **Nothing was changed.** A new appointment there waits for a free seat.');
    });

    it('the admin notices are written only when there is something to say; the tiered one wherever Government was used', () => {
        const none = { anyOffice: true, liveOffices: 0, autoDerivedIds: [], keptIds: [], overfilledOffices: 0, doubleChamberMembers: 0, flaggedOffices: 0, seatedInFlagged: 0, unelectableElections: 0 };
        // An org that never had an office never had a Government notice to stop: nothing at all.
        expect(governmentV16Notices({ ...none, anyOffice: false })).toEqual([]);
        expect(governmentV16Notices(none).map((d) => d.key)).toEqual([TIERED_KEY]);
        expect(governmentV16Notices({ ...none, liveOffices: 2 }).map((d) => d.key)).toEqual([TIERED_KEY, SEAT_AUTHORITY_KEY]);
        expect(governmentV16Notices({ ...none, liveOffices: 2 })[1].body).toBe('When v16 arrived, the power to bring bills, hold votes, issue orders and call elections moved to the seats. No office had those powers.');
        // Offices nobody held are counted alone: never "held by 0 members".
        const unheld = governmentV16Notices({ ...none, liveOffices: 2, flaggedOffices: 2 })[1].body;
        expect(unheld).toBe('When v16 arrived, the power to bring bills, hold votes, issue orders and call elections moved to the seats. 2 offices had those powers.');
        expect(governmentV16Notices({ ...none, liveOffices: 2, flaggedOffices: 1, seatedInFlagged: 1, unelectableElections: 2 })[1].body)
            .toBe('When v16 arrived, the power to bring bills, hold votes, issue orders and call elections moved to the seats. 1 office had those powers, held by 1 member. 2 elections under way could no longer seat anyone: their offices carry power and are not elected, so each needed cancelling or voiding, or its office made elected.');
        expect(governmentV16Notices({ ...none, liveOffices: 2, doubleChamberMembers: 2 }).map((d) => d.key)).toContain(OVERFILLED_KEY);
    });
});
