// `people_ops_setup` (hr:admin, the map's gate): what the console's People pages edit. The org's settings (the
// column defaults, marked not stored, when the org has no row yet; the two versions the editors compare-and-set on;
// the chain-of-command recusal scope, the whole chain when unset), the pipeline, the live checklist and the
// interview protocols with their questions. Strict.

import { supabase } from '../common.js';
import {
    CASE_SLA_DAYS, DECLINE_COOLDOWN_DAYS, DEFAULT_CASE_TIERS, PROBATION_DAYS, type CaseKind, type CaseTier,
} from '../../peopleOps.js';
import { chunks, oneOf, requireOrg, rowsOf } from './common.js';
import { readStages, type PipelineStageRow } from './recruitment.js';
import { readChecklist, type ChecklistItemRow } from './onboarding.js';
import { readRecusalScope } from '../recusal.js';
import type { RecusalScope } from '../../recusalWords.js';

export const PROTOCOLS_MAX = 200;
const SETTINGS_SELECT = 'sponsorship_mode, decline_cooldown_days, openings_model, probation_days, case_sla_days, '
    + 'default_tier_application, default_tier_vetting, default_tier_transfer, default_tier_conduct, default_tier_ban_appeal, '
    + 'version, pipeline_version, updated_at';

export interface PeopleOpsSettings {
    stored: boolean;
    sponsorshipMode: string;
    declineCooldownDays: number;
    openingsModel: string;
    probationDays: number;
    caseSlaDays: number;
    defaultTiers: Record<CaseKind, CaseTier | string>;
    /** The chain-of-command recusal scope (lib/recusalWords.ts): 'chain' unless the org chose 'direct'. Saved on `version`. */
    recusalScope: RecusalScope;
    version: number;
    pipelineVersion: number;
    updatedAt: string | null;
}
export interface ProtocolRow { id: number; name: string; description: string | null; updatedAt: string; questions: Array<{ id: number; text: string; order: number }> }
export interface PeopleOpsSetup { settings: PeopleOpsSettings; stages: PipelineStageRow[]; checklist: ChecklistItemRow[]; protocols: ProtocolRow[] }

const DEFAULTS: PeopleOpsSettings = Object.freeze({
    stored: false,
    sponsorshipMode: 'not_required',
    declineCooldownDays: DECLINE_COOLDOWN_DAYS.fallback,
    openingsModel: 'named',
    probationDays: PROBATION_DAYS.fallback,
    caseSlaDays: CASE_SLA_DAYS.fallback,
    defaultTiers: { ...DEFAULT_CASE_TIERS },
    recusalScope: 'chain',
    version: 0,
    pipelineVersion: 0,
    updatedAt: null,
});

async function readSettings(organizationId: string): Promise<PeopleOpsSettings> {
    const [read, recusalScope] = await Promise.all([
        supabase.from('hr_settings').select(SETTINGS_SELECT).eq('organization_id', organizationId).maybeSingle(),
        readRecusalScope(organizationId),
    ]);
    const r = oneOf<Record<string, unknown>>(read, 'the People Ops settings');
    if (!r) return { ...DEFAULTS, defaultTiers: { ...DEFAULTS.defaultTiers }, recusalScope };
    return {
        stored: true,
        sponsorshipMode: String(r.sponsorship_mode),
        declineCooldownDays: Number(r.decline_cooldown_days),
        openingsModel: String(r.openings_model),
        probationDays: Number(r.probation_days),
        caseSlaDays: Number(r.case_sla_days),
        defaultTiers: {
            application: String(r.default_tier_application), vetting: String(r.default_tier_vetting),
            transfer: String(r.default_tier_transfer), conduct: String(r.default_tier_conduct),
            ban_appeal: String(r.default_tier_ban_appeal),
        },
        recusalScope,
        version: Number(r.version),
        pipelineVersion: Number(r.pipeline_version),
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : null,
    };
}

async function readProtocols(organizationId: string): Promise<ProtocolRow[]> {
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_interview_templates')
        .select('id, name, description, updated_at')
        .eq('organization_id', organizationId)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .limit(PROTOCOLS_MAX + 1), 'the interview protocols');
    if (rows.length > PROTOCOLS_MAX) throw new Error('readProtocols: the protocols are past their ceiling');
    const questions = new Map<number, Array<{ id: number; text: string; order: number }>>();
    // hr_interview_questions has no organization_id: it is read only under template ids this org's read returned.
    for (const ids of chunks(rows.map((r) => Number(r.id)))) {
        const found = rowsOf<{ id: number; template_id: number; question_text: string; order_index: number }>(await supabase.from('hr_interview_questions')
            .select('id, template_id, question_text, order_index')
            .in('template_id', ids)
            .order('template_id', { ascending: true })
            .order('order_index', { ascending: true })
            .limit(1000), 'the protocols\' questions');
        if (found.length >= 1000) throw new Error('readProtocols: too many questions to read whole');
        for (const q of found) questions.set(q.template_id, [...(questions.get(q.template_id) ?? []), { id: q.id, text: q.question_text, order: q.order_index }]);
    }
    return rows.map((r) => ({
        id: Number(r.id), name: String(r.name ?? ''), description: typeof r.description === 'string' ? r.description : null,
        updatedAt: String(r.updated_at), questions: questions.get(Number(r.id)) ?? [],
    }));
}

export async function readPeopleOpsSetup(organizationId: string): Promise<PeopleOpsSetup> {
    requireOrg('readPeopleOpsSetup', organizationId);
    const [settings, stages, checklist, protocols] = await Promise.all([
        readSettings(organizationId), readStages(organizationId), readChecklist(organizationId), readProtocols(organizationId),
    ]);
    return { settings, stages, checklist, protocols };
}
