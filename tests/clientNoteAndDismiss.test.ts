import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The client's verbs on their own request
// =============================================================================
// addClientNote — "Tell the crew something…": owner-only, active statuses only, bounded,
// always client-visible (it is their own words). dismissRatingAsk — the one rating ask,
// dismissed for good as a SERVER flag, owner-only. addRequestNote is INTERNAL unless the
// writer says "to the client".
//
// Every owner check is ownership-BEFORE-status, so neither verb is a status oracle over
// requests the caller cannot read (the cancelServiceRequest rule).

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const atLeast: Array<[string, string]> = [];
        let verb: 'select' | 'update' | 'insert' | null = null;
        let payload: Record<string, unknown> = {};
        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val)))
            && atLeast.every(([col, val]) => String(r[col]) >= val));
        const settle = () => {
            if (verb === 'insert') { state.inserted.push({ table, payload }); return [{ id: 'inserted', ...payload }]; }
            const rows = matched();
            if (verb === 'update') {
                if (rows.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of rows) Object.assign(r, payload);
            }
            return rows;
        };
        const builder: Record<string, unknown> = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            gte: (col: string, val: string) => { atLeast.push([col, val]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => Promise.resolve({ data: settle(), error: null, count: matched().length }).then(res),
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) }, broadcast: vi.fn() };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: h.broadcast,
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { ServiceRequestStatus as S } from '../types';
import { SecurityDenial } from '../lib/errors';
import { ACTIVE_REQUEST_STATUSES, TERMINAL_REQUEST_STATUSES } from '../lib/requestStates';

const {
    addClientNote, dismissRatingAsk, addRequestNote,
    CLIENT_NOTES_PER_REQUEST_MAX, CLIENT_NOTES_PER_HOUR_MAX, CLIENT_NOTES_FULL_WORDS, CLIENT_NOTES_PACE_WORDS,
} = await import('../lib/db/requests');
const { BadRequest } = await import('../api/actions/badRequest');

const ORG = 'org-1';
const REQ = 'SR-MINE00';
const OWNER = 42;
const STRANGER = 7;
const STAFF = 9;

function seed(status: S = S.Accepted, extra: Record<string, unknown> = {}) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: OWNER, status, rating_dismissed_at: null, ...extra }],
        status_history: [],
    };
    h.state.writes = [];
    h.state.inserted = [];
    h.broadcast.mockClear();
}

const historyRows = () => h.state.inserted.filter(i => i.table === 'status_history').map(i => i.payload);
const requestWrites = () => h.state.writes.filter(w => w.table === 'service_requests');

async function denialOf(p: Promise<unknown>): Promise<SecurityDenial> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a rejection').toBeInstanceOf(SecurityDenial);
    return err as SecurityDenial;
}

function expectUntouched() {
    expect(h.state.writes).toEqual([]);
    expect(h.state.inserted).toEqual([]);
    expect(h.broadcast).not.toHaveBeenCalled();
}

beforeEach(() => seed());

// -----------------------------------------------------------------------------
// addClientNote
// -----------------------------------------------------------------------------
describe('addClientNote — the client tells the crew something', () => {
    it('fails closed on a missing org', async () => {
        await expect(addClientNote(REQ, 'hi', OWNER)).rejects.toThrow(/addClientNote: organizationId is required/);
        expectUntouched();
    });

    it('denies an unknown / foreign request as cross-org, with non-identifying audit fields', async () => {
        h.state.rows.service_requests[0].organization_id = 'other-org';
        const err = await denialOf(addClientNote(REQ, 'hi', OWNER, ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(err.auditFields).toEqual({ organizationId: ORG, requestId: REQ, userId: OWNER });
        expectUntouched();
    });

    it('denies a non-owner as an ownership denial, and writes nothing', async () => {
        const err = await denialOf(addClientNote(REQ, 'hi', STRANGER, ORG));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        expectUntouched();
    });

    // Ownership BEFORE status: a stranger gets the same denial from a closed row as from
    // a live one — the note verb cannot be used to learn whether a request is over.
    it.each([...ACTIVE_REQUEST_STATUSES, ...TERMINAL_REQUEST_STATUSES])('a stranger gets the same ownership denial from %s', async (status) => {
        seed(status);
        const err = await denialOf(addClientNote(REQ, 'hi', STRANGER, ORG));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        expect(err.message).not.toMatch(/closed/i);
        expectUntouched();
    });

    it.each(TERMINAL_REQUEST_STATUSES)('the owner cannot add to a closed thread (%s)', async (status) => {
        seed(status);
        await expect(addClientNote(REQ, 'one more thing', OWNER, ORG)).rejects.toThrow(/closed/i);
        expectUntouched();
    });

    it.each(ACTIVE_REQUEST_STATUSES)('the owner may write while %s — one client-visible row in their name', async (status) => {
        seed(status);
        await addClientNote(REQ, '  I moved to pad 3  ', OWNER, ORG);
        expect(historyRows()).toEqual([
            { request_id: REQ, status, updated_by: OWNER, note: 'I moved to pad 3', client_visible: true },
        ]);
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'request_update', { requestId: REQ });
    });

    it('is bounded at 1000 and tag-stripped', async () => {
        await addClientNote(REQ, `<img src=x onerror=1>${'a'.repeat(1500)}`, OWNER, ORG);
        const note = String(historyRows()[0].note);
        expect(note).not.toContain('<');
        expect(note.length).toBe(1000);
    });

    it.each(['', '   ', '<b></b>'])('refuses an empty note (%j)', async (note) => {
        await expect(addClientNote(REQ, note, OWNER, ORG)).rejects.toThrow(/needs some text/i);
        expectUntouched();
    });

    // Every note is a history row each read of the request carries (the board's window of 200 included), so a client's
    // notes are bounded per request and per hour, refused in words before anything is written.
    it('a request holds at most CLIENT_NOTES_PER_REQUEST_MAX of the client\'s notes', async () => {
        const old = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
        h.state.rows.status_history = Array.from({ length: CLIENT_NOTES_PER_REQUEST_MAX }, (_, i) => (
            { id: i + 1, request_id: REQ, updated_by: OWNER, client_visible: true, note: 'n', updated_at: old }));
        const err = await addClientNote(REQ, 'one more', OWNER, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequest);
        expect((err as Error).message).toBe(CLIENT_NOTES_FULL_WORDS);
        expectUntouched();
        // The crew's own rows on the request never count against the client.
        h.state.rows.status_history = h.state.rows.status_history.map((r) => ({ ...r, updated_by: STAFF }));
        await addClientNote(REQ, 'one more', OWNER, ORG);
        expect(historyRows()).toHaveLength(1);
    });

    it('a client sends at most CLIENT_NOTES_PER_HOUR_MAX notes in an hour across their requests', async () => {
        const recent = new Date(Date.now() - 5 * 60_000).toISOString();
        h.state.rows.status_history = Array.from({ length: CLIENT_NOTES_PER_HOUR_MAX }, (_, i) => (
            { id: i + 1, request_id: `SR-OLD${i}`, updated_by: OWNER, client_visible: true, note: 'n', updated_at: recent }));
        const err = await addClientNote(REQ, 'again', OWNER, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequest);
        expect((err as Error).message).toBe(CLIENT_NOTES_PACE_WORDS);
        expectUntouched();
    });

    it('a walk-in row (no client account) has no owner to satisfy', async () => {
        seed(S.Submitted, { client_id: null });
        const err = await denialOf(addClientNote(REQ, 'hi', OWNER, ORG));
        expect(err.auditEvent).toBe('authz.ownership.denied');
    });
});

// -----------------------------------------------------------------------------
// dismissRatingAsk
// -----------------------------------------------------------------------------
describe('dismissRatingAsk — asked once, gone for good', () => {
    beforeEach(() => seed(S.Success));

    it('fails closed on a missing org', async () => {
        await expect(dismissRatingAsk(REQ, OWNER)).rejects.toThrow(/dismissRatingAsk: organizationId is required/);
        expectUntouched();
    });

    it('denies a foreign request as cross-org', async () => {
        h.state.rows.service_requests[0].organization_id = 'other-org';
        const err = await denialOf(dismissRatingAsk(REQ, OWNER, ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expectUntouched();
    });

    it('denies a non-owner and writes nothing', async () => {
        const err = await denialOf(dismissRatingAsk(REQ, STRANGER, ORG));
        expect(err.auditEvent).toBe('authz.ownership.denied');
        expectUntouched();
    });

    it('stamps rating_dismissed_at for the owner, org-scoped, and signals the change', async () => {
        await dismissRatingAsk(REQ, OWNER, ORG);
        const write = requestWrites()[0];
        expect(write.payload).toEqual({ rating_dismissed_at: expect.any(String) });
        expect(write.preds).toContainEqual(['organization_id', ORG]);
        expect(write.preds).toContainEqual(['id', REQ]);
        expect(h.state.rows.service_requests[0].rating_dismissed_at).toEqual(expect.any(String));
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'request_update', { requestId: REQ });
    });

    it('the first dismissal stands: a repeat matches nothing and does not fail', async () => {
        const FIRST = '2026-09-19T10:00:00.000Z';
        seed(S.Success, { rating_dismissed_at: FIRST });
        await expect(dismissRatingAsk(REQ, OWNER, ORG)).resolves.toBeUndefined();
        expect(requestWrites()).toEqual([]);
        expect(h.state.rows.service_requests[0].rating_dismissed_at).toBe(FIRST);
    });

    it('does not touch the rating itself', async () => {
        seed(S.Success, { rated: false, client_rating: null });
        await dismissRatingAsk(REQ, OWNER, ORG);
        expect(requestWrites()[0].payload).not.toHaveProperty('rated');
        expect(h.state.rows.service_requests[0].rated).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// addRequestNote — the staff side of
// -----------------------------------------------------------------------------
describe('addRequestNote — internal unless written "to the client"', () => {
    it('defaults to an INTERNAL row (client_visible false)', async () => {
        await addRequestNote(REQ, 'checked the manifest', STAFF, ORG);
        expect(historyRows()).toEqual([
            { request_id: REQ, status: S.Accepted, updated_by: STAFF, note: 'checked the manifest', client_visible: false },
        ]);
    });

    it('writes a client-visible row only on an explicit toClient = true', async () => {
        await addRequestNote(REQ, 'we are ten minutes out', STAFF, ORG, true);
        expect(historyRows()[0].client_visible).toBe(true);
    });

    it('a truthy non-boolean is not "to the client"', async () => {
        await addRequestNote(REQ, 'hmm', STAFF, ORG, 'yes' as unknown as boolean);
        expect(historyRows()[0].client_visible).toBe(false);
    });

    it('denies a foreign request as cross-org before writing', async () => {
        h.state.rows.service_requests[0].organization_id = 'other-org';
        const err = await denialOf(addRequestNote(REQ, 'x', STAFF, ORG, true));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expectUntouched();
    });

    it('refuses an empty note and strips tags from a real one', async () => {
        await expect(addRequestNote(REQ, '<p></p>', STAFF, ORG)).rejects.toThrow(/needs some text/i);
        await addRequestNote(REQ, '<b>bold</b> claim', STAFF, ORG);
        expect(historyRows()[0].note).toBe('bold claim');
    });
});
