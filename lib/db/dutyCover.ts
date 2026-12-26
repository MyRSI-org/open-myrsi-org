/**
 * The cover read (`duty_cover`) and the header's watch line (the board's `myWatch`).
 *
 * The cover is DERIVED from slots, claims and live shifts; nothing is stored about who turned up. A slot is a gap when
 * it has no holder who may cover it (none, a deleted member, a member on the Client ROLE ID), or when it is running and
 * its holder has no live shift ("Nobody yet", takeable 15 minutes in). Gaps are counted only on a complete read (the
 * slots' meta is built by listMetaOf on the same org-scoped query, whose filter runs entirely in SQL); a failed or
 * incomplete read says so (`unavailable`, `gaps: null`), never "no gaps". No figure per member, ever.
 *
 * The gate (user:toggle_duty OR the keeper's request:dispatch) is the subset handler's, as the board's is; a Client is
 * refused above it by the Client ROLE ID (SUBSET_DENIED_TO_CLIENTS).
 */

import { supabase, handleSupabaseError } from './common.js';
import { readDutySettings } from './duty.js';
import { WATCH_COLS, liveShiftHolders, readHolders, type WatchRow, type HolderFacts } from './dutyWatches.js';
import { log as baseLog } from '../log.js';
import { listMetaOf } from '../listMeta.js';
import { permissionSatisfied } from '../permissionImplications.js';
import {
    weekGrid, clampCoverWeek, coverWeekOfDay, isKnownZone, watchEnded, watchRunning, watchTakeAt,
} from '../dutyWatch.js';
import { dutyModeOf } from '../duty.js';
import { pgCodeOf } from './search/text.js';
import type { DutyCover, DutyCoverSlot, DutyMode, DutyMyWatch, DutyWatchHandover } from '../../types.js';

const log = baseLog.child({ module: 'db.dutyCover' });

/** One week's slots, read in one org-scoped window (a legal week holds at most 200; past this the read is incomplete). */
export const COVER_READ_CAP = 400;
/** The header's watch: the viewer's running or next held slot within this. */
const MY_WATCH_AHEAD_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Who may read the cover (and the header's watch line): a member on duty's baseline, or the rota's keeper. */
export function mayReadCover(permissions: readonly string[] | null | undefined): boolean {
    const perms = permissions ?? [];
    return permissionSatisfied(perms, 'user:toggle_duty') || permissionSatisfied(perms, 'request:dispatch');
}

/** The zone the cover is drawn in: the one asked for, else the viewer's own, else UTC. Always one Intl knows. */
function zoneOf(asked: unknown, own: unknown): string {
    if (isKnownZone(asked)) return asked;
    if (isKnownZone(own)) return own;
    return 'UTC';
}

/** Is this slot a gap now, and from when may it be taken (null: not offered). */
function coverState(slot: WatchRow, facts: HolderFacts | undefined, live: ReadonlySet<number>, viewerId: number, now: number): Pick<DutyCoverSlot, 'gap' | 'takeAt'> {
    const s = { startsAt: slot.starts_at, endsAt: slot.ends_at };
    const ended = watchEnded(s, now);
    const holderId = slot.holder_id;
    if (holderId === null) return { gap: true, takeAt: ended ? null : new Date(now).toISOString() };
    const eligible = facts?.eligible === true;
    const running = watchRunning(s, now);
    const noShow = running && !live.has(holderId);
    const gap = !eligible || noShow;
    if (ended || holderId === viewerId) return { gap, takeAt: null };
    // A held slot is offered only while its holder is not on duty, from 15 minutes in (the claim re-checks both).
    if (live.has(holderId)) return { gap, takeAt: null };
    const at = watchTakeAt(s);
    return { gap, takeAt: at === null ? null : new Date(at).toISOString() };
}

export interface CoverViewer {
    id: number;
    permissions?: readonly string[] | null;
    timezone?: string | null;
}

/**
 * `duty_cover`: one week (`week` an offset, or a day 'YYYY-MM-DD' naming the week holding it, clamped to four back and
 * four ahead) in the viewer's zone. Below Watches: `{ mode }` and nothing else. The Client role id is the caller's
 * (stripContextFor); when it cannot be placed the read is Unavailable, never a guess about who may cover.
 */
export async function getDutyCover(
    organizationId: string,
    viewer: CoverViewer,
    opts: { week?: unknown; timeZone?: unknown; clientRoleId?: number | null; now?: number } = {},
): Promise<DutyCover> {
    if (!organizationId) throw new Error('getDutyCover: organizationId is required');
    let mode: Awaited<ReturnType<typeof readDutySettings>>['mode'];
    try {
        mode = (await readDutySettings(organizationId)).mode;
    } catch (err) {
        log.warn('duty cover: the mode could not be read', { organizationId, err });
        return { mode: 'watches', unavailable: true };
    }
    if (mode !== 'watches') return { mode };
    try {
        const clientRoleId = opts.clientRoleId;
        if (typeof clientRoleId !== 'number') return { mode, unavailable: true };
        const now = opts.now ?? Date.now();
        const timeZone = zoneOf(opts.timeZone, viewer.timezone);
        const week = typeof opts.week === 'string' && DAY_RE.test(opts.week)
            ? (coverWeekOfDay(opts.week, timeZone, now) ?? 0)
            : clampCoverWeek(opts.week);
        const grid = weekGrid(now, timeZone, week);
        if (!grid) return { mode, unavailable: true };

        const { data, error } = await supabase.from('duty_watches')
            .select(WATCH_COLS)
            .eq('organization_id', organizationId)
            .gte('starts_at', new Date(grid.startsAt).toISOString())
            .lt('starts_at', new Date(grid.endsAt).toISOString())
            .order('starts_at', { ascending: true })
            .order('id', { ascending: true })
            .limit(COVER_READ_CAP);
        handleSupabaseError({ error, message: 'Failed to read the cover' });
        const rows = (data ?? []) as WatchRow[];
        const meta = listMetaOf(rows, COVER_READ_CAP, (r) => r.starts_at);

        const holderIds = rows.map((r) => r.holder_id).filter((h): h is number => h !== null);
        const [facts, live] = await Promise.all([
            readHolders(organizationId, holderIds, clientRoleId),
            liveShiftHolders(organizationId, holderIds, now),
        ]);
        const slots: DutyCoverSlot[] = rows.map((r) => {
            const f = r.holder_id === null ? undefined : facts.get(r.holder_id);
            return {
                id: r.id,
                capability: r.capability,
                startsAt: r.starts_at,
                endsAt: r.ends_at,
                holder: f ? f.holder : null,
                mine: r.holder_id !== null && r.holder_id === viewer.id,
                ...coverState(r, f, live, viewer.id, now),
            };
        });
        const gaps = meta.saturated ? null : slots.filter((s) => s.gap && !watchEnded(s, now)).length;
        return {
            mode, timeZone, week,
            startsAt: new Date(grid.startsAt).toISOString(),
            endsAt: new Date(grid.endsAt).toISOString(),
            slots, meta, gaps,
        };
    } catch (err) {
        log.warn('duty cover failed', { organizationId, err });
        return { mode, unavailable: true };
    }
}

/**
 * The board's `myWatch` (Watches mode; the caller has checked mayReadCover and the Client role): the viewer's running or
 * next held slot within 24 hours, and the holders of the slots on its line (the same capability) that end as it starts
 * and start as it ends, the handover: derived, nothing stored, nothing sent. Undefined when they hold none. Throws on a
 * failed read (the board says `myWatchUnknown`).
 */
export async function readMyWatch(organizationId: string, viewerId: number, clientRoleId: number, now: number = Date.now()): Promise<DutyMyWatch | undefined> {
    if (!organizationId) throw new Error('readMyWatch: organizationId is required');
    const nowIso = new Date(now).toISOString();
    const { data, error } = await supabase.from('duty_watches')
        .select(WATCH_COLS)
        .eq('organization_id', organizationId)
        .eq('holder_id', viewerId)
        .gt('ends_at', nowIso)
        .lt('starts_at', new Date(now + MY_WATCH_AHEAD_MS).toISOString())
        .order('starts_at', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: 'Failed to read your watch' });
    const mine = ((data ?? []) as WatchRow[])[0];
    if (!mine) return undefined;

    const neighbour = async (column: 'ends_at' | 'starts_at', at: string): Promise<WatchRow | null> => {
        let q = supabase.from('duty_watches')
            .select(WATCH_COLS)
            .eq('organization_id', organizationId)
            .eq(column, at)
            .neq('id', mine.id);
        q = mine.capability === null ? q.is('capability', null) : q.eq('capability', mine.capability);
        const res = await q.order('id', { ascending: true }).limit(1);
        handleSupabaseError({ error: res.error, message: 'Failed to read the handover' });
        return ((res.data ?? []) as WatchRow[])[0] ?? null;
    };
    const [before, after] = await Promise.all([neighbour('ends_at', mine.starts_at), neighbour('starts_at', mine.ends_at)]);
    const ids = [before?.holder_id, after?.holder_id].filter((h): h is number => typeof h === 'number');
    const facts = ids.length > 0 ? await readHolders(organizationId, ids, clientRoleId) : new Map<number, HolderFacts>();
    const handover = (w: WatchRow | null): DutyWatchHandover | null => {
        if (!w) return null;
        const f = w.holder_id === null ? undefined : facts.get(w.holder_id);
        // A holder who may not cover (deleted, a Client) hands over to nobody.
        return { holder: f && f.eligible ? f.holder : null };
    };
    return {
        id: mine.id, capability: mine.capability, startsAt: mine.starts_at, endsAt: mine.ends_at,
        before: handover(before), after: handover(after),
    };
}

// ── The week ──────────────────────────────────────────────────────────────

/** Not a Client, on the holder's row: a member with no role stays (SQL NULL <> x is null). structureMeets.ts notClientFilter's shape. */
const notClientHolder = (clientRoleId: number): string => `role_id.is.null,role_id.neq.${clientRoleId}`;
/** The Org's holder facts, as readHolders reads them (a deleted holder or one on the Client ROLE ID covers nothing). */
const WEEK_HOLDER_FACTS = 'holder:users!duty_watches_holder_fkey(id, role_id, deleted_at)';
/** My unit's reach: the holder, inner, filtered to the tree's live members (the slot goes when its holder is not one). */
const WEEK_TREE_HOLDER = 'holder:users!duty_watches_holder_fkey!inner(id)';
const WEEK_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isMember = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A failed week read: its PostgREST code alone, never the message (it can quote a row or the window). */
export function weekDutyReadFailed(error: unknown, what: string): Error {
    const e = new Error(`could not read ${what}`) as Error & { code?: string };
    const code = pgCodeOf(error);
    if (code) e.code = code;
    return e;
}
/** A week read's rows, or its code alone. */
export function weekDutyRows<T>(res: { data: unknown; error: unknown }, what: string): T[] {
    if (res.error || !Array.isArray(res.data)) throw weekDutyReadFailed(res.error, what);
    return res.data as T[];
}
/** A window end as an exact ISO instant, or a throw (never a filter built from a malformed value). */
export function weekDutyInstant(v: unknown, what: string): string {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
    if (!WEEK_ISO.test(iso)) throw new Error(`the week's ${what} is not an instant`);
    return iso;
}

/**
 * The duty mode for the week, read STRICTLY and code-only: readDutySettings' rule (dutyModeOf on the org's brandingConfig;
 * none reads Availability) on that one settings row. A failed read throws its PostgREST code alone (the kind is `failed`),
 * never a guessed mode and never the settings reader's 42P01 fallback.
 */
export async function readWeekDutyMode(organizationId: string): Promise<DutyMode> {
    if (!organizationId) throw new Error('readWeekDutyMode: organizationId is required');
    // The one field (`->`, its JSON type kept): a value that is no object answers null, which dutyModeOf reads as it read that value.
    const rows = weekDutyRows<{ dutyMode?: unknown }>(await supabase.from('settings').select('key, dutyMode:value->dutyMode')
        .eq('organization_id', organizationId).eq('key', 'brandingConfig').order('key', { ascending: true }).limit(1), 'the duty mode');
    return dutyModeOf(rows[0] ?? null);
}

/** A slot as the week draws it: the cover's columns and its gap, never a claim time or whether its holder turned up. */
export interface WeekWatchRow {
    id: string;
    capability: string | null;
    startsAt: string;
    endsAt: string;
    /** The holder who may cover it (live, not on the Client ROLE ID), null on a gap. */
    holderId: number | null;
    gap: boolean;
    mine: boolean;
}

export interface WeekWatchesAsk {
    scope: 'mine' | 'unit' | 'org';
    from: string;
    to: string;
    cap: number;
    unitIds: readonly number[] | null;
    clientRoleId: number;
}

/**
 * The week's watches: the cover's slots, each in the week its start falls in (getDutyCover's rule), the earliest first, at
 * `cap + 1` (`more` past the cap). Mine: the slots the viewer holds. My unit: the slots a live member of the tree holds (the
 * holder an inner embed filtered to the tree, not deleted, not on the Client ROLE ID: anyone else's slot takes no place). The
 * org: every slot, a gap included. A gap is the cover's: no holder, a deleted one, or one on the Client ROLE ID. Never a
 * claim time, a no-show or a figure per member: WATCH_COLS carries none. The caller has checked mayReadCover and the mode.
 * Strict: its code alone.
 */
export async function readWeekWatches(organizationId: string, viewerId: number, ask: WeekWatchesAsk): Promise<{ rows: WeekWatchRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekWatches: organizationId is required');
    if (!isMember(viewerId)) throw new Error('readWeekWatches: a viewer is required');
    if (!isMember(ask.clientRoleId)) throw new Error('readWeekWatches: the Client role is required');
    const from = weekDutyInstant(ask.from, 'start');
    const to = weekDutyInstant(ask.to, 'end');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    type Row = WatchRow & { holder?: unknown };
    const windowed = (select: string) => supabase.from('duty_watches').select(select)
        .eq('organization_id', organizationId).gte('starts_at', from).lt('starts_at', to).order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(cap + 1);

    let read: Array<{ row: Row; holderId: number | null }>;
    if (ask.scope === 'mine') {
        const rows = weekDutyRows<Row>(await windowed(WATCH_COLS).eq('holder_id', viewerId)
            , 'your watches');
        read = rows.filter((r) => r.holder_id === viewerId).map((row) => ({ row, holderId: viewerId }));
    } else if (ask.scope === 'unit') {
        const tree = (ask.unitIds ?? []).filter(isMember);
        if (tree.length === 0) return { rows: [], more: false };
        const rows = weekDutyRows<Row>(await windowed(`${WATCH_COLS}, ${WEEK_TREE_HOLDER}`)
            .in('holder.unit_id', tree).eq('holder.organization_id', organizationId).is('holder.deleted_at', null)
            .or(notClientHolder(ask.clientRoleId), { referencedTable: 'holder' })
            , 'the unit\'s watches');
        read = rows.filter((r) => isMember(r.holder_id) && r.holder !== null && r.holder !== undefined)
            .map((row) => ({ row, holderId: row.holder_id }));
    } else {
        const rows = weekDutyRows<Row>(await windowed(`${WATCH_COLS}, ${WEEK_HOLDER_FACTS}`)
            , 'the watches');
        read = rows.map((row) => {
            const h = (Array.isArray(row.holder) ? row.holder[0] : row.holder) as { id?: unknown; role_id?: unknown; deleted_at?: unknown } | null | undefined;
            const eligible = isMember(row.holder_id) && !!h && h.id === row.holder_id
                && (h.deleted_at === null || h.deleted_at === undefined) && h.role_id !== ask.clientRoleId;
            return { row, holderId: eligible ? row.holder_id : null };
        });
    }
    const more = read.length > cap;
    return {
        rows: read.slice(0, cap).map(({ row, holderId }) => ({
            id: row.id, capability: row.capability, startsAt: row.starts_at, endsAt: row.ends_at,
            holderId, gap: holderId === null, mine: holderId !== null && holderId === viewerId,
        })),
        more,
    };
}
