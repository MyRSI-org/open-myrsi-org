// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The base channel can be listened to by anyone with the published key and an org id, so a `notification_update` naming
// who an ask was owed to would hand out the list of role managers the holders read refuses. The opening and every resolve
// are `signal: 'none'`; only the member's own fyi (granted, declined, closed) names anyone, and only them. The REAL
// notify() and resolveNotifications() run over the access asks fake; the signals are read where broadcastToOrg lands them
// (capturedRealtimeSignals, tests/setup.ts). Only the audience read and the push transport are stand-ins.
//
// Mutation-proved (each red, each restored): signal 'none' taken off oweAsk (the managers named: red); taken off the
// decline's resolve (red); the member's fyi given signal 'none' (the member's own tab not told: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/accessAsksDb')).supabaseServerMock());
const h = vi.hoisted(() => ({ switches: {} as Record<string, boolean> }));
vi.mock('../lib/db/officeGrants', async (orig) => ({
    ...(await orig<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async () => ({ state: 'none' }),
    memberOfficeHold: async () => 'not_held',
}));
vi.mock('../lib/db/common', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async (_org: string, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/db/notificationAudience', () => ({
    resolveAudience: vi.fn(async (_org: string, to: { users?: number[] }) => [...new Set(to.users ?? [])]),
}));
vi.mock('../lib/pushTransport', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async () => new Map()),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { db, seedOrg, ROLE } = await import('./fixtures/accessAsksDb');
const A = await import('../lib/db/accessAsks');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-b9-quiet-${++n}`;
    seedOrg(ORG);
    h.switches = {};
    resetRealtimeCapture();
});

/** Every member id any notification_update named. */
const named = (): number[] => capturedRealtimeSignals()
    .filter((s) => s.event === 'notification_update')
    .flatMap((s) => ((s.payload as { targetUserIds?: number[] }).targetUserIds ?? []));

describe('the opening and every resolve name nobody', () => {
    it('an ask owes two managers and no signal names them', async () => {
        const { id } = await A.askAccess(ORG, 20, { key: 'recruitment', reason: 'For onboarding' });
        expect(db.tables.notifications.filter((r) => r.source_id === id && r.kind === 'action').map((r) => r.user_id).sort()).toEqual([10, 11]);
        expect(named()).toEqual([]);
    });

    it('a decline names only the member (their own fyi), never the managers whose rows it resolved', async () => {
        const { id } = await A.askAccess(ORG, 20, { key: 'recruitment', reason: 'For onboarding' });
        await A.declineAccessAsk(ORG, 11, { id, words: 'Not now' });
        expect(db.tables.notifications.filter((r) => r.source_id === id && r.kind === 'action' && r.resolved_at === null)).toEqual([]);
        expect(named()).toEqual([20]);
    });

    it('a withdrawal, the clock\'s grant and close, a member gone: only the member, and only where they are told', async () => {
        const a = await A.askAccess(ORG, 20, { key: 'recruitment', reason: 'x' });
        await A.withdrawAccessAsk(ORG, 20, a.id);
        expect(named()).toEqual([]);
        await A.askAccess(ORG, 21, { key: 'government', reason: 'x' });
        await A.askAccess(ORG, 20, { key: 'my_courses', reason: 'x' });
        db.tables.users.find((u) => u.id === 21)!.role_id = ROLE.managersGovAdmin;
        h.switches.academy = false;
        await A.runAccessAsksClock();
        expect(named().sort()).toEqual([20, 21]);
        resetRealtimeCapture();
        await A.askAccess(ORG, 20, { key: 'operations', reason: 'x' });
        await A.accessAsksMemberGone(ORG, 20);
        expect(named()).toEqual([]);
        expect(db.tables.notifications.filter((r) => r.kind === 'action' && r.resolved_at === null)).toEqual([]);
    });
});
