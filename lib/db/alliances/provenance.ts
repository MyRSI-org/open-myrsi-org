// =============================================================================
// Which alliance a key or a feed belongs to (the console's provenance on Connections › Feeds and keys)
// =============================================================================
// A key in our org belongs to an alliance when it is stamped with it (`api_keys.alliance_id`) or OUR side's credential
// column of a pair names it (`org_a_api_key_id` on org A's side, `org_b_api_key_id` on org B's), the rule the feed's scope
// keeps (lib/db/feedScope.ts). A feed in our org belongs to one when our side's feed column names it. Only pairs this org
// is a party to count. The partner is named by its org's NAME only (the alliances board shows it too); a partner that left
// the platform keeps its pair and reads as no name. Org-scoped and STRICT: a failed read throws (the console says it could
// not read the list, never a list that claims "manual" for a key it could not place).

import { supabase } from '../common.js';
import { orgShownNamesOf } from '../orgShownName.js';

/** One credential's alliance, as the console draws it. */
export interface CredentialProvenance {
    readonly allianceId: string;
    readonly partnerName: string | null;
}

interface PairRow {
    id: string; org_a_id: string; org_b_id: string;
    org_a_api_key_id: string | null; org_b_api_key_id: string | null; org_a_feed_id: string | null; org_b_feed_id: string | null;
}
const PAIR_COLS = 'id, org_a_id, org_b_id, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids per or-tree (each id names at most two pairs; the read's cap is twice the ids, plus one to see a cut). */
const ID_CHUNK = 50;

const uuids = (xs: ReadonlyArray<string | null | undefined>): string[] =>
    [...new Set(xs.filter((x): x is string => typeof x === 'string' && UUID.test(x)).map((x) => x.toLowerCase()))].sort();
const inList = (ids: readonly string[]): string => `(${ids.join(',')})`;

async function pairsNaming(organizationId: string, column: string, ids: readonly string[]): Promise<PairRow[]> {
    const out: PairRow[] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const filters = column === 'id' ? `id.in.${inList(chunk)}` : `org_a_${column}.in.${inList(chunk)},org_b_${column}.in.${inList(chunk)}`;
        const cap = chunk.length * 2;
        const { data, error } = await supabase.from('org_alliances').select(PAIR_COLS)
            .or(filters).order('id', { ascending: true }).limit(cap + 1);
        if (error) throw new Error('The alliances behind the keys and feeds could not be read.');
        const rows = (data ?? []) as PairRow[];
        if (rows.length > cap) throw new Error('The alliances behind the keys and feeds could not be read.');
        // Only pairs this org is a party to.
        out.push(...rows.filter((p) => p.org_a_id === organizationId || p.org_b_id === organizationId));
    }
    return out;
}

/** Each partner by the name other orgs are shown it by (its Branding, else the account name). */
async function partnerNames(partnerIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    let shown: Map<string, string>;
    try {
        shown = await orgShownNamesOf(uuids(partnerIds));
    } catch {
        throw new Error('The alliances behind the keys and feeds could not be read.');
    }
    for (const [id, name] of shown) if (name) names.set(id, name);
    return names;
}

const ours = (p: PairRow, org: string) => (p.org_a_id === org
    ? { key: p.org_a_api_key_id, feed: p.org_a_feed_id, partner: p.org_b_id }
    : { key: p.org_b_api_key_id, feed: p.org_b_feed_id, partner: p.org_a_id });

/**
 * The alliance behind each of our keys (`keys`: id and stamp) and feeds (`feedIds`). A credential no pair of ours claims is
 * absent (a manual one). Throws on any failed or cut read.
 */
export async function credentialProvenance(
    organizationId: string,
    ask: { keys?: ReadonlyArray<{ id: string; allianceId: string | null }>; feedIds?: readonly string[] },
): Promise<{ keys: Map<string, CredentialProvenance>; feeds: Map<string, CredentialProvenance> }> {
    if (!organizationId) throw new Error('credentialProvenance: organizationId is required');
    const keys = ask.keys ?? [];
    const keyIds = uuids(keys.map((k) => k.id));
    const stamped = uuids(keys.map((k) => k.allianceId));
    const feedIds = uuids(ask.feedIds ?? []);
    const pairs = new Map<string, PairRow>();
    for (const p of [
        ...await pairsNaming(organizationId, 'id', stamped),
        ...await pairsNaming(organizationId, 'api_key_id', keyIds),
        ...await pairsNaming(organizationId, 'feed_id', feedIds),
    ]) pairs.set(p.id, p);
    const names = await partnerNames([...pairs.values()].map((p) => ours(p, organizationId).partner));
    const of = (p: PairRow): CredentialProvenance => ({ allianceId: p.id, partnerName: names.get(ours(p, organizationId).partner) ?? null });

    const outKeys = new Map<string, CredentialProvenance>();
    for (const k of keys) {
        const byStamp = k.allianceId ? pairs.get(k.allianceId.toLowerCase()) ?? pairs.get(k.allianceId) : undefined;
        const byColumn = [...pairs.values()].find((p) => ours(p, organizationId).key === k.id);
        const p = byStamp ?? byColumn;
        if (p) outKeys.set(k.id, of(p));
    }
    const outFeeds = new Map<string, CredentialProvenance>();
    for (const id of ask.feedIds ?? []) {
        const p = [...pairs.values()].find((x) => ours(x, organizationId).feed === id);
        if (p) outFeeds.set(id, of(p));
    }
    return { keys: outKeys, feeds: outFeeds };
}
