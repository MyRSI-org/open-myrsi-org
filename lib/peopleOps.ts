// Pure: no database, no clock, no I/O.

const oneOf = <T extends string>(list: readonly T[]) => (v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v);

// ── The case table (hr_applications) ─────────────────────────────────────────────

/** hr_applications_kind_check: the five kinds of case. */
export const CASE_KINDS = ['application', 'transfer', 'vetting', 'conduct', 'ban_appeal'] as const;
export type CaseKind = typeof CASE_KINDS[number];
export const isCaseKind = oneOf(CASE_KINDS);

/** The kinds that run on a ladder (hr_applications_ladder_check); an application runs on the org's pipeline. */
export type LadderKind = Exclude<CaseKind, 'application'>;

/** hr_applications_ladder_check: each ladder kind's rungs, in order. */
export const CASE_LADDERS: Readonly<Record<LadderKind, readonly string[]>> = Object.freeze({
    transfer: Object.freeze(['requested', 'losing_unit', 'gaining_unit']),
    vetting: Object.freeze(['requested', 'references_out', 'panel', 'sign_off']),
    conduct: Object.freeze(['reported', 'statement_taken', 'finding', 'with_court']),
    ban_appeal: Object.freeze(['submitted', 'in_review']),
});

/** True when `stage` is a rung of `kind`'s ladder. An application has no ladder: always false. */
export function isLadderStage(kind: CaseKind, stage: unknown): boolean {
    if (kind === 'application' || typeof stage !== 'string') return false;
    return CASE_LADDERS[kind].includes(stage);
}

/** The conduct rung a case waits on while the court has it (Justice contract item 3). */
export const COURT_LADDER_STAGE = 'with_court' as const;

/** hr_applications_court_check: the conduct rungs a case may be sent to the court from (and returned to). */
export const COURT_FROM_STAGES = ['reported', 'statement_taken', 'finding'] as const;
export type CourtFromStage = typeof COURT_FROM_STAGES[number];

/**
 * The rungs hr:move_case_stage moves a case between, one at a time either way; a vetting case's whole ladder, and a conduct
 * case's first two (the finding and the court keep their own acts). Every other kind moves by its own.
 */
export const STAGE_MOVE_RUNGS: Readonly<Partial<Record<LadderKind, readonly string[]>>> = Object.freeze({
    vetting: CASE_LADDERS.vetting,
    conduct: Object.freeze(['reported', 'statement_taken']),
});

/** Where hr:move_case_stage may take a case at `stage`: the rung after and the rung before (null where it may not). */
export function stageMovesOf(kind: string, stage: string | null): { next: string | null; previous: string | null } {
    const rungs = (STAGE_MOVE_RUNGS as Readonly<Record<string, readonly string[] | undefined>>)[kind];
    const at = rungs && stage !== null ? rungs.indexOf(stage) : -1;
    if (!rungs || at < 0) return { next: null, previous: null };
    return { next: rungs[at + 1] ?? null, previous: at > 0 ? rungs[at - 1] : null };
}

/** hr_applications_outcome_check: every outcome, in the CHECK's order. */
export const CASE_OUTCOMES = [
    'accepted', 'declined', 'withdrawn', 'on_hold', 'closed', 'referred_command', 'upheld', 'not_upheld',
    'upheld_no_sanction', 'granted', 'refused', 'deferred', 'posted', 'appeal_upheld', 'appeal_declined',
    'referred_court',
] as const;
export type CaseOutcome = typeof CASE_OUTCOMES[number];
export const isCaseOutcome = oneOf(CASE_OUTCOMES);

/** "Decided by judgment": terminal, a conduct case only (hr_applications_court_check; Justice contract item 3). */
export const COURT_OUTCOME = 'referred_court' as const;

/** hr_record_finding's three findings, and the two that write a conduct entry. */
export const FINDING_OUTCOMES = ['upheld', 'not_upheld', 'upheld_no_sanction'] as const;
export type FindingOutcome = typeof FINDING_OUTCOMES[number];
export const UPHELD_OUTCOMES = ['upheld', 'upheld_no_sanction'] as const;

/** hr_applications_sensitivity_check: the tiers, lowest first. A tier is only ever raised. */
export const CASE_TIERS = ['routine', 'restricted', 'sealed'] as const;
export type CaseTier = typeof CASE_TIERS[number];
export const isCaseTier = oneOf(CASE_TIERS);

/** hr_raise_sensitivity / the raise-only trigger: a move to `to` is a raise only when it is strictly higher. */
export function isTierRaise(from: CaseTier, to: CaseTier): boolean {
    return CASE_TIERS.indexOf(to) > CASE_TIERS.indexOf(from);
}

/** hr_applications_source_check. */
export const CASE_SOURCES = ['discord', 'public_page', 'nomination', 'walk_in', 'member', 'unknown'] as const;
export type CaseSource = typeof CASE_SOURCES[number];

/** hr_applications_origin_check: who opened a case; `origin_id` is 1 to 64 characters and only beside an origin. */
export const CASE_ORIGINS = ['self', 'staff', 'lead', 'hr_case', 'judgment'] as const;
export type CaseOrigin = typeof CASE_ORIGINS[number];
export const ORIGIN_ID_MAX = 64;

/** hr_applications_sponsorship_check: where a sponsorship stands on one application. */
export const SPONSORSHIP_STATES = ['none', 'referred', 'recommended', 'asked', 'accepted', 'declined'] as const;
export type SponsorshipState = typeof SPONSORSHIP_STATES[number];

/** hr_applications_outcome_words_check: the decider's reason and the line the applicant or appellant reads. */
export const OUTCOME_REASON_MAX = 500;
export const OUTCOME_SHOWN_MAX = 280;

// ── The case log (hr_application_logs) ───────────────────────────────────────────

/** hr_application_logs_entry_kind_check. */
export const ENTRY_KINDS = ['note', 'statement', 'response', 'link', 'stage', 'decision', 'system', 'break_glass'] as const;
export type EntryKind = typeof ENTRY_KINDS[number];

/** hr_application_logs_named_check: 1 to 10 members named on one entry (null when none). */
export const NAMED_IDS_MAX = 10;

/** hr_application_logs_link_check: a typed id, never a copy. */
export const LINK_SOURCE_PATTERN = /^[a-z][a-z_]{0,39}$/;
export const LINK_ID_MAX = 64;

/**
 * What the composer's Link entry may point at (evidence is linked, never copied), each by its uuid. The writer reads the
 * record in the org before it writes the line (lib/db/hrCases.ts addCaseEntry); the court's own lines (`government_case`,
 * `judgment`) are written by the court states, never the composer.
 */
export const CASE_LINK_SOURCES = ['operation', 'intel_report', 'intel_subject', 'hr_case'] as const;
export type CaseLinkSource = typeof CASE_LINK_SOURCES[number];
export const isCaseLinkSource = oneOf(CASE_LINK_SOURCES);

/**
 * The log lock: an entry's content is fixed this many minutes after it was written, and its time, case, org and author
 * never change (P0001 entry_locked); only edited_at stays open.
 */
export const ENTRY_LOCK_MINUTES = 15;

// ── Who is on a case, break glass and the override ───────────────────────────────

/** hr_case_access_reasons_check. */
export const ACCESS_REASON_MAX = 500;
/** hr_case_glass_reason_check: a typed reason of 20 to 500 characters (the 20 counted trimmed). */
export const GLASS_REASON_MIN = 20;
export const GLASS_REASON_MAX = 500;
/** hr_case_overrides_reason_check. */
export const OVERRIDE_REASON_MAX = 500;

/** True when `reason` is a break-glass reason the CHECK admits. */
export function glassReasonOk(reason: unknown): boolean {
    return typeof reason === 'string' && reason.trim().length >= GLASS_REASON_MIN && reason.length <= GLASS_REASON_MAX;
}

// ── Settings (hr_settings) ───────────────────────────────────────────────────────

/** hr_settings_sponsorship_mode_check. */
export const SPONSORSHIP_MODES = ['not_required', 'referral', 'recommended', 'required'] as const;
export type SponsorshipMode = typeof SPONSORSHIP_MODES[number];

/** hr_settings_openings_model_check. */
export const OPENINGS_MODELS = ['named', 'named_and_general', 'general'] as const;
export type OpeningsModel = typeof OPENINGS_MODELS[number];

/** hr_settings' day bounds and defaults. */
export const DECLINE_COOLDOWN_DAYS = Object.freeze({ min: 0, max: 365, fallback: 0 });
export const PROBATION_DAYS = Object.freeze({ min: 1, max: 365, fallback: 30 });
export const CASE_SLA_DAYS = Object.freeze({ min: 1, max: 90, fallback: 7 });

/** The kinds a member files about themselves: their default tier is at most Restricted (hr_settings_default_tiers_check). */
export const SELF_FILED_KINDS = ['application', 'vetting', 'transfer', 'ban_appeal'] as const;

/** hr_settings' default tier per kind, as the columns default. */
export const DEFAULT_CASE_TIERS: Readonly<Record<CaseKind, CaseTier>> = Object.freeze({
    application: 'routine', transfer: 'routine', vetting: 'restricted', conduct: 'routine', ban_appeal: 'restricted',
});

/** The tiers an org may choose as `kind`'s default: Sealed only for a staff-opened kind (conduct). */
export function defaultTierChoices(kind: CaseKind): readonly CaseTier[] {
    return (SELF_FILED_KINDS as readonly string[]).includes(kind) ? ['routine', 'restricted'] : CASE_TIERS;
}

// ── The pipeline (hr_pipeline_stages, hr_set_pipeline) ───────────────────────────

/** hr_pipeline_stages_stage_type_check: five types, free names. */
export const STAGE_TYPES = ['review', 'screening', 'conversation', 'decision', 'trial'] as const;
export type StageType = typeof STAGE_TYPES[number];
/** hr_set_pipeline: between the first (review) and the last (decision) stage, these types only. */
export const MIDDLE_STAGE_TYPES = ['screening', 'conversation', 'trial'] as const;

export const PIPELINE_STAGES = Object.freeze({ min: 2, max: 10 });
export const STAGE_NAME_MAX = 40;
export const STAGE_DUE_DAYS = Object.freeze({ min: 1, max: 365 });

export interface PipelineStageDraft {
    id?: string | null;
    name: string;
    stageType: StageType;
    dueDays?: number | null;
}

/** hr_set_pipeline's refusal details, in the order it checks them. */
export type PipelineProblem = 'stage_count' | 'name' | 'name_taken' | 'stage_type' | 'due_days' | 'stage_id';

/**
 * hr_set_pipeline's rules before the database: 2 to 10 stages; names 1 to 40 trimmed, unique whatever the case; the
 * first review, the last decision, the middle screening, conversation or trial; due days a whole 1 to 365 or none;
 * an id named once. Null when the list would be written. (Whether a removed stage holds an open card, and whether an
 * id is the org's, only the function can say.)
 */
export function pipelineProblem(stages: readonly PipelineStageDraft[]): PipelineProblem | null {
    const n = stages.length;
    if (n < PIPELINE_STAGES.min || n > PIPELINE_STAGES.max) return 'stage_count';
    const names = new Set<string>();
    const ids = new Set<string>();
    for (let i = 0; i < n; i++) {
        const s = stages[i];
        const name = typeof s.name === 'string' ? s.name.trim() : '';
        if (name.length < 1 || name.length > STAGE_NAME_MAX) return 'name';
        if (names.has(name.toLowerCase())) return 'name_taken';
        names.add(name.toLowerCase());
        const type = s.stageType;
        const typeOk = i === 0 ? type === 'review'
            : i === n - 1 ? type === 'decision'
                : (MIDDLE_STAGE_TYPES as readonly string[]).includes(type);
        if (!typeOk) return 'stage_type';
        if (s.dueDays !== undefined && s.dueDays !== null
            && (!Number.isInteger(s.dueDays) || s.dueDays < STAGE_DUE_DAYS.min || s.dueDays > STAGE_DUE_DAYS.max)) return 'due_days';
        if (s.id !== undefined && s.id !== null) {
            if (ids.has(s.id)) return 'stage_id';
            ids.add(s.id);
        }
    }
    return null;
}

/**
 * The three presets: apply and accept (2), standard (4), full kit (7). Each type is one hr_set_pipeline admits.
 * Standard is the pipeline 028 seeds for an org with no applications.
 */
export type PipelinePreset = 'minimal' | 'standard' | 'full';
const stagesOf = (...list: [string, StageType][]): readonly PipelineStageDraft[] =>
    Object.freeze(list.map(([name, stageType]) => Object.freeze({ name, stageType })));
export const PIPELINE_PRESETS: Readonly<Record<PipelinePreset, readonly PipelineStageDraft[]>> = Object.freeze({
    minimal: stagesOf(['Applied', 'review'], ['Decided', 'decision']),
    standard: stagesOf(['Applied', 'review'], ['Read', 'screening'], ['Chat', 'conversation'], ['Decided', 'decision']),
    full: stagesOf(['Applied', 'review'], ['Screening', 'screening'], ['Interview', 'conversation'], ['Panel', 'conversation'],
        ['Flying with us', 'trial'], ['Debrief', 'conversation'], ['Decided', 'decision']),
});

// ── Vacancies, positions, onboarding, transfers, holdings, departures ────────────

/** hr_job_postings_vacancy_check. */
export const VACANCY_MODES = ['open', 'nomination'] as const;
export const VACANCY_COMMITMENT_MAX = 120;
export const VACANCY_READER_LABEL_MAX = 60;

/** personnel_positions_want_check. */
export const POSITION_ADVERTISE = ['none', 'internal', 'external', 'both'] as const;
export type PositionAdvertise = typeof POSITION_ADVERTISE[number];

/** hr_onboarding_checklist_items_label_check. */
export const CHECKLIST_LABEL_MAX = 80;

/** hr_onboarding_tracks_verdict_check; the extension's and the verdict's reasons. */
export const TRACK_VERDICTS = ['confirm', 'part_ways'] as const;
export type TrackVerdict = typeof TRACK_VERDICTS[number];
export const TRACK_REASON_MAX = 500;

/** hr_transfer_requests_answers_check: a lead's (or HR's) answer at the losing or gaining stage. */
export const TRANSFER_ANSWERS = ['approved', 'declined'] as const;
export const TRANSFER_REASON_MAX = 500;

/** user_hr_position_history_reason_check. */
export const HOLDING_REASON_MAX = 500;

/** users_departure_check: the departure reason (staff only). */
export const DEPARTURE_REASON_MAX = 500;

/**
 * What a deleted account no longer holds that names the person — the RSI handle (NOT NULL, so emptied), a handle change in
 * flight and its code, and the display name. One set: deleteUser clears it going forward and the uplift step
 * personnel.deleted_handles cleared it for accounts deleted before v16. The Discord id stays (the relink key).
 */
export const DELETED_ACCOUNT_CLEARS = Object.freeze({
    rsi_handle: '', rsi_handle_pending: null, rsi_verification_code: null, display_name: null,
} as const);

/** The writer's list takes each when its slice first writes it. */
export const RECORD_EVENT_KINDS_028 = ['conduct_withdrawn', 'departure', 'rejoin', 'probation', 'clearance'] as const;

// ── Permissions ──────────────────────────────────────────────────────────────────

/** Casework: the HR ladder's floor (hr:recruiter ⇐ hr:manager ⇐ hr:admin). Justice contract item 2. */
export const PEOPLE_OPS_CASEWORK_PERMISSION = 'hr:recruiter' as const;
/** Open a sealed case with a reason; also receives Refer to command. */
export const BREAK_GLASS_PERMISSION = 'hr:case:break_glass' as const;
/** Act on a case you are recused from, with a reason; never a party. */
export const OVERRIDE_RECUSAL_PERMISSION = 'hr:case:override_recusal' as const;
/** Record a departure, which ends a member's access. */
export const RECORD_DEPARTURE_PERMISSION = 'personnel:record_departure' as const;
/** The appeal's reader and decider with People Ops on or off. */
export const BAN_APPEAL_PERMISSION = 'admin:user:ban' as const;
/** What a stale tab is told for a retired People Ops subset (410, api/query.ts RETIRED_SUBSETS). */
export const PEOPLE_OPS_RETIRED_SUBSET_WORDS = 'People Ops was updated. Reload to see it.';

/** 028's three new permissions: never office-granted (lib/officeGrants.ts NEVER_OFFICE_GRANTABLE), never Client. */
export const PEOPLE_OPS_NEW_PERMISSIONS = [BREAK_GLASS_PERMISSION, OVERRIDE_RECUSAL_PERMISSION, RECORD_DEPARTURE_PERMISSION] as const;
