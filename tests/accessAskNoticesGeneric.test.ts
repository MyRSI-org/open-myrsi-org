// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// No notice an ask makes carries the reason, a decline's words, the widget, or a member's name, in its title, body,
// metadata or push; no room; the links are the two undotted addresses notify() keeps. Driven through every writer over the
// access asks fake.
//
// Mutation-proved (each red, each restored): the reason put in the owed row's body (red); the words put in the declined
// notice's body (red); the owed row's link dotted (red: notify would drop it).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/accessAsksDb')).supabaseServerMock());

const h = vi.hoisted(() => ({
    notifies: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    resolveFails: false,
    officeHeld: new Set<string>(),
    officeUnread: false,
    switches: {} as Record<string, boolean | null>,
}));

vi.mock('../lib/db/notifications', async (orig) => {
    const { db } = await import('./fixtures/accessAsksDb');
    const { formatResolvedBy } = await import('../lib/notificationSpine');
    return {
        ...(await orig<typeof import('../lib/db/notifications')>()),
        notify: async (i: Record<string, unknown>) => {
            h.notifies.push(i);
            const users = ((i.to as { users: number[] }).users ?? []).filter((u) => !((i.excludeUserIds as number[] | undefined) ?? []).includes(u));
            for (const u of users) {
                db.tables.notifications.push({
                    id: ++db.seq, organization_id: i.organizationId, user_id: u, kind: i.kind, source: i.source ?? null, source_id: i.sourceId ?? null,
                    type: i.type, title: i.title, body: i.body ?? null, metadata: i.metadata ?? {}, resolved_at: null, resolved_by: null,
                });
            }
            return { recipientIds: users, notificationIds: [] };
        },
        resolveNotifications: async (i: Record<string, unknown>) => {
            if (h.resolveFails) throw new Error('resolve failed');
            h.resolves.push(i);
            let n = 0;
            for (const r of db.tables.notifications) {
                if (r.organization_id === i.organizationId && r.source === i.source && r.source_id === i.sourceId && r.kind === 'action'
                    && r.resolved_at === null && (i.scope !== 'self' || r.user_id === i.userId)) {
                    r.resolved_at = new Date().toISOString();
                    r.resolved_by = formatResolvedBy(i.resolvedBy as Parameters<typeof formatResolvedBy>[0]);
                    n++;
                }
            }
            return n;
        },
    };
});
vi.mock('../lib/db/officeGrants', async (orig) => ({
    ...(await orig<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async () => (h.officeUnread ? { state: 'unread' } : { state: 'none' }),
    memberOfficeHold: async (_org: string, userId: number, _role: number, permission: string) =>
        (h.officeUnread ? 'unread' : h.officeHeld.has(`${userId}|${permission}`) ? 'held' : 'not_held'),
}));
vi.mock('../lib/db/common', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    moduleSwitchOf: async (_org: string, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { db, seedOrg, ROLE, PERMS } = await import('./fixtures/accessAsksDb');
const A = await import('../lib/db/accessAsks');
const { isNotificationLink } = await import('../lib/notificationSpine');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-b9-notices-${++n}`;
    seedOrg(ORG);
    h.notifies = [];
    h.resolves = [];
    h.resolveFails = false;
    h.officeHeld = new Set();
    h.officeUnread = false;
    h.switches = {};
});

const REASON = 'Kael Drexler asked me to cover recruitment';
const WORDS = 'Not while the Vanguard audit runs';

/** Every writer: an ask, a decline, a withdrawal, the clock's close and grant, a member gone. */
async function everyPath(): Promise<void> {
    const a = await A.askAccess(ORG, 20, { key: 'recruitment', reason: REASON });
    await A.declineAccessAsk(ORG, 11, { id: a.id, words: WORDS });
    const b = await A.askAccess(ORG, 21, { key: 'government', reason: REASON });
    await A.withdrawAccessAsk(ORG, 21, b.id);
    await A.askAccess(ORG, 21, { key: 'my_courses', reason: REASON });
    await A.askAccess(ORG, 20, { key: 'operations', reason: REASON });
    h.switches.academy = false;
    h.officeHeld.add('20|operations:view');
    await A.runAccessAsksClock();
    await A.askAccess(ORG, 21, { key: 'marketplace', reason: REASON });
    await A.accessAsksMemberGone(ORG, 21);
}

describe('generic words, the two links, no metadata, no room', () => {
    it('every notice of every path', async () => {
        await everyPath();
        const types = new Set(h.notifies.map((i) => i.type));
        expect(types).toEqual(new Set(['access_ask', 'access_ask_declined', 'access_ask_closed', 'access_ask_granted']));
        for (const i of h.notifies) {
            const text = JSON.stringify([i.title, i.body, i.metadata ?? null, i.push ?? null]);
            for (const secret of [REASON, WORDS, 'Kael', 'Vanguard', 'People Ops', 'Government', 'Operations', 'Member 2', 'hr:view']) expect(text).not.toContain(secret);
            expect(i.metadata).toBeUndefined();
            expect(i.room).toBeUndefined();
            expect(i.perRecipient).toBeUndefined();
            expect(isNotificationLink(i.link)).toBe(true);
            expect(i.source).toBe('access_ask');
            if (i.kind === 'action') expect(i).toMatchObject({ category: 'work', type: 'access_ask', link: '?view=admin&page=people-asks' });
            else expect(i).toMatchObject({ category: 'about_me', link: '?view=dashboard&arrange=1' });
        }
        for (const r of h.resolves) expect(JSON.stringify(r)).not.toMatch(/Kael|Vanguard/);
    });
});
