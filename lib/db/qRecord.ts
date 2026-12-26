// The Q-Record and the quartermaster's boards.
//
// Kit records are private: a member reads their OWN kit (`qm_mine`) and their own Q-Record; anyone else's record is
// for qm:manage holders only (`qm_record`), and so are the queue, the overdue list and every list that names another
// member's kit. The record is outcomes, never a score: back on time, late, damaged, written off, closed by a wipe,
// held now, overdue now — exact SQL counts (019 qm_record_counts), never ranked. Every block is `ok | unavailable`:
// a read that failed never reads as zero or as an empty list.

import { supabase, handleSupabaseError } from './common.js';
import { toQmIssuance } from './mappers.js';
import { ISSUANCE_SELECT } from './quartermaster.js';
import { listEras, currentEraOf } from './eras.js';
import { clientRoleIdOf } from './structureMeets.js';
import { kitOpsVisible, type KitViewer } from './kitOps.js';
import { readOwnUnitAsks } from './qmUnitAsks.js';
import { OP_MARKING_COLS, isClassifiedOpRow, type OpMarkingRow } from '../operations/classified.js';
import { listMetaOf } from '../listMeta.js';
import { log as baseLog } from '../log.js';
import type {
    QmHeldPlace, QmIssuance, QmMine, QRecord, QRecordCursor, QmRecordCounts, QmRecordEraCounts, LogisticsRead,
    QmQueue, QmQueueRow, QmShelf, QmShelfLine, QmCatalogCategory, QmCondition,
} from '../../types.js';

const log = baseLog.child({ module: 'db.qRecord' });

type IssuanceRow = Parameters<typeof toQmIssuance>[0];
const ok = <T>(data: T): LogisticsRead<T> => ({ state: 'ok', data });
const UNAVAILABLE = { state: 'unavailable' } as const;

async function settle<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<LogisticsRead<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn('a logistics block could not be read', { organizationId, what, err });
        return UNAVAILABLE;
    }
}

const ZERO: QmRecordCounts = { onTime: 0, late: 0, damaged: 0, writtenOff: 0, wiped: 0, holding: 0, overdue: 0 };

/** Each member's counts, lifetime and per era (019 qm_record_counts; at most 200 members a call). Throws on failure. */
export async function recordCounts(
    organizationId: string,
    userIds: readonly number[],
): Promise<Map<number, { lifetime: QmRecordCounts; byEra: QmRecordEraCounts[] }>> {
    if (!organizationId) throw new Error('recordCounts: organizationId is required');
    const out = new Map<number, { lifetime: QmRecordCounts; byEra: QmRecordEraCounts[] }>();
    const ids = [...new Set(userIds)].filter((id) => Number.isSafeInteger(id) && id > 0);
    for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { data, error } = await supabase.rpc('qm_record_counts', { p_org: organizationId, p_user_ids: chunk });
        handleSupabaseError({ error, message: 'Failed to count the Q-Record' });
        for (const id of chunk) out.set(id, { lifetime: { ...ZERO }, byEra: [] });
        for (const r of (data ?? []) as Array<Record<string, number>>) {
            const rec = out.get(Number(r.user_id));
            if (!rec) continue;
            const era: QmRecordEraCounts = {
                era: Number(r.era),
                onTime: Number(r.on_time), late: Number(r.late), damaged: Number(r.damaged),
                writtenOff: Number(r.written_off), wiped: Number(r.wiped), holding: Number(r.holding), overdue: Number(r.overdue),
            };
            rec.byEra.push(era);
            for (const k of Object.keys(ZERO) as Array<keyof QmRecordCounts>) rec.lifetime[k] += era[k];
        }
    }
    return out;
}

/** How far back a member's own closed kit reaches on `qm_mine`. */
export const MINE_CLOSED_DAYS = 90;
/** At most this many rows in each of `qm_mine`'s two reads. */
export const MINE_CAP = 200;

/**
 * `qm_mine` — the caller's OWN kit: what they hold and have asked for, and 90 days of closed kit with the reasons,
 * their counts, and the era they are in. No permission beyond being a member (a Client is refused before this by the
 * Client ROLE ID); only ever the caller's own rows.
 */
export async function readQmMine(organizationId: string, viewerId: number): Promise<QmMine> {
    if (!organizationId) throw new Error('readQmMine: organizationId is required');
    const since = new Date(Date.now() - MINE_CLOSED_DAYS * 86_400_000).toISOString();
    const issuances = settle('own kit', organizationId, async () => {
        const [open, closed] = await Promise.all([
            supabase.from('quartermaster_issuances').select(ISSUANCE_SELECT)
                .eq('organization_id', organizationId).eq('issued_to_user_id', viewerId)
                .in('status', ['requested', 'active'])
                .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MINE_CAP),
            supabase.from('quartermaster_issuances').select(ISSUANCE_SELECT)
                .eq('organization_id', organizationId).eq('issued_to_user_id', viewerId)
                .in('status', ['returned', 'written_off', 'declined', 'wiped'])
                .gte('updated_at', since)
                .order('updated_at', { ascending: false }).order('id', { ascending: false }).limit(MINE_CAP),
        ]);
        handleSupabaseError({ error: open.error, message: 'Failed to load your kit' });
        handleSupabaseError({ error: closed.error, message: 'Failed to load your kit' });
        return [...(open.data ?? []), ...(closed.data ?? [])].map((r) => toQmIssuance(r as unknown as IssuanceRow));
    });
    const counts = settle('own counts', organizationId, async () => {
        const rec = (await recordCounts(organizationId, [viewerId])).get(viewerId);
        return rec ?? { lifetime: { ...ZERO }, byEra: [] };
    });
    const era = settle('current era', organizationId, async () => currentEraOf(await listEras(organizationId)));
    const unitAsks = settle('own unit asks', organizationId, () => readOwnUnitAsks(organizationId, viewerId));
    return { issuances: await issuances, counts: await counts, era: await era, unitAsks: await unitAsks };
}

/** A Q-Record history page (keyset on created_at, id). */
export const RECORD_PAGE = 50;
const CURSOR_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** A cursor as sent (`before` an ISO instant, `beforeId` a row id), or null when it is not one. */
export function landRecordCursor(before: unknown, beforeId: unknown): QRecordCursor | null {
    if (typeof before !== 'string' || !CURSOR_TIME_RE.test(before) || !Number.isFinite(Date.parse(before))) return null;
    const id = typeof beforeId === 'string' ? Number(beforeId) : beforeId;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
    return { before, beforeId: id };
}

/**
 * Each row's place, for the Q-Record's rows alone (its gate is already self or qm:manage; the queue, overdue and a member's own
 * list share ISSUANCE_SELECT and stay without it, so this is a read of its own and never that const). A line with no place says
 * null. A read that failed leaves the key off every row, so a screen can tell "no place" from "could not tell".
 */
async function withPlaces(organizationId: string, rows: QmIssuance[]): Promise<QmIssuance[]> {
    const ids = [...new Set(rows.map((r) => r.inventoryId))];
    if (ids.length === 0) return rows;
    try {
        const { data, error } = await supabase.from('quartermaster_inventory')
            .select('id, location:quartermaster_locations(name, platform_location:platform_locations(path))')
            .eq('organization_id', organizationId).in('id', ids).limit(ids.length);
        handleSupabaseError({ error, message: 'Failed to load the places' });
        type Row = { id: number; location?: { name: string; platform_location?: { path: string | null } | null } | null };
        const places = new Map<number, QmHeldPlace | null>(((data ?? []) as unknown as Row[]).map((r) => [
            Number(r.id),
            r.location ? { name: r.location.name, path: r.location.platform_location?.path ?? null } : null,
        ]));
        return rows.map((r) => (places.has(r.inventoryId) ? { ...r, place: places.get(r.inventoryId) ?? null } : r));
    } catch (err) {
        log.warn('the places on a Q-Record could not be read', { organizationId, err });
        return rows;
    }
}

/**
 * `qm_record?member=` — one member's Q-Record. The caller is the subject or holds qm:manage (the query handler checks
 * first; this reader is handed `mayRead` and repeats it). A missing, foreign, departed or Client subject is null — ONE
 * 404, so "not yours" and "not there" read the same. History pages strictly older than the cursor; `next` is null
 * only when the page was not full (the list is complete).
 */
export async function readQRecord(
    organizationId: string,
    subjectId: number,
    mayRead: boolean,
    cursor: QRecordCursor | null,
): Promise<QRecord | null> {
    if (!organizationId) throw new Error('readQRecord: organizationId is required');
    if (!mayRead || !Number.isSafeInteger(subjectId) || subjectId <= 0) return null;
    const { data: subject, error } = await supabase.from('users')
        .select('id, name, avatar_url, created_at, deleted_at, role_id')
        .eq('id', subjectId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the member' });
    if (!subject || subject.deleted_at) return null;
    if (subject.role_id === await clientRoleIdOf(organizationId)) return null;

    const counts = settle('record counts', organizationId, async () => {
        const rec = (await recordCounts(organizationId, [subjectId])).get(subjectId);
        return rec ?? { lifetime: { ...ZERO }, byEra: [] };
    });
    const holding = settle('kit held', organizationId, async () => {
        const { data, error: e } = await supabase.from('quartermaster_issuances').select(ISSUANCE_SELECT)
            .eq('organization_id', organizationId).eq('issued_to_user_id', subjectId).eq('status', 'active')
            .order('due_back_at', { ascending: true, nullsFirst: false }).order('id', { ascending: true }).limit(MINE_CAP);
        handleSupabaseError({ error: e, message: 'Failed to load the kit held' });
        return withPlaces(organizationId, (data ?? []).map((r) => toQmIssuance(r as unknown as IssuanceRow)));
    });
    const history = settle('record history', organizationId, async () => {
        let q = supabase.from('quartermaster_issuances').select(ISSUANCE_SELECT)
            .eq('organization_id', organizationId).eq('issued_to_user_id', subjectId)
            .in('status', ['returned', 'written_off', 'wiped', 'declined']);
        if (cursor) q = q.or(`created_at.lt.${cursor.before},and(created_at.eq.${cursor.before},id.lt.${cursor.beforeId})`);
        const { data, error: e } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(RECORD_PAGE + 1);
        handleSupabaseError({ error: e, message: 'Failed to load the record history' });
        const rows = (data ?? []).map((r) => toQmIssuance(r as unknown as IssuanceRow));
        const page = rows.slice(0, RECORD_PAGE);
        const last = page[page.length - 1];
        const next: QRecordCursor | null = rows.length > RECORD_PAGE && last ? { before: last.createdAt, beforeId: last.id } : null;
        return { rows: await withPlaces(organizationId, page), next };
    });
    const eras = settle('eras', organizationId, () => listEras(organizationId));
    return {
        subject: { id: Number(subject.id), name: subject.name, avatarUrl: subject.avatar_url ?? null, joinedAt: subject.created_at ?? null },
        counts: await counts,
        holding: await holding,
        history: await history,
        eras: await eras,
    };
}

/** The queue's page. */
export const QUEUE_CAP = 50;

/**
 * `qm_queue` (qm:manage): the kit requests waiting, oldest first, each with the requester's counts, what is on the
 * shelf of that line and the level kept of that item there, and its operation — named only when THIS viewer may see
 * it, else "A restricted operation" (`{ visible: false }`). The figures beside each row are exact or null (a failed
 * read), never a guessed zero.
 */
export async function readQmQueue(
    organizationId: string,
    viewer: KitViewer,
    from = 0,
): Promise<QmQueue> {
    if (!organizationId) throw new Error('readQmQueue: organizationId is required');
    const [rowsRes, countRes] = await Promise.all([
        supabase.from('quartermaster_issuances').select(ISSUANCE_SELECT)
            .eq('organization_id', organizationId).eq('status', 'requested')
            .order('requested_at', { ascending: true }).order('id', { ascending: true })
            .range(Math.max(0, Math.floor(from)), Math.max(0, Math.floor(from)) + QUEUE_CAP - 1),
        supabase.from('quartermaster_issuances').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('status', 'requested'),
    ]);
    handleSupabaseError({ error: rowsRes.error, message: 'Failed to load the kit requests' });
    handleSupabaseError({ error: countRes.error, message: 'Failed to count the kit requests' });
    if (typeof countRes.count !== 'number') throw new Error('readQmQueue: the count could not be read');
    const issuances: QmIssuance[] = (rowsRes.data ?? []).map((r) => toQmIssuance(r as unknown as IssuanceRow));

    const counts = await recordCounts(organizationId, issuances.map((i) => i.issuedToUserId)).catch((err) => {
        log.warn('queue: requester counts unavailable', { organizationId, err });
        return null;
    });
    const invIds = [...new Set(issuances.map((i) => i.inventoryId))];
    const shelf = await shelfFacts(organizationId, invIds).catch((err) => {
        log.warn('queue: shelf figures unavailable', { organizationId, err });
        return null;
    });
    // The op gate per viewer: a refused op is "restricted" and its uuid leaves the row; one the gate or the names read
    // could not decide is "unknown", its uuid withheld all the same (fail closed).
    const undecided = new Set<string>();
    const visible = await kitOpsVisible(organizationId, viewer, issuances, undecided);
    const opNames = new Map<string, { name: string; scheduledStart: string | null; classified: boolean }>();
    let namesRead = true;
    if (visible.size > 0) {
        // With its marking: a classified operation's name is drawn out of a report's picture.
        const { data, error } = await supabase.from('operations').select(`id, name, scheduled_start, status, ${OP_MARKING_COLS}`)
            .eq('organization_id', organizationId).in('id', [...visible]).limit(visible.size);
        if (error) {
            namesRead = false;
            log.warn('queue: operation names unavailable', { organizationId, code: error.code });
        }
        for (const o of (data ?? []) as unknown as Array<OpMarkingRow & { id: string; name: string; scheduled_start: string | null }>) {
            opNames.set(o.id, { name: o.name, scheduledStart: o.scheduled_start ?? null, classified: isClassifiedOpRow(o) });
        }
    }
    const rows: QmQueueRow[] = issuances.map((raw) => {
        const facts = shelf?.get(raw.inventoryId);
        const op = raw.operationId;
        const named = op ? opNames.get(op) : undefined;
        const issuance: QmIssuance = op && !visible.has(op) ? { ...raw, operationId: null, operationWithheld: true } : raw;
        const operation: QmQueueRow['operation'] = !op ? null
            : named ? { visible: true, id: op, name: named.name, scheduledStart: named.scheduledStart, ...(named.classified ? { classified: true as const } : {}) }
                : undecided.has(op) || (visible.has(op) && !namesRead) ? { visible: 'unknown' }
                    : { visible: false };
        return {
            issuance,
            requesterCounts: counts ? (counts.get(raw.issuedToUserId)?.lifetime ?? { ...ZERO }) : null,
            onShelf: facts ? facts.onHand : null,
            ...(facts ? { heldForBuyer: facts.sold } : {}),
            heldAtPlace: facts ? facts.held : null,
            level: facts ? facts.level : null,
            operation,
        };
    });
    return { rows, total: Math.max(countRes.count, rows.length) };
}

/** At most this many kit lines are summed for the queue's held figures (more: the figures are not read). */
const HELD_CAP = 1000;

/**
 * Per inventory line: its own on hand, how much of it is sold and held for a buyer, what is held of its item at its place (every condition, archived lines aside:
 * the sum 019 logistics_short compares with the level, so "below level" is one rule everywhere) and the level kept
 * there. Throws on failure, or when the place's lines are more than HELD_CAP (a sum over a cut list is a guess).
 */
async function shelfFacts(organizationId: string, inventoryIds: readonly number[]): Promise<Map<number, { onHand: number; sold: number; held: number; level: number | null }>> {
    const out = new Map<number, { onHand: number; sold: number; held: number; level: number | null }>();
    if (inventoryIds.length === 0) return out;
    const { data: lines, error } = await supabase.from('v_qm_inventory_with_qty')
        .select('id, location_id, catalog_id, custom_name, quantity_on_hand, quantity_held')
        .eq('organization_id', organizationId).in('id', [...inventoryIds]).limit(inventoryIds.length);
    handleSupabaseError({ error, message: 'Failed to load the shelf' });
    const rows = (lines ?? []) as Array<LineRow & { quantity_held: number | null }>;
    const places = [...new Set(rows.map((r) => r.location_id).filter((x): x is number => x !== null))];
    const levels = await levelsAt(organizationId, places);
    const held = new Map<string, number>();
    if (places.length > 0) {
        const { data: all, error: allErr } = await supabase.from('v_qm_inventory_with_qty')
            .select('id, location_id, catalog_id, custom_name, quantity_on_hand')
            .eq('organization_id', organizationId).in('location_id', places).eq('is_archived', false)
            .order('id', { ascending: true }).limit(HELD_CAP);
        handleSupabaseError({ error: allErr, message: 'Failed to load the shelf' });
        const lines = (all ?? []) as LineRow[];
        if (lines.length >= HELD_CAP) throw new Error('shelfFacts: too many lines at these places to sum');
        for (const l of lines) {
            if (l.location_id === null) continue;
            const k = levelKey(l.location_id, l.catalog_id, l.custom_name);
            held.set(k, (held.get(k) ?? 0) + Number(l.quantity_on_hand ?? 0));
        }
    }
    for (const r of rows) {
        const k = r.location_id === null ? null : levelKey(r.location_id, r.catalog_id, r.custom_name);
        out.set(r.id, { onHand: Number(r.quantity_on_hand ?? 0), sold: Number(r.quantity_held ?? 0), held: k === null ? Number(r.quantity_on_hand ?? 0) : held.get(k) ?? 0, level: k === null ? null : levels.get(k) ?? null });
    }
    return out;
}

type LineRow = { id: number; location_id: number | null; catalog_id: number | null; custom_name: string | null; quantity_on_hand: number | null };
const levelKey = (place: number, catalogId: number | null, customName: string | null): string =>
    catalogId !== null ? `${place}:c:${catalogId}` : `${place}:n:${customName ?? ''}`;

/** The levels set at the given places, keyed place + item. Throws on failure. */
async function levelsAt(organizationId: string, placeIds: readonly number[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (placeIds.length === 0) return out;
    const { data, error } = await supabase.from('quartermaster_levels')
        .select('location_id, catalog_id, custom_name, min_level')
        .eq('organization_id', organizationId).in('location_id', [...placeIds]).limit(1000);
    handleSupabaseError({ error, message: 'Failed to load the levels' });
    for (const l of (data ?? []) as Array<{ location_id: number; catalog_id: number | null; custom_name: string | null; min_level: number }>) {
        out.set(levelKey(l.location_id, l.catalog_id, l.custom_name), Number(l.min_level));
    }
    return out;
}

/** The shelf's cap (one place's lines; PostgREST's ceiling). */
export const SHELF_CAP = 1000;

/**
 * `qm_shelf?place=` (qm:view): one row per kit line at the place — on hand, out, condition, the level kept of that
 * item there, when it was last counted and whether it is a consumable. The place must be this org's (an archived
 * place still reads). null when it is not (the handler answers 404). ListMeta: the filter is all SQL.
 */
export async function readQmShelf(organizationId: string, placeId: number): Promise<QmShelf | null> {
    if (!organizationId) throw new Error('readQmShelf: organizationId is required');
    const { data: place, error: placeErr } = await supabase.from('quartermaster_locations').select('id')
        .eq('id', placeId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: placeErr, message: 'Failed to load the place' });
    if (!place) return null;
    const { data, error } = await supabase.from('v_qm_inventory_with_qty')
        .select('id, catalog_id, custom_name, condition, quantity_on_hand, quantity_on_issue, last_counted_at')
        .eq('organization_id', organizationId).eq('location_id', placeId).eq('is_archived', false)
        .order('id', { ascending: true }).limit(SHELF_CAP);
    handleSupabaseError({ error, message: 'Failed to load the shelf' });
    const raw = (data ?? []) as Array<{ id: number; catalog_id: number | null; custom_name: string | null; condition: string; quantity_on_hand: number | null; quantity_on_issue: number | null; last_counted_at: string | null }>;
    const catIds = [...new Set(raw.map((r) => r.catalog_id).filter((x): x is number => x !== null))];
    const cats = new Map<number, { name: string; category: string; subcategory: string | null }>();
    if (catIds.length) {
        const { data: c, error: ce } = await supabase.from('quartermaster_catalog').select('id, name, category, subcategory')
            .in('id', catIds).or(`organization_id.is.null,organization_id.eq.${organizationId}`).limit(catIds.length);
        handleSupabaseError({ error: ce, message: 'Failed to load the catalogue' });
        for (const r of (c ?? []) as Array<{ id: number; name: string; category: string; subcategory: string | null }>) cats.set(r.id, r);
    }
    const levels = await levelsAt(organizationId, [placeId]);
    // What is held of each item at the place, every condition line summed (logistics_short's rule); unknown when
    // the shelf was cut at its cap.
    const meta = listMetaOf(raw, SHELF_CAP);
    const heldOf = new Map<string, number>();
    for (const r of raw) {
        const k = levelKey(placeId, r.catalog_id, r.custom_name);
        heldOf.set(k, (heldOf.get(k) ?? 0) + Number(r.quantity_on_hand ?? 0));
    }
    const lines: QmShelfLine[] = raw.map((r) => {
        const cat = r.catalog_id !== null ? cats.get(r.catalog_id) : undefined;
        const category = (cat?.category ?? null) as QmCatalogCategory | null;
        return {
            inventoryId: r.id,
            catalogId: r.catalog_id,
            name: cat?.name ?? r.custom_name ?? 'Item',
            category,
            subcategory: cat?.subcategory ?? null,
            condition: (r.condition as QmCondition) || 'pristine',
            onHand: Number(r.quantity_on_hand ?? 0),
            onIssue: Number(r.quantity_on_issue ?? 0),
            lastCountedAt: r.last_counted_at ?? null,
            isConsumable: category === 'consumable',
            heldAtPlace: meta.saturated ? null : heldOf.get(levelKey(placeId, r.catalog_id, r.custom_name)) ?? 0,
            level: levels.get(levelKey(placeId, r.catalog_id, r.custom_name)) ?? null,
        };
    });
    return { placeId, lines, meta };
}

