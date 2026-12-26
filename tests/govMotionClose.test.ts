import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// A motion gets a close time and concludes on it
// =============================================================================
// `startMotionVote` writes `closes_at` (default 24 h, held to 1–72 h) in the same status-guarded
// UPDATE that opens the vote; a ballot after it is refused; ONE `closeMotion` serves the button and
// the clock — exact counts, sealed on `cast_at <= closes_at`, status-guarded so two closers conclude
// once. A motion whose close passed before the clock was watching is FLAGGED (owed work to
// gov:manage, told once, resolved by the conclusion or the cancel), never concluded late. A vote
// started before v16 (no close time) is never touched.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    broadcasts: [] as Array<{ org: unknown; event: string }>,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    notifyImpl: null as null | ((input: Record<string, unknown>) => Promise<{ recipientIds: number[]; notificationIds: number[] }>),
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: (org: unknown, event: string) => { h.broadcasts.push({ org, event }); return Promise.resolve(); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notices.push(input);
        return h.notifyImpl ? h.notifyImpl(input) : { recipientIds: [7, 8], notificationIds: [1, 2] };
    },
    resolveNotifications: async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; },
}));

const legislation = await import('../lib/db/government/legislation');
// The bundle's motions are gone; "have I voted?" is the strict reads' one rule (gov_motions, gov_motion, gov_citizen).
const { votedMotionIds } = await import('../lib/db/government/reads/lists');
const { tickMotions } = await import('../lib/db/government/govClock');

const ORG = 'org-1';
const HOUR = 3_600_000;
const T0 = Date.parse('2026-09-23T12:17:00.000Z');   // a tick off the hour boundary
const iso = (ms: number) => new Date(ms).toISOString();

const motion = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Motion ${id}`, status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null,
    voting_start: iso(T0 - 30 * HOUR), closes_at: iso(T0 - HOUR), concluded_at: null, concluded_by: null, flagged_at: null, flag_told_at: null,
    votes_for: 0, votes_against: 0, votes_abstain: 0, voting_end: null, ...over,
});

const votes = (motionId: number, vote: string, n: number, castAt: number, startId = 1): Row[] =>
    Array.from({ length: n }, (_, i) => ({ id: startId + i, organization_id: ORG, motion_id: motionId, user_id: startId + i, vote, cast_at: iso(castAt) }));

const tick = (over: Partial<GovTick> = {}): GovTick & { lines: Array<Record<string, unknown>> } => {
    const lines: Array<Record<string, unknown>> = [];
    return {
        organizationId: ORG, job: 'government_windows', nowIso: iso(T0), watchingSince: iso(T0 - 24 * HOUR), firstWatchedAt: iso(T0 - 90 * 24 * HOUR),
        deadlineMs: Date.now() + 60_000, log: (e) => { lines.push(e as Record<string, unknown>); }, lines, ...over,
    };
};

const row = (id: number) => rowsWhere(h.db, 'government_motions', { id })[0];

beforeEach(() => {
    h.db = makeGovDb({ government_motions: [], government_motion_votes: [], government_position_holders: [] });
    h.broadcasts = [];
    h.notices = [];
    h.resolves = [];
    h.notifyImpl = null;
});

describe('startMotionVote writes the close time', () => {
    const start = async (hours: unknown) => {
        h.db.tables.government_motions = [motion(1, { status: 'Open', voting_start: null, closes_at: null })];
        const before = Date.now();
        const r = await legislation.startMotionVote(1, ORG, hours);
        const m = row(1);
        return { r, m, spanHours: (Date.parse(String(m.closes_at)) - Date.parse(String(m.voting_start))) / HOUR, before };
    };

    it('defaults to 24 hours and returns the motion it opened', async () => {
        const { r, m, spanHours } = await start(undefined);
        expect(m.status).toBe('Voting');
        expect(spanHours).toBe(24);
        expect(r).toEqual({ id: 1, title: 'Motion 1', status: 'Voting', closesAt: m.closes_at, restrictedTo: null });
    });

    it('holds the length to 1–72 hours and refuses a non-number', async () => {
        expect((await start(200)).spanHours).toBe(72);
        expect((await start(0.2)).spanHours).toBe(1);
        expect((await start(6)).spanHours).toBe(6);
        expect((await start(null)).spanHours).toBe(24);
        h.db.tables.government_motions = [motion(1, { status: 'Open', closes_at: null })];
        await expect(legislation.startMotionVote(1, ORG, '48')).rejects.toThrow(/1 to 72 hours/);
        await expect(legislation.startMotionVote(1, ORG, Number.NaN)).rejects.toThrow(/1 to 72 hours/);
        expect(row(1).status).toBe('Open');
    });

    it('opens only an Open motion (null otherwise, nothing written)', async () => {
        h.db.tables.government_motions = [motion(1, { status: 'Voting', closes_at: iso(T0) })];
        expect(await legislation.startMotionVote(1, ORG, 1)).toBeNull();
        expect(row(1).closes_at).toBe(iso(T0));
        expect(h.broadcasts).toEqual([]);
    });
});

describe('a ballot after the close is refused', () => {
    it('refuses a vote once closes_at has passed, concluded or not', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() - 1000) })];
        await expect(legislation.castMotionVote(1, 42, 'for', ORG)).rejects.toThrow('Voting has closed.');
        expect(h.db.tables.government_motion_votes).toHaveLength(0);
    });

    // Acceptance and the seal read ONE clock. The database stamps a ballot that carries no cast_at
    // with its own now() at INSERT time, several round trips after the close check — a ballot
    // accepted at 19:59:59.9 could land at 20:00:00.15 and be silently left out of the count.
    it.each([[false], [true]])('a ballot accepted before the close is counted even if its insert lands after it (secret %s)', async (secret) => {
        const closes = Date.now() + 2_000;
        h.db.tables.government_motions = [motion(1, { closes_at: iso(closes), is_secret_ballot: secret })];
        h.db.tables.government_motion_voter_registry = [];
        h.db.after = (c) => {
            if (c.table !== 'government_motion_votes' || c.verb !== 'insert') return;
            // A roll-call ballot sent with no cast_at would be stamped at INSERT time.
            for (const v of h.db.tables.government_motion_votes) if (v.cast_at === undefined) v.cast_at = v.voter_hash ? iso(closes - 3 * HOUR) : iso(closes + 150);
        };
        await legislation.castMotionVote(1, 42, 'for', ORG);
        const r = await legislation.closeMotion(ORG, 1, 'system:government_windows', { nowIso: iso(closes + 60_000), watchingSince: iso(closes - 24 * HOUR) });
        expect(r).toEqual({ id: 1, title: 'Motion 1', status: 'Passed' });
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 1, votes_against: 0, voting_end: iso(closes) });
    });

    it('accepts one before it, and a vote started before v16 (no close time) as before', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() + HOUR) }), motion(2, { closes_at: null })];
        await legislation.castMotionVote(1, 42, 'for', ORG);
        await legislation.castMotionVote(2, 42, 'for', ORG);
        expect(h.db.tables.government_motion_votes).toHaveLength(2);
        expect(row(1).votes_for).toBe(1);
    });
});

describe('closeMotion — one path, exact, sealed, once', () => {
    it('counts past the 1,000-row cap exactly (800 for, 700 against ⇒ Passed 800–700)', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() + HOUR) })];
        h.db.tables.government_motion_votes = [...votes(1, 'for', 800, Date.now() - HOUR), ...votes(1, 'against', 700, Date.now() - HOUR, 5000)];
        const r = await legislation.closeMotion(ORG, 1, 'user:5');
        expect(r).toEqual({ id: 1, title: 'Motion 1', status: 'Passed' });
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 800, votes_against: 700, votes_abstain: 0, concluded_by: 'user:5' });
        expect(h.broadcasts).toEqual([{ org: ORG, event: 'government_update' }]);
    });

    it('seals on the close time: a ballot that landed after it does not count', async () => {
        const closes = Date.now() - HOUR;
        h.db.tables.government_motions = [motion(1, { closes_at: iso(closes) })];
        h.db.tables.government_motion_votes = [...votes(1, 'for', 2, closes - 1000), ...votes(1, 'against', 3, closes + 1000, 100)];
        await legislation.closeMotion(ORG, 1, 'user:5');
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 2, votes_against: 0, voting_end: iso(closes) });
    });

    it('counts only this org\'s ballots', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() + HOUR) })];
        h.db.tables.government_motion_votes = [
            ...votes(1, 'against', 1, Date.now() - HOUR),
            ...votes(1, 'for', 5, Date.now() - HOUR, 100).map((v) => ({ ...v, organization_id: 'org-2' })),
        ];
        await legislation.closeMotion(ORG, 1, 'user:5');
        expect(row(1)).toMatchObject({ status: 'Failed', votes_for: 0, votes_against: 1 });
    });

    it('a recount racing the close never overwrites the sealed result', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() + HOUR) })];
        h.db.after = (c) => {
            // The ballot lands, then a manager concludes before the recount writes.
            if (c.table === 'government_motion_votes' && c.verb === 'insert') Object.assign(row(1), { status: 'Passed', votes_for: 99 });
        };
        await legislation.castMotionVote(1, 42, 'against', ORG);
        expect(row(1)).toMatchObject({ status: 'Passed', votes_for: 99, votes_against: 0 });
    });

    it('the viewer\'s hasVoted: an open ballot by its voter, a SECRET one by the registry', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(Date.now() + HOUR) }), motion(2, { is_secret_ballot: true, closes_at: iso(Date.now() + HOUR) }), motion(3, { closes_at: iso(Date.now() + HOUR) })];
        h.db.tables.government_motion_voter_registry = [];
        await legislation.castMotionVote(1, 42, 'for', ORG);
        await legislation.castMotionVote(2, 42, 'against', ORG);
        const voted = await votedMotionIds(ORG, 42, [1, 2, 3]);
        expect([...voted].sort()).toEqual([1, 2]);
        // Another member has voted on none of them.
        expect([...(await votedMotionIds(ORG, 43, [1, 2, 3]))]).toEqual([]);
    });

    it('closes only a motion in Voting — Open, Cancelled and Passed are left alone', async () => {
        h.db.tables.government_motions = [motion(1, { status: 'Open' }), motion(2, { status: 'Cancelled' }), motion(3, { status: 'Passed', votes_for: 9 })];
        for (const id of [1, 2, 3]) expect(await legislation.closeMotion(ORG, id, 'user:5')).toBeNull();
        expect(h.db.writes('government_motions')).toEqual([]);
        expect(row(3).votes_for).toBe(9);
        expect(h.resolves).toEqual([]);
    });

    it('refuses an actor that is not user:<id> or system:<reason>, and a missing org', async () => {
        h.db.tables.government_motions = [motion(1)];
        await expect(legislation.closeMotion(ORG, 1, 'admin')).rejects.toThrow(/concludedBy/);
        await expect(legislation.closeMotion('', 1, 'user:5')).rejects.toThrow(/organizationId is required/);
        expect(row(1).status).toBe('Voting');
    });

    it('the button and a tick racing on one motion conclude it ONCE', async () => {
        const now = Date.now();
        h.db.tables.government_motions = [motion(1, { closes_at: iso(now - HOUR) })];
        h.db.tables.government_motion_votes = votes(1, 'for', 3, now - 2 * HOUR);
        const t = tick({ nowIso: iso(now), watchingSince: iso(now - 24 * HOUR) });
        const [byHand, byClock] = await Promise.all([legislation.closeMotion(ORG, 1, 'user:5'), tickMotions(t)]);
        const conclusions = [byHand !== null, t.lines.some((l) => l.outcome === 'concluded')].filter(Boolean);
        expect(conclusions).toHaveLength(1);
        expect(h.db.writes('government_motions').length).toBeGreaterThanOrEqual(1);
        // One conclusion: one flag resolve and one end-of-vote resolve of the owed votes.
        expect(h.resolves.filter((r) => (r.types as string[])[0] === 'motion_flag')).toHaveLength(1);
        expect(h.resolves.filter((r) => (r.types as string[])[0] === 'motion_vote_open')).toHaveLength(1);
        expect(row(1).status).toBe('Passed');
    });

    it('a successful close resolves the motion\'s motion_flag action', async () => {
        h.db.tables.government_motions = [motion(1, { flagged_at: iso(T0 - HOUR) })];
        await legislation.closeMotion(ORG, 1, 'user:5');
        expect(h.resolves).toEqual([
            { organizationId: ORG, source: 'government', sourceId: 'motion:1', scope: 'group', resolvedBy: { by: 'user', userId: 5 }, types: ['motion_flag'] },
            // The vote ended, so every voter's owed vote closes as the system's, its signal naming the motion's whole
            // audience (never the rows it closed: those are the members who did not vote).
            { organizationId: ORG, source: 'government', sourceId: 'motion:1', scope: 'group', resolvedBy: { by: 'system', reason: 'closed' }, types: ['motion_vote_open'], signal: 'audience' },
        ]);
    });

    it('a cancel is status-guarded, records who, and resolves the flag', async () => {
        h.db.tables.government_motions = [motion(1, { flagged_at: iso(T0 - HOUR) }), motion(2, { status: 'Passed' })];
        expect(await legislation.cancelMotion(2, ORG, 5)).toBeNull();
        expect(row(2).status).toBe('Passed');
        expect(await legislation.cancelMotion(1, ORG, 5)).toEqual({ id: 1, title: 'Motion 1', status: 'Cancelled' });
        expect(row(1)).toMatchObject({ status: 'Cancelled', concluded_by: 'user:5' });
        expect(h.resolves).toEqual([
            expect.objectContaining({ sourceId: 'motion:1', types: ['motion_flag'], resolvedBy: { by: 'user', userId: 5 } }),
            expect.objectContaining({ sourceId: 'motion:1', types: ['motion_vote_open'], resolvedBy: { by: 'system', reason: 'cancelled' }, scope: 'group', signal: 'audience' }),
        ]);
    });
});

describe('tickMotions — the clock', () => {
    it('concludes a motion that closed while it was watching, as the clock, sealed on the close', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - HOUR) })];
        h.db.tables.government_motion_votes = [...votes(1, 'against', 2, T0 - 2 * HOUR), ...votes(1, 'for', 5, T0 - 30 * 60_000, 50)];
        const t = tick();
        expect(await tickMotions(t)).toEqual({ changed: true });
        expect(row(1)).toMatchObject({ status: 'Failed', votes_for: 0, votes_against: 2, concluded_by: 'system:government_windows', voting_end: iso(T0 - HOUR) });
        expect(t.lines).toEqual([{ subject: 'government_motion', recordId: '1', outcome: 'concluded' }]);
        expect(h.notices).toEqual([]);
        expect(h.broadcasts).toEqual([]);   // the runner broadcasts once per org
    });

    it('FLAGS (never concludes) a motion whose close passed before it was watching, and tells gov:manage once', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        const t = tick();
        expect(await tickMotions(t)).toEqual({ changed: true });
        expect(row(1)).toMatchObject({ status: 'Voting', flagged_at: iso(T0), flag_told_at: iso(T0), concluded_at: null });
        expect(h.notices).toEqual([expect.objectContaining({
            organizationId: ORG, to: { permission: 'gov:manage' }, kind: 'action', category: 'work', source: 'government',
            sourceId: 'motion:1', type: 'motion_flag', link: '?view=government&page=motions&motion=1', push: false,
        })]);
        expect(JSON.stringify(h.notices[0])).not.toContain('Motion 1');   // generic: no title
        expect(t.lines).toEqual([
            { subject: 'government_motion', recordId: '1', outcome: 'flagged' },
            { subject: 'government_motion', recordId: '1', outcome: 'told', count: 2 },
        ]);
        // A second tick sends nothing and moves nothing.
        const again = tick({ nowIso: iso(T0 + 5 * 60_000) });
        expect(await tickMotions(again)).toEqual({ changed: false });
        expect(h.notices).toHaveLength(1);
        expect(row(1).status).toBe('Voting');
    });

    it('two ticks racing on a missed motion flag it once and tell once', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        const a = tick();
        const b = tick();
        await Promise.all([tickMotions(a), tickMotions(b)]);
        expect([...a.lines, ...b.lines].filter((l) => l.outcome === 'flagged')).toHaveLength(1);
        expect(h.notices).toHaveLength(1);
    });

    it('two ticks retrying one untold flag on the hour tell it once', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR), flagged_at: iso(T0 - 2 * HOUR) })];
        const onTheHour = '2026-09-23T13:00:10.000Z';
        await Promise.all([tickMotions(tick({ nowIso: onTheHour })), tickMotions(tick({ nowIso: onTheHour }))]);
        expect(h.notices).toHaveLength(1);
    });

    it('closeMotion as the clock refuses a motion that fell due before the clock was watching', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        expect(await legislation.closeMotion(ORG, 1, 'system:government_windows', { nowIso: iso(T0), watchingSince: iso(T0 - 24 * HOUR) })).toBeNull();
        expect(row(1).status).toBe('Voting');
    });

    it('a motion flagged by another replica between the read and the close is not concluded', async () => {
        const now = Date.now();
        h.db.tables.government_motions = [motion(1, { closes_at: iso(now - HOUR) })];
        let flagged = false;
        h.db.after = (c) => {
            if (!flagged && c.table === 'government_motions' && c.verb === 'select' && c.columns === 'id, status, closes_at') {
                flagged = true;
                row(1).flagged_at = iso(now - 1000);
            }
        };
        const t = tick({ nowIso: iso(now), watchingSince: iso(now - 24 * HOUR) });
        await tickMotions(t);
        expect(row(1).status).toBe('Voting');
        expect(t.lines.some((l) => l.outcome === 'concluded')).toBe(false);
    });

    it('never touches a vote started before v16 (no close time), or one not yet due', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: null }), motion(2, { closes_at: iso(T0 + HOUR) })];
        const t = tick();
        expect(await tickMotions(t)).toEqual({ changed: false });
        expect(h.db.writes()).toEqual([]);
    });

    it('nobody to tell: un-claims, says told_nobody, and retries only on the hour', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        h.notifyImpl = async () => ({ recipientIds: [], notificationIds: [] });
        const t = tick();
        await tickMotions(t);
        expect(row(1)).toMatchObject({ flagged_at: iso(T0), flag_told_at: null });
        expect(t.lines.map((l) => l.outcome)).toEqual(['flagged', 'told_nobody']);
        // Five minutes on, mid-hour: no retry.
        const mid = tick({ nowIso: iso(T0 + 5 * 60_000) });
        await tickMotions(mid);
        expect(h.notices).toHaveLength(1);
        // On the hour: retried, and now somebody holds gov:manage.
        h.notifyImpl = null;
        const onTheHour = tick({ nowIso: '2026-09-23T13:00:30.000Z' });
        await tickMotions(onTheHour);
        expect(h.notices).toHaveLength(2);
        expect(row(1).flag_told_at).toBe('2026-09-23T13:00:30.000Z');
    });

    it('a notice that throws un-claims (so it is told again), and the first tick after a restart re-tells', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        h.notifyImpl = async () => { throw new Error('push infra down'); };
        const t = tick();
        await tickMotions(t);
        expect(row(1).flag_told_at).toBeNull();
        expect(t.lines.map((l) => l.outcome)).toEqual(['flagged', 'failed']);
        h.notifyImpl = null;
        // The watch restarted (e.g. Government switched off and on): its first tick re-tells.
        const restarted = tick({ nowIso: iso(T0 + 7 * 60_000), watchingSince: iso(T0 + 6 * 60_000) });
        await tickMotions(restarted);
        expect(row(1).flag_told_at).toBe(iso(T0 + 7 * 60_000));
    });

    it('a motion concluded while its flag was being told has the fresh rows resolved at once', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 48 * HOUR) })];
        h.notifyImpl = async () => {
            row(1).status = 'Passed';   // a manager concluded it meanwhile
            return { recipientIds: [7], notificationIds: [1] };
        };
        await tickMotions(tick());
        expect(h.resolves.filter((r) => (r.types as string[])[0] === 'motion_flag'))
            .toEqual([expect.objectContaining({ sourceId: 'motion:1', types: ['motion_flag'], resolvedBy: { by: 'system', reason: 'closed' } })]);
    });

    it('one motion\'s failure does not stop the next', async () => {
        h.db.tables.government_motions = [motion(1, { closes_at: iso(T0 - 2 * HOUR) }), motion(2, { closes_at: iso(T0 - HOUR) })];
        h.db.fail = (c) => (c.table === 'government_motion_votes' && c.preds.some((p) => p.col === 'motion_id' && p.val === 1) ? { code: 'XX000', message: 'down' } : null);
        const t = tick();
        await tickMotions(t);
        expect(row(1).status).toBe('Voting');
        expect(row(2).status).not.toBe('Voting');
        expect(t.lines).toEqual([
            { subject: 'government_motion', recordId: '1', outcome: 'failed' },
            { subject: 'government_motion', recordId: '2', outcome: 'concluded' },
        ]);
    });

    it('starts nothing past the soft deadline', async () => {
        h.db.tables.government_motions = [motion(1)];
        const t = tick({ deadlineMs: Date.now() - 1 });
        await tickMotions(t);
        expect(row(1).status).toBe('Voting');
        expect(t.lines).toEqual([{ subject: 'government_motion', recordId: null, outcome: 'deferred' }]);
    });

    it('refuses a tick with no org', async () => {
        await expect(tickMotions(tick({ organizationId: '' }))).rejects.toThrow(/organizationId is required/);
    });

    // 16.0.6: one probe before the two scans (tests/govClockDueProbe.test.ts holds them to one definition).
    it('an org with nothing due costs one read (was two): the probe, and no scan', async () => {
        h.db.tables.government_motions = [
            motion(1, { closes_at: iso(T0 + HOUR) }),
            motion(2, { closes_at: null }),
            motion(3, { status: 'Passed', closes_at: iso(T0 - HOUR) }),
            motion(4, { flagged_at: iso(T0 - HOUR), flag_told_at: iso(T0 - HOUR) }),
            { ...motion(5), organization_id: 'org-other' },
        ];
        expect(await tickMotions(tick())).toEqual({ changed: false });
        const reads = h.db.calls.filter((c) => c.table === 'government_motions');
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({ verb: 'select', columns: 'id', limit: 1 });
    });

    it('a probe that cannot be read scans as before: a due motion still concludes', async () => {
        h.db.tables.government_motions = [motion(1)];
        h.db.fail = (c) => (c.table === 'government_motions' && c.verb === 'select' && c.columns === 'id' && c.limit === 1 ? { code: 'PGRST000', message: 'down' } : null);
        const t = tick();
        expect(await tickMotions(t)).toEqual({ changed: true });
        expect(row(1).status).not.toBe('Voting');
    });
});
