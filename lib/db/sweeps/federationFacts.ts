// =============================================================================
// 16.0.6 perf: what the scheduled pull reads ONCE per chunk of orgs instead of once per feed
// =============================================================================
// federation_pull (lib/db/sweeps/federation.ts) pulled every feed the full way every 30 minutes: the partner's settings,
// markers and three lists, then a DELETE per table taking back sealed copies, whether or not anything had changed. Most pulls
// bring nothing. Per chunk of FACTS_ORG_CHUNK pulling orgs (in the run's order), this reads, each at most once and only when
// a pull of the chunk first asks (an injected test pull asks nothing, so it costs nothing):
//   - the blocked sources of every org of the chunk (readBlockedSourcesFor; a failed or full read: each org reads its own);
//   - per table, the sealed copies the chunk's feeds left (`noSealedCopy`): a feed with none is not sent the take-back's DELETE;
//   - per PROBE_SOURCE_CHUNK partner orgs the chunk's feeds name, the serve's gate facts: their org rows, their agreements
//     and their readings of the chunk's orgs, each one set read, so a pull reads none of them itself (the HTTP door, and a
//     pull a fact is missing for, read them as before; the same deciders judge either).
//   - per PROBE_SOURCE_CHUNK partner orgs the chunk's feeds name, three "anything newer?" probes (`idleWindow`), one per list
//     the serve reads, built from getPublicFeedData's OWN filters (applyFederable*, lib/db/system.ts) and an `.or()` tree of
//     `and(organization_id.eq.<partner>,created_at.gt."<the oldest cursor of the chunk's feeds of that partner>")`. A partner
//     none of them names a record for has an idle window from any cursor no earlier than that one: the pull's serve answers
//     it empty (after every gate) and the cursor moves to the instant the probes were taken.
// Every answer is about the instant its read was taken and is used for at most FEED_FACTS_MAX_AGE_MS; past that the chunk
// reads it again on the next ask, and a pull whose read finished too late is answered "cannot say". Any doubt (a failed
// read, a full one, a partner or org not covered, a null cursor, a cursor older than the probe's, or one past the probe's
// instant) is "cannot say", and the pull does exactly what it always did (could-not-tell is never "nothing"). Org-scoped by
// construction: each read names its orgs; nothing here writes.

import { supabase } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { applyFederableBulletins, applyFederableReports, applyFederableWarrants } from '../system.js';
import { FEED_IMPORT_SEALED_LEVEL, type FeedPullFacts, type FeedSyncRow } from '../intel.js';
import { readBlockedSourcesFor, type BlockedSources } from '../intel/reads/common.js';
import { FEED_ORG_COLS } from '../feedGate.js';
import { AGREEMENT_COLS, READING_COLS, type FeedFact, type FeedGateFacts } from '../feedScope.js';
import { quoteFilterValue } from '../../pgrest.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.sweeps.federationFacts' });

/** Pulling orgs per chunk of facts. */
export const FACTS_ORG_CHUNK = 50;
/** Partner orgs per probe (the `.or()` tree's length in the URL). */
export const PROBE_SOURCE_CHUNK = 50;
/** Rows a probe or a set read may answer; a full answer is "cannot say", never taken as whole. */
export const FACT_READ_ROWS = 500;
/** The age past which a fact is no longer used; the chunk reads it again. */
export const FEED_FACTS_MAX_AGE_MS = 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A feed as the run's listing reads it: what the facts need beside the pull order (its partner and cursor). */
export interface FactFeed { id: string; organization_id: string; partner_organization_id?: string | null; last_synced_at?: string | null }

type SealedTable = 'intel_reports' | 'intel_bulletins';

/** One read shared by the pulls of a chunk, read again once older than FEED_FACTS_MAX_AGE_MS. `read` never rejects. */
class Held<T> {
    private current: { at: number; value: Promise<T> } | null = null;
    constructor(private readonly read: (atMs: number) => Promise<T>) {}
    /** The value, or undefined once it is older than FEED_FACTS_MAX_AGE_MS (its read finished too late to be used). */
    async get(): Promise<T | undefined> {
        const now = Date.now();
        if (this.current === null || now - this.current.at > FEED_FACTS_MAX_AGE_MS) this.current = { at: now, value: this.read(now) };
        const { at, value } = this.current;
        const v = await value;
        return Date.now() - at > FEED_FACTS_MAX_AGE_MS ? undefined : v;
    }
}

const codeOf = (e: unknown): string | null => {
    const c = e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
    return typeof c === 'string' ? c : null;
};

/** The probes' answer: the instant they were taken and the partners none of them names a record for. */
interface IdleProbe { probedAt: string; quiet: ReadonlySet<string> }

/** A set read of one gate fact: the partners it covers (read whole) and their rows by key. */
interface FactSet { covered: ReadonlySet<string>; rows: ReadonlyMap<string, Array<Record<string, unknown>>> }

/** The one row a read allowing one would answer, or undefined when the set does not hold it (the serve reads it itself). */
function oneFact(set: FactSet | undefined, partner: string, key: string): FeedFact | undefined {
    if (!set || !set.covered.has(partner)) return undefined;
    const rows = set.rows.get(key) ?? [];
    // Two rows where the serve's read allows one: the serve reads it, and answers as it always did.
    if (rows.length > 1) return undefined;
    return { data: rows[0] ?? null, error: null };
}

/** The facts of one chunk of pulling orgs. */
class ChunkFacts {
    readonly orgs: string[];
    /** Each partner the chunk's feeds name, with the OLDEST of their cursors (a partner some feed names with none is absent). */
    readonly cursors = new Map<string, string>();
    readonly blocked: Held<Map<string, BlockedSources> | null>;
    readonly sealed: Record<SealedTable, Held<Set<string> | null>>;
    readonly idle: Held<IdleProbe | null>;
    /** Every partner the chunk's feeds name (the gate facts' orgs). */
    readonly partners = new Set<string>();
    readonly orgRows: Held<FactSet>;
    readonly agreements: Held<FactSet>;
    readonly readings: Held<FactSet>;

    constructor(orgs: string[], feeds: readonly FactFeed[]) {
        this.orgs = orgs;
        const nulled = new Set<string>();
        for (const f of feeds) {
            const partner = f.partner_organization_id;
            if (typeof partner !== 'string' || !UUID_RE.test(partner)) continue;
            this.partners.add(partner);
            const cursor = f.last_synced_at;
            if (typeof cursor !== 'string' || !Number.isFinite(Date.parse(cursor))) { nulled.add(partner); continue; }
            const held = this.cursors.get(partner);
            if (held === undefined || Date.parse(cursor) < Date.parse(held)) this.cursors.set(partner, cursor);
        }
        // A partner one of whose feeds has never moved its cursor is probed from no instant at all: left out (the full read).
        for (const p of nulled) this.cursors.delete(p);
        this.blocked = new Held(() => this.readBlocked());
        this.sealed = { intel_reports: new Held(() => this.readSealed('intel_reports')), intel_bulletins: new Held(() => this.readSealed('intel_bulletins')) };
        this.idle = new Held((atMs) => this.readIdle(atMs));
        // The gate's facts: the same columns as the serve's own reads, keyed as the serve asks for them.
        this.orgRows = new Held(() => this.readSet('the partners\' orgs', (group) => supabase.from('organizations')
            .select(`id, ${FEED_ORG_COLS}`).in('id', group).order('id', { ascending: true }).limit(FACT_READ_ROWS), (r) => String(r.id)));
        this.agreements = new Held(() => this.readSet('the partners\' agreements', (group) => supabase.from('alliance_sharing')
            .select(`organization_id, alliance_id, ${AGREEMENT_COLS}`).in('organization_id', group).order('id', { ascending: true }).limit(FACT_READ_ROWS),
        (r) => `${String(r.organization_id)}:${String(r.alliance_id)}`));
        this.readings = new Held(() => this.readSet('the partners\' readings', (group) => supabase.from('diplomatic_health_ratings')
            .select(`organization_id, target_org_id, ${READING_COLS}`).in('organization_id', group).in('target_org_id', this.orgs).order('id', { ascending: true }).limit(FACT_READ_ROWS),
        (r) => `${String(r.organization_id)}:${String(r.target_org_id)}`));
    }

    /** One gate fact for every partner, per PROBE_SOURCE_CHUNK of them; a group whose read failed or came back full is not covered. */
    private async readSet(
        what: string,
        read: (group: string[]) => PromiseLike<{ data: unknown; error: { code?: string } | null }>,
        keyOf: (row: Record<string, unknown>) => string,
    ): Promise<FactSet> {
        const covered = new Set<string>();
        const rows = new Map<string, Array<Record<string, unknown>>>();
        for (const group of chunksOf([...this.partners].sort(), PROBE_SOURCE_CHUNK)) {
            let answer: { data: unknown; error: { code?: string } | null };
            try { answer = await read(group); } catch (e) {
                log.warn('federation pull: a gate fact could not be read for the chunk; each pull reads its own', { what, code: codeOf(e) });
                continue;
            }
            if (answer.error || !Array.isArray(answer.data) || answer.data.length >= FACT_READ_ROWS) {
                if (answer.error) log.warn('federation pull: a gate fact could not be read for the chunk; each pull reads its own', { what, code: answer.error.code ?? null });
                continue;
            }
            for (const r of answer.data as Array<Record<string, unknown>>) {
                const k = keyOf(r);
                const list = rows.get(k);
                if (list) list.push(r); else rows.set(k, [r]);
            }
            for (const p of group) covered.add(p);
        }
        return { covered, rows };
    }

    /** The serve's gate facts: a row only for a partner the chunk's feeds name, read whole, at most 60 s old. */
    readonly gate: FeedGateFacts = {
        org: async (organizationId) => {
            if (!this.partners.has(organizationId)) return undefined;
            const fact = oneFact(await this.orgRows.get(), organizationId, organizationId);
            // An org the set read did not find is read by the serve (it answers "blocked" from its own read, as before).
            return fact && fact.data !== null ? fact : undefined;
        },
        agreement: async (organizationId, allianceId) => (this.partners.has(organizationId)
            ? oneFact(await this.agreements.get(), organizationId, `${organizationId}:${allianceId}`) : undefined),
        reading: async (organizationId, partnerOrgId) => (this.partners.has(organizationId) && this.orgs.includes(partnerOrgId)
            ? oneFact(await this.readings.get(), organizationId, `${organizationId}:${partnerOrgId}`) : undefined),
    };

    private async readBlocked(): Promise<Map<string, BlockedSources> | null> {
        try { return await readBlockedSourcesFor(this.orgs); } catch (e) {
            log.warn('federation pull: the chunk\'s blocked sources could not be read together; each org reads its own', { orgs: this.orgs.length, kind: e instanceof Error ? e.name : typeof e });
            return null;
        }
    }

    /** `org:feed` of every copy the chunk's feeds left sealed in `table`, or null (cannot say). */
    private async readSealed(table: SealedTable): Promise<Set<string> | null> {
        try {
            const { data, error } = await supabase.from(table).select('organization_id, source_feed_id')
                .in('organization_id', this.orgs)
                .eq('classification_level', FEED_IMPORT_SEALED_LEVEL)
                .not('source_feed_id', 'is', null)
                .order('id', { ascending: true })
                .limit(FACT_READ_ROWS);
            if (error || !Array.isArray(data) || data.length >= FACT_READ_ROWS) {
                if (error) log.warn('federation pull: the sealed copies could not be probed; every take-back runs', { table, code: error.code ?? null });
                return null;
            }
            return new Set((data as Array<{ organization_id: string; source_feed_id: string | null }>).map((r) => `${r.organization_id}:${String(r.source_feed_id)}`));
        } catch (e) {
            log.warn('federation pull: the sealed copies could not be probed; every take-back runs', { table, code: codeOf(e) });
            return null;
        }
    }

    /** The three probes per chunk of partners: the partners none of them names (a failed or full probe names its whole chunk). */
    private async readIdle(atMs: number): Promise<IdleProbe | null> {
        // Taken BEFORE the probes run: a record written while they run is newer than the cursor the pull moves to.
        const probedAt = new Date(atMs).toISOString();
        const quiet = new Set<string>();
        for (const group of chunksOf([...this.cursors.keys()].sort(), PROBE_SOURCE_CHUNK)) {
            const tree = group.map((p) => `and(organization_id.eq.${quoteFilterValue(p)},created_at.gt.${quoteFilterValue(this.cursors.get(p) as string)})`).join(',');
            const probes: Array<PromiseLike<{ data: unknown; error: { code?: string } | null }>> = [
                applyFederableReports(supabase.from('intel_reports').select('organization_id'))
                    .or(tree).order('id', { ascending: true }).limit(FACT_READ_ROWS),
                applyFederableWarrants(supabase.from('warrants').select('organization_id'))
                    .or(tree).order('id', { ascending: true }).limit(FACT_READ_ROWS),
                applyFederableBulletins(supabase.from('intel_bulletins').select('organization_id'), probedAt)
                    .or(tree).order('id', { ascending: true }).limit(FACT_READ_ROWS),
            ];
            let answers: Array<{ data: unknown; error: { code?: string } | null }>;
            try {
                answers = await Promise.all(probes);
            } catch (e) {
                log.warn('federation pull: the partners\' lists could not be probed; their pulls read them', { partners: group.length, code: codeOf(e) });
                continue;
            }
            const busy = new Set<string>();
            let whole = true;
            for (const a of answers) {
                if (a.error || !Array.isArray(a.data) || a.data.length >= FACT_READ_ROWS) {
                    if (a.error) log.warn('federation pull: the partners\' lists could not be probed; their pulls read them', { partners: group.length, code: a.error.code ?? null });
                    whole = false;
                    break;
                }
                for (const r of a.data as Array<{ organization_id?: unknown }>) if (typeof r.organization_id === 'string') busy.add(r.organization_id);
            }
            if (!whole) continue;
            for (const p of group) if (!busy.has(p)) quiet.add(p);
        }
        return { probedAt, quiet };
    }

    readonly pull: FeedPullFacts = {
        gate: this.gate,
        idleWindow: async (organizationId, since) => {
            const from = this.cursors.get(organizationId);
            if (from === undefined || since === undefined) return null;
            const probe = await this.idle.get();
            if (!probe || !probe.quiet.has(organizationId)) return null;
            const sinceMs = Date.parse(since);
            const fromMs = Date.parse(from);
            const probedMs = Date.parse(probe.probedAt);
            if (!Number.isFinite(sinceMs) || !Number.isFinite(fromMs) || !Number.isFinite(probedMs)) return null;
            // The probe covers the serve only from a cursor no earlier than its own (the same text, or a later instant: the
            // database keeps microseconds a millisecond comparison would round away), and never past its own instant.
            if (!(since === from || sinceMs > fromMs)) return null;
            if (sinceMs > probedMs) return null;
            return probe.probedAt;
        },
        noSealedCopy: async (feed: Pick<FeedSyncRow, 'id' | 'organization_id'>, table: SealedTable) => {
            if (!this.orgs.includes(feed.organization_id)) return false;
            const seen = await this.sealed[table].get();
            return seen != null && !seen.has(`${feed.organization_id}:${feed.id}`);
        },
    };
}

/** What one org's pulls are handed: its blocked feeds, and the facts its feeds' pulls ask. */
export interface OrgPullFacts {
    /** The org's blocked feed ids as readBlockedSources answers them, or undefined: read them for this org alone. */
    blockedFeedIds(): Promise<readonly string[] | undefined>;
    readonly pull: FeedPullFacts;
}

/** One run's facts: its pulling orgs (in the run's order) in chunks of FACTS_ORG_CHUNK, each chunk read when first asked. */
export class FederationRunFacts {
    private readonly byOrg = new Map<string, ChunkFacts>();

    constructor(queue: readonly string[], listed: ReadonlyMap<string, readonly FactFeed[]>) {
        for (const orgs of chunksOf([...new Set(queue)], FACTS_ORG_CHUNK)) {
            const chunk = new ChunkFacts(orgs, orgs.flatMap((o) => (listed.get(o) ?? []).filter((f) => f.organization_id === o)));
            for (const o of orgs) this.byOrg.set(o, chunk);
        }
    }

    forOrg(organizationId: string): OrgPullFacts | undefined {
        const chunk = this.byOrg.get(organizationId);
        if (!chunk) return undefined;
        return {
            blockedFeedIds: async () => (await chunk.blocked.get())?.get(organizationId)?.feedIds,
            pull: chunk.pull,
        };
    }
}
