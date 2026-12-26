// =============================================================================
// An onboarding page's path
// =============================================================================
// A path is an onboarding page; its steps are the page links in its body AS ITS READER READS THEM (the body projected for
// them, so the page's own link rows apply and each target passes the page's read gate), in document order, each once, the
// path itself never one of them. A step the reader may not read is not a step for them at all: it leaves no title, no
// minutes, no place and no count, so the path never names, counts or orders by a page the reader may not read (the body
// itself still shows its withheld node where it sits, as every body does). Each step's minutes are the writer's override,
// else its words at WIKI_WORDS_PER_MINUTE.
//
// Progress is PRIVATE: a member's own ticks, written only by them (`wiki:set_path_step`, the dispatcher-forced member)
// and read only by them (every read here is `.eq('user_id', <the reader>)`). No aggregate reader exists, nothing
// exports, counts or reports it, and a tick sends nothing over realtime.
import { supabase, handleSupabaseError } from './common.js';
import { SecurityDenial } from '../errors.js';
import { gateWikiPages, wikiPageIdOf, WIKI_GONE_WORDS, WIKI_UNHELD_EMBED, type WikiViewerCtx } from './wikiGate.js';
import { projectDocForReader } from './wikiLinks.js';
import { selectFrom, rowsOf, oneOf } from './intel/reads/common.js';
import { collectWikiLinks } from '../wiki/linkNode.js';
import { isWikiTemplate, WIKI_WORDS_PER_MINUTE, WIKI_READING_MINUTES_MIN, WIKI_READING_MINUTES_MAX } from '../wiki/vocab.js';
import type { WikiPathStep, WikiPathView } from '../../types.js';

/** A step that is not on this path as the reader reads it: missing, another org's, unreadable or not linked, alike. */
export const WIKI_PATH_STEP_GONE_WORDS = 'That step is not on this path.';
/** A tick on a page that is not a path. */
export const WIKI_NOT_A_PATH_WORDS = 'That page is not an onboarding path.';
/** A tick of the wrong shape. */
export const WIKI_PATH_BAD_WORDS = 'That is not a step the wiki keeps.';

/** Ids read a query. */
const ID_CHUNK = 100;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
function* chunks<T>(list: readonly T[], size = ID_CHUNK): Generator<T[]> {
    for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

/**
 * The step ids of a path as its reader reads it (pure): the live page links of the PROJECTED body (a withheld, red or
 * removed node carries no id), in document order, each once, never the path itself.
 */
export function pathStepIdsOf(projected: unknown, pathId: string): string[] {
    const out: string[] = [];
    for (const a of collectWikiLinks(projected)) {
        if (a.kind !== 'page' || a.id === undefined || a.id === pathId || out.includes(a.id)) continue;
        out.push(a.id);
    }
    return out;
}

/** A step's minutes: the writer's override, else its words at WIKI_WORDS_PER_MINUTE (at least one). */
export function stepMinutesOf(override: unknown, words: unknown): number {
    const set = Math.floor(Number(override));
    if (Number.isFinite(set) && set >= WIKI_READING_MINUTES_MIN) return Math.min(set, WIKI_READING_MINUTES_MAX);
    const n = Math.max(0, Math.floor(Number(words) || 0));
    return Math.max(WIKI_READING_MINUTES_MIN, Math.ceil(n / WIKI_WORDS_PER_MINUTE));
}

interface StepRow { id: string; title: string; template: string | null; reading_minutes: number | null; word_count: number | null }

/**
 * The path of an onboarding page as this reader reads it, from its PROJECTED body (getWikiPageDetail's): its steps (each
 * re-read through the gate, so one the reader may not read now is dropped, never withheld in place) with the reader's OWN
 * ticks, and whether they marked the path complete. Strict: a failed read throws.
 */
export async function readWikiPath(organizationId: string, viewer: WikiViewerCtx | null | undefined, pathId: string, projected: unknown): Promise<WikiPathView> {
    if (!organizationId) throw new Error('readWikiPath: organizationId is required');
    const ids = pathStepIdsOf(projected, pathId);
    const facts = new Map<string, StepRow>();
    if (viewer) {
        for (const chunk of chunks(ids)) {
            const q = gateWikiPages(selectFrom('wiki_pages', `id, title, template, reading_minutes, word_count, ${WIKI_UNHELD_EMBED}`)
                .eq('organization_id', organizationId).in('id', chunk), viewer);
            for (const r of rowsOf<StepRow>(await q, 'the path\'s steps')) facts.set(r.id, r);
        }
    }
    const steps = ids.filter((id) => facts.has(id));
    const done = new Set<string>();
    const vid = viewer?.id;
    const reader = isId(vid) ? vid : null;
    if (reader !== null) {
        // The reader's own rows only: no read of anyone else's ticks exists.
        for (const chunk of chunks([...steps, pathId])) {
            const q = selectFrom('wiki_path_progress', 'step_page_id')
                .eq('organization_id', organizationId).eq('user_id', reader).eq('path_page_id', pathId).in('step_page_id', chunk);
            for (const r of rowsOf<{ step_page_id: string }>(await q, 'the reader\'s ticks')) done.add(r.step_page_id);
        }
    }
    return {
        steps: steps.map((id): WikiPathStep => {
            const r = facts.get(id)!;
            return { id, title: r.title, template: isWikiTemplate(r.template) ? r.template : 'plain', minutes: stepMinutesOf(r.reading_minutes, r.word_count), done: done.has(id) };
        }),
        complete: done.has(pathId),
    };
}

/** One refusal for a page that is missing, another org's or unreadable; only the audit tells them apart. */
async function refuseGone(organizationId: string, id: string | null, words: string, field: 'pageId' | 'stepPageId'): Promise<never> {
    const exists = id ? oneOf<{ id: string }>(await selectFrom('wiki_pages', 'id').eq('id', id).eq('organization_id', organizationId).maybeSingle(), 'the page') !== null : false;
    if (exists) throw new SecurityDenial(words, { auditEvent: 'authz.clearance.denied', fields: { organizationId, [field]: id } });
    throw new SecurityDenial(words, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, [field]: id } });
}

export interface WikiPathStepInput { pathPageId?: unknown; stepPageId?: unknown; done?: unknown }

/**
 * wiki:set_path_step (wiki:view). The path's read gate first (missing, another org's and unreadable: WIKI_GONE_WORDS); an
 * onboarding page; then the step: one of the path's steps as THIS reader reads it (WIKI_PATH_STEP_GONE_WORDS for one that
 * is missing, another org's, unreadable or not linked, alike), or the path itself for "Mark the path complete" (no step
 * need be ticked first). `done` writes the member's own row, else takes it back. Answers the path as they now read it.
 * Nothing is broadcast.
 */
export async function setWikiPathStep(organizationId: string, viewer: WikiViewerCtx | null | undefined, userId: unknown, input: WikiPathStepInput): Promise<WikiPathView> {
    if (!organizationId) throw new Error('setWikiPathStep: organizationId is required');
    if (!isId(userId)) throw new Error('A tick needs its member.');
    if (typeof input?.done !== 'boolean') throw new Error(WIKI_PATH_BAD_WORDS);
    const pathId = wikiPageIdOf(input?.pathPageId);
    const stepId = wikiPageIdOf(input?.stepPageId);
    type PathRow = { id: string; template: string | null; content: unknown };
    const path = pathId && viewer
        ? oneOf<PathRow>(await gateWikiPages(selectFrom('wiki_pages', `id, template, content, ${WIKI_UNHELD_EMBED}`).eq('id', pathId).eq('organization_id', organizationId), viewer).maybeSingle(), 'the path')
        : null;
    if (!path || !pathId) return refuseGone(organizationId, pathId, WIKI_GONE_WORDS, 'pageId');
    if (path.template !== 'onboarding') throw new Error(WIKI_NOT_A_PATH_WORDS);
    const projected = await projectDocForReader(organizationId, viewer, path.content, { kind: 'reader' }, { fromKind: 'page', fromId: pathId });
    let step = pathId;
    if (stepId !== pathId) {
        const steps = (await readWikiPath(organizationId, viewer, pathId, projected)).steps;
        if (!stepId || !steps.some((s) => s.id === stepId)) return refuseGone(organizationId, stepId, WIKI_PATH_STEP_GONE_WORDS, 'stepPageId');
        step = stepId;
    }
    const key = { organization_id: organizationId, user_id: userId, path_page_id: pathId, step_page_id: step };
    if (input.done) {
        const { error } = await supabase.from('wiki_path_progress')
            .upsert({ ...key, completed_at: new Date().toISOString() }, { onConflict: 'user_id,path_page_id,step_page_id' });
        handleSupabaseError({ error, message: 'Failed to tick the step' });
    } else {
        const { error } = await supabase.from('wiki_path_progress').delete()
            .eq('organization_id', organizationId).eq('user_id', userId).eq('path_page_id', pathId).eq('step_page_id', step);
        handleSupabaseError({ error, message: 'Failed to take the tick back' });
    }
    return readWikiPath(organizationId, viewer, pathId, projected);
}
