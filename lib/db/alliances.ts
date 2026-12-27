import { supabase } from './common.js';
import { revokeApiKey } from './system.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.alliances' });

// --- Alliance credential lifecycle ---
//
// An accepted Alliance auto-provisions a bidirectional intel feed: an api_keys row in
// each org, plus a trusted_intel_feeds row in each org holding the OTHER org's raw key.
// That makes org_alliances the SECOND place on the platform that mints a federation
// credential -- the first being the admin:config:api-gated manual path in db/system.ts --
// so both halves of its lifecycle live here together rather than inline at three sites.

/** The party + credential-reference columns the withdrawal path reads. */
export type AllianceCredentialRow = {
    id: string;
    org_a_id: string;
    org_b_id: string;
    org_a_api_key_id: string | null;
    org_b_api_key_id: string | null;
    org_a_feed_id: string | null;
    org_b_feed_id: string | null;
};

/** Postgres foreign_key_violation -- something still references the row we tried to delete. */
function isForeignKeyViolation(e: { code?: string } | null): boolean {
    return e?.code === '23503';
}

/**
 * Withdraw the credentials an Alliance provisioned, and clear the alliance's references
 * to them. Safe to call on a row that has none.
 *
 * STEP 1 IS THE SECURITY BOUNDARY and it runs first, unconditionally. Revoking a key is an
 * UPDATE, which no foreign key can block and which is idempotent, so both keys are dead
 * before anything that can fail is attempted. Every surviving feed row is inert from that
 * moment: the credential it carries no longer authenticates.
 *
 * The rest is hygiene, and the references are cleared LAST, only once both feeds are gone or
 * stripped: a failure anywhere before leaves them naming what is left, so a retry (the feed's
 * delete pressed again, withdraw_sharing, a dissolve) finds the pair and completes it. Cleared
 * any earlier, the pair no longer names a feed still standing: the next call short-circuited on
 * !hasCredentials, and an alliance feed's delete went round the sharing's end (12-06 verify).
 *
 * org_alliances' four credential FKs are ON DELETE SET NULL, so they never raise 23503; a feed kept for one is still tried
 * once more after the clear (step 4). It matters that they are SET NULL for a different reason: it means the old teardown's
 * four unchecked DELETEs SUCCEEDED, and every dissolution therefore HARD-deleted its api_keys rows -- destroying the record
 * of who held access and when it was withdrawn by the act of withdrawing it. That is the loss this soft revoke exists to
 * stop repeating.
 *
 * A feed row can ALSO be referenced by imported content -- intel_reports.source_feed_id and
 * warrants.source_feed_id both point here, and syncTrustedFeeds dedupes imports on that
 * column. Whether THOSE restrict is not knowable from this repo, and they are the realistic
 * source of a 23503 here. If they restrict, deleting the feed of an alliance that ever
 * imported anything is impossible -- and the old code, discarding the error, left the row
 * AND its credential in place. So a delete that stays blocked strips the credential and
 * keeps the row: the secret is gone, the provenance link survives (dropping it would
 * re-import everything that feed ever supplied), and a dissolve is never refused because
 * the alliance was actually used.
 *
 * Exported for the org-delete partner sweep (lib/db/alliances/gone.ts allianceOrgGone), which runs it on every pair of
 * the departing org before the cascade, so a partner's key is never left live to read as manual.
 */
export async function withdrawAllianceCredentials(
    alliance: AllianceCredentialRow,
    actingOrgId: string,
    actorUserId?: number | null,
): Promise<void> {
    const hasCredentials = !!(alliance.org_a_api_key_id || alliance.org_b_api_key_id
        || alliance.org_a_feed_id || alliance.org_b_feed_id);
    if (!hasCredentials) return;

    // 1. SOFT-revoke each key AS ITS OWNING ORG. The alliance is bilateral but the caller
    //    is only ever one side of it, and revokeApiKey scopes its UPDATE by
    //    organization_id -- so passing the caller's org for both would match zero rows on
    //    the partner's key and return no error, silently leaving live exactly the
    //    credential this function exists to withdraw.
    //
    //    revoked_by is stamped only on the ACTING org's own key. The partner's key was not
    //    revoked by anyone on their side, and writing this org's user id into their row
    //    would smear an identity across the tenant boundary to nobody's benefit.
    if (alliance.org_a_api_key_id) {
        await revokeApiKey(alliance.org_a_api_key_id, alliance.org_a_id,
            alliance.org_a_id === actingOrgId ? (actorUserId ?? undefined) : undefined);
    }
    if (alliance.org_b_api_key_id) {
        await revokeApiKey(alliance.org_b_api_key_id, alliance.org_b_id,
            alliance.org_b_id === actingOrgId ? (actorUserId ?? undefined) : undefined);
    }

    const clearReferences = async (): Promise<void> => {
        const { error } = await supabase.from('org_alliances')
            .update({
                org_a_api_key_id: null,
                org_b_api_key_id: null,
                org_a_feed_id: null,
                org_b_feed_id: null,
                updated_at: new Date().toISOString()
            })
            .eq('id', alliance.id);
        if (error) {
            log.error('alliance credential withdrawal: clearing references failed', { allianceId: alliance.id, err: error });
            throw new Error('Failed to withdraw alliance intel sharing');
        }
    };

    // 2. Remove the polling configs, BEFORE the references are cleared, so a failure here
    //    leaves them intact and a retry can still find these rows.
    const kept: Array<{ feedId: string; ownerOrgId: string }> = [];
    const { feedHoldsBlock } = await import('./intelSources.js');
    const dropFeed = async (feedId: string, ownerOrgId: string, partnerOrgId: string): Promise<void> => {
        // A feed a Block hides is stripped and kept, never deleted: the delete would cascade the Block away and its blocked
        // bulletins would come back to every reader. Unreadable, nothing is dropped (the withdrawal fails, retried whole).
        let blocked: boolean;
        try {
            blocked = await feedHoldsBlock(ownerOrgId, feedId, partnerOrgId);
        } catch (e) {
            log.error('alliance feed removal: its block could not be read', { organizationId: ownerOrgId, feedId, code: (e as { code?: string } | null)?.code ?? null });
            throw new Error('Failed to withdraw alliance intel sharing', { cause: e });
        }
        const { error } = blocked
            ? { error: null }
            : await supabase.from('trusted_intel_feeds').delete().eq('id', feedId).eq('organization_id', ownerOrgId);
        if (blocked || (error && isForeignKeyViolation(error))) {
            // Imported intel still points at this feed (or a Block hides it). Keep the row for provenance and
            // strip the credential instead -- the key it held is already revoked by step 1,
            // and leaving an encrypted secret at rest on a dead poller earns nothing.
            //
            // BLANKED, NOT NULLED: trusted_intel_feeds.api_key is NOT NULL, so writing null
            // raises 23502 and would turn withdrawal into a hard failure for exactly the
            // alliances that were used most. An empty string reads as "no credential"
            // everywhere it matters -- getTrustedFeeds derives `hasApiKey: !!api_key`, the
            // sync path guards on `feed.api_key ?` before decrypting, and verifyApiKey('')
            // hashes to a value no row carries.
            const { error: stripErr } = await supabase.from('trusted_intel_feeds')
                .update({ api_key: '' })
                .eq('id', feedId)
                .eq('organization_id', ownerOrgId);
            if (stripErr) {
                log.error('alliance feed neutralisation failed', { organizationId: ownerOrgId, feedId, err: stripErr });
                throw new Error('Failed to withdraw alliance intel sharing');
            }
            // Step 4 tries a kept feed's delete again; a blocked one is never tried (its Block would go with it).
            if (!blocked) kept.push({ feedId, ownerOrgId });
            return;
        }
        if (error) {
            log.error('alliance feed removal failed', { organizationId: ownerOrgId, feedId, err: error });
            throw new Error('Failed to withdraw alliance intel sharing');
        }
    };

    if (alliance.org_a_feed_id) await dropFeed(alliance.org_a_feed_id, alliance.org_a_id, alliance.org_b_id);
    if (alliance.org_b_feed_id) await dropFeed(alliance.org_b_feed_id, alliance.org_b_id, alliance.org_a_id);

    // 3. Clear the references, last: every feed of the pair is gone or stripped by now.
    await clearReferences();

    // 4. A feed kept for a 23503 is tried once more, now that the pair's own references are gone (were they ever what
    //    held it). Still held, by its imported intel, it stays as stripped: the withdrawal is complete either way.
    for (const { feedId, ownerOrgId } of kept) {
        const { error } = await supabase.from('trusted_intel_feeds').delete().eq('id', feedId).eq('organization_id', ownerOrgId);
        if (error) log.warn('alliance feed retained for provenance, credential stripped', { organizationId: ownerOrgId, feedId, code: error.code ?? null });
    }
}
