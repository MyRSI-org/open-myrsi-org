import { describe, it, expect, vi, beforeEach } from 'vitest';

// A Draft bill is its author's alone (lib/db/government/reads/lists.ts), so its id never rides the staff topic: creating,
// editing and discarding a Draft each send `government_update` { kind: 'bill' } with no id, and so do a comment on it and a
// comment's delete; once the bill is proposed every reader of the module may read it, and its id rides again.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    // The real broadcastToOrg: its signal lands in the suite's sink (tests/helpers/realtimeCapture.ts).
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
    };
});

import { makeGovDb, type Row } from './fixtures/govClockDb';
import {
    createLegislation, updateLegislation, discardLegislation, proposeLegislation, addLegislationComment, deleteLegislationComment,
} from '../lib/db/government/legislation';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const AUTHOR = 11;

beforeEach(() => {
    h.db = makeGovDb({
        users: [{ id: AUTHOR, organization_id: ORG }],
        government_positions: [
            { id: 1, organization_id: ORG, name: 'Senate', archived_at: null, can_propose_legislation: true, can_vote_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false },
        ],
        government_position_holders: [{ id: 11, organization_id: ORG, position_id: 1, user_id: AUTHOR, ended_at: null, term_ends_at: null }],
        government_legislation: [],
        government_legislation_votes: [],
        government_legislation_comments: [],
    });
    resetRealtimeCapture();
});

const billSignals = () => capturedRealtimeSignals().filter((s) => s.event === 'government_update').map((s) => ({ channel: s.channel, payload: s.payload }));
const STAFF = `db-staff-${ORG}`;

describe("a Draft bill's signal carries no id", () => {
    it('create, edit and discard each tell the staff topic a bill changed, never which Draft', async () => {
        const created = await createLegislation({ title: 'Cargo Act', body: '', userId: AUTHOR } as never, ORG);
        const id = Number(created?.id);
        expect(id).toBeGreaterThan(0);
        await updateLegislation(id, { title: 'Cargo Act (revised)' }, ORG, AUTHOR);
        await discardLegislation(id, ORG, AUTHOR);
        expect(billSignals()).toEqual([
            { channel: STAFF, payload: { kind: 'bill' } },
            { channel: STAFF, payload: { kind: 'bill' } },
            { channel: STAFF, payload: { kind: 'bill' } },
        ]);
    });

    it('once proposed, the bill is every reader\'s and its id rides the signal', async () => {
        const created = await createLegislation({ title: 'Cargo Act', body: '', userId: AUTHOR } as never, ORG);
        const id = Number(created?.id);
        resetRealtimeCapture();
        await proposeLegislation(id, ORG, AUTHOR);
        expect(billSignals()).toEqual([{ channel: STAFF, payload: { kind: 'bill', id } }]);
    });

    it("the author's comment on their own Draft, and that comment's delete, carry no id", async () => {
        const created = await createLegislation({ title: 'Cargo Act', body: '', userId: AUTHOR } as never, ORG);
        const id = Number(created?.id);
        resetRealtimeCapture();
        const comment = await addLegislationComment(id, AUTHOR, 'A note to myself.', ORG);
        expect(comment?.id).toBeGreaterThan(0);
        await deleteLegislationComment(Number(comment?.id), ORG);
        expect(billSignals()).toEqual([
            { channel: STAFF, payload: { kind: 'bill' } },
            { channel: STAFF, payload: { kind: 'bill' } },
        ]);
    });

    it("a comment on a proposed bill, and that comment's delete, carry the bill's id", async () => {
        const created = await createLegislation({ title: 'Cargo Act', body: '', userId: AUTHOR } as never, ORG);
        const id = Number(created?.id);
        await proposeLegislation(id, ORG, AUTHOR);
        resetRealtimeCapture();
        const comment = await addLegislationComment(id, AUTHOR, 'For the record.', ORG);
        await deleteLegislationComment(Number(comment?.id), ORG);
        expect(billSignals()).toEqual([
            { channel: STAFF, payload: { kind: 'bill', id } },
            { channel: STAFF, payload: { kind: 'bill', id } },
        ]);
    });

    it.each([
        ['the bill is gone', () => { h.db.tables.government_legislation.length = 0; }],
        ['the read fails', () => {
            h.db.fail = (c) => (c.table === 'government_legislation' && c.verb === 'select' ? { code: '08006', message: 'connection lost' } : null);
        }],
    ])("a comment's delete carries no id when the bill's status is unknown (%s)", async (_case, breakIt) => {
        const created = await createLegislation({ title: 'Cargo Act', body: '', userId: AUTHOR } as never, ORG);
        const id = Number(created?.id);
        await proposeLegislation(id, ORG, AUTHOR);
        const comment = await addLegislationComment(id, AUTHOR, 'For the record.', ORG);
        breakIt();
        resetRealtimeCapture();
        await deleteLegislationComment(Number(comment?.id), ORG);
        expect(h.db.tables.government_legislation_comments).toEqual([]);
        expect(billSignals()).toEqual([{ channel: STAFF, payload: { kind: 'bill' } }]);
    });
});
