// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Over the access asks fake with the REAL holder walk (usersHoldingPermission), the real getSystemRoles, the real ban read
// and the real read gates (assertSubsetReadable: the Client denial by ROLE ID, an unplaced Client failing closed,
// SUBSET_REQUIRED_PERMISSION).
//   - a name off HOLDER_NAMEABLE, or more than nine, is a SecurityDenial BEFORE any read (no request reaches the fake);
//   - per name the gate's answer, at most five in member id order, `more` for the cap; banned and Client members never named;
//   - a name whose read failed is `unavailable`, and so is an office half unread with nobody else named: never "nobody";
//   - a Client (by role id) and an unplaced Client are refused all three reads; `access_asks` needs admin:config:roles.
//
// Mutation-proved (each red, each restored): the allowlist check moved after the reads (a request reached the fake: red); the
// banned filter dropped (red); `more` computed without the cap (red); the unavailable-when-saturated rule dropped (an
// office half unread drew "nobody": red); permission_holders taken off SUBSET_DENIED_TO_CLIENTS (red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/accessAsksDb')).supabaseServerMock());
const h = vi.hoisted(() => ({ officeUnread: false }));
vi.mock('../lib/db/officeGrants', async (orig) => ({
    ...(await orig<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async () => (h.officeUnread ? { state: 'unread' } : { state: 'none' }),
    memberOfficeHold: async () => (h.officeUnread ? 'unread' : 'not_held'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { db, seedOrg, ROLE } = await import('./fixtures/accessAsksDb');
const { readPermissionHolders } = await import('../lib/db/accessAsks');
const { assertSubsetReadable, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `11111111-1111-4111-8111-${String(++n).padStart(12, '0')}`;
    seedOrg(ORG);
    h.officeUnread = false;
});

describe('the allowlist, before any read', () => {
    it.each([
        ['admin:config:roles'],
        ['hr:view,admin:access'],
        ['intel:view:clearance'],
        ['hr:view,operations:view,request:triage,request:dispatch,request:manage_responders,intel:view,marketplace:view,gov:view,academy:view,hr:edit'],
        [''],
    ])('%s is refused as a SecurityDenial and nothing is read', async (names) => {
        await expect(readPermissionHolders(ORG, 20, names)).rejects.toMatchObject({ name: 'SecurityDenial' });
        expect(db.calls).toEqual([]);
    });

    it('nine names at most; the nine nameable all read', async () => {
        const nine = 'operations:view,request:triage,request:dispatch,request:manage_responders,intel:view,hr:view,marketplace:view,gov:view,academy:view';
        const out = await readPermissionHolders(ORG, 20, nine);
        expect(Object.keys(out.holders).length).toBe(9);
    });
});

describe('the answer', () => {
    it('the gate\'s holders in id order, the banned and the Client never named, the people from one select', async () => {
        db.tables.users.find((u) => u.id === 30)!.role_id = ROLE.client;
        db.tables.role_permissions.push({ role_id: ROLE.client, permission_id: 105 }); // a drifted Client grant (hr:view)
        const out = await readPermissionHolders(ORG, 20, 'hr:view');
        expect(out.holders['hr:view']).toEqual({ state: 'ok', ids: [11, 13], more: false });
        expect(out.people).toEqual([{ id: 11, name: 'Member 11', avatarUrl: null }, { id: 13, name: 'Member 13', avatarUrl: null }]);
    });

    it('five at most, `more` past them', async () => {
        for (const id of [40, 41, 42, 43, 44, 45]) {
            db.tables.users.push({ id, organization_id: ORG, role_id: ROLE.hr, name: `Member ${id}`, avatar_url: null, deleted_at: null, departed_at: null });
        }
        const out = await readPermissionHolders(ORG, 20, 'hr:view');
        expect(out.holders['hr:view']).toEqual({ state: 'ok', ids: [11, 13, 40, 41, 42], more: true });
        expect(out.people.map((p) => p.id)).toEqual([11, 13, 40, 41, 42]);
    });

    it('a whole empty answer is nobody; a failed read, or an office half unread with nobody else, is unavailable', async () => {
        expect((await readPermissionHolders(ORG, 20, 'academy:view')).holders['academy:view']).toEqual({ state: 'ok', ids: [], more: false });
        h.officeUnread = true;
        expect((await readPermissionHolders(ORG, 20, 'academy:view')).holders['academy:view']).toEqual({ state: 'unavailable' });
        expect((await readPermissionHolders(ORG, 20, 'hr:view')).holders['hr:view']).toEqual({ state: 'ok', ids: [11, 13], more: true });
        h.officeUnread = false;
        db.faults.add('role_permissions:select');
        const out = await readPermissionHolders(ORG, 20, 'hr:view,gov:view');
        expect(out.holders).toEqual({ 'hr:view': { state: 'unavailable' }, 'gov:view': { state: 'unavailable' } });
        expect(out.people).toEqual([]);
    });
});

describe('the read gates of the three subsets', () => {
    const ctx = () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner', slug: 'org' }) as unknown as Parameters<typeof assertSubsetReadable>[0];
    const member = { id: 20, roleId: ROLE.member, permissions: ['user:manage:self'] };
    const client = { id: 30, roleId: ROLE.client, permissions: ['user:manage:self', 'hr:view', 'admin:config:roles'] };
    const manager = { id: 11, roleId: ROLE.managersHr, permissions: ['admin:config:roles', 'hr:view'] };

    it('all three refused to a Client by role id, whatever it holds, and to everyone while the Client cannot be placed', async () => {
        for (const s of ['permission_holders', 'my_access_asks', 'access_asks']) {
            expect(SUBSET_DENIED_TO_CLIENTS).toContain(s);
            expect((await assertSubsetReadable(ctx(), client, s))?.status).toBe(403);
        }
        expect(await assertSubsetReadable(ctx(), member, 'permission_holders')).toBeNull();
        expect(await assertSubsetReadable(ctx(), member, 'my_access_asks')).toBeNull();
        db.tables.roles = db.tables.roles.filter((r) => r.name !== 'Client');
        ORG = `${ORG.slice(0, -1)}f`; // a fresh org id: getSystemRoles never caches an unplaced Client, but the seed's id was read
        seedOrg(ORG);
        db.tables.roles = db.tables.roles.filter((r) => r.name !== 'Client');
        expect((await assertSubsetReadable(ctx(), member, 'permission_holders'))?.status).toBe(403);
    });

    it('the queue only on admin:config:roles', async () => {
        expect(SUBSET_REQUIRED_PERMISSION.access_asks).toBe('admin:config:roles');
        expect(SUBSET_REQUIRED_PERMISSION.permission_holders).toBeUndefined();
        expect((await assertSubsetReadable(ctx(), member, 'access_asks'))?.status).toBe(403);
        expect(await assertSubsetReadable(ctx(), manager, 'access_asks')).toBeNull();
    });
});
