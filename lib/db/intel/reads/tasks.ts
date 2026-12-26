// Collection tasks. A task carries a level and no caveats: its poster reads it, intel:manage reads every one, anyone else
// at or below its level. Filtered in SQL (two legs), newest first.
import { listMetaOf } from '../../../listMeta.js';
import { levelOf, type IntelReader } from '../../../intelReader.js';
import {
    encodeKeyset, EYES_READ_MAX, TAKERS_NAMED, type IntelEyesRow, type IntelKeyset, type IntelPerson, type IntelTaskRow, type IntelTaskState,
} from '../../../intelReads.js';
import type { IntelReader as AccessReader } from '../../../intelAccess.js';
import { subjectReadableBy } from '../../intelSubjects.js';
import type { IntelTaskCloseReason, IntelTaskPriority } from '../../../intelVocab.js';
import type { ListMeta } from '../../../../types.js';
import {
    applyTrees, beforeTree, countOf, IntelReadError, log, mergeNewestFirst, notOwnTree, placeOf, readPeople, readPlaces, requireOrg,
    rowsOf, selectFrom, type PgQuery,
} from './common.js';
import { readSubjectRefs } from './advisories.js';
import { readTaskAnswers } from './records.js';

const TASK_COLS = 'id, question, detail, subject_id, platform_location_id, priority, window_starts_at, window_ends_at, '
    + 'classification_level, posted_by, posted_at, closed_at, closed_reason';

interface TaskRaw {
    id: string; question: string; detail: string | null; subject_id: string | null; platform_location_id: number | null;
    priority: string; window_starts_at: string; window_ends_at: string | null; classification_level: number | null;
    posted_by: number | null; posted_at: string; closed_at: string | null; closed_reason: string | null;
}

export const TASKS_PAGE_MAX = 100;
const TAKERS_READ_CAP = 1000;

type TaskLeg = 'all' | 'own' | 'gated';
/** The legs a task read takes (disjoint): intel:manage reads them all; anyone else their own, and the rest at or below their level. */
const taskLegs = (reader: IntelReader): TaskLeg[] => (reader.bypass ? ['all'] : reader.id !== null ? ['own', 'gated'] : ['gated']);
function narrowTaskLeg(base: PgQuery, leg: TaskLeg, reader: IntelReader, trees: readonly string[]): PgQuery {
    const legTrees = [...trees];
    let q = base;
    if (leg === 'own') q = q.eq('posted_by', reader.id);
    if (leg === 'gated') {
        q = q.lte('classification_level', reader.level);
        if (reader.id !== null) legTrees.push(notOwnTree('posted_by', reader.id));
    }
    return applyTrees(q, legTrees);
}

/**
 * The open tasks this reader may see, counted exactly (the Collection header, 1l): the same legs as the page, in SQL.
 * Null when it could not be counted.
 */
export async function countOpenTasks(organizationId: string, reader: IntelReader): Promise<number | null> {
    requireOrg(organizationId, 'countOpenTasks');
    try {
        let n = 0;
        for (const leg of taskLegs(reader)) {
            const base = selectFrom('intel_collection_tasks', 'id', true).eq('organization_id', organizationId).is('closed_at', null);
            n += countOf(await narrowTaskLeg(base, leg, reader, []), 'the open tasks');
        }
        return n;
    } catch (err) {
        log.warn('open task count unavailable', { organizationId, err });
        return null;
    }
}

/** A page of the tasks this reader may see, newest first by when they were posted. */
export async function readTasksPage(
    organizationId: string, reader: IntelReader,
    q: { state: IntelTaskState | 'any'; subjectId?: string; before: IntelKeyset | null; limit: number },
): Promise<{ rows: IntelTaskRow[]; meta: ListMeta; next: string | null }> {
    requireOrg(organizationId, 'readTasksPage');
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 1, 1), TASKS_PAGE_MAX);
    const trees: string[] = [];
    if (q.state === 'open') trees.push('closed_at.is.null');
    if (q.state === 'closed') trees.push('closed_at.not.is.null');
    if (q.before) trees.push(beforeTree('posted_at', q.before));
    const read = await Promise.all(taskLegs(reader).map(async (leg) => {
        let base = selectFrom('intel_collection_tasks', TASK_COLS).eq('organization_id', organizationId);
        if (q.subjectId !== undefined) base = base.eq('subject_id', q.subjectId);
        const narrowed = narrowTaskLeg(base, leg, reader, trees);
        return rowsOf<TaskRaw>(await narrowed.order('posted_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1), 'the collection tasks');
    }));
    const merged = mergeNewestFirst(read, (r) => r.posted_at, (r) => r.id, limit + 1);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    const rows = await hydrateTasks(organizationId, reader, page);
    return { rows, meta: listMetaOf(rows, limit, (r) => r.postedAt), next: merged.length > limit && last ? encodeKeyset({ at: last.posted_at, id: last.id }) : null };
}

async function hydrateTasks(organizationId: string, reader: IntelReader, rows: readonly TaskRaw[]): Promise<IntelTaskRow[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const takers = rowsOf<{ task_id: string; user_id: number; taken_at: string }>(await selectFrom('intel_task_takers', 'task_id, user_id, taken_at')
        .eq('organization_id', organizationId)
        .in('task_id', ids)
        .order('task_id', { ascending: true })
        .order('taken_at', { ascending: true })
        .limit(TAKERS_READ_CAP), 'who took the tasks');
    if (takers.length >= TAKERS_READ_CAP) throw new IntelReadError('who took the tasks (more than the read can hold)');
    // The takers a card names (the first few on each task, by when they took it), read once for the page.
    const named = new Map<string, number[]>();
    for (const t of takers) {
        const list = named.get(t.task_id) ?? [];
        if (list.length < TAKERS_NAMED) list.push(t.user_id);
        named.set(t.task_id, list);
    }
    const [people, places, subjects, answers] = await Promise.all([
        readPeople(organizationId, [...rows.map((r) => r.posted_by), ...[...named.values()].flat()]),
        readPlaces(rows.map((r) => r.platform_location_id)),
        readSubjectRefs(organizationId, [...new Set(rows.map((r) => r.subject_id).filter((v): v is string => typeof v === 'string'))]),
        readTaskAnswers(organizationId, reader, ids),
    ]);
    return rows.map((r): IntelTaskRow => {
        const own = reader.id !== null && r.posted_by === reader.id;
        if (!reader.bypass && !own && levelOf(r.classification_level) > reader.level) throw new IntelReadError('a task the reader does not clear');
        const mine = takers.filter((t) => t.task_id === r.id);
        return {
            id: r.id,
            question: r.question,
            detail: r.detail,
            subject: r.subject_id ? subjects.get(r.subject_id) ?? null : null,
            place: placeOf(r.platform_location_id, null, places),
            priority: (r.priority === 'standing' ? 'standing' : 'priority') as IntelTaskPriority,
            windowStartsAt: r.window_starts_at,
            windowEndsAt: r.window_ends_at,
            level: levelOf(r.classification_level),
            postedBy: r.posted_by === null ? null : people.get(r.posted_by) ?? null,
            postedAt: r.posted_at,
            closedAt: r.closed_at,
            closedReason: (r.closed_reason ?? null) as IntelTaskCloseReason | null,
            takers: mine.length,
            takenByMe: reader.id !== null && mine.some((t) => t.user_id === reader.id),
            takenBy: (named.get(r.id) ?? []).map((id) => people.get(id)).filter((p): p is IntelPerson => p !== undefined),
            answers: answers === null ? null : answers.get(r.id) ?? { in: 0, rejected: 0 },
        };
    });
}

/** The asks the eyes read takes per step, and at most in all (past it the read refuses, never a cursor on an unread ask). */
const EYES_SCAN_STEP = 50;
export const EYES_WALK_MAX = 5000;

interface EyesRaw { id: string; subject_id: string; note: string; asked_by: number | null; asked_at: string }

/**
 * The open asks for eyes a verifier answers or dismisses: newest first, EYES_READ_MAX at most, each on a subject this
 * verifier can read (`subjectReadableBy`, the subject's own listing rule: an ask the verifier could not answer is in no
 * row and no count). The filter runs BEFORE the cap: the read steps back through the open asks until it holds one more
 * readable ask than it shows, or the asks run out, so newer asks on subjects the verifier cannot read never push out one
 * they can. A failed read throws (never a confident empty), and so does a walk past EYES_WALK_MAX open asks (it never
 * stops among asks the verifier cannot read). `cut`: one more readable ask was found. `next`: where the next page starts
 * (`from`), always the last ask SHOWN, null when the asks ran out: never an ask the verifier cannot read, so the page and
 * its cursor are the same with and without them (no oracle).
 */
export async function readOpenEyes(organizationId: string, actor: AccessReader, from: IntelKeyset | null = null): Promise<{ rows: IntelEyesRow[]; cut: boolean; next: string | null }> {
    requireOrg(organizationId, 'readOpenEyes');
    const verdicts = new Map<string, Promise<boolean>>();
    const readable = (subjectId: string): Promise<boolean> => {
        let v = verdicts.get(subjectId);
        if (!v) { v = subjectReadableBy(organizationId, subjectId, actor); verdicts.set(subjectId, v); }
        return v;
    };
    const kept: EyesRaw[] = [];
    let before: IntelKeyset | null = from;
    let walked = 0;
    while (kept.length <= EYES_READ_MAX) {
        if (walked >= EYES_WALK_MAX) throw new IntelReadError('the asks for eyes (more open asks than the read walks)');
        const base = selectFrom('intel_eyes_requests', 'id, subject_id, note, asked_by, asked_at')
            .eq('organization_id', organizationId)
            .is('answered_at', null)
            .is('dismissed_at', null);
        const step: EyesRaw[] = rowsOf<EyesRaw>(await applyTrees(base, before ? [beforeTree('asked_at', before)] : [])
            .order('asked_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(EYES_SCAN_STEP), 'the asks for eyes');
        walked += step.length;
        const seen = await Promise.all(step.map((r) => readable(r.subject_id)));
        step.forEach((r, i) => { if (seen[i]) kept.push(r); });
        const last: EyesRaw | undefined = step[step.length - 1];
        if (step.length < EYES_SCAN_STEP || !last) break;
        before = { at: last.asked_at, id: last.id };
    }
    const shown = kept.slice(0, EYES_READ_MAX);
    const lastShown = shown[shown.length - 1];
    const nextAt: IntelKeyset | null = kept.length > EYES_READ_MAX && lastShown ? { at: lastShown.asked_at, id: lastShown.id } : null;
    const cut = nextAt !== null;
    const [people, subjects] = await Promise.all([
        readPeople(organizationId, shown.map((r) => r.asked_by)),
        readSubjectRefs(organizationId, [...new Set(shown.map((r) => r.subject_id))]),
    ]);
    const rows = shown.flatMap((r): IntelEyesRow[] => {
        const subject = subjects.get(r.subject_id);
        return subject ? [{ id: r.id, subject, note: r.note, askedBy: r.asked_by === null ? null : people.get(r.asked_by) ?? null, askedAt: r.asked_at }] : [];
    });
    return { rows, cut, next: nextAt ? encodeKeyset(nextAt) : null };
}
