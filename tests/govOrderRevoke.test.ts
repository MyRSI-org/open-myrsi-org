import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// Revoking an order: who may, with a reason, signed, and refused in words
// =============================================================================
// An order IN FORCE is revoked by its author while holding its office, by whoever holds that office now with the power to
// issue, or by gov:admin; never gov:manage, never a former holder. A reason is required (refused, never cut, past 500);
// the revoke is signed with the office when the revoker holds it, with none when gov:admin acts from outside. A draft is
// not in force (its author deletes it), and an order already revoked or expired is not either: each is a 409 in words,
// never a 500. Another member's draft, a missing order and another org's are ONE 404. Mutation-proved (build notes).

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const orders = await import('../lib/db/government/orders');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

// 103 the author (minister), 104 the minister's colleague in the same office (can issue), 105 holds the office but it is
// the junior office with no power, 106 a former minister (seat ended), 107 an administrator with no seat, 108 a manager.
const MINISTRY = 2;
const JUNIOR = 3;
const actor = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
const ADMIN = actor(107, ['gov:view', 'gov:admin']);
const MANAGER = actor(108, ['gov:view', 'gov:manage', 'gov:electoral_officer']);

const office = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, archived_at: null, can_issue_orders: true, can_propose_legislation: false,
    can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, ...over,
});
const seat = (id: number, positionId: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, ended_at: null, term_ends_at: null, ...over,
});
const order = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Order ${id}`, status: 'active', issuer_user_id: 103, issuer_position_id: MINISTRY,
    expires_at: null, revoked_at: null, revoked_by_user_id: null, revoked_by_position_id: null, revoked_reason: null, ...over,
});

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: [office(MINISTRY), office(JUNIOR, { can_issue_orders: false })],
        government_position_holders: [
            seat(1, MINISTRY, 103), seat(2, MINISTRY, 104), seat(3, JUNIOR, 105),
            seat(4, MINISTRY, 106, { ended_at: iso(NOW - DAY) }),
        ],
        government_orders: [
            order('o-live'),
            // Issued by 106 while minister; 106's seat has since ended.
            order('o-former', { issuer_user_id: 106 }),
            order('o-draft', { status: 'draft', issued_at: null }),
            order('o-expired', { expires_at: iso(NOW - DAY) }),
            order('o-expired-recorded', { status: 'expired', expires_at: iso(NOW - DAY) }),
            order('o-revoked', { status: 'revoked', revoked_at: iso(NOW - DAY) }),
            order('o-foreign', { organization_id: OTHER }),
        ],
    });
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
const row = (id: string) => rowsWhere(h.db, 'government_orders', { id })[0];

describe('who may revoke an order in force', () => {
    it('its author while holding its office: signed with the office, the reason trimmed and kept whole', async () => {
        await orders.revokeGovernmentOrder('o-live', '  Superseded by order 12.  ', actor(103), ORG);
        expect(row('o-live')).toMatchObject({ status: 'revoked', revoked_by_user_id: 103, revoked_by_position_id: MINISTRY, revoked_reason: 'Superseded by order 12.' });
    });

    it('whoever holds that office now with the power to issue (a successor): signed with the office', async () => {
        await orders.revokeGovernmentOrder('o-live', 'Done.', actor(104), ORG);
        expect(row('o-live')).toMatchObject({ status: 'revoked', revoked_by_user_id: 104, revoked_by_position_id: MINISTRY });
    });

    it('the author holding the office after it lost the power to issue may still revoke their own', async () => {
        h.db.tables.government_positions.find((p) => p.id === MINISTRY)!.can_issue_orders = false;
        await orders.revokeGovernmentOrder('o-live', 'Done.', actor(103), ORG);
        expect(row('o-live').status).toBe('revoked');
    });

    it('gov:admin from outside the office: signed with no office', async () => {
        await orders.revokeGovernmentOrder('o-live', 'Lapsed author.', ADMIN, ORG);
        expect(row('o-live')).toMatchObject({ status: 'revoked', revoked_by_user_id: 107, revoked_by_position_id: null });
    });

    it('never gov:manage, never a former holder, never a holder of another office: a 403 in words, nothing written', async () => {
        for (const who of [MANAGER, actor(106), actor(105)]) {
            const e = await refusal(orders.revokeGovernmentOrder('o-live', 'x', who, ORG));
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ clientCode: 'REVOKE_REFUSED', httpStatus: 403, message: orders.REVOKE_REFUSED_WORDS });
        }
        expect(row('o-live').status).toBe('active');
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    it('its author out of office (their seat ended) is refused their own order; gov:admin is what keeps it revocable', async () => {
        const e = await refusal(orders.revokeGovernmentOrder('o-former', 'Mine.', actor(106), ORG));
        expect(e).toMatchObject({ clientCode: 'REVOKE_REFUSED', httpStatus: 403 });
        expect(row('o-former').status).toBe('active');
        await orders.revokeGovernmentOrder('o-former', 'Lapsed author.', ADMIN, ORG);
        expect(row('o-former')).toMatchObject({ status: 'revoked', revoked_by_position_id: null });
    });

    it('a colleague in the office that cannot issue is refused once the office loses the power (author aside)', async () => {
        h.db.tables.government_positions.find((p) => p.id === MINISTRY)!.can_issue_orders = false;
        const e = await refusal(orders.revokeGovernmentOrder('o-live', 'x', actor(104), ORG));
        expect(e).toMatchObject({ clientCode: 'REVOKE_REFUSED' });
    });
});

describe('a reason is required, and refused (never cut) past its bound', () => {
    it('missing or blank: a 400 in words, nothing written', async () => {
        for (const reason of [undefined, null, '', '   ', 7]) {
            const e = await refusal(orders.revokeGovernmentOrder('o-live', reason, ADMIN, ORG));
            expect(e).toMatchObject({ clientCode: 'REASON_REQUIRED', httpStatus: 400, message: 'Enter a reason for revoking the order.' });
        }
        expect(h.db.writes('government_orders')).toEqual([]);
    });

    it('over 500 characters: refused, not shortened', async () => {
        const e = await refusal(orders.revokeGovernmentOrder('o-live', 'x'.repeat(501), ADMIN, ORG));
        expect(e).toMatchObject({ clientCode: 'REASON_TOO_LONG', httpStatus: 400 });
        await orders.revokeGovernmentOrder('o-live', 'y'.repeat(500), ADMIN, ORG);
        expect(row('o-live').revoked_reason).toBe('y'.repeat(500));
    });
});

describe('only an order in force is revoked; anything else is a 409 or the one 404, never a 500', () => {
    it('the author revoking their own draft: 409, told to delete it', async () => {
        const e = await refusal(orders.revokeGovernmentOrder('o-draft', 'x', actor(103), ORG));
        expect(e).toMatchObject({ clientCode: 'ORDER_NOT_IN_FORCE', httpStatus: 409, message: 'A draft is not in force. Delete it instead.' });
        expect(row('o-draft').status).toBe('draft');
    });

    it('an order already expired (recorded or only by its time) or revoked: 409 in words', async () => {
        for (const [id, words] of [
            ['o-expired', 'This order has already expired.'],
            ['o-expired-recorded', 'This order has already expired.'],
            ['o-revoked', 'This order has already been revoked.'],
        ] as const) {
            const e = await refusal(orders.revokeGovernmentOrder(id, 'x', ADMIN, ORG));
            expect(e, id).toMatchObject({ clientCode: 'ORDER_NOT_IN_FORCE', httpStatus: 409, message: words });
        }
    });

    it('revoked by someone else between the read and the write: the same 409', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_orders' && call.verb === 'select') row('o-live').status = 'revoked';
        };
        const e = await refusal(orders.revokeGovernmentOrder('o-live', 'x', ADMIN, ORG));
        expect(e).toMatchObject({ clientCode: 'ORDER_NOT_IN_FORCE', httpStatus: 409, message: 'This order is no longer in force.' });
    });

    it('another member\'s draft, a missing order and another org\'s order: ONE 404', async () => {
        for (const id of ['o-draft', 'o-missing', 'o-foreign']) {
            const e = await refusal(orders.revokeGovernmentOrder(id, 'x', id === 'o-draft' ? ADMIN : actor(103), ORG));
            expect(e, id).toMatchObject({ clientCode: 'ORDER_GONE', httpStatus: 404, message: orders.ORDER_GONE_WORDS });
        }
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-foreign' })[0].status).toBe('active');
    });
});
