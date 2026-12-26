// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// "It stops at the org's edge. Never another tenant's members, not even an ally's. A joint op's guest seats get one
// because they are in the op, on an operation-scoped grant that dies with it."
//   - a NEW message sent from a live operation reaches the members of an ACCEPTED ally holding an assigned seat on it, live
//     in their own org, on that org's receive roles (its Client role out by its id), not banned there; nobody else of
//     another org (an ask, an unaccepted ally, a Client, a banned guest, a stray), and nobody of another org without one;
//   - each guest is told in their OWN org, generically (no sender, no words, no org), and signalled id-only on their own
//     org's channel; the send's figure and the head's count hold them;
//   - the guest reads the thread from their own dashboard (every person "Operation command", no host count) only while
//     the operation is live and their org on it, acknowledges it and records receipts on their own row;
//   - an update signals them, a stand-down rings them (generic); the host's delivery table draws them by guest key;
//   - the composer's count holds them, `unavailable` (never 0) when they could not be counted.
// The REAL lib/db/eam.ts and api/actions/eam.ts over the constraint-true fake (tests/fixtures/eamDb.ts).
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness, opLog: [] as string[] }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return {
        ...actual,
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => { h.x.discordSends.push({ channelId, payload }); return h.x.discordSend(channelId, payload); },
        editDiscordChannelMessage: async () => h.x.discordEdit(),
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));
vi.mock('../lib/db', async () => {
    const eam = await import('../lib/db/eam');
    const { ORG } = await import('./fixtures/eamDb');
    return {
        ...eam,
        isModuleOn: async () => true,
        getOperationById: async (id: string) => {
            const op = (h.db.tables.operations ?? []).find((o) => o.id === id);
            return op ? { id: op.id, organizationId: op.organization_id, status: op.status } : null;
        },
        logOperationEntry: async (operationId: string) => { h.opLog.push(operationId); },
        broadcastOpChange: async () => undefined,
        getOrgTenantUrl: async () => `https://${ORG}.example`,
    };
});

const { sendEam, standDownEam, getLiveEamsFor, getEamFor, ackEam, recordEamReceipt, getEamDelivery, eamReach,
    EAM_GUEST_BELL_TITLE, EAM_GUEST_PUSH_TITLE, EAM_GUEST_STAND_DOWN_TITLE, EAM_GUEST_PERSON, EAM_GUEST_ROW, EAM_BELL_BODY, EAM_DELIVERY_PAGE } = await import('../lib/db/eam');
const { eamActions } = await import('../api/actions/eam');
const { freshHarness, seedOrg, RECIPIENTS, heads, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');
const { pickEamDelivery } = await import('../components/views/broadcasts/eamModel');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const OP = 'c0000000-0000-4000-8000-0000000000c1';
const THIRD = 'd0000000-0000-4000-8000-00000000000d';
/** Who a send from ORG writes rows for: the sender's own (acknowledged) and the receive set. */
const WRITTEN = [1, ...RECIPIENTS];
/** The one guest the op's send reaches: OTHER_ORG's member 30, seated. */
const GUEST = { id: 30, roleId: 21 };

/**
 * The joint operation: ORG hosts OP (Active); OTHER_ORG is an accepted ally, THIRD an invited one. Seated: host member 2;
 * OTHER_ORG's 30 (Member, the guest), 31 (a stray on ORG's role id), 32 (OTHER_ORG's Client role, drifted into receiving),
 * 33 (banned in OTHER_ORG); THIRD's 40. 35 (OTHER_ORG) only asked for a seat; 34 (OTHER_ORG) is not on the op.
 */
function seedJointOp(): void {
    h.db.tables.organizations.push({ id: THIRD, name: 'Third' });
    h.db.tables.roles.push({ id: 41, organization_id: THIRD, name: 'Member', is_system: true }, { id: 42, organization_id: THIRD, name: 'Client', is_system: true });
    h.db.tables.role_permissions.push({ role_id: 20, permission_id: 1 }, { role_id: 41, permission_id: 1 });
    h.db.tables.users.push(
        member(32, 20, 'OtherClient', { organization_id: OTHER_ORG }),
        member(33, 21, 'OtherBanned', { organization_id: OTHER_ORG }),
        member(34, 21, 'OtherOff', { organization_id: OTHER_ORG }),
        member(35, 21, 'OtherAsked', { organization_id: OTHER_ORG }),
        member(40, 41, 'ThirdSeated', { organization_id: THIRD }),
    );
    h.db.tables.organization_bans.push({ id: 9, organization_id: OTHER_ORG, user_id: 33, lifted_at: null, expires_at: null });
    h.db.tables.operations = [{ id: OP, organization_id: ORG, name: 'Joint', status: 'Active' }];
    h.db.tables.operation_allied_orgs = [
        { id: 1, operation_id: OP, organization_id: OTHER_ORG, accepted: true },
        { id: 2, operation_id: OP, organization_id: THIRD, accepted: false },
    ];
    h.db.tables.operation_slot_assignments = [2, 30, 31, 32, 33, 40].map((user_id, n) => ({ id: n + 1, operation_id: OP, slot_id: n + 1, user_id, status: 'assigned' }));
    h.db.tables.operation_slot_assignments.push({ id: 50, operation_id: OP, slot_id: 50, user_id: 35, status: 'applied' });
}

const sendFromOp = (body = 'Break off and RTB.', n = 1) => eamActions['broadcast:eam']({
    organizationId: ORG, userId: KAEL.id, user: KAEL, body, pingTarget: 'here', requestId: rid(n), operationId: OP,
});
const signalsTo = (org: string) => h.db.broadcasts.filter((b) => b.event === 'eam_update' && b.channel.includes(org));
const toOrg = (org: string) => h.x.notified.filter((c) => c.input.organizationId === org);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    h.opLog = [];
    cache.clear();
    seedOrg(h.db, T0);
    seedJointOp();
});
afterEach(() => { vi.useRealTimers(); });

describe('a message sent from a live joint operation reaches its allied guests, and only them', () => {
    it('the seated guest of the accepted ally gets a row, a generic notice in their own org and an id-only signal there', async () => {
        const out = await sendFromOp();
        const head = heads(h.db)[0];
        const ids = recipientsOf(h.db, head.id).map((r) => Number(r.user_id));
        expect(ids).toEqual([...WRITTEN, 30]);
        // The row lives in the head's org; the count says the guest too.
        expect(recipientsOf(h.db, head.id).find((r) => r.user_id === 30)?.organization_id).toBe(ORG);
        expect(out.recipients).toBe(RECIPIENTS.length + 1);
        expect(head.recipients).toBe(RECIPIENTS.length + 1);

        const told = toOrg(OTHER_ORG);
        expect(told).toHaveLength(1);
        expect(told[0].recipientIds).toEqual([30]);
        expect(told[0].input).toMatchObject({ title: EAM_GUEST_BELL_TITLE, body: EAM_BELL_BODY, voice: 'org', category: 'emergency', source: 'eam', sourceId: head.id });
        const push = told[0].input.push as { content: (p: { timezone: string | null }) => { title: string; body: string } };
        expect(push.content({ timezone: null })).toEqual({ title: EAM_GUEST_PUSH_TITLE, body: EAM_BELL_BODY });
        // Generic: none of the host's words, sender or org name reaches the guest's bell or push.
        expect(JSON.stringify([told[0].input.title, told[0].input.body, push.content({ timezone: null })])).not.toMatch(/RTB|Kael|Night Owls/);

        expect(signalsTo(OTHER_ORG).map((b) => b.payload)).toEqual([{ eamId: head.id, rev: 1 }]);
        expect(toOrg(THIRD)).toEqual([]);
        expect(signalsTo(THIRD)).toEqual([]);
    });

    it('a message sent without an operation reaches no member of another org', async () => {
        await sendEam(ORG, KAEL, { body: 'Break off.', pingTarget: 'here', requestId: rid(1) });
        expect(recipientsOf(h.db, heads(h.db)[0].id).map((r) => Number(r.user_id))).toEqual(WRITTEN);
        expect(toOrg(OTHER_ORG)).toEqual([]);
        expect(signalsTo(OTHER_ORG)).toEqual([]);
    });

    it('a guest whose org is no longer accepted on the operation is not reached', async () => {
        h.db.tables.operation_allied_orgs[0].accepted = false;
        await sendFromOp();
        expect(recipientsOf(h.db, heads(h.db)[0].id).map((r) => Number(r.user_id))).toEqual(WRITTEN);
        expect(toOrg(OTHER_ORG)).toEqual([]);
    });

    it('a guest read that fails reaches no guest and leaves the host\'s send standing', async () => {
        h.db.fail = (call) => (call.table === 'operation_slot_assignments' ? { code: 'XX000', message: 'boom' } : null);
        const out = await sendFromOp();
        expect(out.recipients).toBe(RECIPIENTS.length);
        expect(recipientsOf(h.db, out.eamId).map((r) => Number(r.user_id))).toEqual(WRITTEN);
        expect(toOrg(OTHER_ORG)).toEqual([]);
    });
});

describe('the guest reads, acknowledges and records it from their own org, while the operation lives', () => {
    it('their live list holds the thread, every person "Operation command", no host count; another of their org sees nothing', async () => {
        const { eamId } = await sendFromOp();
        const live = await getLiveEamsFor(OTHER_ORG, GUEST, T0 + MIN);
        expect(live.map((e) => e.id)).toEqual([eamId]);
        expect(live[0].lines.map((l) => l.sender)).toEqual([{ id: null, name: EAM_GUEST_PERSON }]);
        expect(live[0].lines[0].body).toBe('Break off and RTB.');
        expect(live[0].acks).toBeNull();
        expect(live[0].guest).toBe(true);
        expect(live[0].you).toEqual({ ackedRev: null, sender: false });
        expect(JSON.stringify(live)).not.toMatch(/Kael|kael-discord/);
        expect(await getLiveEamsFor(OTHER_ORG, { id: 34, roleId: 21 }, T0 + MIN)).toEqual([]);
        expect((await getEamFor(OTHER_ORG, GUEST, eamId, T0 + MIN))?.id).toBe(eamId);
        // The host's own member still reads it whole.
        const own = (await getLiveEamsFor(ORG, { id: 2, roleId: 12 }, T0 + MIN))[0];
        expect(own.lines[0].sender).toEqual({ id: 1, name: 'Kael' });
        expect('guest' in own).toBe(false);
    });

    it('the grant dies with the operation: concluded, the thread is gone from them (the one 404 by id)', async () => {
        const { eamId } = await sendFromOp();
        h.db.tables.operations[0].status = 'Concluded';
        expect(await getLiveEamsFor(OTHER_ORG, GUEST, T0 + MIN)).toEqual([]);
        expect(await getEamFor(OTHER_ORG, GUEST, eamId, T0 + MIN)).toBeNull();
        await expect(ackEam(OTHER_ORG, GUEST.id, { eamId, rev: 1 }, T0 + MIN)).rejects.toThrow('That message is no longer available.');
    });

    it("another org's rows never cost a member their own org's live list: past one read, or a failed read, the guest half is left out", async () => {
        const fromOp = await sendFromOp();
        const own = await eamActions['broadcast:eam']({ organizationId: OTHER_ORG, userId: 34, user: { id: 34, name: 'OtherOff' }, body: 'Own org emergency.', pingTarget: 'here', requestId: rid(50) });
        const ids = async () => (await getLiveEamsFor(OTHER_ORG, GUEST, T0 + MIN)).map((e) => e.id).sort();
        expect(await ids()).toEqual([fromOp.eamId, own.eamId].sort());
        // A host that wrote more guest rows on this member than one read takes (old threads, 90 days of them).
        const before = h.db.tables.eam_recipients.length;
        for (let i = 0; i < 1000; i++) {
            h.db.tables.eam_recipients.push({ eam_id: `e0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, user_id: 30, push: 'accepted', app: 'seen', acked_rev: 1, state_rank: 3 });
        }
        expect(await ids()).toEqual([own.eamId]);
        h.db.tables.eam_recipients.splice(before);
        expect(await ids()).toEqual([fromOp.eamId, own.eamId].sort());
        // The host's heads unreadable: the same.
        h.db.fail = (call) => (call.table === 'eam_messages' && call.preds.some((x) => x.col === 'organization_id' && x.val === ORG) ? { code: 'XX000', message: 'boom' } : null);
        expect(await ids()).toEqual([own.eamId]);
    });

    it("another org never pushes a member's own org's live threads out of their list: guests take only the room left, newest first", async () => {
        const own = await eamActions['broadcast:eam']({ organizationId: OTHER_ORG, userId: 34, user: { id: 34, name: 'OtherOff' }, body: 'Own org emergency.', pingTarget: 'here', requestId: rid(90) });
        // A host staffer from the live joint op, 50 presses from a pre-16.0 tab (message, no body, no request id): none merges,
        // so each is a new thread carrying the operation, and each reaches the seated guest.
        for (let i = 0; i < 50; i++) {
            vi.setSystemTime(T0 + MIN + (i + 1) * 1000);
            const r = await eamActions['broadcast:eam']({ organizationId: ORG, userId: KAEL.id, user: KAEL, message: `Flood ${i}.`, pingTarget: 'here', operationId: OP });
            expect(r.merged).toBe(false);
        }
        const flood = heads(h.db).filter((m) => m.operation_id === OP && recipientsOf(h.db, m.id).some((r) => r.user_id === GUEST.id));
        expect(flood).toHaveLength(50);
        h.db.calls.length = 0;
        const live = await getLiveEamsFor(OTHER_ORG, GUEST, T0 + 2 * MIN);
        expect(live).toHaveLength(50);
        expect(live.map((e) => e.id)).toContain(own.eamId);
        // The 49 newest guest threads, newest first; the oldest is the one left out.
        expect(live.filter((e) => e.guest).map((e) => e.id)).toEqual(flood.slice(1).map((m) => m.id).reverse());
        // Only those 49 were hydrated (one line read each on the host's org), never the whole flood.
        const hostLineReads = h.db.reads('eam_messages').filter((c) => c.preds.some((p) => p.col === 'head_id' && p.op === 'eq')
            && c.preds.some((p) => p.col === 'organization_id' && p.val === ORG));
        expect(hostLineReads).toHaveLength(49);
    });

    it("their org taken off the operation, the thread is gone from them, whoever else is still on it", async () => {
        const { eamId } = await sendFromOp();
        h.db.tables.operation_allied_orgs = [{ id: 2, operation_id: OP, organization_id: THIRD, accepted: true }];
        expect(await getLiveEamsFor(OTHER_ORG, GUEST, T0 + MIN)).toEqual([]);
        expect(await getEamFor(OTHER_ORG, GUEST, eamId, T0 + MIN)).toBeNull();
    });

    it('the guest acknowledges and records receipts on their own row; another of their org gets the one 404', async () => {
        const { eamId } = await sendFromOp();
        const ack = await ackEam(OTHER_ORG, GUEST.id, { eamId, rev: 1 }, T0 + MIN);
        expect(ack).toEqual({ ackedRev: 1, acks: null });
        expect(await recordEamReceipt(OTHER_ORG, GUEST.id, { eamId, state: 'seen' })).toEqual({ app: 'seen' });
        const row = recipientsOf(h.db, eamId).find((r) => r.user_id === 30);
        expect(row).toMatchObject({ acked_rev: 1, app: 'seen', organization_id: ORG });
        await expect(ackEam(OTHER_ORG, 34, { eamId, rev: 1 }, T0 + MIN)).rejects.toThrow('That message is no longer available.');
        await expect(recordEamReceipt(OTHER_ORG, 34, { eamId, state: 'seen' })).rejects.toThrow('That message is no longer available.');
    });
});

describe('an update signals the guests, a stand-down rings them; the host draws them by guest key', () => {
    it('an update within ten minutes signals their org and rings nobody there', async () => {
        const { eamId } = await sendFromOp();
        h.x.notified = [];
        vi.setSystemTime(T0 + 2 * MIN);
        const again = await sendFromOp('Break off and RTB. Medics at Lorville.', 2);
        expect(again.merged).toBe(true);
        expect(signalsTo(OTHER_ORG).map((b) => b.payload)).toEqual([{ eamId, rev: 1 }, { eamId, rev: 2 }]);
        expect(toOrg(OTHER_ORG)).toEqual([]);
    });

    it('a stand-down rings the guest in their own org, generically, and counts them', async () => {
        const { eamId } = await sendFromOp();
        h.x.notified = [];
        vi.setSystemTime(T0 + 20 * MIN);
        const down = await standDownEam(ORG, KAEL, { eamId, requestId: rid(9) });
        const told = toOrg(OTHER_ORG);
        expect(told).toHaveLength(1);
        expect(told[0].recipientIds).toEqual([30]);
        expect(told[0].input.title).toBe(EAM_GUEST_STAND_DOWN_TITLE);
        expect(signalsTo(OTHER_ORG).map((b) => b.payload)).toEqual([{ eamId, rev: 1 }, { eamId, rev: 2 }]);
        expect(down.recipients).toBe(toOrg(ORG).reduce((a, c) => a + c.recipientIds.length, 0) + 1);
    });

    it('the delivery table draws the guest by a negative key and "Allied guest", never their id or name', async () => {
        const { eamId } = await sendFromOp();
        const page = await getEamDelivery(ORG, { id: 1, roleId: 13, permissions: ['admin:broadcast:eam'] }, eamId, null, T0 + MIN);
        const guest = page?.rows.find((r) => r.name === EAM_GUEST_ROW);
        expect(guest?.userId).toBeLessThan(0);
        expect(guest?.net).toBeUndefined();
        expect(page?.rows.some((r) => r.userId === 30)).toBe(false);
        expect(JSON.stringify(page)).not.toMatch(/Other/);
        expect(page?.counts.not_reached).toBe(RECIPIENTS.length + 1);
    });

    it("the host's panel lands that page as the server sends it: the guest's row parses, by its negative key", async () => {
        const { eamId } = await sendFromOp();
        const page = await getEamDelivery(ORG, { id: 1, roleId: 13, permissions: ['admin:broadcast:eam'] }, eamId, null, T0 + MIN);
        const parsed = pickEamDelivery(JSON.parse(JSON.stringify(page)));
        expect(parsed).not.toBeNull();
        expect(parsed?.rows.filter((r) => r.name === EAM_GUEST_ROW).map((r) => r.userId < 0)).toEqual([true]);
        // A zero id is still nobody's.
        expect(pickEamDelivery({ ...JSON.parse(JSON.stringify(page)), rows: [{ ...parsed?.rows[0], userId: 0 }] })).toBeNull();
    });

    it('a page ending on a guest carries no user id in its cursor, and the next page follows it', async () => {
        // A second guest with a high id (2000), host members filling the page up to them, one more host member after.
        h.db.tables.users.push(member(2000, 21, 'OtherHigh', { organization_id: OTHER_ORG }));
        h.db.tables.operation_slot_assignments.push({ id: 60, operation_id: OP, slot_id: 60, user_id: 2000, status: 'assigned' });
        const fill = EAM_DELIVERY_PAGE - RECIPIENTS.length - 2; // RECIPIENTS + fill + guest 30 + guest 2000 = page
        for (let n = 0; n < fill; n++) h.db.tables.users.push(member(100 + n, 12, `M${n}`));
        h.db.tables.users.push(member(3000, 12, 'After'));
        const { eamId } = await sendFromOp();
        const viewer = { id: 1, roleId: 13, permissions: ['admin:broadcast:eam'] };
        const first = await getEamDelivery(ORG, viewer, eamId, null, T0 + MIN);
        expect(first?.rows).toHaveLength(EAM_DELIVERY_PAGE);
        expect(first?.rows[EAM_DELIVERY_PAGE - 1].name).toBe(EAM_GUEST_ROW);
        expect(first?.next).toMatch(/^0:g-[0-9a-f]{32}$/);
        expect(first?.next).not.toContain('2000');
        const second = await getEamDelivery(ORG, viewer, eamId, first?.next, T0 + MIN);
        expect(second?.rows.map((r) => r.name)).toEqual(['After']);
    });
});

describe("a thread stays with the operation it was sent from (059): the guests read only what was sent from it", () => {
    const ADA = { id: 14, name: 'Ada' };
    const OP2 = 'c0000000-0000-4000-8000-0000000000c2';
    const sendAs = (who: { id: number; name: string }, body: string, n: number, operationId?: string) => eamActions['broadcast:eam']({
        organizationId: ORG, userId: who.id, user: who, body, pingTarget: 'here', requestId: rid(n), ...(operationId ? { operationId } : {}),
    });
    const guestLines = async () => (await getLiveEamsFor(OTHER_ORG, GUEST, T0 + 3 * MIN)).flatMap((e) => e.lines.map((l) => l.body));

    it('a send not made from the operation never merges into its thread: it starts its own, and the guest never reads it', async () => {
        const first = await sendFromOp();
        vi.setSystemTime(T0 + 2 * MIN);
        const internal = await sendAs(ADA, 'INTERNAL: rotate the bot token now.', 2);
        expect(internal.merged).toBe(false);
        expect(internal.eamId).not.toBe(first.eamId);
        expect(heads(h.db).find((m) => m.id === internal.eamId)?.operation_id ?? null).toBeNull();
        expect(await guestLines()).toEqual(['Break off and RTB.']);
        expect(signalsTo(OTHER_ORG).map((b) => b.payload)).toEqual([{ eamId: first.eamId, rev: 1 }]);
        // The org's own members have both threads.
        expect((await getLiveEamsFor(ORG, { id: 2, roleId: 12 }, T0 + 3 * MIN)).map((e) => e.id).sort()).toEqual([first.eamId, internal.eamId].sort());
    });

    it('a send from the operation never merges into an unrelated live thread: it starts the operation\'s own and reaches the guest', async () => {
        const org = await sendAs(ADA, 'Server maintenance in 5.', 1);
        vi.setSystemTime(T0 + 2 * MIN);
        const fromOp = await sendFromOp('Break off and RTB.', 2);
        expect(fromOp.merged).toBe(false);
        expect(fromOp.eamId).not.toBe(org.eamId);
        expect(heads(h.db).find((m) => m.id === fromOp.eamId)?.operation_id).toBe(OP);
        expect(fromOp.recipients).toBe(RECIPIENTS.length + 1);
        expect(await guestLines()).toEqual(['Break off and RTB.']);
    });

    it("a send from another operation never merges into this one's thread, so this one's guests never read it", async () => {
        h.db.tables.operations.push({ id: OP2, organization_id: ORG, name: 'Second', status: 'Active' });
        const first = await sendFromOp();
        vi.setSystemTime(T0 + 2 * MIN);
        const other = await sendAs(KAEL, 'Second op: hold position.', 2, OP2);
        expect(other.merged).toBe(false);
        expect(heads(h.db).find((m) => m.id === other.eamId)?.operation_id).toBe(OP2);
        expect(await guestLines()).toEqual(['Break off and RTB.']);
        // A second send from the first operation still merges into its thread, and its guest reads it.
        const again = await sendFromOp('Regroup at the jump point.', 3);
        expect(again).toMatchObject({ merged: true, eamId: first.eamId });
        expect(await guestLines()).toEqual(expect.arrayContaining(['Break off and RTB.', 'Regroup at the jump point.']));
    });

    describe('a retry that finishes a fan-out (054) reaches guests only for the operation its head carries', () => {
        const isClaim = (c: { table: string; verb: string; patch: Record<string, unknown> | null }) =>
            c.table === 'eam_messages' && c.verb === 'update' && Object.prototype.hasOwnProperty.call(c.patch ?? {}, 'fan_out_claimed_at');
        /** The first try from OP dies between eam_send and its claim: the claim fails once. */
        const firstTryDiesAtItsClaim = async (n: number): Promise<string> => {
            let failed = false;
            h.db.fail = (c) => (!failed && isClaim(c) ? (failed = true, { code: 'XX000', message: 'boom' }) : null);
            await expect(sendFromOp('Break off and RTB.', n)).rejects.toThrow();
            h.db.fail = () => null;
            const head = heads(h.db).find((m) => m.request_id === rid(n));
            expect(head?.operation_id).toBe(OP);
            return head?.id as string;
        };

        it("a retry naming another operation reaches nobody of it: its guest never gets a row on this thread or reads it", async () => {
            // OP2: another live joint op of ORG, OTHER_ORG accepted on it too, its member 34 seated on OP2 only.
            h.db.tables.operations.push({ id: OP2, organization_id: ORG, name: 'Second', status: 'Active' });
            h.db.tables.operation_allied_orgs.push({ id: 3, operation_id: OP2, organization_id: OTHER_ORG, accepted: true });
            h.db.tables.operation_slot_assignments.push({ id: 60, operation_id: OP2, slot_id: 60, user_id: 34, status: 'assigned' });
            const H = await firstTryDiesAtItsClaim(5);
            const retry = await sendAs(KAEL, 'Break off and RTB.', 5, OP2);
            expect(retry.eamId).toBe(H);
            expect(retry).not.toHaveProperty('headOperationId');
            expect(retry.recipients).toBe(RECIPIENTS.length);
            expect(recipientsOf(h.db, H).map((r) => r.user_id)).not.toContain(34);
            expect(h.opLog).toEqual([]);
            expect(toOrg(OTHER_ORG)).toEqual([]);
            // Another staffer's later line from OP merges into H: OP2's guest still never reads it.
            vi.setSystemTime(T0 + 2 * MIN);
            const later = await sendAs(ADA, 'OP-only: rally at the north pad.', 6, OP);
            expect(later).toMatchObject({ merged: true, eamId: H });
            expect(await getEamFor(OTHER_ORG, { id: 34, roleId: 21 }, H, T0 + 3 * MIN)).toBeNull();
        });

        it("the honest retry, the same operation named, logs once and reaches the operation's own guest", async () => {
            const H = await firstTryDiesAtItsClaim(7);
            const retry = await sendAs(KAEL, 'Break off and RTB.', 7, OP);
            expect(retry).toMatchObject({ eamId: H, merged: false, replayed: false, recipients: RECIPIENTS.length + 1 });
            expect(retry).not.toHaveProperty('headOperationId');
            expect(recipientsOf(h.db, H).map((r) => r.user_id)).toContain(GUEST.id);
            expect(h.opLog).toEqual([OP]);
            expect((await getEamFor(OTHER_ORG, GUEST, H, T0 + MIN))?.lines.map((l) => l.body)).toEqual(['Break off and RTB.']);
        });
    });
});

describe("the composer's count holds the guests", () => {
    it('asked from the operation, the reach counts the seated guests; unasked, it says nothing of them', async () => {
        expect((await eamReach(ORG, KAEL, T0, OP)).guests).toBe(1);
        expect('guests' in (await eamReach(ORG, KAEL, T0))).toBe(false);
    });

    it("the merge line follows eam_send's rule: from the operation only its own thread, from Broadcasts never the operation's", async () => {
        const fromOp = await sendFromOp();
        expect((await eamReach(ORG, KAEL, T0 + MIN, OP)).live?.eamId).toBe(fromOp.eamId);
        expect((await eamReach(ORG, KAEL, T0 + MIN)).live).toBeNull();
    });

    it("a guest count that could not be read is 'unavailable', never 0", async () => {
        h.db.fail = (call) => (call.table === 'operation_allied_orgs' ? { code: 'XX000', message: 'boom' } : null);
        expect((await eamReach(ORG, KAEL, T0, OP)).guests).toBe('unavailable');
    });

    it('the handler counts the guests only for a live operation of this org', async () => {
        const reach = await eamActions['broadcast:eam_reach']({ organizationId: ORG, userId: KAEL.id, user: KAEL, operationId: OP });
        expect(reach.guests).toBe(1);
        h.db.tables.operations[0].status = 'Concluded';
        await expect(eamActions['broadcast:eam_reach']({ organizationId: ORG, userId: KAEL.id, user: KAEL, operationId: OP })).rejects.toThrow('Send it from a live operation.');
    });
});
