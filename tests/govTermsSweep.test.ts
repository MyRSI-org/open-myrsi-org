import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';
import type { GovTick } from '../lib/sweeps';

// =============================================================================
// The hourly terms job: warn once, record the lapse, close a departed holder's seat
// =============================================================================
// A term is enforced only where one was recorded. 14 days out, the people who can refill the seat
// are told ONCE (claim `term_warned_at`, then notify; a throw or nobody-to-tell releases the
// claim). A seat past its recorded end is ended AT that end, 'term_ended'. The backstop for a
// vacate that did not happen at the departure: a soft-deleted member's live seat closes at the
// deletion ('org_left'); a member under an active PERMANENT ban placed on or after the org's v16
// line closes at the ban ('removed'). A pre-v16 ban, a temporary or lifted ban and a Client stay
// seated.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    notices: [] as Array<Record<string, unknown>>,
    notifyImpl: null as null | ((input: Record<string, unknown>) => Promise<{ recipientIds: number[]; notificationIds: number[] }>),
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notices.push(input);
        return h.notifyImpl ? h.notifyImpl(input) : { recipientIds: [7, 8, 9], notificationIds: [1, 2, 3] };
    },
    resolveNotifications: async () => 0,
}));

const { tickTerms } = await import('../lib/db/government/govClock');

const ORG = 'org-1';
const DAY = 86_400_000;
const T0 = Date.parse('2026-09-23T12:20:00.000Z');
const FLOOR = iso(T0 - 30 * DAY);   // the org's v16 line (first_watched_at)
function iso(ms: number) { return new Date(ms).toISOString(); }

const seat = (id: number, userId: number, positionId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(T0 - 200 * DAY),
    term_ends_at: null, term_warned_at: null, ended_at: null, end_reason: null, ...over,
});
const member = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, deleted_at: null, ...over });

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: [
            { id: 3, organization_id: ORG, fill_method: 'Elected' },
            { id: 4, organization_id: ORG, fill_method: 'Appointed' },
        ],
        government_position_holders: [],
        users: [],
        organization_bans: [],
    });
    h.notices = [];
    h.notifyImpl = null;
});

const tick = (over: Partial<GovTick> = {}): GovTick & { lines: Array<Record<string, unknown>> } => {
    const lines: Array<Record<string, unknown>> = [];
    return {
        organizationId: ORG, job: 'government_terms', nowIso: iso(T0), watchingSince: iso(T0 - DAY), firstWatchedAt: FLOOR,
        deadlineMs: Date.now() + 60_000, log: (e) => { lines.push(e as Record<string, unknown>); }, lines, ...over,
    };
};
const holder = (id: number) => rowsWhere(h.db, 'government_position_holders', { id })[0];

describe('the 14-day warning', () => {
    beforeEach(() => {
        h.db.tables.government_position_holders = [
            seat(100, 10, 3, { term_ends_at: iso(T0 + 10 * DAY) }),     // Elected, ending in 10 days
            seat(101, 11, 4, { term_ends_at: iso(T0 + 13 * DAY) }),     // Appointed, ending in 13 days
            seat(102, 12, 3, { term_ends_at: iso(T0 + 20 * DAY) }),     // not yet within 14 days
            seat(103, 13, 3),                                           // open-ended
        ];
        h.db.tables.users = [member(10), member(11), member(12), member(13)];
    });

    it('tells the people who can refill each seat, once: electoral officers for an Elected seat, gov:manage for any other', async () => {
        const t = tick();
        expect(await tickTerms(t)).toEqual({ changed: false });
        expect(h.notices).toEqual([
            expect.objectContaining({ to: { permission: 'gov:electoral_officer' }, kind: 'fyi', category: 'work', source: 'government', sourceId: 'position:3', type: 'gov_term_ending', link: '?view=government&page=overview&office=3' }),
            expect.objectContaining({ to: { permission: 'gov:manage' }, kind: 'fyi', sourceId: 'position:4', type: 'gov_term_ending' }),
        ]);
        expect(holder(100).term_warned_at).toBe(iso(T0));
        expect(holder(101).term_warned_at).toBe(iso(T0));
        expect(holder(102).term_warned_at).toBeNull();
        expect(holder(103).term_warned_at).toBeNull();
        expect(t.lines).toEqual([
            { subject: 'government_holder', recordId: '100', outcome: 'warned', count: 3 },
            { subject: 'government_holder', recordId: '101', outcome: 'warned', count: 3 },
        ]);
        // A second run (a double tick under the fail-open lease, or the next hour) sends nothing.
        await tickTerms(tick({ nowIso: iso(T0 + 3_600_000) }));
        expect(h.notices).toHaveLength(2);
    });

    it('two runs racing on one seat warn once', async () => {
        await Promise.all([tickTerms(tick()), tickTerms(tick())]);
        expect(h.notices.filter((n) => n.sourceId === 'position:3')).toHaveLength(1);
    });

    it('a notice that throws releases the claim and is tried again next hour', async () => {
        h.notifyImpl = async () => { throw new Error('down'); };
        const t = tick();
        await tickTerms(t);
        expect(holder(100).term_warned_at).toBeNull();
        expect(t.lines.map((l) => l.outcome)).toEqual(['failed', 'failed']);
        h.notifyImpl = null;
        await tickTerms(tick({ nowIso: iso(T0 + 3_600_000) }));
        expect(holder(100).term_warned_at).toBe(iso(T0 + 3_600_000));
    });

    it('nobody to tell: the claim is released and it says told_nobody', async () => {
        h.notifyImpl = async () => ({ recipientIds: [], notificationIds: [] });
        const t = tick();
        await tickTerms(t);
        expect(holder(100).term_warned_at).toBeNull();
        expect(t.lines.map((l) => l.outcome)).toEqual(['told_nobody', 'told_nobody']);
    });

    it('the body is generic: no name, no office, no date', async () => {
        await tickTerms(tick());
        for (const n of h.notices) {
            expect(String(n.title)).toBe('A term of office ends within 14 days');
            expect(String(n.body)).toBe('Decide who holds it next.');
        }
    });
});

describe('the lapse record', () => {
    it('ends a seat past its recorded end AT that end, term_ended; an open-ended seat never lapses', async () => {
        h.db.tables.government_position_holders = [
            seat(100, 10, 3, { term_ends_at: iso(T0 - 2 * DAY) }),
            seat(101, 11, 3),
            seat(102, 12, 3, { term_ends_at: iso(T0 + DAY) }),
        ];
        h.db.tables.users = [member(10), member(11), member(12)];
        const t = tick();
        expect(await tickTerms(t)).toEqual({ changed: true });
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - 2 * DAY), end_reason: 'term_ended' });
        expect(holder(101)).toMatchObject({ ended_at: null, end_reason: null });
        expect(holder(102)).toMatchObject({ ended_at: null });
        expect(t.lines).toContainEqual({ subject: 'government_holder', recordId: '100', outcome: 'lapsed' });
        // A term that has already ended is not warned about (only 102, ending tomorrow, is).
        expect(holder(100).term_warned_at).toBeNull();
        expect(holder(102).term_warned_at).toBe(iso(T0));
        expect(h.notices).toHaveLength(1);
        // Recorded once.
        const again = tick();
        await tickTerms(again);
        expect(again.lines.some((l) => l.outcome === 'lapsed')).toBe(false);
    });

    it('a seat already ended keeps its own end and reason', async () => {
        h.db.tables.government_position_holders = [seat(100, 10, 3, { term_ends_at: iso(T0 - 2 * DAY), ended_at: iso(T0 - 5 * DAY), end_reason: 'removed' })];
        await tickTerms(tick());
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - 5 * DAY), end_reason: 'removed' });
    });

    it('a seat ended by someone else between the scan and the write keeps that end', async () => {
        h.db.tables.government_position_holders = [seat(100, 10, 3, { term_ends_at: iso(T0 - 2 * DAY) })];
        h.db.tables.users = [member(10)];
        let once = false;
        h.db.after = (c) => {
            if (!once && c.table === 'government_position_holders' && c.verb === 'select') {
                once = true;
                Object.assign(holder(100), { ended_at: iso(T0 - 3 * DAY), end_reason: 'removed' });
            }
        };
        await tickTerms(tick());
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - 3 * DAY), end_reason: 'removed' });
    });
});

describe('departed holders (the backstop)', () => {
    beforeEach(() => {
        h.db.tables.government_position_holders = [
            seat(100, 10, 3),   // soft-deleted member
            seat(101, 11, 3),   // permanent ban placed after the v16 line
            seat(102, 12, 3),   // permanent ban placed BEFORE the v16 line
            seat(103, 13, 3),   // temporary ban
            seat(104, 14, 3),   // permanent ban, lifted
            seat(105, 15, 3),   // a Client
            seat(106, 16, 3),   // an ordinary member
        ];
        h.db.tables.users = [
            member(10, { deleted_at: iso(T0 - 3 * DAY) }), member(11), member(12), member(13), member(14), member(15, { role_id: 1 }), member(16),
        ];
        h.db.tables.organization_bans = [
            { id: 1, organization_id: ORG, user_id: 11, banned_at: iso(T0 - 2 * DAY), expires_at: null, lifted_at: null },
            { id: 2, organization_id: ORG, user_id: 12, banned_at: iso(T0 - 60 * DAY), expires_at: null, lifted_at: null },
            { id: 3, organization_id: ORG, user_id: 13, banned_at: iso(T0 - DAY), expires_at: iso(T0 + 5 * DAY), lifted_at: null },
            { id: 4, organization_id: ORG, user_id: 14, banned_at: iso(T0 - DAY), expires_at: null, lifted_at: iso(T0 - 60_000) },
            // Another org's ban on the same member id never counts here.
            { id: 5, organization_id: 'org-2', user_id: 16, banned_at: iso(T0 - DAY), expires_at: null, lifted_at: null },
        ];
    });

    it('closes a deleted member\'s seat at the deletion and a post-line permanent ban\'s at the ban; leaves the rest seated', async () => {
        const t = tick();
        expect(await tickTerms(t)).toEqual({ changed: true });
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - 3 * DAY), end_reason: 'org_left' });
        expect(holder(101)).toMatchObject({ ended_at: iso(T0 - 2 * DAY), end_reason: 'removed' });
        for (const id of [102, 103, 104, 105, 106]) expect(holder(id), String(id)).toMatchObject({ ended_at: null, end_reason: null });
        expect(t.lines.filter((l) => l.outcome === 'vacated').map((l) => l.recordId)).toEqual(['100', '101']);
        expect(h.notices).toEqual([]);
    });

    it('a seat ended between the read and the close keeps its own end', async () => {
        h.db.after = (c) => {
            if (c.table === 'organization_bans' && c.verb === 'select' && !c.head) Object.assign(holder(100), { ended_at: iso(T0 - 4 * DAY), end_reason: 'removed' });
        };
        await tickTerms(tick());
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - 4 * DAY), end_reason: 'removed' });
    });

    it('never ends a seat earlier than it started', async () => {
        h.db.tables.government_position_holders = [seat(100, 10, 3, { started_at: iso(T0 - DAY) })];
        h.db.tables.users = [member(10, { deleted_at: iso(T0 - 3 * DAY) })];
        await tickTerms(tick());
        expect(holder(100)).toMatchObject({ ended_at: iso(T0 - DAY), end_reason: 'org_left' });
    });

    it('reads the org\'s open seats exactly past the 1,000-row cap', async () => {
        const extra = Array.from({ length: 1100 }, (_, i) => seat(2000 + i, 5000 + i, 3));
        h.db.tables.government_position_holders = [...extra, seat(9999, 10, 3)];
        h.db.tables.users = [member(10, { deleted_at: iso(T0 - 3 * DAY) })];
        await tickTerms(tick());
        expect(holder(9999)).toMatchObject({ end_reason: 'org_left' });
    });
});

describe('the tick', () => {
    it('refuses a tick with no org, before any read', async () => {
        await expect(tickTerms(tick({ organizationId: '' }))).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toEqual([]);
    });

    it('starts nothing past the soft deadline', async () => {
        h.db.tables.government_position_holders = [seat(100, 10, 3, { term_ends_at: iso(T0 - DAY) })];
        const t = tick({ deadlineMs: Date.now() - 1 });
        await tickTerms(t);
        expect(holder(100).ended_at).toBeNull();
        expect(t.lines).toEqual([{ subject: 'government_holder', recordId: null, outcome: 'deferred' }]);
    });
});
