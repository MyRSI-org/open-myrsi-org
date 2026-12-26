// `people_recruitment?view=board|list` (hr:recruiter, the map's gate). The org's applications through caseAccess, never one
// about the viewer. The board reads the open ones (no outcome, or on hold; `state=held` the held ones alone), whatever else
// it is sent, so a decided application never takes its page. The list reads every application, or by `state` the open ones
// (no outcome), the held ones or the decided ones (any other outcome), the state filtered in SQL. A reader in full gets the
// card (source, vacancy, the stored match, sponsorship, when it entered its stage); a Restricted reader the row. A withheld
// application is left out and nothing counts it (readReadableOnly). So no page carries meta; `next` says a further readable
// application exists, and is only ever a row the viewer was shown. It leaves sealed for its viewer (lib/caseHandle.ts) and
// the handler takes back only a sealed one: the scan's rounds depend on where a dropped withheld row sits, so a crafted raw
// `at|id` would test a held uuid against it. Board: oldest first, a page of its ceiling, beside the org's stages. List:
// newest first, a page of the kit's size.

import { supabase } from '../common.js';
import { containsForOr } from '../../pgrest.js';
import type { CaseSource } from '../../peopleOps.js';
import {
    createdCursorOf, type CaseListRow, type CreatedCursor, type RecruitmentState, type RecruitmentView,
} from '../../peopleOpsReads.js';
import { sealCaseHandle } from '../../caseHandle.js';
import {
    CASE_LIST_SELECT, chunks, plainUuid, projectCasesAligned, quotedInstant, readReadableOnly, requireOrg, rowsOf, scoped,
    viewerOf, type CaseActor, type CaseListSource, type CaseScope,
} from './common.js';
import { readCaseScope } from './access.js';

/** The board's page (the stages' columns hold the org's open applications; past it `next` says so). */
export const RECRUITMENT_BOARD_MAX = 200;
export const RECRUITMENT_PAGE_MAX = 100;

const CARD_SELECT = 'id, source, vacancy_id, match_met, match_total, sponsorship, stage_entered_at';
const STAGE_SELECT = 'id, name, stage_type, position, due_days';

export interface RecruitmentCard {
    source: string | null;
    vacancyId: string | null;
    matchMet: number | null;
    matchTotal: number | null;
    sponsorship: string | null;
    stageEnteredAt: string | null;
}
export type RecruitmentRow = CaseListRow & { card: RecruitmentCard | null };
export interface PipelineStageRow { id: string; name: string; stageType: string; position: number; dueDays: number | null }

export interface RecruitmentQuery {
    view: RecruitmentView;
    limit: number;
    before: CreatedCursor | null;
    vacancyId: string | null;
    source: CaseSource | null;
    search: string | null;
    /**
     * The List's state, filtered in SQL: `open` (no outcome), `held` (on hold; the board's ON HOLD outcome opens them),
     * `decided` (any other outcome); none for every application. The board takes `held` alone and reads the open ones else.
     */
    state?: RecruitmentState | null;
}

export interface Recruitment {
    rows: RecruitmentRow[];
    /** Always null: withheld rows leave uncounted, so no page can say it is complete. */
    meta: null;
    next: string | null;
    /** The scan ran out before it could say whether more rows follow: "Could not tell if there are more". */
    unsure?: true;
    stages: PipelineStageRow[];
}

/** The org's pipeline, in order (2 to 10 stages, hr_set_pipeline's bound). */
export async function readStages(organizationId: string): Promise<PipelineStageRow[]> {
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_pipeline_stages')
        .select(STAGE_SELECT)
        .eq('organization_id', organizationId)
        .order('position', { ascending: true })
        .limit(10), 'the pipeline');
    return rows.map((r) => ({
        id: String(r.id), name: String(r.name ?? ''), stageType: String(r.stage_type ?? ''), position: Number(r.position),
        dueDays: typeof r.due_days === 'number' ? r.due_days : null,
    }));
}

async function readCards(organizationId: string, ids: readonly string[]): Promise<Map<string, RecruitmentCard>> {
    const out = new Map<string, RecruitmentCard>();
    for (const chunk of chunks([...new Set(ids)])) {
        const rows = rowsOf<Record<string, unknown>>(await supabase.from('hr_applications')
            .select(CARD_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the application cards');
        for (const r of rows) {
            out.set(String(r.id), {
                source: typeof r.source === 'string' ? r.source : null,
                vacancyId: typeof r.vacancy_id === 'string' ? r.vacancy_id : null,
                matchMet: typeof r.match_met === 'number' ? r.match_met : null,
                matchTotal: typeof r.match_total === 'number' ? r.match_total : null,
                sponsorship: typeof r.sponsorship === 'string' ? r.sponsorship : null,
                stageEnteredAt: typeof r.stage_entered_at === 'string' ? r.stage_entered_at : null,
            });
        }
    }
    return out;
}

function windowQuery(organizationId: string, scope: CaseScope, q: RecruitmentQuery, after: CreatedCursor | null, take: number) {
    let query = supabase.from('hr_applications').select(CASE_LIST_SELECT).eq('organization_id', organizationId);
    query = scoped(query, scope).eq('kind', 'application');
    // The board never reads a decided application: the open and held ones, or the held ones alone.
    const state = q.view === 'board' ? (q.state === 'held' ? 'held' : 'undecided') : q.state ?? null;
    if (state === 'undecided') query = query.or('outcome.is.null,outcome.eq.on_hold');
    else if (state === 'open') query = query.is('outcome', null);
    else if (state === 'held') query = query.eq('outcome', 'on_hold');
    else if (state === 'decided') query = query.not('outcome', 'is', null).neq('outcome', 'on_hold');
    if (q.vacancyId) query = query.eq('vacancy_id', q.vacancyId);
    if (q.source) query = query.eq('source', q.source);
    if (q.search) {
        const v = containsForOr(q.search);
        query = query.or(`applicant_name.imatch.${v},rsi_handle.imatch.${v}`);
    }
    const asc = q.view === 'board';
    if (after) {
        const t = quotedInstant(after.at);
        const id = plainUuid(after.id);
        query = query.or(asc ? `created_at.gt.${t},and(created_at.eq.${t},id.gt.${id})` : `created_at.lt.${t},and(created_at.eq.${t},id.lt.${id})`);
    }
    return query.order('created_at', { ascending: asc }).order('id', { ascending: asc }).limit(take);
}


/** Each row's list row (a card only at full), aligned with `rows`; null for a withheld row or one not seen at all. */
async function withCards(organizationId: string, actor: CaseActor, rows: CaseListSource[], nowMs: number, standing: { isClient: boolean; departed: boolean }): Promise<Array<RecruitmentRow | null>> {
    const projected = await projectCasesAligned(organizationId, actor, rows, nowMs, standing);
    const full = projected.filter((r): r is CaseListRow => r !== null && !r.withheld && r.level === 'full').map((r) => r.id);
    const cards = full.length > 0 ? await readCards(organizationId, full) : new Map<string, RecruitmentCard>();
    return projected.map((r) => (r === null || r.withheld ? null : { ...r, card: r.level === 'full' ? cards.get(r.id) ?? null : null }));
}

export async function readRecruitment(organizationId: string, actor: CaseActor, q: RecruitmentQuery, nowMs: number = Date.now()): Promise<Recruitment> {
    requireOrg('readRecruitment', organizationId);
    const stages = await readStages(organizationId);
    const scoping = await readCaseScope(organizationId, actor);
    const cap = q.view === 'board' ? RECRUITMENT_BOARD_MAX : Math.min(Math.max(Math.trunc(q.limit) || 25, 1), RECRUITMENT_PAGE_MAX);
    if (!scoping) return { rows: [], meta: null, next: null, stages };
    const { scope, standing } = scoping;
    // Readable rows only, uncounted: the reader's own filter (an application, and its state) and every facet would
    // otherwise answer a withheld row's kind, state, vacancy or source.
    const page = await readReadableOnly<CaseListSource, RecruitmentRow, CreatedCursor>({
        limit: cap,
        after: q.before,
        read: async (after, take) => rowsOf<CaseListSource>(await windowQuery(organizationId, scope, q, after, take), 'the applications'),
        project: (rows) => withCards(organizationId, actor, rows, nowMs, standing),
        cursorOf: (r) => ({ at: r.created_at, id: r.id }),
    });
    return {
        rows: page.rows,
        meta: null,
        next: page.next ? sealCaseHandle(viewerOf(organizationId, actor), 'recruitment-cursor', createdCursorOf({ createdAt: page.next.at, id: page.next.id })) : null,
        ...(page.unsure ? { unsure: true as const } : {}),
        stages,
    };
}
