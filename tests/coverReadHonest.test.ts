// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// The cover read is honest (lib/db/dutyCover.ts getDutyCover), against the duty fake.
//   - below Watches it answers the mode and nothing else;
//   - a failed mode read, a failed slot read, a failed holder read and a Client role that cannot be placed each answer
//     `unavailable`, never an empty week that reads as "no gaps";
//   - the slots' meta is listMetaOf's on the one org-scoped query; gaps are counted only on a complete read (a
//     saturated window says null);
//   - a slot is a gap when nobody may cover it (no holder, a Client by role id, a deleted member, named by the org's
//     label) or when it is running and its holder is not on duty (Nobody yet), takeable from 15 minutes in; a holder on
//     duty covers it; an ended slot is never a gap to count;
//   - the week is clamped to four back and four ahead.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, spine: null as unknown as ReturnType<typeof spineModel> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb, spineModel: model } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    h.spine = model(() => h.db);
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Parameters<ReturnType<typeof spineModel>['resolveNotifications']>[0]) => h.spine.resolveNotifications(i),
    createNotification: async () => null,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, ROLE, HOUR, isoIn } = W;
const MIN = 60_000;
const { cache } = await import('../lib/cache');
const { getDutyCover, COVER_READ_CAP } = await import('../lib/db/dutyCover');
const { weekGrid } = await import('../lib/dutyWatch');

const VIEWER = { id: M.lead, permissions: ['user:toggle_duty'], timezone: 'UTC' };
// A fixed Wednesday noon, so every slot below sits inside "this week" whatever day the suite runs.
const NOW = Date.parse('2026-10-21T12:00:00Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const cover = (over: Record<string, unknown> = {}) => getDutyCover(ORG, VIEWER, { clientRoleId: ROLE.client, now: NOW, ...over });
type Read = Awaited<ReturnType<typeof getDutyCover>>;
const slots = (r: Read) => ('slots' in r ? r.slots : []);
const slotOf = (r: Read, id: unknown) => slots(r).find((s) => s.id === id)!;

beforeEach(() => {
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
});

describe('what it answers when it cannot tell', () => {
    it('below Watches: the mode and nothing else', async () => {
        W.seedDutyWorld(h.db, { mode: 'elements' });
        cache.clear();
        h.db.addWatch({ starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        expect(await cover()).toEqual({ mode: 'elements' });
    });

    it('a failed mode read, a failed slot read and a failed holder read are each Unavailable, never no gaps', async () => {
        h.db.addWatch({ holder_id: M.mate, starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        expect(await cover()).toEqual({ mode: 'watches', unavailable: true });
        cache.clear();
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        expect(await cover()).toEqual({ mode: 'watches', unavailable: true });
        h.db.failNext.push({ table: 'users', verb: 'select' });
        expect(await cover()).toEqual({ mode: 'watches', unavailable: true });
        const ok = await cover();
        expect(ok).toMatchObject({ mode: 'watches', gaps: 0 });
    });

    it('a Client role that cannot be placed is Unavailable (no guess about who may cover)', async () => {
        h.db.addWatch({ holder_id: M.mate, starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        expect(await cover({ clientRoleId: null })).toEqual({ mode: 'watches', unavailable: true });
        expect(await cover({ clientRoleId: undefined })).toEqual({ mode: 'watches', unavailable: true });
    });
});

describe('the meta and the gaps', () => {
    it("is listMetaOf's on the week's slots; gaps counted on a complete read", async () => {
        h.db.addWatch({ starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        h.db.addWatch({ holder_id: M.mate, starts_at: at(4 * HOUR), ends_at: at(6 * HOUR) });
        // Outside the week: not read.
        h.db.addWatch({ starts_at: at(8 * 24 * HOUR), ends_at: at(8 * 24 * HOUR + HOUR) });
        const r = await cover();
        expect(r).toMatchObject({ meta: { cap: COVER_READ_CAP, returned: 2, saturated: false }, gaps: 1 });
        expect(slots(r)).toHaveLength(2);
    });

    it('a saturated window says nothing about how many gaps (null)', async () => {
        const monday = weekGrid(NOW, 'UTC', 0)!.startsAt;
        for (let i = 0; i < COVER_READ_CAP; i++) h.db.addWatch({ starts_at: new Date(monday + i * 20 * MIN).toISOString(), ends_at: new Date(monday + i * 20 * MIN + HOUR).toISOString() });
        const r = await cover();
        expect(r).toMatchObject({ meta: { saturated: true }, gaps: null });
    });

    it('an ended gap is drawn but never counted', async () => {
        const ended = h.db.addWatch({ starts_at: at(-5 * HOUR), ends_at: at(-3 * HOUR) });
        const r = await cover();
        expect(slotOf(r, ended.id)).toMatchObject({ gap: true, takeAt: null });
        expect(r).toMatchObject({ gaps: 0 });
    });
});

describe('a gap, derived', () => {
    it('an open slot is a gap, takeable now', async () => {
        const w = h.db.addWatch({ starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        expect(slotOf(await cover(), w.id)).toMatchObject({ holder: null, gap: true, takeAt: at(0) });
    });

    it('a running slot whose holder is not on duty reads as a gap, takeable 15 minutes in', async () => {
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: at(-5 * MIN), ends_at: at(3 * HOUR) });
        expect(slotOf(await cover(), w.id)).toMatchObject({ holder: { id: M.mate }, gap: true, takeAt: at(10 * MIN) });
    });

    it('a holder on duty covers it, and nobody is offered Take', async () => {
        h.db.startShift(M.mate, { started_at: at(-HOUR), ends_at: at(2 * HOUR) });
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: at(-5 * MIN), ends_at: at(HOUR) });
        expect(slotOf(await cover(), w.id)).toMatchObject({ holder: { id: M.mate }, gap: false, takeAt: null });
    });

    it('a future held slot is covered; Take opens only 15 minutes in', async () => {
        const w = h.db.addWatch({ holder_id: M.mate, starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        expect(slotOf(await cover(), w.id)).toMatchObject({ gap: false, takeAt: at(HOUR + 15 * MIN) });
    });

    it('a Client holder (by role id) and a deleted holder never cover; a deleted one reads by the org label', async () => {
        const client = h.db.addWatch({ holder_id: M.client, starts_at: at(HOUR), ends_at: at(3 * HOUR) });
        const gone = h.db.tables.users.find((u) => u.id === M.third)!;
        Object.assign(gone, { deleted_at: at(-HOUR), former_member_no: 4821 });
        const left = h.db.addWatch({ holder_id: M.third, starts_at: at(4 * HOUR), ends_at: at(6 * HOUR) });
        const r = await cover();
        expect(slotOf(r, client.id)).toMatchObject({ gap: true });
        expect(slotOf(r, left.id)).toMatchObject({ holder: { former: 'Former member 4821' }, gap: true });
        expect(JSON.stringify(r)).not.toContain(String(gone.rsi_handle));
    });

    it("the viewer's own slot is marked, and never offered to them", async () => {
        const w = h.db.addWatch({ holder_id: M.lead, starts_at: at(-20 * MIN), ends_at: at(HOUR) });
        expect(slotOf(await cover(), w.id)).toMatchObject({ mine: true, gap: true, takeAt: null });
    });
});

describe('the week', () => {
    it('is clamped to four back and four ahead, by offset or by a day', async () => {
        expect(await cover({ week: 9 })).toMatchObject({ week: 4 });
        expect(await cover({ week: '-7' })).toMatchObject({ week: -4 });
        expect(await cover({ week: '2026-10-28' })).toMatchObject({ week: 1 });
        expect(await cover({ week: '2027-06-01' })).toMatchObject({ week: 4 });
        expect(await cover({ week: 'soon' })).toMatchObject({ week: 0 });
    });

    it('is drawn in the zone asked for, else the viewer\'s own, and names it', async () => {
        expect(await cover({ timeZone: 'Europe/London' })).toMatchObject({ timeZone: 'Europe/London' });
        expect(await cover({ timeZone: 'Not/AZone' })).toMatchObject({ timeZone: 'UTC' });
    });
});

describe("the board's own watch line (myWatch)", () => {
    it('is the viewer\'s own; never a Client by role id; unknown when the Client role cannot be placed; absent without the cover\'s gate', async () => {
        const duty = await import('../lib/db/duty');
        const { viewer, PERMS } = W;
        const mine = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR) });
        h.db.addWatch({ holder_id: M.client, starts_at: isoIn(2 * HOUR), ends_at: isoIn(4 * HOUR) });
        const asLead = await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: ROLE.client });
        expect(asLead.myWatch).toMatchObject({ id: mine.id });
        // A Client holding a slot and user:toggle_duty reads none, by the role id.
        const asClient = await duty.getDutyBoard(ORG, viewer(M.client, PERMS.member, ROLE.client), { clientRoleId: ROLE.client });
        expect(asClient).not.toHaveProperty('myWatch');
        expect(asClient).not.toHaveProperty('myWatchUnknown');
        const unplaced = await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: null });
        expect(unplaced).toMatchObject({ myWatchUnknown: true });
        expect(unplaced).not.toHaveProperty('myWatch');
        const noGate = await duty.getDutyBoard(ORG, viewer(M.lead, ['fleet:view']), { clientRoleId: ROLE.client });
        expect(noGate).not.toHaveProperty('myWatch');
        h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
        expect(await duty.getDutyBoard(ORG, viewer(M.lead, PERMS.member), { clientRoleId: ROLE.client })).toMatchObject({ myWatchUnknown: true });
    });
});
