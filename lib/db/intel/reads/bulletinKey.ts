// =============================================================================
// `intel_bulletin_key` (intel:create): does a partner read our bulletins by a plain feed key, and up to which level?
// =============================================================================
// A key that belongs to no alliance (Connections, Feeds and keys) serves the bulletins raised with "Share with allies" up to the
// org's own ceiling (lib/db/system.ts federableBulletinFilters, getPublicFeedData), whether or not the org has an ally, or Alliances
// on. New bulletin offers the switch for it. The answer is that level alone: no key, label or count. Strict: a failed read throws,
// never "there is none".

import { supabase } from '../../common.js';
import { quoteFilterValue } from '../../../pgrest.js';
import { credentialProvenance } from '../../alliances/provenance.js';
import { orgShareCeiling } from '../../alliances/reads/partners.js';

/** Keys are made by hand: tens at most (listApiKeys' own order). */
const KEYS_AT_MOST = 200;

/** The highest level a plain key of ours serves a bulletin at; null: we have no such key that works. */
export async function readBulletinKeyCeiling(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('readBulletinKeyCeiling: organizationId is required');
    // The keys verifyApiKey would accept at the feed's door.
    const { data, error } = await supabase.from('api_keys').select('id')
        .eq('organization_id', organizationId).is('alliance_id', null).is('revoked_at', null)
        .or(`expires_at.is.null,expires_at.gt.${quoteFilterValue(new Date().toISOString())}`)
        .contains('scopes', ['feed'])
        .order('created_at', { ascending: false }).limit(KEYS_AT_MOST);
    if (error) throw new Error('The keys could not be read.');
    const ids = ((data ?? []) as Array<{ id: string }>).map((k) => k.id);
    if (ids.length === 0) return null;
    // One without the stamp that a pair names all the same is that alliance's (feedScope.ts).
    const { keys: ofAlliances } = await credentialProvenance(organizationId, { keys: ids.map((id) => ({ id, allianceId: null })) });
    return ids.some((id) => !ofAlliances.has(id)) ? orgShareCeiling(organizationId) : null;
}
