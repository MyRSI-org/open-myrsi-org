
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, PlatformRefusal } from '../errors.js';
import { normalizeOrder, runChunked, REORDER_CONCURRENCY } from './reorder.js';
import { assertIdsInOrg } from './assertIds.js';
import { assertWroteRow, auditId } from './recordGone.js';
import { assertPlatformWroteRow, platformRecordGone } from './platformRecordGone.js';
import { readExactly, chunksOf } from './exactReads.js';
import { checkedCount, usesByEntry } from './catalogueCounts.js';
import { readKeyset, ascending, descending, idKey, type KeysetPageAnswer } from './keysetRead.js';
import { assertHangarHeadroom, settleHangarOverflow } from './fleetHangar.js';
import { readOrgHulls, readHull, projectHull, requireClientRoleId, fleetManages, hullFactsOf, HULL_SELECT, type HullRow } from './fleetFilters.js';
import { updateHull, removeHulls, FLEET_WORDS } from './fleetRegister.js';
import { notifyHullChanged, hullLabelOf } from './fleetNotices.js';
import type { FleetViewer } from '../fleet/claim.js';
import { toPlatformShip, toUserShip, toFleetGroup } from './mappers.js';
import { log as baseLog } from '../log.js';
import { moveNames } from '../listJoins.js';
import { sanitizeImageUrl } from '../imageUrl.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import type { PlatformShip, UserShip, FleetGroup, ShipStatus, FleetGroupType } from '../../types.js';

/** Shape of a fleet-group create/update payload (mirrors api/actions/fleet.ts). */
interface FleetGroupInput {
    name: string;
    type?: FleetGroupType | string;
    parentId?: number | null;
    commanderId?: number | null;
    description?: string | null;
    icon?: string | null;
    sortOrder?: number;
}

const log = baseLog.child({ module: 'db.fleet' });

// Localized-string field as returned by star-citizen.wiki (accepted by locStr).
type LocStr = string | { en_EN?: string | null; en?: string | null } | null;
// Row shapes consumed by the mappers (which already carry the embed types).
type FleetGroupRow = Parameters<typeof toFleetGroup>[0];

// Subset of the star-citizen.wiki shipmatrix vehicle payload that syncShipCatalog reads.
interface ShipMatrixVehicle {
    id?: number;
    uuid?: string;
    name?: string;
    manufacturer?: { name?: string | null; code?: string | null } | null;
    foci?: LocStr[] | null;
    focus?: { name?: string | null } | null;
    type?: LocStr;
    size?: LocStr;
    crew?: { min?: number | null; max?: number | null } | null;
    cargo_capacity?: number | null;
    sizes?: { length?: number | null; beam?: number | null; height?: number | null } | null;
    length?: number | null;
    beam?: number | null;
    height?: number | null;
    mass?: number | null;
    speed?: { scm?: number | null; max?: number | null } | null;
    pledge_url?: string | null;
    msrp?: number | string | null;
    description?: LocStr;
    production_status?: LocStr;
}

// Phase 4: fleet_update carries a discriminated id-only payload
// ({ userShipId } / { groupId }, optionally + deleted:true; { bulk:true } for
// multi-row mutations) so clients patch the single changed row instead of
// refetching the whole 3-slice fleet bundle. Fleet has NO postgres_changes
// fallback — these broadcasts are the sole realtime path.
function broadcastFleetUpdate(organizationId?: string, payload: Record<string, unknown> = {}) {
    broadcastToOrg(organizationId, 'fleet_update', payload);
}

// --- API Helpers ---

/** Helper to extract localized string from v2 API locale objects */
function locStr(val: string | { en_EN?: string | null; en?: string | null } | null | undefined): string | null {
    if (!val) return null;
    if (typeof val === 'string') return val;
    return val.en_EN || val.en || null;
}

/**
 * Bounds on the two upstreams syncShipCatalog dials. Both hosts are hardcoded so
 * there is no SSRF, but the loop below is driven by the UPSTREAM's own
 * `meta.last_page` and neither call had a timeout. A hostile — or merely broken —
 * upstream could therefore hang the sync indefinitely, or keep raising last_page
 * until the accumulated array exhausted the process. This runs under the
 * service-role client on the shared pool, so either outcome is felt by every tenant.
 *
 * MAX_SHIPMATRIX_PAGES is ~5x headroom: the catalog is around 250 ships at a page
 * size of 200, i.e. 2 pages today, and SHIP_CATALOG_LIMIT caps what is read back out
 * at 2000. Hitting this cap means the upstream is misbehaving, so it logs an error
 * and returns what it has rather than throwing away a mostly-good sync.
 */
const SHIPMATRIX_TIMEOUT_MS = 15_000;
const SHIPMATRIX_IMAGE_TIMEOUT_MS = 15_000;
const MAX_SHIPMATRIX_PAGES = 10;

/**
 * Fetch all ships from the Star Citizen Wiki shipmatrix endpoint (paginated).
 * Use shipmatrix instead of /v2/vehicles because the latter silently omits
 * some real ships (Ironclad id 274, Ironclad Assault id 275, and other
 * in-concept ships). shipmatrix is also pre-deduped by ship model — no paint
 * variants to filter.
 */
async function fetchAllVehiclesFromApi(): Promise<ShipMatrixVehicle[]> {
    const allVehicles: ShipMatrixVehicle[] = [];
    let pageNum = 1;
    let hasMore = true;

    // `pageNum <= MAX_SHIPMATRIX_PAGES` is the half that does not trust the upstream.
    // `hasMore` is computed from ITS meta block, so on its own the loop's termination
    // is the remote host's decision, not ours.
    while (hasMore && pageNum <= MAX_SHIPMATRIX_PAGES) {
        const url = new URL('https://api.star-citizen.wiki/api/shipmatrix/vehicles');
        url.searchParams.set('page[size]', '200');
        url.searchParams.set('page[number]', String(pageNum));
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(SHIPMATRIX_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`star-citizen.wiki shipmatrix error: ${res.status}`);
        const json = await res.json();
        const items = json.data || [];
        allVehicles.push(...items);
        const currentPage = json.meta?.current_page ?? pageNum;
        const lastPage = json.meta?.last_page ?? (items.length > 0 ? pageNum + 1 : pageNum);
        hasMore = items.length > 0 && currentPage < lastPage;
        pageNum++;
    }
    if (hasMore) {
        log.error('shipmatrix pagination hit the page cap — upstream reported more pages than expected', {
            pages: MAX_SHIPMATRIX_PAGES, count: allVehicles.length,
        });
    }
    log.info('shipmatrix fetch complete', { count: allVehicles.length, pages: pageNum - 1 });
    return allVehicles;
}

// Explicit column lists (no wildcard selects). toPlatformShip reads all of
// platform_ships except created_at/updated_at; toUserShip reads user_ships minus
// organization_id. Embed/flat-subset mapper results are cast at the map site.
const PLATFORM_SHIP_COLS = 'id, external_uuid, external_api_id, name, manufacturer, manufacturer_code, role, career, size, crew_min, crew_max, cargo_capacity, length, beam, height, mass, scm_speed, max_speed, health, shield_hp, image_url, wiki_url, pledge_url, msrp, description, production_status';

// EMBED variant — PLATFORM_SHIP_COLS minus `description`. `description` is the
// wiki's marketing blurb: a multi-hundred-byte (sometimes multi-KB) text column
// that is repeated on EVERY hangar / group- assignment / participant row via the
// ship embed, on a read that re-runs on every fleet_update realtime event. No
// consumer of an EMBEDDED ship renders it — ShipCard, ShipPickerDropdown,
// FleetOrgChart, FleetManagerView and ManageParticipantModal read only
// name/manufacturer/imageUrl/size/role/crew*/ cargoCapacity. The only reader of
// PlatformShip.description in the app is the platform-admin catalogue editor
// (components/portal/sections/AdminShipCatalogTab), which is fed by
// getShipCatalogWithUsage → PLATFORM_SHIP_COLS, so the full list keeps the column.
// toPlatformShip degrades the absent column to `undefined`
// (PlatformShip.description is optional), so no mapper/type change is needed.
const PLATFORM_SHIP_EMBED_COLS = 'id, external_uuid, external_api_id, name, manufacturer, manufacturer_code, role, career, size, crew_min, crew_max, cargo_capacity, length, beam, height, mass, scm_speed, max_speed, health, shield_hp, image_url, wiki_url, pledge_url, msrp, production_status';

// Fleet-group select (list + by-id detail) — group row only; assignedShips are
// hydrated by a second junction query (see getFleetGroups / getFleetGroupById).
export const FLEET_GROUP_COLS = 'id, name, type, parent_id, commander_id, description, icon, sort_order, updated_at, commander:users!fleet_groups_commander_id_fkey(id, name, avatar_url, rsi_handle, role_id)';

// ── List caps ──
// getFleetState fans out to getShipCatalog + getUserShips + getFleetGroups (which
// itself fans out to the junction hydration) on every `fleet` subset load and on
// every fleet_update realtime refetch, so all four were unbounded multi-embed scans
// on the shared service-role pool. Each cap is sized well ABOVE the largest plausible
// real dataset — truncating a hangar/catalogue a member browses would be a worse bug
// than the scan itself.

/** The whole site ship catalogue (shared platform table — deliberately not org-scoped).
 *  ShipCatalogBrowser renders and filters all of it client-side. star-citizen.wiki's
 *  shipmatrix is pre-deduped by ship model and lists ~400 vehicles today (flyable +
 *  in-concept), growing by a handful a year, so 2000 is ~5x headroom. */
const SHIP_CATALOG_LIMIT = 2000;

/** The ships one sync's answer names, of each kind. */
const SHIP_NAMES_MAX = 50;

/** Ships without a catalogue id filled in by one repair: the next repair goes on with the rest. */
const SHIP_BACKFILL_LIMIT = 10_000;

/** The joint-ops participant lookup's backstop (a strict subset of one operation's roster's hangars). The org's own
 *  hull read is exact (fleetFilters.readOrgHulls, FLEET_READ_MAX). */
const USER_SHIP_LIMIT = 10000;

/** fleet_groups in one org — the division/squadron tree FleetOrgChart draws. Even a
 *  deeply nested org structure sits in the tens; 1000 is far above any real tree. */
const FLEET_GROUP_LIMIT = 1000;

/** fleet_group_ships rows read for a set of groups, EXACTLY (paged under PostgREST's 1,000-row cut; a read over it
 *  fails rather than drops placements). A ship may sit in more than one group. */
const GROUP_ASSIGNMENT_LIMIT = 10000;

/**
 * Bound on ONE reorder of a group's ship assignments.
 *
 * Deliberately larger than reorder.ts's MAX_REORDER: FleetOrgChart sends the whole
 * group's assignment list on every drag, so the cap has to clear a realistic group
 * rather than a realistic drag. One thousand matches USER_HANGAR_LIMIT — a group
 * holding more ships than a single member's entire hangar is already pathological —
 * while keeping the fan-out (bounded to REORDER_CONCURRENCY at a time) finite.
 * Raise it if a survey of real fleet_group_ships counts says otherwise.
 */
const MAX_SHIP_REORDER = 1000;

/** Platform-wide user_ships scan behind the admin catalogue's advisory usage counts.
 *  Not org-scoped (it aggregates every tenant), so it needs the loosest backstop in the
 *  file. A truncated scan can only UNDERSTATE an advisory count — deletePlatformShip
 *  re-derives the authoritative number with its own exact head-count before allowing a
 *  delete — and 100k rows of a single int column is far beyond any real platform. */
const SHIP_USAGE_SCAN_CAP = 100_000;

// --- Ship Catalog ---

type PlatformShipRow = Parameters<typeof toPlatformShip>[0];

/** Text ascending with nulls last (Postgres's ascending order), for the catalogue's sort. */
const textAscending = (a: string | null | undefined, b: string | null | undefined): number =>
    a === b ? 0 : a == null ? 1 : b == null ? -1 : a.localeCompare(b);

/**
 * The whole platform catalogue, keyset-paged in id order (one `.limit(2000)` was answered with PostgREST's 1,000 rows),
 * then sorted by manufacturer, name and id: manufacturer+name is NOT unique while duplicate rows exist (that's exactly
 * what repairShipCatalogDuplicates cleans up), so the id settles the order. Past SHIP_CATALOG_LIMIT it logs and answers
 * the lowest ids: the catalogue is a list to browse, never a count.
 */
async function readShipCatalogRows(): Promise<PlatformShipRow[]> {
    const read = await readKeyset<PlatformShipRow, number>({
        what: 'platform_ships catalogue', cap: SHIP_CATALOG_LIMIT, keyOf: (r) => idKey<number>(r), compare: ascending,
        page: (after, size, withCount) => {
            let q = supabase.from('platform_ships').select(PLATFORM_SHIP_COLS, withCount ? { count: 'exact' } : undefined);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<PlatformShipRow>>;
        },
    });
    if (read.saturated) log.warn('ship catalogue: more ships than the catalogue reads; the list is partial', { cap: SHIP_CATALOG_LIMIT });
    return read.rows.sort((a, b) => textAscending(a.manufacturer, b.manufacturer) || textAscending(a.name, b.name) || a.id - b.id);
}

export async function getShipCatalog(): Promise<PlatformShip[]> {
    return (await readShipCatalogRows()).map(toPlatformShip);
}

export async function syncShipCatalog() {
    const vehicles = await fetchAllVehiclesFromApi();

    // Fetch images from starcitizen.tools MediaWiki API (batch 50 at a time)
    const imageMap = new Map<string, string>();
    const vehicleNames = vehicles.map(v => v.name).filter((n): n is string => Boolean(n));
    for (let i = 0; i < vehicleNames.length; i += 50) {
        const batch = vehicleNames.slice(i, i + 50);
        const titles = batch.map((n: string) => n.replace(/ /g, '_')).join('|');
        try {
            const imgRes = await fetch(
                `https://starcitizen.tools/api.php?action=query&titles=${encodeURIComponent(titles)}&prop=pageimages&pithumbsize=400&format=json`,
                { signal: AbortSignal.timeout(SHIPMATRIX_IMAGE_TIMEOUT_MS) },
            );
            if (imgRes.ok) {
                const imgJson = await imgRes.json();
                const pages = imgJson?.query?.pages || {};
                for (const p of Object.values(pages) as Array<{ title: string; thumbnail?: { source?: string } }>) {
                    if (p.thumbnail?.source) {
                        imageMap.set(p.title, p.thumbnail.source);
                    }
                }
            }
        } catch (e) {
            log.warn('ship image batch fetch failed', { batchStart: i, err: e });
        }
    }

    // Build rows and upsert individually so one bad row doesn't block others
    let upserted = 0;
    let errors = 0;
    let claimed = 0;
    // Ships whose own entry was written and that an older entry with no id stands beside: nothing was lost, and the two are the operator's to merge.
    const olderEntries: string[] = [];
    /** Ships left as they were, by name. */
    const notWritten: string[] = [];
    for (const v of vehicles) {
        const apiId = v.id as number | undefined;
        if (!apiId) continue; // shipmatrix should always have id; guard anyway

        const name = v.name || 'Unknown';
        const manufacturer = v.manufacturer?.name || 'Unknown';

        // Name+manufacturer fallback: claim any legacy row that lacks an
        // external_api_id but matches by name+manufacturer. Prevents the
        // upsert below from creating a duplicate row that would split
        // user_ships references off the legacy entry. Only updates rows where
        // external_api_id IS NULL, so we never steal an id from another row.
        const { data: claimedRows, error: claimError } = await supabase.from('platform_ships')
            .update({ external_api_id: apiId })
            .eq('name', name)
            .eq('manufacturer', manufacturer)
            .is('external_api_id', null)
            .select('id');
        if (claimError) {
            // 23505 where a row holds the id already: the write below lands on that row. With none (two old rows of the one name refuse
            // each other), as after any other failure, writing the ship would add a row beside those it may already have.
            const { data: holder, error: holderError } = claimError.code !== '23505' ? { data: null, error: null }
                : await supabase.from('platform_ships').select('id').eq('external_api_id', apiId).maybeSingle();
            if (!holder) {
                errors++;
                if (errors <= 5) log.warn('ship claim failed', { name, apiId, code: claimError.code, holderCode: holderError?.code ?? null });
                notWritten.push(name);
                continue;
            }
            olderEntries.push(name);
        }
        if (claimedRows) claimed += claimedRows.length;

        const row = {
            external_api_id: apiId,
            name,
            manufacturer,
            manufacturer_code: v.manufacturer?.code || null,
            role: locStr(v.foci?.[0]) || v.focus?.name || null,
            career: locStr(v.type) || null,
            size: locStr(v.size) || null,
            crew_min: v.crew?.min || 1,
            crew_max: v.crew?.max || 1,
            cargo_capacity: v.cargo_capacity ? Math.round(v.cargo_capacity) : 0,
            length: v.sizes?.length || v.length || null,
            beam: v.sizes?.beam || v.beam || null,
            height: v.sizes?.height || v.height || null,
            mass: v.mass ? Math.round(v.mass) : null,
            scm_speed: v.speed?.scm ? Math.round(v.speed.scm) : null,
            max_speed: v.speed?.max ? Math.round(v.speed.max) : null,
            // `?? undefined`, NOT `|| null`. A missing entry here does not mean "this
            // ship has no artwork" — it also means the starcitizen.tools batch that
            // would have supplied it timed out, 500'd, or was skipped, all of which
            // the catch below swallows by design so one bad batch cannot fail the
            // sync. Writing null on that path BLANKS artwork already stored from an
            // earlier successful run, and the next run only restores it if the
            // upstream is healthy again. undefined is dropped from the upsert payload,
            // so the stored value survives.
            image_url: imageMap.get(name) ?? undefined,
            wiki_url: `https://starcitizen.tools/${name.replace(/ /g, '_')}`,
            pledge_url: v.pledge_url || null,
            msrp: v.msrp ? parseFloat(String(v.msrp)) : null,
            description: locStr(v.description) || null,
            production_status: locStr(v.production_status) || null,
            updated_at: new Date().toISOString()
        };

        const { error } = await supabase.from('platform_ships').upsert(row, { onConflict: 'external_api_id' });
        if (error) {
            errors++;
            notWritten.push(name);
            if (errors <= 5) log.warn('ship upsert failed', { name, apiId, code: error.code });
        } else {
            upserted++;
        }
    }
    if (errors > 5) log.warn('additional ship upsert errors suppressed', { additionalErrors: errors - 5 });
    log.info('ship sync complete', { upserted, claimed, errors, olderEntries: olderEntries.length, images: imageMap.size });

    return { synced: upserted, claimed, errors, images: imageMap.size, olderEntries: olderEntries.slice(0, SHIP_NAMES_MAX), notWritten: notWritten.slice(0, SHIP_NAMES_MAX) };
}

/** A failure as the log may hold it: its kind and code, never its message. */
const failureOf = (e: unknown): { kind: string; code?: string } => ({
    kind: e instanceof Error ? e.name : typeof e,
    ...(e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? { code: (e as { code: string }).code } : {}),
});

/** A repair's line on an entry whose catalogue id did not land. 23505: another entry holds it, on every run, until the two are merged. */
const idNotSaved = (row: { id: number; name: string }, code: string): string =>
    `ERROR on "${row.name}" (id:${row.id}): ${code === '23505' ? 'another entry already holds its catalogue id. Merge the two.' : 'its catalogue id was not saved.'}`;

export async function repairShipCatalogDuplicates() {
    const allVehicles = await fetchAllVehiclesFromApi();

    // Build map: API id → list of UUIDs (variant UUIDs that share the same ship model)
    const apiIdToUuids = new Map<number, string[]>();
    const uuidToApiId = new Map<string, number>();
    for (const v of allVehicles) {
        const apiId = v.id as number;
        const uuid = v.uuid as string;
        if (!apiId || !uuid) continue;
        if (!apiIdToUuids.has(apiId)) apiIdToUuids.set(apiId, []);
        apiIdToUuids.get(apiId)!.push(uuid);
        uuidToApiId.set(uuid, apiId);
    }

    let groupsProcessed = 0;
    let shipsMerged = 0;
    let backfilled = 0;
    let errors = 0;
    const summary: string[] = [];
    // The ids whose group was not repaired: which entry keeps the id is still to be settled, so none is filled in below.
    const unsettled = new Set<number>();

    // Process groups with 2+ UUIDs — these may have duplicate DB rows
    for (const [apiId, uuids] of apiIdToUuids) {
        if (uuids.length < 2) continue;

        try {
            const { data: dbRows, error: rowsError } = await supabase.from('platform_ships')
                .select('id, name, external_uuid, external_api_id, image_url')
                .in('external_uuid', uuids);
            // Thrown before this group is touched: the group is counted as not repaired.
            if (rowsError) throw rowsError;

            if (!dbRows || dbRows.length < 2) continue;
            groupsProcessed++;

            // Get usage counts for each DB row
            const shipIds = dbRows.map(r => r.id);
            const usageMap = await usesByEntry<{ id: number; ship_id: number }>({
                what: 'user_ships of a duplicate group', words: "Couldn't count the ships using these entries.", ids: shipIds, entryOf: (r) => r.ship_id,
                page: (after, size, withCount) => {
                    let q = supabase.from('user_ships').select('id, ship_id', withCount ? { count: 'exact' } : undefined).in('ship_id', shipIds);
                    if (after !== null) q = q.gt('id', after);
                    return q.order('id', { ascending: true }).limit(size);
                },
                countOne: (id) => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('ship_id', id),
            });

            // Pick canonical: most user_ships refs → has image → lowest DB id
            dbRows.sort((a, b) => {
                const aUsage = usageMap.get(a.id) || 0;
                const bUsage = usageMap.get(b.id) || 0;
                if (bUsage !== aUsage) return bUsage - aUsage;
                const aImg = a.image_url ? 1 : 0;
                const bImg = b.image_url ? 1 : 0;
                if (bImg !== aImg) return bImg - aImg;
                return a.id - b.id;
            });

            const keep = dbRows[0];
            const dupes = dbRows.slice(1);

            for (const dupe of dupes) {
                try {
                    const dupeUsage = usageMap.get(dupe.id) || 0;
                    await mergePlatformShips(keep.id, dupe.id);
                    shipsMerged++;
                    summary.push(`Merged "${dupe.name}" (id:${dupe.id}, ${dupeUsage} refs) → "${keep.name}" (id:${keep.id})`);
                } catch (e) {
                    errors++;
                    unsettled.add(apiId);
                    // Fixed words for the operator; the error to the log by its code, never its text (a database's words).
                    log.warn('ship catalog repair: a merge failed', { keepId: keep.id, dupeId: dupe.id, ...failureOf(e) });
                    summary.push(`ERROR merging id:${dupe.id} → id:${keep.id}: the merge did not complete.`);
                }
            }

            // Set external_api_id on the kept entry
            const { error: idError } = await supabase.from('platform_ships')
                .update({ external_api_id: apiId })
                .eq('id', keep.id);
            if (idError) {
                errors++;
                unsettled.add(apiId);
                log.warn('ship catalog repair: the kept entry was not given its id', { keepId: keep.id, code: idError.code });
                summary.push(idNotSaved(keep, idError.code));
            }
        } catch (e) {
            errors++;
            unsettled.add(apiId);
            log.warn('ship catalog repair: a group failed', { apiId, ...failureOf(e) });
            summary.push(`ERROR processing API id ${apiId}: this group could not be repaired.`);
        }
    }

    // Backfill external_api_id on non-duplicate entries that are missing it
    let missingApiId: Array<{ id: number; name: string; external_uuid: string }> = [];
    try {
        missingApiId = (await readKeyset<{ id: number; name: string; external_uuid: string }, number>({
            what: 'platform_ships without a catalogue id', cap: SHIP_BACKFILL_LIMIT, keyOf: (r) => idKey<number>(r), compare: ascending,
            page: (after, size, withCount) => {
                let q = supabase.from('platform_ships').select('id, name, external_uuid', withCount ? { count: 'exact' } : undefined)
                    .is('external_api_id', null).not('external_uuid', 'is', null);
                if (after !== null) q = q.gt('id', after);
                return q.order('id', { ascending: true }).limit(size);
            },
        })).rows;
    } catch (e) {
        // The merges above stand, and their lines are the operator's: this is said beside them, not in place of them.
        errors++;
        log.warn('ship catalog repair: the entries without an id were not read', failureOf(e));
        summary.push('ERROR: the entries without a catalogue id could not be read, so none were filled in.');
    }

    for (const row of missingApiId) {
        const apiId = uuidToApiId.get(row.external_uuid);
        if (apiId && !unsettled.has(apiId)) {
            const { error } = await supabase.from('platform_ships')
                .update({ external_api_id: apiId })
                .eq('id', row.id);
            if (error) {
                errors++;
                log.warn('ship catalog repair: an entry was not given its id', { shipId: row.id, code: error.code });
                summary.push(idNotSaved(row, error.code));
            } else backfilled++;
        }
    }

    log.info('ship catalog repair complete', { groupsProcessed, shipsMerged, backfilled, errors });
    return { groupsProcessed, shipsMerged, backfilled, errors, summary };
}

// --- Ship Catalog Admin ---

export async function getShipCatalogWithUsage() {
    // The usage scan keyset-paged (one `.limit(100_000)` counted the first 1,000 hulls), and a failed scan refuses
    // rather than drawing every count as 0.
    const [ships, usage] = await Promise.all([
        readShipCatalogRows(),
        readKeyset<{ id: number; ship_id: number }, number>({
            what: 'user_ships usage', cap: SHIP_USAGE_SCAN_CAP, keyOf: (r) => idKey<number>(r), compare: ascending,
            page: (after, size, withCount) => {
                let q = supabase.from('user_ships').select('id, ship_id', withCount ? { count: 'exact' } : undefined);
                if (after !== null) q = q.gt('id', after);
                return q.order('id', { ascending: true }).limit(size);
            },
        }),
    ]);
    if (usage.saturated) log.warn('ship usage: more hulls than the scan reads; the counts are floors', { cap: SHIP_USAGE_SCAN_CAP });

    const usageMap = new Map<number, number>();
    for (const row of usage.rows) {
        usageMap.set(row.ship_id, (usageMap.get(row.ship_id) || 0) + 1);
    }

    return ships.map((s) => ({
        ...toPlatformShip(s),
        usageCount: usageMap.get(s.id) || 0
    }));
}

/** A catalogue ship's id is an integer: anything else names no row, so it is the portal's one 404 with no query (Postgres would refuse it, 22P02). */
function assertShipId(id: unknown): void {
    const integer = (typeof id === 'number' && Number.isSafeInteger(id)) || (typeof id === 'string' && /^-?[0-9]{1,15}$/.test(id));
    if (!integer) throw platformRecordGone();
}

export async function updatePlatformShip(shipId: number, updates: Record<string, unknown>) {
    assertShipId(shipId);
    const fieldMap: Record<string, string> = {
        name: 'name', manufacturer: 'manufacturer', manufacturerCode: 'manufacturer_code',
        role: 'role', career: 'career', size: 'size',
        crewMin: 'crew_min', crewMax: 'crew_max', cargoCapacity: 'cargo_capacity',
        length: 'length', beam: 'beam', height: 'height', mass: 'mass',
        scmSpeed: 'scm_speed', maxSpeed: 'max_speed', health: 'health', shieldHp: 'shield_hp',
        imageUrl: 'image_url', wikiUrl: 'wiki_url', pledgeUrl: 'pledge_url', msrp: 'msrp',
        description: 'description', productionStatus: 'production_status'
    };
    const dbUpdates: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(updates)) {
        if (fieldMap[key] !== undefined) {
            dbUpdates[fieldMap[key]] = val === '' ? null : val;
        }
    }
    // Admin-typed URLs are still request payload: an image must be an https image, a
    // link an allowed public scheme; anything else clears the field.
    if ('image_url' in dbUpdates) dbUpdates.image_url = sanitizeImageUrl(dbUpdates.image_url);
    if ('wiki_url' in dbUpdates) dbUpdates.wiki_url = sanitizePublicLinkUrl(dbUpdates.wiki_url);
    if ('pledge_url' in dbUpdates) dbUpdates.pledge_url = sanitizePublicLinkUrl(dbUpdates.pledge_url);
    dbUpdates.updated_at = new Date().toISOString();

    const { data: wrote, error } = await supabase.from('platform_ships')
        .update(dbUpdates)
        .eq('id', shipId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to update platform ship' });
    // A row another operator removed (or never there) is the portal's one 404, never an edit that "worked".
    assertPlatformWroteRow(wrote);
}

export async function deletePlatformShip(shipId: number) {
    assertShipId(shipId);
    // A count that could not be read is no count of none: the delete is refused, never run unchecked.
    const count = await checkedCount(supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('ship_id', shipId), "Couldn't count the ships using this entry. Nothing was deleted.");

    if (count > 0) {
        throw new Error(`Cannot delete: ${count} user ship(s) reference this entry. Use merge to reassign them first.`);
    }

    const { data: gone, error } = await supabase.from('platform_ships')
        .delete()
        .eq('id', shipId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete platform ship' });
    assertPlatformWroteRow(gone);
}

/**
 * Folds one catalogue ship into another: the hulls and the operation seats naming the duplicate move to the one kept, then the
 * duplicate goes. A ship merged into itself is refused in words; either ship gone (merged or deleted in another tab, or never
 * there) is the portal's one 404 before anything moves; a move that failed stops the merge before the delete; and the delete
 * answers merged only when it removed the row.
 */
export async function mergePlatformShips(keepId: number, deleteId: number) {
    assertShipId(keepId);
    assertShipId(deleteId);
    if (String(keepId) === String(deleteId)) {
        throw new PlatformRefusal("A ship can't be merged into itself. Select another ship to keep.", { httpStatus: 400, clientCode: 'MERGE_SAME_SHIP' });
    }
    const { data: both, error: readError } = await supabase.from('platform_ships').select('id').in('id', [keepId, deleteId]).limit(2);
    handleSupabaseError({ error: readError, message: "Couldn't load the ships. Nothing was merged." });
    if (!Array.isArray(both) || both.length !== 2) throw platformRecordGone();

    // Reassign all user_ships from deleteId to keepId
    const { error: reassignError } = await supabase.from('user_ships')
        .update({ ship_id: keepId })
        .eq('ship_id', deleteId);
    handleSupabaseError({ error: reassignError, message: 'Failed to reassign user ships during merge' });

    // Reassign operation_participants references if any: a failure stops the merge, so no seat is left naming a deleted ship.
    const { error: seatsError } = await supabase.from('operation_participants')
        .update({ ship_id: keepId })
        .eq('ship_id', deleteId);
    handleSupabaseError({ error: seatsError, message: 'Failed to reassign operation seats during merge. The duplicate was kept.' });

    await moveNames('ships', keepId, deleteId);

    // Delete the duplicate ship
    const { data: gone, error: deleteError } = await supabase.from('platform_ships')
        .delete()
        .eq('id', deleteId)
        .select('id');
    handleSupabaseError({ error: deleteError, message: 'Failed to delete merged ship' });
    assertPlatformWroteRow(gone);

    return { merged: true };
}

// --- User Ships (Hangar) ---
//
// Every hull read below is the LEGACY shape (UserShip / FleetGroup) the v15 screens draw, PROJECTED for the viewer
// through lib/db/fleetFilters.ts projectHull (loadout notes only for the owner and on Loan out; an archived hull only
// for its owner and fleet staff; a departed member's or a Client's hull in no list). They are read EXACTLY: a failed
// read throws, and the subset answers an error rather than an empty fleet. Retired in 16.1 with the v15 status column;
// the v16 reads are lib/db/fleetReads.ts.

/** Every hull of the org, archived included, exact (fleetFilters.readOrgHulls), as raw rows for the projection. */
export async function getUserShips(organizationId: string): Promise<HullRow[]> {
    return readOrgHulls(organizationId, { archived: true });
}

/** The legacy UserShip of a hull this viewer may see (null when they may not see it at all). */
function legacyUserShip(row: HullRow, viewer: FleetViewer, opts: { manage: boolean; clientRoleId: number }): UserShip | null {
    const hull = projectHull(row, viewer, opts);
    if (!hull) return null;
    const ship = row.ship;
    return {
        id: row.id,
        userId: row.user_id,
        user: row.owner && !row.org_owned
            ? ({ id: row.owner.id, name: row.owner.name ?? 'Member', avatarUrl: row.owner.avatar_url ?? undefined } as unknown as UserShip['user'])
            : undefined,
        shipId: row.ship_id,
        ship: ship ? {
            id: ship.id, name: ship.name, manufacturer: ship.manufacturer, role: ship.role ?? undefined, career: ship.career ?? undefined,
            size: ship.size ?? undefined, crewMin: ship.crew_min ?? 1, crewMax: ship.crew_max ?? 1, cargoCapacity: ship.cargo_capacity ?? 0,
            imageUrl: ship.image_url ?? undefined,
        } : undefined,
        customName: row.custom_name ?? undefined,
        loadoutNotes: hull.loadoutNotes ?? undefined,
        status: (row.status as ShipStatus) || ('Active' as ShipStatus),
        isPrimary: !!row.is_primary,
        createdAt: row.created_at as string,
        updatedAt: row.updated_at ?? undefined,
    };
}

async function viewerOpts(organizationId: string, viewer: FleetViewer): Promise<{ manage: boolean; clientRoleId: number }> {
    return { manage: fleetManages(viewer), clientRoleId: await requireClientRoleId(organizationId) };
}

// Realtime by-id detail fetcher (Phase 4 targeted hydration): the SAME projection as getFleetState. Null on a hull that
// is gone OR that this viewer may not see (the client removes it locally); THROWS on any other error.
export async function getUserShipById(organizationId: string, userShipId: number, viewer: FleetViewer): Promise<UserShip | null> {
    if (!organizationId) throw new Error('getUserShipById: organizationId is required');
    const row = await readHull(organizationId, userShipId);
    if (!row) return null;
    return legacyUserShip(row, viewer, await viewerOpts(organizationId, viewer));
}

/**
 * The v15 single add (kept for its settlement test until 16.1 removes the status column): `fleet:add_ship` is now
 * lib/db/fleetRegister.ts registerHull at Visible, and `fleet:add_ships` is retired.
 */
export async function addUserShip(userId: number, shipId: number, customName: string | null, loadoutNotes: string | null, organizationId: string) {
    await assertHangarHeadroom(userId, organizationId, 1);
    const { data, error } = await supabase.from('user_ships').insert({
        user_id: userId,
        ship_id: shipId,
        custom_name: customName,
        loadout_notes: loadoutNotes,
        organization_id: organizationId
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to add ship to hangar' });
    await settleHangarOverflow(userId, organizationId, 1);
    broadcastFleetUpdate(organizationId, { userShipId: data?.id });
}

/** The v15 bulk add — no longer dispatched (the bulk loader is retired); kept for its settlement test until 16.1. */
export async function addUserShips(userId: number, shipIds: number[], organizationId: string) {
    await assertHangarHeadroom(userId, organizationId, shipIds.length);
    const rows = shipIds.map(shipId => ({ user_id: userId, ship_id: shipId, organization_id: organizationId }));
    const { error } = await supabase.from('user_ships').insert(rows);
    handleSupabaseError({ error, message: 'Failed to add ships to hangar' });
    await settleHangarOverflow(userId, organizationId, rows.length);
    broadcastFleetUpdate(organizationId, { bulk: true });
}

/**
 * The v15 edit (`fleet:update_ship`), until 16.1: the owner's edits only (lib/db/fleetRegister.ts updateHull — name,
 * notes, star), and a status change is refused in words.
 */
export async function updateUserShip(
    userShipId: number,
    updates: { customName?: string | null; loadoutNotes?: string | null; status?: ShipStatus; isPrimary?: boolean },
    organizationId: string,
    actor: FleetViewer,
) {
    if (!organizationId) throw new Error('updateUserShip: organizationId is required');
    if (updates && typeof updates === 'object' && 'status' in updates) throw new Error(FLEET_WORDS.statusRetired);
    return updateHull({ organizationId, actor, userShipId, updates });
}

/** The v15 removal, until 16.1: the owner's, and only a hull with nothing behind it ("Retire it instead."). */
export async function removeUserShip(userShipId: number, organizationId: string, actor: FleetViewer) {
    if (!organizationId) throw new Error('removeUserShip: organizationId is required');
    await removeHulls(organizationId, actor, [userShipId]);
}

// --- Fleet Groups ---

type AssignmentRow = { id: number; fleet_group_id: number; sort_order: number | null; user_ship_id: number };

/** A group's placements, exact (one group's, or every group's in the org), ordered for the drawing. */
async function fetchGroupAssignments(groupIds: number[]): Promise<Map<number, AssignmentRow[]>> {
    const out = new Map<number, AssignmentRow[]>();
    if (groupIds.length === 0) return out;
    for (const chunk of chunksOf(groupIds)) {
        const rows = await readExactly<AssignmentRow>('the fleet group placements', GROUP_ASSIGNMENT_LIMIT,
            () => supabase.from('fleet_group_ships').select('id', { count: 'exact', head: true }).in('fleet_group_id', chunk),
            (from, to) => supabase.from('fleet_group_ships').select('id, fleet_group_id, sort_order, user_ship_id')
                .in('fleet_group_id', chunk)
                .order('fleet_group_id', { ascending: true }).order('sort_order', { ascending: true }).order('id', { ascending: true })
                .range(from, to));
        for (const a of rows) {
            if (!out.has(a.fleet_group_id)) out.set(a.fleet_group_id, []);
            out.get(a.fleet_group_id)!.push(a);
        }
    }
    return out;
}

/** The org's groups (no hulls yet) and their placements, exact. The caller projects the hulls for its viewer. */
export async function getFleetGroups(organizationId: string): Promise<{ groups: FleetGroup[]; assignments: Map<number, AssignmentRow[]> }> {
    if (!organizationId) throw new Error('getFleetGroups: organizationId is required');
    const { data, error } = await supabase.from('fleet_groups')
        .select(FLEET_GROUP_COLS)
        .eq('organization_id', organizationId)
        // id tiebreak: sort_order is only unique within a parent level (and createFleetGroup defaults it to 0).
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(FLEET_GROUP_LIMIT);
    if (error) throw error;
    const rows = (data || []) as unknown as FleetGroupRow[];
    const assignments = await fetchGroupAssignments(rows.map((g) => g.id));
    return { groups: rows.map((g) => toFleetGroup(g)), assignments };
}

/** The legacy group with the hulls this viewer may see, in their order (a private placement is left out). */
function hydrateGroup(group: FleetGroup, placements: AssignmentRow[], hulls: Map<number, HullRow>, viewer: FleetViewer, opts: { manage: boolean; clientRoleId: number }): FleetGroup {
    const assigned: UserShip[] = [];
    for (const a of placements) {
        const row = hulls.get(a.user_ship_id);
        const ship = row ? legacyUserShip(row, viewer, opts) : null;
        if (ship) assigned.push({ ...ship, assignmentId: a.id });
    }
    group.assignedShips = assigned;
    return group;
}

// Realtime by-id detail fetcher: the group row, its placements and the hulls the viewer may see of them. Null when the
// group is gone; THROWS on any other error.
export async function getFleetGroupById(organizationId: string, groupId: number, viewer: FleetViewer): Promise<FleetGroup | null> {
    if (!organizationId) throw new Error('getFleetGroupById: organizationId is required');
    const { data, error } = await supabase.from('fleet_groups')
        .select(FLEET_GROUP_COLS)
        .eq('id', groupId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const placements = (await fetchGroupAssignments([groupId])).get(groupId) ?? [];
    const hulls = new Map<number, HullRow>();
    const ids = [...new Set(placements.map((a) => a.user_ship_id))];
    for (const chunk of chunksOf(ids)) {
        const { data: rows, error: hullErr } = await supabase.from('user_ships').select(HULL_SELECT)
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        if (hullErr) throw hullErr;
        for (const r of (rows ?? []) as unknown as HullRow[]) hulls.set(r.id, r);
    }
    return hydrateGroup(toFleetGroup(data as unknown as FleetGroupRow), placements, hulls, viewer, await viewerOpts(organizationId, viewer));
}

// Validate the client-supplied fleet-group FKs are in the caller's org. commander_id is read back via the
// FLEET_GROUP_COLS `commander:users` embed, so a foreign id leaks that user's name/avatar/rsi_handle to the caller's
// org (PII + enumeration oracle). parent_id is integrity-only but validated too. Falsy id = none/clear (allowed).
async function assertFleetGroupRefs(commanderId: number | null | undefined, parentId: number | null | undefined, organizationId: string): Promise<void> {
    if (commanderId) {
        const { data: u } = await supabase.from('users').select('id, role_id').eq('id', commanderId).eq('organization_id', organizationId).maybeSingle();
        if (!u) throw new SecurityDenial('Commander does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, commanderId },
        });
        // A Client never commands a fleet group (`fleet:` is Client-denied). The Client role is placed by id, and an org
        // whose Client role cannot be placed refuses (requireClientRoleId throws), never "no Clients".
        if ((u as { role_id: number | null }).role_id === await requireClientRoleId(organizationId)) {
            throw new SecurityDenial('A Client cannot command a fleet group.', {
                auditEvent: 'authz.permission_denied',
                fields: { organizationId, commanderId },
            });
        }
    }
    if (parentId) await assertGroupInOrg(parentId, organizationId, 'Parent fleet group does not belong to this organization.');
}

/** A fleet group of THIS org, or a SecurityDenial. */
async function assertGroupInOrg(groupId: unknown, organizationId: string, message = 'Fleet group not found.'): Promise<{ id: number; parent_id: number | null }> {
    const id = typeof groupId === 'number' && Number.isInteger(groupId) && groupId > 0 ? groupId : null;
    const { data, error } = id === null ? { data: null, error: null } : await supabase.from('fleet_groups')
        .select('id, parent_id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the fleet group' });
    if (!data) throw new SecurityDenial(message, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, fleetGroupId: id } });
    return data as { id: number; parent_id: number | null };
}

export async function createFleetGroup(data: FleetGroupInput, organizationId: string) {
    if (!organizationId) throw new Error('createFleetGroup: organizationId is required');
    await assertFleetGroupRefs(data.commanderId, data.parentId, organizationId);
    // .select('id') so the realtime emit below can carry the new row's id.
    const { data: inserted, error } = await supabase.from('fleet_groups').insert({
        organization_id: organizationId,
        name: data.name,
        type: data.type || 'Custom',
        parent_id: data.parentId || null,
        commander_id: data.commanderId || null,
        description: data.description || null,
        icon: data.icon || null,
        sort_order: data.sortOrder || 0
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create fleet group' });
    broadcastFleetUpdate(organizationId, { groupId: inserted?.id });
}

export async function updateFleetGroup(id: number, updates: Partial<FleetGroupInput>, organizationId: string) {
    if (!organizationId) throw new Error('updateFleetGroup: organizationId is required');
    await assertFleetGroupRefs(updates.commanderId, updates.parentId, organizationId);
    await assertGroupInOrg(id, organizationId);
    if (updates.parentId) await assertNoCycle(id, updates.parentId, organizationId);
    const dbUpdates: Record<string, unknown> = {};
    if (updates.name !== undefined) dbUpdates.name = updates.name;
    if (updates.type !== undefined) dbUpdates.type = updates.type;
    if (updates.parentId !== undefined) dbUpdates.parent_id = updates.parentId || null;
    if (updates.commanderId !== undefined) dbUpdates.commander_id = updates.commanderId || null;
    if (updates.description !== undefined) dbUpdates.description = updates.description;
    if (updates.icon !== undefined) dbUpdates.icon = updates.icon;
    if (updates.sortOrder !== undefined) dbUpdates.sort_order = updates.sortOrder;

    const { error } = await supabase.from('fleet_groups')
        .update(dbUpdates)
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update fleet group' });
    broadcastFleetUpdate(organizationId, { groupId: id });
}

export async function deleteFleetGroup(id: number, organizationId: string) {
    if (!organizationId) throw new Error('deleteFleetGroup: organizationId is required');
    // Children are promoted one level up rather than flattened to the root.
    const group = await assertGroupInOrg(id, organizationId);
    const { error: reparentError } = await supabase.from('fleet_groups')
        .update({ parent_id: group.parent_id })
        .eq('parent_id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error: reparentError, message: 'Failed to reparent child fleet groups' });

    const { error } = await supabase.from('fleet_groups')
        .delete()
        .eq('id', id)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to delete fleet group' });
    // Deliberately id-LESS: the delete also reparented children and CASCADE-dropped the placements. Full refetch.
    broadcastFleetUpdate(organizationId);
}

export const FLEET_GROUP_WORDS = Object.freeze({
    privateHull: 'Private ships can\'t be placed in a group.',
    retiredHull: 'A retired ship can\'t be placed in a group.',
    alreadyPlaced: 'That ship is already in this group.',
    cycle: "A group can't be moved into one of its own subgroups.",
    self: "A group can't be its own parent.",
});

/**
 * Place a hull in a group (fleet:manage). The group and the hull are THIS org's (SecurityDenial otherwise); a private
 * hull is refused, a retired one too; the owner of a member's hull is told.
 */
export async function assignShipToGroup(fleetGroupId: number, userShipId: number, organizationId: string, actor: FleetViewer) {
    if (!organizationId) throw new Error('assignShipToGroup: organizationId is required');
    await assertGroupInOrg(fleetGroupId, organizationId);
    const row = await readHull(organizationId, userShipId);
    const facts = row ? hullFactsOf(row) : null;
    const mine = !!facts && !facts.orgOwned && facts.ownerId === actor.id;
    if (!row || !facts || (facts.claimLevel === 'private' && !facts.orgOwned && !mine)) {
        throw new SecurityDenial('Ship not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, userShipId } });
    }
    if (facts.claimLevel === 'private' && !facts.orgOwned) throw new Error(FLEET_GROUP_WORDS.privateHull);
    if (facts.archived) throw new Error(FLEET_GROUP_WORDS.retiredHull);
    const { error } = await supabase.from('fleet_group_ships').insert({
        fleet_group_id: fleetGroupId,
        user_ship_id: row.id,
    });
    if ((error as { code?: string } | null)?.code === '23505') throw new Error(FLEET_GROUP_WORDS.alreadyPlaced);
    handleSupabaseError({ error, message: 'Failed to assign ship to group' });
    if (!facts.orgOwned && facts.ownerId !== actor.id) {
        void notifyHullChanged(organizationId, { ownerId: facts.ownerId, userShipId: row.id, hullLabel: hullLabelOf(row), change: 'group' });
    }
    broadcastFleetUpdate(organizationId, { groupId: fleetGroupId });
}

export async function removeShipFromGroup(fleetGroupId: number, userShipId: number, organizationId: string) {
    if (!organizationId) throw new Error('removeShipFromGroup: organizationId is required');
    await assertGroupInOrg(fleetGroupId, organizationId);
    const { data: gone, error } = await supabase.from('fleet_group_ships')
        .delete()
        .eq('fleet_group_id', fleetGroupId)
        .eq('user_ship_id', userShipId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to remove ship from group' });
    // A ship not in this group (missing, another org's, or taken out a moment ago): the one 404, nothing signalled.
    assertWroteRow(gone, organizationId, { fleetGroupId: auditId(fleetGroupId), userShipId: auditId(userShipId) });
    broadcastFleetUpdate(organizationId, { groupId: fleetGroupId });
}

// --- Manual ordering / reparenting ---

/**
 * Apply a new sibling order to fleet groups: sort_order = (idx + 1) * 10, so an insertion never renumbers the rest.
 * One broadcast per call.
 */
export async function reorderFleetGroups(orderedIds: unknown, organizationId: string) {
    if (!organizationId) throw new Error('reorderFleetGroups: organizationId is required');
    const ids = normalizeOrder(orderedIds, 'reorderFleetGroups');
    await assertIdsInOrg('fleet_groups', ids, organizationId, {
        fn: 'reorderFleetGroups',
        message: 'Those fleet groups do not all belong to this organization.',
        field: 'fleetGroupId',
    });
    const results = await runChunked(ids, REORDER_CONCURRENCY, (id, idx) =>
        supabase.from('fleet_groups')
            .update({ sort_order: (idx + 1) * 10 })
            .eq('id', id)
            .eq('organization_id', organizationId)
    );
    for (const r of results) {
        handleSupabaseError({ error: r.error, message: 'Failed to reorder fleet groups' });
    }
    broadcastFleetUpdate(organizationId, { bulk: true });
}

/**
 * Prove every assignment id really sits in this group before writing an order (fleet_group_ships has no
 * organization_id: the tenant boundary IS the group check).
 */
async function assertAssignmentsInGroup(fleetGroupId: number, ids: number[], organizationId: string): Promise<void> {
    const { data } = await supabase.from('fleet_group_ships')
        .select('id')
        .eq('fleet_group_id', fleetGroupId)
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(MAX_SHIP_REORDER);
    if ((data || []).length !== ids.length) {
        throw new SecurityDenial('Those ships are not all assigned to this fleet group.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, fleetGroupId },
        });
    }
}

export async function reorderGroupShips(fleetGroupId: number, orderedAssignmentIds: unknown, organizationId: string) {
    if (!organizationId) throw new Error('reorderGroupShips: organizationId is required');
    // Shape first, before any I/O. A bigger bound than the other reorders: a drag sends the group's FULL list.
    const ids = normalizeOrder(orderedAssignmentIds, 'reorderGroupShips', MAX_SHIP_REORDER);
    await assertGroupInOrg(fleetGroupId, organizationId);
    await assertAssignmentsInGroup(fleetGroupId, ids, organizationId);

    const results = await runChunked(ids, REORDER_CONCURRENCY, (id, idx) =>
        supabase.from('fleet_group_ships')
            .update({ sort_order: (idx + 1) * 10 })
            .eq('id', id)
            .eq('fleet_group_id', fleetGroupId)
    );
    for (const r of results) {
        handleSupabaseError({ error: r.error, message: 'Failed to reorder group ships' });
    }
    broadcastFleetUpdate(organizationId, { groupId: fleetGroupId });
}

/**
 * Refuse a move that would put a group beneath itself. The walk reads the org's tree once (FLEET_GROUP_LIMIT rows,
 * ordered) and takes at most that many steps; a tree it cannot read whole, or a pre-existing cycle, refuses rather
 * than guesses.
 */
async function assertNoCycle(groupId: number, newParentId: number, organizationId: string): Promise<void> {
    if (newParentId === groupId) throw new Error(FLEET_GROUP_WORDS.self);
    const { data, error } = await supabase.from('fleet_groups')
        .select('id, parent_id')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(FLEET_GROUP_LIMIT);
    handleSupabaseError({ error, message: 'Failed to read the fleet groups' });
    const rows = (data || []) as Array<{ id: number; parent_id: number | null }>;
    if (rows.length >= FLEET_GROUP_LIMIT) throw new Error('Too many fleet groups to move one.');
    const parentMap = new Map<number, number | null>(rows.map((g) => [g.id, g.parent_id]));
    let cursor: number | null | undefined = newParentId;
    for (let steps = 0; cursor !== null && cursor !== undefined; steps++) {
        if (cursor === groupId) throw new Error(FLEET_GROUP_WORDS.cycle);
        if (steps > parentMap.size) throw new Error(FLEET_GROUP_WORDS.cycle);
        cursor = parentMap.get(cursor) ?? null;
    }
}

/**
 * Reparent a fleet group (a drag onto another group's body, or "Move under…"). The group AND the new parent are this
 * org's; `newParentId === null` is the root.
 */
export async function reparentFleetGroup(groupId: number, newParentId: number | null, newSortOrder: number, organizationId: string) {
    if (!organizationId) throw new Error('reparentFleetGroup: organizationId is required');
    if (newParentId === groupId) throw new Error(FLEET_GROUP_WORDS.self);
    await assertGroupInOrg(groupId, organizationId);
    if (newParentId !== null) {
        await assertGroupInOrg(newParentId, organizationId, 'Parent fleet group does not belong to this organization.');
        await assertNoCycle(groupId, newParentId, organizationId);
    }
    const sortOrder = Number.isInteger(newSortOrder) && Math.abs(newSortOrder) <= 1_000_000 ? newSortOrder : 0;
    const { error } = await supabase.from('fleet_groups')
        .update({ parent_id: newParentId, sort_order: sortOrder })
        .eq('id', groupId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to reparent fleet group' });
    broadcastFleetUpdate(organizationId, { groupId });
}

// --- An operation's participant hulls (the caller's own org only) ---

/** The participant columns: no loadout notes, no owner role. */
const PARTICIPANT_SHIP_SELECT = `id, user_id, ship_id, custom_name, status, is_primary, created_at, updated_at, ship:platform_ships!user_ships_ship_id_fkey(${PLATFORM_SHIP_EMBED_COLS}), user:users!user_ships_user_id_fkey(id, name, avatar_url, rsi_handle, role_id)`;

/**
 * The hulls an operation's participants bring (operation:get_participant_ships). Only what their owners PLEDGED or offered
 * for LOAN; never a private or Visible hull, never a retired one, never an org-owned one (not the participant's), and
 * never the loadout notes. Only hulls of `organizationId` (the caller's own org), so a guessed id of another org's member
 * names nobody; a guest's own fleet record never crosses, a withheld org's never reaches the caller.
 */
export async function getUserShipsByUserIds(organizationId: string, userIds: number[]): Promise<UserShip[]> {
    if (!organizationId) throw new Error('getUserShipsByUserIds: organizationId is required');
    if (!userIds.length) return [];
    // Keyset-paged newest id first (one `.limit(10_000)` was answered with 1,000 hulls), then put back newest first by
    // created_at. Callers pass the participant roster of ONE operation, so the result is a strict subset of a hangar
    // read; past the cap it logs and answers the newest.
    type ParticipantShipRow = Parameters<typeof toUserShip>[0] & { id: number; created_at: string | null };
    const read = await readKeyset<ParticipantShipRow, number>({
        what: 'user_ships participants', cap: USER_SHIP_LIMIT, keyOf: (r) => idKey<number>(r), compare: descending,
        page: (after, size, withCount) => {
            let q = supabase.from('user_ships')
                .select(PARTICIPANT_SHIP_SELECT, withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId)
                .in('user_id', userIds)
                .in('claim_level', ['pledged', 'loanable'])
                .eq('org_owned', false)
                .is('archived_at', null)
                .neq('status', 'Sold');
            if (after !== null) q = q.lt('id', after);
            return q.order('id', { ascending: false }).limit(size) as unknown as PromiseLike<KeysetPageAnswer<ParticipantShipRow>>;
        },
    });
    if (read.saturated) log.warn('participant ships: more hulls than the read holds; the list is partial', { cap: USER_SHIP_LIMIT });
    // A hull with no created_at first (as Postgres sorts NULL in a descending order), so the order is total.
    const rows = read.rows.sort((a, b) => (a.created_at === null ? 0 : 1) - (b.created_at === null ? 0 : 1)
        || descending(a.created_at ?? '', b.created_at ?? '') || descending(a.id, b.id));
    return rows.map((r) => {
        const ship = toUserShip(r);
        delete ship.loadoutNotes;
        return ship;
    });
}

// --- Fleet State (combined fetch for query subset) ---

/** The legacy `fleet` subset, projected for its viewer. */
export async function getFleetState(organizationId: string, viewer: FleetViewer) {
    if (!organizationId) throw new Error('getFleetState: organizationId is required');
    const [shipCatalog, rows, fleetGroups, opts] = await Promise.all([
        getShipCatalog(),
        getUserShips(organizationId),
        getFleetGroups(organizationId),
        viewerOpts(organizationId, viewer),
    ]);
    const hulls = new Map(rows.map((r) => [r.id, r] as const));
    const userShips = rows.map((r) => legacyUserShip(r, viewer, opts)).filter((s): s is UserShip => s !== null);
    const groups = fleetGroups.groups.map((g) => hydrateGroup(g, fleetGroups.assignments.get(g.id) ?? [], hulls, viewer, opts));
    return { shipCatalog, userShips, fleetGroups: groups };
}
