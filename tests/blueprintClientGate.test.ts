import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Blueprint Manager — the Client gate at the action layer
// =============================================================================
// blueprint:view is held by Clients AND members, and means two different things
// per role: members browse the registry (item + owner), Clients get only the
// craftable-item projection. The dispatcher's permission check cannot express
// that difference — it sees one permission — so the split lives in the handlers
// and is asserted here.
//
// Clients are REFUSED the registry read outright rather than served a filtered
// version of it, so there is no code path where owner rows are fetched for a
// Client and then trimmed.

const h = vi.hoisted(() => {
    const calls: Array<{ fn: string; args: unknown[] }> = [];
    // Defined inside the hoisted block: vi.mock factories are hoisted above every
    // top-level const, so a helper declared out here would not exist yet.
    const record = (fn: string) => (...args: unknown[]) => { calls.push({ fn, args }); return Promise.resolve([]); };
    return { calls, record, unplaced: false };
});

vi.mock('../lib/db', () => ({
    // The gate under test calls this; its own logic (system Client ROLE ID, failing closed) is unit-tested in
    // tests/clientRoleLock.test.ts. Here we only care that the gate consults it and acts on the answer. The two readings
    // differ only while the Client role cannot be placed (h.unplaced): the fail-closed one is a Client for everyone, the
    // fail-open one (platform text only) reads a staff view permission as staff.
    isClientCaller: async (_o: any, u: any) => h.unplaced || u?.role === 'Client',
    isClientCallerFailOpen: async (_o: any, u: any) => u?.role === 'Client' || (h.unplaced && !u?.permissions?.includes('operations:view')),
    listBlueprints: h.record('listBlueprints'),
    listCraftableItems: h.record('listCraftableItems'),
    registerBlueprint: h.record('registerBlueprint'),
    updateBlueprint: h.record('updateBlueprint'),
    deleteBlueprint: h.record('deleteBlueprint'),
    listBlueprintRequests: h.record('listBlueprintRequests'),
    createBlueprintRequest: h.record('createBlueprintRequest'),
    claimBlueprintRequest: h.record('claimBlueprintRequest'),
    releaseBlueprintRequest: h.record('releaseBlueprintRequest'),
    markBlueprintRequestReady: h.record('markBlueprintRequestReady'),
    markBlueprintRequestDelivered: h.record('markBlueprintRequestDelivered'),
    confirmBlueprintRequestReceived: h.record('confirmBlueprintRequestReceived'),
    cancelBlueprintRequest: h.record('cancelBlueprintRequest'),
}));

vi.mock('../lib/push', () => ({ sendPushToUsers: async () => undefined }));
// blueprints.ts imports notify + resolveNotifications directly. Mocked so this
// suite never reaches the real spine; the pair itself is pinned in
// tests/owedWorkResolve.test.ts.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn(async () => null),
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

import { blueprintActions } from '../api/actions/blueprints';
import { fullPermissionMap, PROTECTED_PREFIXES, OPTIONAL_FEATURE_NAMESPACES } from '../api/services';

const ORG = '11111111-1111-4111-8111-111111111111';
const CLIENT = { role: 'Client', permissions: ['blueprint:view', 'blueprint:request'] };
const MEMBER = { role: 'Member', permissions: ['blueprint:view', 'blueprint:register', 'blueprint:request', 'blueprint:craft'] };
// The org Admin role holds every blueprint:* permission for real.
const ADMIN = { role: 'Admin', permissions: ['blueprint:view', 'blueprint:register', 'blueprint:request', 'blueprint:craft', 'blueprint:manage'] };
// A role merely NAMED Admin (or Commander/Director — inferUserRoleTier maps all of
// them to UserRole.Admin from the NAME alone) that holds nothing.
const NAME_ONLY_ADMIN = { role: 'Admin', permissions: [] as string[] };

const lastCall = (fn: string) => [...h.calls].reverse().find(c => c.fn === fn);

beforeEach(() => { h.calls.length = 0; h.unplaced = false; });

describe('a Client cannot reach the owner-bearing registry read', () => {
    it('refuses blueprint:list_registry for a Client', async () => {
        await expect(blueprintActions['blueprint:list_registry']({ organizationId: ORG, userId: 4, user: CLIENT }))
            .rejects.toThrow(/only see what the organization offers to craft/i);
        // Crucially, the db read is never even attempted.
        expect(lastCall('listBlueprints')).toBeUndefined();
    });

    it('allows blueprint:list_registry for a Member', async () => {
        await blueprintActions['blueprint:list_registry']({ organizationId: ORG, userId: 4, user: MEMBER });
        expect(lastCall('listBlueprints')).toBeTruthy();
    });

    it('allows a Client the craftable-item projection', async () => {
        await blueprintActions['blueprint:list_craftable']({ organizationId: ORG, userId: 4, user: CLIENT });
        expect(lastCall('listCraftableItems')).toBeTruthy();
    });

    it.each([
        ['blueprint:register', { itemName: 'X' }, 'registerBlueprint'],
        ['blueprint:update', { blueprintId: 1, notes: 'x' }, 'updateBlueprint'],
        ['blueprint:delete', { blueprintId: 1 }, 'deleteBlueprint'],
    ])('refuses %s for a Client (the registry is members-only to WRITE too)', async (action, extra, dbFn) => {
        await expect(blueprintActions[action as keyof typeof blueprintActions](
            { organizationId: ORG, userId: 4, user: CLIENT, ...extra } as never,
        )).rejects.toThrow(/only see what the organization offers to craft/i);
        expect(lastCall(dbFn)).toBeUndefined();
    });
});

describe('the crafting side is members-only by construction, not by grant', () => {
    // An org admin can edit role permissions. Granting a Client blueprint:craft
    // would otherwise hand them the open board — every unclaimed request in the
    // org WITH the requester identity embed — inverting the whole Client boundary.
    const CRAFTY_CLIENT = { role: 'Client', permissions: ['blueprint:view', 'blueprint:request', 'blueprint:craft', 'blueprint:manage'] };

    it('a Client holding blueprint:craft still gets canCraft false', async () => {
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: CRAFTY_CLIENT });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };
        expect(opts.canCraft).toBe(false);
        expect(opts.canManage).toBe(false);
    });

    it('so their request list stays pinned to their own rows', async () => {
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: CRAFTY_CLIENT });
        // canCraft false is what makes lib/db/blueprints.ts take the
        // .eq('requester_id', viewer) branch instead of the open-board .or().
        const [, viewerId, opts] = lastCall('listBlueprintRequests')!.args as [string, number, { canCraft: boolean }];
        expect(viewerId).toBe(4);
        expect(opts.canCraft).toBe(false);
    });
});

describe('capability flags are derived from permissions, never from role names alone', () => {
    it('a Client gets neither canCraft nor canManage on the request list', async () => {
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: CLIENT });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };
        expect(opts.canCraft).toBe(false);
        expect(opts.canManage).toBe(false);
    });

    it('a Member holding blueprint:craft gets canCraft but not canManage', async () => {
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: MEMBER });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };
        expect(opts.canCraft).toBe(true);
        expect(opts.canManage).toBe(false);
    });

    it('a member holding blueprint:manage gets canManage without an Admin role name', async () => {
        const moderator = { role: 'Member', permissions: ['blueprint:view', 'blueprint:manage'] };
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: moderator });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canManage: boolean };
        expect(opts.canManage).toBe(true);
    });

    it('the org Admin role gets both flags — through the permissions it holds', async () => {
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: ADMIN });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };
        expect(opts.canCraft).toBe(true);
        expect(opts.canManage).toBe(true);
    });

    it('a role merely NAMED Admin gets neither', async () => {
        // The name is not a permission fact. canManageBlueprints/canCraft used to
        // start `user?.role === 'Admin' ||`, so an org that created a role called
        // "Commander" or "Director" handed it blueprint:manage + blueprint:craft —
        // including the open board with every requester's identity embed.
        // See tests/roleNameBypass.test.ts for the class-wide lock.
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: NAME_ONLY_ADMIN });
        const opts = lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };
        expect(opts.canCraft).toBe(false);
        expect(opts.canManage).toBe(false);
    });
});

describe('the update patch carries no dispatcher-injected identity fields', () => {
    it('strips userId / user / adminId / organizationId before the allowlist runs', async () => {
        await blueprintActions['blueprint:update']({
            blueprintId: 1, organizationId: ORG, userId: 4, user: MEMBER, adminId: 4,
            notes: 'hello', ownerId: 999,
        });
        const patch = lastCall('updateBlueprint')!.args[1] as Record<string, unknown>;
        expect(patch).not.toHaveProperty('userId');
        expect(patch).not.toHaveProperty('user');
        expect(patch).not.toHaveProperty('adminId');
        expect(patch).not.toHaveProperty('organizationId');
        expect(patch).not.toHaveProperty('blueprintId');
        expect(patch.notes).toBe('hello');
        // ownerId survives into the patch but is NOT an allowlisted column —
        // lib/db/blueprints.ts ignores it (covered in blueprintAccess.test.ts).
    });
});

describe('dispatcher registration', () => {
    it('every blueprint action has a permission-map entry', () => {
        const missing = Object.keys(blueprintActions).filter(a => !(a in fullPermissionMap));
        expect(missing, `blueprint actions with no fullPermissionMap entry: ${missing.join(', ')}`).toEqual([]);
    });

    it('the namespace is both permission-protected and feature-gated', () => {
        expect(PROTECTED_PREFIXES).toContain('blueprint:');
        expect(OPTIONAL_FEATURE_NAMESPACES['blueprint:']?.feature).toBe('blueprints');
        expect(OPTIONAL_FEATURE_NAMESPACES['blueprint:']?.source).toBe('features');
    });

    it('confirm_received sits on the requester permission, not the crafter one', () => {
        // A crafter-permission gate here would let the party doing the delivering
        // also sign for it at the dispatcher level.
        expect(fullPermissionMap['blueprint:confirm_received']).toBe('blueprint:request');
        expect(fullPermissionMap['blueprint:mark_delivered']).toBe('blueprint:craft');
    });
});

describe('a Client role that cannot be placed fails closed', () => {
    // A staff view permission: the old fallback read this holder as "not a Client".
    const STAFF_ADMIN = { role: 'Admin', permissions: [...ADMIN.permissions, 'operations:view'] };
    const opts = () => lastCall('listBlueprintRequests')!.args[2] as { canCraft: boolean; canManage: boolean };

    it('the registry read is refused to everyone, a staff holder included, before any read; a placed Client too; a member of a normal org reads it', async () => {
        h.unplaced = true;
        await expect(blueprintActions['blueprint:list_registry']({ organizationId: ORG, userId: 4, user: STAFF_ADMIN }))
            .rejects.toThrow(/only see what the organization offers to craft/i);
        expect(lastCall('listBlueprints')).toBeUndefined();
        h.unplaced = false;
        await expect(blueprintActions['blueprint:list_registry']({ organizationId: ORG, userId: 4, user: CLIENT })).rejects.toThrow();
        expect(lastCall('listBlueprints')).toBeUndefined();
        await blueprintActions['blueprint:list_registry']({ organizationId: ORG, userId: 4, user: STAFF_ADMIN });
        expect(lastCall('listBlueprints')).toBeDefined();
    });

    it('crafting and managing are off for everyone (the request list pinned to their own rows); on again for staff of a normal org', async () => {
        h.unplaced = true;
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: STAFF_ADMIN });
        expect(opts()).toMatchObject({ canCraft: false, canManage: false });
        h.unplaced = false;
        await blueprintActions['blueprint:list_requests']({ organizationId: ORG, userId: 4, user: STAFF_ADMIN });
        expect(opts()).toMatchObject({ canCraft: true, canManage: true });
    });
});
