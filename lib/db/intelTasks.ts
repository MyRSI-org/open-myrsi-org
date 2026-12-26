/**
 * Intelligence: collection. A verifier posts a task (a question, a window, a level never above their own clearance);
 * members take it; an answer is an ordinary report filed against the task, and the task closes itself when an answering
 * report is accepted (lib/db/intelRecords.ts acceptReport); its poster (or intel:manage) can reopen it. A member asks for
 * eyes on a subject they can read; a verifier answers (with a task) or dismisses it, and the owed work on the verifiers'
 * bells resolves either way. Watching a subject is the member's own list.
 *
 * Every member id here is the actor's own (dispatcher-forced), and every id a client names (a task, a subject, a place)
 * is asserted in-org first; a task above the reader's clearance is its ONE 404.
 */

import { supabase } from './common.js';
import { assertCanClassify, normalizeClassificationLevel } from './actorClearance.js';
import { intelRefusal, intelGone, lineOf, textOf, uuidOf, instantOf, placeKeyOf } from './intelCommon.js';
import { readableSubject } from './intelSubjects.js';
import { noticeEyesAsked, noticeTaskPosted, resolveEyes } from './intelNotices.js';
import {
    INTEL_TASK_QUESTION_MAX, INTEL_TASK_DETAIL_MAX, INTEL_TASK_PRIORITIES, INTEL_EYES_NOTE_MAX, type IntelTaskPriority,
} from '../intelVocab.js';
import { bypassesIntelClearance, readerClears } from '../intelAccess.js';
import type { IntelActor } from './intelRecords.js';

const DAY_MS = 86_400_000;
/** A priority task's window is at most this long (a standing question has none). */
export const TASK_WINDOW_MAX_DAYS = 30;

interface TaskRow {
    id: string;
    classification_level: number;
    closed_at: string | null;
    closed_reason: string | null;
    posted_by: number | null;
    priority: IntelTaskPriority;
    window_ends_at: string | null;
    subject_id: string | null;
}

/** The task, when this reader clears its level; else its ONE 404. */
async function readableTask(organizationId: string, rawId: unknown, actor: IntelActor): Promise<TaskRow> {
    if (!organizationId) throw new Error('readableTask: organizationId is required');
    const id = uuidOf(rawId, 'That task is no longer available.', 'TASK_GONE');
    const { data, error } = await supabase.from('intel_collection_tasks')
        .select('id, classification_level, closed_at, closed_reason, posted_by, priority, window_ends_at, subject_id')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as TaskRow | null;
    if (!row || !readerClears(actor, { level: row.classification_level, markers: [], ownerId: row.posted_by })) throw intelGone('task', { organizationId });
    return row;
}

export interface PostTaskPayload {
    question?: unknown;
    detail?: unknown;
    subjectId?: unknown;
    placeKey?: unknown;
    priority?: unknown;
    windowEndsAt?: unknown;
    level?: unknown;
    eyesId?: unknown;
}

/** Post a task (intel:verify). A priority task has a window that ends within 30 days; a standing one has none. */
export async function postTask(organizationId: string, actor: IntelActor, p: PostTaskPayload): Promise<{ id: string }> {
    if (!organizationId) throw new Error('postTask: organizationId is required');
    const question = lineOf(p.question, INTEL_TASK_QUESTION_MAX, { missing: 'Ask the question.', tooLong: `A question is ${INTEL_TASK_QUESTION_MAX} characters at most.`, code: 'BAD_QUESTION' }) as string;
    const detail = textOf(p.detail, INTEL_TASK_DETAIL_MAX, { missing: '', tooLong: `Detail is ${INTEL_TASK_DETAIL_MAX} characters at most.`, code: 'BAD_DETAIL' }, false);
    const priority: IntelTaskPriority = p.priority === undefined || p.priority === null || p.priority === '' ? 'priority'
        : (typeof p.priority === 'string' && (INTEL_TASK_PRIORITIES as readonly string[]).includes(p.priority) ? p.priority as IntelTaskPriority
            : (() => { throw intelRefusal('A task is a priority or a standing question.', 'BAD_PRIORITY', 400); })());
    const now = Date.now();
    const ends = instantOf(p.windowEndsAt, 'That end is not a time.', 'BAD_WINDOW');
    if (priority === 'priority' && ends === null) throw intelRefusal('A priority task needs a window: say when it ends.', 'BAD_WINDOW', 400);
    if (ends !== null && Date.parse(ends) <= now) throw intelRefusal('A task window ends in the future.', 'BAD_WINDOW', 400);
    if (ends !== null && Date.parse(ends) > now + TASK_WINDOW_MAX_DAYS * DAY_MS) throw intelRefusal(`A task window is at most ${TASK_WINDOW_MAX_DAYS} days.`, 'BAD_WINDOW', 400);
    const level = normalizeClassificationLevel(p.level);
    await assertCanClassify(actor.id, organizationId, { level, markerIds: [] }, { bypass: bypassesIntelClearance(actor.permissions), fnName: 'postTask' });
    const subject = p.subjectId !== undefined && p.subjectId !== null && p.subjectId !== '' ? await readableSubject(organizationId, p.subjectId, actor) : null;
    const placeKey = await placeKeyOf(p.placeKey);
    const eyes = p.eyesId !== undefined && p.eyesId !== null && p.eyesId !== '' ? await openEyes(organizationId, p.eyesId, actor) : null;
    const { data, error } = await supabase.from('intel_collection_tasks').insert({
        organization_id: organizationId,
        question,
        detail,
        subject_id: subject?.id ?? eyes?.subject_id ?? null,
        platform_location_id: placeKey,
        priority,
        window_starts_at: new Date(now).toISOString(),
        window_ends_at: ends,
        classification_level: level,
        posted_by: actor.id,
    }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    if (eyes) await settleEyes(organizationId, actor, eyes.id, { answer_task_id: id });
    await noticeTaskPosted(organizationId, { taskId: id, level, actorId: actor.id });
    return { id };
}

/** Take a task (intel:create): the member's own name on it. An open task this reader clears. */
export async function takeTask(organizationId: string, actor: IntelActor, p: { taskId?: unknown }): Promise<{ id: string }> {
    const task = await readableTask(organizationId, p.taskId, actor);
    if (task.closed_at !== null) throw intelRefusal('That task is closed.', 'TASK_CLOSED', 409);
    const { error } = await supabase.from('intel_task_takers')
        .upsert({ task_id: task.id, organization_id: organizationId, user_id: actor.id }, { onConflict: 'task_id,user_id', ignoreDuplicates: true });
    if (error) throw error;
    return { id: task.id };
}

/**
 * Leave a task: the member's own taker row comes off, and only while the task is open. Every id is the dispatcher's (the
 * task in-org and cleared, the member the actor), so no one else's name can be taken off. A leave that crossed the task's
 * close is put back as it was and refused in words.
 */
export async function leaveTask(organizationId: string, actor: IntelActor, p: { taskId?: unknown }): Promise<{ id: string }> {
    const task = await readableTask(organizationId, p.taskId, actor);
    if (task.closed_at !== null) throw intelRefusal('That task is closed.', 'TASK_CLOSED', 409);
    const { data, error } = await supabase.from('intel_task_takers').delete()
        .eq('task_id', task.id).eq('organization_id', organizationId).eq('user_id', actor.id).select('task_id, taken_at');
    if (error) throw error;
    const left = (data ?? []) as Array<{ task_id: string; taken_at: string }>;
    if (left.length === 0) throw intelRefusal("You're not on that task.", 'NOT_TAKEN', 409);
    const { data: still, error: stillError } = await supabase.from('intel_collection_tasks').select('closed_at')
        .eq('id', task.id).eq('organization_id', organizationId).maybeSingle();
    if (stillError) throw stillError;
    if (!still || (still as { closed_at: string | null }).closed_at !== null) {
        const { error: back } = await supabase.from('intel_task_takers')
            .upsert(left.map((r) => ({ task_id: task.id, organization_id: organizationId, user_id: actor.id, taken_at: r.taken_at })), { onConflict: 'task_id,user_id', ignoreDuplicates: true });
        if (back) throw back;
        throw intelRefusal('That task closed meanwhile: your name stays on it.', 'TASK_CLOSED', 409);
    }
    return { id: task.id };
}

/** Close a task by hand (intel:verify): withdrawn. An answered task closed itself. */
export async function closeTask(organizationId: string, actor: IntelActor, p: { taskId?: unknown }): Promise<{ id: string }> {
    const task = await readableTask(organizationId, p.taskId, actor);
    const { data, error } = await supabase.from('intel_collection_tasks')
        .update({ closed_at: new Date().toISOString(), closed_by: actor.id, closed_reason: 'withdrawn' })
        .eq('id', task.id).eq('organization_id', organizationId).is('closed_at', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('That task is already closed.', 'TASK_CLOSED', 409);
    return { id: task.id };
}

/** Reopen a closed task (its poster, or intel:manage). A priority task whose window has passed needs a new end. */
export async function reopenTask(organizationId: string, actor: IntelActor, p: { taskId?: unknown; windowEndsAt?: unknown }): Promise<{ id: string }> {
    const task = await readableTask(organizationId, p.taskId, actor);
    if (task.posted_by !== actor.id && !bypassesIntelClearance(actor.permissions)) throw intelRefusal('Only its poster can reopen this task.', 'NOT_POSTER', 403);
    if (task.closed_at === null) throw intelRefusal('That task is open.', 'TASK_OPEN', 409);
    const now = Date.now();
    const patch: Record<string, unknown> = { closed_at: null, closed_by: null, closed_reason: null };
    const ends = instantOf(p.windowEndsAt, 'That end is not a time.', 'BAD_WINDOW');
    if (ends !== null) {
        if (Date.parse(ends) <= now || Date.parse(ends) > now + TASK_WINDOW_MAX_DAYS * DAY_MS) {
            throw intelRefusal(`A task window ends in the future, at most ${TASK_WINDOW_MAX_DAYS} days ahead.`, 'BAD_WINDOW', 400);
        }
        patch.window_ends_at = ends;
    } else if (task.priority === 'priority' && task.window_ends_at !== null && Date.parse(task.window_ends_at) <= now) {
        throw intelRefusal('Its window has passed: say when it ends now.', 'BAD_WINDOW', 400);
    }
    const { data, error } = await supabase.from('intel_collection_tasks').update(patch)
        .eq('id', task.id).eq('organization_id', organizationId).not('closed_at', 'is', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('That task is open.', 'TASK_OPEN', 409);
    return { id: task.id };
}

// ── Eyes ────────────────────────────────────────────────────────────────────────────────────────

/** Ask for eyes on a subject this member can read (intel:view); else the subject's ONE 404. Owed work for the verifiers. */
export async function askForEyes(organizationId: string, actor: IntelActor, p: { subjectId?: unknown; note?: unknown }): Promise<{ id: string }> {
    const subject = await readableSubject(organizationId, p.subjectId, actor);
    const note = lineOf(p.note, INTEL_EYES_NOTE_MAX, { missing: 'Say what you need eyes on.', tooLong: `A note is ${INTEL_EYES_NOTE_MAX} characters at most.`, code: 'BAD_NOTE' }) as string;
    const { data, error } = await supabase.from('intel_eyes_requests')
        .insert({ organization_id: organizationId, subject_id: subject.id, asked_by: actor.id, note }).select('id').single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    await noticeEyesAsked(organizationId, { eyesId: id, subjectId: subject.id, actorId: actor.id });
    return { id };
}

/** An open ask for eyes on a subject this verifier can read; else its ONE 404 (the ask names the subject). */
async function openEyes(organizationId: string, rawId: unknown, actor: IntelActor): Promise<{ id: string; subject_id: string }> {
    const id = uuidOf(rawId, 'That request is no longer available.', 'EYES_GONE');
    const { data, error } = await supabase.from('intel_eyes_requests').select('id, subject_id, answered_at, dismissed_at')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as { id: string; subject_id: string; answered_at: string | null; dismissed_at: string | null } | null;
    if (!row) throw intelGone('eyes', { organizationId });
    try {
        await readableSubject(organizationId, row.subject_id, actor);
    } catch {
        throw intelGone('eyes', { organizationId });
    }
    if (row.answered_at !== null || row.dismissed_at !== null) throw intelRefusal('That request was already settled.', 'EYES_SETTLED', 409);
    return row;
}

async function settleEyes(organizationId: string, actor: IntelActor, eyesId: string, how: { answer_task_id: string } | { dismissed: true }): Promise<void> {
    const now = new Date().toISOString();
    const patch = 'dismissed' in how
        ? { dismissed_at: now, dismissed_by: actor.id }
        : { answered_at: now, answered_by: actor.id, answer_task_id: how.answer_task_id };
    const { data, error } = await supabase.from('intel_eyes_requests').update(patch)
        .eq('id', eyesId).eq('organization_id', organizationId).is('answered_at', null).is('dismissed_at', null).select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelRefusal('That request was already settled.', 'EYES_SETTLED', 409);
    await resolveEyes(organizationId, eyesId, actor.id);
}

/** Answer an ask for eyes (intel:verify) with a task already posted on it (a task of this org this verifier reads). */
export async function answerEyes(organizationId: string, actor: IntelActor, p: { eyesId?: unknown; taskId?: unknown }): Promise<{ id: string }> {
    const eyes = await openEyes(organizationId, p.eyesId, actor);
    const task = await readableTask(organizationId, p.taskId, actor);
    await settleEyes(organizationId, actor, eyes.id, { answer_task_id: task.id });
    return { id: eyes.id };
}

/** Dismiss an ask for eyes (intel:verify). */
export async function dismissEyes(organizationId: string, actor: IntelActor, p: { eyesId?: unknown }): Promise<{ id: string }> {
    const eyes = await openEyes(organizationId, p.eyesId, actor);
    await settleEyes(organizationId, actor, eyes.id, { dismissed: true });
    return { id: eyes.id };
}

// ── The member's own watchlist ──────────────────────────────────────────────────────────────────

/** Watch a subject this member can read (intel:view); else its ONE 404. The member is the actor, never a client's id. */
export async function watchSubject(organizationId: string, actor: IntelActor, p: { subjectId?: unknown }): Promise<{ subjectId: string }> {
    const subject = await readableSubject(organizationId, p.subjectId, actor);
    const { error } = await supabase.from('intel_watch')
        .upsert({ subject_id: subject.id, organization_id: organizationId, user_id: actor.id }, { onConflict: 'subject_id,user_id', ignoreDuplicates: true });
    if (error) throw error;
    return { subjectId: subject.id };
}

/** Stop watching (intel:view): the member's own row; a subject they no longer read can still be dropped from their list. */
export async function unwatchSubject(organizationId: string, actor: IntelActor, p: { subjectId?: unknown }): Promise<{ subjectId: string }> {
    if (!organizationId) throw new Error('unwatchSubject: organizationId is required');
    const subjectId = uuidOf(p.subjectId, 'That file is no longer available.', 'SUBJECT_GONE');
    const { error } = await supabase.from('intel_watch').delete()
        .eq('organization_id', organizationId).eq('subject_id', subjectId).eq('user_id', actor.id);
    if (error) throw error;
    return { subjectId };
}
