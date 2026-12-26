// @vitest-environment node
// People Ops, recusal on the last reads: the hr bundle's staff `transfers` slice and its by-id twin (hr_transfer_detail)
// read a transfer's case only at caseAccess `full`, as the bundle's case list does. A recused unit lead, a party and a
// Client by role id (each holding hr:recruiter) read nothing of it; the transfer's own member reads it as their own (no
// staff note); a request with no case reads as before. A failed case read leaves `transfers` off the answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined), sendPushToPermission: vi.fn(async () => undefined) }));

const { W, U, HELD, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const { getHRState, getTransferRequestDetail } = await import('../lib/db/hr');

const ORG = 'org-1';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T_CASE = uuid(801);
const OWN_CASE = uuid(802);
const NOTE = 'staff note on the move';

const transferCase = (id: string, subject: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, kind: 'transfer', sensitivity: 'routine', assigned_recruiter_id: null, subject_user_id: subject,
    linked_user_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: null,
    court_from_stage: null, ban_id: null, stage_due_at: null, notes: '', applicant_name: `Member ${subject}`,
    applicant_discord_id: '', rsi_handle: `handle${subject}`, created_at: '2026-11-01T00:00:00.000Z', ...over,
});
const request = (id: string, userId: number, caseId: string | null) => ({
    id, organization_id: ORG, case_id: caseId, user_id: userId, current_unit_id: null, target_unit_id: 100, reason: 'r',
    status: 'Pending', admin_notes: NOTE, created_at: `2026-11-0${id.length % 9}T00:00:00.000Z`, updated_at: '2026-11-02T00:00:00.000Z',
});

const ids = async (reader: number, permissions: string[] = HELD[reader] ?? []) =>
    ((await getHRState(ORG, { id: reader, permissions })).hr.transfers ?? []).map((t) => t.id).sort();

beforeEach(() => {
    resetWorld();
    W.db.ignoreEmbeds = true;
    // U.subject's move (U.lead heads their squad: recused), with U.complainant named as a party on it; U.worker's own move.
    W.db.tables.hr_applications.push(transferCase(T_CASE, U.subject, { complainant_user_id: U.complainant }), transferCase(OWN_CASE, U.worker));
    W.db.tables.hr_transfer_requests = [request('t-move', U.subject, T_CASE), request('t-own', U.worker, OWN_CASE), request('t-legacy', U.other, null)];
});

describe('the staff transfers slice: a transfer\'s case at caseAccess full only', () => {
    it('a caseworker free of the case reads it, the no-case request, and their own', async () => {
        expect(await ids(U.worker)).toEqual(['t-legacy', 't-move', 't-own']);
    });

    it('a recused unit lead and a party, each holding hr:recruiter, read nothing of the move', async () => {
        // U.worker's own move is a case they are free of: theirs to read, as any caseworker's.
        expect(await ids(U.lead)).toEqual(['t-legacy', 't-own']);
        expect(await ids(U.complainant)).toEqual(['t-legacy', 't-own']);
    });

    it('a Client by role id holding hr:recruiter reads no one else\'s transfer, the no-case request included', async () => {
        expect(await ids(U.client, ['hr:recruiter'])).toEqual([]);
    });

    it('the transfer\'s own member reads it as theirs: no staff note, no member embed', async () => {
        const { hr } = await getHRState(ORG, { id: U.subject, permissions: HELD[U.subject] });
        const mine = (hr.transfers ?? []).find((t) => t.id === 't-move');
        expect(mine?.userId).toBe(U.subject);
        expect(mine?.adminNotes).toBeUndefined();
        expect(JSON.stringify(hr.transfers)).toContain(NOTE); // the no-case request is still a caseworker's to read
        const own = (await getHRState(ORG, { id: U.worker, permissions: HELD[U.worker] })).hr.transfers?.find((t) => t.id === 't-own');
        expect(own?.adminNotes).toBeUndefined();
    });

    it('a case read that fails leaves transfers off the answer, never an empty list; the configuration still answers', async () => {
        W.db.fail = (call) => (call.table === 'hr_transfer_requests' ? { code: '57014', message: 'timeout' } : null);
        const { hr } = await getHRState(ORG, { id: U.worker, permissions: HELD[U.worker] });
        expect('transfers' in hr).toBe(false);
        expect(Array.isArray(hr.templates) && Array.isArray(hr.positions)).toBe(true);
    });
});

describe('hr_transfer_detail answers as the slice does', () => {
    it('the recused lead, the party and a Client get null; the caseworker gets the row; the member gets it without the note', async () => {
        for (const [who, perms] of [[U.lead, HELD[U.lead]], [U.complainant, HELD[U.complainant]], [U.client, ['hr:recruiter']]] as const) {
            expect(await getTransferRequestDetail(ORG, 't-move', { id: who, permissions: perms }), `reader ${who}`).toBeNull();
        }
        expect((await getTransferRequestDetail(ORG, 't-move', { id: U.worker, permissions: HELD[U.worker] }))?.adminNotes).toBe(NOTE);
        const mine = await getTransferRequestDetail(ORG, 't-move', { id: U.subject, permissions: HELD[U.subject] });
        expect(mine?.userId).toBe(U.subject);
        expect(mine?.adminNotes).toBeUndefined();
    });
});

// The reader's own applications read failing leaves `applicants` and the interviews that hang off them off the
// answer, for a member and for a case-file holder, never an empty list.
describe('the reader\'s own applications: a failed read is off the answer, never empty', () => {
    const ownRead = (call: { table: string; preds: Array<{ col: string }> }) =>
        call.table === 'hr_applications' && call.preds.some((p) => p.col === 'linked_user_id');

    it('a member without a case-file permission and a holder alike: no applicants, no interviews; the rest answers', async () => {
        W.db.fail = (call) => (ownRead(call) ? { code: '57014', message: 'timeout' } : null);
        for (const who of [{ id: U.other, permissions: ['hr:view'] }, { id: U.worker, permissions: HELD[U.worker] }]) {
            const { hr } = await getHRState(ORG, who);
            expect('applicants' in hr, `reader ${who.id}`).toBe(false);
            expect('interviews' in hr, `reader ${who.id}`).toBe(false);
            expect(Array.isArray(hr.templates) && Array.isArray(hr.transfers)).toBe(true);
        }
    });

    it('the interviews read alone failing: applicants answer, interviews are off', async () => {
        W.db.tables.hr_applications.push({
            ...transferCase(uuid(803), U.other), kind: 'application', subject_user_id: null, linked_user_id: U.other, referral_source: null,
        });
        W.db.tables.hr_interviews = [];
        W.db.fail = (call) => (call.table === 'hr_interviews' ? { code: '57014', message: 'timeout' } : null);
        const { hr } = await getHRState(ORG, { id: U.other, permissions: ['hr:view'] });
        expect((hr.applicants ?? []).map((a) => a.id)).toEqual([uuid(803)]);
        expect('interviews' in hr).toBe(false);
    });

    it('read: both keys present, an honest empty for a member with none', async () => {
        const { hr } = await getHRState(ORG, { id: U.other, permissions: ['hr:view'] });
        expect(hr.applicants).toEqual([]);
        expect(hr.interviews).toEqual([]);
    });
});
