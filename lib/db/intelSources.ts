/**
 * Intelligence: sources. One stored tier per partner (an org, or a feed that names none), set in Intelligence › Sources
 * by intel:manage.
 *
 * NO ORACLE. A tier can be set only for a partner org this org has an Active alliance with, a partner org one of its own
 * feeds names, a partner it already holds a tier for, or one of its own feeds. Anything else, an org id that exists on the
 * platform or one that does not, answers the SAME 404, so the action never says which org ids are real
 * (tests/intelSourceTierOracle.test.ts).
 *
 * A tier change moves the weight of every record and advisory from that source, so the subjects they name are marked
 * stale; past STALE_SCAN of them the whole org is marked (one UPDATE), never a partial set.
 */

import { supabase, broadcastToOrg } from './common.js';
import { encryptSecret } from '../crypto.js';
import { intelRefusal, intelGone, uuidOf, log } from './intelCommon.js';
import { markSubjectsStale, markOrgStale } from './intelStandingStore.js';
import { resolveBulletinOwedBySystem } from './intelNotices.js';
import { INTEL_SOURCE_TIERS, type IntelSourceTier } from '../intelVocab.js';
import type { IntelActor } from './intelRecords.js';

/** Subjects one tier change marks one by one (one response's worth); past this the whole org is marked stale. */
const STALE_SCAN = 999;

async function ourFeedsNaming(organizationId: string, partnerId: string): Promise<string[]> {
    const { data, error } = await supabase.from('trusted_intel_feeds').select('id')
        .eq('organization_id', organizationId).eq('partner_organization_id', partnerId).limit(1000);
    if (error) throw error;
    return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

/** Is this partner org one this org may tier (see the header)? Every read is org-scoped; nothing reads the org itself. */
async function partnerIsOurs(organizationId: string, partnerId: string): Promise<boolean> {
    const [alliance, feeds, tier] = await Promise.all([
        supabase.from('org_alliances').select('id').eq('status', 'Active')
            .or(`and(org_a_id.eq.${organizationId},org_b_id.eq.${partnerId}),and(org_a_id.eq.${partnerId},org_b_id.eq.${organizationId})`).limit(1),
        ourFeedsNaming(organizationId, partnerId),
        supabase.from('intel_source_tiers').select('id').eq('organization_id', organizationId).eq('partner_organization_id', partnerId).limit(1),
    ]);
    if (alliance.error) throw alliance.error;
    if (tier.error) throw tier.error;
    return (alliance.data ?? []).length > 0 || feeds.length > 0 || (tier.data ?? []).length > 0;
}

/** Every subject naming a record or advisory from this source, or null when there are more than STALE_SCAN. */
async function subjectsOfSource(organizationId: string, source: { partnerId: string | null; feedIds: readonly string[] }): Promise<string[] | null> {
    const ids = new Set<string>();
    const legs: string[] = [];
    if (source.partnerId) legs.push(`source_organization_id.eq.${source.partnerId}`);
    if (source.feedIds.length > 0) legs.push(`source_feed_id.in.(${source.feedIds.join(',')})`);
    if (legs.length > 0) {
        const { data, error } = await supabase.from('intel_reports').select('subject_id')
            .eq('organization_id', organizationId).eq('origin', 'ext').not('subject_id', 'is', null).or(legs.join(','))
            .order('id', { ascending: true }).limit(STALE_SCAN + 1);
        if (error) throw error;
        if ((data ?? []).length > STALE_SCAN) return null;
        for (const r of (data ?? []) as Array<{ subject_id: string | null }>) if (r.subject_id) ids.add(r.subject_id);
    }
    if (source.feedIds.length > 0) {
        const { data, error } = await supabase.from('warrants').select('subject_id')
            .eq('organization_id', organizationId).in('source_feed_id', [...source.feedIds]).not('subject_id', 'is', null)
            .order('id', { ascending: true }).limit(STALE_SCAN + 1);
        if (error) throw error;
        if ((data ?? []).length > STALE_SCAN) return null;
        for (const r of (data ?? []) as Array<{ subject_id: string | null }>) if (r.subject_id) ids.add(r.subject_id);
    }
    return ids.size > STALE_SCAN ? null : [...ids];
}

/**
 * A blocked source's bulletins are hidden from everyone (the Bulletins page and the nightly leave them out), so the owed work on
 * one flagged before the block could never be done: its flag clears and its rows close (`blocked`). Unblocked again, the
 * nightly flags it afresh. A failure is logged: the tier is set, and the rows stay owed as they were.
 */
async function releaseBlockedBulletins(organizationId: string, feedIds: readonly string[]): Promise<void> {
    if (feedIds.length === 0) return;
    try {
        const { data, error } = await supabase.from('intel_bulletins').update({ indefinite_flagged_at: null })
            .eq('organization_id', organizationId).in('source_feed_id', [...feedIds]).is('filed_at', null).not('indefinite_flagged_at', 'is', null)
            .select('id');
        if (error) throw error;
        for (const b of (data ?? []) as Array<{ id: string }>) await resolveBulletinOwedBySystem(organizationId, b.id, 'blocked');
    } catch (err) {
        log.warn('intel: the flagged bulletins of a blocked source were not released', { organizationId, err });
    }
}

/** Set a source's tier (intel:manage). Exactly one of a partner org or one of our feeds. */
export async function setSourceTier(
    organizationId: string,
    actor: IntelActor,
    p: { partnerOrganizationId?: unknown; feedId?: unknown; tier?: unknown },
): Promise<{ tier: IntelSourceTier; partnerOrganizationId: string | null; feedId: string | null }> {
    if (!organizationId) throw new Error('setSourceTier: organizationId is required');
    if (typeof p.tier !== 'string' || !(INTEL_SOURCE_TIERS as readonly string[]).includes(p.tier)) {
        throw intelRefusal('Choose the tier: Trusted, Accepted, Review or Blocked.', 'BAD_TIER', 400);
    }
    const tier = p.tier as IntelSourceTier;
    const hasPartner = p.partnerOrganizationId !== undefined && p.partnerOrganizationId !== null && p.partnerOrganizationId !== '';
    const hasFeed = p.feedId !== undefined && p.feedId !== null && p.feedId !== '';
    if (hasPartner === hasFeed) throw intelRefusal('Choose one source: a partner organisation or one of your feeds.', 'BAD_SOURCE', 400);

    let partnerId: string | null = null;
    let feedId: string | null = null;
    if (hasPartner) {
        partnerId = uuidOf(p.partnerOrganizationId, 'That source is not available.', 'SOURCE_GONE');
        if (partnerId === organizationId.toLowerCase() || !(await partnerIsOurs(organizationId, partnerId))) throw intelGone('source', { organizationId });
    } else {
        const id = uuidOf(p.feedId, 'That source is not available.', 'SOURCE_GONE');
        const { data, error } = await supabase.from('trusted_intel_feeds').select('id, partner_organization_id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
        if (error) throw error;
        const feed = data as { id: string; partner_organization_id: string | null } | null;
        if (!feed) throw intelGone('source', { organizationId });
        // A feed that names a partner org is that partner's: its one tier is the partner's row.
        if (feed.partner_organization_id && feed.partner_organization_id !== organizationId) partnerId = feed.partner_organization_id;
        else feedId = feed.id;
    }

    const row = {
        organization_id: organizationId,
        partner_organization_id: partnerId,
        feed_id: feedId,
        tier,
        set_by: actor.id,
        set_at: new Date().toISOString(),
        drift_reason: null,
        drifted_at: null,
    };
    const { error } = await supabase.from('intel_source_tiers')
        .upsert(row, { onConflict: partnerId ? 'organization_id,partner_organization_id' : 'organization_id,feed_id' });
    if (error) throw error;

    const feedIds = partnerId ? await ourFeedsNaming(organizationId, partnerId) : [feedId as string];
    if (tier === 'blocked') await releaseBlockedBulletins(organizationId, feedIds);
    await markSourceSubjectsStale(organizationId, { partnerId, feedIds });
    return { tier, partnerOrganizationId: partnerId, feedId };
}

/**
 * A source's tier moved (set by hand, or lowered by the nightly's drift step): every subject its records and advisories
 * name is marked stale (the tick recomputes them), past STALE_SCAN the whole org. Logged, never thrown: the tier stands.
 */
export async function markSourceSubjectsStale(organizationId: string, source: { partnerId: string | null; feedIds: readonly string[] }): Promise<void> {
    if (!organizationId) throw new Error('markSourceSubjectsStale: organizationId is required');
    try {
        const subjects = await subjectsOfSource(organizationId, source);
        if (subjects === null) {
            await markOrgStale(organizationId);
        } else {
            await markSubjectsStale(organizationId, subjects);
        }
    } catch (err) {
        log.warn('intel: a tier change did not mark its subjects stale', { organizationId, err });
    }
}

/** Every feed of this org with no tier gets Accepted (feeds start at Accepted); a tier already set is never touched. */
export async function ensureFeedTiers(organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('ensureFeedTiers: organizationId is required');
    const { data, error } = await supabase.from('trusted_intel_feeds').select('id, partner_organization_id').eq('organization_id', organizationId).limit(1000);
    if (error) throw error;
    for (const f of (data ?? []) as Array<{ id: string; partner_organization_id: string | null }>) {
        const partner = f.partner_organization_id && f.partner_organization_id !== organizationId ? f.partner_organization_id : null;
        const { error: e } = await supabase.from('intel_source_tiers').upsert(
            { organization_id: organizationId, partner_organization_id: partner, feed_id: partner ? null : f.id, tier: 'accepted' },
            { onConflict: partner ? 'organization_id,partner_organization_id' : 'organization_id,feed_id', ignoreDuplicates: true },
        );
        if (e) log.warn('intel: a feed tier was not written', { organizationId, err: e });
    }
}

// ── Partner feeds: the honest writers. v15's updateTrustedFeed / deleteTrustedFeed ignored their errors and answered success
// having written nothing (a feed the database keeps is retired, see deleteFeed). ──

export interface FeedUpdate {
    syncReports?: unknown;
    syncWarrants?: unknown;
    syncBulletins?: unknown;
    inboundMaxClearance?: unknown;
    /** The partner's key, replaced write-only (encrypted at rest, never read back). */
    apiKey?: unknown;
}

/** A partner key as the Feeds and keys page sends it: printable, no spaces, 1 to 512 characters. */
const FEED_KEY_MAX = 512;

/** An alliance's feed deleted, its keys withdrawn, but its agreements not (deleteOrRetireFeed): said, never a quiet success. */
export const FEED_DELETED_SHARING_OPEN_WORDS = "The feed was deleted, but sharing with the partner was not withdrawn. Withdraw it on the alliance's sharing page.";

/** The same, when whether the feed still stands could not be read: true either way, and the alliance's Withdraw completes it. */
export const FEED_SHARING_OPEN_WORDS = "Sharing with the partner was not withdrawn. Withdraw it on the alliance's sharing page.";

/** One of this org's feeds by id, or the source's ONE 404 (missing and another org's read the same). */
const feedIdOf = (raw: unknown): string => uuidOf(raw, 'That source is not available.', 'SOURCE_GONE');

/** Change a feed's switches and its inbound ceiling (intel:manage). Only the fields sent; refused in words, never dropped. */
export async function updateFeed(organizationId: string, rawId: unknown, u: FeedUpdate | null | undefined): Promise<{ id: string }> {
    if (!organizationId) throw new Error('updateFeed: organizationId is required');
    const id = feedIdOf(rawId);
    const patch: Record<string, unknown> = {};
    const flag = (raw: unknown, column: string): void => {
        if (raw === undefined) return;
        if (typeof raw !== 'boolean') throw intelRefusal('A feed switch is on or off.', 'BAD_FEED', 400);
        patch[column] = raw;
    };
    flag(u?.syncReports, 'sync_reports');
    flag(u?.syncWarrants, 'sync_warrants');
    flag(u?.syncBulletins, 'sync_bulletins');
    if (u?.inboundMaxClearance !== undefined) {
        const n = u.inboundMaxClearance;
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw intelRefusal('A ceiling is a clearance level.', 'BAD_FEED', 400);
        patch.inbound_max_clearance = n;
    }
    if (u?.apiKey !== undefined) {
        const k = u.apiKey;
        if (typeof k !== 'string' || k.trim() === '' || k.trim().length > FEED_KEY_MAX || /\s/.test(k.trim())) {
            throw intelRefusal('A partner key is one line of up to 512 characters, with no spaces.', 'BAD_FEED', 400);
        }
        patch.api_key = encryptSecret(k.trim());
    }
    if (Object.keys(patch).length === 0) throw intelRefusal('Nothing to change.', 'BAD_FEED', 400);
    // A retired feed (blank key, see deleteFeed) is gone: never changed, never re-keyed back to life.
    const { data, error } = await supabase.from('trusted_intel_feeds').update(patch).eq('id', id).eq('organization_id', organizationId)
        .neq('api_key', '').select('id');
    if (error) throw error;
    if ((data ?? []).length === 0) throw intelGone('source', { organizationId });
    return { id };
}

/**
 * Delete a feed (intel:manage), at any time. A feed nothing points at is deleted (intel_bulletins' and org_alliances' keys onto it are ON DELETE SET NULL: a bulletin keeps its label, an alliance loses the name; its tier cascades). One
 * the database keeps (its reports or warrants on file: those keys refuse the delete) is RETIRED instead: its key blanked, never NULL (the column is NOT NULL), the state an ended alliance leaves its feed in. A retired feed is never
 * pulled (lib/db/sweeps/federation.ts), synced, listed or changed, and the intel it brought in keeps its source. The answer is the same either way: the feed is gone from the org's feeds. An alliance's feed takes the pair's credentials
 * with it: see deleteOrRetireFeed.
 */
export async function deleteFeed(organizationId: string, rawId: unknown, actorUserId?: number | null): Promise<{ id: string }> {
    if (!organizationId) throw new Error('deleteFeed: organizationId is required');
    const id = feedIdOf(rawId);
    await deleteOrRetireFeed(organizationId, id, actorUserId);
    return { id };
}

/** The alliance whose credential columns name this feed as OUR side's (only an Active Alliance holds them), or null. */
async function allianceHoldingFeed(organizationId: string, feedId: string) {
    const cols = 'id, org_a_id, org_b_id, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id';
    const [a, b] = await Promise.all([
        supabase.from('org_alliances').select(cols).eq('org_a_id', organizationId).eq('org_a_feed_id', feedId).limit(1),
        supabase.from('org_alliances').select(cols).eq('org_b_id', organizationId).eq('org_b_feed_id', feedId).limit(1),
    ]);
    const err = a.error ?? b.error;
    if (err) {
        log.error('feed delete: the alliance holding the feed could not be read', { organizationId, code: (err as { code?: string }).code ?? null });
        throw new Error('The feed was not deleted. Try again.');
    }
    type Pair = { id: string; org_a_id: string; org_b_id: string; org_a_api_key_id: string | null; org_b_api_key_id: string | null; org_a_feed_id: string | null; org_b_feed_id: string | null };
    return ((a.data ?? []) as Pair[])[0] ?? ((b.data ?? []) as Pair[])[0] ?? null;
}

/**
 * Whether a Block hides what this feed brought in: the feed's own tier is `blocked`, or its partner org's is. Deleted, the feed's
 * tier cascades and its bulletins lose their `source_feed_id` (SET NULL), and a partner's Block reaches the imports only through the
 * feed row (readBlockedSources), so the blocked bulletins came back to every reader. Such a feed is retired instead: the row and its
 * tier stay, Sources still shows the Block, and Unblock still lifts it. A read that fails throws (never "no Block"). `partnerOrgId`:
 * the partner the caller already knows (an alliance's other org); left out, it is read off the feed.
 */
export async function feedHoldsBlock(organizationId: string, feedId: string, partnerOrgId?: string | null): Promise<boolean> {
    if (!organizationId) throw new Error('feedHoldsBlock: organizationId is required');
    let partnerOrg = partnerOrgId ?? null;
    if (partnerOrgId === undefined) {
        const feed = await supabase.from('trusted_intel_feeds').select('partner_organization_id')
            .eq('id', feedId).eq('organization_id', organizationId).limit(1);
        if (feed.error) throw feed.error;
        const row = ((feed.data ?? []) as Array<{ partner_organization_id: string | null }>)[0];
        if (!row) return false;
        partnerOrg = row.partner_organization_id;
    }
    const own = await supabase.from('intel_source_tiers').select('id')
        .eq('organization_id', organizationId).eq('feed_id', feedId).eq('tier', 'blocked').limit(1);
    if (own.error) throw own.error;
    if ((own.data ?? []).length > 0) return true;
    if (!partnerOrg) return false;
    const partner = await supabase.from('intel_source_tiers').select('id')
        .eq('organization_id', organizationId).eq('partner_organization_id', partnerOrg).eq('tier', 'blocked').limit(1);
    if (partner.error) throw partner.error;
    return (partner.data ?? []).length > 0;
}

/** Whether this org's feed is still on its Feeds list (there, with a key: a retired one is blank); null when it could not be read. */
async function feedStillStands(organizationId: string, feedId: string): Promise<boolean | null> {
    const { data, error } = await supabase.from('trusted_intel_feeds').select('id')
        .eq('id', feedId).eq('organization_id', organizationId).neq('api_key', '').limit(1);
    if (error) return null;
    return (data ?? []).length > 0;
}

/**
 * The delete behind deleteFeed and v15's deleteTrustedFeed (lib/db/system.ts): by org AND id, never a success that did nothing.
 * An ALLIANCE's feed (our side's credential column names it) is never refused either: it is the sharing withdrawn, as
 * alliance:withdraw_sharing withdraws it. withdrawAllianceCredentials revokes both keys as their owning orgs, drops or retires
 * both feeds (ours this one) and clears the pair's four references (deleted alone it left the pair half-dead: the partner's key
 * live, and a pair is minted whole, so re-signing never reissued); then endSharingBothWays (lib/db/alliances/sharing.ts)
 * withdraws both agreements, ends the exchange, writes the line on both timelines, signals both orgs and tells both orgs'
 * signers and intel officers. Each side signs again for a fresh pair.
 */
export async function deleteOrRetireFeed(organizationId: string, id: string, actorUserId?: number | null): Promise<void> {
    if (!organizationId) throw new Error('deleteOrRetireFeed: organizationId is required');
    // Every partner has a source of its own, and ends with the partnership
    const partner = await supabase.from('alliance_peers').select('id').eq('organization_id', organizationId).eq('id', id).limit(1);
    if (partner.error) throw new Error('The feed was not deleted. Try again.');
    if ((partner.data ?? []).length > 0) throw intelRefusal('This source is a partner. End the partnership in Alliances.', 'SOURCE_IS_PARTNER', 409);
    const pair = await allianceHoldingFeed(organizationId, id);
    if (pair) {
        const { withdrawAllianceCredentials } = await import('./alliances.js');
        try {
            await withdrawAllianceCredentials(pair, organizationId, actorUserId);
        } catch (e) {
            // The keys are revoked first and the pair's references cleared LAST (withdrawAllianceCredentials), so a fault leaves
            // the pair naming what is left and both agreements open. While this feed still stands, pressed again it completes
            // here; gone already (deleted or stripped before the fault), there is nothing to press here, and the alliance's
            // Withdraw (withdraw_sharing, offered while an agreement is open) completes it. Never "try again" for a feed gone.
            log.error('feed delete: the alliance credentials were not withdrawn', { organizationId, allianceId: pair.id, code: (e as { code?: string })?.code ?? null });
            for (const org of [pair.org_a_id, pair.org_b_id]) await broadcastToOrg(org, 'alliance_update', { allianceId: pair.id, kind: 'sharing' });
            const stands = await feedStillStands(organizationId, id);
            throw new Error(stands === true ? 'The feed was not deleted. Try again.'
                : stands === false ? FEED_DELETED_SHARING_OPEN_WORDS : FEED_SHARING_OPEN_WORDS, { cause: e });
        }
        const { endSharingBothWays } = await import('./alliances/sharing.js');
        try {
            await endSharingBothWays(pair, organizationId, actorUserId ?? null);
        } catch (e) {
            // The feed is gone, so pressed again it is not found: the agreement left open is withdrawn on the alliance's page
            // (withdraw_sharing takes a live agreement with no keys), or signed again there for a fresh pair.
            log.error('feed delete: the sharing agreements were not withdrawn', { organizationId, allianceId: pair.id, code: (e as { code?: string })?.code ?? null });
            for (const org of [pair.org_a_id, pair.org_b_id]) await broadcastToOrg(org, 'alliance_update', { allianceId: pair.id, kind: 'sharing' });
            throw new Error(FEED_DELETED_SHARING_OPEN_WORDS, { cause: e });
        }
        return;
    }
    const retire = async (): Promise<void> => {
        const retired = await supabase.from('trusted_intel_feeds').update({ api_key: '' }).eq('id', id).eq('organization_id', organizationId).select('id');
        if (retired.error) {
            log.error('feed retire failed', { organizationId, code: (retired.error as { code?: string }).code ?? null });
            throw new Error('The feed was not deleted. Try again.');
        }
        if ((retired.data ?? []).length === 0) throw intelGone('source', { organizationId });
    };
    // A feed a Block hides is retired, never deleted: the delete would cascade the Block away.
    let blocked: boolean;
    try {
        blocked = await feedHoldsBlock(organizationId, id);
    } catch (e) {
        log.error('feed delete: its block could not be read', { organizationId, code: (e as { code?: string } | null)?.code ?? null });
        throw new Error('The feed was not deleted. Try again.', { cause: e });
    }
    if (blocked) return retire();
    const { data, error } = await supabase.from('trusted_intel_feeds').delete().eq('id', id).eq('organization_id', organizationId).select('id');
    if (error) {
        const code = (error as { code?: string }).code;
        // 23503 is the foreign-key refusal up to Postgres 17, 23001 from 18: the database keeps the feed, so it is retired.
        if (code !== '23503' && code !== '23001') {
            log.error('feed delete failed', { organizationId, code: code ?? null });
            throw new Error('The feed was not deleted. Try again.');
        }
        return retire();
    }
    if ((data ?? []).length === 0) throw intelGone('source', { organizationId });
}
