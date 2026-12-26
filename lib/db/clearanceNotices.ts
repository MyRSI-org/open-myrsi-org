// =============================================================================
// The owed work a clearance raises and resolves (bodies generic with a deep link, never a level or a reason).
// =============================================================================
//                     hr:manager, or while People Ops is off to admin:user:manage_clearance, one subject per member
//                     (source id: the member). Resolved by a vetting decided for that member at the level they hold
//                     (lib/db/vetting.ts decideVetting), the clearance changed (a grant, a renewal, a lowering, a
//                     removal: updateUserClearance, bulkUpdateUserClearances, writeVettedClearance), and the member
//                     leaving (recordDeparture), deleted (deleteUser) or banned for good (ban:place). clearance_grant A
//                     vetting granted by a decider without admin:user:manage_clearance: the clearance is owed to that
//                     permission's holders whose own clearance reaches the level granted (the grant clamp's rule,
//                     lib/db/clearanceGrant.ts, refuses the rest), or, when none does, to them all, told nobody can set
//                     it yet; one subject per member. Resolved by the clearance changed (the same writers) and the member
//                     leaving, deleted or banned for good. Each resolve signals what its opening signalled: the
//                     permission's whole audience, never the rows it closed. A review's resolve signals both audiences it
//                     may have been raised to. One-way: this module imports nothing from users.ts or vetting.ts, so every
//                     writer reaches it without a cycle.

import { supabase, handleSupabaseError } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import type { ResolvedBy } from '../notificationSpine.js';
import { OWED_ROUTE_WORDS, holdersLess, routeOwedWork } from './owedRouting.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { clearanceGrantCeilings } from './clearanceGrant.js';
import { clearanceGrantable } from '../hireFollowUps.js';

export const CLEARANCE_REVIEW_SOURCE = 'clearance_review' as const;
export const CLEARANCE_GRANT_SOURCE = 'clearance_grant' as const;
/** Who reviews (the plan's notification table) and who writes a clearance. */
export const CLEARANCE_REVIEW_PERMISSION = 'hr:manager' as const;
export const CLEARANCE_WRITE_PERMISSION = 'admin:user:manage_clearance' as const;

export const CLEARANCE_REVIEW_WORDS = Object.freeze({ title: 'A clearance review is due', body: 'Open their record to review it.' });
export const CLEARANCE_GRANT_WORDS = Object.freeze({
    title: 'A clearance needs writing',
    body: 'A vetting was granted. Open their record to write it.',
    /** Nobody who sets clearances holds a clearance that reaches the level granted (the clamp would refuse each of them). */
    nobody: 'A vetting was granted above the clearance of everyone who sets clearances, so nobody can set it yet.',
});

const recordLink = (memberId: number): string => `?view=member-record&member=${memberId}`;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

// The audiences are literals (tests/notifyPermissionLiterals.test.ts holds each to the catalogue).
const REVIEW_SIGNAL = { signal: 'audience', signalAudience: { permission: 'hr:manager' } } as const;
const GRANT_SIGNAL = { signal: 'audience', signalAudience: { permission: 'admin:user:manage_clearance' } } as const;

/** Is an owed row of this subject still open? Strict: a failed read throws (never a second row on a guess). */
async function owedRowOpen(organizationId: string, source: string, memberId: number): Promise<boolean> {
    const { data, error } = await supabase.from('notifications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('source_id', String(memberId))
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: "Couldn't read the owed work. Try again." });
    return ((data ?? []) as unknown[]).length > 0;
}

/** Is a clearance grant owed for this member (a People Ops grant its decider could not write)? Strict: a failed read throws. */
export async function clearanceGrantOwed(organizationId: string, memberId: number): Promise<boolean> {
    if (!organizationId) throw new Error('clearanceGrantOwed: organizationId is required');
    if (!isId(memberId)) return false;
    return owedRowOpen(organizationId, CLEARANCE_GRANT_SOURCE, memberId);
}

/** A keyset page (PostgREST cuts every response at 1,000 rows). */
const PAGE = 1000;

/**
 * clearanceGrantOwed for many members at once, by the same rule (an open `clearance_grant` action row for the member): the
 * members of `memberIds` a grant is still owed for. One row per recipient, so the read is keyset-paged on the row's id and
 * never cut at 1,000. Strict: a failed read throws.
 */
export async function clearanceGrantsOwed(organizationId: string, memberIds: readonly number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('clearanceGrantsOwed: organizationId is required');
    const owed = new Set<number>();
    const ids = [...new Set(memberIds.filter(isId))].map(String);
    if (ids.length === 0) return owed;
    let after = 0;
    for (;;) {
        const { data, error } = await supabase.from('notifications')
            .select('id, source_id')
            .eq('organization_id', organizationId)
            .eq('source', CLEARANCE_GRANT_SOURCE)
            .in('source_id', ids)
            .eq('kind', 'action')
            .is('resolved_at', null)
            .gt('id', after)
            .order('id', { ascending: true })
            .limit(PAGE);
        handleSupabaseError({ error, message: "Couldn't read the owed work. Try again." });
        const rows = (data ?? []) as Array<{ id: number; source_id: string | null }>;
        for (const r of rows) {
            const n = Number(r.source_id);
            if (isId(n) && String(n) === r.source_id) owed.add(n);
        }
        if (rows.length < PAGE) return owed;
        const last = Number(rows[rows.length - 1].id);
        if (!(last > after)) throw new Error('clearanceGrantsOwed: the read did not advance');
        after = last;
    }
}

/** Who a review is owed to: People Ops' managers, or the members who can set clearances. */
export type ClearanceReviewAudience = 'people_ops' | 'clearance_writers';

/**
 * The 11-month review of one member's clearance, owed to hr:manager, or to admin:user:manage_clearance while the org has
 * People Ops off (the member left out either way). The caller (the sweep) has claimed the raise and checked it was not raised
 * for this anchor already; this writes nothing while one is still open. Strict: throws on a failed read or write. Answers how
 * many were told.
 */
export async function raiseClearanceReview(organizationId: string, memberId: number, audience: ClearanceReviewAudience): Promise<number> {
    if (!organizationId) throw new Error('raiseClearanceReview: organizationId is required');
    if (!isId(memberId)) throw new Error('raiseClearanceReview: a member id is required');
    if (await owedRowOpen(organizationId, CLEARANCE_REVIEW_SOURCE, memberId)) return 0;
    const writers = audience === 'clearance_writers';
    // People Ops' review is a vetting for the member, which refuses a recused opener (vetting.ts openVetting): owed to the
    // managers it would not refuse; none, to them all, told nobody can yet (no case yet, so no Override to offer).
    const route = writers ? null : await routeOwedWork(organizationId, {
        ctx: { subjectId: memberId, statementAuthorIds: [], namedIds: [] }, caseId: null,
        candidates: await holdersLess(organizationId, CLEARANCE_REVIEW_PERMISSION, [memberId]),
    });
    const base = {
        organizationId,
        kind: 'action' as const,
        category: 'work' as const,
        type: CLEARANCE_REVIEW_SOURCE,
        source: CLEARANCE_REVIEW_SOURCE,
        sourceId: String(memberId),
        title: CLEARANCE_REVIEW_WORDS.title,
        link: recordLink(memberId),
        push: false as const,
    };
    if (route && route.to !== 'nobody') {
        const { recipientIds } = await notify({ ...base, to: { users: route.ids }, ...REVIEW_SIGNAL, body: CLEARANCE_REVIEW_WORDS.body });
        return recipientIds.length;
    }
    const { recipientIds } = await notify({
        ...base,
        // The audiences are literals (tests/notifyPermissionLiterals.test.ts); notify resolves each through usersHoldingPermission.
        ...(writers ? { to: { permission: 'admin:user:manage_clearance' } as const, ...GRANT_SIGNAL } : { to: { permission: 'hr:manager' } as const, ...REVIEW_SIGNAL }),
        body: route ? OWED_ROUTE_WORDS.nobody : CLEARANCE_REVIEW_WORDS.body,
        excludeUserIds: [memberId],
    });
    return recipientIds.length;
}

/**
 * The clearance writers (the member left out) the grant clamp would let set this level: the system Admin role, or a writer
 * whose own clearance as it reads reaches it (clearanceGrantCeilings, the clamp's own rule). Null: the level is not this
 * org's now, so nobody is judged (the row opens the record instead). Strict.
 */
async function writersWhoGrant(organizationId: string, memberId: number, levelId: number): Promise<number[] | null> {
    const { data, error } = await supabase.from('security_clearances')
        .select('id, level')
        .eq('organization_id', organizationId)
        .eq('id', levelId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the level granted. Try again." });
    const rung = Number((data as { level?: unknown } | null)?.level);
    if (!data || !Number.isFinite(rung)) return null;
    const holders = await usersHoldingPermission(organizationId, 'admin:user:manage_clearance', { excludeUserIds: [memberId] });
    const ids = 'ids' in holders ? holders.ids : [];
    const ceilings = await clearanceGrantCeilings(organizationId, ids);
    return ids.filter((id) => clearanceGrantable(rung, ceilings.get(id)));
}

/**
 * A granted vetting at `levelId` whose decider cannot write clearances: the grant is owed to the admin:user:manage_clearance
 * holders who could set that level (the member left out), once per member while one is open. When none could, it is owed to
 * them all, its body saying nobody can set it yet. Strict: throws on a failed read or write. Answers how many were told.
 */
export async function oweClearanceGrant(organizationId: string, memberId: number, levelId: number): Promise<number> {
    if (!organizationId) throw new Error('oweClearanceGrant: organizationId is required');
    if (!isId(memberId)) throw new Error('oweClearanceGrant: a member id is required');
    if (await owedRowOpen(organizationId, CLEARANCE_GRANT_SOURCE, memberId)) return 0;
    const can = isId(levelId) ? await writersWhoGrant(organizationId, memberId, levelId) : null;
    const base = {
        organizationId,
        kind: 'action' as const,
        category: 'work' as const,
        type: CLEARANCE_GRANT_SOURCE,
        source: CLEARANCE_GRANT_SOURCE,
        sourceId: String(memberId),
        title: CLEARANCE_GRANT_WORDS.title,
        link: recordLink(memberId),
        push: false as const,
        ...GRANT_SIGNAL,
    };
    if (can && can.length > 0) {
        const { recipientIds } = await notify({ ...base, to: { users: can }, body: CLEARANCE_GRANT_WORDS.body });
        return recipientIds.length;
    }
    const { recipientIds } = await notify({
        ...base,
        to: { permission: 'admin:user:manage_clearance' },
        body: can ? CLEARANCE_GRANT_WORDS.nobody : CLEARANCE_GRANT_WORDS.body,
        excludeUserIds: [memberId],
    });
    return recipientIds.length;
}

/** Close every open row of one member's review, whoever it was raised to, telling the audience `signal` names. */
const closeReview = (organizationId: string, memberId: number, resolvedBy: ResolvedBy, signal: typeof REVIEW_SIGNAL | typeof GRANT_SIGNAL) =>
    resolveNotifications({ organizationId, source: CLEARANCE_REVIEW_SOURCE, sourceId: String(memberId), resolvedBy, scope: 'group', ...signal });

/**
 * Close one member's owed review (a vetting decided for their level). Raised to hr:manager or to the clearance writers, so
 * both audiences are signalled; the second close finds nothing left to close. Server-internal; never dispatchable.
 */
export async function resolveClearanceReview(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveClearanceReview: organizationId is required');
    if (!isId(memberId)) return 0;
    return (await closeReview(organizationId, memberId, resolvedBy, REVIEW_SIGNAL)) + (await closeReview(organizationId, memberId, resolvedBy, GRANT_SIGNAL));
}

/**
 * Close one member's owed grant alone: a writer pressed Set on the row and the member already holds that level as it reads
 * (writeOwedClearance), so nothing changed and their review stays as it was. Server-internal; never dispatchable.
 */
export async function resolveClearanceGrant(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveClearanceGrant: organizationId is required');
    if (!isId(memberId)) return 0;
    return resolveNotifications({
        organizationId, source: CLEARANCE_GRANT_SOURCE, sourceId: String(memberId), resolvedBy, scope: 'group', ...GRANT_SIGNAL,
    });
}

/** Close both owed kinds of one member (the clearance changed; the member left, was deleted or banned for good). */
export async function resolveClearanceOwedWork(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<void> {
    if (!organizationId) throw new Error('resolveClearanceOwedWork: organizationId is required');
    if (!isId(memberId)) return;
    // The grant's close below signals the clearance writers, who also hear a review that was raised to them.
    await closeReview(organizationId, memberId, resolvedBy, REVIEW_SIGNAL);
    await resolveNotifications({
        organizationId, source: CLEARANCE_GRANT_SOURCE, sourceId: String(memberId), resolvedBy, scope: 'group', ...GRANT_SIGNAL,
    });
}
