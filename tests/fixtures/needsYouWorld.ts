// Two seeded worlds for people_needs_you's reader (lib/db/peopleOpsReads/needsYou.ts readNeedsYou) over
// tests/helpers/fakePostgrest.ts, with `logic` and `project` on (a column a reader forgot to select is missing, as on the
// real server): seedWaveWorld the planner's measuring world: 300 members, 20 units, about 150 cases, `owed`
//                    rows per kind for an HR lead and a plain member. tests/needsYouWaves.test.ts pins its waves.
//   seedAnswerWorld  a smaller world built to reach every branch an answer can take: chain and direct recusal, the
//                    override's handle and its absence (a party, a Sealed case), transfer facts at both stages, a lead who
//                    left, sponsor asks for live, departed and external applicants, clearance grants (newest vetting,
//                    asked-for level, a level gone, none granted, held), seat recusal and a seat that writes, owned and
//                    unclaimed bands with withheld rows left out, a Client and a departed viewer.
// Both are pure data: no reader is imported here.

import type { FakePostgrest } from '../helpers/fakePostgrest';

export const ORG = '11111111-1111-4111-8111-111111111111';
/** The clock every reader is held to (handles, the month, a clearance's lapse). */
export const NOW = Date.parse('2026-12-17T12:00:00Z');
const DAY = 86_400_000;
export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (agoMs: number): string => new Date(NOW - agoMs).toISOString();

type Row = Record<string, unknown>;

const SYSTEM_ROLES: Row[] = [
    { id: 1, organization_id: ORG, name: 'Client', is_system: true },
    { id: 2, organization_id: ORG, name: 'Member', is_system: true },
    { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true },
    { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
];

function emptyTables(fake: FakePostgrest): Record<string, Row[]> {
    fake.reset();
    fake.logic = true;
    fake.project = true;
    const t = fake.tables;
    for (const name of [
        'hr_applications', 'hr_application_logs', 'hr_transfer_requests', 'organization_ban_appeals', 'organization_bans', 'notifications',
        'hr_interviews', 'hr_interview_panel', 'hr_case_access', 'hr_case_glass', 'hr_case_overrides',
    ]) t[name] = [];
    t.roles = SYSTEM_ROLES.map((r) => ({ ...r }));
    t.security_clearances = [1, 2, 3, 4].map((l) => ({ id: l, organization_id: ORG, level: l, name: `L${l}` }));
    t.hr_job_postings = [{ id: uuid(9001), organization_id: ORG, title: 'Pilot', department: 'Flight' }];
    return t;
}

const caseDefaults = (id: string, n: number): Row => ({
    id, organization_id: ORG, kind: 'application', sensitivity: 'routine', assigned_recruiter_id: null, subject_user_id: null,
    linked_user_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: null,
    court_from_stage: null, ban_id: null, stage_due_at: iso(-3 * DAY), stage_id: null, created_at: iso((n % 60) * DAY / 2 + n * 1000),
    decided_at: null, applicant_name: `Applicant ${n}`, rsi_handle: `h${n}`, origin: 'self', sponsor_user_id: null, sponsorship: null,
    vacancy_id: null, internal: false, vetting_data: null,
});

// ── The measuring world ─────────────────────────────────────────────────────────

export const WAVE_LEAD = 10;
export const WAVE_MEMBER = 50;
/** The HR lead: caseworker, ban reader, break glass, clearance writer; leads unit 20. */
export const WAVE_LEAD_PERMS = ['hr:view', 'hr:recruiter', 'admin:user:ban', 'hr:case:break_glass', 'admin:user:manage_clearance'];
/** A plain member: hr:view only; leads unit 19, sponsors, sits on panels. */
export const WAVE_MEMBER_PERMS = ['hr:view'];

export function seedWaveWorld(fake: FakePostgrest, owedPerKind: number, scope: 'chain' | 'direct'): void {
    const t = emptyTables(fake);
    const LEAD = WAVE_LEAD;
    const MEMBER = WAVE_MEMBER;
    t.units = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, organization_id: ORG, name: `Unit ${i + 1}`, parent_unit_id: i === 0 ? null : Math.floor(i / 3) + 1, leader_id: i === 19 ? LEAD : i === 18 ? MEMBER : 100 + i }));
    t.users = Array.from({ length: 300 }, (_, i) => ({
        id: i + 1, organization_id: ORG, role_id: 2, departed_at: null, deleted_at: null, unit_id: (i % 20) + 1,
        name: `m${i + 1}`, display_name: `Member ${i + 1}`, clearance_level_id: 2, clearance_reviewed_at: iso(30 * DAY),
    }));
    t.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }];
    let caseN = 1;
    let logN = 1;
    let noteN = 1;
    const addCase = (c: Row): string => {
        const id = uuid(caseN++);
        t.hr_applications.push({ ...caseDefaults(id, caseN), ...c });
        for (let k = 0; k < 3; k++) {
            t.hr_application_logs.push({
                id: uuid(500000 + logN++), organization_id: ORG, application_id: id, statement_by_user_id: 100 + (logN % 150), named_user_ids: [120 + (logN % 100)],
                action_type: k === 0 ? 'opened' : 'note', entry_kind: 'statement', internal: false, message: 'words',
            });
        }
        return id;
    };
    const owe = (userId: number, source: string, sourceId: string, link: string | null = null) => t.notifications.push({
        id: noteN++, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source, source_id: sourceId, type: `${source}_owed`, title: 'Owed', link, created_at: iso(noteN * 60_000),
    });

    for (let i = 0; i < 120; i++) {
        addCase({ kind: i % 5 === 0 ? 'conduct' : 'application', subject_user_id: i % 5 === 0 ? 150 + (i % 100) : null, linked_user_id: i % 5 === 0 ? null : 150 + (i % 100), assigned_recruiter_id: i < 40 ? LEAD : i < 100 ? null : 77 });
    }
    for (let i = 0; i < 30; i++) addCase({ outcome: 'accepted', decided_at: iso(i * 3600_000) });

    for (const viewer of [LEAD, MEMBER]) {
        const leadsUnit = viewer === LEAD ? 20 : 19;
        for (let k = 0; k < owedPerKind; k++) {
            const mover = 200 + k + (viewer === LEAD ? 0 : 40);
            const tr = addCase({ kind: 'transfer', subject_user_id: mover, origin: k % 2 === 0 ? 'self' : 'lead' });
            t.hr_transfer_requests.push({ case_id: tr, organization_id: ORG, user_id: mover, current_unit_id: leadsUnit, target_unit_id: 5, losing_answer: null, gaining_answer: null, losing_reason: null, losing_by_hr: null });
            owe(viewer, 'hr_transfer_stage', tr, '/?view=people-ops&page=needs-you');
            const app = addCase({ kind: 'application', sponsor_user_id: viewer, sponsorship: 'asked', linked_user_id: 260 + k, vacancy_id: uuid(9001) });
            owe(viewer, 'hr_sponsor', app);
            const ref = addCase({ kind: 'conduct', subject_user_id: 170 + k, assigned_recruiter_id: null });
            owe(viewer, 'hr_case_referral', ref, `/?view=people-ops&case=${ref}`);
            const banId = 700 + noteN;
            t.organization_bans.push({ id: banId, organization_id: ORG, user_id: 280 + k, banned_by: 33, lifted_at: null, expires_at: null });
            const ap = addCase({ kind: 'ban_appeal', subject_user_id: 280 + k, ban_id: banId });
            const appealId = 800 + noteN;
            t.organization_ban_appeals.push({ id: appealId, organization_id: ORG, case_id: ap });
            owe(viewer, 'ban', String(appealId), `/?view=people-ops&case=${ap}`);
            if (viewer === LEAD) {
                const member = 120 + k;
                addCase({ kind: 'vetting', subject_user_id: member, outcome: 'granted', decided_at: iso(DAY), vetting_data: { grantedClearanceId: 3 } });
                owe(viewer, 'clearance_grant', String(member));
            }
            owe(viewer, 'sanction_action', uuid(990000 + noteN));
        }
    }
    const apps = t.hr_applications.filter((r) => r.kind === 'application' && r.assigned_recruiter_id === null).slice(0, 10);
    apps.forEach((a, i) => {
        const id = uuid(400000 + i);
        const row = { id, application_id: a.id, template_id: null, interviewer_id: i < 6 ? LEAD : 99, scheduled_at: iso(-i * DAY), completed_at: null, status: 'Scheduled' };
        t.hr_interviews.push(row);
        if (i >= 6) t.hr_interview_panel.push({ id: 1 + i, interview_id: id, user_id: MEMBER, created_at: iso(i * DAY), interview: row });
    });
}

// ── The answer world ────────────────────────────────────────────────────────────

/** The HR lead (leads unit 2, over units 3 and 4). */
export const LEAD = 10;
/** A plain member who leads unit 5 and sponsors; on the access list of their referrals. */
export const MEMBER = 50;
/** A member who left (departed_at set), still holding owed rows. */
export const DEPARTED = 60;
/** A member on the system Client role, still holding owed rows. */
export const CLIENT = 61;
/** A ban reader only (admin:user:ban). */
export const BANNER = 62;
export const LEAD_PERMS = ['hr:view', 'hr:recruiter', 'admin:user:ban', 'hr:case:break_glass', 'admin:user:manage_clearance'];
export const OVERRIDE_PERMS = [...LEAD_PERMS, 'hr:case:override_recusal'];
export const MEMBER_PERMS = ['hr:view'];
export const MEMBER_OVERRIDE_PERMS = ['hr:view', 'hr:case:override_recusal'];
export const BANNER_PERMS = ['hr:view', 'admin:user:ban', 'hr:case:override_recusal'];

/**
 * So a subject in unit 4 has LEAD on their chain (chain scope: recused) but not as their direct lead (direct scope: 92 is,
 * and current), and a subject in unit 3 has LEAD as their direct lead (91 left, passed over).
 */
export function seedAnswerWorld(fake: FakePostgrest, opts: { scope: 'chain' | 'direct'; owed: number }): void {
    const t = emptyTables(fake);
    t.units = [
        { id: 1, parent_unit_id: null, leader_id: 90 }, { id: 2, parent_unit_id: 1, leader_id: LEAD }, { id: 3, parent_unit_id: 2, leader_id: 91 },
        { id: 4, parent_unit_id: 3, leader_id: 92 }, { id: 5, parent_unit_id: 1, leader_id: MEMBER }, { id: 6, parent_unit_id: 5, leader_id: 93 },
        { id: 7, parent_unit_id: 1, leader_id: 94 }, { id: 8, parent_unit_id: 1, leader_id: 95 }, { id: 9, parent_unit_id: 1, leader_id: 96 },
        { id: 10, parent_unit_id: 1, leader_id: 97 },
    ].map((u) => ({ ...u, organization_id: ORG, name: `Unit ${u.id}` }));
    t.users = Array.from({ length: 160 }, (_, i) => {
        const id = i + 1;
        return {
            id, organization_id: ORG, role_id: id === CLIENT ? 1 : id === 4 ? 4 : 2,
            departed_at: id === DEPARTED || id === 91 || id === 131 ? iso(5 * DAY) : null, deleted_at: null,
            unit_id: id === LEAD ? 2 : id === MEMBER ? 5 : id >= 100 && id < 110 ? 4 : id >= 110 && id < 120 ? 3 : id >= 120 && id < 130 ? 6 : (id % 6) + 5,
            name: `m${id}`, display_name: id % 7 === 0 ? '' : `Member ${id}`,
            clearance_level_id: id === 144 ? 3 : id === LEAD ? 3 : 2,
            clearance_reviewed_at: iso(30 * DAY),
        };
    });
    t.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope: opts.scope } }];

    let caseN = 1;
    let logN = 1;
    let noteN = 1;
    const addCase = (c: Row, logs: Array<{ by?: number | null; named?: number[] | null; action?: string; message?: string }> = [{}]): string => {
        const id = uuid(caseN++);
        t.hr_applications.push({ ...caseDefaults(id, caseN), ...c });
        for (const l of logs) {
            t.hr_application_logs.push({
                id: uuid(500000 + logN++), organization_id: ORG, application_id: id, statement_by_user_id: l.by ?? null, named_user_ids: l.named ?? null,
                action_type: l.action ?? 'note', entry_kind: 'statement', internal: false, message: l.message ?? 'words',
            });
        }
        return id;
    };
    const owe = (userId: number, source: string, sourceId: string, link: string | null = null) => t.notifications.push({
        id: noteN++, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source, source_id: sourceId, type: `${source}_owed`, title: `Owed ${noteN}`, link, created_at: iso(noteN * 60_000),
    });
    const access = (caseId: string, userId: number, canWrite: boolean) => t.hr_case_access.push({ id: t.hr_case_access.length + 1, organization_id: ORG, case_id: caseId, user_id: userId, can_write: canWrite, removed_at: null });

    // The org's open casework: owned by LEAD, unclaimed, someone else's; some recused or Sealed (left out of the bands).
    for (let i = 0; i < 24; i++) {
        const subject = i % 4 === 0 ? 100 + (i % 10) : 140 + (i % 15);
        addCase({
            kind: i % 3 === 0 ? 'conduct' : 'application',
            subject_user_id: i % 3 === 0 ? subject : null, linked_user_id: i % 3 === 0 ? null : subject,
            sensitivity: i % 7 === 3 ? 'sealed' : i % 5 === 4 ? 'restricted' : 'routine',
            assigned_recruiter_id: i < 9 ? LEAD : i < 20 ? null : 77,
        }, [{ by: 140 + (i % 9), named: i % 6 === 1 ? [LEAD] : [130 + (i % 9)] }]);
    }
    for (let i = 0; i < 6; i++) addCase({ outcome: 'accepted', decided_at: iso(i * 3600_000) });
    addCase({ outcome: 'declined', decided_at: iso(40 * DAY), created_at: iso(41 * DAY) });

    for (const viewer of [LEAD, MEMBER, DEPARTED, CLIENT, BANNER]) {
        const leadsUnit = viewer === LEAD ? 2 : viewer === MEMBER ? 5 : 7;
        for (let k = 0; k < opts.owed; k++) {
            const tag = viewer * 1000 + k;
            // A transfer stage the viewer answers (losing stage on their unit, or the gaining one after an endorsed losing stage).
            const mover = viewer === LEAD ? 110 + (k % 10) : 120 + (k % 10);
            const gaining = k % 3 === 2;
            const tr = addCase({ kind: 'transfer', subject_user_id: mover, origin: k % 2 === 0 ? 'self' : 'lead', applicant_name: k % 4 === 1 ? '  ' : `Mover ${tag}`, rsi_handle: k % 5 === 1 ? null : `mv${tag}` },
                [{ by: mover, action: 'opened', message: k % 4 === 3 ? '   ' : `Why ${tag}` }, { by: 140 }]);
            t.hr_transfer_requests.push({
                case_id: tr, organization_id: ORG, user_id: mover,
                current_unit_id: gaining ? 8 : leadsUnit, target_unit_id: gaining ? leadsUnit : 9,
                losing_answer: gaining ? 'approved' : null, gaining_answer: null,
                losing_reason: gaining ? (k % 2 === 0 ? `Comments ${tag}` : 'HR words') : null, losing_by_hr: gaining ? k % 6 === 5 : null,
            });
            owe(viewer, 'hr_transfer_stage', tr, '/?view=people-ops&page=needs-you');
            // People Ops' own stage row (it links the case): judged, never facts unless the viewer leads the stage.
            const tp = addCase({ kind: 'transfer', subject_user_id: k % 2 === 0 ? 100 + k % 10 : 145 }, [{ by: 141, named: k % 3 === 0 ? [viewer] : null }]);
            t.hr_transfer_requests.push({ case_id: tp, organization_id: ORG, user_id: k % 2 === 0 ? 100 + k % 10 : 145, current_unit_id: 9, target_unit_id: 10, losing_answer: 'approved', gaining_answer: 'approved', losing_reason: null, losing_by_hr: false });
            owe(viewer, 'hr_transfer_stage', tp, `/?view=people-ops&case=${tp}`);
            if (viewer === MEMBER) access(tp, MEMBER, true);
            // A sponsor ask: a live member, a departed one, an external applicant, one already answered.
            const applicant = k % 4 === 0 ? 150 + k % 5 : k % 4 === 1 ? 131 : k % 4 === 2 ? null : 152;
            const app = addCase({ kind: 'application', sponsor_user_id: viewer, sponsorship: k % 4 === 3 ? 'given' : 'asked', linked_user_id: applicant, vacancy_id: k % 2 === 0 ? uuid(9001) : null, internal: k % 3 === 0, applicant_name: k % 5 === 2 ? null : `Appl ${tag}` });
            owe(viewer, 'hr_sponsor', app);
            // A referral, by k: 0 chain (subject in unit 4), 1 named, 2 complainant (a party), 3 plain, 4 Sealed and named, 5 direct (unit 3).
            const v = k % 6;
            const subject = v === 0 ? 100 + (k % 10) : v === 5 ? 110 + (k % 10) : 140 + (k % 15);
            const ref = addCase({
                kind: 'conduct', subject_user_id: subject, sensitivity: v === 4 ? 'sealed' : 'routine',
                complainant_user_id: v === 2 ? viewer : 145, assigned_recruiter_id: null,
            }, [{ by: 142, named: v === 1 || v === 4 ? [viewer, 143] : [143] }, { by: v === 3 ? 144 : 146 }]);
            owe(viewer, 'hr_case_referral', ref, `/?view=people-ops&case=${ref}`);
            if (viewer === MEMBER || viewer === DEPARTED || viewer === CLIENT) access(ref, viewer, k % 2 === 0);
            // A ban appeal through its appeal: the viewer placed the ban on some (the appealed decider).
            const banId = 7000 + tag;
            t.organization_bans.push({ id: banId, organization_id: ORG, user_id: 150 + (k % 10), banned_by: k % 3 === 1 ? viewer : 33, lifted_at: null, expires_at: null });
            const ap = addCase({ kind: 'ban_appeal', subject_user_id: 150 + (k % 10), ban_id: banId, sensitivity: k % 5 === 4 ? 'sealed' : 'routine' }, [{ by: 147 }]);
            const appealId = 8000 + tag;
            t.organization_ban_appeals.push({ id: appealId, organization_id: ORG, case_id: ap });
            owe(viewer, 'ban', String(appealId), `/?view=people-ops&case=${ap}`);
            // An owed clearance grant (a clearance writer acts on it).
            const member = 140 + (k % 12);
            const g = k % 5;
            if (g !== 3) {
                addCase({ kind: 'vetting', subject_user_id: member, outcome: 'granted', decided_at: iso(9 * DAY), vetting_data: { grantedClearanceId: 1, reason: 'old reason' } }, []);
                addCase({ kind: 'vetting', subject_user_id: member, outcome: 'granted', decided_at: iso((2 + k) * DAY),
                    vetting_data: g === 1 ? { requestedClearanceId: 4, notes: 'never sent' } : g === 2 ? { grantedClearanceId: 99 } : { grantedClearanceId: 3, checks: ['never sent'] } }, []);
                addCase({ kind: 'vetting', subject_user_id: member, outcome: 'declined', decided_at: iso(DAY), vetting_data: { grantedClearanceId: 2 } }, []);
            }
            owe(viewer, 'clearance_grant', String(member));
            // A sanction and a departure (no extra reads), and a row with no source id.
            owe(viewer, 'sanction_action', uuid(990000 + tag));
            owe(viewer, 'member_departure', String(member));
        }
    }
    // A grant owed for a member no longer in the org (left out), and one whose source id is not a number.
    owe(LEAD, 'clearance_grant', '9999');
    owe(LEAD, 'clearance_grant', 'x1');

    // Interviews: LEAD leads 5 (on routine, restricted and a named case, one on a read-only list row); MEMBER sits on 4 panels
    // (one on a case they are named on: seat recusal); one complete; one of another org's application.
    const interviewCases = [
        addCase({ kind: 'application', linked_user_id: 151 }, [{ by: 141 }]),
        addCase({ kind: 'application', linked_user_id: 152, sensitivity: 'restricted' }, [{ by: 141 }]),
        addCase({ kind: 'application', linked_user_id: 153 }, [{ by: 141, named: [LEAD, MEMBER] }]),
        addCase({ kind: 'application', linked_user_id: 154, sensitivity: 'restricted' }, [{ by: 141 }]),
        addCase({ kind: 'application', linked_user_id: null }, []),
        addCase({ kind: 'application', linked_user_id: 101 }, [{ by: 141 }]),
        addCase({ kind: 'application', linked_user_id: 155 }, [{ by: MEMBER }]),
    ];
    access(interviewCases[3], LEAD, false);
    interviewCases.forEach((caseId, i) => {
        const id = uuid(400000 + i);
        const row = { id, application_id: caseId, template_id: i % 2 === 0 ? 3 : null, interviewer_id: i < 5 ? LEAD : 99, scheduled_at: i === 4 ? null : iso(-i * DAY), completed_at: i === 6 ? iso(DAY) : null, status: 'Scheduled' };
        t.hr_interviews.push(row);
        if (i >= 2) t.hr_interview_panel.push({ id: 1 + i, interview_id: id, user_id: MEMBER, created_at: iso(i * DAY), interview: row });
    });
}

/** The viewers the answers are recorded for: who, their member id and their permissions. */
export const ANSWER_VIEWERS: ReadonlyArray<readonly [string, number, readonly string[]]> = [
    ['lead', LEAD, LEAD_PERMS],
    ['lead+override', LEAD, OVERRIDE_PERMS],
    ['member', MEMBER, MEMBER_PERMS],
    ['member+override', MEMBER, MEMBER_OVERRIDE_PERMS],
    ['banner', BANNER, BANNER_PERMS],
    ['departed', DEPARTED, OVERRIDE_PERMS],
    ['client', CLIENT, OVERRIDE_PERMS],
];
