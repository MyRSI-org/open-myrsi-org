// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    pastWindowsStep, countPastWindows, pastWindowsOutcome, nextWindowOf, clientRoleIdOf, lacksVoterCount, CLOCK_MIGRATION,
} from '../lib/db/uplift/steps/governmentWindows';
import { governmentStep } from '../lib/db/uplift/steps/government';
import { placePinsStep } from '../lib/db/uplift/steps/places';
import { UPLIFT_STEPS, upliftRegistryProblems } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift } from '../lib/db/uplift/runner';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// government.past_windows: what the clock's first tick will raise (a REPORT, never a write)
// =============================================================================
// The first tick in an org IS that org's v16 line: whatever fell due before it is flagged for a
// person, never advanced. The uplift owes nobody anything here — it tells the operator how many
// elections will be flagged, how many motion votes have no close time (left manual), and how many
// seats v16 deliberately leaves held (pre-v16 permanent bans, Clients). Counts only.

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const org: UpliftOrg = { id: ORG, slug: 'gov', name: 'Gov', suspended: false };
const NOW = Date.parse('2026-09-23T12:00:00.000Z');
const PAST = '2026-09-01T00:00:00.000Z';
const FUTURE = '2026-10-01T00:00:00.000Z';

const election = (id: number, status: string, over: Row = {}): Row => ({
    id, organization_id: ORG, status, candidacy_start: null, candidacy_end: null, voting_start: null, voting_end: null, ...over,
});
const seat = (id: number, userId: number, over: Row = {}): Row => ({ id, organization_id: ORG, position_id: 1, user_id: userId, ended_at: null, ...over });
const member = (id: number, roleId: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: roleId, deleted_at: null, ...over });

// Roles 11 Client, 12 Member, 13 Dispatcher, 14 Admin.
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'gov'), orgRow(OTHER, 'other')],
    roles: systemRoleRows(ORG, 11),
    government_elections: [
        election(1, 'Draft', { candidacy_start: PAST }),          // due: opens candidacy
        election(2, 'Candidacy', { candidacy_end: PAST }),        // due: closes nominations
        election(3, 'Voting', { voting_end: PAST }),              // due: closes the polls
        election(4, 'Voting', { voting_end: FUTURE }),            // not due
        election(5, 'Draft'),                                     // no stored window: manual only
        election(6, 'Concluded', { voting_end: PAST }),           // done
        election(7, 'Voting', { organization_id: OTHER, voting_end: PAST }),
        // A turnout rule and no voter count on record — the count will flag these
        election(8, 'Voting', { voting_end: FUTURE, min_voter_turnout_pct: 30, eligible_voter_count: null }),
        election(9, 'Voting', { voting_end: FUTURE, min_voter_turnout_pct: '25.00', eligible_voter_count: 0 }),
        election(10, 'Voting', { voting_end: FUTURE, min_voter_turnout_pct: 30, eligible_voter_count: 12 }),    // a count on record
        election(11, 'Voting', { voting_end: FUTURE, min_voter_turnout_pct: 0, eligible_voter_count: null }),   // no rule
        election(12, 'Candidacy', { min_voter_turnout_pct: 30, eligible_voter_count: null }),                   // voting not open yet
        election(13, 'Voting', { organization_id: OTHER, min_voter_turnout_pct: 30, eligible_voter_count: null }),
    ],
    government_motions: [
        { id: 1, organization_id: ORG, status: 'Voting', closes_at: null },
        { id: 2, organization_id: ORG, status: 'Voting', closes_at: FUTURE },
        { id: 3, organization_id: ORG, status: 'Open', closes_at: null },
        { id: 4, organization_id: OTHER, status: 'Voting', closes_at: null },
    ],
    government_position_holders: [
        seat(1, 101),                        // permanently banned
        seat(2, 102),                        // a Client
        seat(3, 103),                        // temporary ban
        seat(4, 104),                        // lifted ban
        seat(5, 105),                        // deleted AND banned: the vacate step's, not this report's
        seat(6, 106, { ended_at: PAST }),    // already ended
        seat(7, 107),                        // ordinary
    ],
    users: [member(101, 12), member(102, 11), member(103, 12), member(104, 12), member(105, 12, { deleted_at: PAST }), member(106, 12), member(107, 13)],
    organization_bans: [
        { id: 1, organization_id: ORG, user_id: 101, expires_at: null, lifted_at: null },
        { id: 2, organization_id: ORG, user_id: 103, expires_at: FUTURE, lifted_at: null },
        { id: 3, organization_id: ORG, user_id: 104, expires_at: null, lifted_at: PAST },
        { id: 4, organization_id: ORG, user_id: 105, expires_at: null, lifted_at: null },
    ],
    release_notices: [],
    notifications: [],
});

describe('countPastWindows', () => {
    it('counts elections past their next window, motions with no close time, and the seats left held', async () => {
        const store = makeRowStore(seed());
        expect(await countPastWindows(guardDb(store.client, 'read', 't'), ORG, NOW)).toEqual({
            elections: 3, noVoterCount: 2, openMotions: 1, bannedSeats: 1, clientSeats: 1,
        });
        expect(store.writes()).toEqual([]);
    });

    it('reads exactly past the server row cap', async () => {
        const store = makeRowStore({
            ...seed(),
            government_elections: Array.from({ length: 1200 }, (_, i) => election(i + 1, 'Voting', { voting_end: PAST })),
        });
        store.maxRows = 1000;
        const out = await countPastWindows(guardDb(store.client, 'read', 't'), ORG, NOW);
        expect(out.elections).toBe(1200);
    });

    it('says to run when the clock columns are missing', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'government_motions' ? { code: '42703', message: 'column government_motions.closes_at does not exist' } : null);
        await expect(countPastWindows(guardDb(store.client, 'read', 't'), ORG, NOW)).rejects.toThrow(CLOCK_MIGRATION);
    });

    it('refuses without an org', async () => {
        const store = makeRowStore(seed());
        await expect(countPastWindows(guardDb(store.client, 'read', 't'), '', NOW)).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });

    it('lacksVoterCount: Voting, a positive turnout rule, and no voter count (NULL, or the 0 v15 wrote on a failed lookup)', () => {
        const e = (over: Row) => ({ status: 'Voting', min_voter_turnout_pct: 30, eligible_voter_count: null, ...over }) as Parameters<typeof lacksVoterCount>[0];
        expect(lacksVoterCount(e({}))).toBe(true);
        expect(lacksVoterCount(e({ eligible_voter_count: 0 }))).toBe(true);
        expect(lacksVoterCount(e({ eligible_voter_count: -1 }))).toBe(true);
        expect(lacksVoterCount(e({ min_voter_turnout_pct: '12.50' }))).toBe(true);
        expect(lacksVoterCount(e({ eligible_voter_count: 1 }))).toBe(false);
        expect(lacksVoterCount(e({ min_voter_turnout_pct: null }))).toBe(false);
        expect(lacksVoterCount(e({ min_voter_turnout_pct: 0 }))).toBe(false);
        expect(lacksVoterCount(e({ min_voter_turnout_pct: 'x' }))).toBe(false);
        for (const status of ['Draft', 'Candidacy', 'Counting', 'Counted']) expect(lacksVoterCount(e({ status })), status).toBe(false);
    });

    it('nextWindowOf: the stored instant the clock would act on, or null (manual only)', () => {
        expect(nextWindowOf({ id: 1, status: 'Draft', candidacy_start: PAST, candidacy_end: null, voting_end: null })).toBe(PAST);
        expect(nextWindowOf({ id: 1, status: 'Candidacy', candidacy_start: null, candidacy_end: FUTURE, voting_end: PAST })).toBe(FUTURE);
        expect(nextWindowOf({ id: 1, status: 'Voting', candidacy_start: null, candidacy_end: null, voting_end: PAST })).toBe(PAST);
        expect(nextWindowOf({ id: 1, status: 'Runoff', candidacy_start: PAST, candidacy_end: PAST, voting_end: PAST })).toBeNull();
    });

    it('clientRoleIdOf finds the Client as getSystemRoles does', () => {
        expect(clientRoleIdOf(systemRoleRows(ORG, 11) as never)).toBe(11);
        // Before the flag a name is no proof beside a set that may be the Client renamed; with only seeded names it is.
        expect(clientRoleIdOf([{ id: 5, name: 'Guests', is_system: false }, { id: 6, name: 'client', is_system: false }])).toBeNull();
        expect(clientRoleIdOf([{ id: 5, name: 'Member', is_system: false }, { id: 6, name: 'client', is_system: false }])).toBe(6);
        expect(clientRoleIdOf([])).toBeNull();
    });
});

describe('the report', () => {
    it('is counts in plain words, owes nothing and carries nothing', () => {
        expect(pastWindowsOutcome({ elections: 3, noVoterCount: 2, openMotions: 1, bannedSeats: 1, clientSeats: 2 })).toEqual({
            notices: [],
            carried: 0,
            defaulted: [
                { what: '3 elections are past a window and will be flagged for an electoral officer', rule: 'D-670' },
                { what: '2 elections in voting have no voter count for their turnout rule and will be flagged at the count', rule: 'D-636' },
                { what: '1 motion is in voting with no close time and stays open until someone concludes them', rule: 'D-25' },
                { what: '1 seat is held by a permanently banned member and stays held', rule: 'D-20' },
                { what: '2 seats are held by clients and stay held', rule: 'D-20' },
            ],
            unmatched: { count: 0, ids: [] },
        });
        expect(pastWindowsOutcome({ elections: 0, noVoterCount: 0, openMotions: 0, bannedSeats: 0, clientSeats: 0 }).defaulted).toEqual([]);
        expect(pastWindowsOutcome({ elections: 1, noVoterCount: 1, openMotions: 0, bannedSeats: 0, clientSeats: 0 }).defaulted.map((d) => d.what)).toEqual([
            '1 election is past a window and will be flagged for an electoral officer',
            '1 election in voting has no voter count for its turnout rule and will be flagged at the count',
        ]);
    });

    it('the step: release 16.0, the government tag, plan only, owes nothing', async () => {
        expect(pastWindowsStep).toMatchObject({ id: 'government.past_windows', release: '16.0', module: 'government', rule: 'D-670' });
        expect(pastWindowsStep.owedSources).toEqual([]);
        expect(pastWindowsStep.apply).toBeUndefined();
        const store = makeRowStore(seed());
        const out = await pastWindowsStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(out.defaulted.map((d) => d.rule)).toEqual(['D-670', 'D-636', 'D-25', 'D-20', 'D-20']);
    });

    it('is registered after the seat clean-up and before the place pins, and the registry is well-formed', () => {
        const at = UPLIFT_STEPS.indexOf(pastWindowsStep);
        expect(at).toBe(UPLIFT_STEPS.indexOf(governmentStep) + 1);
        expect(UPLIFT_STEPS[at + 1]).toBe(placePinsStep);
        expect(upliftRegistryProblems(UPLIFT_STEPS)).toEqual([]);
    });

    it('an --apply run writes nothing for it', async () => {
        const store = makeRowStore(seed());
        const report = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(NOW), steps: [pastWindowsStep], orgFilter: 'gov' });
        const step = report.orgs.find((o) => o.id === ORG)?.steps.find((s) => s.stepId === 'government.past_windows');
        expect(step?.status).toBe('ok');
        expect(store.writes().filter((c) => c.table !== 'release_notices')).toEqual([]);
    });
});
