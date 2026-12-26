import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, VIEWER, SENATOR, AUTHOR } from './fixtures/govReadsWorld';

// =============================================================================
// A SECRET motion carries no tally until its vote concluded, and never anyone's choice, on EVERY path
// =============================================================================
// The cast path writes a running tally onto the motion row (votes_for / against / abstain) whatever the ballot, and v15
// sent it for every motion, a secret one included, with the viewer's own `myVote` (the client hid both). A running tally
// of a secret ballot says how the early voters went. Every read now withholds it: the motions list, the motion record,
// and nothing else carries a motion's numbers at all. A concluded secret motion's result is public; one cancelled
// mid-vote never had a result. The world holds a legacy secret ballot that carried its voter (v15), so a reader that
// looked up "my vote" would find one.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        placedClientRoleId: async () => 3,
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: async () => ({ count: 4, saturated: false }) }));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));

const { getGovernmentState } = await import('../lib/db/government/structure');
const { readMotionsPage } = await import('../lib/db/government/reads/lists');
const { readMotionRecord } = await import('../lib/db/government/reads/records');
const { readGovOverview } = await import('../lib/db/government/reads/overview');
const { readGovCitizen } = await import('../lib/db/government/reads/citizen');

const viewer = (id: number) => ({ id, permissions: ['gov:view', 'gov:participate'] });
const TALLY_KEYS = /^(votesFor|votesAgainst|votesAbstain|votes_for|votes_against|votes_abstain)$/;

/**
 * Every motion-shaped object anywhere in `value` (an id beside a secret-ballot flag), with the keys it carries. A secret
 * one that has not concluded must carry no tally (no tally key, a `tally` only as null) and no `myVote`, ever.
 */
function secretMotionLeaks(value: unknown): string[] {
    const leaks: string[] = [];
    const walk = (v: unknown, path: string) => {
        if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
        if (!v || typeof v !== 'object') return;
        const o = v as Record<string, unknown>;
        const secret = o.isSecretBallot === true || o.is_secret_ballot === true;
        if (secret) {
            const concluded = o.status === 'Passed' || o.status === 'Failed';
            if ('myVote' in o) leaks.push(`${path}.myVote`);
            if (!concluded) {
                for (const k of Object.keys(o)) if (TALLY_KEYS.test(k)) leaks.push(`${path}.${k}`);
                if (o.tally !== undefined && o.tally !== null) leaks.push(`${path}.tally`);
            }
        }
        for (const [k, x] of Object.entries(o)) walk(x, `${path}.${k}`);
    };
    walk(value, '$');
    return leaks;
}

beforeEach(() => { h.db = makeGovReadsDb(govWorld()); });

describe('the government bundle', () => {
    it('carries no motion at all, so no tally and no choice, secret or open, for any viewer', async () => {
        for (const id of [VIEWER, SENATOR, AUTHOR]) {
            const state = await getGovernmentState(ORG, id) as Record<string, unknown>;
            expect(state).not.toHaveProperty('governmentMotions');
            expect(secretMotionLeaks(state), `viewer ${id}`).toEqual([]);
            expect(JSON.stringify(state)).not.toMatch(/votes_?[Ff]or|myVote|is_?[Ss]ecret_?[Bb]allot/);
        }
        // Vacuity: the world holds a secret motion in Voting with a running tally and a legacy ballot naming its voter.
        expect(h.db.tables.government_motions.some((m) => m.is_secret_ballot === true && m.status === 'Voting')).toBe(true);
    });
});

describe('the new reads', () => {
    it('the motions list: a secret motion\'s tally is null until it concluded; no row carries a choice', async () => {
        const p = await readMotionsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null });
        const byId = new Map(p.rows.map((r) => [r.id, r]));
        expect(byId.get(1)?.tally).toBeNull();
        expect(byId.get(4)?.tally).toBeNull();
        expect(byId.get(3)?.tally).toEqual({ for: 5, against: 2, abstain: 1 });
        expect(byId.get(2)?.tally).toEqual({ for: 1, against: 0, abstain: 0 });
        expect(secretMotionLeaks(p)).toEqual([]);
        expect(JSON.stringify(p)).not.toContain('myVote');
    });

    it('a secret motion\'s record: "N of M have voted", never the tally, never my choice (even where a row holds it)', async () => {
        const r = await readMotionRecord(ORG, viewer(VIEWER), 1);
        expect(r?.motion.tally).toBeNull();
        expect(r?.voted).toEqual({ state: 'ok', data: { count: 2, of: 4 } });
        expect(r?.me).toEqual({ hasVoted: true });
        expect(secretMotionLeaks(r)).toEqual([]);
        // The secret ballots' choices were never read for the viewer.
        expect(h.db.selects('government_motion_votes').filter((c) => c.columns?.includes('vote') && !c.head)).toEqual([]);
    });

    it('an open motion\'s record: the tally, and my own choice only', async () => {
        const r = await readMotionRecord(ORG, viewer(SENATOR), 2);
        expect(r?.motion.tally).toEqual({ for: 1, against: 0, abstain: 0 });
        expect(r?.me).toEqual({ hasVoted: true, myVote: 'for' });
        expect(r?.voted).toEqual({ state: 'ok', data: { count: 1, of: 2 } });
        expect((await readMotionRecord(ORG, viewer(VIEWER), 2))?.me).toEqual({ hasVoted: false });
    });

    it('a concluded secret motion shows its result; one cancelled mid-vote shows none', async () => {
        expect((await readMotionRecord(ORG, viewer(VIEWER), 3))?.motion.tally).toEqual({ for: 5, against: 2, abstain: 1 });
        expect((await readMotionRecord(ORG, viewer(VIEWER), 4))?.motion.tally).toBeNull();
        expect((await readMotionRecord(ORG, viewer(VIEWER), 3))?.voted).toBeNull();
    });

    it('the Overview and the citizen strip carry no motion numbers at all', async () => {
        const o = await readGovOverview(ORG);
        const c = await readGovCitizen(ORG, viewer(SENATOR));
        for (const out of [o, c]) {
            expect(secretMotionLeaks(out)).toEqual([]);
            expect(JSON.stringify(out)).not.toMatch(/votesFor|votes_for|"tally"|myVote/);
        }
    });
});
