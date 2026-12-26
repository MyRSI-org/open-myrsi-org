// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An ask is owed only to those who can GIVE it, never to every holder. giversOf: the live, unbanned members on a role that
// holds admin:config:roles AND (is the system Admin role, by id, or holds one of the key's names EXACTLY), less the asker;
// role grants only, as the delegation rule reads them. Over the access asks fake with the REAL role walk
// (rolesHoldingPermission, liveMembersOnRoles), the real getSystemRoles and the real ban read.
//
// Mutation-proved (each red, each restored): the exact match turned to the ladder (the gov:admin manager told: red); the
// Admin role's id top-up dropped (red); the ban filter dropped (red); the asker not excluded (red).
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
const { askTargetOf } = await import('../lib/accessAsks');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-b9-givers-${++n}`;
    seedOrg(ORG);
    h.notifies = [];
    h.resolves = [];
    h.officeHeld = new Set();
    h.officeUnread = false;
    h.switches = {};
});
const giversFor = async (key: string, asker: number) => (await A.giversOf(ORG, askTargetOf(key)!, asker)).ids;

describe('who can give', () => {
    it('the Admin role by its id (it holds nothing here) and a manager holding the name exactly', async () => {
        expect(await giversFor('recruitment', 20)).toEqual([10, 11]);
    });

    it('never a manager who lacks the name, a holder who is no manager, the banned, or a holder by the ladder', async () => {
        const givers = await giversFor('recruitment', 20);
        for (const not of [12, 13, 15]) expect(givers).not.toContain(not);
        expect(await giversFor('government', 20)).toEqual([10]); // 14 holds gov:admin: gov:view by the ladder only
    });

    it('never an office holder (role grants only), never a Client role however it drifted, never the asker', async () => {
        h.officeHeld.add('12|hr:view');
        db.tables.users.find((u) => u.id === 30)!.role_id = ROLE.client;
        db.tables.role_permissions.push({ role_id: ROLE.client, permission_id: 100 }, { role_id: ROLE.client, permission_id: 101 });
        expect(await giversFor('recruitment', 20)).toEqual([10, 11]);
        expect(await giversFor('recruitment', 11)).toEqual([10]);
    });

    it('nobody: refused in words, no row written; a Client role that cannot be placed: could not tell, nothing written', async () => {
        await expect(A.askAccess(ORG, 10, { key: 'intel', reason: 'To read the cautions' })).rejects.toThrow('Nobody here can give this yet.');
        ORG = `${ORG}-x`;
        seedOrg(ORG);
        db.tables.roles = db.tables.roles.filter((r) => r.name !== 'Client');
        await expect(A.giversOf(ORG, askTargetOf('recruitment')!, 20)).rejects.toThrow();
        await expect(A.askAccess(ORG, 20, { key: 'recruitment', reason: 'x' })).rejects.toThrow('Could not check who can give this. Try again.');
        expect(db.tables.access_asks).toEqual([]);
        expect(h.notifies).toEqual([]);
    });
});
