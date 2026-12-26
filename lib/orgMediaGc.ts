// Weekly leased GC sweep (Sundays 04:30 UTC) — reclaims ORPHANED tenant media (objects in org-public-media /
// org-media not referenced by any current field or Tiptap doc). This is the authoritative
// no-orphans guarantee (replacement edits, uploaded-then-abandoned, mode switches).
//
// THE SOLE RECLAIM PATH. lib/storage.ts used to also export removeOrgMedia(), an
// immediate per-ref delete advertised for replacement cleanup. The same uploaded object
// can legitimately be pointed at from more than one place (a URL pasted into both
// brandingConfig.iconUrl and openGraphConfig.imageUrl; a Tiptap image copy-pasted from
// one wiki page to another), so deleting on the replacement of ONE ref would 404 a live
// image somewhere else. A per-ref delete also has no grace window, and the 48h GRACE_MS
// below is what protects upload-before-save and in-flight edits. If an immediate reclaim
// is ever wanted, it must consult the whole-org referenced set built here — not a single
// old value. purgeOrgMediaPrefix() (whole-org purge on org deletion) is unaffected.
//
// SAFETY — the whole design is "never delete a live image":
//   * The referenced-key set is built from EVERY image-bearing surface (settings blobs,
//     row image columns, and every Tiptap doc). If ANY gathering query errors, we THROW
//     and the caller SKIPS that org entirely (an incomplete set must never drive deletes).
//     We deliberately do NOT use safeFetch here — a swallowed error would fake an empty
//     reference set and delete everything.
//   * A short response is an incomplete set too: PostgREST cuts every response at max-rows (1,000) WITHOUT an error. So
//     every reference read (the settings rows and every table in ROW_IMAGE_SURFACES and DOC_SURFACES) is keyset-paged
//     to an EMPTY page, and the rows read must equal the table's exact count for the same filter, or the org is
//     skipped.
//   * Past the grace with a readable age and not under the move's hold), so an org with nothing old reads no reference at
//     all. The same predicate picks what is deleted, so the gate and the delete cannot disagree. Each reference page is
//     folded into the set as it arrives and dropped (a doc page is DOC_PAGE rows), so the heap holds one page.
//   * A grace window protects just-uploaded-not-yet-saved objects (upload is on file-pick,
//     before save) and in-flight edits; an object with no readable age is kept.
//   * MEDIA_GC_DRY_RUN=true (or ORG_MEDIA_GC_DRY_RUN) logs what it WOULD delete without deleting (rollout safety); the move phase then only previews.
//   * PHASE ONE is the picture move (lib/orgMediaMove.ts): pre-v16.0.1 Academy covers and Quartermaster pictures go from the
//     public bucket to the private one. It runs first, under this job's lease, so no clean-up ever runs during a move, and the
//     reference set below is read AFTER it. A public original it moved is held MOVE_HOLD_MS from the copy's age (below).

import { supabase } from './supabaseServer.js';
import { collectImageSrcs, tryParseTiptapJson } from './tiptapValidate.js';
import {
    classifyOrgMediaRef, orgMediaKeyFromUrl, listOrgMediaObjects,
    ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET,
} from './storage.js';
import { log as baseLog } from './log.js';
import { moveAcademyQmMedia, MOVE_FOLDERS } from './orgMediaMove.js';
import { moveImagesOf } from './brandIdentity.js';
import type { Database } from './database.types.js';

const log = baseLog.child({ module: 'lib.orgMediaGc' });

/** Objects younger than this are protected (upload-before-save + in-flight edits). */
const GRACE_MS = 48 * 60 * 60 * 1000;
/**
 * A public original the picture move copied is kept until its copy (same key in org-media, created when it was moved) is this
 * old, so a bad move can still be undone by pointing the row back. No new table: the copy's age is the move's age.
 */
const MOVE_HOLD_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Reference rows read a page at a time (well under PostgREST's max-rows, which trims a response WITHOUT an error), and the
 * runaway backstop (2,000 pages of 500 per table).
 */
const REF_PAGE = 500;
const REF_MAX_PAGES = 2000;
/**
 * The page of a surface with a Tiptap doc column (16.0.6): a body can be 100 KB, so a page of 500 was a 50 MB response parsed
 * whole. 100 rows bound one page's body and heap to a fifth of that; the runaway backstop stays 1,000,000 rows.
 */
const DOC_PAGE = 100;

type PublicTables = Database['public']['Tables'];
type TableName = keyof PublicTables & string;
/** A column of the table's Row in lib/database.types.ts: a surface naming a column the table does not have is a type error. */
type ColumnOf<T extends TableName> = keyof PublicTables[T]['Row'] & string;

/** One table the referenced set is read from: the columns holding one image ref, and the columns holding a Tiptap doc. */
export interface ReferenceSurface {
    readonly table: string;
    /**
     * The column the read is keyset-paged on: unique within one org (the table's primary key, or the key after the org in it).
     * Not always `id`: org_directory_profiles is one row per org, keyed by organization_id, and has no id column.
     */
    readonly key: string;
    /** Each holds one ref: a public URL, a bare private key or a signed URL. */
    readonly refs: readonly string[];
    /** Each holds a Tiptap doc: a jsonb object or a JSON-encoded text column. */
    readonly docs: readonly string[];
    /** Read only the rows where this column is set (and count the same rows). */
    readonly setOnly?: string;
}

interface SurfaceSpec<T extends TableName> {
    readonly key: ColumnOf<T>;
    readonly refs?: readonly ColumnOf<T>[];
    readonly docs?: readonly ColumnOf<T>[];
    readonly setOnly?: ColumnOf<T>;
}

const surface = <T extends TableName>(table: T & ('organization_id' extends ColumnOf<T> ? unknown : never), spec: SurfaceSpec<T>): ReferenceSurface =>
    Object.freeze({
        table, key: spec.key, refs: Object.freeze([...(spec.refs ?? [])]), docs: Object.freeze([...(spec.docs ?? [])]),
        ...(spec.setOnly ? { setOnly: spec.setOnly } : {}),
    });

/** The row image columns (read BEFORE the brandingMove record, 2b below). */
export const ROW_IMAGE_SURFACES: readonly ReferenceSurface[] = Object.freeze([
    surface('ranks', { key: 'id', refs: ['icon_url'] }),
    surface('units', { key: 'id', refs: ['logo_url', 'banner_url'] }),
    surface('specialization_tags', { key: 'id', refs: ['image_url'] }),
    surface('certifications', { key: 'id', refs: ['image_url'] }),
    surface('commendations', { key: 'id', refs: ['image_url'] }),
    // One row per org: its primary key is organization_id (it has no id column).
    surface('org_directory_profiles', { key: 'organization_id', refs: ['logo_url', 'banner_url'] }),
    surface('quartermaster_catalog', { key: 'id', refs: ['thumbnail_url', 'screenshot_url'] }),
    surface('academy_courses', { key: 'id', refs: ['image_url'] }),
]);

/** The Tiptap doc columns (private-bucket keys embedded in bodies), a member's drafts and a filed report's picture. */
export const DOC_SURFACES: readonly ReferenceSurface[] = Object.freeze([
    // A page's cover is an org-media key or a URL beside its body.
    surface('wiki_pages', { key: 'id', refs: ['cover_image_url'], docs: ['content'] }),
    surface('government_configs', { key: 'id', docs: ['constitution_content'] }),
    surface('government_legislation', { key: 'id', docs: ['body'] }),
    surface('government_motions', { key: 'id', docs: ['description'] }),
    surface('government_legislation_comments', { key: 'id', docs: ['content'] }),
    // A member's drafts hold image keys their page may not, so a draft's images live while it does.
    surface('wiki_page_drafts', { key: 'id', docs: ['content'] }),
    // A filed report's picture lives while its report holds it (the 90-day expiry, lib/db/sweeps/supportFrames.ts, is what
    // deletes it).
    surface('support_reports', { key: 'id', refs: ['frame_path'], setOnly: 'frame_path' }),
]);

/** The settings rows: paged on `key` (the primary key is the org and the key). */
export const SETTINGS_SURFACE: ReferenceSurface = surface('settings', { key: 'key', refs: [], docs: [] });
/**
 * The settings rows the reference set reads, by key: every key gatherReferencedKeys reads a reference from (its `cfg.<key>`
 * lines), and nothing else. The `brandingMove` record has its own keyed read after the row images (2b).
 */
export const SETTINGS_REFERENCE_KEYS = Object.freeze(['brandingConfig', 'openGraphConfig', 'publicPageConfig', 'heroCardConfig', 'wikiHomeConfig'] as const);
type SettingsReferenceKey = typeof SETTINGS_REFERENCE_KEYS[number];

/** Every table the referenced set reads, in read order (the settings rows come first, by key). */
export const REFERENCE_TABLES: readonly string[] = Object.freeze([SETTINGS_SURFACE, ...ROW_IMAGE_SURFACES, ...DOC_SURFACES].map((t) => t.table));

type RowKey = string | number;

type Row = Record<string, unknown>;

/**
 * EVERY row of one org's table, keyset-paged on `keyColumn` until a page comes back EMPTY, each page handed to `onPage` as it
 * arrives and then dropped (only the keys are kept, to see the listing advance). `only` narrows the rows to those whose column
 * holds one of the values, on every page and on the count alike. Then the rows read are checked against the table's exact count
 * for the same filter. THROWS on a failed page or count, a listing that does not advance or does not end, and a count that is
 * not the rows read (a row added or removed while paging): the caller then skips the org, and the next run tries again (what
 * `onPage` already folded in is never used: the throw skips the org).
 */
async function readEveryRow(
    organizationId: string, table: string, columns: readonly string[], keyColumn: string,
    onPage: (rows: readonly Row[]) => void,
    opts: { setOnly?: string; page?: number; only?: { column: string; values: readonly string[] } } = {},
): Promise<void> {
    const select = [keyColumn, ...columns.filter((c) => c !== keyColumn)].join(', ');
    const pageSize = opts.page ?? REF_PAGE;
    const maxPages = Math.ceil((REF_PAGE * REF_MAX_PAGES) / pageSize);
    // A key seen twice means the listing did not advance (checked by identity, not by comparing in JS: the database's collation
    // orders a text key, not JavaScript's).
    const seen = new Set<RowKey>();
    let after: RowKey | null = null;
    for (let page = 0; ; page++) {
        if (page >= maxPages) throw new Error(`org media gc: the ${table} listing did not end`);
        let q = supabase.from(table).select(select).eq('organization_id', organizationId);
        if (opts.setOnly) q = q.not(opts.setOnly, 'is', null);
        if (opts.only) q = q.in(opts.only.column, [...opts.only.values]);
        if (after !== null) q = q.gt(keyColumn, after);
        const { data, error } = await q.order(keyColumn, { ascending: true }).limit(pageSize);
        if (error) throw error;
        const got = (data ?? []) as unknown as Row[];
        if (got.length === 0) break;
        for (const row of got) {
            const key = row[keyColumn];
            if ((typeof key !== 'string' && typeof key !== 'number') || seen.has(key)) throw new Error(`org media gc: the ${table} listing did not advance`);
            seen.add(key);
        }
        onPage(got);
        after = got[got.length - 1][keyColumn] as RowKey;
    }
    let cq = supabase.from(table).select(keyColumn, { count: 'exact', head: true }).eq('organization_id', organizationId);
    if (opts.setOnly) cq = cq.not(opts.setOnly, 'is', null);
    if (opts.only) cq = cq.in(opts.only.column, [...opts.only.values]);
    const { count, error } = await cq;
    if (error) throw error;
    if (typeof count !== 'number' || count !== seen.size) {
        throw new Error(`org media gc: the ${table} count (${String(count)}) is not the ${seen.size} rows read`);
    }
}

/** A surface read whole, each page folded in by `onPage` as it arrives; a doc surface pages DOC_PAGE rows at a time. */
const readSurface = (organizationId: string, s: ReferenceSurface, onPage: (rows: readonly Row[]) => void) =>
    readEveryRow(organizationId, s.table, [...s.refs, ...s.docs], s.key, onPage, {
        setOnly: s.setOnly, page: s.docs.length > 0 ? DOC_PAGE : REF_PAGE,
    });

interface ReferencedKeys { public: Set<string>; private: Set<string> }

/**
 * Build the COMPLETE set of referenced org-media keys (split by bucket) for one org. THROWS on any query error, or any read it
 * cannot vouch for as whole — the caller must skip deletion for that org on throw.
 */
async function gatherReferencedKeys(organizationId: string): Promise<ReferencedKeys> {
    const pub = new Set<string>();
    const priv = new Set<string>();
    const orgPrefix = `org/${organizationId}/`;

    const addRef = (ref: unknown) => {
        if (typeof ref !== 'string' || !ref) return;
        const parsed = orgMediaKeyFromUrl(ref); // public URL OR bare private key
        if (parsed && parsed.key.startsWith(orgPrefix)) {
            (parsed.bucket === ORG_PUBLIC_BUCKET ? pub : priv).add(parsed.key);
        }
        const c = classifyOrgMediaRef(organizationId, ref); // also catches private SIGNED urls
        if (c.kind === 'own-private') priv.add(c.key);
    };
    // Tiptap docs live in jsonb columns (objects) AND text columns (JSON-encoded strings:
    // government_motions.description, government_legislation_comments.content, the serialized
    // publicPage.blurb). Parse strings so their embedded private keys enter the reference set
    // — else the GC would delete live images they still reference. Plain text → null → no-op.
    const addDoc = (doc: unknown) => {
        const parsed = typeof doc === 'string' ? tryParseTiptapJson(doc) : doc;
        for (const src of collectImageSrcs(parsed)) addRef(src);
    };
    const addRows = (s: ReferenceSurface) => (rows: readonly Row[]) => {
        for (const row of rows) {
            for (const c of s.refs) addRef(row[c]);
            for (const c of s.docs) addDoc(row[c]);
        }
    };

    // 1) Settings config blobs. Read the raw settings rows DIRECTLY (NOT getAllSettings, which swallows a 42P01 and returns
    //    defaults — that would fake an empty reference set and delete live branding assets). Paged by key like every read
    //    here; any error THROWS → the caller skips the org. Only the rows named in SETTINGS_REFERENCE_KEYS are read. `cfg` is
    //    typed to those keys, so a reference read from a key not in the list fails to compile, and tests/orgMediaGc.test.ts
    //    holds every `cfg.<key>` below to the list: a new image key cannot be deleted as unreferenced.
    const cfg: Partial<Record<SettingsReferenceKey, any>> = {};
    await readEveryRow(organizationId, SETTINGS_SURFACE.table, ['value'], SETTINGS_SURFACE.key, (rows) => {
        for (const row of rows) cfg[row.key as SettingsReferenceKey] = row.value;
    }, { only: { column: 'key', values: SETTINGS_REFERENCE_KEYS } });
    addRef(cfg.brandingConfig?.iconUrl);
    addRef(cfg.openGraphConfig?.imageUrl);
    addRef(cfg.openGraphConfig?.faviconUrl);
    addRef(cfg.openGraphConfig?.pwaIconUrl);
    addRef(cfg.publicPageConfig?.heroImageUrl);
    // The retired plate image: never written again, never drawn, never reclaimed.
    addRef(cfg.publicPageConfig?.profileImageUrl);
    addRef(cfg.heroCardConfig?.backgroundImageUrl);
    addDoc(cfg.wikiHomeConfig?.welcomeContent);
    addDoc(cfg.publicPageConfig?.blurb);

    // 2) Row image columns. Explicit columns, every row (keyset-paged, count-checked); errors THROW (fail-safe).
    await Promise.all(ROW_IMAGE_SURFACES.map((s) => readSurface(organizationId, s, addRows(s))));

    // 2b) The move from Our face: the profile's old logo and banner, recorded in `brandingMove` with Undo.
    //     stay counted until the org closes the notice (Done). Read AFTER the profile's image columns, in its own keyed read:
    //     the step records the old values before it overwrites the profile, so a record read last never misses an old image
    //     the profile read above no longer saw. `profileImageUrl` (above) stays counted for good: it is never written again.
    const moveQ = await supabase.from('settings').select('key, value').eq('organization_id', organizationId).eq('key', 'brandingMove').limit(1);
    if (moveQ.error) throw moveQ.error;
    const moveRow = ((moveQ.data ?? []) as Array<{ key?: string; value?: unknown }>).find((r) => r.key === 'brandingMove');
    for (const old of moveImagesOf(moveRow?.value)) addRef(old);

    // 3) Tiptap doc columns, drafts and report pictures: every row (keyset-paged, count-checked). Errors THROW. One surface
    //    after another, so one doc page is in memory at a time.
    for (const s of DOC_SURFACES) await readSurface(organizationId, s, addRows(s));

    return { public: pub, private: priv };
}

type Listing = Awaited<ReturnType<typeof listOrgMediaObjects>>;
type StoredObject = Listing[number];

/** The age of an object in ms at `now`; NaN when it has no readable age. */
const ageOf = (obj: StoredObject, now: number): number => (obj.createdAt ? now - new Date(obj.createdAt).getTime() : NaN);

/**
 * Past the grace with a readable age, and (a public original) not under the move's hold. The ONE rule both the gate (an org
 * with no such object reads no reference) and the delete use.
 */
function reclaimable(bucket: string, obj: StoredObject, now: number, youngCopies: ReadonlySet<string>): boolean {
    if (bucket === ORG_PUBLIC_BUCKET && youngCopies.has(obj.key)) return false; // the move's hold
    const ageMs = ageOf(obj, now);
    return Number.isFinite(ageMs) && ageMs >= GRACE_MS; // unknown age or in grace → keep
}

/**
 * The public originals the move's hold keeps: those whose org-media copy (same key) is under MOVE_HOLD_MS old or has no
 * readable age.
 */
function youngCopiesOf(organizationId: string, privateObjects: Listing, now: number): Set<string> {
    const heldPrefixes = MOVE_FOLDERS.map((f) => `org/${organizationId}/${f}/`);
    const young = new Set<string>();
    for (const obj of privateObjects) {
        if (!heldPrefixes.some((p) => obj.key.startsWith(p))) continue;
        const copyAge = ageOf(obj, now);
        if (!Number.isFinite(copyAge) || copyAge < MOVE_HOLD_MS) young.add(obj.key); // unknown age → held
    }
    return young;
}

/**
 * Sweep one org: list actual objects in both buckets FIRST, keep only what `reclaimable` allows, and read the reference set
 * only when something is left; then delete what is NOT referenced. Returns counts and whether the reference set was read.
 * Throws only if a listing or the referenced-set gathering throws (→ caller skips the org, no deletes).
 */
async function sweepOrg(organizationId: string, now: number, dryRun: boolean): Promise<{ deleted: number; kept: number; referencesRead: boolean }> {
    // Both listings first (a failed one throws before any delete). The private one also tells the move's hold which public
    // originals still have a young copy.
    const listings = new Map<string, Listing>();
    for (const bucket of [ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET]) listings.set(bucket, await listOrgMediaObjects(bucket, organizationId));
    const youngCopies = youngCopiesOf(organizationId, listings.get(ORG_PRIVATE_BUCKET) ?? [], now);
    let kept = 0;
    const candidates = new Map<string, StoredObject[]>();
    for (const [bucket, objects] of listings) {
        const mayGo = objects.filter((obj) => reclaimable(bucket, obj, now, youngCopies));
        kept += objects.length - mayGo.length;
        candidates.set(bucket, mayGo);
    }
    // Nothing old enough to reclaim: whatever the references say, nothing goes, so none is read.
    if ([...candidates.values()].every((c) => c.length === 0)) return { deleted: 0, kept, referencesRead: false };

    const referenced = await gatherReferencedKeys(organizationId);
    let deleted = 0;
    const buckets: Array<[string, Set<string>]> = [
        [ORG_PUBLIC_BUCKET, referenced.public],
        [ORG_PRIVATE_BUCKET, referenced.private],
    ];
    for (const [bucket, refSet] of buckets) {
        const toDelete: string[] = [];
        for (const obj of candidates.get(bucket) ?? []) {
            if (refSet.has(obj.key)) { kept++; continue; }
            toDelete.push(obj.key);
        }
        if (toDelete.length === 0) continue;
        if (dryRun) {
            log.info('org media gc DRY-RUN would delete', { organizationId, bucket, count: toDelete.length, keys: toDelete.slice(0, 20) });
            continue;
        }
        for (let i = 0; i < toDelete.length; i += 1000) {
            const batch = toDelete.slice(i, i + 1000);
            const { error } = await supabase.storage.from(bucket).remove(batch);
            if (error) { log.warn('org media gc delete failed', { err: error, organizationId, bucket, count: batch.length }); continue; }
            deleted += batch.length;
            log.info('org media gc reclaimed', { organizationId, bucket, count: batch.length });
        }
    }
    return { deleted, kept, referencesRead: true };
}

/**
 * Run the org-media GC over every org. Per-org fail-safe: any error skips that org
 * (never deletes on an incomplete reference set). Set MEDIA_GC_DRY_RUN=true to
 * log-only. Invoked from the weekly leased cron in server.ts.
 */
export async function runOrgMediaGc(now: number = Date.now()): Promise<void> {
    const dryRun = [process.env.MEDIA_GC_DRY_RUN, process.env.ORG_MEDIA_GC_DRY_RUN].some((v) => v?.trim().toLowerCase() === 'true');
    // Phase one, before any reference is read. A failed read THROWS: the run is failed and nothing is cleaned up on it.
    await moveAcademyQmMedia({ apply: !dryRun });
    const orgIds = await listAllOrgIds();
    if (orgIds === null) return;
    let totalDeleted = 0;
    let skipped = 0;
    let referencesRead = 0;
    for (const orgId of orgIds) {
        try {
            const swept = await sweepOrg(orgId, now, dryRun);
            totalDeleted += swept.deleted;
            if (swept.referencesRead) referencesRead++;
        } catch (e) {
            skipped++;
            log.warn('org media gc: skipped org (fail-safe — no deletes on error)', { err: e, organizationId: orgId });
        }
    }
    log.info('org media gc complete', { orgs: orgIds.length, referencesRead, deleted: totalDeleted, skippedOrgs: skipped, dryRun });
}

/** Org ids per page (well under PostgREST's max-rows, which trims a page without an error). */
const ORG_PAGE = 500;
/** Runaway backstop: 2,000 pages of 500. */
const ORG_MAX_PAGES = 2000;

/**
 * Every org id, keyset-paged on id until a page comes back EMPTY. An unpaged `select('id')` stops
 * at max-rows (1,000 by default), and every org past it was never swept. Null on a read error —
 * the run sweeps nothing rather than a partial list it cannot vouch for.
 */
async function listAllOrgIds(): Promise<string[] | null> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < ORG_MAX_PAGES; page++) {
        let query = supabase.from('organizations').select('id');
        if (cursor !== null) query = query.gt('id', cursor);
        const { data, error } = await query.order('id', { ascending: true }).limit(ORG_PAGE);
        if (error) { log.error('org media gc: failed to list orgs', { err: error }); return null; }
        const rows = (data ?? []) as Array<{ id?: string | null }>;
        if (rows.length === 0) return ids;
        for (const r of rows) if (typeof r.id === 'string' && r.id) ids.push(r.id);
        const last = rows[rows.length - 1].id;
        if (typeof last !== 'string' || (cursor !== null && last <= cursor)) {
            log.error('org media gc: the org listing did not advance');
            return null;
        }
        cursor = last;
    }
    log.error('org media gc: the org listing did not end');
    return null;
}
