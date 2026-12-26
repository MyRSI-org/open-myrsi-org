// THE PURGE, in three steps the server owns:
//   1. previewPurge — the EXACT count of what one target and one age window match, what goes with each row
//      (counted, and the rest named), what stays, and the phrase to type: "PURGE 1847 OPS" (the phrase holds the
//      number the server counted).
//   2. runPurge — counts AGAIN, reads the ids it will delete, and refuses (409 STALE_PREVIEW, with the new count) when
//      the typed phrase does not carry exactly that number. Then it deletes those ids — by id AND the target's rule
//      again, so a row that changed in between (a request re-opened, an operation that took money) is left alone and
//      the deletion can never be bigger than what was confirmed.
//   3. One audit line (`admin.data.purged`: the org, the actor's id, the target, the window and the two counts — never
//      a row or its contents) and a notice to the other people who may delete old records.
//
// AN OPERATION THAT GOES TAKES ITS OWED WORK WITH IT: a debrief action is an open notice on a named person that only
// completing, deleting or reassigning the action resolves — and the purge's cascade deletes the action. So the open
// actions of each chunk are read BEFORE it goes and resolved (system:purged) once it has, and the hull bookings an
// operation still holds are cancelled with it (as deleteOperation does). Neither is ever done for an operation the
// delete did not take.
//
// Bounded: a window from lib/console/purgeTargets.ts PURGE_WINDOWS_DAYS only (no 0, no negative), every date a row
// carries before the cut-off (a record closed yesterday is not old because it was filed long ago), at most
// PURGE_MAX_ROWS a purge, and a request only once it is CLOSED (an open request is never a candidate). The rules live
// in lib/console/purgeTargets.ts and are applied by `eligible()` below, the one place each target's filter is written.
//
// lib/db/eras.ts zeroes the stores with signed entries instead), so the page offers no module reset.
//
// Every read and write is org-scoped and fails closed on a missing org. A failure is said: a count that could not be
// read refuses, and a delete that stops half way reports how many went (never more than it did).

import { supabase, broadcastToOrg } from './common.js';
import { readExactly, countExactly, chunksOf, ExactReadError } from './exactReads.js';
import { notify, resolveNotifications } from './notifications.js';
import { releaseBookingsOfDeletedOperations } from './fleetBookings.js';
import { dropAiReads } from './intelCommon.js';
import { forgetOperationsDiscordLines } from './commsLog.js';
import { securityAudit } from '../audit.js';
import { fileAuditLine } from './auditLog.js';
import { RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { TERMINAL_REQUEST_STATUSES } from '../requestStates.js';
import { INTEL_REVIEW_STATES } from '../intelVocab.js';
import { intelReaderOf, type IntelReader } from '../intelReader.js';
import { applyMarkerGate, unheldMarkerEmbed, type MarkerLinkTable } from './markerGate.js';
import {
    ADVISORIES_BEYOND_RUNNER_KEPT, REPORTS_BEYOND_RUNNER_KEPT, DECISIONS_OFF_BOARD_KEPT, PURGE_MAX_ROWS, isPurgeTargetId, isPurgeWindow, phraseConfirms, purgeCutoff, purgePhrase, purgeTarget,
    type PurgeTargetId, type PurgeWindowDays,
} from '../console/purgeTargets.js';
import type { PurgePreview, PurgeResult } from '../../types.js';

const log = baseLog.child({ module: 'db.purge' });

/** The purge's own permission: who is told, and the audience a notice reaches. */
export const PURGE_PERMISSION = 'admin:data:purge';
/** A cascade line is counted only up to this many purged rows (a head count a chunk); past it, it is said, not counted. */
export const PURGE_CASCADE_COUNT_MAX = 2_000;
/** The crew rows read to count the members whose records list the purged operations; past it, the figure is unknown. */
export const PURGE_MEMBER_ROWS_MAX = 20_000;
/** The open debrief actions one chunk of operations may carry; past it the chunk is not deleted (they could not all be resolved). */
export const PURGE_OPEN_ACTIONS_MAX = 5_000;
/** lib/db/opDebrief.ts ACTION_SOURCE — a debrief action's owed-work notice (tests/consolePurge.test.ts holds the two equal). */
export const DEBRIEF_ACTION_SOURCE = 'operation_action';
/** lib/db/opSeats.ts SEAT_ASK_SOURCE — an open seat request's owed-work notice (the Operations rework). */
export const SEAT_ASK_SOURCE = 'operation_seat_request';

/** An open seat request of a purged operation: its id and the asker's org (its notice may sit in an ally's org too). */
interface PurgedAsk { id: number; operation_id: string; user_id: number; askerOrg: string | null }

export const PURGE_UNREADABLE = "The records couldn't be counted. Nothing was deleted. Try again.";
export const PURGE_OVER_LIMIT = `That is more than ${PURGE_MAX_ROWS.toLocaleString('en-GB')} records at once. Choose an older cut-off first.`;
export const PURGE_STALE_WORDS = 'The count changed since you looked. Type the new phrase to confirm.';

/** The untyped door: one filter written once for five tables. */
interface PurgeQuery extends PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null; count: number | null }> {
    eq(col: string, val: unknown): PurgeQuery;
    neq(col: string, val: unknown): PurgeQuery;
    in(col: string, vals: readonly unknown[]): PurgeQuery;
    is(col: string, val: null): PurgeQuery;
    not(col: string, op: string, val: unknown): PurgeQuery;
    lte(col: string, val: number): PurgeQuery;
    lt(col: string, val: string): PurgeQuery;
    or(filters: string): PurgeQuery;
    order(col: string, opts?: { ascending?: boolean }): PurgeQuery;
    range(from: number, to: number): PurgeQuery;
    select(cols: string): PurgeQuery;
}
interface PurgeTable {
    select(cols: string, opts?: { count?: 'exact'; head?: boolean }): PurgeQuery;
    delete(opts?: { count?: 'exact' }): PurgeQuery;
}
const table = (name: string): PurgeTable => (supabase as unknown as { from: (t: string) => PurgeTable }).from(name);

/** An operation the treasury has not settled is kept while it carries money (a take or costs). */
const SETTLED_OR_MONEYLESS = 'settle_ready_at.is.null,settled_at.not.is.null,and(or(total_uec.is.null,total_uec.eq.0),total_costs.eq.0)';

/**
 * A request that earned aUEC is kept. Its fee is booked on the treasury desk only when that figure is above 0
 * (lib/db/requestFee.ts), so no request a fee line names is ever purged; jobs with a figure from before fees were booked are
 * kept too (the conservative side). In SQL, so the count, the id read and the delete agree.
 */
const EARNED_NOTHING = 'uec_earned.is.null,uec_earned.lte.0';

/**
 * Who runs the purge, as Intelligence reads them. An advisory or an intel report is counted, read and deleted only when
 * its runner clears it by level and every caveat (intel:manage clears all); never by having issued or filed it (the
 * conservative leg: an issuer or filer above their own clearance keeps it). Absent, the runner is nobody: level 0,
 * nothing held (fail closed).
 */
const RUNNER_NOBODY: IntelReader = intelReaderOf(null);

/** The targets the purge judges against its runner: each one's caveat links and what a judged runner is told stays. */
const JUDGED_TARGETS: Partial<Record<PurgeTargetId, { links: MarkerLinkTable; kept: string }>> = {
    warrants: { links: 'warrant_limiting_markers', kept: ADVISORIES_BEYOND_RUNNER_KEPT },
    intel: { links: 'intel_report_limiting_markers', kept: REPORTS_BEYOND_RUNNER_KEPT },
};
const judgedTarget = (target: PurgeTargetId, runner: IntelReader): { links: MarkerLinkTable; kept: string } | null =>
    (runner.bypass ? null : JUDGED_TARGETS[target] ?? null);
const judgesRunner = (target: PurgeTargetId, runner: IntelReader): boolean => judgedTarget(target, runner) !== null;

/** The select a read of the target makes: a judged one carries its caveat anti-join embed. */
const judgedSelect = (target: PurgeTargetId, cols: string, runner: IntelReader): string => {
    const judged = judgedTarget(target, runner);
    return judged ? `${cols}, ${unheldMarkerEmbed(judged.links)}` : cols;
};

/** The caveat half of the runner's judgement, on a read whose select is judgedSelect's (the Intelligence reads' anti-join). */
const judgedCaveats = (q: PurgeQuery, target: PurgeTargetId, runner: IntelReader): PurgeQuery =>
    (judgesRunner(target, runner) ? applyMarkerGate(q, { bypass: false, held: [...runner.held] }) : q);

/**
 * The ONE place each target's rule is written (lib/console/purgeTargets.ts says it in words): this org, EVERY date the
 * row carries before the cut-off (the first is never null; the others only when set), and the target's own condition.
 * Applied to the count, the id read and each delete. An advisory's or a report's level is judged here against its
 * runner; its caveats on the count and the id read (judgedCaveats: a DELETE carries no embed). A closed advisory's
 * caveats never change (an amend refuses a rescinded or claimed one); a report's can (an edit), so the delete takes only
 * the ids the judged read returned, by id, under this rule again.
 */
export function eligible(q: PurgeQuery, target: PurgeTargetId, organizationId: string, cutoff: string, runner: IntelReader = RUNNER_NOBODY): PurgeQuery {
    if (!organizationId) throw new Error('eligible: organizationId is required');
    const t = purgeTarget(target);
    const [first, ...rest] = t.dateColumns;
    let out = q.eq('organization_id', organizationId).lt(first, cutoff);
    // A row closed, concluded, settled or decided since the cut-off is not old, however long ago it was filed.
    for (const col of rest) out = out.or(`${col}.is.null,${col}.lt.${cutoff}`);
    switch (target) {
        case 'operations': out = out.eq('status', 'Concluded').or(SETTLED_OR_MONEYLESS); break;
        // Closed only: an open request is never deleted. One that earned aUEC is kept (its fee line stands).
        case 'requests': out = out.in('status', [...TERMINAL_REQUEST_STATUSES]).or(EARNED_NOTHING); break;
        case 'warrants':
            out = out.in('status', ['Claimed', 'Cancelled']);
            if (judgesRunner(target, runner)) out = out.lte('classification_level', runner.level);
            break;
        // v15's reach exactly, in the case table's own words; an application declined or withdrawn. A conduct, vetting,
        // transfer or ban-appeal case is evidence and is never purged.
        case 'applications': out = out.eq('kind', 'application').in('outcome', ['declined', 'withdrawn']); break;
        // A report still waiting for review is open work (its verifiers' owed rows, its filer's questions): never purged.
        case 'intel':
            out = out.in('review_state', INTEL_REVIEW_STATES.filter((s) => s !== 'unverified'));
            if (judgesRunner(target, runner)) out = out.lte('classification_level', runner.level);
            // A decision record is read on the request board alone (intel:manage off the board included): kept from anyone else.
            if (!runner.board) out = out.neq('record_kind', 'decision');
            break;
    }
    return out;
}

/** A target and a window as the action takes them, refused in words when either is not one. */
export function purgeArgs(rawTarget: unknown, rawDays: unknown): { target: PurgeTargetId; olderThanDays: PurgeWindowDays } {
    if (!isPurgeTargetId(rawTarget)) throw new Error('Choose what to delete.');
    if (!isPurgeWindow(rawDays)) throw new Error('Choose how old: 30, 90, 180, 365 or 730 days.');
    return { target: rawTarget, olderThanDays: rawDays };
}

/** The eligible rows' head count, judged against the runner. */
const headEligible = (target: PurgeTargetId, organizationId: string, cutoff: string, runner: IntelReader): PurgeQuery =>
    judgedCaveats(eligible(table(purgeTarget(target).table).select(judgedSelect(target, 'id', runner), { count: 'exact', head: true }), target, organizationId, cutoff, runner), target, runner);

const countEligible = (target: PurgeTargetId, organizationId: string, cutoff: string, runner: IntelReader): Promise<number> =>
    countExactly(`the ${purgeTarget(target).rowWords}`, () => headEligible(target, organizationId, cutoff, runner));

const readEligibleIds = (target: PurgeTargetId, organizationId: string, cutoff: string, cap: number, runner: IntelReader): Promise<Array<string | number>> =>
    readExactly<{ id: string | number }>(`the ${purgeTarget(target).rowWords}`, cap,
        () => headEligible(target, organizationId, cutoff, runner),
        (from, to) => judgedCaveats(eligible(table(purgeTarget(target).table).select(judgedSelect(target, 'id', runner)), target, organizationId, cutoff, runner), target, runner)
            .order('id', { ascending: true }).range(from, to))
        .then((rows) => rows.map((r) => r.id));

/** The rows of each counted cascade table that go with these parents; null when not counted (too many, or a read failed). */
async function cascadeCounts(target: PurgeTargetId, ids: ReadonlyArray<string | number> | null): Promise<Array<{ table: string; words: string; count: number | null }>> {
    const t = purgeTarget(target);
    return Promise.all(t.cascade.map(async (child) => {
        if (ids === null) return { table: child.table, words: child.words, count: null };
        try {
            let n = 0;
            for (const chunk of chunksOf([...ids])) {
                n += await countExactly(child.words, () => table(child.table).select(child.column, { count: 'exact', head: true }).in(child.column, chunk));
            }
            return { table: child.table, words: child.words, count: n };
        } catch (err) {
            log.warn('purge: a cascade count failed', { target, table: child.table, err });
            return { table: child.table, words: child.words, count: null };
        }
    }));
}

/**
 * How many members' records list these operations ("op credits on 389 member records" — 1n): the distinct members on
 * their crew lists. Null when it could not be counted (a read failed, or more crew rows than PURGE_MEMBER_ROWS_MAX).
 */
async function membersOnRecord(organizationId: string, operationIds: ReadonlyArray<string | number>): Promise<number | null> {
    try {
        const seen = new Set<number>();
        let read = 0;
        for (const chunk of chunksOf([...operationIds])) {
            const rows = await readExactly<{ user_id: number }>('the crew of these operations', PURGE_MEMBER_ROWS_MAX - read,
                () => table('operation_participants').select('user_id', { count: 'exact', head: true }).in('operation_id', chunk),
                (from, to) => table('operation_participants').select('user_id').in('operation_id', chunk)
                    .order('operation_id', { ascending: true }).order('user_id', { ascending: true }).range(from, to));
            read += rows.length;
            for (const r of rows) seen.add(r.user_id);
        }
        return seen.size;
    } catch (err) {
        log.warn('purge: the members on record could not be counted', { organizationId, err });
        return null;
    }
}

/**
 * admin:data_purge_preview — the exact count, what goes with it, what stays and the phrase. Nothing is written. A
 * count over PURGE_MAX_ROWS says so (`overLimit`): the confirm will refuse it.
 */
export async function previewPurge(organizationId: string, rawTarget: unknown, rawDays: unknown, nowMs: number = Date.now(), runner: IntelReader = RUNNER_NOBODY): Promise<PurgePreview> {
    if (!organizationId) throw new Error('previewPurge: organizationId is required');
    const { target, olderThanDays } = purgeArgs(rawTarget, rawDays);
    const cutoff = purgeCutoff(olderThanDays, nowMs);
    let count: number;
    try {
        count = await countEligible(target, organizationId, cutoff, runner);
    } catch (err) {
        log.warn('purge: the preview count failed', { organizationId, target, err });
        throw new Error(PURGE_UNREADABLE, { cause: err });
    }
    let ids: Array<string | number> | null = null;
    if (count > 0 && count <= PURGE_CASCADE_COUNT_MAX) {
        try {
            ids = await readEligibleIds(target, organizationId, cutoff, PURGE_CASCADE_COUNT_MAX, runner);
        } catch (err) {
            log.warn('purge: the preview id read failed; cascade lines go uncounted', { organizationId, target, err });
        }
    }
    const t = purgeTarget(target);
    const judged = judgedTarget(target, runner);
    const preview: PurgePreview = {
        target,
        olderThanDays,
        cutoff,
        count,
        cascade: count === 0 ? t.cascade.map((c) => ({ table: c.table, words: c.words, count: 0 })) : await cascadeCounts(target, ids),
        alsoGoes: t.alsoGoes.map((c) => c.words),
        // A runner the purge judges keeps what they do not clear; an intel:manage runner is told nothing is kept (it is not).
        survives: [...t.survives, ...(judged ? [judged.kept] : []), ...(target === 'intel' && !runner.board ? [DECISIONS_OFF_BOARD_KEPT] : [])],
        phrase: purgePhrase(target, count),
        overLimit: count > PURGE_MAX_ROWS,
    };
    if (target === 'operations') preview.members = count === 0 ? 0 : ids === null ? null : await membersOnRecord(organizationId, ids);
    return preview;
}

function stalePhrase(organizationId: string, fields: Record<string, unknown>, data: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(PURGE_STALE_WORDS, {
        auditEvent: 'admin.data.purge_stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_PREVIEW',
        httpStatus: 409,
        fields: { organizationId, ...fields },
        data,
    });
}

/**
 * The id-less signal that tells each target's open screens their list changed — every client handler for these takes
 * an empty payload as "refetch the list, gated". One literal per target (purgeTargets.ts `event` names the same word),
 * so tests/realtimeChannelParity.test.ts classifies every emit; a dynamic event would be unclassifiable.
 */
export function announcePurge(organizationId: string, target: PurgeTargetId): void {
    if (!organizationId) throw new Error('announcePurge: organizationId is required');
    switch (target) {
        case 'operations': broadcastToOrg(organizationId, 'operation_update', {}); break;
        case 'requests': broadcastToOrg(organizationId, 'request_update', {}); break;
        case 'warrants': broadcastToOrg(organizationId, 'intel_update', {}); break;
        case 'intel': broadcastToOrg(organizationId, 'intel_update', {}); break;
        case 'applications': broadcastToOrg(organizationId, 'hr_update', {}); break;
    }
}

/** The other people who may delete old records are told what happened (fyi; generic words, a link). */
async function tellOtherHolders(organizationId: string, actorUserId: number, words: { title: string; body: string }): Promise<void> {
    try {
        await notify({
            organizationId,
            to: { permission: 'admin:data:purge' },
            kind: 'fyi',
            category: 'org_business',
            source: 'console',
            type: 'console',
            title: words.title,
            body: words.body,
            link: 'admin',
            push: false,
            excludeUserIds: [actorUserId],
        });
    } catch (err) {
        // The deletion stands and its audit line is filed; a notice that did not go is logged, not a failed purge.
        log.error('purge: the notice to the other holders failed', { organizationId, err });
    }
}

/**
 * How much of what the rule names went: all of it, some (a delete that stopped part way), or what a runner the purge judged
 * could read. The last is said the same whether or not anything they could not read is left: the holders it reaches are not
 * judged, so a word that turned on what is left would tell one below it that such a record exists.
 */
export type PurgeNoticeScope = 'all' | 'partial' | 'runner';

/** What the other holders are told after a purge: what went, never a count or a row. */
export function purgeNoticeWords(target: PurgeTargetId, olderThanDays: PurgeWindowDays, scope: PurgeNoticeScope): { title: string; body: string } {
    const label = purgeTarget(target).label;
    const body = scope === 'partial' ? `Some ${label.toLowerCase()} older than ${olderThanDays} days. The rest are still there.`
        : scope === 'runner' ? `${label} older than ${olderThanDays} days that the person who ran it could read.`
            : `${label} older than ${olderThanDays} days.`;
    return { title: 'Old records were deleted', body };
}

/**
 * The records a reader of the log may not all see: an operation (level and caveats, projectOperationForViewer), an
 * application (028's case access), an advisory or an intel report (level and caveats). The log's readers are judged by none
 * of these, so the line carries no count, and says the same whether the purge finished or stopped part way (a word that it
 * stopped would tell them some existed). The runner saw the count in the confirm phrase; the security log keeps it.
 */
const UNCOUNTED_IN_AUDIT: ReadonlySet<PurgeTargetId> = new Set<PurgeTargetId>(['operations', 'applications', 'warrants', 'intel']);

/**
 * The purge's audit line: "purged 1,847 service requests older than 90 days". The count only where every reader of the log
 * may know it (UNCOUNTED_IN_AUDIT, as the holders' notice says no count, purgeNoticeWords); a target judged against its
 * runner says so.
 */
export function purgeAuditWords(target: PurgeTargetId, olderThanDays: PurgeWindowDays, deleted: number, confirmed: number): string {
    const label = purgeTarget(target).label.toLowerCase();
    if (UNCOUNTED_IN_AUDIT.has(target)) {
        return `purged ${label} older than ${olderThanDays} days${JUDGED_TARGETS[target] ? ' that they could read' : ''}`;
    }
    const n = (v: number): string => v.toLocaleString('en-GB');
    return deleted < confirmed
        ? `purged ${n(deleted)} of ${n(confirmed)} ${label} older than ${olderThanDays} days; the rest are still there`
        : `purged ${n(deleted)} ${label} older than ${olderThanDays} days`;
}

/** The open debrief actions of these operations (operation → its open action entry ids). Throws when it cannot read them all. */
async function readOpenActions(operationIds: ReadonlyArray<string | number>): Promise<Map<string, number[]>> {
    const rows = await readExactly<{ id: number; operation_id: string }>('the open debrief actions', PURGE_OPEN_ACTIONS_MAX,
        () => table('operation_aar_entries').select('id', { count: 'exact', head: true })
            .in('operation_id', operationIds).eq('category', 'action_item').is('done_at', null),
        (from, to) => table('operation_aar_entries').select('id, operation_id')
            .in('operation_id', operationIds).eq('category', 'action_item').is('done_at', null)
            .order('id', { ascending: true }).range(from, to));
    const out = new Map<string, number[]>();
    for (const r of rows) {
        const key = String(r.operation_id);
        const list = out.get(key);
        if (list) list.push(r.id); else out.set(key, [r.id]);
    }
    return out;
}

/** The open seat requests of these operations, read exactly (with each asker's org). Throws when it cannot read them all. */
async function readOpenAsksOf(operationIds: ReadonlyArray<string | number>): Promise<PurgedAsk[]> {
    const rows = await readExactly<{ id: number; operation_id: string; user_id: number }>('the open seat requests', PURGE_OPEN_ACTIONS_MAX,
        () => table('operation_slot_assignments').select('id', { count: 'exact', head: true })
            .in('operation_id', operationIds).eq('status', 'applied'),
        (from, to) => table('operation_slot_assignments').select('id, operation_id, user_id')
            .in('operation_id', operationIds).eq('status', 'applied')
            .order('id', { ascending: true }).range(from, to));
    // Each asker's org: an accepted ally's member had the request's notices filed in their own org too.
    const orgOf = new Map<number, string | null>();
    for (const ids of chunksOf([...new Set(rows.map((x) => Number(x.user_id)))])) {
        const { data, error } = await table('users').select('id, organization_id').in('id', ids).order('id', { ascending: true }).range(0, ids.length - 1);
        if (error) throw new Error('the askers could not be read');
        for (const u of (data ?? []) as Array<{ id: number; organization_id: string | null }>) orgOf.set(Number(u.id), u.organization_id ?? null);
    }
    return rows.map((x) => ({ id: x.id, operation_id: x.operation_id, user_id: x.user_id, askerOrg: orgOf.get(Number(x.user_id)) ?? null }));
}

/** The subjects of a chunk of records (org-scoped; a chunk is at most IN_LIST_CHUNK ids). Throws when it cannot read them. */
async function subjectsOfRecords(organizationId: string, ids: ReadonlyArray<string | number>): Promise<Array<string | null>> {
    const { data, error } = await table('intel_reports').select('subject_id').eq('organization_id', organizationId).in('id', ids);
    if (error) throw new Error('the subjects of the records could not be read');
    return ((data ?? []) as Array<{ subject_id: string | null }>).map((r) => r.subject_id);
}

/** After a chunk of operations went: their open actions and seat requests resolved (system:purged), their held hulls let go. Best-effort. */
async function afterOperationsGone(organizationId: string, actorUserId: number, goneIds: ReadonlyArray<string | number>, openActions: ReadonlyMap<string, number[]>, openAsks: readonly PurgedAsk[] = []): Promise<void> {
    const gone = new Set(goneIds.map(String));
    for (const ask of openAsks) {
        if (!gone.has(String(ask.operation_id))) continue;
        for (const org of new Set([organizationId, ...(ask.askerOrg ? [ask.askerOrg] : [])])) {
            try {
                await resolveNotifications({
                    organizationId: org, source: SEAT_ASK_SOURCE, sourceId: String(ask.id), resolvedBy: { by: 'system', reason: 'purged' }, scope: 'group',
                });
            } catch (err) {
                log.error("purge: a purged seat request is still owed on somebody's badge", { organizationId: org, askId: ask.id, err });
            }
        }
    }
    for (const [operationId, entryIds] of openActions) {
        if (!gone.has(operationId)) continue;
        for (const entryId of entryIds) {
            try {
                await resolveNotifications({
                    organizationId, source: DEBRIEF_ACTION_SOURCE, sourceId: String(entryId), resolvedBy: { by: 'system', reason: 'purged' }, scope: 'group',
                });
            } catch (err) {
                log.error('purge: a purged debrief action is still owed on somebody\'s badge', { organizationId, operationId, entryId, err });
            }
        }
    }
    if (gone.size === 0) return;
    try {
        await releaseBookingsOfDeletedOperations(organizationId, [...gone], actorUserId);
    } catch (err) {
        log.error('purge: the hull bookings of purged operations were not cancelled', { organizationId, err });
    }
}

/**
 * admin:data_purge — re-counts, checks the typed phrase against THAT count (409 STALE_PREVIEW otherwise), deletes the
 * counted ids under the same rule, files the audit line and tells the other holders. Returns what was confirmed and
 * what was deleted; a delete that stops half way throws, naming how many went.
 */
export async function runPurge(organizationId: string, actorUserId: number, rawTarget: unknown, rawDays: unknown, phrase: unknown, nowMs: number = Date.now(), runner: IntelReader = RUNNER_NOBODY): Promise<PurgeResult> {
    if (!organizationId) throw new Error('runPurge: organizationId is required');
    const { target, olderThanDays } = purgeArgs(rawTarget, rawDays);
    const t = purgeTarget(target);
    const cutoff = purgeCutoff(olderThanDays, nowMs);
    let count: number;
    try {
        count = await countEligible(target, organizationId, cutoff, runner);
    } catch (err) {
        log.warn('purge: the confirm count failed', { organizationId, target, err });
        throw new Error(PURGE_UNREADABLE, { cause: err });
    }
    if (count > PURGE_MAX_ROWS) throw new Error(PURGE_OVER_LIMIT);
    if (!phraseConfirms(phrase, target, count)) {
        throw stalePhrase(organizationId, { target, olderThanDays, count }, { count, phrase: purgePhrase(target, count) });
    }
    let ids: Array<string | number>;
    try {
        ids = await readEligibleIds(target, organizationId, cutoff, PURGE_MAX_ROWS, runner);
    } catch (err) {
        if (err instanceof ExactReadError && err.problem === 'over_cap') throw new Error(PURGE_OVER_LIMIT, { cause: err });
        log.warn('purge: the id read failed', { organizationId, target, err });
        throw new Error(PURGE_UNREADABLE, { cause: err });
    }
    // The rows moved between the count and the read: what was confirmed is no longer what would go.
    if (ids.length !== count) {
        throw stalePhrase(organizationId, { target, olderThanDays, count: ids.length }, { count: ids.length, phrase: purgePhrase(target, ids.length) });
    }

    let deleted = 0;
    let failure: unknown = null;
    for (const chunk of chunksOf(ids)) {
        // An operation's open debrief actions are read before it goes: once the cascade has taken them, nothing could.
        let openActions: Map<string, number[]> = new Map();
        let openAsks: PurgedAsk[] = [];
        if (target === 'operations') {
            try {
                openActions = await readOpenActions(chunk);
                openAsks = await readOpenAsksOf(chunk);
                // Their Discord channels' comms log lines go first (049 keeps a deleted operation's lines with no operation, and
                // a channel's key does not say whose it was; a classified operation's would reach every reader). A removal that
                // fails refuses the chunk.
                await forgetOperationsDiscordLines(organizationId, chunk.map(String));
            } catch (err) {
                failure = err;
                break;
            }
        }
        // A purged record takes its subject's AI reads with it: dropped before the chunk goes (a drop that fails deletes
        // nothing) and after it (a read stored in between).
        if (target === 'intel') {
            try {
                await dropAiReads(organizationId, await subjectsOfRecords(organizationId, chunk));
            } catch (err) {
                failure = err;
                break;
            }
        }
        const { data, error, count: n } = await eligible(table(t.table).delete({ count: 'exact' }).in('id', chunk), target, organizationId, cutoff, runner)
            .select(target === 'intel' ? 'id, subject_id' : 'id');
        if (error) { failure = error; break; }
        deleted += typeof n === 'number' ? n : 0;
        if (target === 'intel') {
            const subjects = Array.isArray(data) ? (data as Array<{ subject_id?: string | null }>).map((r) => r.subject_id) : [];
            try {
                await dropAiReads(organizationId, subjects);
            } catch (err) {
                log.error('purge: the AI reads of purged records were not dropped after the delete', { organizationId, err });
            }
        }
        if (target === 'operations') {
            const gone = Array.isArray(data) ? (data as Array<{ id: string | number }>).map((r) => r.id) : [];
            await afterOperationsGone(organizationId, actorUserId, gone, openActions, openAsks);
        }
    }

    securityAudit({
        event: 'admin.data.purged',
        outcome: failure ? 'partial' : 'allowed',
        organizationId,
        actorUserId,
        target,
        olderThanDays,
        confirmed: count,
        deleted,
    });
    // The org's audit log: one signed line whatever was deleted, in our words. Never blocks the purge.
    await fileAuditLine({
        organizationId,
        actor: { kind: 'member', userId: actorUserId },
        action: 'platform.data.purged',
        detail: purgeAuditWords(target, olderThanDays, deleted, count),
    });
    if (deleted > 0) {
        announcePurge(organizationId, target);
        // A run judged against its runner (a level or caveat, or off the request board) says so whatever it left: never a
        // count of what is left, which every purge holder would read whatever they clear.
        const scope: PurgeNoticeScope = failure ? 'partial'
            : judgesRunner(target, runner) || (target === 'intel' && !runner.board) ? 'runner' : 'all';
        await tellOtherHolders(organizationId, actorUserId, purgeNoticeWords(target, olderThanDays, scope));
    }
    if (failure) {
        log.error('purge: a delete failed part way', { organizationId, target, deleted, confirmed: count, err: failure });
        throw new Error(`${deleted} of ${count} were deleted; the rest could not be. Nothing else changed. Try again.`);
    }
    return { target, olderThanDays, confirmed: count, deleted };
}
