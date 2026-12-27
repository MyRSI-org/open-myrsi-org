/**
 * The console's People setup pages: what `people_ops_setup` answers, landed strictly, and the pure rules the three
 * pages share. No React.
 *
 * Every writer here is hr:admin (re-checked in each writer) and every one is a compare-and-set: the settings and the
 * checklist on `hr_settings.version` (409 STALE_SETTINGS), the stages on `pipeline_version` (409 STALE_PIPELINE), a
 * protocol on its `updated_at` (409 STALE_PROTOCOL). A stale answer drops the draft, reads again and says so.
 */
import {
    CASE_KINDS, CASE_SLA_DAYS, DECLINE_COOLDOWN_DAYS, MIDDLE_STAGE_TYPES, OPENINGS_MODELS, PIPELINE_PRESETS, PIPELINE_STAGES, PROBATION_DAYS,
    SPONSORSHIP_MODES, STAGE_DUE_DAYS, STAGE_NAME_MAX, defaultTierChoices, pipelineProblem,
    type CaseKind, type CaseTier, type OpeningsModel, type PipelinePreset, type PipelineProblem, type SponsorshipMode, type StageType,
} from '../../../../../../lib/peopleOps';
import { RECUSAL_SCOPES, type RecusalScope } from '../../../../../../lib/recusalWords';

export interface SetupSettings {
    stored: boolean;
    sponsorshipMode: SponsorshipMode;
    declineCooldownDays: number;
    openingsModel: OpeningsModel;
    probationDays: number;
    caseSlaDays: number;
    defaultTiers: Record<CaseKind, CaseTier>;
    /** The chain-of-command recusal scope People Ops casework runs (Whole chain unless the org chose Direct lead only). */
    recusalScope: RecusalScope;
    version: number;
    pipelineVersion: number;
}
export interface SetupStage { id: string; name: string; stageType: StageType; dueDays: number | null }
export interface SetupChecklistItem { id: string; label: string }
export interface SetupProtocol { id: number; name: string; description: string | null; updatedAt: string; questions: Array<{ id: number; text: string }> }
export interface PeopleSetup { settings: SetupSettings; stages: SetupStage[]; checklist: SetupChecklistItem[]; protocols: SetupProtocol[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** `people_ops_setup`, landed; null when the answer is not that shape (the page says it could not load, never a default). */
export function landPeopleSetup(raw: unknown): PeopleSetup | null {
    const body = isObj(raw) ? raw.peopleOpsSetup : null;
    if (!isObj(body) || !isObj(body.settings) || !Array.isArray(body.stages) || !Array.isArray(body.checklist) || !Array.isArray(body.protocols)) return null;
    const s = body.settings;
    if (!oneOf(SPONSORSHIP_MODES, s.sponsorshipMode) || !oneOf(OPENINGS_MODELS, s.openingsModel) || !whole(s.declineCooldownDays)
        || !whole(s.probationDays) || !whole(s.caseSlaDays) || !whole(s.version) || !whole(s.pipelineVersion) || !isObj(s.defaultTiers)
        // The server reads the scope strictly and always sends it: an answer without one is not drawn as Whole chain.
        || !oneOf(RECUSAL_SCOPES, s.recusalScope)) return null;
    const tiers = {} as Record<CaseKind, CaseTier>;
    for (const kind of CASE_KINDS) {
        const t = s.defaultTiers[kind];
        if (!oneOf(defaultTierChoices(kind), t)) return null;
        tiers[kind] = t;
    }
    const stages: SetupStage[] = [];
    for (const r of body.stages) {
        if (!isObj(r) || typeof r.id !== 'string' || typeof r.name !== 'string' || !oneOf(['review', 'screening', 'conversation', 'decision', 'trial'] as const, r.stageType)) return null;
        stages.push({ id: r.id, name: r.name, stageType: r.stageType, dueDays: whole(r.dueDays) ? r.dueDays : null });
    }
    const checklist: SetupChecklistItem[] = [];
    for (const r of body.checklist) {
        if (!isObj(r) || typeof r.id !== 'string' || typeof r.label !== 'string') return null;
        checklist.push({ id: r.id, label: r.label });
    }
    const protocols: SetupProtocol[] = [];
    for (const r of body.protocols) {
        if (!isObj(r) || !whole(r.id) || typeof r.name !== 'string' || typeof r.updatedAt !== 'string' || !Array.isArray(r.questions)) return null;
        protocols.push({
            id: r.id, name: r.name, description: typeof r.description === 'string' ? r.description : null, updatedAt: r.updatedAt,
            questions: r.questions.filter((q): q is { id: number; text: string } => isObj(q) && whole(q.id) && typeof q.text === 'string')
                .map((q) => ({ id: q.id, text: q.text })),
        });
    }
    return {
        settings: {
            stored: s.stored === true, sponsorshipMode: s.sponsorshipMode, declineCooldownDays: s.declineCooldownDays, openingsModel: s.openingsModel,
            probationDays: s.probationDays, caseSlaDays: s.caseSlaDays, defaultTiers: tiers, recusalScope: s.recusalScope, version: s.version, pipelineVersion: s.pipelineVersion,
        },
        stages, checklist, protocols,
    };
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────

export const STAGE_TYPE_WORDS: Readonly<Record<StageType, string>> = Object.freeze({
    review: 'Review', screening: 'Screening', conversation: 'Conversation', decision: 'Decision', trial: 'Trial',
});
export const STAGE_TYPE_SENTENCE: Readonly<Record<StageType, string>> = Object.freeze({
    review: 'Application review.',
    screening: 'Background checks. Results are hidden from the applicant.',
    conversation: 'Interview.',
    decision: 'Accept or decline with a reason.',
    trial: 'Trial period.',
});
/** The three presets, as 6a's cards say them. */
export const PRESET_WORDS: Readonly<Record<PipelinePreset, { title: string; size: string }>> = Object.freeze({
    minimal: { title: 'Apply and accept', size: 'For small orgs (about 9).' },
    standard: { title: 'Standard', size: 'For orgs of 20 to 60.' },
    full: { title: 'Full kit', size: 'For orgs of 100 or more.' },
});
/** Sponsorship's four modes. */
export const SPONSORSHIP_WORDS: Readonly<Record<SponsorshipMode, { title: string; sentence: string }>> = Object.freeze({
    not_required: { title: 'Not required', sentence: 'No sponsor field.' },
    referral: { title: 'Referral', sentence: 'Optional sponsor field. The sponsor is notified.' },
    recommended: { title: 'Recommended', sentence: 'Applications without a sponsor are flagged to recruiters.' },
    required: { title: 'Required', sentence: 'The sponsor must accept before the application is sent. Stated on your Openings page.' },
});
/** The openings model. */
export const OPENINGS_WORDS: Readonly<Record<OpeningsModel, { title: string; sentence: string }>> = Object.freeze({
    named: { title: 'Named vacancies only', sentence: 'Applications must name a vacancy.' },
    named_and_general: { title: 'Vacancies and general', sentence: 'Apply for a vacancy or to join.' },
    general: { title: 'General only', sentence: 'No vacancy field.' },
});
export const CASE_KIND_WORDS: Readonly<Record<CaseKind, string>> = Object.freeze({
    application: 'Applications', transfer: 'Transfers', vetting: 'Vetting', conduct: 'Conduct', ban_appeal: 'Ban appeals',
});
export const TIER_WORDS: Readonly<Record<CaseTier, string>> = Object.freeze({ routine: 'Routine', restricted: 'Restricted', sealed: 'Sealed' });

/** hr_set_pipeline's refusals before the database, in its words (lib/db/hrRecruitment.ts RECRUITMENT_WORDS.pipeline). */
export const PIPELINE_PROBLEM_WORDS: Readonly<Record<PipelineProblem, string>> = Object.freeze({
    stage_count: `${PIPELINE_STAGES.min} to ${PIPELINE_STAGES.max} stages required.`,
    name: `Stage names are 1 to ${STAGE_NAME_MAX} characters.`,
    name_taken: 'Stage names must be unique.',
    stage_type: 'The first stage must be a review and the last a decision, with screens, interviews or trials between.',
    due_days: `Stage length is ${STAGE_DUE_DAYS.min} to ${STAGE_DUE_DAYS.max} days, or empty.`,
    stage_id: 'A stage is listed twice.',
});

export const STALE_SETTINGS_WORDS = 'These settings were changed by someone else and have been reloaded. Reapply your change.';
export const STALE_PIPELINE_WORDS = 'The stages were changed by someone else and have been reloaded. Reapply your change.';
export const STALE_PROTOCOL_WORDS = 'This protocol was changed by someone else and has been reloaded. Reapply your change.';

/** A whole number of days within its bounds, from a field's text; undefined when it is not one. */
export function daysOf(text: string, bounds: { min: number; max: number }): number | undefined {
    const t = text.trim();
    if (!/^[0-9]{1,4}$/.test(t)) return undefined;
    const n = Number(t);
    return n >= bounds.min && n <= bounds.max ? n : undefined;
}
export const COOLDOWN_BOUNDS = DECLINE_COOLDOWN_DAYS;
export const PROBATION_BOUNDS = PROBATION_DAYS;
export const SLA_BOUNDS = CASE_SLA_DAYS;

// ── The stage table ───────────────────────────────────────────────────────────────────────────────────

/** A stage in the editor: a new one has no id until the server gives it one. */
export interface StageDraft { key: string; id: string | null; name: string; stageType: StageType; dueText: string }

export const draftOfStages = (stages: readonly SetupStage[]): StageDraft[] =>
    stages.map((s) => ({ key: s.id, id: s.id, name: s.name, stageType: s.stageType, dueText: s.dueDays === null ? '' : String(s.dueDays) }));

/** The middle stage types a stage between the locked two may take. */
export const MIDDLE_TYPES: readonly StageType[] = MIDDLE_STAGE_TYPES;

/** The locks: the first and the last stage keep their places; only the ones between move. */
export const isLockedAt = (index: number, count: number): boolean => index === 0 || index === count - 1;

/** Move the stage at `index` by one place; null when it may not move there (a lock, or the end of the list). */
export function moveStage(list: readonly StageDraft[], index: number, step: -1 | 1): StageDraft[] | null {
    const to = index + step;
    if (isLockedAt(index, list.length) || to <= 0 || to >= list.length - 1) return null;
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(to, 0, item);
    return next;
}

/** Drop the dragged stage at the target's place (between the locks only); null when nothing moves. */
export function dropStage(list: readonly StageDraft[], fromKey: string, toKey: string): StageDraft[] | null {
    const from = list.findIndex((s) => s.key === fromKey);
    const to = list.findIndex((s) => s.key === toKey);
    if (from < 0 || to < 0 || from === to || isLockedAt(from, list.length) || isLockedAt(to, list.length)) return null;
    const next = [...list];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    return next;
}

/** The stages as hr:set_pipeline takes them, or the first problem with them. */
export function stagesPayload(list: readonly StageDraft[]): { stages: Array<{ id?: string; name: string; stageType: StageType; dueDays: number | null }> } | { problem: PipelineProblem } {
    const stages = list.map((s) => {
        const due = s.dueText.trim() === '' ? null : daysOf(s.dueText, STAGE_DUE_DAYS);
        return { ...(s.id ? { id: s.id } : {}), name: s.name.trim(), stageType: s.stageType, dueDays: due === undefined ? -1 : due };
    });
    const problem = pipelineProblem(stages);
    return problem ? { problem } : { stages };
}

/** Is the draft the server's stages, unchanged? */
export function sameStages(list: readonly StageDraft[], stages: readonly SetupStage[]): boolean {
    if (list.length !== stages.length) return false;
    return list.every((d, i) => d.id === stages[i].id && d.name === stages[i].name && d.stageType === stages[i].stageType
        && d.dueText === (stages[i].dueDays === null ? '' : String(stages[i].dueDays)));
}

/** The preset the stages are now, if they are exactly one (names and types, in order). */
export function presetOf(stages: readonly SetupStage[]): PipelinePreset | null {
    for (const [k, p] of Object.entries(PIPELINE_PRESETS) as Array<[PipelinePreset, typeof PIPELINE_PRESETS[PipelinePreset]]>) {
        if (p.length === stages.length && p.every((s, i) => s.name === stages[i].name && s.stageType === stages[i].stageType)) return k;
    }
    return null;
}

// ── A refusal ─────────────────────────────────────────────────────────────────────────────────────────

/** The refusal's code, when it carries one (409 STALE_SETTINGS, STALE_PIPELINE, STAGE_IN_USE, PROTOCOL_IN_USE …). */
export function setupCode(err: unknown): string | null {
    const code = (err as { code?: unknown } | null)?.code ?? (err as { body?: { code?: unknown } } | null)?.body?.code;
    return typeof code === 'string' && code ? code : null;
}

/** The server's own words for a refused write (its JSON body's message, else the error's, without the support ref). */
export function setupWords(err: unknown, fallback: string): string {
    const body = (err as { body?: { message?: unknown } } | null)?.body?.message;
    if (typeof body === 'string' && body.trim()) return body.trim();
    const message = err instanceof Error ? err.message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() : '';
    return message || fallback;
}
