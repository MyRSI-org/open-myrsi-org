import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb, type Row } from './fixtures/govReadsDb';
import { govWorld, ORG, OTHER, VIEWER, AUTHOR, SENATOR, SENATOR_2, CLIENT, ago } from './fixtures/govReadsWorld';
import { CERTIFY_BLOCKER_WORDS, certifyBlockerOf } from '../lib/governmentReads';

// =============================================================================
// The election record's additive fields and the elections list's filters
// =============================================================================
// The console and the count read `gov_election`. Who moved each step, the runoff this election went to and the one it
// came from, and, while Counted, what stands between the count and its seats (said before Certify, with Void as the
// way out). The list gains a title search and one office, both in SQL before the cap so its meta still speaks for the
// filtered rows. Every read stays org-scoped and strict: a failed read is `unavailable`, never "nothing in the way".

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: async () => ({ count: 4, saturated: false }) }));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));

const { readElectionRecord } = await import('../lib/db/government/reads/records');
const { readElectionsPage } = await import('../lib/db/government/reads/lists');

const OFFICER = { id: AUTHOR, permissions: ['gov:view', 'gov:electoral_officer'] };
let world: Record<string, Row[]>;
const rows = (t: string) => world[t];
const election = (id: number) => rows('government_elections').find((e) => e.id === id) as Row;
const candidate = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, election_id: 3, user_id: userId, platform_statement: null, declared_at: ago(6), withdrawn_at: null,
    is_winner: false, vote_count: 1, vote_percentage: '50', ...over,
});
const load = () => { h.db = makeGovReadsDb(world); };

beforeEach(() => {
    world = govWorld();
    // Election 3 is a Counted by-election for the Senate (3 seats; SENATOR and SENATOR_2 live, VIEWER's seat lapsed).
    world.government_election_candidates.push(candidate(31, VIEWER, { is_winner: true, vote_count: 3, vote_percentage: '75' }), candidate(32, CLIENT, { vote_count: 1, vote_percentage: '25' }));
    load();
});

describe('the record says who moved each step, and the runoff on either side', () => {
    it('names a person by the org-scoped roster and the clock as the clock; nothing on record is null', async () => {
        Object.assign(election(2), { candidacy_opened_at: ago(5), candidacy_opened_by: 'system:clock', nominations_closed_by: `user:${AUTHOR}`, voting_opened_by: 'user:900', polls_closed_by: null, ended_by: 'nonsense' });
        load();
        const r = await readElectionRecord(ORG, OFFICER, 2);
        expect(r?.election.candidacyOpenedAt).toBe(election(2).candidacy_opened_at);
        expect(r?.election.actors).toEqual({
            candidacyOpened: { by: 'clock' },
            nominationsClosed: { by: 'person', person: { id: AUTHOR, name: 'Author', avatarUrl: `https://x/${AUTHOR}.png` } },
            // Another org's member is never named here: a person nobody in this org can show.
            votingOpened: { by: 'person', person: null },
            pollsClosed: null,
            ended: null,
        });
        expect(JSON.stringify(r)).not.toContain('Foreigner');
    });

    it('a runoff names its parent, and the parent its runoff (newest), each only in this org', async () => {
        world.government_elections.push(
            { ...election(2), id: 7, title: 'President runoff', status: 'Draft', parent_election_id: 2 },
            { ...election(2), id: 8, organization_id: OTHER, title: 'Foreign runoff', status: 'Draft', parent_election_id: 2 },
        );
        load();
        const parent = await readElectionRecord(ORG, OFFICER, 2);
        expect(parent?.election.runoff).toEqual({ id: 7, title: 'President runoff', status: 'Draft' });
        expect(parent?.election.parent).toBeNull();
        const child = await readElectionRecord(ORG, OFFICER, 7);
        expect(child?.election.parent).toEqual({ id: 2, title: 'President' });
        expect(child?.election.runoff).toBeNull();
    });

    it('a foreign parent id names nothing', async () => {
        world.government_elections.push({ ...election(2), id: 7, title: 'Runoff', status: 'Draft', parent_election_id: 9 });
        load();
        expect((await readElectionRecord(ORG, OFFICER, 7))?.election.parent).toBeNull();
    });
});

describe('the certify blocker: said before the click, only while Counted', () => {
    it('nothing in the way: an ok block holding null', async () => {
        const r = await readElectionRecord(ORG, OFFICER, 3);
        expect(r?.certifyBlocker).toEqual({ state: 'ok', data: null });
    });

    it('is sent to an electoral officer alone: a member reads no blocker, and none of its reads run for them', async () => {
        // A winner on the Client role: the officer is told; nobody else may learn it (nor that a winner is banned).
        world.government_election_candidates.find((c) => c.id === 31)!.user_id = CLIENT;
        load();
        const officer = await readElectionRecord(ORG, OFFICER, 3);
        expect(officer?.certifyBlocker).toEqual({ state: 'ok', data: { code: 'winner_gone', words: CERTIFY_BLOCKER_WORDS.winner_gone } });
        for (const perms of [['gov:view'], ['gov:view', 'gov:participate'], ['gov:view', 'gov:admin', 'gov:manage']]) {
            load();
            const member = await readElectionRecord(ORG, { id: SENATOR, permissions: perms }, 3);
            expect(member, perms.join()).not.toHaveProperty('certifyBlocker');
            const tables = new Set(h.db.calls.map((c) => c.table));
            expect(tables.has('organization_bans'), perms.join()).toBe(false);
            expect(tables.has('government_branches'), perms.join()).toBe(false);
        }
    });

    it('is absent from a record that is not Counted', async () => {
        for (const id of [1, 2, 4]) expect(await readElectionRecord(ORG, OFFICER, id)).not.toHaveProperty('certifyBlocker');
    });

    const blockerOf = async () => {
        load();
        const r = await readElectionRecord(ORG, OFFICER, 3);
        expect(r?.certifyBlocker?.state).toBe('ok');
        return r?.certifyBlocker?.state === 'ok' ? r.certifyBlocker.data : undefined;
    };

    it('a winner who already holds the office (a by-election ends nobody)', async () => {
        world.government_election_candidates.find((c) => c.id === 31)!.user_id = SENATOR;
        expect((await blockerOf())?.code).toBe('winner_holds');
    });

    it('an office with no free seat', async () => {
        rows('government_positions').find((p) => p.id === 10)!.max_holders = 2;
        expect(await blockerOf()).toEqual({ code: 'office_full', words: CERTIFY_BLOCKER_WORDS.office_full });
    });

    it('an abolished office', async () => {
        rows('government_positions').find((p) => p.id === 10)!.archived_at = ago(1);
        expect((await blockerOf())?.code).toBe('office_archived');
    });

    it('an office that carries power and is not filled by election', async () => {
        rows('government_positions').find((p) => p.id === 10)!.fill_method = 'Appointed';
        expect((await blockerOf())?.code).toBe('not_electable');
    });

    it('a winner who holds another seat in this legislative chamber', async () => {
        world.government_positions.push({ ...rows('government_positions').find((p) => p.id === 10)!, id: 11, name: 'Whip', max_holders: 1 });
        world.government_position_holders.push({ id: 120, organization_id: ORG, position_id: 11, user_id: VIEWER, appointed_by_id: null, election_id: null, started_at: ago(3), term_ends_at: null, ended_at: null, end_reason: null });
        expect((await blockerOf())?.code).toBe('one_seat_per_chamber');
    });

    it('the chamber rule is legislative only: the same seat in an executive branch blocks nothing', async () => {
        rows('government_branches').find((b) => b.id === 1)!.branch_type = 'Executive';
        world.government_positions.push({ ...rows('government_positions').find((p) => p.id === 10)!, id: 11, name: 'Whip', max_holders: 1 });
        world.government_position_holders.push({ id: 120, organization_id: ORG, position_id: 11, user_id: VIEWER, appointed_by_id: null, election_id: null, started_at: ago(3), term_ends_at: null, ended_at: null, end_reason: null });
        expect(await blockerOf()).toBeNull();
    });

    it('a winner who withdrew, a winner on the Client role, and a count with no winner', async () => {
        world.government_election_candidates.find((c) => c.id === 31)!.withdrawn_at = ago(1);
        expect((await blockerOf())?.code).toBe('winner_gone');
        world = govWorld();
        world.government_election_candidates.push(candidate(31, CLIENT, { is_winner: true }));
        expect((await blockerOf())?.code).toBe('winner_gone');
        world = govWorld();
        world.government_election_candidates.push(candidate(31, VIEWER));
        expect((await blockerOf())?.code).toBe('no_winner');
    });

    it('a read that fails is unavailable, never "nothing in the way"', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: 'XX000', message: 'boom' } : null);
        const r = await readElectionRecord(ORG, OFFICER, 3);
        expect(r?.certifyBlocker).toEqual({ state: 'unavailable' });
    });

    it('every read it makes is scoped to the org', async () => {
        await readElectionRecord(ORG, OFFICER, 3);
        const reads = h.db.calls.filter((c) => c.verb === 'select' && !c.head);
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) expect(c.filters, `${c.table} ${c.columns}`).toContain(`eq:organization_id=${ORG}`);
    });
});

describe('the rule, pure (the writer\'s order)', () => {
    const base = { isByElection: false, winners: [{ userId: 1, withdrawn: false }], unseatableIds: [], office: { archived: false, maxHolders: 1, electable: true }, liveHolderIds: [], chamberConflict: false };
    it('a regular election replaces the holders it needs to; a by-election never does', () => {
        expect(certifyBlockerOf({ ...base, liveHolderIds: [9] })).toBeNull();
        expect(certifyBlockerOf({ ...base, isByElection: true, liveHolderIds: [9] })?.code).toBe('office_full');
        // A regular election with more winners than seats: only a void helps, so it never says "end a term first".
        expect(certifyBlockerOf({ ...base, winners: [{ userId: 1, withdrawn: false }, { userId: 2, withdrawn: false }] })).toEqual({
            code: 'office_too_small', words: 'This office has fewer seats than winners. Void it with a reason.',
        });
        expect(certifyBlockerOf({ ...base, isByElection: true, liveHolderIds: [9] })?.words)
            .toBe('This office has no free seat for the winner. Void it with a reason, or end a term first.');
    });
    it('every word set names Void as the way out', () => {
        for (const w of Object.values(CERTIFY_BLOCKER_WORDS)) expect(w).toMatch(/Void it with a reason/);
    });
});

describe('the elections list: search and office, in SQL', () => {
    it('the office narrows to its elections, the meta counted on the same rows', async () => {
        const p = await readElectionsPage(ORG, OFFICER, { limit: 25, before: null, statuses: null, officeId: 20 });
        expect(p.rows.map((r) => r.id)).toEqual([4, 2]);
        expect(p.meta.returned).toBe(2);
    });

    it('the search matches the title, case aside, and nothing typed changes the filter', async () => {
        expect((await readElectionsPage(ORG, OFFICER, { limit: 25, before: null, statuses: null, search: 'senate' })).rows.map((r) => r.id)).toEqual([3, 1]);
        expect((await readElectionsPage(ORG, OFFICER, { limit: 25, before: null, statuses: null, search: 'x),id.gt.(0' })).rows).toEqual([]);
    });

    it('a Counted or Concluded row names its standing winners (one gone from view as null); no other row carries winners', async () => {
        // Election 3 already has VIEWER as its winner (31): add one who withdrew, one this org cannot show, and another org's.
        world.government_election_candidates.push(
            candidate(33, SENATOR_2, { is_winner: true, withdrawn_at: ago(1) }),
            candidate(34, 777, { is_winner: true }),
            { ...candidate(35, 900, { is_winner: true }), organization_id: OTHER },
        );
        load();
        const p = await readElectionsPage(ORG, { id: SENATOR, permissions: ['gov:view'] }, { limit: 25, before: null, statuses: null });
        const byId = new Map(p.rows.map((r) => [r.id, r]));
        expect(byId.get(1)?.winners).toEqual([{ id: SENATOR, name: 'Senator One', avatarUrl: 'https://x/3.png' }]);
        expect(byId.get(3)?.winners).toEqual([{ id: VIEWER, name: 'Viewer', avatarUrl: 'https://x/1.png' }, null]);
        expect(byId.get(2)).not.toHaveProperty('winners');
        expect(byId.get(4)).not.toHaveProperty('winners');
        const winnerReads = h.db.calls.filter((c) => c.table === 'government_election_candidates');
        expect(winnerReads.length).toBe(1);
        for (const c of winnerReads) expect(c.filters).toContain(`eq:organization_id=${ORG}`);
    });

    it('a failed winners read fails the list, never "nobody won"', async () => {
        h.db.fail = (c) => (c.table === 'government_election_candidates' ? { code: 'XX000', message: 'boom' } : null);
        await expect(readElectionsPage(ORG, OFFICER, { limit: 25, before: null, statuses: null })).rejects.toThrow();
    });

    it('another org\'s office reads nothing of theirs', async () => {
        expect((await readElectionsPage(ORG, OFFICER, { limit: 25, before: null, statuses: null, officeId: 99 })).rows).toEqual([]);
    });
});
