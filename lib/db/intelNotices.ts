/**
 * Intelligence: every Intelligence notice, from ONE module, through notify(). Bodies are generic with a deep link (an
 * id, never a handle); an UNRESTRICTED bulletin (level 0, no caveats) carries its own title and opening text on the
 * bell, push and Discord, a classified or caveated one stays generic.
 *
 * No Intelligence notice names its recipients on the base channel. Each one signals its permission's WHOLE audience
 * (`signal: 'audience'` with `signalAudience`), so the socket every member joins never says who was cleared, asked or told;
 * a resolve of owed work signals the SAME permission audience its opening did (INTEL_SIGNAL_AUDIENCE: never the rows'
 * recipients, who are themselves a statement), and a resolve on a single member's row signals nobody (`signal: 'none'`),
 * the acting client reading its own inbox again.
 *
 * A classified or caveated bulletin's bell row and push go only to the intel:view holders who clear it (its level and
 * every caveat, or intel:manage), like a classified task, which tells nobody: a member is never told that something they
 * cannot read exists. Its signal stays the whole intel:view audience. The same holds for owed work: a report waiting for
 * review is owed only by the verifiers who clear it, and an ask for eyes only by the verifiers who can read its subject.
 *
 * Owed work is written only beside its resolve path (tests/intelResolvePairs.test.ts), and read again once its rows exist,
 * so one settled before they landed is closed at once:
 *   intel_report           the verifiers' "a report waits" row: accepted, rejected, withdrawn or deleted (one by one or in
 *                          An edit of its classification while it waits asks the verifiers who clear it NOW, and the
 *                          console's purge never takes a report that waits (lib/db/purge.ts); intel_report_question the
 *                          filer's "an officer asked" row; answered by the filer, or the report accepted, rejected,
 *                          withdrawn or deleted (lib/db/intelRecords.ts); a move of the report asks it again where it now
 *                          is; intel_eyes the verifiers' "eyes asked" row; answered or dismissed (lib/db/intelTasks.ts);
 *                          kept, amended, rescinded or deleted (intelAdvisories); renewed with a window, ended or deleted
 *                          (and closed by the system when the tick files it at the end of its window). A notice never
 *                          fails its caller: the mutation has happened (logged).
 */

import { notify, resolveNotifications, type NotifyInput } from './notifications.js';
import { supabase, getSystemRoles } from './common.js';
import { log, readSourceTiers, sourceOf } from './intelCommon.js';
import { usersHoldingPermission, userHoldsPermission, type HolderIds } from './permissionHolders.js';
import * as discord from '../discord.js';
import { startPost } from '../startedPosts.js';
import { bulletinSeverityOf, type BulletinSeverity } from '../intelVocab.js';
import { INTEL_CLEARANCE_BYPASS } from '../intelAccess.js';
import { effectiveClearanceLevels } from './clearanceLapse.js';
import { getActorClearance } from './actorClearance.js';
import { INTEL_REVIEW_TITLES } from '../notificationSpine.js';
import { reportsNamingOurPeople, type FeedClient } from './feedScope.js';

/** The spine's subject words for Intelligence's owed work. */
export const INTEL_NOTICE_SOURCES = Object.freeze({
    report: 'intel_report',
    question: 'intel_report_question',
    eyes: 'intel_eyes',
    advisory: 'intel_advisory',
    bulletin: 'intel_bulletin',
} as const);

/** The row types (the bell's icon key) each notice writes. */
export const INTEL_NOTICE_TYPES = Object.freeze({
    reportFiled: 'intel_report_filed',
    question: 'intel_question',
    questionAnswered: 'intel_question_answered',
    accepted: 'intel_accepted',
    rejected: 'intel_rejected',
    reopened: 'intel_reopened',
    bulletin: 'intel_bulletin',
    eyes: 'intel_eyes',
    taskPosted: 'intel_task',
    taskAnswered: 'intel_task_answered',
    advisoryReview: 'intel_advisory_review',
    bulletinIndefinite: 'intel_bulletin_indefinite',
    extNamesMember: 'intel_ext_names_member',
    sourceDrifted: 'intel_source_drifted',
} as const);

/** The source-drifted notice's words: generic (no source, rate or reason on the bell; Sources says which and why). */
export const SOURCE_DRIFTED_WORDS = Object.freeze({
    title: 'Source tier lowered',
    body: 'Its records disagreed with confirmed reports. See Sources.',
});

/**
 * The nightly lowered a source's tier: told to the intel:manage holders, who set tiers. Generic, linking to Sources.
 * Answers how many were told; never throws.
 */
export async function noticeSourceDrifted(organizationId: string): Promise<number> {
    let told = 0;
    await quietly('source drifted', organizationId, async () => {
        const out = await notify({
            organizationId,
            to: { permission: 'intel:manage' },
            kind: 'fyi',
            category: 'org_business',
            type: INTEL_NOTICE_TYPES.sourceDrifted,
            title: SOURCE_DRIFTED_WORDS.title,
            body: SOURCE_DRIFTED_WORDS.body,
            link: '?view=intel&page=sources',
            push: false,
            signal: 'audience',
            signalAudience: { permission: 'intel:manage' },
        });
        told = out.recipientIds.length;
    });
    return told;
}

/**
 * The permission audience each owed-work source's signal names, at its opening AND at every resolve. The question and eyes
 * openings write it.
 */
export const INTEL_SIGNAL_AUDIENCE = Object.freeze({
    [INTEL_NOTICE_SOURCES.report]: { permission: 'intel:verify' },
    [INTEL_NOTICE_SOURCES.question]: { permission: 'intel:create' },
    [INTEL_NOTICE_SOURCES.eyes]: { permission: 'intel:verify' },
    [INTEL_NOTICE_SOURCES.advisory]: { permission: 'warrant:manage' },
    [INTEL_NOTICE_SOURCES.bulletin]: { permission: 'intel:view' },
} as const);

/** Every resolving act for each owed-work source (the pairs the tripwire test holds). */
export const INTEL_RESOLVE_PAIRS: Readonly<Record<string, readonly string[]>> = Object.freeze({
    [INTEL_NOTICE_SOURCES.report]: ['intel:accept_report', 'intel:reject_report', 'intel:withdraw_report', 'intel:delete_report', 'intel:bulk_delete_reports'],
    [INTEL_NOTICE_SOURCES.question]: ['intel:answer_question', 'intel:accept_report', 'intel:reject_report', 'intel:withdraw_report', 'intel:delete_report', 'intel:bulk_delete_reports'],
    [INTEL_NOTICE_SOURCES.eyes]: ['intel:answer_eyes', 'intel:dismiss_eyes'],
    [INTEL_NOTICE_SOURCES.advisory]: ['intel:keep_advisory', 'intel:amend_advisory', 'intel:rescind_advisory', 'intel:delete_advisory', 'intel:bulk_delete_reports'],
    [INTEL_NOTICE_SOURCES.bulletin]: ['intel:renew_bulletin', 'intel:end_bulletin', 'intel:delete_bulletin', 'intel:set_source_tier'],
});

const subjectLink = (subjectId: string | null, tab?: 'record'): string =>
    subjectId ? `?view=intel&subject=${subjectId}${tab ? `&tab=${tab}` : ''}` : 'intel';

async function quietly(what: string, organizationId: string, run: () => Promise<unknown>): Promise<void> {
    try {
        await run();
    } catch (err) {
        // Our label and the code (an Error's name), never the message: it may be the database's words.
        const raw = err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        log.error(`intel notice failed: ${what}`, { organizationId, code: typeof raw === 'string' ? raw : null, ...(err instanceof Error ? { name: err.name } : {}) });
    }
}

// ── Records ─────────────────────────────────────────────────────────────────────────────────────

/** Who decided a report, as its row says (the resolver of rows written after the decision); the system when it is gone. */
async function decidedBy(organizationId: string, reportId: string): Promise<{ decided: boolean; by: { by: 'user'; userId: number } | { by: 'system'; reason: string } }> {
    const { data, error } = await supabase.from('intel_reports').select('review_state, accepted_by, rejected_by, created_by_id')
        .eq('id', reportId).eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const row = data as { review_state: string; accepted_by: number | null; rejected_by: number | null; created_by_id: number | null } | null;
    if (!row) return { decided: true, by: { by: 'system', reason: 'deleted' } };
    if (row.review_state === 'unverified') return { decided: false, by: { by: 'system', reason: 'open' } };
    const userId = row.review_state === 'accepted' ? row.accepted_by : row.review_state === 'rejected' ? row.rejected_by : row.created_by_id;
    return { decided: true, by: userId === null ? { by: 'system', reason: 'decided' } : { by: 'user', userId } };
}

/**
 * A report (or an encounter) waits for review: owed work for the verifiers who clear it (its level and every caveat, or
 * intel:manage), never its filer. Read again once the rows exist: one decided, withdrawn or deleted in between is closed.
 */
export function noticeReportFiled(organizationId: string, a: { reportId: string; filerId: number | null; level: number; markers: readonly number[]; kind?: 'report' | 'encounter' }): Promise<void> {
    return quietly('report filed', organizationId, async () => {
        const cleared = (await clearedReadersOf(organizationId, { level: a.level, markers: a.markers }, 'intel:verify'))
            .filter((id) => id !== a.filerId);
        if (cleared.length === 0) return;
        await notify({
            organizationId,
            to: { users: cleared },
            kind: 'action',
            category: 'work',
            source: INTEL_NOTICE_SOURCES.report,
            sourceId: a.reportId,
            type: INTEL_NOTICE_TYPES.reportFiled,
            // An encounter is named as one, so the bell's fold never counts it a report.
            title: INTEL_REVIEW_TITLES[a.kind ?? 'report'],
            body: 'Accept it, reject it or ask its filer a question.',
            link: '?view=intel&page=queue',
            push: false,
            ...(a.filerId === null ? {} : { excludeUserIds: [a.filerId] }),
            signal: 'audience',
            signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.report],
        });
        const now = await decidedBy(organizationId, a.reportId);
        if (now.decided) {
            await resolveNotifications({
                organizationId, source: INTEL_NOTICE_SOURCES.report, sourceId: a.reportId, resolvedBy: now.by, scope: 'group',
                signal: 'audience', signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.report],
            });
        }
    });
}

/** A report's review rows, resolved (it was accepted, rejected, withdrawn or deleted). */
export function resolveReportOwed(organizationId: string, reportId: string, userId: number): Promise<void> {
    return quietly('report owed work settled', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.report, sourceId: reportId,
        resolvedBy: { by: 'user', userId }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.report],
    }));
}

/**
 * A waiting report's classification changed: its rows close and the verifiers who clear it NOW are asked (a verifier the
 * change put it above is never left holding work on a report they cannot open).
 */
export async function retargetReportOwed(organizationId: string, a: { reportId: string; filerId: number | null; level: number; markers: readonly number[]; kind?: 'report' | 'encounter' }): Promise<void> {
    await quietly('report owed work moved', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.report, sourceId: a.reportId,
        resolvedBy: { by: 'system', reason: 'reclassified' }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.report],
    }));
    await noticeReportFiled(organizationId, a);
}

/** An officer asked the filer a question (owed work for the filer, until answered or the report is decided). */
export function noticeQuestionAsked(organizationId: string, a: { filerId: number; questionId: number; subjectId: string | null; actorId: number | null }): Promise<void> {
    return quietly('question asked', organizationId, async () => notify({
        organizationId,
        to: { users: [a.filerId] },
        kind: 'action',
        category: 'about_me',
        source: INTEL_NOTICE_SOURCES.question,
        sourceId: String(a.questionId),
        type: INTEL_NOTICE_TYPES.question,
        title: 'An officer asked about your report',
        body: 'Answer the question on your report.',
        link: await filerLink(organizationId, a.filerId, a.subjectId),
        push: false,
        ...(a.actorId === null ? {} : { excludeUserIds: [a.actorId] }),
        signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.question],
    }));
}

/**
 * A waiting report moved to another file: its unanswered questions are asked again where it now is, for a filer who opens
 * files (their row led to the file it left, which may open to nobody). One who opens none keeps their row: it leads to the
 * page of their own reports. Read again once the rows exist: one answered or settled in between is closed.
 */
export function retargetQuestionsOwed(organizationId: string, a: { reportId: string; filerId: number; subjectId: string }): Promise<void> {
    return quietly('questions moved', organizationId, async () => {
        const waiting = async () => {
            const { data, error } = await supabase.from('intel_report_questions').select('id, asked_by')
                .eq('organization_id', organizationId).eq('report_id', a.reportId).is('answered_at', null)
                .order('id', { ascending: true }).limit(100);
            if (error) throw error;
            return (data ?? []) as Array<{ id: number; asked_by: number | null }>;
        };
        const asked = await waiting();
        if (asked.length === 0 || !(await userHoldsPermission(organizationId, a.filerId, 'intel:view'))) return;
        const close = (id: number, reason: string) => resolveNotifications({
            organizationId, source: INTEL_NOTICE_SOURCES.question, sourceId: String(id), resolvedBy: { by: 'system', reason }, scope: 'group', signal: 'none',
        });
        for (const q of asked) {
            await close(q.id, 'moved');
            await noticeQuestionAsked(organizationId, { filerId: a.filerId, questionId: q.id, subjectId: a.subjectId, actorId: q.asked_by });
        }
        const still = (await decidedBy(organizationId, a.reportId)).decided ? new Set<number>() : new Set((await waiting()).map((q) => q.id));
        for (const q of asked) if (!still.has(q.id)) await close(q.id, 'settled');
    });
}

/**
 * A report left a file: what its filer was told of a decision (accepted, rejected, waiting again) opens where it now is. Only
 * for a filer who opens files (another's rows lead to the page of their own reports), and only once no report of theirs is
 * left on the file it left, which may open to nobody: their rows about that file are then about this one. They are told
 * nothing new and nothing is signalled: the row reads right the next time their inbox is read.
 */
export function relinkFilerNotices(organizationId: string, a: { filerId: number; from: string; to: string }): Promise<void> {
    return quietly('filer notices moved', organizationId, async () => {
        if (!(await userHoldsPermission(organizationId, a.filerId, 'intel:view'))) return;
        const { data, error } = await supabase.from('intel_reports').select('id')
            .eq('organization_id', organizationId).eq('created_by_id', a.filerId).eq('subject_id', a.from).limit(1);
        if (error) throw error;
        if ((data ?? []).length > 0) return;
        const { error: wrote } = await supabase.from('notifications').update({ link: subjectLink(a.to, 'record') })
            .eq('organization_id', organizationId).eq('user_id', a.filerId)
            .in('type', [INTEL_NOTICE_TYPES.accepted, INTEL_NOTICE_TYPES.rejected, INTEL_NOTICE_TYPES.reopened])
            .eq('link', subjectLink(a.from, 'record'));
        if (wrote) throw wrote;
    });
}

/**
 * The filer answered: the officer who asked is told, nobody else, on the bell alone and in generic words. Only while the
 * answer is of use to them: the report still waits, and they still review (intel:verify) and clear it as it now stands (its
 * level and caveats, or intel:manage). The signal names every reviewer, so it never says who asked.
 */
export function noticeQuestionAnswered(organizationId: string, a: { askerId: number | null; reportId: string; actorId: number }): Promise<void> {
    const askerId = a.askerId;
    if (askerId === null || askerId === a.actorId) return Promise.resolve();
    return quietly('question answered, asker told', organizationId, async () => {
        const { data, error } = await supabase.from('intel_reports')
            .select('review_state, classification_level, intel_report_limiting_markers(marker_id)')
            .eq('id', a.reportId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const r = data as unknown as { review_state: string; classification_level: number | null; intel_report_limiting_markers: Array<{ marker_id: number }> | null } | null;
        if (!r || r.review_state !== 'unverified') return;
        const item = { level: r.classification_level ?? 0, markers: (r.intel_report_limiting_markers ?? []).map((m) => m.marker_id) };
        if (!(await userHoldsPermission(organizationId, askerId, 'intel:verify')) || !(await memberClears(organizationId, askerId, item))) return;
        await notify({
            organizationId,
            to: { users: [askerId] },
            kind: 'fyi',
            category: 'work',
            type: INTEL_NOTICE_TYPES.questionAnswered,
            title: 'Your question was answered',
            body: 'The answer is under the report in the review queue.',
            link: '?view=intel&page=queue',
            push: false,
            signal: 'audience',
            signalAudience: { permission: 'intel:verify' },
        });
    });
}

/**
 * Where a decision on a filer's report opens: its record on the subject's file, or, for a filer who opens no file (no
 * intel:view), the Intelligence page that lists their own reports, which names no subject (an officer may have moved the
 * report to one they never named). Not known: the page.
 */
async function filerLink(organizationId: string, filerId: number, subjectId: string | null): Promise<string> {
    let opensFiles = false;
    try {
        opensFiles = await userHoldsPermission(organizationId, filerId, 'intel:view');
    } catch (err) {
        log.warn('intel: whether a filer opens files could not be read', { organizationId, ...(err instanceof Error ? { name: err.name } : {}) });
    }
    return opensFiles ? subjectLink(subjectId, 'record') : '?view=intel';
}

/** The filer is told their report was accepted or rejected (the reason is on the record, never the bell). */
export function noticeReviewed(organizationId: string, a: { filerId: number | null; accepted: boolean; subjectId: string | null; actorId: number }): Promise<void> {
    if (a.filerId === null || a.filerId === a.actorId) return Promise.resolve();
    return quietly('report reviewed', organizationId, async () => notify({
        organizationId,
        to: { users: [a.filerId as number] },
        kind: 'fyi',
        category: 'about_me',
        type: a.accepted ? INTEL_NOTICE_TYPES.accepted : INTEL_NOTICE_TYPES.rejected,
        title: a.accepted ? 'Your report was accepted' : 'Your report was not accepted',
        body: a.accepted ? 'It now affects the threat assessment.' : 'The reason is on your report.',
        link: await filerLink(organizationId, a.filerId as number, a.subjectId),
        push: false,
        signal: 'audience',
        signalAudience: { permission: 'intel:create' },
    }));
}

/**
 * The filer is told their decided report waits for review again: generic, as the review notice is (who reopened it is not
 * on the bell). Never to an officer who reopened their own report.
 */
export function noticeReopened(organizationId: string, a: { filerId: number | null; subjectId: string | null; actorId: number }): Promise<void> {
    if (a.filerId === null || a.filerId === a.actorId) return Promise.resolve();
    return quietly('report reopened', organizationId, async () => notify({
        organizationId,
        to: { users: [a.filerId as number] },
        kind: 'fyi',
        category: 'about_me',
        type: INTEL_NOTICE_TYPES.reopened,
        title: 'Your report is back for review',
        body: "An officer reopened it. It isn't counted until decided.",
        link: await filerLink(organizationId, a.filerId as number, a.subjectId),
        push: false,
        signal: 'audience',
        signalAudience: { permission: 'intel:create' },
    }));
}

/**
 * The questions on these reports (read BEFORE a delete: the delete cascades them away). A failed read is logged and
 * answers none: the rows it would have closed are left for the filer's own delete, never a guessed close.
 */
export async function questionIdsOf(organizationId: string, reportIds: readonly string[]): Promise<number[]> {
    const ids: number[] = [];
    await quietly('questions read', organizationId, async () => {
        for (let i = 0; i < reportIds.length; i += 100) {
            const { data, error } = await supabase.from('intel_report_questions').select('id')
                .eq('organization_id', organizationId).in('report_id', [...reportIds.slice(i, i + 100)]).limit(1000);
            if (error) throw error;
            for (const q of (data ?? []) as Array<{ id: number }>) ids.push(q.id);
        }
    });
    return ids;
}

/** These questions' rows, resolved (their report was decided, withdrawn or deleted). Each closes one filer's row: quietly. */
export async function resolveQuestions(organizationId: string, questionIds: readonly number[], resolvedBy: { by: 'user'; userId: number }): Promise<void> {
    for (const id of questionIds) {
        await quietly('question resolved', organizationId, () => resolveNotifications({
            organizationId, source: INTEL_NOTICE_SOURCES.question, sourceId: String(id), resolvedBy, scope: 'group', signal: 'none',
        }));
    }
}

/** Every question on these reports, resolved (the report was decided or withdrawn; it is still on file). */
export async function resolveQuestionsOf(organizationId: string, reportIds: readonly string[], resolvedBy: { by: 'user'; userId: number }): Promise<void> {
    if (reportIds.length === 0) return;
    await resolveQuestions(organizationId, await questionIdsOf(organizationId, reportIds), resolvedBy);
}

/** One question's row, resolved by the filer's own answer (their client reads its inbox again). */
export function resolveQuestion(organizationId: string, questionId: number, filerId: number): Promise<void> {
    return quietly('question answered', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.question, sourceId: String(questionId),
        resolvedBy: { by: 'user', userId: filerId }, scope: 'group', signal: 'none',
    }));
}

// ── Eyes and tasks ──────────────────────────────────────────────────────────────────────────────

/**
 * A member asked for eyes on a subject: owed work for the verifiers who can read that subject (a verifier who cannot is
 * never told the ask exists, and never holds work they could not settle), the asker left out. Read again once the rows
 * exist: an ask settled in between is closed.
 */
export function noticeEyesAsked(organizationId: string, a: { eyesId: string; subjectId: string; actorId: number }): Promise<void> {
    return quietly('eyes asked', organizationId, async () => {
        const readers = (await subjectReadersOf(organizationId, a.subjectId, 'intel:verify')).filter((id) => id !== a.actorId);
        if (readers.length === 0) return;
        await notify({
            organizationId,
            to: { users: readers },
            kind: 'action',
            category: 'work',
            source: INTEL_NOTICE_SOURCES.eyes,
            sourceId: a.eyesId,
            type: INTEL_NOTICE_TYPES.eyes,
            title: 'Sighting requested',
            body: 'Create a task or dismiss it.',
            link: '?view=intel&page=collection',
            push: false,
            excludeUserIds: [a.actorId],
            signal: 'audience',
            signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.eyes],
        });
        const { data, error } = await supabase.from('intel_eyes_requests').select('answered_by, dismissed_by, answered_at, dismissed_at')
            .eq('id', a.eyesId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const row = data as { answered_by: number | null; dismissed_by: number | null; answered_at: string | null; dismissed_at: string | null } | null;
        if (row && row.answered_at === null && row.dismissed_at === null) return;
        const userId = row?.answered_by ?? row?.dismissed_by ?? null;
        await resolveNotifications({
            organizationId, source: INTEL_NOTICE_SOURCES.eyes, sourceId: a.eyesId,
            resolvedBy: userId === null ? { by: 'system', reason: row ? 'settled' : 'deleted' } : { by: 'user', userId }, scope: 'group',
            signal: 'audience', signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.eyes],
        });
    });
}

/**
 * An ask for eyes, settled. Its rows went to the verifiers LESS the asker, so naming its recipients would name the asker by
 * omission: the signal names the whole verifier audience, as the opening did.
 */
export function resolveEyes(organizationId: string, eyesId: string, userId: number): Promise<void> {
    return quietly('eyes settled', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.eyes, sourceId: eyesId,
        resolvedBy: { by: 'user', userId }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.eyes],
    }));
}

/**
 * A collection task was posted. Only an unclassified task tells anyone: a classified one is on the Collection page for
 * those cleared for it and on nobody's bell (never on the bell).
 */
export function noticeTaskPosted(organizationId: string, a: { taskId: string; level: number; actorId: number }): Promise<void> {
    if (a.level > 0) return Promise.resolve();
    return quietly('task posted', organizationId, () => notify({
        organizationId,
        to: { permission: 'intel:create' },
        kind: 'fyi',
        category: 'ops_duty',
        type: INTEL_NOTICE_TYPES.taskPosted,
        title: 'New collection task',
        body: 'Available on Collection.',
        link: '?view=intel&page=collection',
        push: false,
        excludeUserIds: [a.actorId],
        signal: 'audience',
        signalAudience: { permission: 'intel:create' },
    }));
}

/** The poster is told an answer to their task was accepted. */
export function noticeTaskAnswered(organizationId: string, a: { posterId: number | null; actorId: number }): Promise<void> {
    if (a.posterId === null || a.posterId === a.actorId) return Promise.resolve();
    return quietly('task answered', organizationId, () => notify({
        organizationId,
        to: { users: [a.posterId as number] },
        kind: 'fyi',
        category: 'about_me',
        type: INTEL_NOTICE_TYPES.taskAnswered,
        title: 'Your task was answered',
        body: 'An answer was accepted and the task closed.',
        link: '?view=intel&page=collection',
        push: false,
        signal: 'audience',
        signalAudience: { permission: 'intel:verify' },
    }));
}

// ── Advisories and bulletins: the sweep's owed work (these are its resolve paths) ──

/**
 * A classified advisory's review rows go only to the officers who clear it, so its recipients would say who is cleared: the
 * signal names the permission's whole audience instead (INTEL_SIGNAL_AUDIENCE).
 */
export function resolveAdvisoryReview(organizationId: string, advisoryId: string, userId: number): Promise<void> {
    return quietly('advisory review settled', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.advisory, sourceId: advisoryId,
        resolvedBy: { by: 'user', userId }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.advisory],
    }));
}

export function resolveBulletinOwed(organizationId: string, bulletinId: string, userId: number): Promise<void> {
    return quietly('bulletin owed work settled', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.bulletin, sourceId: bulletinId,
        resolvedBy: { by: 'user', userId }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.bulletin],
    }));
}

/** A flagged bulletin's rows, resolved by the system (its window ran out and the tick filed it, or it was settled meanwhile). */
export function resolveBulletinOwedBySystem(organizationId: string, bulletinId: string, reason: string): Promise<void> {
    return quietly('bulletin owed work closed', organizationId, () => resolveNotifications({
        organizationId, source: INTEL_NOTICE_SOURCES.bulletin, sourceId: bulletinId,
        resolvedBy: { by: 'system', reason }, scope: 'group', signal: 'audience',
        signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.bulletin],
    }));
}

/** How many members holdingAmong asks about at once. */
const HOLDING_ASK_BATCH = 8;

/**
 * Which of these members hold `permission`, asked of each (userHoldsPermission: the gate's answer, the office half and the
 * Client rule included). For an audience already narrowed to a few cleared members, never filtered against an org-wide
 * holder list: that list is capped (HOLDER_CAP_MAX, by id), so a member past its cut would never be told. A failed read
 * throws (the caller tells nobody).
 */
async function holdingAmong(organizationId: string, ids: readonly number[], permission: 'intel:view' | 'intel:create'): Promise<number[]> {
    const held: number[] = [];
    for (let i = 0; i < ids.length; i += HOLDING_ASK_BATCH) {
        const batch = ids.slice(i, i + HOLDING_ASK_BATCH);
        const answers = await Promise.all(batch.map((id) => userHoldsPermission(organizationId, id, permission)));
        batch.forEach((id, j) => { if (answers[j]) held.push(id); });
    }
    return held;
}

/**
 * The nightly sweep's review-due row: owed work for the members who act on it, `warrant:manage` (INTEL_SIGNAL_AUDIENCE)
 * who also read Intelligence (every advisory act needs intel:view) and clear the advisory (its level and every caveat, or
 * intel:manage). Signalled to the permission's whole audience. Read again once the rows exist: an advisory kept, amended,
 * rescinded or deleted meanwhile is closed. Answers how many were told (0 when nobody clears it); never throws.
 */
export async function noticeAdvisoryReviewDue(organizationId: string, a: { advisoryId: string; subjectId: string | null; level: number; markers: readonly number[] }): Promise<number> {
    let told = 0;
    await quietly('advisory review due', organizationId, async () => {
        const cleared = await clearedReadersOf(organizationId, { level: a.level, markers: a.markers }, 'warrant:manage');
        const to = await holdingAmong(organizationId, cleared, 'intel:view');
        if (to.length === 0) return;
        await notify({
            organizationId,
            to: { users: to },
            kind: 'action',
            category: 'work',
            source: INTEL_NOTICE_SOURCES.advisory,
            sourceId: a.advisoryId,
            type: INTEL_NOTICE_TYPES.advisoryReview,
            title: 'An advisory is due for review',
            body: 'Renew, amend or rescind it.',
            link: subjectLink(a.subjectId),
            push: false,
            signal: 'audience',
            signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.advisory],
        });
        told = to.length;
        const { data, error } = await supabase.from('warrants').select('closed_at, review_flagged_at, review_due_at')
            .eq('id', a.advisoryId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const row = data as { closed_at: string | null; review_flagged_at: string | null; review_due_at: string | null } | null;
        const reason = !row ? 'deleted' : row.closed_at !== null ? 'rescinded'
            : row.review_flagged_at === null || (row.review_due_at !== null && Date.parse(row.review_due_at) > Date.now()) ? 'settled' : null;
        if (reason === null) return;
        await resolveNotifications({
            organizationId, source: INTEL_NOTICE_SOURCES.advisory, sourceId: a.advisoryId, resolvedBy: { by: 'system', reason }, scope: 'group',
            signal: 'audience', signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.advisory],
        });
    });
    return told;
}

/**
 * The nightly sweep's flagged-bulletin row (a legacy indefinite bulletin, or one whose end was set more than 7 days after it
 * was raised and never renewed): owed work for the members who may renew it with a window or end it and who clear it: the
 * intel:verify holders who clear it AND hold intel:create (renew and end sit on intel:create at the dispatcher, so a verifier
 * or a Manage-only role without it could only read the row; Clients out by the system Client role id, the holder lookup's own
 * rule), signalled to INTEL_SIGNAL_AUDIENCE's whole audience. Read again once the rows exist: a bulletin renewed, ended or
 * deleted meanwhile is closed. Answers how many were told; never throws.
 */
export async function noticeBulletinFlagged(organizationId: string, b: { bulletinId: string; level: number; markers: readonly number[]; fromAnotherOrg: boolean }): Promise<number> {
    let told = 0;
    await quietly('bulletin flagged', organizationId, async () => {
        const cleared = await clearedReadersOf(organizationId, { level: b.level, markers: b.markers }, 'intel:verify');
        const to = await holdingAmong(organizationId, cleared, 'intel:create');
        if (to.length === 0) return;
        await notify({
            organizationId,
            to: { users: to },
            kind: 'action',
            category: 'work',
            source: INTEL_NOTICE_SOURCES.bulletin,
            sourceId: b.bulletinId,
            type: INTEL_NOTICE_TYPES.bulletinIndefinite,
            title: 'Bulletin has no expiry',
            // A feed's import is never renewed here (lib/db/intelBulletins.ts assertMayRun).
            body: b.fromAnotherOrg ? 'It came from another org. End it when it is out of date.' : 'Renew it for up to 7 days, or end it.',
            link: '?view=intel&page=bulletins',
            push: false,
            signal: 'audience',
            signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.bulletin],
        });
        told = to.length;
        const { data, error } = await supabase.from('intel_bulletins').select('filed_at, indefinite_flagged_at')
            .eq('id', b.bulletinId).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const row = data as { filed_at: string | null; indefinite_flagged_at: string | null } | null;
        const reason = !row ? 'deleted' : row.filed_at !== null ? 'ended' : row.indefinite_flagged_at === null ? 'renewed' : null;
        if (reason === null) return;
        await resolveNotifications({
            organizationId, source: INTEL_NOTICE_SOURCES.bulletin, sourceId: b.bulletinId, resolvedBy: { by: 'system', reason }, scope: 'group',
            signal: 'audience', signalAudience: INTEL_SIGNAL_AUDIENCE[INTEL_NOTICE_SOURCES.bulletin],
        });
    });
    return told;
}

// ── A partner's record names our member ─────────────────────────────────────────

/** Its wire handle, and its level and caveats HERE. */
export interface PulledRecord {
    readonly id: string;
    readonly target_id: string | null;
    readonly subject_type: string | null;
    readonly level: number;
    /** Our marker ids it carries (the caveats the import attached). */
    readonly markers: readonly number[];
}

/** fixed, never the record's, the partner's or the member's. */
export const EXT_NAMES_MEMBER_WORDS = Object.freeze({
    title: 'A partner record names one of your members',
    body: 'A record from a partner feed is about someone in your org. Review it on Sources.',
});

/**
 * Of the reports one pull brought in (`records`), those whose subject is our live member or Client (feedScope.ts
 * reportsNamingOurPeople, the never-member rule's own matcher, org-scoped) tell the intel:manage holders who clear at
 * least one of them (its level and every caveat; an exact intel:manage grant is the bypass), ONCE per pull: fyi, bell
 * only, generic words, a link to Sources, signalled to intel:manage's whole audience (never who was told). Nobody clears:
 * nobody is told. Answers how many were told; never throws (a failed read tells nobody, logged).
 */
export async function noticePulledNamesOurPeople(organizationId: string, records: readonly PulledRecord[]): Promise<number> {
    let told = 0;
    await quietly('a partner record names our member', organizationId, async () => {
        if (!organizationId) throw new Error('noticePulledNamesOurPeople: organizationId is required');
        if (records.length === 0) return;
        const named = await reportsNamingOurPeople(supabase as unknown as FeedClient, organizationId,
            records.map((r) => ({ id: r.id, target_id: r.target_id, subject_type: r.subject_type })),
            async () => {
                const id = (await getSystemRoles(organizationId))?.client?.id;
                return typeof id === 'number' ? id : null;
            });
        const hits = records.filter((r) => named.has(r.id));
        if (hits.length === 0) return;
        // One audience read per distinct level and caveat set.
        const seen = new Set<string>();
        const to = new Set<number>();
        for (const r of hits) {
            const markers = [...new Set(r.markers)].sort((a, b) => a - b);
            const k = `${r.level}:${markers.join(',')}`;
            if (seen.has(k)) continue;
            seen.add(k);
            for (const id of await clearedReadersOf(organizationId, { level: r.level, markers }, 'intel:manage')) to.add(id);
        }
        if (to.size === 0) return;
        await notify({
            organizationId,
            to: { users: [...to].sort((a, b) => a - b) },
            kind: 'fyi',
            category: 'org_business',
            type: INTEL_NOTICE_TYPES.extNamesMember,
            title: EXT_NAMES_MEMBER_WORDS.title,
            body: EXT_NAMES_MEMBER_WORDS.body,
            link: '?view=intel&page=sources',
            push: false,
            signal: 'audience',
            signalAudience: { permission: 'intel:manage' },
        });
        told = to.size;
    });
    return told;
}

// ── Bulletins ──────────────────────────────────────────────────────────────────────────────

export interface BulletinNoticeInput {
    readonly id: string;
    readonly title: string;
    readonly body: string;
    readonly severity: BulletinSeverity;
    readonly location: string | null;
    readonly expiresAt: string;
    readonly level: number;
    readonly caveated: boolean;
    /** Its caveats (marker ids): a restricted bulletin is told only to those who hold every one. */
    readonly markers: readonly number[];
    readonly actorId: number;
    readonly renewed: boolean;
}

/** A user list read in chunks of this many (PostgREST's in() and one request). */
const CLEARED_CHUNK = 200;
/** Caveats asked about per read (CLEARED_CHUNK × this stays at PostgREST's 1,000-row cap). */
const CLEARED_MARKERS = 5;

/** The permissions a told-only-if-cleared notice is read against. */
type ClearedAudience = 'intel:view' | 'intel:verify' | 'warrant:manage' | 'intel:manage';

/**
 * A permission's holders (the gate's answer, Clients out), split into the intel:manage holders (the one bypass,
 * INTEL_CLEARANCE_BYPASS, an exact grant) and the rest, each with their clearance level and the caveats they hold among
 * `markers`. Org-scoped at every read; a failed read throws.
 */
async function holderClearances(organizationId: string, permission: ClearedAudience, markers: readonly number[]): Promise<{
    managers: number[];
    others: Array<{ id: number; level: number; held: Set<number> }>;
}> {
    const [holders, bypass] = await Promise.all([
        // Each audience named as a literal (tests/notifyPermissionLiterals: every permission a holder lookup names is real).
        (permission === 'intel:verify' ? usersHoldingPermission(organizationId, 'intel:verify')
            : permission === 'warrant:manage' ? usersHoldingPermission(organizationId, 'warrant:manage')
                : permission === 'intel:manage' ? usersHoldingPermission(organizationId, 'intel:manage')
                    : usersHoldingPermission(organizationId, 'intel:view')) as Promise<HolderIds>,
        usersHoldingPermission(organizationId, 'intel:manage', { match: { anyOf: [INTEL_CLEARANCE_BYPASS] } }) as Promise<HolderIds>,
    ]);
    if (holders.saturated || bypass.saturated) log.warn('intel: a restricted notice reaches only the first holders it could read', { organizationId });
    const bypassing = new Set(bypass.ids);
    const managers = holders.ids.filter((id) => bypassing.has(id));
    const candidates = holders.ids.filter((id) => !bypassing.has(id));
    const others: Array<{ id: number; level: number; held: Set<number> }> = [];
    if (candidates.length === 0) return { managers, others };
    const { data: levels, error: levelErr } = await supabase.from('security_clearances').select('id, level')
        .eq('organization_id', organizationId).order('id', { ascending: true }).limit(1000);
    if (levelErr) throw levelErr;
    const levelOf = new Map(((levels ?? []) as Array<{ id: number; level: number | null }>).map((l) => [l.id, Math.max(0, Math.floor(Number(l.level) || 0))]));
    const wanted = [...new Set(markers)];
    for (let i = 0; i < candidates.length; i += CLEARED_CHUNK) {
        const chunk = candidates.slice(i, i + CLEARED_CHUNK);
        const { data: users, error: userErr } = await supabase.from('users').select('id, clearance_level_id, clearance_reviewed_at')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(CLEARED_CHUNK);
        if (userErr) throw userErr;
        const held = new Map<number, Set<number>>();
        // At most CLEARED_MARKERS caveats are asked about at once, so one response stays under PostgREST's cap.
        for (let j = 0; j < wanted.length; j += CLEARED_MARKERS) {
            const some = wanted.slice(j, j + CLEARED_MARKERS);
            const { data: rows, error: markerErr } = await supabase.from('user_limiting_markers').select('user_id, marker_id')
                .in('user_id', chunk).in('marker_id', some).order('user_id', { ascending: true }).limit(CLEARED_CHUNK * some.length);
            if (markerErr) throw markerErr;
            for (const r of (rows ?? []) as Array<{ user_id: number; marker_id: number }>) {
                if (!held.has(r.user_id)) held.set(r.user_id, new Set());
                held.get(r.user_id)?.add(r.marker_id);
            }
        }
        // Each member's clearance as it READS.
        const read = (users ?? []) as Array<{ id: number; clearance_level_id: number | null; clearance_reviewed_at?: string | null }>;
        const levels = await effectiveClearanceLevels(organizationId, read.map((u) => ({
            level: u.clearance_level_id === null ? 0 : (levelOf.get(u.clearance_level_id) ?? 0), reviewedAt: u.clearance_reviewed_at ?? null,
        })));
        read.forEach((u, n) => others.push({ id: u.id, level: levels[n], held: held.get(u.id) ?? new Set() }));
    }
    return { managers, others };
}

/**
 * The members a restricted item may be told about: the holders of `permission` (intel:view by default; intel:verify or warrant:manage for owed
 * review work) who hold intel:manage or clear the item's level and hold every one of its caveats. A failed read throws (the caller tells
 * nobody, never a guessed list).
 */
export async function clearedReadersOf(organizationId: string, item: { level: number; markers: readonly number[] }, permission: ClearedAudience = 'intel:view'): Promise<number[]> {
    if (!organizationId) throw new Error('clearedReadersOf: organizationId is required');
    const markers = [...new Set(item.markers)];
    const { managers, others } = await holderClearances(organizationId, permission, markers);
    return [...managers, ...others.filter((u) => u.level >= item.level && markers.every((m) => u.held.has(m))).map((u) => u.id)];
}

/** One member against an item: intel:manage, or its level and every caveat by their own clearance. A failed read throws. */
async function memberClears(organizationId: string, userId: number, item: { level: number; markers: readonly number[] }): Promise<boolean> {
    if (await userHoldsPermission(organizationId, userId, 'intel:manage', { match: { anyOf: [INTEL_CLEARANCE_BYPASS] } })) return true;
    const held = await getActorClearance(userId, organizationId, { strict: true });
    return held !== null && item.level <= held.level && item.markers.every((m) => held.markerIds.has(m));
}

/** A subject's items read for who may be told of it, the lowest levels first (past this many, fewer are told: never more). */
const SUBJECT_ITEMS_SCAN = 500;
type SubjectItem = { level: number; markers: number[]; ownerId: number | null };

/**
 * The holders of `permission` who can read something on this subject (the readable-subject rule, intelSubjects.ts): a record
 * or advisory they clear by level and caveats, or filed or issued themselves, or anything for intel:manage; never a blocked
 * source's item, and never by a decision record alone (that is a board reader's, read on the request board). A failed read
 * throws (the caller tells nobody).
 */
export async function subjectReadersOf(organizationId: string, subjectId: string, permission: ClearedAudience): Promise<number[]> {
    if (!organizationId) throw new Error('subjectReadersOf: organizationId is required');
    type Row = {
        classification_level: number | null;
        created_by_id?: number | null;
        issued_by?: number | null;
        record_kind?: string;
        source_feed_id: string | null;
        source_organization_id?: string | null;
        intel_report_limiting_markers?: Array<{ marker_id: number }> | null;
        warrant_limiting_markers?: Array<{ marker_id: number }> | null;
    };
    const [records, advisories, tiers] = await Promise.all([
        supabase.from('intel_reports')
            .select('classification_level, created_by_id, record_kind, source_feed_id, source_organization_id, intel_report_limiting_markers(marker_id)')
            .eq('organization_id', organizationId).eq('subject_id', subjectId).neq('record_kind', 'decision')
            .order('classification_level', { ascending: true }).order('id', { ascending: true }).limit(SUBJECT_ITEMS_SCAN),
        supabase.from('warrants')
            .select('classification_level, issued_by, source_feed_id, warrant_limiting_markers(marker_id)')
            .eq('organization_id', organizationId).eq('subject_id', subjectId)
            .order('classification_level', { ascending: true }).order('id', { ascending: true }).limit(SUBJECT_ITEMS_SCAN),
        readSourceTiers(organizationId),
    ]);
    if (records.error) throw records.error;
    if (advisories.error) throw advisories.error;
    const blocked = (r: Row): boolean => (!!r.source_feed_id || !!r.source_organization_id)
        && sourceOf(tiers, { sourceOrganizationId: r.source_organization_id ?? null, sourceFeedId: r.source_feed_id }).tier === 'blocked';
    const items: SubjectItem[] = [];
    for (const r of (records.data ?? []) as unknown as Row[]) {
        if (r.record_kind === 'decision' || blocked(r)) continue;
        items.push({ level: Math.max(0, Math.floor(Number(r.classification_level) || 0)), markers: (r.intel_report_limiting_markers ?? []).map((m) => m.marker_id), ownerId: r.created_by_id ?? null });
    }
    for (const a of (advisories.data ?? []) as unknown as Row[]) {
        if (blocked(a)) continue;
        items.push({ level: Math.max(0, Math.floor(Number(a.classification_level) || 0)), markers: (a.warrant_limiting_markers ?? []).map((m) => m.marker_id), ownerId: a.source_feed_id ? null : (a.issued_by ?? null) });
    }
    if (items.length === 0) return [];
    const { managers, others } = await holderClearances(organizationId, permission, items.flatMap((i) => i.markers));
    const reads = (u: { id: number; level: number; held: Set<number> }): boolean =>
        items.some((i) => i.ownerId === u.id || (i.level <= u.level && i.markers.every((m) => u.held.has(m))));
    return [...managers, ...others.filter(reads).map((u) => u.id)];
}

const SEVERITY_WORD: Readonly<Record<BulletinSeverity, string>> = { hostile: 'Hostile', caution: 'Caution', watch: 'Watch' };
const SEVERITY_COLOUR: Readonly<Record<BulletinSeverity, number>> = { hostile: 0xef4444, caution: 0xf97316, watch: 0xf59e0b };

/** The bell, push and Discord words for a bulletin: its own for an unrestricted one, generic otherwise. */
export function bulletinNoticeWords(b: BulletinNoticeInput): { title: string; body: string } {
    const restricted = b.level > 0 || b.caveated;
    if (restricted) {
        return b.renewed
            ? { title: 'A classified bulletin was renewed', body: 'Open Intelligence to read it.' }
            : { title: 'New classified bulletin', body: 'Open Intelligence to read it.' };
    }
    const lead = b.body.length > 120 ? `${b.body.slice(0, 117)}...` : b.body;
    return { title: `${b.renewed ? 'Bulletin renewed' : 'Bulletin'}: ${b.title}`.slice(0, 200), body: lead || 'Open Intelligence to read it.' };
}

/** Raised or renewed: every intel:view holder, pushed (v15 parity), the author left out; and the org's intel channel. */
export async function noticeBulletin(organizationId: string, b: BulletinNoticeInput): Promise<void> {
    const words = bulletinNoticeWords(b);
    const restricted = b.level > 0 || b.caveated || b.markers.length > 0;
    await quietly('bulletin', organizationId, async () => {
        const notice: Omit<NotifyInput, 'to'> = {
            organizationId,
            kind: 'fyi',
            category: 'org_business',
            source: 'intel',
            sourceId: b.id,
            type: INTEL_NOTICE_TYPES.bulletin,
            title: words.title,
            body: words.body,
            link: '?view=intel&page=bulletins',
            push: { tag: `bulletin-${b.id}`, data: { type: 'bulletin', bulletinId: b.id } },
            excludeUserIds: [b.actorId],
            signal: 'audience',
            signalAudience: { permission: 'intel:view' },
        };
        if (!restricted) {
            await notify({ ...notice, to: { permission: 'intel:view' } });
            return;
        }
        const cleared = await clearedReadersOf(organizationId, { level: b.level, markers: b.markers });
        if (cleared.filter((id) => id !== b.actorId).length === 0) return;
        await notify({ ...notice, to: { users: cleared } });
    });
    // Not awaited: the post is bounded at ten seconds and nothing reads its answer (quietly logs a failure, once).
    startPost('bulletin', quietly('bulletin discord', organizationId, () => postBulletinToDiscord(organizationId, b)));
}

/**
 * What the bulletin post reads of the org's settings: the intel channel off discordConfig, the name and icon off brandingConfig.
 * The three fields alone, each by `->` so it keeps its JSON type, never the rest of either blob; each is taken off its own row. A
 * read that fails throws.
 */
export async function readBulletinPostSettings(organizationId: string): Promise<{ discordConfig?: { intelChannelId?: string | null }; brandingConfig?: { name?: string | null; iconUrl?: string | null } }> {
    const { data, error } = await supabase.from('settings').select('key, intelChannelId:value->intelChannelId, name:value->name, iconUrl:value->iconUrl')
        .eq('organization_id', organizationId).in('key', ['discordConfig', 'brandingConfig']).order('key', { ascending: true }).limit(2);
    if (error) throw error;
    type BulletinSettingsRow = { key: string; intelChannelId?: string | null; name?: string | null; iconUrl?: string | null };
    const settings: { discordConfig?: { intelChannelId?: string | null }; brandingConfig?: { name?: string | null; iconUrl?: string | null } } = {};
    for (const row of (data ?? []) as BulletinSettingsRow[]) {
        if (row.key === 'discordConfig') settings.discordConfig = { intelChannelId: row.intelChannelId };
        else if (row.key === 'brandingConfig') settings.brandingConfig = { name: row.name, iconUrl: row.iconUrl };
    }
    return settings;
}

/** The org's intel channel: a restricted bulletin is generic there too (the channel has no per-reader clearance). */
async function postBulletinToDiscord(organizationId: string, b: BulletinNoticeInput): Promise<void> {
    const settings = await readBulletinPostSettings(organizationId);
    const channelId = settings.discordConfig?.intelChannelId;
    if (!channelId) return;
    const brandName = settings.brandingConfig?.name || 'Organisation';
    const icon = settings.brandingConfig?.iconUrl;
    const restricted = b.level > 0 || b.caveated;
    const words = bulletinNoticeWords(b);
    const embed = {
        title: words.title,
        description: restricted ? words.body : b.body.slice(0, 2000),
        color: restricted ? 0x64748b : SEVERITY_COLOUR[bulletinSeverityOf(b.severity)],
        fields: restricted
            ? [{ name: 'Classification', value: b.level === 0 ? 'Restricted' : `Level ${b.level}`, inline: true }]
            : [
                { name: 'Severity', value: SEVERITY_WORD[bulletinSeverityOf(b.severity)], inline: true },
                ...(b.location ? [{ name: 'Location', value: b.location.slice(0, 200), inline: true }] : []),
                { name: 'Ends', value: new Date(b.expiresAt).toUTCString(), inline: false },
            ],
        timestamp: new Date().toISOString(),
        footer: { text: `${brandName} Intelligence`, ...(icon && icon.startsWith('http') ? { icon_url: icon } : {}) },
    };
    await discord.sendDiscordChannelMessage(channelId, { embeds: [embed] }, organizationId);
}
