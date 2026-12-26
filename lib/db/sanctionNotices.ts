// =============================================================================
// The sanction tracker's ONE owed notice and every path that closes it.
// =============================================================================
//   sanction_action_owed  An owed row of sanction_actions (either source): an action, work, bell only, to the row's desk
//                         (lib/sanctions.ts SANCTION_DESKS), source `sanction_action`, the row's id; the
//                         Government kinds through lib/db/government/notices.ts. Resolved by the row's answer
//                         (answerSanctionAction: its doing act with `sanctionId`, any act that does the same
//                         thing, personnel:refuse_sanction, a replacing appeal, undone) and by the target leaving
//                         (withdrawOwedSanctionsOf: the departure, deleteUser, a permanent ban). Each resolve
//                         signals what its opening signalled: the desk's whole audience, never the rows it
//                         closed. One-way: this module imports nothing from users.ts or departure.ts, so both
//                         reach it without a cycle.

import { supabase, handleSupabaseError } from './common.js';
import { notify, resolveNotifications, type NotifyAudience } from './notifications.js';
import type { ResolvedBy } from '../notificationSpine.js';
import { noticeSanctionOwed } from './government/notices.js';
import { OWED_ROUTE_WORDS, holdersLess, routeOwedWork } from './owedRouting.js';
import { SANCTION_OWED_WORDS, isGovernmentSanctionKind, sanctionDeskOf, type SanctionKind } from '../sanctions.js';
import { SANCTION_NOTICE_SOURCE, SANCTION_OWED_NOTICE_TYPE } from '../peopleOpsContract.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.sanctionNotices' });

/** The console's Bans page, where an owed removal from the org is answered. */
// A notification link takes no dot in a value (isNotificationLink): `people-bans` reads as the page (RETIRED_CONSOLE_PAGES).
export const BANS_PAGE_LINK = '?view=admin&page=people-bans';
const recordLink = (memberId: number): string => `?view=member-record&member=${memberId}`;

/** A row's desk audience, as literals (tests/notifyPermissionLiterals.test.ts holds each `to:` to the catalogue). */
function deskAudience(desk: string): { to: NotifyAudience; signalAudience: NotifyAudience } | null {
    switch (desk) {
        case 'admin:user:update': return { to: { permission: 'admin:user:update' }, signalAudience: { permission: 'admin:user:update' } };
        case 'admin:user:ban': return { to: { permission: 'admin:user:ban' }, signalAudience: { permission: 'admin:user:ban' } };
        case 'hr:manager': return { to: { permission: 'hr:manager' }, signalAudience: { permission: 'hr:manager' } };
        case 'finance:approve': return { to: { permission: 'finance:approve' }, signalAudience: { permission: 'finance:approve' } };
        case 'gov:admin': return { to: { permission: 'gov:admin' }, signalAudience: { permission: 'gov:admin' } };
        // An election's void (the electoral officers) and a title-only seat's reseat (gov:manage).
        case 'gov:electoral_officer': return { to: { permission: 'gov:electoral_officer' }, signalAudience: { permission: 'gov:electoral_officer' } };
        case 'gov:manage': return { to: { permission: 'gov:manage' }, signalAudience: { permission: 'gov:manage' } };
        default: return null;
    }
}

export interface OwedSanctionRow {
    id: string;
    kind: SanctionKind;
    target_user_id: number;
    /** A reseat names its desk (lib/sanctions.ts sanctionDeskOf) and its office. */
    params?: Readonly<Record<string, unknown>> | null;
    /** An election's void is owed to its electoral officers less its standing candidates. */
    election_id?: number | null;
}

/**
 * Tell a row's desk it is owed, ONCE: the row's `notified_at` is claimed first (an update on `notified_at IS NULL`), the
 * notice written after, and the claim given back when the write fails, so a later apply tries again. Answers whether this
 * call told the desk. `link` is the Government kinds' address (the office); every other kind links its own page.
 */
export async function oweSanction(organizationId: string, row: OwedSanctionRow, link?: string): Promise<boolean> {
    if (!organizationId) throw new Error('oweSanction: organizationId is required');
    const desk = sanctionDeskOf(row);
    const audience = desk ? deskAudience(desk) : null;
    if (!audience) {
        log.warn('an owed sanction has no desk; nobody told', { organizationId, sanctionId: row.id });
        return false;
    }
    const { data, error } = await supabase.from('sanction_actions')
        .update({ notified_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', 'owed')
        .is('notified_at', null)
        .select('id');
    handleSupabaseError({ error, message: "Couldn't record the owed sanction. Try again." });
    if (((data ?? []) as unknown[]).length === 0) return false;

    let told = false;
    if (isGovernmentSanctionKind(row.kind)) {
        told = await noticeSanctionOwed(organizationId, row, link ?? '?view=government');
    } else {
        try {
            const base = {
                organizationId,
                kind: 'action' as const,
                category: 'work' as const,
                source: SANCTION_NOTICE_SOURCE,
                sourceId: row.id,
                type: SANCTION_OWED_NOTICE_TYPE,
                title: SANCTION_OWED_WORDS.title,
                link: row.kind === 'org_removal' || row.kind === 'ban_review' ? BANS_PAGE_LINK : recordLink(row.target_user_id),
                push: false as const,
                signal: 'audience' as const,
            };
            // A transfer is posted at full on its case (hr:post_transfer), whose subject is the member: owed to the managers
            // that case would not refuse; none, to them all, told nobody can yet (no case yet, so no Override to offer).
            const route = row.kind === 'unit_transfer'
                ? await routeOwedWork(organizationId, {
                    ctx: { subjectId: row.target_user_id, statementAuthorIds: [], namedIds: [] }, caseId: null,
                    candidates: await holdersLess(organizationId, 'hr:manager', [row.target_user_id]),
                })
                : null;
            if (route && route.to !== 'nobody') {
                await notify({ ...base, to: { users: route.ids }, signalAudience: audience.signalAudience, body: SANCTION_OWED_WORDS.body });
            } else {
                await notify({
                    ...base, ...audience, excludeUserIds: [row.target_user_id],
                    body: route ? OWED_ROUTE_WORDS.nobody : SANCTION_OWED_WORDS.body,
                });
            }
            told = true;
        } catch (err) {
            log.warn('the owed sanction notice was not written', { organizationId, sanctionId: row.id, err });
        }
    }
    if (!told) {
        // Given back, so the row is told on the next apply (never owed and silent).
        await supabase.from('sanction_actions').update({ notified_at: null })
            .eq('organization_id', organizationId).eq('id', row.id);
    }
    return told;
}

/** Close one row's owed notice (its answer). Server-internal; never dispatchable. */
export async function resolveSanctionOwed(organizationId: string, row: Pick<OwedSanctionRow, 'id' | 'kind' | 'params'>, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveSanctionOwed: organizationId is required');
    const desk = sanctionDeskOf(row);
    const audience = desk ? deskAudience(desk) : null;
    return resolveNotifications({
        organizationId, source: SANCTION_NOTICE_SOURCE, sourceId: row.id, resolvedBy, scope: 'group',
        ...(audience ? { signal: 'audience' as const, signalAudience: audience.signalAudience } : { signal: 'none' as const }),
    });
}

/** How a row withdrawn because its target left reads on the tracker. */
export const TARGET_LEFT_REASON = 'The member left.';

/**
 * The target leaving (the departure, deleteUser, a permanent ban): every OWED row about them is withdrawn (claim-first
 * on the state) and its notice closed. A row the app still carries out (`due`) stays: its own writer settles it. A
 * judgment whose last open row this closed concludes its case. Strict on the read and the update (a failed one throws;
 * each caller runs it best-effort and logs). Answers how many closed.
 */
export async function withdrawOwedSanctionsOf(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('withdrawOwedSanctionsOf: organizationId is required');
    if (!(typeof memberId === 'number' && Number.isSafeInteger(memberId) && memberId > 0)) return 0;
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ state: 'withdrawn', answered_at: now, answered_reason: TARGET_LEFT_REASON, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('target_user_id', memberId)
        .eq('state', 'owed')
        .select('id, kind, params, source, judgment_id');
    handleSupabaseError({ error, message: "Couldn't close the member's owed sanctions." });
    const closed = (data ?? []) as Array<{ id: string; kind: SanctionKind; params: Record<string, unknown> | null; source: string; judgment_id: string | null }>;
    for (const row of closed) await resolveSanctionOwed(organizationId, row, resolvedBy);
    const judgments = [...new Set(closed.filter((r) => r.source === 'judgment' && typeof r.judgment_id === 'string').map((r) => r.judgment_id as string))];
    if (judgments.length > 0) {
        try {
            // Loaded on use: the court's carry-out reaches this module through lib/db/sanctions.ts.
            const { concludeIfSettled } = await import('./government/justice/effects.js');
            for (const judgmentId of judgments) await concludeIfSettled(organizationId, judgmentId);
        } catch (err) {
            log.warn("a judgment's owed rows were withdrawn but its case was not concluded", { organizationId, err });
        }
    }
    return closed.length;
}
