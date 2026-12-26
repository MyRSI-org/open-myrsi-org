// One hearing per subject, each drawn seat re-read, never a party on the bench, a Tribunal three and a Court one).
// Rows, not call logs, are what the tests read.

import type { GovDb, Row } from './govClockDb';

export const ORG = 'org-1';
export const ALLY_ORG = 'org-2';
export const NOW = Date.parse('2026-10-17T12:00:00.000Z');
export const DAY = 86_400_000;
export const iso = (ms: number) => new Date(ms).toISOString();

export const CLIENT_ROLE = 1;
export const MEMBER_ROLE = 2;

/** Members. Judges sit in office 1 (seats 101 to 105). */
export const M = {
    officer: 10, officer2: 11, accused: 20, complainant: 21, filer: 22, client: 23, departed: 24,
    senator: 30, titled: 31, author: 32, decider: 40,
    j1: 51, j2: 52, j3: 53, j4: 54, j5: 55,
    ally: 900,
} as const;
export const JUDGES: number[] = [M.j1, M.j2, M.j3, M.j4, M.j5];

export const OFFICE = { judging: 1, senate: 2, title: 3, ministry: 4, abolished: 5 } as const;
export const HR_CASE = '11111111-1111-4111-8111-111111111111';
export const HR_FINDING = '22222222-2222-4222-8222-222222222222';
export const ORDER = '33333333-3333-4333-8333-333333333333';
export const DRAFT_ORDER = '44444444-4444-4444-8444-444444444444';
export const ALLY_ORDER = '55555555-5555-4555-8555-555555555555';
export const CONDUCT = 7;
export const REMOVAL_SEAT = 302;

const user = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, role_id: MEMBER_ROLE, deleted_at: null, departed_at: null, unit_id: null, ...over,
});
const office = (id: number, over: Row): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, fill_method: 'Appointed', max_holders: 5, archived_at: null, branch_id: 1,
    permissions_granted: [], can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false,
    can_call_elections: false, can_issue_orders: false, can_judge: false, term_length_days: null, ...over,
});
export const seat = (id: number, positionId: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(NOW - 30 * DAY), ended_at: null,
    term_ends_at: null, ...over,
});

export function justiceSeed(): Record<string, Row[]> {
    return {
        users: [
            ...Object.values(M).filter((id) => id !== M.ally).map((id) => user(id)),
            user(M.ally, { organization_id: ALLY_ORG }),
        ].map((u) => (u.id === M.client ? { ...u, role_id: CLIENT_ROLE } : u.id === M.departed ? { ...u, departed_at: iso(NOW - DAY) } : u))
            .map((u) => (u.id === M.accused ? { ...u, unit_id: 2 } : u)),
        units: [{ id: 2, organization_id: ORG, parent_unit_id: null, leader_id: null }],
        government_configs: [{ id: 1, organization_id: ORG, justice_mode: 'tribunal', justice_hears_removal: false }],
        government_branches: [{ id: 1, organization_id: ORG, name: 'Council', branch_type: 'Executive', archived_at: null, sort_order: 10 }],
        government_positions: [
            office(OFFICE.judging, { name: 'Tribunal member', can_judge: true }),
            office(OFFICE.senate, { name: 'Senate', can_vote_legislation: true }),
            office(OFFICE.title, { name: 'Herald' }),
            office(OFFICE.ministry, { name: 'Ministry', can_issue_orders: true }),
            office(OFFICE.abolished, { name: 'Old court', can_judge: true, archived_at: iso(NOW - DAY) }),
        ],
        government_position_holders: [
            ...JUDGES.map((id, i) => seat(101 + i, OFFICE.judging, id)),
            seat(201, OFFICE.senate, M.senator),
            seat(301, OFFICE.title, M.titled),
            seat(REMOVAL_SEAT, OFFICE.title, M.filer),
            seat(401, OFFICE.ministry, M.author),
        ],
        government_orders: [
            { id: ORDER, organization_id: ORG, status: 'active', issuer_user_id: M.author, issuer_position_id: OFFICE.ministry },
            { id: DRAFT_ORDER, organization_id: ORG, status: 'draft', issuer_user_id: M.author, issuer_position_id: OFFICE.ministry },
            { id: ALLY_ORDER, organization_id: ALLY_ORG, status: 'active', issuer_user_id: M.ally, issuer_position_id: 99 },
        ],
        government_elections: [],
        government_election_candidates: [],
        hr_applications: [
            {
                id: HR_CASE, organization_id: ORG, kind: 'conduct', sensitivity: 'routine', assigned_recruiter_id: M.officer,
                subject_user_id: M.accused, linked_user_id: null, complainant_user_id: M.complainant, complainant_withheld: false,
                outcome: null, ladder_stage: 'reported', court_from_stage: null, ban_id: null, stage_due_at: null,
                decided_at: null, decided_by: null,
            },
            {
                id: HR_FINDING, organization_id: ORG, kind: 'conduct', sensitivity: 'routine', assigned_recruiter_id: M.decider,
                subject_user_id: M.accused, linked_user_id: null, complainant_user_id: M.complainant, complainant_withheld: false,
                outcome: 'upheld', ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null,
                decided_at: iso(NOW - 2 * DAY), decided_by: M.decider,
            },
        ],
        conduct_records: [
            { id: CONDUCT, organization_id: ORG, user_id: M.accused, case_id: HR_FINDING, judgment_id: null, withdrawn_at: null, reason: 'Griefing at the outpost.' },
        ],
        hr_application_logs: [],
        hr_case_access: [],
        hr_case_glass: [],
        hr_case_overrides: [],
        organization_bans: [],
        government_cases: [],
        government_case_draws: [],
        government_case_bench: [],
    };
}

/** Each gov_open_case call's arguments, and how many reached the function (a race's both sides do). */
export interface OpenCaseLog { calls: Row[] }

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const err = (code: string, message: string) => ({ data: null, error: { code, message } });

/**
 * 045's BEFORE INSERT trigger (private.gov_case_respondent), modelled: the order's issuer or the election's creator when
 * that member is of this org, whatever a writer sent; never on an appeal.
 */
export function respondentFor(db: GovDb, org: string, c: { basis?: unknown; orderId?: unknown; electionId?: unknown }): number | null {
    if (c.basis === 'appeal') return null;
    const t = db.tables;
    const maker = c.orderId != null
        ? (t.government_orders ?? []).find((o) => o.organization_id === org && o.id === c.orderId)?.issuer_user_id
        : c.electionId != null ? (t.government_elections ?? []).find((e) => e.organization_id === org && e.id === c.electionId)?.created_by_id : null;
    return (t.users ?? []).some((u) => u.organization_id === org && u.id === maker) ? maker as number : null;
}

/** 029's gov_open_case, modelled: the org's lock is one synchronous step between the checks and the inserts. */
export function installOpenCase(db: GovDb): OpenCaseLog {
    const log: OpenCaseLog = { calls: [] };
    db.rpc = async (fn: string, args: Row) => {
        if (fn !== 'gov_open_case') return err('42883', `function ${fn} does not exist`);
        log.calls.push(args);
        const org = args.p_org as string;
        const c = args.p_case as Row;
        const d = args.p_draw as { eligible: number[]; recusedCount?: number; bench: Array<{ memberId: number; holderId: number }> };
        const size = c.mode === 'tribunal' ? 3 : c.mode === 'court' ? 1 : 0;
        const drawn = d.bench.map((b) => b.memberId).sort((a, b) => a - b);
        if (d.bench.length !== size || new Set(drawn).size !== size || !drawn.every((id) => d.eligible.includes(id))) {
            return err('22023', 'gov_open_case: a tribunal sits three and a court one, each eligible and once');
        }
        const parties = [c.referredById, c.putterId, c.accusedId, c.otherPartyId].filter((v) => v != null);
        if (drawn.some((id) => parties.includes(id))) return err('22023', 'gov_open_case: a party cannot sit on the bench');
        // ── the lock ──
        const cases = (db.tables.government_cases ||= []);
        if (cases.some((r) => r.organization_id === org && r.subject_key === c.subjectKey && r.state === 'hearing')) return err('P0001', 'case_open');
        // One appeal per judgment (029's partial UNIQUE and its raise).
        if (c.appealOfJudgmentId != null && cases.some((r) => r.organization_id === org && r.appeal_of_judgment_id === c.appealOfJudgmentId)) return err('P0001', 'appeal_lodged');
        for (const b of d.bench) {
            const h = (db.tables.government_position_holders ?? []).find((r) => r.id === b.holderId && r.organization_id === org && r.user_id === b.memberId && r.ended_at == null);
            const p = h && (db.tables.government_positions ?? []).find((r) => r.id === h.position_id && r.organization_id === org && r.can_judge === true && r.archived_at == null);
            if (!h || !p) return err('P0001', 'bench_stale');
        }
        const refSeq = cases.filter((r) => r.organization_id === org).length + 1;
        const caseId = uuid();
        const drawId = uuid();
        cases.push({
            id: caseId, organization_id: org, ref_year: 2026, ref_seq: refSeq, kind: c.kind, mode: c.mode, state: 'hearing', basis: c.basis,
            referred_by_id: c.referredById, putter_id: c.putterId ?? null, accused_id: c.accusedId ?? null, other_party_id: c.otherPartyId ?? null,
            order_id: c.orderId ?? null, election_id: c.electionId ?? null, respondent_id: respondentFor(db, org, c), holder_id: c.holderId ?? null, hr_case_id: c.hrCaseId ?? null,
            conduct_record_id: c.conductRecordId ?? null, appeal_of_judgment_id: c.appealOfJudgmentId ?? null, subject_key: c.subjectKey, allegation: c.allegation, in_game: c.inGame,
            hearing_closed: c.hearingClosed ?? false,
            turn: 1, turn_due_at: iso(Date.parse(String(args.p_now ?? iso(NOW))) + 72 * 3_600_000), turn_flagged_at: null,
            answer_due_at: null, opened_at: args.p_now ?? iso(NOW), lapse_due_at: iso(Date.parse(String(args.p_now ?? iso(NOW))) + 30 * DAY),
            paused_at: null, advocate_id: null, advocate_state: null, advocate_answers: false, called_id: null,
            ended_at: null, end_reason: null, end_note: null,
        });
        (db.tables.government_case_draws ||= []).push({
            id: drawId, organization_id: org, case_id: caseId, draw_no: 1, reason: 'opening', eligible: [...d.eligible], drawn, recused_count: d.recusedCount ?? 0,
        });
        for (const b of d.bench) {
            const h = (db.tables.government_position_holders ?? []).find((r) => r.id === b.holderId);
            (db.tables.government_case_bench ||= []).push({
                id: uuid(), organization_id: org, case_id: caseId, member_id: b.memberId, position_id: h?.position_id, holder_id: b.holderId,
                draw_id: drawId, left_at: null, left_reason: null,
            });
        }
        return { data: { caseId, refYear: 2026, refSeq, drawId, drawn }, error: null };
    };
    return log;
}

/** The rng that always takes the first of what is left: the draw is then the lowest eligible ids. */
export const firstPick = () => 0;
