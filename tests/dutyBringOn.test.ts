// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb } from './fixtures/dutyDb';

// =============================================================================
// The dispatcher brings a member on duty (lib/db/duty.ts bringOnShift against the duty fake,
// tests/fixtures/dutyDb.ts).
//   - a NORMAL start for another member of the org: the default length, the capability the desk picks, no column
//     saying who (cleared_by stays null; the start trigger makes the solo, as for any start), the legacy flag set;
//   - ONE audit record (actor, member, shift id) and the member told once through notify(): generic, a deep link, no
//     actor-chosen text, fyi (no owed work);
//   - refused in words, nothing written: the mode Off, a Client by the Client ROLE ID, a departed member, a banned
//     one, one whose role cannot end a shift (no user:toggle_duty: their End would be refused; a failed read
//     refuses), a member away today, one already on duty, the actor themselves; another org's id is a SecurityDenial.
// The permission read is the holder module's (lib/db/permissionHolders.ts userHoldsPermission, its own tests); here it
// answers from the target's role in the fake, so a role change in a case is what flips it.
// The gate (request:dispatch, Client-refused, not lock-exempt, never office-granted) is tests/dutyActions.test.ts's.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeDutyDb,
    notified: [] as Array<Record<string, unknown>>,
    audits: [] as Array<Record<string, unknown>>,
    /** What each role grants, as the holder read answers it. */
    roleGrants: {} as Record<number, string[]>,
    holderFails: false,
    holderAsked: [] as Array<[string, number, string]>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.notified.push(input); return { recipientIds: [], notificationIds: [] }; },
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (organizationId: string, userId: number, permission: string) => {
        h.holderAsked.push([organizationId, userId, permission]);
        if (h.holderFails) throw new Error('holder read failed');
        const member = (h.db.tables.users ?? []).find((u) => u.id === userId && u.organization_id === organizationId);
        return !!member && (h.roleGrants[member.role_id as number] ?? []).includes(permission);
    },
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, OTHER, M, ROLE, PERMS, HOUR, isoIn } = W;
/** A custom role of this org without user:toggle_duty. */
const CANNOT_END_ROLE = 30;
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const { bringOnShift } = await import('../lib/db/duty');
const { BRING_ON_WORDS, DEFAULT_SHIFT_MS } = await import('../lib/duty');
const { utcDayOf } = await import('../lib/memberProfile');

const rows = (t: string) => h.db.tables[t] ?? [];
const shiftsOf = (userId: number) => rows('duty_shifts').filter((s) => s.user_id === userId);
const bringOn = (targetUserId: unknown, extra: { capability?: unknown; actorId?: number } = {}) =>
    bringOnShift({ organizationId: ORG, targetUserId, actorId: extra.actorId ?? M.officer, capability: extra.capability });

function expectNothingWritten(): void {
    expect(shiftsOf(M.mate)).toEqual([]);
    expect(rows('duty_elements')).toEqual([]);
    expect(rows('users').find((u) => u.id === M.mate)!.is_duty).toBe(false);
    expect(h.notified).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.db.emits.filter((e) => e.event === 'duty_update')).toEqual([]);
}

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'elements' });
    h.notified = [];
    h.audits = [];
    h.roleGrants = { [ROLE.member]: PERMS.member, [ROLE.dispatcher]: PERMS.dispatcher, [CANNOT_END_ROLE]: ['request:create'] };
    h.holderFails = false;
    h.holderAsked = [];
    cache.clear();
});

describe('a normal start for another member', () => {
    it('the default length, the picked capability, no column saying who; the solo made; the flag set; the board signalled', async () => {
        const before = Date.now();
        const result = await bringOn(M.mate, { capability: 'medical' });
        const [shift] = shiftsOf(M.mate);
        expect(result).toEqual({ shiftId: shift.id, endsAt: shift.ends_at });
        expect(shift).toMatchObject({ organization_id: ORG, capability: 'Medical', ended_at: null, cleared_by: null, topped_up_at: null });
        const length = Date.parse(String(shift.ends_at)) - Date.parse(String(shift.started_at));
        expect(length).toBe(DEFAULT_SHIFT_MS);
        expect(Date.parse(String(shift.started_at))).toBeGreaterThanOrEqual(before - 1000);
        expect(h.db.elementOf(shift.id as string)).toMatchObject({ kind: 'solo' });
        expect(rows('users').find((u) => u.id === M.mate)!.is_duty).toBe(true);
        expect(h.db.emits.filter((e) => e.event === 'duty_update').map((e) => e.payload)).toEqual([{ part: 'board' }]);
        // The heartbeat is the member's own (they may be in game): a bring-on never stamps it.
        expect(rows('user_presence')).toEqual([]);
    });

    it('one audit record naming the actor, the member and the shift, nothing else', async () => {
        const { shiftId } = await bringOn(M.mate);
        expect(h.audits).toEqual([{ event: 'duty.brought_on', outcome: 'allowed', organizationId: ORG, actorUserId: M.officer, targetUserId: M.mate, shiftId }]);
    });

    it('the member is told once: generic, a deep link, fyi, by id, no actor-chosen text', async () => {
        const { shiftId } = await bringOn(M.mate, { capability: 'Medical' });
        expect(h.notified).toHaveLength(1);
        const n = h.notified[0];
        expect(n).toMatchObject({ organizationId: ORG, to: { users: [M.mate] }, kind: 'fyi', category: 'ops_duty', source: 'duty', sourceId: shiftId, type: 'duty_brought_on', link: 'roster' });
        expect(n).not.toHaveProperty('metadata');
        expect(JSON.stringify([n.title, n.body])).not.toMatch(/M10|M8|Medical|m10/);
    });

    it("The new row is the member's live one", async () => {
        h.db.startShift(M.mate, { started_at: isoIn(-4 * HOUR), ends_at: isoIn(-HOUR) });
        await bringOn(M.mate);
        const [lapsed, live] = shiftsOf(M.mate);
        expect(lapsed).toMatchObject({ ended_reason: 'expired' });
        expect(live).toMatchObject({ ended_at: null });
    });
});

describe('refused in words, nothing written', () => {
    it('the actor names themselves (that is duty:start)', async () => {
        await expect(bringOn(M.officer)).rejects.toThrow(BRING_ON_WORDS.self);
        expect(shiftsOf(M.officer)).toEqual([]);
        expectNothingWritten();
    });

    it('the mode is Off', async () => {
        rows('settings')[0].value = { name: 'ORG', dutyMode: 'off' };
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.off);
        expectNothingWritten();
    });

    it('a Client by the Client ROLE ID, a departed member, a banned member: one word for the three', async () => {
        const mate = rows('users').find((u) => u.id === M.mate)!;
        mate.role_id = ROLE.client;
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.notMember);
        mate.role_id = ROLE.member;
        mate.departed_at = isoIn(-HOUR);
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.notMember);
        mate.departed_at = null;
        rows('organization_bans').push({ id: 1, organization_id: ORG, user_id: M.mate, discord_id: null, reason: 'x', expires_at: null, banned_at: isoIn(-HOUR), lifted_at: null });
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.notMember);
        expectNothingWritten();
    });

    it('a member whose role cannot end a shift (no user:toggle_duty): the same word, asked of the target', async () => {
        rows('roles').push({ id: CANNOT_END_ROLE, organization_id: ORG, name: 'Guest crew', is_system: false });
        rows('users').find((u) => u.id === M.mate)!.role_id = CANNOT_END_ROLE;
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.notMember);
        expect(h.holderAsked).toEqual([[ORG, M.mate, 'user:toggle_duty']]);
        expectNothingWritten();
    });

    it('a failed permission read refuses (never "may end")', async () => {
        h.holderFails = true;
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.unplaced);
        expectNothingWritten();
    });

    it('a member away today', async () => {
        const today = utcDayOf(new Date());
        rows('member_absences').push({ id: 'a1', organization_id: ORG, user_id: M.mate, starts_on: today, ends_on: today, ended_at: null });
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.away);
        expectNothingWritten();
    });

    it('a failed away read refuses (never "not away")', async () => {
        h.db.failNext.push({ table: 'member_absences', verb: 'select' });
        await expect(bringOn(M.mate)).rejects.toThrow();
        expectNothingWritten();
    });

    it('a member already on duty: never a silent top-up', async () => {
        const live = h.db.startShift(M.mate);
        const snapshot = { ...live };
        h.db.emits = [];
        await expect(bringOn(M.mate)).rejects.toThrow(BRING_ON_WORDS.alreadyOn);
        expect(shiftsOf(M.mate)).toEqual([snapshot]);
        expect(h.notified).toEqual([]);
        expect(h.audits).toEqual([]);
    });

    it('a capability the org does not have', async () => {
        await expect(bringOn(M.mate, { capability: 'Piracy' })).rejects.toThrow('Unknown capability');
        expectNothingWritten();
    });
});

describe('the target id', () => {
    it("another org's member is a SecurityDenial; nothing written", async () => {
        await expect(bringOn(M.outsider)).rejects.toBeInstanceOf(SecurityDenial);
        expect(shiftsOf(M.outsider)).toEqual([]);
        expectNothingWritten();
        expect(rows('users').find((u) => u.id === M.outsider)!.organization_id).toBe(OTHER);
    });

    it('a non-id is refused before any read; a string of digits is the member', async () => {
        for (const bad of [true, [M.mate], '0x8', -1, null]) await expect(bringOn(bad)).rejects.toThrow('targetUserId must be a positive integer');
        expectNothingWritten();
        await bringOn(String(M.mate));
        expect(shiftsOf(M.mate)).toHaveLength(1);
    });
});
