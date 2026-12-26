// Every notice a member report writes or resolves, through notify() and resolveNotifications() only. Bodies are generic with a
// deep link: never the words, a name, the screen or the frame.
//
//   support_report_owed   action, work. A new report (never a witness: lib/db/support/file.ts) is owed to the org's support:triage
//                         holders: usersHoldingPermission (the gate's ladder, the system Client role
//                         out by id, actively banned out), then each holder's role read again and
//                         anyone on the system Client ROLE ID dropped (a Client is never owed
//                         triage, whatever their role holds; a Client role that cannot be placed
//                         tells nobody), the reporter out. Subject: the report. Resolved by the
//                         seven paths, each server-internal through resolveOwedReport: answer,
//                         escalate, endorse, decline (lib/db/support/triage.ts), merged into another
//                         (the merged report's row), the reporter going direct, and the reporter
//                         leaving (lib/db/support/gone.ts). A lane move resolves nothing: the report
//                         is still the org's to answer. Declared for the org's Work channel: the
//                         title and the link alone. support_report_answered / _escalated / _declined
//                         fyi, about_me, to the reporter (never the actor), on answer; escalate and
//                         endorse; decline. support_report_dormant fyi, about_me, to the reporter:
//                         seven days untouched, once. The reporter's link is their own Things I've
//                         reported: a member's Settings, a Client's My account (by the Client role
//                         id).
import { supabase, placedClientRoleId } from '../common.js';
import { notify, resolveNotifications } from '../notifications.js';
import { usersHoldingPermission } from '../permissionHolders.js';
import type { ResolvedBy } from '../../notificationSpine.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'support-notices' });

/** The owed row's source and type: one subject per report. */
export const SUPPORT_REPORT_OWED = 'support_report_owed' as const;
/** The reporter's notices share this source (the bell's grouping), each with its own type. */
export const SUPPORT_NOTICE_SOURCE = 'support_report' as const;

export type ReporterNotice = 'answered' | 'escalated' | 'declined' | 'dormant';

export const SUPPORT_NOTICE_WORDS = Object.freeze({
    owed: { title: 'A member report to answer', body: 'Open Member reports in the Admin console to answer it.' },
    answered: { title: 'Your report was answered', body: "Open Things I've reported to read the answer." },
    escalated: { title: 'Your report was passed on', body: "Open Things I've reported to follow it." },
    declined: { title: 'Your report was closed', body: "Open Things I've reported to read why." },
    dormant: { title: 'Nobody at your org has picked up your report yet', body: "Open Things I've reported to follow it." },
} as const);

/**
 * The owed row's link: the Admin Console (Platform › Member reports lives there). A bell address cannot carry a dotted console
 * page id (isNotificationLink; tests/consoleAddress.test.tsx), so the link is the console itself.
 */
export const SUPPORT_TRIAGE_LINK = 'admin';
/** A member's own reports (Settings on their record) and a Client's (My account). */
export const MEMBER_REPORTS_LINK = '?view=me&tab=settings';
export const CLIENT_REPORTS_LINK = 'account';

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/**
 * The org's live support:triage holders who are not on the system Client role, less `excluded`. Strict: a read that fails throws.
 * A Client role that cannot be placed answers nobody (fail closed: never a Client by accident).
 */
export async function triageHolders(organizationId: string, excluded: readonly number[]): Promise<number[]> {
    if (!organizationId) throw new Error('triageHolders: organizationId is required');
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) {
        log.warn('a member report was owed to nobody: the Client role could not be placed', { organizationId });
        return [];
    }
    // The literal is the catalogue's (tests/notifyPermissionLiterals.test.ts); SUPPORT_TRIAGE_PERMISSION names the same.
    const held = await usersHoldingPermission(organizationId, 'support:triage', {
        excludeClients: true, excludeBanned: true, excludeUserIds: excluded.filter(isId),
    });
    const ids = 'ids' in held ? held.ids.filter(isId) : [];
    if (ids.length === 0) return [];
    // The belt: each holder's role read again, the Client role id out, whatever drew them.
    const { data, error } = await supabase.from('users')
        .select('id, role_id')
        .eq('organization_id', organizationId)
        .in('id', ids)
        .is('deleted_at', null)
        .order('id', { ascending: true })
        .limit(ids.length);
    if (error) throw new Error(`triageHolders: the holders read failed (${error.code ?? 'unknown'})`);
    const skip = new Set(excluded);
    return ((data ?? []) as Array<{ id: number; role_id: number | null }>)
        .filter((u) => isId(u.id) && ids.includes(u.id) && u.role_id !== clientRoleId && !skip.has(u.id))
        .map((u) => u.id);
}

/** A new report is owed to the org's triage holders (never a witness). Answers how many were told. Strict: a failure throws. */
export async function oweReport(organizationId: string, reportId: string, reporterId: number | null): Promise<number> {
    if (!organizationId) throw new Error('oweReport: organizationId is required');
    if (typeof reportId !== 'string' || reportId === '') throw new Error('oweReport: a report id is required');
    const holders = await triageHolders(organizationId, isId(reporterId) ? [reporterId] : []);
    if (holders.length === 0) {
        log.warn('a member report was owed to nobody: no live holder of support:triage', { organizationId });
        return 0;
    }
    const { recipientIds } = await notify({
        organizationId,
        to: { users: holders },
        kind: 'action',
        category: 'work',
        type: SUPPORT_REPORT_OWED,
        source: SUPPORT_REPORT_OWED,
        sourceId: reportId,
        title: SUPPORT_NOTICE_WORDS.owed.title,
        body: SUPPORT_NOTICE_WORDS.owed.body,
        link: SUPPORT_TRIAGE_LINK,
        // The org's Work channel, when it has one: the title and the link alone, once an hour.
        room: { group: 'support:triage' },
    });
    return recipientIds.length;
}

/** Close a report's owed row for every holder. Server-internal; never dispatchable. */
export async function resolveOwedReport(organizationId: string, reportId: string, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveOwedReport: organizationId is required');
    if (typeof reportId !== 'string' || reportId === '') return 0;
    return resolveNotifications({ organizationId, source: SUPPORT_REPORT_OWED, sourceId: reportId, resolvedBy, scope: 'group' });
}

/** The reporter's own reports page: a Client's My account, a member's Settings. A role that cannot be read: the member's. */
async function reporterLink(organizationId: string, reporterId: number): Promise<string> {
    const clientRoleId = await placedClientRoleId(organizationId);
    const { data, error } = await supabase.from('users')
        .select('id, role_id')
        .eq('organization_id', organizationId)
        .eq('id', reporterId)
        .maybeSingle();
    if (error || !data) return MEMBER_REPORTS_LINK;
    return clientRoleId !== null && (data as { role_id: number | null }).role_id === clientRoleId ? CLIENT_REPORTS_LINK : MEMBER_REPORTS_LINK;
}

/** Tell the reporter (never the actor): answered, escalated, declined, or seven days untouched. Strict: a failure throws. */
export async function tellReporter(
    organizationId: string,
    reportId: string,
    reporterId: number | null,
    what: ReporterNotice,
    actorId: number | null,
): Promise<number> {
    if (!organizationId) throw new Error('tellReporter: organizationId is required');
    if (!isId(reporterId) || reporterId === actorId) return 0;
    const words = SUPPORT_NOTICE_WORDS[what];
    const { recipientIds } = await notify({
        organizationId,
        to: { users: [reporterId] },
        kind: 'fyi',
        category: 'about_me',
        type: `support_report_${what}`,
        source: SUPPORT_NOTICE_SOURCE,
        sourceId: reportId,
        title: words.title,
        body: words.body,
        link: await reporterLink(organizationId, reporterId),
    });
    return recipientIds.length;
}
