import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { makeGovDb, rowsWhere } from './fixtures/govClockDb';
import {
    ORG, NOW, DAY, iso, M, HR_CASE, HR_FINDING, ORDER, DRAFT_ORDER, ALLY_ORDER, CONDUCT, REMOVAL_SEAT, justiceSeed, installOpenCase,
    firstPick, type OpenCaseLog,
} from './fixtures/justiceDb';

// =============================================================================
// The referral's four bases, decided in the db layer every time
// =============================================================================
// gov:refer_case sits on user:manage:self, so THIS module is the decision: a People Ops officer from an open conduct case
// they may act on (hr); the subject disputing their own upheld finding within 14 days (subject); one party to a member
// dispute (party); a live seat WITH A POWER, never a title-only seat, for an order or election challenge and, while the
// court hears it, removal from office (seat). Every person a case names is in the org, never on the system Client ROLE
// ID, never departed; an ally's id is a SecurityDenial. Each refusal writes nothing.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    govOn: true,
    roles: { client: { id: 1, name: 'Client' } } as Record<string, unknown>,
    casework: new Set<number>(),
    sendToCourt: null as unknown as Mock<(...args: unknown[]) => Promise<void>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => h.roles,
        isGovernmentEnabled: async () => h.govOn,
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: (...args: unknown[]) => h.sendToCourt(...args),
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map<number, string>(),
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number) => h.casework.has(userId),
}));

const { referCase, previewCase } = await import('../lib/db/government/justice/refer');
const { SecurityDenial } = await import('../lib/errors');

let rpc: OpenCaseLog;
beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    rpc = installOpenCase(h.db);
    h.govOn = true;
    h.roles = { client: { id: 1, name: 'Client' } };
    h.casework = new Set([M.decider]);
    h.sendToCourt = vi.fn(async () => undefined);
});

const OFFICER = { id: M.officer, permissions: ['gov:view', 'hr:recruiter'] };
const member = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
const refer = (actor: { id: number; permissions: string[] }, input: Record<string, unknown>) =>
    referCase(ORG, actor, { inGame: true, allegation: 'Took the cargo and ran.', ...input }, { rng: firstPick, now: new Date(NOW) })
        .then((r) => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e: e as Error & { clientCode?: string; httpStatus?: number; auditEvent?: string } }));
const cases = () => h.db.tables.government_cases;
const nothingWritten = () => {
    expect(cases()).toEqual([]);
    expect(h.db.tables.government_case_bench).toEqual([]);
    expect(rpc.calls).toEqual([]);
    expect(h.sendToCourt).not.toHaveBeenCalled();
};
const refused = (out: Awaited<ReturnType<typeof refer>>, code: string, status: number) => {
    expect(out.ok, 'expected a refusal').toBe(false);
    if (out.ok) return;
    expect(out.e.clientCode).toBe(code);
    expect(out.e.httpStatus).toBe(status);
};

describe('hr: a People Ops officer, from an open conduct case they may act on', () => {
    it('opens contested conduct on the case\'s subject, and sendToCourt moves the People Ops case', async () => {
        const out = await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE });
        expect(out.ok).toBe(true);
        const [row] = cases();
        expect(row).toMatchObject({ basis: 'hr', kind: 'contested_conduct', accused_id: M.accused, hr_case_id: HR_CASE, referred_by_id: M.officer, putter_id: M.officer, subject_key: `member:${M.accused}`, hearing_closed: false });
        expect(h.sendToCourt).toHaveBeenCalledTimes(1);
        expect(h.sendToCourt).toHaveBeenCalledWith(ORG, HR_CASE, row.id, M.officer);
        if (out.ok) expect(out.r).toMatchObject({ caseId: row.id, ref: '2026-01', mode: 'tribunal', benchSize: 3 });
    });

    it('a Restricted case its owner refers opens closed', async () => {
        h.db.tables.hr_applications[0].sensitivity = 'restricted';
        expect((await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE })).ok).toBe(true);
        expect(cases()[0].hearing_closed).toBe(true);
    });

    it('without the casework permission: NOT_A_REFERRER, nothing written', async () => {
        refused(await refer(member(M.officer), { basis: 'hr', hrCaseId: HR_CASE }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('a caseworker the case is Restricted from (row access only) cannot refer it', async () => {
        h.db.tables.hr_applications[0].sensitivity = 'restricted';
        refused(await refer({ id: M.officer2, permissions: ['gov:view', 'hr:recruiter'] }, { basis: 'hr', hrCaseId: HR_CASE }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('a recused officer (they lead the subject\'s unit) cannot refer it', async () => {
        h.db.tables.units[0].leader_id = M.officer;
        // Recused, they read it withheld: by its raw id, the ONE answer a missing case gives (never a 403 that confirms it).
        refused(await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE }), 'TARGET_GONE', 404);
        refused(await refer(OFFICER, { basis: 'hr', hrCaseId: '0000aaaa-0000-4000-8000-00000000ffff' }), 'TARGET_GONE', 404);
        nothingWritten();
    });

    it('a case already with the court is the open case; a decided one cannot go', async () => {
        h.db.tables.hr_applications[0].ladder_stage = 'with_court';
        refused(await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE }), 'CASE_OPEN', 409);
        h.db.tables.hr_applications[0].ladder_stage = 'finding';
        h.db.tables.hr_applications[0].outcome = 'upheld';
        refused(await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('a People Ops refusal after the open takes the case back out: nothing is left half-referred', async () => {
        h.sendToCourt = vi.fn(async () => { throw Object.assign(new Error('That case changed. Read it again.'), { clientCode: 'CASE_CHANGED' }); });
        const out = await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE });
        expect(out.ok).toBe(false);
        expect(cases()).toEqual([]);
        expect(h.db.tables.government_case_draws).toEqual([]);
        expect(h.db.tables.government_case_bench).toEqual([]);
    });
});

describe('subject: the member disputes their own upheld finding within 14 days', () => {
    const ACCUSED = member(M.accused);
    it('opens contested conduct: the finding as written, put by its decider while they hold casework', async () => {
        expect((await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT, allegation: 'ignored' })).ok).toBe(true);
        expect(cases()[0]).toMatchObject({
            basis: 'subject', kind: 'contested_conduct', accused_id: M.accused, conduct_record_id: CONDUCT, hr_case_id: HR_FINDING,
            putter_id: M.decider, allegation: 'Griefing at the outpost.',
        });
        expect(h.sendToCourt).not.toHaveBeenCalled();
    });

    it('a decider who no longer holds casework does not put it', async () => {
        h.casework = new Set();
        expect((await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT })).ok).toBe(true);
        expect(cases()[0].putter_id).toBeNull();
    });

    it('the Dispute window: day 14 opens, day 15 is DISPUTE_CLOSED', async () => {
        h.db.tables.hr_applications[1].decided_at = iso(NOW - 15 * DAY);
        refused(await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT }), 'DISPUTE_CLOSED', 409);
        nothingWritten();
        h.db.tables.hr_applications[1].decided_at = iso(NOW - 14 * DAY);
        expect((await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT })).ok).toBe(true);
    });

    // The member's record says when its Dispute window shuts, from the server's own decided_at.
    it('the preview says when the Dispute window shuts; no other basis has one', async () => {
        h.db.tables.hr_applications[1].decided_at = iso(NOW - 3 * DAY);
        const p = await previewCase(ORG, ACCUSED, { basis: 'subject', conductRecordId: CONDUCT }, new Date(NOW));
        expect(p.disputeClosesAt).toBe(new Date(NOW + 11 * DAY).toISOString());
        const party = await previewCase(ORG, member(M.filer), { basis: 'party', targetUserId: M.accused }, new Date(NOW));
        expect(party.disputeClosesAt).toBeNull();
        nothingWritten();
    });

    it('another member\'s finding is not theirs to dispute', async () => {
        refused(await refer(member(M.filer), { basis: 'subject', conductRecordId: CONDUCT }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('from the case file: the People Ops case names the member\'s own standing entry; anyone else\'s, or a withdrawn one, is nothing', async () => {
        refused(await refer(member(M.filer), { basis: 'subject', hrCaseId: HR_FINDING }), 'NOT_A_REFERRER', 403);
        h.db.tables.conduct_records[0].withdrawn_at = iso(NOW - DAY);
        refused(await refer(ACCUSED, { basis: 'subject', hrCaseId: HR_FINDING }), 'NOT_A_REFERRER', 403);
        nothingWritten();
        h.db.tables.conduct_records[0].withdrawn_at = null;
        expect((await refer(ACCUSED, { basis: 'subject', hrCaseId: HR_FINDING })).ok).toBe(true);
        expect(cases()[0]).toMatchObject({ basis: 'subject', accused_id: M.accused, conduct_record_id: CONDUCT, hr_case_id: HR_FINDING, allegation: 'Griefing at the outpost.' });
    });

    it('a finding already disputed and heard is ALREADY_DISPUTED; a withdrawn dispute may be brought again', async () => {
        h.db.tables.government_cases.push({ id: 'c-old', organization_id: ORG, basis: 'subject', conduct_record_id: CONDUCT, state: 'concluded', subject_key: `member:${M.accused}` });
        refused(await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT }), 'ALREADY_DISPUTED', 409);
        h.db.tables.government_cases[0].state = 'withdrawn';
        expect((await refer(ACCUSED, { basis: 'subject', conductRecordId: CONDUCT })).ok).toBe(true);
    });
});

describe('party: one of the two parties to a member dispute', () => {
    it('opens a member dispute: the other member accused, the filer the other party', async () => {
        expect((await refer(member(M.filer), { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(cases()[0]).toMatchObject({ basis: 'party', kind: 'member_dispute', accused_id: M.accused, other_party_id: M.filer, putter_id: M.filer });
    });

    it('a Client, by the system Client ROLE ID, can never be named', async () => {
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.client }), 'CANT_BE_NAMED', 400);
        nothingWritten();
    });

    it('a departed member can never be named; nor can the filer themselves', async () => {
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.departed }), 'CANT_BE_NAMED', 400);
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.filer }), 'CANT_BE_NAMED', 400);
        nothingWritten();
    });

    it('an ally\'s id is a SecurityDenial, audited as cross-org, and nothing is written', async () => {
        const out = await refer(member(M.filer), { basis: 'party', targetUserId: M.ally });
        expect(out.ok).toBe(false);
        if (!out.ok) {
            expect(out.e).toBeInstanceOf(SecurityDenial);
            expect(out.e.auditEvent).toBe('authz.cross_org.denied');
        }
        nothingWritten();
    });

    it('a Client role that cannot be placed refuses (503), never names', async () => {
        h.roles = {};
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.accused }), 'JUSTICE_UNREAD', 503);
        nothingWritten();
    });
});

describe('seat: a live seat with a power, never a title-only seat', () => {
    it('a voting seat challenges an order: order_or_election on the order', async () => {
        expect((await refer(member(M.senator), { basis: 'seat', orderId: ORDER })).ok).toBe(true);
        expect(cases()[0]).toMatchObject({ basis: 'seat', kind: 'order_or_election', order_id: ORDER, accused_id: null, subject_key: `order:${ORDER}` });
    });

    it('a title-only seat refers nothing; nor does a member with no seat', async () => {
        refused(await refer(member(M.titled), { basis: 'seat', orderId: ORDER }), 'NOT_A_REFERRER', 403);
        refused(await refer(member(M.filer, ['gov:view', 'gov:admin', 'gov:manage']), { basis: 'seat', orderId: ORDER }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('a seat that ended, or in an abolished office, is no seat', async () => {
        h.db.tables.government_position_holders.find((s) => s.id === 201)!.ended_at = iso(NOW - DAY);
        refused(await refer(member(M.senator), { basis: 'seat', orderId: ORDER }), 'NOT_A_REFERRER', 403);
        h.db.tables.government_position_holders.find((s) => s.id === 201)!.ended_at = null;
        h.db.tables.government_positions.find((p) => p.id === 2)!.archived_at = iso(NOW - DAY);
        refused(await refer(member(M.senator), { basis: 'seat', orderId: ORDER }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });

    it('a draft order is not there to challenge; an ally\'s order is a cross-org denial', async () => {
        refused(await refer(member(M.senator), { basis: 'seat', orderId: DRAFT_ORDER }), 'TARGET_GONE', 404);
        const out = await refer(member(M.senator), { basis: 'seat', orderId: ALLY_ORDER });
        refused(out, 'TARGET_GONE', 404);
        if (!out.ok) expect(out.e.auditEvent).toBe('authz.cross_org.denied');
        nothingWritten();
    });

    it('removal from office only while the court hears removal', async () => {
        refused(await refer(member(M.senator), { basis: 'seat', holderId: REMOVAL_SEAT }), 'NOT_A_REFERRER', 403);
        nothingWritten();
        h.db.tables.government_configs[0].justice_hears_removal = true;
        expect((await refer(member(M.senator), { basis: 'seat', holderId: REMOVAL_SEAT })).ok).toBe(true);
        expect(cases()[0]).toMatchObject({ kind: 'office_removal', holder_id: REMOVAL_SEAT, accused_id: M.filer, subject_key: `seat:${REMOVAL_SEAT}` });
    });

    it('the kinds each basis may bring (the preview): a removal only while the court hears it', async () => {
        const off = await previewCase(ORG, member(M.senator), { basis: 'seat', orderId: ORDER }, new Date(NOW));
        expect(off.kinds).toEqual(['order_or_election']);
        h.db.tables.government_configs[0].justice_hears_removal = true;
        const on = await previewCase(ORG, member(M.senator), { basis: 'seat', orderId: ORDER }, new Date(NOW));
        expect(on.kinds).toEqual(['order_or_election', 'office_removal']);
        const party = await previewCase(ORG, member(M.filer), { basis: 'party', targetUserId: M.accused }, new Date(NOW));
        expect(party).toMatchObject({ kind: 'member_dispute', kinds: ['member_dispute'], benchSize: 3, eligibleCount: 5, refusal: null,
            forecast: '5 judges can sit; a bench of 3 will be drawn at random.' });
        nothingWritten();
    });

    it('a kind the target does not make is refused', async () => {
        refused(await refer(member(M.senator), { basis: 'seat', orderId: ORDER, kind: 'office_removal' }), 'NOT_A_REFERRER', 403);
        nothingWritten();
    });
});

describe('the mode and the switch, read before anything is drawn', () => {
    it('Justice off refuses every basis', async () => {
        h.db.tables.government_configs[0].justice_mode = 'off';
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.accused }), 'JUSTICE_OFF', 409);
        nothingWritten();
    });

    it('an org with no government row reads Off', async () => {
        h.db.tables.government_configs = [];
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.accused }), 'JUSTICE_OFF', 409);
        nothingWritten();
    });

    it('a paused Justice (Government off) refuses', async () => {
        h.govOn = false;
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.accused }), 'JUSTICE_PAUSED', 409);
        nothingWritten();
    });

    it('a mode that cannot be read is a 503 in words, never a guess', async () => {
        h.db.fail = (call) => (call.table === 'government_configs' ? { code: '08006', message: 'connection lost' } : null);
        const out = await refer(member(M.filer), { basis: 'party', targetUserId: M.accused });
        refused(out, 'JUSTICE_UNREAD', 503);
        if (!out.ok) expect(out.e.message).toBe("Couldn't check whether Justice is on.");
        nothingWritten();
    });

    it('the attestation: not in the game is NOT_IN_GAME', async () => {
        refused(await refer(member(M.filer), { basis: 'party', targetUserId: M.accused, inGame: false }), 'NOT_IN_GAME', 400);
        nothingWritten();
    });

    it('an unknown basis is NOT_A_REFERRER', async () => {
        refused(await refer(member(M.filer), { basis: 'appeal', targetUserId: M.accused }), 'NOT_A_REFERRER', 403);
        nothingWritten();
        expect(rowsWhere(h.db, 'government_cases', {})).toEqual([]);
    });
});
