import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, VIEWER, AUTHOR, SENATOR, SENATOR_2 } from './fixtures/govReadsWorld';

// =============================================================================
// No named ballot, ever
// =============================================================================
// Who voted is known, how never. No Government read returns a ballot, a pseudonym or a choice; the only ballot facts
// that leave the server are the VIEWER's own "have I voted" and "is my ballot sealed", read from their own registry
// row (a change opens a blank ballot: the app never shows anyone their own past choices). No reader but the officer's
// projection (tests/govProjectionGate.test.ts) even reads the ballots table. While the polls are open a candidate's
// cached count is not shown either.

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

const { readElectionsPage } = await import('../lib/db/government/reads/lists');
const { readElectionRecord } = await import('../lib/db/government/reads/records');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { readGovCitizen } = await import('../lib/db/government/reads/citizen');
const { readOfficeRecord } = await import('../lib/db/government/reads/office');
const { getElectionsState } = await import('../lib/db/government/elections');

const BALLOT_WORDS = /voter_hash|voterHash|hash-|rank_order|rankOrder|candidate_id|"choices"|"ballots?":/;
const asMember = (id: number) => ({ id, permissions: ['gov:view', 'gov:participate', 'gov:electoral_officer'] });

beforeEach(() => { h.db = makeGovReadsDb(govWorld()); });

async function everyRead(viewerId: number): Promise<unknown[]> {
    const v = asMember(viewerId);
    return [
        await readElectionsPage(ORG, v, { limit: 25, before: null, statuses: null }),
        await readElectionRecord(ORG, v, 1),
        await readElectionRecord(ORG, v, 2),
        await readElectionRecord(ORG, v, 3),
        await readGovOverview(ORG),
        await readGovCitizen(ORG, v),
        await readOfficeRecord(ORG, v, 10),
        await getElectionsState(ORG, viewerId),
    ];
}

describe('no read names a ballot', () => {
    it('no output carries a pseudonym, a ballot row or a choice, for any viewer', async () => {
        for (const id of [VIEWER, AUTHOR, SENATOR, SENATOR_2]) {
            const text = JSON.stringify(await everyRead(id));
            expect(text, `viewer ${id}`).not.toMatch(BALLOT_WORDS);
        }
    });

    it('no reader but the projection reads the ballots table at all', async () => {
        for (const id of [VIEWER, SENATOR_2]) await everyRead(id);
        expect(h.db.selects('government_election_votes')).toEqual([]);
    });

    it('every registry read is the viewer\'s own row (or a head count of how many voted)', async () => {
        for (const id of [VIEWER, AUTHOR, SENATOR_2]) {
            h.db.calls.length = 0;
            await everyRead(id);
            const reads = h.db.selects('government_election_voter_registry');
            expect(reads.length).toBeGreaterThan(0);
            for (const c of reads) {
                if (c.head) continue;
                expect(c.filters, `${c.columns}`).toContain(`eq:user_id=${id}`);
            }
        }
    });
});

describe('the viewer\'s own facts, and only those', () => {
    it('an election carries hasVoted and sealed for the viewer: nothing about how, nothing about anyone else', async () => {
        const voted = await readElectionRecord(ORG, asMember(SENATOR_2), 2);
        expect(voted?.me).toEqual({ hasVoted: true, sealed: false, mayProject: false });
        expect(Object.keys(voted?.me ?? {})).toEqual(['hasVoted', 'sealed', 'mayProject']);
        const notYet = await readElectionRecord(ORG, asMember(VIEWER), 2);
        expect(notYet?.me.hasVoted).toBe(false);
        expect(notYet?.election.hasVoted).toBe(false);
        // A sealed ballot says so to its owner.
        h.db.tables.government_election_voter_registry.find((r) => r.user_id === SENATOR_2)!.sealed_at = new Date().toISOString();
        expect((await readElectionRecord(ORG, asMember(SENATOR_2), 2))?.me.sealed).toBe(true);
    });

    it('while the polls are open no candidate carries a count, though the rows hold one; once counted, they do', async () => {
        const open = await readElectionRecord(ORG, asMember(VIEWER), 2);
        expect(open?.candidates.state).toBe('ok');
        if (open?.candidates.state !== 'ok') throw new Error('unreachable');
        expect(open.candidates.data.map((c) => c.id)).toEqual([21, 22]);
        for (const c of open.candidates.data) {
            expect(c).not.toHaveProperty('votes');
            expect(c).not.toHaveProperty('percent');
            expect(c).not.toHaveProperty('isWinner');
        }
        const counted = await readElectionRecord(ORG, asMember(VIEWER), 1);
        expect(counted?.candidates.state === 'ok' && counted.candidates.data.map((c) => [c.id, c.votes, c.percent, c.isWinner])).toEqual([
            [11, 2, 66.67, true], [12, 1, 33.33, false],
        ]);
    });

    it('turnout says how many voted, never who', async () => {
        const r = await readElectionRecord(ORG, asMember(VIEWER), 2);
        expect(r?.turnout).toEqual({ state: 'ok', data: { voters: 2, electorate: 4, electorateSource: 'snapshot', percent: 50, quorumPct: 50, reached: true } });
        expect(JSON.stringify(r)).not.toMatch(/Senator Two.*voted|"voters":\[/);
    });
});
