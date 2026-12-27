// Sources (intel:manage): the trust tier per partner and the org's partner feeds. A feed's key never leaves (no column of
// it is selected). A partner named by id is named by its org's name while it is still on the platform; one that left keeps
// its id.
import { listMetaOf } from '../../../listMeta.js';
import { INTEL_SOURCE_TIERS, type IntelSourceTier } from '../../../intelVocab.js';
import type { IntelFeedRow, IntelSourceRow } from '../../../intelReads.js';
import type { ListMeta } from '../../../../types.js';
import { chunksOf } from '../../exactReads.js';
import { IntelReadError, readPeople, requireOrg, rowsOf, selectFrom } from './common.js';
import { credentialProvenance } from '../../alliances/provenance.js';
import { PULL_OUTCOMES, type PullOutcome } from '../../../alliances.js';

const SOURCES_CAP = 500;
const FEEDS_CAP = 200;

interface TierRaw {
    id: string; partner_organization_id: string | null; feed_id: string | null; tier: string; set_by: number | null; set_at: string;
    drift_reason: string | null; drifted_at: string | null; agreement_rate: number | string | null; agreement_overlap: number | null;
    agreement_at: string | null;
}

interface FeedRaw {
    id: string; label: string; url: string; sync_reports: boolean; sync_warrants: boolean; sync_bulletins: boolean;
    inbound_max_clearance: number; last_synced_at: string | null; partner_organization_id: string | null; created_at: string;
    /** Read by the feeds list alone (FEED_LIST_COLS): the scheduled pull's last record (035). */
    last_pull_at?: string | null; last_pull_outcome?: string | null;
}

const FEED_COLS = 'id, label, url, sync_reports, sync_warrants, sync_bulletins, inbound_max_clearance, last_synced_at, partner_organization_id, created_at';
/** The feeds list's columns: FEED_COLS and the scheduled pull's last record, which Sources does not draw. */
const FEED_LIST_COLS = `${FEED_COLS}, last_pull_at, last_pull_outcome`;

/**
 * The org's feeds. A retired feed (blank key: deleted while its intel was on file, or an ended alliance's; lib/db/intelSources.ts
 * deleteFeed) is left out of the feeds list (`withRetired: false`) and kept where the intel it brought in is named by its
 * source (Sources). The key is filtered, never read. A self-hosted ally's feed has a blank key too: the feeds list reads those of the
 * live alliances by `ids`.
 */
async function readFeedRows(organizationId: string, opts: { withRetired: boolean; withPull?: boolean; ids?: readonly string[] }): Promise<FeedRaw[]> {
    let q = selectFrom('trusted_intel_feeds', opts.withPull ? FEED_LIST_COLS : FEED_COLS).eq('organization_id', organizationId);
    if (opts.ids) q = q.in('id', [...opts.ids]);
    if (!opts.withRetired) q = q.neq('api_key', '');
    const rows = rowsOf<FeedRaw>(await q
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(FEEDS_CAP + 1), 'the partner feeds');
    if (rows.length > FEEDS_CAP) throw new IntelReadError('the partner feeds (more than the read can hold)');
    return rows;
}

/** A word outside them is unknown, never `ok`. */
const pullOutcomeOf = (raw: string | null | undefined): PullOutcome | null =>
    typeof raw === 'string' && (PULL_OUTCOMES as readonly string[]).includes(raw) ? raw as PullOutcome : null;

/**
 * `intel_feeds`: the org's partner feeds, no key; each with the alliance that feeds it, if one does, and the scheduled pull's
 * last record (a held pull is recorded as failed, 035's CHECK).
 */
export async function readFeeds(organizationId: string): Promise<{ rows: IntelFeedRow[]; meta: ListMeta }> {
    requireOrg(organizationId, 'readFeeds');
    const raw = await readFeedRows(organizationId, { withRetired: false, withPull: true });
    let provenance: Awaited<ReturnType<typeof credentialProvenance>>['feeds'];
    try {
        provenance = (await credentialProvenance(organizationId, { feedIds: raw.map((f) => f.id) })).feeds;
    } catch {
        throw new IntelReadError('the alliances behind the partner feeds');
    }
    const rows = raw.map((f): IntelFeedRow => {
        const p = provenance.get(f.id);
        return {
            id: f.id, label: f.label, url: f.url, syncReports: f.sync_reports, syncWarrants: f.sync_warrants, syncBulletins: f.sync_bulletins,
            inboundMaxClearance: f.inbound_max_clearance, lastSyncedAt: f.last_synced_at, partnerOrganizationId: f.partner_organization_id,
            createdAt: f.created_at, alliance: p ? { allianceId: p.allianceId, partnerName: p.partnerName } : null,
            lastPullAt: f.last_pull_at ?? null, lastPullOutcome: pullOutcomeOf(f.last_pull_outcome),
        };
    });
    return { rows, meta: listMetaOf(rows, FEEDS_CAP) };
}

/** `intel_sources`: one row per partner tier, its feed or partner named. */
export async function readSources(organizationId: string): Promise<{ rows: IntelSourceRow[]; meta: ListMeta }> {
    requireOrg(organizationId, 'readSources');
    const tiers = rowsOf<TierRaw>(await selectFrom('intel_source_tiers', 'id, partner_organization_id, feed_id, tier, set_by, set_at, drift_reason, drifted_at, agreement_rate, agreement_overlap, agreement_at')
        .eq('organization_id', organizationId)
        .order('set_at', { ascending: false })
        .order('id', { ascending: true })
        .limit(SOURCES_CAP + 1), 'the source tiers');
    if (tiers.length > SOURCES_CAP) throw new IntelReadError('the source tiers (more than the read can hold)');
    const feeds = new Map((await readFeedRows(organizationId, { withRetired: true })).map((f) => [f.id, f]));
    const partnerIds = [...new Set(tiers.map((t) => t.partner_organization_id).filter((v): v is string => typeof v === 'string'))];
    const names = new Map<string, string>();
    for (const chunk of chunksOf(partnerIds)) {
        // Another org's NAME only (the alliances board shows it too); never a row of theirs beyond it.
        const orgs = rowsOf<{ id: string; name: string | null }>(await selectFrom('organizations', 'id, name')
            .in('id', chunk).order('id', { ascending: true }).limit(chunk.length), 'the partner names');
        for (const o of orgs) names.set(o.id, o.name ?? '');
    }
    const people = await readPeople(organizationId, tiers.map((t) => t.set_by));
    const rows = tiers.map((t): IntelSourceRow => {
        const feed = t.feed_id ? feeds.get(t.feed_id) : undefined;
        const rate = t.agreement_rate === null ? null : Number(t.agreement_rate);
        return {
            id: t.id,
            tier: ((INTEL_SOURCE_TIERS as readonly string[]).includes(t.tier) ? t.tier : 'review') as IntelSourceTier,
            partnerOrganizationId: t.partner_organization_id,
            partnerName: t.partner_organization_id ? names.get(t.partner_organization_id) ?? null : null,
            feed: feed ? { id: feed.id, label: feed.label } : null,
            setBy: t.set_by === null ? null : people.get(t.set_by) ?? null,
            setAt: t.set_at,
            driftReason: t.drift_reason,
            driftedAt: t.drifted_at,
            agreementRate: rate !== null && Number.isFinite(rate) ? rate : null,
            agreementOverlap: t.agreement_overlap,
            agreementAt: t.agreement_at,
        };
    });
    return { rows, meta: listMetaOf(rows, SOURCES_CAP) };
}
