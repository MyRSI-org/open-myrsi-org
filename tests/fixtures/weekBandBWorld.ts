// One fixture world for band b's tables, every row inside the week (Monday 23 November 2026) unless named otherwise, each
// placed where a viewer may not read it. Fleet: a private hull (its owner's too), an archived hull, a departed owner's and a
// Client's hull, another org's, a loan's hold, a cancelled booking, one next week, an operation the viewer may not read; a
// returned, an unrecorded, a next week's, another org's loan, a loan on a private hull and on a departed owner's. Academy: an
// implicit run, a closed intake, a draft course's run, a cancelled and a finished run, an archived course's finished run,
// another org's, one next week, one with no date; a withdrawn enrolment, another org's instructor row. People Ops and the
// Marketplace below (builder 2's block). Seeded into the in-memory PostgREST with its logic trees on, so the legs' SQL runs as
// written. The eight week suites read it.

import { makeFakePostgrest, type FakePostgrest } from '../helpers/fakePostgrest';
import { ORG, VIEWERS, CLIENT_ROLE_ID, WINDOW } from './weekWorld';
import { PEOPLE, OTHER, at } from './weekOpsWorld';

/** Words no answer may hold: a hull's notes, a loan's handover and condition notes, a partner's label, a room's code. */
export const BANDB_SECRETS = [
    'NOTES-SECRET', 'HANDOVER-SECRET', 'CONDITION-SECRET', 'PARTNER-SECRET', 'ROSTER-SECRET',
    // A candidate's name, an interview's notes, a track's extension reason and sponsor's word, a milestone's description
    // and amount.
    'CANDIDATE-SECRET', 'PANEL-SECRET', 'EXTENSION-SECRET', 'WORD-SECRET', 'DESCRIPTION-SECRET', '987654',
];

const plus = <V extends { permissions: string[] }>(v: V, more: string[]): V => ({ ...v, permissions: [...v.permissions, ...more] });
/** The plan's viewers with the Fleet, Academy, People Ops and Marketplace grants this world reads. */
export const BANDB_VIEWERS = {
    member: plus(VIEWERS.member, ['fleet:manage_own', 'academy:view', 'hr:view', 'marketplace:contract']),
    dispatcher: plus(VIEWERS.dispatcher, ['fleet:manage_own', 'academy:view', 'marketplace:contract']),
    admin: plus(VIEWERS.admin, ['fleet:manage_own', 'academy:instruct', 'marketplace:contract']),
    recruiter: plus(VIEWERS.recruiter, ['academy:view']),
    noRoster: plus(VIEWERS.noRoster, ['fleet:manage_own', 'academy:view']),
    sponsorPlain: plus(VIEWERS.sponsorPlain, ['fleet:manage_own']),
    sponsorProbation: plus(VIEWERS.sponsorProbation, ['academy:instruct']),
};
export type BandBViewerKey = keyof typeof BANDB_VIEWERS;

const uuid = (n: number, prefix: string) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const bkId = (n: number) => uuid(n, '0b00b00b');
export const lnId = (n: number) => uuid(n, '01010101');
export const runId = (n: number) => uuid(n, '0a0a0bbb');
export const courseId = (n: number) => uuid(n, '0c0c0c0c');
export const OP_SEEN = uuid(1, '0f0f0f0f');
export const OP_PIN = uuid(2, '0f0f0f0f');

export const HULL = {
    albatross: 501, hidden: 502, retired: 503, carrack: 504, cutlass: 505, departed: 506, client: 507, other: 508, theirPrivate: 509,
    loaner: 510, late: 511, nextWeek: 512, adminPrivate: 513,
} as const;
export const BK = {
    op: bkId(1), requested: bkId(2), own: bkId(3), hidden: bkId(4), retired: bkId(5), hiddenOp: bkId(6), crew: bkId(7), departed: bkId(8),
    client: bkId(9), other: bkId(10), theirPrivate: bkId(11), loanHold: bkId(12), cancelled: bkId(13), outside: bkId(14), span: bkId(15),
    adminPrivate: bkId(16),
} as const;
export const LN = {
    lentToMember: lnId(1), out: lnId(2), overdue: lnId(3), nextWeek: lnId(4), returned: lnId(5), unrecorded: lnId(6), other: lnId(7),
    privateHull: lnId(8), departed: lnId(9),
} as const;
export const COURSE = { pub: courseId(1), draft: courseId(2), other: courseId(3), archived: courseId(4) } as const;
export const RUN = {
    intake: runId(1), closed: runId(2), draft: runId(3), implicit: runId(4), cancelled: runId(5), outside: runId(6), other: runId(7),
    span: runId(8), noDate: runId(9), finished: runId(10), archived: runId(11),
} as const;

const SHIP = { id: 77, name: 'Carrack', manufacturer: 'Anvil', role: 'Explorer', career: 'Exploration', size: 'large', crew_min: 4, crew_max: 6, cargo_capacity: 456, image_url: null };
const ownerOf = (id: number | null) => {
    const p = PEOPLE.find((x) => x.id === id);
    return p ? { id: p.id, name: `Member ${p.id}`, avatar_url: null, role_id: p.role_id, deleted_at: p.deleted_at ?? null } : null;
};
export const hull = (id: number, user: number | null, claim: string, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: user, ship_id: SHIP.id, custom_name: `Hull ${id}`, loadout_notes: 'NOTES-SECRET', status: 'Active', is_primary: false,
    created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', claim_level: claim, condition: 'flyable', berth_id: null,
    cover_until: null, cover_lti: false, cover_told: 0, org_owned: user === null, lent_out: false, in_storage: false, archived_at: null, archive_reason: null,
    ship: { ...SHIP }, owner: user === null ? null : ownerOf(user), ...extra,
});
export const booking = (id: string, hullId: number, kind: string, starts: string, ends: string, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_ship_id: hullId, holder_kind: kind, holder_id: kind === 'operation' ? OP_SEEN : 'holder', starts_at: starts, ends_at: ends,
    state: 'held', requested_until: null, created_by: 20, ...extra,
});
export const loan = (id: string, hullId: number, borrower: number | null, due: string | null, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_ship_id: hullId, source: 'issued', borrower_user_id: borrower, borrower_org_id: null, borrower_guest_user_id: null,
    borrower_label: 'PARTNER-SECRET', issued_by: 20, issued_at: '2026-11-10T00:00:00.000Z', due_at: due, condition_out: 'CONDITION-SECRET',
    handover_note: 'HANDOVER-SECRET', extended_count: 0, nudged_at: null, nudge_count: 0, returned_at: null, returned_by: null, return_outcome: null,
    condition_back: null, created_at: '2026-11-10T00:00:00.000Z', overdue_told: 0, ...extra,
});
const COURSES: Record<string, { id: string; organization_id: string; title: string; status: string }> = {
    [COURSE.pub]: { id: COURSE.pub, organization_id: ORG, title: 'Medic basics', status: 'published' },
    [COURSE.draft]: { id: COURSE.draft, organization_id: ORG, title: 'Draft course', status: 'draft' },
    [COURSE.other]: { id: COURSE.other, organization_id: OTHER, title: 'Their course', status: 'published' },
    // Archived once its runs were over (setCourseArchived refuses while one is scheduled or running): a learner may not open it.
    [COURSE.archived]: { id: COURSE.archived, organization_id: ORG, title: 'Retired course', status: 'archived' },
};
export const run = (id: string, course: string, starts: string | null, ends: string | null, extra: Record<string, unknown> = {}) => ({
    id, organization_id: COURSES[course]?.organization_id ?? ORG, course_id: course, title: `Run ${id.slice(-2)}`, status: 'scheduled', starts_at: starts, ends_at: ends,
    location: 'Hangar 4', capacity: 8, is_implicit: false, enrollment_open: true, nudged_at: null, course: COURSES[course] ? { ...COURSES[course] } : null, ...extra,
});
export const enrolment = (n: number, session: string, student: number, extra: Record<string, unknown> = {}) => ({
    id: uuid(n, '0e0e0e0f'), organization_id: ORG, session_id: session, student_id: student, status: 'enrolled', rsvp: null, ...extra,
});

/** NOW is Wednesday 25 November, noon. */
export const HULLS = [
    hull(HULL.albatross, 10, 'pledged', { custom_name: 'Albatross' }),
    hull(HULL.hidden, 10, 'private'),
    hull(HULL.retired, 10, 'pledged', { archived_at: '2026-11-01T00:00:00.000Z', archive_reason: 'sold' }),
    hull(HULL.carrack, null, 'pledged', { custom_name: 'Org Carrack' }),
    hull(HULL.cutlass, 20, 'visible'),
    hull(HULL.departed, 22, 'pledged'),
    hull(HULL.client, 23, 'pledged'),
    hull(HULL.other, 20, 'pledged', { organization_id: OTHER }),
    hull(HULL.theirPrivate, 20, 'private'),
    hull(HULL.loaner, 10, 'loanable', { custom_name: 'Loaner', lent_out: true }),
    hull(HULL.late, 10, 'loanable', { lent_out: true }),
    hull(HULL.nextWeek, 20, 'loanable', { lent_out: true }),
    // The officer's own private hull: never in their Mine nor in the calendar they read (not even its owner's).
    hull(HULL.adminPrivate, 12, 'private'),
];
export const BOOKINGS = [
    booking(BK.op, HULL.albatross, 'operation', at(25, 18), at(25, 22)),
    booking(BK.requested, HULL.albatross, 'element', at(26, 10), at(26, 12), { state: 'requested', requested_until: at(26, 9) }),
    booking(BK.own, HULL.albatross, 'owner_reserved', at(27, 9), at(27, 10)),
    booking(BK.hidden, HULL.hidden, 'owner_reserved', at(24, 9), at(24, 10)),
    booking(BK.retired, HULL.retired, 'element', at(24, 11), at(24, 12)),
    booking(BK.hiddenOp, HULL.carrack, 'operation', at(24, 20), at(24, 23), { holder_id: OP_PIN }),
    booking(BK.crew, HULL.cutlass, 'element', at(28, 14), at(28, 16)),
    booking(BK.departed, HULL.departed, 'element', at(24, 14), at(24, 15)),
    booking(BK.client, HULL.client, 'element', at(24, 16), at(24, 17)),
    booking(BK.other, HULL.other, 'element', at(24, 18), at(24, 19), { organization_id: OTHER }),
    booking(BK.theirPrivate, HULL.theirPrivate, 'owner_reserved', at(24, 8), at(24, 9)),
    booking(BK.loanHold, HULL.loaner, 'loan', at(23, 1), at(27, 18), { holder_id: LN.out }),
    booking(BK.cancelled, HULL.albatross, 'element', at(24, 1), at(24, 2), { state: 'cancelled' }),
    booking(BK.outside, HULL.albatross, 'element', at(30, 10), at(30, 12)),
    booking(BK.span, HULL.cutlass, 'element', '2026-11-20T10:00:00.000Z', at(23, 6)),
    booking(BK.adminPrivate, HULL.adminPrivate, 'owner_reserved', at(26, 14), at(26, 15)),
];
export const LOANS = [
    loan(LN.lentToMember, HULL.carrack, 10, at(26, 12)),
    loan(LN.out, HULL.loaner, 11, at(27, 18)),
    loan(LN.overdue, HULL.late, 13, '2026-11-18T12:00:00.000Z'),
    loan(LN.nextWeek, HULL.nextWeek, 15, '2026-12-02T12:00:00.000Z'),
    loan(LN.returned, HULL.albatross, 11, at(24, 12), { returned_at: at(24, 13), returned_by: 10, return_outcome: 'as_left' }),
    loan(LN.unrecorded, HULL.albatross, null, at(26, 9), { source: 'unrecorded' }),
    loan(LN.other, HULL.other, 10, at(25, 12), { organization_id: OTHER }),
    loan(LN.privateHull, HULL.theirPrivate, 14, at(25, 13)),
    loan(LN.departed, HULL.departed, 14, at(25, 14)),
];
export const RUNS = [
    run(RUN.intake, COURSE.pub, at(25, 18), at(25, 20)),
    run(RUN.closed, COURSE.pub, at(26, 18), at(26, 20), { enrollment_open: false }),
    run(RUN.draft, COURSE.draft, at(27, 18), at(27, 20)),
    run(RUN.implicit, COURSE.pub, at(24, 0), null, { is_implicit: true, status: 'in_progress' }),
    run(RUN.cancelled, COURSE.pub, at(28, 10), at(28, 12), { status: 'cancelled', enrollment_open: false }),
    run(RUN.outside, COURSE.pub, at(30, 10), at(30, 12)),
    run(RUN.other, COURSE.other, at(25, 10), at(25, 12)),
    run(RUN.span, COURSE.pub, '2026-11-20T10:00:00.000Z', at(23, 12), { status: 'in_progress' }),
    run(RUN.noDate, COURSE.pub, null, null),
    run(RUN.finished, COURSE.pub, at(23, 15), at(23, 17), { status: 'completed', enrollment_open: false }),
    run(RUN.archived, COURSE.archived, at(24, 10), at(24, 12), { status: 'completed', enrollment_open: false }),
];
export const ENROLMENTS = [
    enrolment(1, RUN.intake, 10),
    enrolment(2, RUN.closed, 10, { status: 'withdrawn' }),
    enrolment(3, RUN.implicit, 10, { status: 'in_progress' }),
    enrolment(4, RUN.outside, 10),
    enrolment(5, RUN.finished, 11, { status: 'completed' }),
    enrolment(6, RUN.span, 14),
    enrolment(7, RUN.other, 13, { organization_id: OTHER }),
    enrolment(8, RUN.archived, 10, { status: 'completed' }),
];
export const SESSION_INSTRUCTORS = [{ id: 1, session_id: RUN.closed, user_id: 16 }, { id: 2, session_id: RUN.other, user_id: 16 }];
export const COURSE_INSTRUCTORS = [{ id: 1, course_id: COURSE.draft, user_id: 16 }];

// ── People Ops (interviews, onboarding) and the Marketplace (milestones) ────────────────────────────────────
// Interviews: a seat (15) on a case they are a party to (the complainant), a candidate (15) on their own panel, a lead (16)
// recused by a statement they gave, a sealed and a restricted case (withheld and row-level to the recruiter), another org's,
// one next week, one with no slot; the member's own application's interview and a case file about them. Onboarding: the
// member's own track, one each sponsor sponsors (the plain sponsor holds no probation grant), a decided, an unstarted, a
// departed member's, a Client's and another org's track, one next week. Milestones: the member's contract (three stages and
// a plain milestone), the dispatcher's as buyer, the org's side (read only by the admin, who may act for the org), another
// member's and another org's contract, one act next week.
export const appId = (n: number) => uuid(n, '0a99a99a');
export const ivId = (n: number) => uuid(n, '01b01b01');
export const trId = (n: number) => uuid(n, '0d0d0eee');
const ctId = (n: number) => uuid(n, '0c7c7c7c');
const vacId = (n: number) => uuid(n, '0bacacac');
export const APP = {
    open: appId(1), mine: appId(2), caseFile: appId(3), recused: appId(4), party: appId(5), selfPanel: appId(6), sealed: appId(7),
    restricted: appId(8), other: appId(9),
} as const;
export const IV = {
    lead: ivId(1), panel: ivId(2), own: ivId(3), caseFile: ivId(4), recused: ivId(5), party: ivId(6), selfPanel: ivId(7), sealed: ivId(8),
    restricted: ivId(9), outside: ivId(10), other: ivId(11), unscheduled: ivId(12),
} as const;
export const TR = {
    own: trId(1), sponsored: trId(2), plain: trId(3), decided: trId(4), notStarted: trId(5), outside: trId(6), departed: trId(7),
    client: trId(8), other: trId(9),
} as const;
export const CT = { mine: ctId(1), org: ctId(2), theirs: ctId(3), foreign: ctId(4), buyer: ctId(5) } as const;
export const VAC = { pilot: vacId(1) } as const;
export const OPENING_TITLE = 'Pilot intake';

export const application = (id: string, candidate: number | null, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, kind: 'application', sensitivity: 'routine', assigned_recruiter_id: null, subject_user_id: null,
    linked_user_id: candidate, complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: 'interview',
    court_from_stage: null, ban_id: null, stage_due_at: null, applicant_name: 'CANDIDATE-SECRET', rsi_handle: 'CANDIDATE-SECRET',
    vacancy_id: VAC.pilot, referral_source: null, origin: 'self', notes: 'PANEL-SECRET', ...extra,
});
export const APPLICATIONS = [
    application(APP.open, 20),
    application(APP.mine, 10),
    application(APP.caseFile, 10, { kind: 'conduct', referral_source: 'INTERNAL_CASE', vacancy_id: null }),
    application(APP.recused, 21),
    application(APP.party, 20, { complainant_user_id: 15 }),
    application(APP.selfPanel, 15),
    application(APP.sealed, 20, { sensitivity: 'sealed' }),
    application(APP.restricted, 20, { sensitivity: 'restricted' }),
    application(APP.other, 99, { organization_id: OTHER }),
];
const appOf = (id: string) => APPLICATIONS.find((a) => a.id === id) ?? null;
export const interview = (id: string, app: string, lead: number | null, at: string | null, panel: number[] = [], extra: Record<string, unknown> = {}) => {
    const a = appOf(app);
    return {
        id, application_id: app, template_id: 1, interviewer_id: lead, scheduled_at: at, completed_at: null, status: 'Scheduled',
        overall_notes: 'PANEL-SECRET', final_score: 9, updated_at: '2026-11-10T00:00:00.000Z',
        // The embeds each read names (the fake answers what the seeded row holds under the alias).
        seat: panel.map((user_id) => ({ user_id })), // the panel rows below carry the interview back (SEAT_SELECT)
        application: a ? { ...a } : null,
        template: { id: 1, organization_id: ORG, name: 'Pilot screen', description: 'PANEL-SECRET' },
        interviewer: lead === null ? null : { id: lead, name: `Member ${lead}`, avatar_url: null },
        ...extra,
    };
};
export const INTERVIEWS = [
    interview(IV.lead, APP.open, 16, at(25, 15), [11]),
    interview(IV.panel, APP.open, 20, at(26, 10), [10, 11]),
    interview(IV.own, APP.mine, 13, at(27, 10)),
    interview(IV.caseFile, APP.caseFile, 12, at(27, 12)),
    interview(IV.recused, APP.recused, 16, at(26, 14)),
    interview(IV.party, APP.party, 20, at(26, 16), [15]),
    interview(IV.selfPanel, APP.selfPanel, 20, at(24, 10), [15]),
    interview(IV.sealed, APP.sealed, 20, at(24, 12)),
    interview(IV.restricted, APP.restricted, 20, at(24, 14)),
    interview(IV.outside, APP.open, 16, at(30, 10)),
    interview(IV.other, APP.other, 16, at(25, 10)),
    interview(IV.unscheduled, APP.open, 16, null),
];
/** 16 gave a statement on the recused case: recused from it (a reason no seat lifts). */
export const APPLICATION_LOGS = [{ id: 'log-1', organization_id: ORG, application_id: APP.recused, statement_by_user_id: 16, named_user_ids: null }];

const memberEmbed = (id: number) => {
    const p = PEOPLE.find((x) => x.id === id);
    return p ? { id: p.id, deleted_at: p.deleted_at ?? null, role_id: p.role_id, organization_id: p.organization_id } : null;
};
export const track = (id: string, user: number, sponsor: number | null, ends: string | null, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: user, case_id: null, accepted_at: '2026-11-01T00:00:00.000Z', started_at: ends === null ? null : '2026-11-02T00:00:00.000Z',
    ends_at: ends, sponsor_user_id: sponsor, verdict: null, extended_at: null, extension_reason: 'EXTENSION-SECRET', sponsor_word: 'WORD-SECRET',
    sponsor_word_at: '2026-11-20T00:00:00.000Z', member: memberEmbed(user), ...extra,
});
export const TRACKS = [
    track(TR.own, 10, 15, at(26, 12)),
    track(TR.sponsored, 20, 16, at(27, 12)),
    track(TR.plain, 21, 15, at(25, 9)),
    track(TR.decided, 11, 16, at(25, 12), { verdict: 'passed' }),
    track(TR.notStarted, 14, 16, null),
    track(TR.outside, 13, 16, at(30, 12)),
    track(TR.departed, 22, 16, at(26, 9)),
    track(TR.client, 23, 16, at(26, 10)),
    track(TR.other, 99, 16, at(26, 11), { organization_id: OTHER }),
];

const contract = (id: string, title: string, seller: { id?: number; org: string; isOrg: boolean }, buyer: { id?: number; org: string; isOrg: boolean }) => ({
    id, title, seller_id: seller.id ?? null, seller_org_id: seller.org, seller_is_org: seller.isOrg,
    buyer_id: buyer.id ?? null, buyer_org_id: buyer.org, buyer_is_org: buyer.isOrg,
});
export const CONTRACTS = [
    contract(CT.mine, 'Medigel run', { id: 10, org: ORG, isOrg: false }, { org: OTHER, isOrg: true }),
    contract(CT.org, 'Org haul', { org: ORG, isOrg: true }, { id: 99, org: OTHER, isOrg: false }),
    contract(CT.theirs, 'Their trade', { id: 20, org: ORG, isOrg: false }, { id: 21, org: ORG, isOrg: false }),
    contract(CT.foreign, 'Foreign trade', { id: 98, org: OTHER, isOrg: false }, { org: OTHER, isOrg: true }),
    contract(CT.buyer, 'Ore buy', { org: OTHER, isOrg: true }, { id: 11, org: ORG, isOrg: false }),
];
export const milestone = (id: number, ct: string, sort: number, extra: Record<string, unknown> = {}) => ({
    id, contract_id: ct, sort_order: sort, title: `Stage ${sort}`, description: 'DESCRIPTION-SECRET', quantity: 10, amount_uec: null,
    delivered_at: null, received_at: null, completed_at: null, completed_by_id: null, unwound_at: null, created_at: '2026-11-01T00:00:00.000Z', ...extra,
});
export const MILESTONES = [
    milestone(1, CT.mine, 1, { delivered_at: at(24, 10), received_at: at(24, 12) }),
    milestone(2, CT.mine, 2, { delivered_at: at(26, 10) }),
    milestone(3, CT.mine, 3, { delivered_at: '2026-11-20T10:00:00.000Z', received_at: at(23, 9) }),
    milestone(4, CT.mine, 4, { quantity: null, completed_at: at(25, 15) }),
    milestone(5, CT.org, 1, { quantity: null, amount_uec: 987654, delivered_at: at(27, 10), unwound_at: at(28, 10) }),
    milestone(6, CT.theirs, 1, { delivered_at: at(25, 10) }),
    milestone(7, CT.foreign, 1, { delivered_at: at(25, 11) }),
    milestone(8, CT.org, 2, { quantity: null, completed_at: at(30, 10) }),
    milestone(9, CT.buyer, 1, { quantity: null, completed_at: at(24, 15) }),
];
/** Each milestone with its contract as the inner embed holds it: the contract and its milestones' places. */
export function milestonesWithContracts(milestones: Array<Record<string, unknown>>, contracts: Array<Record<string, unknown>> = CONTRACTS): Array<Record<string, unknown>> {
    return milestones.map((m) => {
        const c = contracts.find((x) => x.id === m.contract_id);
        const stages = milestones.filter((s) => s.contract_id === m.contract_id)
            .map((s) => ({ id: s.id, sort_order: s.sort_order, quantity: s.quantity, amount_uec: s.amount_uec }));
        return { ...m, contract: c ? { ...c, stages } : null };
    });
}
/** Each booking with its hull as the `hull` embed holds it (by the foreign key, whatever the hull's org; null when none is seeded). */
export function bookingsWithHulls(bookings: Array<Record<string, unknown>>, hulls: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    const byId = new Map(hulls.map((x) => [x.id, x] as const));
    return bookings.map((b) => {
        const x = byId.get(b.user_ship_id);
        return { ...b, hull: x ? { id: x.id, organization_id: x.organization_id, archived_at: x.archived_at, status: x.status, org_owned: x.org_owned, claim_level: x.claim_level } : null };
    });
}
/** The admin (role 4 here) may act for the org: their role holds marketplace:sell_as_org. */
export const ROLE_PERMISSIONS = [{ role_id: 4, permission: { name: 'marketplace:sell_as_org' } }];

export interface BandBWorldOpts {
    base?: boolean;
    /** Record ids (hulls by number; bookings, loans and runs by uuid) left out. */
    leaveOut?: ReadonlySet<number | string>;
    hulls?: Array<Record<string, unknown>>;
    bookings?: Array<Record<string, unknown>>;
    loans?: Array<Record<string, unknown>>;
    runs?: Array<Record<string, unknown>>;
    enrolments?: Array<Record<string, unknown>>;
    interviews?: Array<Record<string, unknown>>;
    applications?: Array<Record<string, unknown>>;
    tracks?: Array<Record<string, unknown>>;
    /** Milestones as written (their contract embeds are built from CONTRACTS and `contracts`). */
    milestones?: Array<Record<string, unknown>>;
    contracts?: Array<Record<string, unknown>>;
}

export function seedBandBWorld(fake: FakePostgrest, opts: BandBWorldOpts = {}): void {
    fake.logic = true;
    const leaveOut = opts.leaveOut ?? new Set<number | string>();
    const base = opts.base !== false;
    const keep = <R>(rows: R[]) => rows.filter((r) => !leaveOut.has((r as { id: number | string }).id));
    // departed_at for caseAccess's standing read; the admin on role 4, whose role may act for the org (ROLE_PERMISSIONS).
    fake.tables.users = PEOPLE.map((p) => ({ ...p, departed_at: null, ...(p.id === 12 ? { role_id: 4 } : {}) }));
    fake.tables.roles = [
        { id: 1, organization_id: ORG, name: 'Client', is_system: true }, { id: 2, organization_id: ORG, name: 'Member', is_system: true },
        { id: 3, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 4, organization_id: ORG, name: 'Admin', is_system: true },
    ];
    fake.tables.role_permissions = ROLE_PERMISSIONS.map((r) => ({ ...r }));
    fake.tables.units = [
        { id: 1, organization_id: ORG, name: 'Command', parent_unit_id: null },
        { id: 2, organization_id: ORG, name: 'Vanguard', parent_unit_id: 1 },
        { id: 3, organization_id: ORG, name: 'Recon', parent_unit_id: 2 },
    ];
    fake.tables.organizations = [{ id: ORG, features: { operations: { enabled: true } } }];
    fake.tables.operations = [
        { id: OP_SEEN, organization_id: ORG, name: 'Rusted Crown', status: 'Scheduled', owner_id: 30, clearance_level: null, is_special: false },
        { id: OP_PIN, organization_id: ORG, name: 'PIN-SECRET', status: 'Scheduled', owner_id: 30, clearance_level: null, is_special: true },
    ];
    fake.tables.operation_limiting_markers = [];
    fake.tables.user_ships = keep([...(base ? HULLS : []), ...(opts.hulls ?? [])]);
    fake.tables.fleet_bookings = bookingsWithHulls(keep([...(base ? BOOKINGS : []), ...(opts.bookings ?? [])]), fake.tables.user_ships);
    fake.tables.fleet_loans = keep([...(base ? LOANS : []), ...(opts.loans ?? [])]);
    fake.tables.academy_courses = Object.values(COURSES).map((c) => ({ ...c, delivery: 'scheduled', certification_id: null, unit_id: null, min_rank_id: null }));
    fake.tables.academy_sessions = keep([...(base ? RUNS : []), ...(opts.runs ?? [])]);
    fake.tables.academy_enrollments = [...(base ? ENROLMENTS : []), ...(opts.enrolments ?? [])];
    fake.tables.academy_session_instructors = base ? SESSION_INSTRUCTORS.map((r) => ({ ...r })) : [];
    fake.tables.academy_course_instructors = base ? COURSE_INSTRUCTORS.map((r) => ({ ...r })) : [];
    const interviews = keep([...(base ? INTERVIEWS : []), ...(opts.interviews ?? [])]);
    fake.tables.hr_interviews = interviews;
    fake.tables.hr_interview_panel = interviews.flatMap((iv, i) => ((iv as { seat?: Array<{ user_id: number }> }).seat ?? [])
        .map((s, j) => ({ id: i * 100 + j + 1, interview_id: (iv as { id: string }).id, user_id: s.user_id, created_at: '2026-11-10T00:00:00.000Z', interview: iv })));
    fake.tables.hr_applications = keep([...(base ? APPLICATIONS : []), ...(opts.applications ?? [])]);
    fake.tables.hr_job_postings = [{ id: VAC.pilot, organization_id: ORG, title: OPENING_TITLE }];
    // The statement stands whatever is seeded: it names the recused case alone.
    fake.tables.hr_application_logs = APPLICATION_LOGS.map((r) => ({ ...r }));
    fake.tables.hr_case_access = [];
    fake.tables.hr_case_glass = [];
    fake.tables.hr_case_overrides = [];
    fake.tables.hr_onboarding_tracks = keep([...(base ? TRACKS : []), ...(opts.tracks ?? [])]);
    const contracts = [...CONTRACTS, ...(opts.contracts ?? [])];
    fake.tables.marketplace_contracts = contracts.map((c) => ({ ...c }));
    fake.tables.marketplace_contract_milestones = keep(milestonesWithContracts([...(base ? MILESTONES : []), ...(opts.milestones ?? [])], contracts));
}

export function bandBWorld(opts: BandBWorldOpts = {}): FakePostgrest {
    const fake = makeFakePostgrest();
    seedBandBWorld(fake, opts);
    return fake;
}

const sorted = (ids: string[]) => [...ids].sort();
const ORG_BOOKINGS = sorted([BK.op, BK.requested, BK.own, BK.hiddenOp, BK.crew, BK.span]);
const MINE_BOOKINGS = sorted([BK.op, BK.requested, BK.own]);
const ORG_LOANS = sorted([LN.lentToMember, LN.out, LN.overdue]);
const INTAKES = sorted([RUN.intake, RUN.span]);
const ALL_RUNS = sorted([RUN.intake, RUN.closed, RUN.draft, RUN.cancelled, RUN.span, RUN.finished, RUN.archived]);
type Want = { booking?: string[]; loan?: string[]; run?: string[] };

/** The ids each viewer reads in each scope, sorted; a kind missing from a scope's entry is absent there. */
export const BANDB_EXPECTED: Record<BandBViewerKey, Record<'mine' | 'unit' | 'org', Want | 'refused'>> = {
    // The member's completed run of a course since archived stays in their week (its row links Learning, never the course).
    member: { mine: { booking: MINE_BOOKINGS, loan: sorted([LN.out, LN.overdue, LN.lentToMember]), run: sorted([RUN.intake, RUN.archived]) }, unit: {}, org: { run: INTAKES } },
    // The dispatcher's completed enrolment on Monday's finished run stays in their week.
    dispatcher: { mine: { booking: [], loan: [LN.out], run: [RUN.finished] }, unit: {}, org: { run: INTAKES } },
    admin: { mine: { booking: [], loan: [], run: [] }, unit: {}, org: { booking: ORG_BOOKINGS, loan: ORG_LOANS, run: ALL_RUNS } },
    recruiter: { mine: { run: [] }, unit: {}, org: { run: INTAKES } },
    noRoster: { mine: { booking: [], loan: [], run: [RUN.span] }, unit: 'refused', org: { run: INTAKES } },
    sponsorPlain: { mine: { booking: [], loan: [] }, unit: {}, org: {} },
    sponsorProbation: { mine: { run: sorted([RUN.closed, RUN.draft]) }, unit: {}, org: { run: ALL_RUNS } },
};


/** The ids each viewer reads, sorted; a kind missing is absent. */
type WantB2 = { interview?: string[]; onboarding?: string[]; milestone?: string[] };
const ORG_INTERVIEWS = sorted([IV.lead, IV.panel, IV.own, IV.caseFile, IV.recused, IV.party, IV.selfPanel]);
const ORG_TRACKS = sorted([TR.own, TR.sponsored, TR.plain, TR.departed, TR.client]);
export const BANDB2_EXPECTED: Record<BandBViewerKey, Record<'mine' | 'unit' | 'org', WantB2 | 'refused'>> = {
    member: {
        mine: { interview: sorted([IV.panel, IV.own]), onboarding: [TR.own], milestone: sorted(['1:delivered', '1:received', '2:delivered', '3:received', '4:done']) },
        // The org's milestones are absent to a member who may not act for the org.
        unit: {}, org: {},
    },
    dispatcher: { mine: { interview: sorted([IV.lead, IV.panel]), onboarding: [], milestone: ['9:done'] }, unit: {}, org: {} },
    admin: {
        mine: { interview: [IV.caseFile], onboarding: [], milestone: [] },
        unit: {}, org: { interview: ORG_INTERVIEWS, onboarding: ORG_TRACKS, milestone: sorted(['5:delivered', '5:unwound']) },
    },
    recruiter: { mine: { interview: [IV.own], onboarding: [] }, unit: {}, org: { interview: ORG_INTERVIEWS, onboarding: ORG_TRACKS } },
    noRoster: { mine: { interview: [], onboarding: [] }, unit: 'refused', org: {} },
    sponsorPlain: { mine: { interview: [], onboarding: [] }, unit: {}, org: {} },
    sponsorProbation: { mine: { interview: [IV.lead], onboarding: [TR.sponsored] }, unit: {}, org: {} },
};

export { CLIENT_ROLE_ID, WINDOW };
