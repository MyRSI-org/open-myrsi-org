// The case a hearing and not paused, the signer on its live bench by a live judging seat, the draft at the version, the
// signature kept as it is, the signs on the version counted by the same rule, a Court one and a Tribunal two, else nothing
// stays; then entered, the planned rows due or owed, the case decided). Each test file wires.
//
//   vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
//   vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
//   vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
//   vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
//   vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
//   vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
//   vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
//   vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

import { randomUUID } from 'node:crypto';
import { makeGovDb, type GovDb, type Row } from './govClockDb';
import { ORG, NOW, DAY, M, iso, justiceSeed, seat, installOpenCase, respondentFor, OFFICE, HR_CASE, HR_FINDING, CONDUCT, ORDER } from './justiceDb';
import { makeInbox, type Inbox } from './justiceInbox';

export { ORG, NOW, DAY, M, iso, OFFICE, HR_CASE, HR_FINDING, CONDUCT, ORDER };

export const ACCOUNT = { live: 501, archived: 503 } as const;
export const RANK = { private: 601 } as const;
export const UNIT = { accused: 2, other: 3 } as const;
/** The accused's own seats: a title-only one and one with a power. */
export const ACCUSED_SEAT = { title: 310, power: 410 } as const;
export const ELECTION = 77;

export const J = {
    db: null as unknown as GovDb,
    inbox: null as unknown as Inbox,
    /** Every notify() input (permission audiences included), and every resolve. */
    notices: [] as Row[],
    resolves: [] as Row[],
    /** hrCases has its own tests). */
    closes: [] as Array<{ hrCaseId: string; judgmentId: string; finding: string }>,
    unseats: [] as number[],
    transfers: [] as Row[],
    /** Switch Finances off inside the entry (between it and the carry-out). */
    financesOffAtEntry: false,
    /** Anything else that changes between the entry and the carry-out. */
    atEntry: null as null | (() => void),
};

const UUID_TABLES = new Set(['sanction_actions', 'member_suspensions', 'treasury_ledger_entries', 'government_judgments', 'government_judgment_signatures', 'government_case_statements']);
const withId = (r: Row): Row => (r.id === undefined ? { id: randomUUID(), ...r } : r);

export function resetJudgmentWorld(): void {
    const seed = justiceSeed();
    J.db = makeGovDb({
        ...seed,
        units: [
            { id: UNIT.accused, organization_id: ORG, parent_unit_id: null, leader_id: null },
            { id: UNIT.other, organization_id: ORG, parent_unit_id: null, leader_id: null },
        ],
        government_position_holders: [
            ...seed.government_position_holders,
            seat(ACCUSED_SEAT.title, OFFICE.title, M.accused),
            seat(ACCUSED_SEAT.power, OFFICE.ministry, M.accused),
        ],
        government_elections: [{ id: ELECTION, organization_id: ORG, status: 'Counted', polls_closed_at: iso(NOW - DAY), created_by_id: M.author, certified_by_id: null }],
        government_election_candidates: [
            { id: 1, organization_id: ORG, election_id: ELECTION, user_id: M.senator, withdrawn_at: null },
            { id: 2, organization_id: ORG, election_id: ELECTION, user_id: M.titled, withdrawn_at: iso(NOW - 3 * DAY) },
        ],
        organizations: [{ id: ORG, features: { finances: { enabled: true }, quartermaster: { enabled: true }, marketplace: { enabled: true } } }],
        treasury_accounts: [
            { id: ACCOUNT.live, organization_id: ORG, is_active: true, name: 'Treasury' },
            { id: ACCOUNT.archived, organization_id: ORG, is_active: false, name: 'Old chest' },
        ],
        ranks: [{ id: RANK.private, organization_id: ORG, name: 'Private' }],
        sanction_actions: [], member_suspensions: [], treasury_ledger_entries: [], government_judgments: [],
        government_judgment_signatures: [], government_case_statements: [], member_record_events: [],
    });
    J.inbox = makeInbox();
    J.notices = [];
    J.resolves = [];
    J.closes = [];
    J.unseats = [];
    J.transfers = [];
    J.financesOffAtEntry = false;
    J.atEntry = null;
    // 029's gov_open_case (an appeal opens through it) and gov_enter_judgment.
    installOpenCase(J.db);
    const openCase = J.db.rpc;
    J.db.rpc = async (fn: string, args: Row) => (fn === 'gov_enter_judgment' ? enterJudgmentModel(args) : openCase(fn, args));
    // 010's source index: one LIVE line per (source, source id, direction); a second insert is refused 23505.
    J.db.fail = (call) => {
        if (call.table !== 'treasury_ledger_entries' || call.verb !== 'insert') return null;
        const live = (r: Row) => ['pending', 'receivable', 'confirmed', 'collected'].includes(String(r.status));
        const sign = (r: Row) => Math.sign(Number(r.amount));
        return (call.rows ?? []).some((n) => J.db.tables.treasury_ledger_entries.some((r) => live(r) && r.source === n.source && r.source_id === n.source_id && sign(r) === sign(n)))
            ? { code: '23505', message: 'duplicate key value violates unique constraint "treasury_ledger_entries_source_line"' } : null;
    };
}

// ── A seeded case (the referral has its own tests) ───────────────────────────────

export interface SeedCase {
    mode?: 'court' | 'tribunal';
    kind?: 'contested_conduct' | 'member_dispute' | 'order_or_election' | 'office_removal';
    basis?: 'hr' | 'subject' | 'party' | 'seat';
    bench?: number[];
    accusedId?: number | null;
    otherPartyId?: number | null;
    referredById?: number;
    putterId?: number | null;
    orderId?: string | null;
    electionId?: number | null;
    holderId?: number | null;
    hrCaseId?: string | null;
    conductRecordId?: number | null;
    /** Where the hearing stands; default: the judgment is due (past the last turn, or the Court's bench turn). */
    turn?: number;
}

let refSeq = 0;
/** A case being heard, its first draw and its bench (each judge by their seat 101..105 in the judging office). */
export function seedCase(o: SeedCase = {}): string {
    const mode = o.mode ?? 'court';
    const kind = o.kind ?? 'member_dispute';
    const basis = o.basis ?? 'party';
    const bench = o.bench ?? (mode === 'court' ? [M.j1] : [M.j1, M.j2, M.j3]);
    const caseId = randomUUID();
    const drawId = randomUUID();
    // A Court's member dispute: case, answer, reply, the bench's questions; a Tribunal's: case, answer (done at 3).
    const dueTurn = mode === 'court' ? (kind === 'order_or_election' ? 4 : 4) : 3;
    J.db.tables.government_cases.push({
        id: caseId, organization_id: ORG, ref_year: 2026, ref_seq: ++refSeq, kind, mode, state: 'hearing', basis,
        referred_by_id: o.referredById ?? M.filer, putter_id: o.putterId === undefined ? (o.referredById ?? M.filer) : o.putterId,
        accused_id: o.accusedId === undefined ? (kind === 'order_or_election' ? null : M.accused) : o.accusedId,
        other_party_id: o.otherPartyId === undefined ? (kind === 'member_dispute' ? M.filer : null) : o.otherPartyId,
        order_id: o.orderId ?? null, election_id: o.electionId ?? null, respondent_id: respondentFor(J.db, ORG, { basis, orderId: o.orderId, electionId: o.electionId }),
        holder_id: o.holderId ?? null, hr_case_id: o.hrCaseId ?? null, conduct_record_id: o.conductRecordId ?? null, appeal_of_judgment_id: null, subject_key: `member:${caseId}`, allegation: 'Took the cargo.',
        in_game: true, hearing_closed: false, advocate_id: null, advocate_state: null, advocate_answers: false, called_id: null,
        turn: o.turn ?? dueTurn, turn_due_at: null, turn_flagged_at: null, answer_due_at: null, opened_at: iso(NOW - 5 * DAY),
        lapse_due_at: iso(NOW + 25 * DAY), paused_at: null, ended_at: null, end_reason: null, end_note: null,
    });
    J.db.tables.government_case_draws.push({ id: drawId, organization_id: ORG, case_id: caseId, draw_no: 1, reason: 'opening', eligible: [...bench], drawn: [...bench], recused_count: 0 });
    for (const m of bench) {
        J.db.tables.government_case_bench.push({
            id: randomUUID(), organization_id: ORG, case_id: caseId, member_id: m, position_id: OFFICE.judging, holder_id: 101 + (m - M.j1),
            draw_id: drawId, left_at: null, left_reason: null,
        });
    }
    return caseId;
}

// ── 029's gov_enter_judgment, modelled ───────────────────────────────────────────

const raise = (message: string) => ({ data: null, error: { code: 'P0001', message } });

function liveJudgeSeat(org: string, caseId: string, memberId: number, nowMs: number): string | null {
    const t = J.db.tables;
    const b = t.government_case_bench.find((r) => r.organization_id === org && r.case_id === caseId && r.member_id === memberId && r.left_at == null);
    if (!b) return null;
    const h = t.government_position_holders.find((r) => r.id === b.holder_id && r.organization_id === org && r.user_id === memberId && r.ended_at == null
        && (r.term_ends_at == null || Date.parse(String(r.term_ends_at)) > nowMs));
    const p = h && t.government_positions.find((r) => r.id === h.position_id && r.organization_id === org && r.can_judge === true && r.archived_at == null);
    const u = t.users.find((r) => r.id === memberId && r.organization_id === org && r.deleted_at == null);
    return p && u ? String(p.name) : null;
}

async function enterJudgmentModel(a: Row): Promise<{ data: unknown; error: { code: string; message: string } | null }> {
    const t = J.db.tables;
    const org = a.p_org as string;
    const nowMs = Date.parse(String(a.p_now ?? new Date().toISOString()));
    const c = t.government_cases.find((r) => r.organization_id === org && r.id === a.p_case);
    if (!c || c.state !== 'hearing') return raise('case_not_hearing');
    if (c.paused_at != null) return raise('paused');
    const label = liveJudgeSeat(org, c.id as string, a.p_signer as number, nowMs);
    if (label === null) return raise('not_bench');
    const j = t.government_judgments.find((r) => r.organization_id === org && r.case_id === c.id);
    if (!j || j.state !== 'draft' || j.version !== a.p_version) return raise('draft_moved');
    if ((c.basis === 'appeal') !== (j.appeal_outcome != null)) return { data: null, error: { code: '22023', message: 'appeal outcome' } };
    const sigs = t.government_judgment_signatures;
    let inserted: Row | null = null;
    if (!sigs.some((s) => s.judgment_id === j.id && s.member_id === a.p_signer && s.version === a.p_version)) {
        inserted = { id: randomUUID(), organization_id: org, judgment_id: j.id, member_id: a.p_signer, version: a.p_version, kind: 'sign', dissent: null, office_label: label, signed_at: iso(nowMs) };
        sigs.push(inserted);
    }
    const signs = new Set(sigs.filter((s) => s.judgment_id === j.id && s.version === a.p_version && s.kind === 'sign'
        && liveJudgeSeat(org, c.id as string, s.member_id as number, nowMs) !== null).map((s) => s.member_id)).size;
    if (signs < (c.mode === 'court' ? 1 : 2)) {
        // The transaction rolls back: nothing stays.
        if (inserted) t.government_judgment_signatures = sigs.filter((s) => s !== inserted);
        return raise('signatures_short');
    }
    Object.assign(j, { state: 'entered', entered_at: iso(nowMs), appeal_due_at: c.basis === 'appeal' ? null : iso(nowMs + 14 * DAY) });
    for (const r of t.sanction_actions) {
        if (r.organization_id === org && r.source === 'judgment' && r.judgment_id === j.id && r.state === 'planned') r.state = r.mode === 'does' ? 'due' : 'owed';
    }
    c.state = 'decided';
    // An appeal that replaces names itself on the first judgment (never deleting it).
    if (j.appeal_outcome === 'replaced') {
        const first = t.government_judgments.find((r) => r.organization_id === org && r.id === c.appeal_of_judgment_id && r.replaced_by_judgment_id == null);
        if (first) first.replaced_by_judgment_id = j.id;
    }
    if (J.financesOffAtEntry) (t.organizations.find((o) => o.id === org) as Row).features = { finances: { enabled: false }, quartermaster: { enabled: true }, marketplace: { enabled: true } };
    J.atEntry?.();
    return { data: { judgmentId: j.id, enteredAt: iso(nowMs), appealDueAt: j.appeal_due_at, due: 0, owed: 0 }, error: null };
}

// ── The mocks ────────────────────────────────────────────────────────────────────

export function mockCommon(actual: Record<string, unknown>) {
    return {
        ...actual,
        supabase: {
            from: (t: string) => {
                const q = J.db.client.from(t) as { insert: (r: Row | Row[]) => unknown };
                if (UUID_TABLES.has(t)) {
                    const insert = q.insert;
                    q.insert = (r: Row | Row[]) => insert(Array.isArray(r) ? r.map(withId) : withId(r));
                }
                return q;
            },
            rpc: (fn: string, args: Row) => J.db.client.rpc(fn, args),
        },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' } }),
        isGovernmentEnabled: async () => true,
        moduleSwitchOf: async (org: string, key: string) => {
            const f = (J.db.tables.organizations.find((o) => o.id === org)?.features ?? {}) as Record<string, { enabled?: boolean } | undefined>;
            return f[key]?.enabled === true;
        },
    };
}

export function mockNotifications() {
    return {
        notify: async (i: Row) => {
            J.notices.push(i);
            return J.inbox.notify(i as never);
        },
        resolveNotifications: async (i: Row) => {
            J.resolves.push(i);
            return J.inbox.resolve(i as never);
        },
    };
}

export function mockHolders() {
    return {
        usersHoldingPermission: async () => ({ ids: [], saturated: false }),
        userHoldsPermission: async () => false,
    };
}

export function mockAbsences(actual: Record<string, unknown>) {
    return { ...actual, readAwayUntil: async () => new Map<number, string>() };
}

export function mockHrCases(actual: Record<string, unknown>) {
    return {
        ...actual,
        sendToCourt: async () => undefined,
        returnFromCourt: async () => undefined,
        closeByJudgment: async (_org: string, hrCaseId: string, judgmentId: string, finding: string) => { J.closes.push({ hrCaseId, judgmentId, finding }); },
    };
}

export function mockStructure(actual: Record<string, unknown>) {
    return {
        ...actual,
        removePositionHolder: async (holderId: number, reason: string, organizationId: string) => {
            J.unseats.push(holderId);
            const h = J.db.tables.government_position_holders.find((r) => r.id === holderId && r.organization_id === organizationId && r.ended_at == null);
            if (h) Object.assign(h, { ended_at: new Date().toISOString(), end_reason: reason });
        },
    };
}

export function mockTransfers(actual: Record<string, unknown>) {
    return {
        ...actual,
        openTransferCase: async (_org: string, input: Row) => {
            J.transfers.push(input);
            return { caseId: randomUUID() };
        },
    };
}

export function mockAudit(actual: Record<string, unknown>) {
    return { ...actual, securityAudit: () => undefined };
}

// ── Helpers ──────────────────────────────────────────────────────────────────────

export const judge = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
export const rowsOf = (table: string, where: Row = {}): Row[] =>
    (J.db.tables[table] ?? []).filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
export const tracker = (where: Row = {}) => rowsOf('sanction_actions', where);
export const caseRow = (id: string) => rowsOf('government_cases', { id })[0];
export const judgmentOf = (caseId: string) => rowsOf('government_judgments', { case_id: caseId })[0];
export const liveBench = (caseId: string) => rowsOf('government_case_bench', { case_id: caseId }).filter((r) => r.left_at == null).map((r) => r.member_id);
export const BODY = 'The member took the cargo and ran. Proven on the statements heard.';

export async function refusal(p: Promise<unknown>): Promise<{ message: string; httpStatus?: number; clientCode?: string }> {
    try {
        await p;
    } catch (e) {
        return e as { message: string; httpStatus?: number; clientCode?: string };
    }
    throw new Error('expected a refusal');
}
