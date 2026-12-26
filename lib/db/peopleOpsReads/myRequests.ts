// `people_my_requests`: the viewer's own requests, self only (the server takes no subject from the request): the cases
// they filed themselves (origin self: an application, a transfer, a clearance, a ban appeal), open, and those decided in
// the last year. Their own view: the stage, the holder, the outcome and the line they are shown, the reapply date; never
// the tier, a reason meant for staff, the log or the access list. Strict; each list's meta rides because its filter is
// all SQL. Each row says what was asked (`title`; a transfer's units, the clearance level asked, the opening applied to)
// and an open application its next interview's time (`interviewAt`).

import { supabase } from '../common.js';
import { listMetaOf } from '../../listMeta.js';
import type { ListMeta } from '../../../types.js';
import { chunks, isId, requireOrg, rowsOf } from './common.js';
import { readStages, type PipelineStageRow } from './recruitment.js';
import { atPace, type ReadPace } from '../readPace.js';

export const MY_REQUESTS_MAX = 100;
const CLOSED_WINDOW_DAYS = 365;

const OWN_SELECT = 'id, kind, ladder_stage, stage_id, outcome, outcome_shown, assigned_recruiter_id, vacancy_id, reapply_after, created_at, decided_at';

export interface MyRequestRow {
    id: string;
    kind: string;
    ladderStage: string | null;
    stageId: string | null;
    outcome: string | null;
    outcomeShown: string | null;
    holderId: number | null;
    vacancyId: string | null;
    reapplyAfter: string | null;
    createdAt: string;
    decidedAt: string | null;
    /** Null when it cannot be named. */
    title: string | null;
    /** An open application's next interview not yet held, or null. */
    interviewAt: string | null;
}
export interface MyRequests {
    open: MyRequestRow[];
    openMeta: ListMeta;
    closed: MyRequestRow[];
    closedMeta: ListMeta;
    stages: PipelineStageRow[];
}

const toRow = (r: Record<string, unknown>): MyRequestRow => ({
    id: String(r.id),
    kind: String(r.kind),
    ladderStage: typeof r.ladder_stage === 'string' ? r.ladder_stage : null,
    stageId: typeof r.stage_id === 'string' ? r.stage_id : null,
    outcome: typeof r.outcome === 'string' ? r.outcome : null,
    outcomeShown: typeof r.outcome_shown === 'string' ? r.outcome_shown : null,
    holderId: isId(r.assigned_recruiter_id) ? r.assigned_recruiter_id : null,
    vacancyId: typeof r.vacancy_id === 'string' ? r.vacancy_id : null,
    reapplyAfter: typeof r.reapply_after === 'string' ? r.reapply_after : null,
    createdAt: String(r.created_at),
    decidedAt: typeof r.decided_at === 'string' ? r.decided_at : null,
    title: null,
    interviewAt: null,
});

type Raw = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** Rows of one table by id, org-scoped, in chunks; strict. */
async function byIds(organizationId: string, table: 'units' | 'security_clearances' | 'hr_job_postings', select: string, ids: readonly (string | number)[], what: string): Promise<Map<string, Raw>> {
    const out = new Map<string, Raw>();
    for (const chunk of chunks([...new Set(ids)])) {
        const rows = rowsOf<Raw>(await supabase.from(table).select(select).eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), what);
        for (const r of rows) out.set(String(r.id), r);
    }
    return out;
}

/**
 * 1c's "what you asked": a transfer's units (from its request row), the clearance level asked (the vetting case's
 * `requestedClearanceId`, read here and never sent), an application's opening; and an open application's next interview.
 * Every read is org-scoped (an interview has no org of its own: it is read by the viewer's own org-scoped case ids).
 */
async function nameRequests(organizationId: string, open: MyRequestRow[], closed: MyRequestRow[], pace?: ReadPace): Promise<void> {
    const rows = [...open, ...closed];
    const ofKind = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.id);
    const openApplicationIds = open.filter((r) => r.kind === 'application').map((r) => r.id);

    const transfers: Raw[] = [];
    const vetting: Raw[] = [];
    const interviews: Raw[] = [];
    for (const chunk of chunks(ofKind('transfer'))) {
        transfers.push(...rowsOf<Raw>(await supabase.from('hr_transfer_requests').select('case_id, current_unit_id, target_unit_id')
            .eq('organization_id', organizationId).in('case_id', chunk).order('case_id', { ascending: true }).limit(chunk.length), 'your transfers'));
    }
    for (const chunk of chunks(ofKind('vetting'))) {
        vetting.push(...rowsOf<Raw>(await supabase.from('hr_applications').select('id, vetting_data')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length), 'your clearance requests'));
    }
    for (const chunk of chunks(openApplicationIds)) {
        interviews.push(...rowsOf<Raw>(await supabase.from('hr_interviews').select('application_id, scheduled_at')
            .in('application_id', chunk).is('completed_at', null).not('scheduled_at', 'is', null)
            .order('scheduled_at', { ascending: true }).limit(chunk.length * 4), 'your interviews'));
    }
    const askedOf = (r: Raw): number | null => {
        const v = r.vetting_data;
        const id = v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw).requestedClearanceId : null;
        return isId(id) ? id : null;
    };
    const unitIds = transfers.flatMap((t) => [t.current_unit_id, t.target_unit_id]).filter(isId);
    const levelIds = vetting.map(askedOf).filter(isId);
    const vacancyIds = rows.map((r) => r.vacancyId).filter((v): v is string => typeof v === 'string');
    const none = async (): Promise<Map<string, Raw>> => new Map<string, Raw>();
    const [units, levels, openings] = await atPace(pace, [
        unitIds.length > 0 ? () => byIds(organizationId, 'units', 'id, name', unitIds, 'the units asked for') : none,
        levelIds.length > 0 ? () => byIds(organizationId, 'security_clearances', 'id, level, name', levelIds, 'the levels asked for') : none,
        vacancyIds.length > 0 ? () => byIds(organizationId, 'hr_job_postings', 'id, title, department', vacancyIds, 'the openings applied to') : none,
    ]);
    const unitName = (id: unknown): string | null => (isId(id) ? text(units.get(String(id))?.name) : null);
    const transferOf = new Map(transfers.map((t) => [String(t.case_id), t] as const));
    const vettingOf = new Map(vetting.map((v) => [String(v.id), v] as const));
    const nextInterview = new Map<string, string>();
    for (const i of interviews) {
        const app = String(i.application_id);
        if (typeof i.scheduled_at === 'string' && !nextInterview.has(app)) nextInterview.set(app, i.scheduled_at);
    }
    for (const r of rows) {
        if (r.kind === 'transfer') {
            const t = transferOf.get(r.id);
            const to = t ? unitName(t.target_unit_id) : null;
            const from = t ? unitName(t.current_unit_id) : null;
            r.title = to === null ? null : from === null ? `To ${to}` : `${from} → ${to}`;
        } else if (r.kind === 'vetting') {
            const v = vettingOf.get(r.id);
            const asked = v ? askedOf(v) : null;
            const level = asked === null ? undefined : levels.get(String(asked));
            r.title = level ? [`L${Number(level.level)}`, text(level.name)].filter(Boolean).join(' ') : null;
        } else if (r.kind === 'application' && r.vacancyId !== null) {
            const o = openings.get(r.vacancyId);
            const title = o ? text(o.title) : null;
            const dept = o ? text(o.department) : null;
            r.title = title === null ? null : dept === null ? title : `${title} · ${dept}`;
        }
        if (r.kind === 'application' && r.decidedAt === null) r.interviewAt = nextInterview.get(r.id) ?? null;
    }
}


/** `pace`: the screens read at once (unchanged); a search passes SEQUENCED, one statement at a time, the same rows. */
export async function readMyRequests(organizationId: string, userId: number, nowMs: number = Date.now(), pace?: ReadPace): Promise<MyRequests> {
    requireOrg('readMyRequests', organizationId);
    if (!isId(userId)) throw new Error('readMyRequests: the viewer is required');
    const mine = `linked_user_id.eq.${userId},subject_user_id.eq.${userId}`;
    const since = new Date(nowMs - CLOSED_WINDOW_DAYS * 86_400_000).toISOString();
    const [openRes, closedRes, stages] = await atPace<unknown>(pace, [
        async () => supabase.from('hr_applications').select(OWN_SELECT).eq('organization_id', organizationId).eq('origin', 'self').or(mine)
            .or('outcome.is.null,outcome.eq.on_hold,outcome.eq.referred_command')
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MY_REQUESTS_MAX),
        async () => supabase.from('hr_applications').select(OWN_SELECT).eq('organization_id', organizationId).eq('origin', 'self').or(mine)
            .not('outcome', 'is', null).neq('outcome', 'on_hold').neq('outcome', 'referred_command').gte('decided_at', since)
            .order('decided_at', { ascending: false }).order('id', { ascending: false }).limit(MY_REQUESTS_MAX),
        () => readStages(organizationId),
    ]) as [{ data: unknown; error: unknown }, { data: unknown; error: unknown }, PipelineStageRow[]];
    const open = rowsOf<Record<string, unknown>>(openRes, 'your open requests').map(toRow);
    const closed = rowsOf<Record<string, unknown>>(closedRes, 'your closed requests').map(toRow);
    await nameRequests(organizationId, open, closed, pace);
    return {
        open, openMeta: listMetaOf(open, MY_REQUESTS_MAX, (r) => r.createdAt),
        closed, closedMeta: listMetaOf(closed, MY_REQUESTS_MAX, (r) => r.decidedAt),
        stages,
    };
}
