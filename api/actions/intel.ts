import * as db from '../../lib/db.js';
import { aiSummaryLimiter } from '../../lib/authRateLimit.js';
import { IntelThreatLevel } from '../../types.js';
import type { IntelSubjectType, User } from '../../types.js';
import { securityAudit } from '../../lib/audit.js';
import {
    fileRecord, updateReport, withdrawReport, deleteReport, bulkDelete, previewAccept, acceptReport, rejectReport, reopenReport, moveReport, askReport,
    answerQuestion, overrideStanding, clearOverride, type IntelActor, type FilePayload, type UpdatePayload,
} from '../../lib/db/intelRecords.js';
import {
    issueAdvisory, amendAdvisory, rescindAdvisory, keepAdvisory, deleteAdvisory, addAdvisoryNote,
    type IssuePayload, type AmendPayload,
} from '../../lib/db/intelAdvisories.js';
import { raiseBulletin, renewBulletin, endBulletin, deleteBulletin, bulletinSeen, type RaisePayload } from '../../lib/db/intelBulletins.js';
import {
    postTask, takeTask, leaveTask, closeTask, reopenTask, askForEyes, answerEyes, dismissEyes, watchSubject, unwatchSubject, type PostTaskPayload,
} from '../../lib/db/intelTasks.js';
import { setSourceTier, ensureFeedTiers, updateFeed, deleteFeed, type FeedUpdate } from '../../lib/db/intelSources.js';
import { generateAiRead } from '../../lib/db/intelAiRead.js';
import { intelRefusal } from '../../lib/db/intelCommon.js';

// =============================================================================
// Intelligence: every Intelligence write. Each lives in `intel:` (PROTECTED, Client-denied by the Client ROLE ID, behind the
// module switch: api/services.ts), mapped in fullPermissionMap; the advisory writers sit on `warrant:create` /
// `warrant:manage` and also need `intel:view` (checked in lib/db/intelAdvisories.ts). The member is ALWAYS the dispatcher's
// resolved `payload.user` (their office grants included), never a client field; the org is ALWAYS the dispatcher's.
//
// The v15 names that no longer mean anything answer RETIRED_ACTION_WORDS in api/services.ts (400 in words): every
// `warrant:` action, the v15 reads (intel:list, get_dossier, get_reports, get_recent, hub_stats, get_stats, get_bulletins,
// update_affiliation, alliance:get_dossier), the `admin:` feed actions, which moved here behind the switch, and
// intel:deduplicate.
// =============================================================================

/** The dispatcher's resolved caller as an Intelligence actor (their id forced, their clearance and markers read once). */
function actorOf(payload: { user?: User; userId?: number }): IntelActor {
    const u = payload.user;
    if (!u || typeof u.id !== 'number' || u.id !== payload.userId) throw new Error('intel: no resolved member');
    return u as unknown as IntelActor;
}
const orgOf = (payload: { organizationId?: string }): string => {
    if (!payload.organizationId) throw new Error('intel: organizationId is required');
    return payload.organizationId;
};

/**
 * The authed member AS the gate sees them: the dispatcher opened the action on their resolved set, so the clearance reads
 * below read the same, their live office grants included. Undefined when there is no member.
 */
async function actingViewer(userId: number | undefined, organizationId: string | undefined, resolved?: User) {
    if (!userId) return undefined;
    if (resolved && resolved.id === userId && organizationId && resolved.organizationId === organizationId) return resolved;
    return (await db.resolveActingUser(await db.getUserById(userId, organizationId))) ?? undefined;
}

interface Base { user?: User; userId?: number; organizationId?: string }
interface IntelSearchPayload extends Base {
    query: string;
    subjectType?: IntelSubjectType;
    threatLevel?: unknown;
    classifiedOnly?: unknown;
}
const INTEL_THREAT_LEVELS: readonly string[] = Object.values(IntelThreatLevel);

/** intel:search's threat filter. Absent means every level; an unknown value is refused, never silently widened. */
function searchThreatLevel(raw: unknown): IntelThreatLevel | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw === 'string' && INTEL_THREAT_LEVELS.includes(raw)) return raw as IntelThreatLevel;
    throw new Error('Unknown threat level.');
}

/** v15's update_report sent `{ id, updates }`; v16 sends the fields beside `reportId`. */
const updateFieldsOf = (p: Record<string, unknown>): UpdatePayload =>
    (p.updates && typeof p.updates === 'object' ? p.updates : p) as UpdatePayload;

export const intelActions = {
    // ── Records: filing, the encounter, the filer's own edit and withdrawal ──────────────────────
    'intel:file_report': (p: Base & FilePayload) => fileRecord(orgOf(p), actorOf(p), p, { kind: 'report' }),
    'intel:log_encounter': (p: Base & FilePayload) => fileRecord(orgOf(p), actorOf(p), p, { kind: 'encounter' }),
    // The stale-tab alias until 16.1: its level becomes the suggestion and read gate, its caveats are kept through the same
    // ceiling; its threat, tags and evidence are ignored.
    'intel:create_report': (p: Base & FilePayload) => fileRecord(orgOf(p), actorOf(p), p, { kind: 'report', alias: true }),
    'intel:update_report': (p: Base & { id?: string; reportId?: string } & Record<string, unknown>) =>
        updateReport(orgOf(p), actorOf(p), p.reportId ?? p.id, updateFieldsOf(p)),
    'intel:withdraw_report': (p: Base & { reportId?: string }) => withdrawReport(orgOf(p), actorOf(p), p.reportId),
    'intel:delete_report': async (p: Base & { reportId?: string }) => {
        const out = await deleteReport(orgOf(p), actorOf(p), p.reportId);
        securityAudit({ event: 'intel.record.deleted', outcome: 'allowed', organizationId: p.organizationId, actorUserId: p.userId, reportId: out.id });
        return out;
    },
    'intel:bulk_add_tags': ({ reportIds, tags, organizationId }: Base & { reportIds?: unknown; tags?: unknown }) => db.bulkAddIntelTags(reportIds, tags, organizationId),
    'intel:bulk_update_affiliation': ({ reportIds, affiliatedOrg, organizationId }: Base & { reportIds: string[]; affiliatedOrg: string }) =>
        db.bulkUpdateIntelAffiliation(reportIds, affiliatedOrg, organizationId),
    'intel:bulk_delete_reports': async (p: Base & { reportIds?: unknown; advisoryIds?: unknown }) => {
        const out = await bulkDelete(orgOf(p), actorOf(p), p);
        securityAudit({ event: 'intel.record.bulk_deleted', outcome: 'allowed', organizationId: p.organizationId, actorUserId: p.userId, ...out });
        return out;
    },

    // ── Review (intel:verify) and the filer's answer ────────────────────────────────────────────
    'intel:preview_accept': (p: Base & { reportId?: unknown; level?: unknown; markerIds?: unknown }) => previewAccept(orgOf(p), actorOf(p), p),
    'intel:accept_report': (p: Base & { reportId?: unknown; fromSubjectId?: unknown; level?: unknown; markerIds?: unknown; subjectKind?: unknown }) => acceptReport(orgOf(p), actorOf(p), p),
    'intel:reject_report': (p: Base & { reportId?: unknown; fromSubjectId?: unknown; reason?: unknown }) => rejectReport(orgOf(p), actorOf(p), p),
    // A decided report back to unverified (the verifiers owe it again; its filer is told).
    'intel:reopen_report': (p: Base & { reportId?: unknown }) => reopenReport(orgOf(p), actorOf(p), p),
    // One report filed under the wrong handle, onto the right subject: both subjects are named in the audit by id.
    'intel:move_report': async (p: Base & { reportId?: unknown; fromSubjectId?: unknown; subjectId?: unknown; handle?: unknown; subjectKind?: unknown }) => {
        const out = await moveReport(orgOf(p), actorOf(p), p);
        securityAudit({ event: 'intel.record.moved', outcome: 'allowed', organizationId: p.organizationId, actorUserId: p.userId, reportId: out.id, fromSubjectId: out.fromSubjectId, toSubjectId: out.subjectId });
        return out;
    },
    'intel:ask_report': (p: Base & { reportId?: unknown; question?: unknown }) => askReport(orgOf(p), actorOf(p), p),
    'intel:answer_question': (p: Base & { questionId?: unknown; answer?: unknown }) => answerQuestion(orgOf(p), actorOf(p), p),
    'intel:override_standing': (p: Base & { subjectId?: unknown; word?: unknown; reason?: unknown; level?: unknown }) => overrideStanding(orgOf(p), actorOf(p), p),
    'intel:clear_override': (p: Base & { subjectId?: unknown }) => clearOverride(orgOf(p), actorOf(p), p),

    // ── Advisories (warrant:create / warrant:manage, plus intel:view) ───────────────────────────
    'intel:issue_advisory': (p: Base & IssuePayload) => issueAdvisory(orgOf(p), actorOf(p), p),
    'intel:amend_advisory': (p: Base & AmendPayload) => amendAdvisory(orgOf(p), actorOf(p), p),
    'intel:rescind_advisory': (p: Base & { advisoryId?: unknown; reason?: unknown }) => rescindAdvisory(orgOf(p), actorOf(p), p),
    'intel:keep_advisory': (p: Base & { advisoryId?: unknown; reviewDueAt?: unknown }) => keepAdvisory(orgOf(p), actorOf(p), p),
    'intel:delete_advisory': async (p: Base & { advisoryId?: unknown }) => {
        const out = await deleteAdvisory(orgOf(p), actorOf(p), p);
        securityAudit({ event: 'intel.advisory.deleted', outcome: 'allowed', organizationId: p.organizationId, actorUserId: p.userId, advisoryId: out.id });
        return out;
    },
    'intel:add_advisory_note': (p: Base & { advisoryId?: unknown; content?: unknown }) => addAdvisoryNote(orgOf(p), actorOf(p), p),

    // ── Bulletins ───────────────────────────────────────────────────────────────────────────────
    'intel:create_bulletin': (p: Base & RaisePayload) => raiseBulletin(orgOf(p), actorOf(p), p),
    'intel:renew_bulletin': (p: Base & { bulletinId?: unknown; durationMinutes?: unknown }) => renewBulletin(orgOf(p), actorOf(p), p),
    'intel:end_bulletin': (p: Base & { bulletinId?: unknown }) => endBulletin(orgOf(p), actorOf(p), p),
    'intel:delete_bulletin': (p: Base & { bulletinId?: unknown }) => deleteBulletin(orgOf(p), actorOf(p), p),
    'intel:bulletin_seen': (p: Base & { bulletinId?: unknown }) => bulletinSeen(orgOf(p), actorOf(p), p),

    // ── Collection, eyes and the watchlist ──────────────────────────────────────────────────────
    'intel:post_task': (p: Base & PostTaskPayload) => postTask(orgOf(p), actorOf(p), p),
    'intel:take_task': (p: Base & { taskId?: unknown }) => takeTask(orgOf(p), actorOf(p), p),
    // The member's own name off an open task.
    'intel:leave_task': (p: Base & { taskId?: unknown }) => leaveTask(orgOf(p), actorOf(p), p),
    'intel:close_task': (p: Base & { taskId?: unknown }) => closeTask(orgOf(p), actorOf(p), p),
    'intel:reopen_task': (p: Base & { taskId?: unknown; windowEndsAt?: unknown }) => reopenTask(orgOf(p), actorOf(p), p),
    'intel:ask_for_eyes': (p: Base & { subjectId?: unknown; note?: unknown }) => askForEyes(orgOf(p), actorOf(p), p),
    'intel:answer_eyes': (p: Base & { eyesId?: unknown; taskId?: unknown }) => answerEyes(orgOf(p), actorOf(p), p),
    'intel:dismiss_eyes': (p: Base & { eyesId?: unknown }) => dismissEyes(orgOf(p), actorOf(p), p),
    'intel:watch': (p: Base & { subjectId?: unknown }) => watchSubject(orgOf(p), actorOf(p), p),
    'intel:unwatch': (p: Base & { subjectId?: unknown }) => unwatchSubject(orgOf(p), actorOf(p), p),

    // ── Sources and partner feeds (intel:manage; the feeds moved here from admin: so the switch gates them) ──
    'intel:set_source_tier': async (p: Base & { partnerOrganizationId?: unknown; feedId?: unknown; tier?: unknown }) => {
        return setSourceTier(orgOf(p), actorOf(p), p);
    },
    'intel:add_feed': async (p: Base & { label: string; url: string; apiKey: string }) => {
        const org = orgOf(p);
        await db.addTrustedFeed(p.label, p.url, p.apiKey, org);
        await ensureFeedTiers(org);
    },
    'intel:update_feed': (p: Base & { feedId?: unknown; updates?: FeedUpdate }) => updateFeed(orgOf(p), p.feedId, p.updates),
    'intel:delete_feed': (p: Base & { feedId?: unknown }) => deleteFeed(orgOf(p), p.feedId, p.userId),
    'intel:sync_feeds': (p: Base & { adminId?: number; force?: boolean }) => db.syncTrustedFeeds(p.adminId, p.force, p.organizationId),
    // intel:deduplicate is RETIRED (RETIRED_ACTION_WORDS): v15's dedupe deleted members' encounters and accepted reports by
    // handle and summary alone, with no recompute; the import rebuild brings a dedupe of imported rows only.

    // ── Kept as they were ───────────────────────────────
    // Returns IntelSearchResult, rebuilt field by field in searchIntelReports.
    'intel:search': async ({ query, subjectType, threatLevel, classifiedOnly, organizationId, userId, user }: IntelSearchPayload) => {
        const threat = searchThreatLevel(threatLevel);
        const u = await actingViewer(userId, organizationId, user);
        return db.searchIntelReports(query, subjectType, organizationId, u || undefined, {
            threatLevel: threat,
            classifiedOnly: classifiedOnly === true,
        });
    },
    // The subject file's AI read (lib/db/intelAiRead.ts). Only the subject id is read from the client: the records are the
    // server's, at the requester's own clearance and caveats, and nothing else of the payload reaches the AI.
    'intel:generate_summary': async (p: Base & { subjectId?: unknown }) => {
        const org = orgOf(p);
        const actor = actorOf(p);
        const gate = aiSummaryLimiter.check(org);
        if (!gate.ok) throw intelRefusal(`Too many AI reads for this organisation just now. Try again in ${gate.retryAfter}s.`, 'AI_READ_LIMIT', 429, { organizationId: org });
        return generateAiRead(org, actor, { subjectId: p.subjectId });
    },
};
