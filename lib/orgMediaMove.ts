// The move of Academy course covers and Quartermaster catalog pictures uploaded BEFORE v16.0.1 from the public bucket
// (org-public-media) to the private one (org-media), each row pointed at the object's KEY, which the app signs on read. The app
// reads both forms. It runs as the FIRST phase of the weekly media clean-up (`runOrgMediaGc`, lib/orgMediaGc.ts, under the one
// 'org_media_gc' lease), so the clean-up can never run during a move: nobody pauses anything.
//
// RULES (unchanged from the script this replaced):
//   * A row moves only when its address is THIS project's public address of an object under the ROW'S OWN org and the COLUMN'S
//     OWN folder (academy_courses.image_url: academy; quartermaster_catalog.thumbnail_url: quartermaster), one plain name below
//     it. Anything else is left as it is and counted.
//   * Copy into org-media (the SAME key), CHECK the copy is there, then rewrite only the rows whose copy was checked,
//     compare-and-set on the old address (a row changed meanwhile is left).
//   * NOTHING is deleted here. The public original is reclaimed by the clean-up only 7 days after the copy was made
//     (MOVE_HOLD_MS, orgMediaGc.ts), so a bad move can still be undone by pointing the row back.
//   * A re-run is safe: a moved row holds a key and is not read again; a copy already there is checked, not copied again.
//   * A failed read THROWS (the run is failed, never a confident "0 moved"). Counts only are logged: never an address, a
//     key, an org name or an error's own words.

import { supabase } from './supabaseServer.js';
import { ORG_PUBLIC_BUCKET, ORG_PRIVATE_BUCKET } from './storage.js';
import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'lib.orgMediaMove' });

export const MOVE_TARGETS = Object.freeze([
    Object.freeze({ table: 'academy_courses', column: 'image_url', folder: 'academy' }),
    Object.freeze({ table: 'quartermaster_catalog', column: 'thumbnail_url', folder: 'quartermaster' }),
]);
/** The folders whose public originals the clean-up holds while their copy is young (the move's two). */
export const MOVE_FOLDERS: readonly string[] = MOVE_TARGETS.map((t) => t.folder);

/** A page well under PostgREST's 1,000-row cap, keyset-paged by id to a short page. */
const PAGE = 500;
/** Runaway backstop: 2,000 pages of 500 per table. */
const MAX_PAGES = 2000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/;

/** The key a stored public address names, when it may move; else null. */
export function movableKey(value: unknown, at: { origin: string; rowOrg: string; folder: string }): string | null {
    if (typeof value !== 'string' || typeof at.rowOrg !== 'string' || !UUID_RE.test(at.rowOrg)) return null;
    const prefix = `${at.origin}/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/`;
    if (!value.startsWith(prefix)) return null;
    const key = value.slice(prefix.length);
    const parts = key.split('/');
    if (parts.length !== 4 || parts[0] !== 'org' || parts[1] !== at.rowOrg || parts[2] !== at.folder || !NAME_RE.test(parts[3])) return null;
    return key;
}

/** The slice of the Supabase client the move uses (a test injects an in-memory one). */
export interface MediaMoveClient {
    from: (table: string) => any;
    storage: {
        from: (bucket: string) => any;
    };
}

export interface MediaMoveReport {
    apply: boolean;
    moved: number;
    wouldMove: number;
    /** Rows whose copy was already in org-media (checked, not copied again). */
    alreadyCopied: number;
    /** Rows whose picture is in neither bucket (left as they are). */
    missing: number;
    /** Rows whose address is not this org's own upload of the column's folder (left as they are). */
    notOurs: number;
    /** Rows that should have moved and did not (a failed copy, check or write, or a row changed since it was read). */
    left: number;
}

async function objectThere(client: MediaMoveClient, bucket: string, key: string): Promise<boolean> {
    const { data, error } = await client.storage.from(bucket).exists(key);
    return !error && data === true;
}

/**
 * The move, once over every org (or `org`). `apply: false` only previews: reads, checks, counts, copies nothing, writes nothing.
 * THROWS when a row read fails (the caller fails the run). Never deletes.
 */
export async function moveAcademyQmMedia(o: { apply: boolean; org?: string | null; client?: MediaMoveClient; origin?: string }): Promise<MediaMoveReport> {
    const client = o.client ?? (supabase as unknown as MediaMoveClient);
    const origin = (o.origin ?? String(process.env.SUPABASE_URL ?? '')).trim().replace(/\/+$/, '');
    const apply = o.apply;
    const report: MediaMoveReport = { apply, moved: 0, wouldMove: 0, alreadyCopied: 0, missing: 0, notOurs: 0, left: 0 };
    if (!origin) throw new Error('the media move has no project address');
    for (const { table, column, folder } of MOVE_TARGETS) {
        // Keyset pages by id: a rewritten row leaves the address filter, which an offset page would skip past.
        let after: string | number | null = null;
        for (let page = 0; ; page++) {
            if (page >= MAX_PAGES) throw new Error('the media move listing did not end');
            let q = client.from(table).select(`id, organization_id, ${column}`).like(column, `%/storage/v1/object/public/${ORG_PUBLIC_BUCKET}/%`);
            if (o.org) q = q.eq('organization_id', o.org);
            if (after !== null) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
            if (error) { log.error('media move: a row read failed', { err: error }); throw new Error('the media move could not read its rows'); }
            const rows = (data ?? []) as Array<Record<string, unknown> & { id: string | number }>;
            // Ends on an empty page, never a short one: a server row cap below PAGE would otherwise end the move early.
            if (rows.length === 0) break;
            for (const row of rows) {
                const orgId = String(row.organization_id ?? '');
                const key = movableKey(row[column], { origin, rowOrg: orgId, folder });
                if (!key) { report.notOurs += 1; continue; }
                const copied = await objectThere(client, ORG_PRIVATE_BUCKET, key);
                if (!copied && !(await objectThere(client, ORG_PUBLIC_BUCKET, key))) { report.missing += 1; continue; }
                if (!apply) { report.wouldMove += 1; continue; }
                if (copied) report.alreadyCopied += 1;
                else {
                    const { error: copyError } = await client.storage.from(ORG_PUBLIC_BUCKET).copy(key, key, { destinationBucket: ORG_PRIVATE_BUCKET });
                    if (copyError) { report.left += 1; continue; }
                }
                // The check: a row is rewritten only when its copy is there to read.
                if (!(await objectThere(client, ORG_PRIVATE_BUCKET, key))) { report.left += 1; continue; }
                const { data: written, error: writeError } = await client.from(table).update({ [column]: key })
                    .eq('id', row.id).eq('organization_id', orgId).eq(column, row[column]).select('id');
                if (writeError || !Array.isArray(written) || written.length !== 1) { report.left += 1; continue; }
                report.moved += 1;
            }
            after = rows[rows.length - 1].id;
        }
    }
    log.info(apply ? 'media move done' : 'media move DRY-RUN preview', {
        moved: report.moved, wouldMove: report.wouldMove, alreadyCopied: report.alreadyCopied,
        missing: report.missing, left: report.left, notOurs: report.notOurs,
    });
    return report;
}
