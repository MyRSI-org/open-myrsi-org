// =============================================================================
// The owed work a departure raises and resolves (bodies generic with a deep link).
// =============================================================================
//   member_departure Part ways decided by someone without personnel:record_departure: owed to
//                      that permission's holders, one subject per member. Resolved by the departure being recorded
//                      (recordDeparture, or its refusal of a departure already recorded), the account deleted
//                      (deleteUser) or a permanent ban (ban:place). hr_sponsor_needed A sponsor of an open onboarding
//                      track left: "Assign a sponsor", owed to hr:manager, one subject per track. Resolved by a sponsor
//                      assigned or the track ending, and by the track's own member leaving or moving to the Client role
//                      (endOwnTracksOf: the track ends with a system Part ways, from sponsorLeftHook and the demotes).
//                      hr_probation_review A started track's probation reached its end with no verdict: "A probation
//                      needs a decision", owed to hr:manager (the verdicts' permission), one subject per track, raised
//                      by people_ops_daily once per end date. Resolved by any verdict (Confirm, Extend, Part ways;
//                      hrOnboarding.ts probationVerdict) and by the track ending with its member (endOwnTracksOf; the
//                      member left, was deleted or moved to the Client role). Each resolve signals what its opening
//                      signalled: the permission's whole audience, never the rows it closed. One-way: this module
//                      imports nothing from users.ts, so deleteUser and the departure both reach it without a cycle.

import { supabase, handleSupabaseError } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import type { ResolvedBy } from '../notificationSpine.js';
import { RenderableDenial } from '../errors.js';
import { holdersLess } from './owedRouting.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.departureNotices' });

export const MEMBER_DEPARTURE_SOURCE = 'member_departure' as const;
export const SPONSOR_NEEDED_SOURCE = 'hr_sponsor_needed' as const;
/** Who assigns a sponsor (the plan's notification table): People Ops' manager rung. */
export const SPONSOR_NEEDED_PERMISSION = 'hr:manager' as const;

export const DEPARTURE_OWED_WORDS = Object.freeze({ title: 'A departure needs recording', body: 'Open their record to record it.' });
export const SPONSOR_NEEDED_WORDS = Object.freeze({ title: 'Assign a sponsor', body: 'A sponsor left. Open Onboarding to assign another.' });
export const PROBATION_REVIEW_SOURCE = 'hr_probation_review' as const;
/** Who decides a probation (hrOnboarding.ts ONBOARDING_PERMISSION): People Ops' manager rung. */
export const PROBATION_REVIEW_PERMISSION = 'hr:manager' as const;
/** After the one Extend (hrOnboarding.ts refuses a second) the choices are two: `bodyExtended`. */
export const PROBATION_REVIEW_WORDS = Object.freeze({
    title: 'A probation needs a decision',
    body: 'Open Onboarding to confirm, extend or part ways.',
    bodyExtended: 'Open Onboarding to confirm or part ways.',
    /** Nobody the verdict accepts (hrOnboarding.ts assertBelowActor): every manager is below the member's role. */
    nobody: 'Their role is above everyone who decides probations, so nobody can decide it yet.',
});

/**
 * The managers a probation verdict accepts for this member. Strict: any other refusal throws. users.ts is loaded on use: it
 * reaches this module (the departure, deleteUser), so a static import would close a cycle.
 */
export async function probationDeciders(organizationId: string, memberId: number): Promise<number[]> {
    const [{ assertCanChangeRoleOf }, managers] = await Promise.all([
        import('./users.js'),
        holdersLess(organizationId, PROBATION_REVIEW_PERMISSION, [memberId]),
    ]);
    const out: number[] = [];
    for (const id of managers) {
        try {
            await assertCanChangeRoleOf({ id }, memberId, organizationId, { departure: true, peers: true });
            out.push(id);
        } catch (err) {
            if (!(err instanceof RenderableDenial && err.clientCode === 'ROLE_CHANGE_TIER')) throw err;
        }
    }
    return out;
}

/** The member's record (the owed departure's deep link). */
const recordLink = (memberId: number): string => `?view=member-record&member=${memberId}`;
/** People Ops' Onboarding page (lib/addressable.ts PEOPLE_OPS_PAGES). */
const ONBOARDING_LINK = '?view=people-ops&page=onboarding';
/** A member sponsors or is on a handful of tracks; a bound, never a page size. */
const TRACKS_CAP = 100;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

// The audiences are literals (tests/notifyPermissionLiterals.test.ts holds each to the catalogue): personnel:record_departure
// is lib/peopleOps.ts RECORD_DEPARTURE_PERMISSION, hr:manager is SPONSOR_NEEDED_PERMISSION.
const DEPARTURE_SIGNAL = { signal: 'audience', signalAudience: { permission: 'personnel:record_departure' } } as const;
const SPONSOR_SIGNAL = { signal: 'audience', signalAudience: { permission: 'hr:manager' } } as const;

/** Is an owed row of this subject still open? Strict: a failed read throws (never a second row on a guess). */
async function owedRowOpen(organizationId: string, source: string, sourceId: string): Promise<boolean> {
    const { data, error } = await supabase.from('notifications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('source_id', sourceId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: "Couldn't read the owed work. Try again." });
    return ((data ?? []) as unknown[]).length > 0;
}

/** Said when Part ways owes a departure for someone who is not a live member here. */
export const DEPARTURE_OWED_NOT_MEMBER_WORDS = 'That member is not in this organisation.';

/**
 * Part ways without personnel:record_departure: the departure is owed to the permission's holders, once per member (a
 * second call while one is open writes nothing). The member is asserted live in the org first (ONE 404 in words
 * otherwise). Strict: a failed read or write throws, so the caller never believes a departure is owed when it is not.
 * Answers how many holders were told (0 is logged: a permission nobody holds reaches nobody).
 */
export async function oweDeparture(organizationId: string, memberId: number): Promise<number> {
    if (!organizationId) throw new Error('oweDeparture: organizationId is required');
    if (!isId(memberId)) throw new Error('oweDeparture: a member id is required');
    const { data: member, error } = await supabase.from('users')
        .select('id, departed_at, deleted_at')
        .eq('organization_id', organizationId)
        .eq('id', memberId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the member. Try again." });
    const row = member as { id: number; departed_at: string | null; deleted_at: string | null } | null;
    if (!row || row.deleted_at !== null || row.departed_at !== null) {
        throw new RenderableDenial(DEPARTURE_OWED_NOT_MEMBER_WORDS, {
            auditEvent: 'authz.departure.owed_not_member', outcome: 'refused', clientCode: 'DEPARTURE_NOT_MEMBER', httpStatus: 404,
            fields: { organizationId, targetUserId: memberId },
        });
    }
    if (await owedRowOpen(organizationId, MEMBER_DEPARTURE_SOURCE, String(memberId))) return 0;
    const { recipientIds } = await notify({
        organizationId,
        to: { permission: 'personnel:record_departure' },
        kind: 'action',
        category: 'work',
        type: MEMBER_DEPARTURE_SOURCE,
        source: MEMBER_DEPARTURE_SOURCE,
        sourceId: String(memberId),
        title: DEPARTURE_OWED_WORDS.title,
        body: DEPARTURE_OWED_WORDS.body,
        link: recordLink(memberId),
        push: false,
        excludeUserIds: [memberId],
        ...DEPARTURE_SIGNAL,
    });
    if (recipientIds.length === 0) log.warn('an owed departure reached nobody: no live holder of the permission', { organizationId });
    return recipientIds.length;
}

/** Close the owed departure of one member (recorded, deleted, banned for good). Server-internal; never dispatchable. */
export async function resolveOwedDeparture(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveOwedDeparture: organizationId is required');
    if (!isId(memberId)) return 0;
    return resolveNotifications({
        organizationId, source: MEMBER_DEPARTURE_SOURCE, sourceId: String(memberId), resolvedBy, scope: 'group', ...DEPARTURE_SIGNAL,
    });
}

/** Close one track's "Assign a sponsor" (a sponsor assigned, the track ended). */
export async function resolveSponsorNeeded(organizationId: string, trackId: string, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveSponsorNeeded: organizationId is required');
    if (typeof trackId !== 'string' || trackId.length === 0) return 0;
    return resolveNotifications({
        organizationId, source: SPONSOR_NEEDED_SOURCE, sourceId: trackId, resolvedBy, scope: 'group', ...SPONSOR_SIGNAL,
    });
}

/**
 * A started track's probation reached its end with no verdict: "A probation needs a decision" owed to hr:manager (the
 * member left out), once per track while one is open. The caller (people_ops_daily) judges the track due and that no row
 * was raised since its end. A track already extended once is not offered Extend again. Strict: a failed read or write
 * throws. Answers how many were told.
 */
export async function raiseProbationReview(organizationId: string, track: { id: string; user_id: number; extended_at?: string | null }): Promise<number> {
    if (!organizationId) throw new Error('raiseProbationReview: organizationId is required');
    if (typeof track?.id !== 'string' || track.id.length === 0 || !isId(track.user_id)) throw new Error('raiseProbationReview: a track is required');
    if (await owedRowOpen(organizationId, PROBATION_REVIEW_SOURCE, track.id)) return 0;
    const base = {
        organizationId,
        kind: 'action' as const,
        category: 'work' as const,
        type: PROBATION_REVIEW_SOURCE,
        source: PROBATION_REVIEW_SOURCE,
        sourceId: track.id,
        title: PROBATION_REVIEW_WORDS.title,
        link: ONBOARDING_LINK,
        push: false as const,
        ...SPONSOR_SIGNAL,
    };
    // Owed to the managers the verdict would accept for this member (lib/db/owedRouting.ts's rule); none, to them all, told why.
    const deciders = await probationDeciders(organizationId, track.user_id);
    const { recipientIds } = deciders.length > 0
        ? await notify({ ...base, to: { users: deciders }, body: track.extended_at ? PROBATION_REVIEW_WORDS.bodyExtended : PROBATION_REVIEW_WORDS.body })
        : await notify({ ...base, to: { permission: 'hr:manager' }, body: PROBATION_REVIEW_WORDS.nobody, excludeUserIds: [track.user_id] });
    if (recipientIds.length === 0) log.warn('a probation review reached nobody: no live holder of the permission', { organizationId });
    return recipientIds.length;
}

/** Close one track's "A probation needs a decision" (a verdict, the track ended). Server-internal; never dispatchable. */
export async function resolveProbationReview(organizationId: string, trackId: string, resolvedBy: ResolvedBy): Promise<number> {
    if (!organizationId) throw new Error('resolveProbationReview: organizationId is required');
    if (typeof trackId !== 'string' || trackId.length === 0) return 0;
    return resolveNotifications({
        organizationId, source: PROBATION_REVIEW_SOURCE, sourceId: trackId, resolvedBy, scope: 'group', ...SPONSOR_SIGNAL,
    });
}

/** The open tracks (no verdict) where `column` is the member, in the org. Strict. */
async function openTracksWhere(organizationId: string, column: 'sponsor_user_id' | 'user_id', memberId: number): Promise<Array<{ id: string; user_id: number }>> {
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .select('id, user_id')
        .eq('organization_id', organizationId)
        .eq(column, memberId)
        .is('verdict', null)
        .order('id', { ascending: true })
        .limit(TRACKS_CAP);
    handleSupabaseError({ error, message: "Couldn't read the onboarding tracks. Try again." });
    return (data ?? []) as Array<{ id: string; user_id: number }>;
}

/**
 * A member leaves (a departure recorded, or their account deleted). Every open track they SPONSOR raises "Assign a
 * sponsor" for hr:manager (once per track; the track keeps naming its sponsor, so it reads "Sponsor left", never
 * silently none), and every open track they are ON has its owed sponsor resolved (their track cannot go on). Strict:
 * a failed read or write throws; the departure's caller logs it.
 */
export async function sponsorLeftHook(organizationId: string, memberId: number, resolvedBy: ResolvedBy): Promise<{ raised: string[]; resolved: string[] }> {
    if (!organizationId) throw new Error('sponsorLeftHook: organizationId is required');
    const raised: string[] = [];
    const resolved: string[] = [];
    if (!isId(memberId)) return { raised, resolved };
    for (const track of await openTracksWhere(organizationId, 'sponsor_user_id', memberId)) {
        if (track.user_id === memberId) continue;
        if (await owedRowOpen(organizationId, SPONSOR_NEEDED_SOURCE, track.id)) continue;
        await notify({
            organizationId,
            to: { permission: 'hr:manager' },
            kind: 'action',
            category: 'work',
            type: SPONSOR_NEEDED_SOURCE,
            source: SPONSOR_NEEDED_SOURCE,
            sourceId: track.id,
            title: SPONSOR_NEEDED_WORDS.title,
            body: SPONSOR_NEEDED_WORDS.body,
            link: ONBOARDING_LINK,
            push: false,
            excludeUserIds: [memberId, track.user_id],
            ...SPONSOR_SIGNAL,
        });
        raised.push(track.id);
    }
    resolved.push(...await endOwnTracksOf(organizationId, memberId, 'left', resolvedBy));
    return { raised, resolved };
}

/** A track's verdict reason when it ended because its member did (verdict_by stays null: the system's). */
export const TRACK_ENDED_WORDS = Object.freeze({
    left: 'Ended: the member left.',
    demoted: 'Ended: the member moved to the Client role.',
});

/**
 * The member's OWN open track ends with them (a departure, a deletion, a demote to Client), as a system Part ways
 * (verdict_by null, the reason saying why). Without it the track stays open for ever: every onboarding writer refuses a
 * member who left (ONBOARDING_MEMBER_LEFT), so its "Assign a sponsor" could never close, and a rejoin's new track hits
 * the one-open index. Each ended track's "Assign a sponsor" closes with it. Strict: a failed write throws.
 */
export async function endOwnTracksOf(organizationId: string, memberId: number, why: keyof typeof TRACK_ENDED_WORDS, resolvedBy: ResolvedBy): Promise<string[]> {
    if (!organizationId) throw new Error('endOwnTracksOf: organizationId is required');
    if (!isId(memberId)) return [];
    const { data, error } = await supabase.from('hr_onboarding_tracks')
        .update({ verdict: 'part_ways', verdict_by: null, verdict_at: new Date().toISOString(), verdict_reason: TRACK_ENDED_WORDS[why] })
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .is('verdict', null)
        .select('id');
    if (error) throw new Error(`endOwnTracksOf: ${error.code ?? 'write failed'}`);
    const ended = ((data ?? []) as Array<{ id: string }>).map((t) => t.id);
    for (const id of ended) {
        await resolveSponsorNeeded(organizationId, id, resolvedBy);
        await resolveProbationReview(organizationId, id, resolvedBy);
    }
    return ended;
}
