import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The 16.0.6 review's run writers any full reader reaches (an accepted ally's member included), over the PostgREST-shaped
// fake (tests/fixtures/wikiWorld) with the guard's context in our hands:
//   - A NOTE is a string, stripped of markup, 1 to OPERATION_TEXT_LIMITS.note characters, posted by the roster, the
//     staff or a live deputy (what the log's post box offers), at most OPERATION_TEXT_LIMITS.notesPerMinute a minute
//     per member per operation (counted in the log; operation:broadcast_alert's message is bounded the same way before
//     anything is stored or pushed.
//   - A whole number from 1 to what the line still needs, refused in words otherwise, the count moved as a
//     compare-and-set so two fulfils at once both land.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    flags: {} as Record<string, boolean>,
    /** Runs once before the logistics write (another fulfil or an edit landing between the read and the write). */
    beforeLogisticsWrite: null as null | (() => void),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/opPhase', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opPhase')>()),
    loadOpForWrite: async (input: { operationId: unknown; callerOrg: unknown }) => ({
        operationId: input.operationId, hostOrgId: A, callerOrg: input.callerOrg, isJoint: input.callerOrg !== A,
        op: { status: 'Active', ownerId: 1 }, flags: { ...h.flags }, hostMember: input.callerOrg === A, lock: { locksAt: null, locked: false }, pinLocked: false,
        rule: {}, cls: 'live', allyOwn: false,
    }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: async () => undefined, sendPushToUsers: async () => undefined }));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { LOGISTICS_EDIT_WORDS, LOGISTICS_FULFIL_WORDS, RUN_WORDS } from '../lib/db/ops';
import { OPERATION_TEXT_LIMITS } from '../lib/operations/phase';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const { operationActions } = await import('../api/actions/operations');

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ALLY = 'cccccccc-0000-4000-8000-00000000000c';
const OP = 'aaaaaaaa-00ae-4000-8111-000000000080';
const MEMBER = 12;
const ALLY_MEMBER = 31;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: ALLY, name: 'Ally', slug: 'ally', features: {}, owner_id: null }],
    users: [
        { id: MEMBER, organization_id: A, name: 'Member A', role_id: 1, deleted_at: null },
        { id: ALLY_MEMBER, organization_id: ALLY, name: 'Ally Member', role_id: 9, deleted_at: null },
    ],
    operations: [{ id: OP, organization_id: A, is_joint: true, status: 'Active' }],
    operation_log_entries: [],
    operation_logistics: [
        { id: 1901, operation_id: OP, item_name: 'Medpen', quantity_needed: 4, quantity_fulfilled: 1, status: 'Partial' },
        { id: 1902, operation_id: OP, item_name: 'Fuel', quantity_needed: 2, quantity_fulfilled: 2, status: 'Fulfilled' },
    ],
    operation_alerts: [],
    operation_participants: [],
    operation_allied_orgs: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
    h.flags = { onRoster: true };
    h.beforeLogisticsWrite = null;
    h.world.failOn = (table, verb) => {
        if (table === 'operation_logistics' && verb === 'update' && h.beforeLogisticsWrite) {
            const land = h.beforeLogisticsWrite;
            h.beforeLogisticsWrite = null;
            land();
        }
        return null;
    };
    resetRealtimeCapture();
});

const act = (action: string, p: Record<string, unknown>, who: { userId: number; org: string } = { userId: MEMBER, org: A }): Promise<unknown> =>
    (operationActions as unknown as Record<string, (x: Record<string, unknown>) => Promise<unknown>>)[action]({
        operationId: OP, organizationId: who.org, userId: who.userId, user: { id: who.userId, organizationId: who.org, permissions: ['operations:view'] }, ...p,
    });
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error & { httpStatus?: number; clientCode?: string });
const notes = () => (h.world.tables.operation_log_entries ?? []).filter((r) => r.entry_type === 'NOTE');
const line = (id: number) => (h.world.tables.operation_logistics ?? []).find((r) => r.id === id)!;

describe('A NOTE on the log is bounded text from the roster, the staff or a live deputy', () => {
    it.each([
        ['past the bound', 'A'.repeat(OPERATION_TEXT_LIMITS.note + 1)],
        ['a megabyte', 'A'.repeat(1_000_000)],
        ['an object', { nested: ['x'] }],
        ['a number', 42],
        ['empty', '   '],
        ['markup alone', '<b></b>'],
        ['absent', undefined],
    ])('%s is refused in words, 400, and nothing is written or signalled', async (_what, entry) => {
        const e = await refusal(act('operation:timeline_add', { entry }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: RUN_WORDS.note, httpStatus: 400, clientCode: 'OP_NOTE_TEXT' });
        expect(notes()).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('a line within the bound is stored plain (markup out) and attributed, at the bound itself too', async () => {
        await act('operation:timeline_add', { entry: '  <i>Contact</i> at OM-3  ' });
        await act('operation:timeline_add', { entry: 'B'.repeat(OPERATION_TEXT_LIMITS.note) });
        expect(notes().map((r) => [r.log_entry, r.author_id])).toEqual([['Contact at OM-3', MEMBER], ['B'.repeat(OPERATION_TEXT_LIMITS.note), MEMBER]]);
        expect(capturedRealtimeSignals().length).toBeGreaterThan(0);
    });

    it("an accepted ally's member off the roster is refused; on the roster they post", async () => {
        h.flags = { onRoster: false, staff: false, deputy: false };
        const e = await refusal(act('operation:timeline_add', { entry: 'hello' }, { userId: ALLY_MEMBER, org: ALLY }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: RUN_WORDS.noteRoster, auditEvent: 'authz.permission_denied' });
        expect(notes()).toEqual([]);
        h.flags = { onRoster: true };
        await act('operation:timeline_add', { entry: 'hello' }, { userId: ALLY_MEMBER, org: ALLY });
        expect(notes()).toHaveLength(1);
    });

    it('the staff and a live deputy post without a seat on the roster', async () => {
        h.flags = { onRoster: false, staff: true };
        await act('operation:timeline_add', { entry: 'from the staff' });
        h.flags = { onRoster: false, deputy: true };
        await act('operation:timeline_add', { entry: 'from the deputy' });
        expect(notes()).toHaveLength(2);
    });

    it(`at most ${OPERATION_TEXT_LIMITS.notesPerMinute} a minute per member: the next is refused 429 in words`, async () => {
        // The minute's lines as the database holds them (created_at is its default, now()); one older line does not count.
        const now = Date.now();
        h.world.tables.operation_log_entries.push({ id: 7000, operation_id: OP, entry_type: 'NOTE', log_entry: 'old', author_id: MEMBER, created_at: new Date(now - 120_000).toISOString() });
        for (let i = 0; i < OPERATION_TEXT_LIMITS.notesPerMinute - 1; i++) {
            h.world.tables.operation_log_entries.push({ id: 7001 + i, operation_id: OP, entry_type: 'NOTE', log_entry: `line ${i}`, author_id: MEMBER, created_at: new Date(now - 1000).toISOString() });
        }
        // The last one the minute allows lands; it is stamped as the database would.
        await act('operation:timeline_add', { entry: 'the last' });
        const landed = notes().find((r) => r.log_entry === 'the last')!;
        landed.created_at = new Date(now).toISOString();
        const e = await refusal(act('operation:timeline_add', { entry: 'one more' }));
        expect(e).toMatchObject({ message: RUN_WORDS.notePace, httpStatus: 429, clientCode: 'OP_NOTE_PACE' });
        expect(notes().filter((r) => r.log_entry === 'one more')).toEqual([]);
        // Another member is not held up by them.
        await act('operation:timeline_add', { entry: 'mine' }, { userId: ALLY_MEMBER, org: ALLY });
        expect(notes().filter((r) => r.log_entry === 'mine')).toHaveLength(1);
    });

    it('a count of the log that failed refuses in words and writes nothing', async () => {
        h.world.failOn = (table, verb) => (table === 'operation_log_entries' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        const e = await refusal(act('operation:timeline_add', { entry: 'hello' }));
        expect(e?.message).toBe(RUN_WORDS.notePaceUnchecked);
        expect(notes()).toEqual([]);
    });
});

describe("An operation alert's message is bounded before anything is stored or pushed", () => {
    it.each([
        ['past the bound', 'A'.repeat(OPERATION_TEXT_LIMITS.alert + 1)],
        ['an object', { a: 1 }],
        ['empty', ''],
    ])('%s is refused in words, 400; no alert row, no log line', async (_what, message) => {
        h.flags = { staff: true };
        const e = await refusal(act('operation:broadcast_alert', { message }));
        expect(e).toMatchObject({ message: RUN_WORDS.alert, httpStatus: 400, clientCode: 'OP_ALERT_TEXT' });
        expect(h.world.tables.operation_alerts).toEqual([]);
        expect(h.world.tables.operation_log_entries).toEqual([]);
    });
});

describe('A fulfilment is a whole number from 1 to what the line still needs', () => {
    it.each([
        ['negative', -5, LOGISTICS_FULFIL_WORDS.quantity],
        ['zero', 0, LOGISTICS_FULFIL_WORDS.quantity],
        ['a fraction', 1.5, LOGISTICS_FULFIL_WORDS.quantity],
        ['a string', '2', LOGISTICS_FULFIL_WORDS.quantity],
        ['NaN', Number.NaN, LOGISTICS_FULFIL_WORDS.quantity],
        ['absent', undefined, LOGISTICS_FULFIL_WORDS.quantity],
        ['a billion', 1e9, LOGISTICS_FULFIL_WORDS.tooMany(3)],
        ['one past what is left', 4, LOGISTICS_FULFIL_WORDS.tooMany(3)],
    ])('%s is refused in words, 400, and the line does not move', async (_what, quantity, words) => {
        const e = await refusal(act('operation:fulfill_logistics', { itemId: 1901, quantity }));
        expect(e).toMatchObject({ message: words, httpStatus: 400, clientCode: 'OP_FULFIL_QUANTITY' });
        expect(line(1901)).toMatchObject({ quantity_fulfilled: 1, status: 'Partial' });
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('a line already fulfilled takes no more', async () => {
        const e = await refusal(act('operation:fulfill_logistics', { itemId: 1902, quantity: 1 }));
        expect(e).toMatchObject({ message: LOGISTICS_FULFIL_WORDS.full, httpStatus: 400 });
        expect(line(1902)).toMatchObject({ quantity_fulfilled: 2, status: 'Fulfilled' });
    });

    it('what is left is accepted and marks the line Fulfilled', async () => {
        await act('operation:fulfill_logistics', { itemId: 1901, quantity: 3 });
        expect(line(1901)).toMatchObject({ quantity_fulfilled: 4, status: 'Fulfilled', fulfilled_by_user_id: MEMBER, fulfilled_by_org_id: A });
    });

    it('two fulfils at once both land: the write is a compare-and-set on the count read', async () => {
        await Promise.all([
            act('operation:fulfill_logistics', { itemId: 1901, quantity: 1 }),
            act('operation:fulfill_logistics', { itemId: 1901, quantity: 1 }),
        ]);
        expect(line(1901)).toMatchObject({ quantity_fulfilled: 3, status: 'Partial' });
    });

    it('the write names the count it read, so one landing in between is never written over', async () => {
        await act('operation:fulfill_logistics', { itemId: 1901, quantity: 1 });
        const writes = h.world.requests.filter((r) => r.table === 'operation_logistics' && r.calls.some((c) => c[0] === 'update'));
        expect(writes.at(-1)!.calls).toEqual(expect.arrayContaining([['eq', 'quantity_fulfilled', 1]]));
    });
});

describe('operation:update_logistics: a line is corrected in words, and what is brought is never the client\'s to say', () => {
    const edit = (data: Record<string, unknown>, itemId = 1901) => act('operation:update_logistics', { itemId, data });

    it.each([
        ['no name', { itemName: '   ' }, LOGISTICS_EDIT_WORDS.name],
        ['a name past its bound', { itemName: 'A'.repeat(121) }, LOGISTICS_EDIT_WORDS.name],
        ['a name that is no text', { itemName: { a: 1 } }, LOGISTICS_EDIT_WORDS.name],
        ['none needed', { quantityNeeded: 0 }, LOGISTICS_EDIT_WORDS.quantity],
        ['a fraction', { quantityNeeded: 2.5 }, LOGISTICS_EDIT_WORDS.quantity],
        ['a string', { quantityNeeded: '50' }, LOGISTICS_EDIT_WORDS.quantity],
        ['past the bound', { quantityNeeded: 10_000 }, LOGISTICS_EDIT_WORDS.quantity],
        ['an unknown kind', { category: 'snacks' }, LOGISTICS_EDIT_WORDS.kind],
        ['a note past its bound', { notes: 'n'.repeat(301) }, LOGISTICS_EDIT_WORDS.notes],
    ])('%s is refused in words, 400, and nothing moves, is logged or signalled', async (_what, data, words) => {
        const before = JSON.stringify(line(1901));
        expect(await refusal(edit(data))).toMatchObject({ message: words, httpStatus: 400, clientCode: 'OP_LOGISTICS_FIELD' });
        expect(JSON.stringify(line(1901))).toBe(before);
        expect(h.world.tables.operation_log_entries).toEqual([]);
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('how many never goes below what is already brought', async () => {
        expect(await refusal(edit({ quantityNeeded: 1 }, 1902))).toMatchObject({ message: LOGISTICS_EDIT_WORDS.belowBrought(2), httpStatus: 400 });
        expect(line(1902)).toMatchObject({ quantity_needed: 2, status: 'Fulfilled' });
    });

    it('the status follows from the two figures: lowered to what is brought it is Fulfilled, raised past it Partial', async () => {
        await edit({ quantityNeeded: 1 });
        expect(line(1901)).toMatchObject({ quantity_needed: 1, quantity_fulfilled: 1, status: 'Fulfilled' });
        await edit({ quantityNeeded: 50, itemName: 'Medpens', category: 'medical', notes: 'At the gate' }, 1902);
        expect(line(1902)).toMatchObject({ quantity_needed: 50, quantity_fulfilled: 2, status: 'Partial', item_name: 'Medpens', category: 'medical', notes: 'At the gate' });
    });

    it('a count or a status sent with an edit is ignored', async () => {
        await edit({ notes: 'x', quantityFulfilled: 4, status: 'Fulfilled' });
        expect(line(1901)).toMatchObject({ notes: 'x', quantity_fulfilled: 1, status: 'Partial' });
    });

    it('more brought between the read and the write is read again, never left above the need', async () => {
        h.beforeLogisticsWrite = () => { line(1901).quantity_fulfilled = 3; };
        expect(await refusal(edit({ quantityNeeded: 2 }))).toMatchObject({ message: LOGISTICS_EDIT_WORDS.belowBrought(3) });
        expect(line(1901)).toMatchObject({ quantity_needed: 4, quantity_fulfilled: 3 });
    });

    it('the need lowered between a fulfil\'s read and its write is read again, never filled past it', async () => {
        h.beforeLogisticsWrite = () => { line(1901).quantity_needed = 2; };
        expect(await refusal(act('operation:fulfill_logistics', { itemId: 1901, quantity: 3 }))).toMatchObject({ message: LOGISTICS_FULFIL_WORDS.tooMany(1) });
        expect(line(1901)).toMatchObject({ quantity_needed: 2, quantity_fulfilled: 1 });
    });
});
