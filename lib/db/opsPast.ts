// The Operations centre's Past: every Concluded operation the viewer reads, the newest close first, a page at a time,
// beyond the list's newest 100 (OPS_CLOSED_LIST_CAP). Read only when the viewer asks for an older page
// (`operations_past`, api/query.ts.
//
// The rows ARE the list's: a window is read with OPS_LIST_SELECT and projected by readListedOperations (projectListedRows,
// lib/db/ops.ts), so clearance, markers, the ally's mirror and the guests are the list's own rules, never a copy. A row the
// projection withholds (or sends as the PIN stub, which the lanes never show once closed) is left out and nothing counts
// it (readReadableOnly): the page fills past it, `next` is set only when a further readable operation exists, and the
// cursor only ever names an operation the viewer was shown. Its keys are read again from the database, never carried in
// the cursor, so it says nothing of when anything closed. The rows sent are filled as one batch of their own (the page and
// the next operation the viewer reads), never beside a withheld operation's window-mates.
import { supabase, handleSupabaseError } from './common.js';
import { OperationStatus, type HydratedOperation, type User } from '../../types.js';
import { OPS_LIST_SELECT, projectListedRows } from './ops.js';
import { isOperationStub } from '../operations/projection.js';
import { DEBRIEF_LOCK_DAYS } from '../operations/phase.js';
import { readReadableOnly } from './readableOnly.js';
import { chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { instantMicros } from '../instant.js';
import { quoteFilterValue } from '../pgrest.js';

/** A page's size: 25 unless asked, never more than 250 (the client asks for what it holds plus a page on its first read). */
export const OPS_PAST_PAGE = Object.freeze({ default: 25, most: 250 });
/**
 * Keys each round reads, whatever the page asks (at least the page and one), four rounds before "Could not tell": the
 * bound is met when fewer than the page and one operations the viewer reads lie in those four windows, about three in
 * four of them withheld at the largest pages. Each window is projected a part at a time (the page and one first, then
 * twice as many), stopping once the page and its peek are found.
 */
export const OPS_PAST_WINDOW = 200;

/** The one refusal of a cursor: malformed, another org's, or naming an operation this viewer is not shown in Past now. */
export const OPS_PAST_CURSOR_WORDS = 'That place in the list could not be found. Start again from the newest.';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TAG = 'op-past';

/** An operation's place in Past: the closed leg's own order, then its id. */
interface PastKey { id: string; organization_id: string; active_end_time: string | null; created_at: string }
const PAST_KEY_COLS = 'id, organization_id, active_end_time, created_at';
const JOINT_KEY_COLS = `${PAST_KEY_COLS}, ally:operation_allied_orgs!inner(organization_id)`;

export interface PastOperationsPage {
    rows: HydratedOperation[];
    /** An opaque cursor at the last row shown, only when a further readable operation exists. */
    next: string | null;
    /** The scan ran out before it could tell whether more follow: no cursor, "Could not tell if there are more". */
    unsure: boolean;
}

/** The cursor at a row the viewer was shown: the org it was read in and the operation's id, nothing else. */
export function encodePastCursor(organizationId: string, opId: string): string {
    return Buffer.from(JSON.stringify([CURSOR_TAG, organizationId, opId]), 'utf8').toString('base64url');
}

/** The operation a cursor names, when it is ours and well formed; null for anything else (the handler's 400). */
export function decodePastCursor(raw: unknown, organizationId: string): string | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== CURSOR_TAG) return null;
    const [, org, id] = parsed as unknown[];
    if (typeof org !== 'string' || typeof id !== 'string' || !UUID_RE.test(id)) return null;
    if (org.toLowerCase() !== organizationId.toLowerCase()) return null;
    return id.toLowerCase();
}

/** The page size asked for: absent is the default; digits are clamped to 1..250; anything else is refused (null). */
export function pastPageSizeOf(raw: unknown): number | null {
    if (raw === undefined || raw === '') return OPS_PAST_PAGE.default;
    if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw)) return null;
    return Math.min(Math.max(Number(raw), 1), OPS_PAST_PAGE.most);
}

/** A stored instant as a filter value; anything that is not one never reaches a logic tree. */
function instantValue(iso: string): string {
    if (instantMicros(iso) === null) throw new Error('readPastOperations: a stored time is not an instant');
    return quoteFilterValue(iso);
}

/**
 * The operations strictly after `k` in Past's order (end newest first, an operation with no end after every one with one,
 * then created newest first, then id), as one `or` tree.
 */
function afterTree(k: PastKey): string {
    if (!UUID_RE.test(k.id)) throw new Error('readPastOperations: a stored id is not a uuid');
    const id = quoteFilterValue(k.id);
    const c = instantValue(k.created_at);
    if (k.active_end_time === null) {
        return `and(active_end_time.is.null,created_at.lt.${c}),and(active_end_time.is.null,created_at.eq.${c},id.lt.${id})`;
    }
    const e = instantValue(k.active_end_time);
    return `active_end_time.lt.${e},active_end_time.is.null,and(active_end_time.eq.${e},created_at.lt.${c}),and(active_end_time.eq.${e},created_at.eq.${c},id.lt.${id})`;
}

/** Past's order over keys read from more than one leg: the SQL order, as instants (never as text). */
function pastOrder(a: PastKey, b: PastKey): number {
    const ea = instantMicros(a.active_end_time);
    const eb = instantMicros(b.active_end_time);
    if (ea !== eb) {
        if (ea === null) return 1;
        if (eb === null) return -1;
        return eb - ea;
    }
    const ca = instantMicros(a.created_at) ?? 0;
    const cb = instantMicros(b.created_at) ?? 0;
    if (ca !== cb) return cb - ca;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

const keysOf = (data: unknown): PastKey[] => ((data ?? []) as PastKey[]).map((r) => ({
    id: String(r.id).toLowerCase(), organization_id: r.organization_id, active_end_time: r.active_end_time ?? null, created_at: r.created_at,
}));

/**
 * Up to `take` keys in Past's order: the org's own Concluded operations, and the Concluded joint operations another org
 * hosts that this org is an ACCEPTED ally on. The joint leg is narrowed in SQL to debriefs still open, as debriefLock reads
 * them (a lock stamped ahead; no stamp and an end within the default window: readClosedMoneyOps' two reads): an ally keeps
 * a closed joint operation only until its debrief locks (allyKeepsClosedOp), and the projection still decides each row.
 * `only` reads one operation's key (the cursor's). Errors throw.
 */
async function readPastKeys(organizationId: string, after: PastKey | null, take: number, only?: string): Promise<PastKey[]> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const unstampedSince = new Date(nowMs - DEBRIEF_LOCK_DAYS.default * 24 * 60 * 60 * 1000).toISOString();
    // Both legs select through one builder, so the three queries share a type (opSearch's hostQuery).
    const legQuery = (joint: boolean) => {
        const cols: string = joint ? JOINT_KEY_COLS : PAST_KEY_COLS;
        let q = supabase.from('operations').select(cols).eq('status', OperationStatus.Concluded);
        q = joint
            ? q.eq('ally.organization_id', organizationId).eq('ally.accepted', true).neq('organization_id', organizationId)
            : q.eq('organization_id', organizationId);
        if (only !== undefined) q = q.eq('id', only);
        if (after) q = q.or(afterTree(after));
        return q;
    };
    type Q = ReturnType<typeof legQuery>;
    const ordered = (q: Q) => q
        .order('active_end_time', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(take);
    const [own, ahead, unstamped] = await Promise.all([
        ordered(legQuery(false)),
        ordered(legQuery(true).gt('debrief_locks_at', nowIso)),
        ordered(legQuery(true).is('debrief_locks_at', null).gt('active_end_time', unstampedSince)),
    ]);
    for (const r of [own, ahead, unstamped]) handleSupabaseError({ error: r.error, message: 'Failed to read past operations' });
    const seen = new Set<string>();
    return [...keysOf(own.data), ...keysOf(ahead.data), ...keysOf(unstamped.data)]
        .filter((k) => (seen.has(k.id) ? false : (seen.add(k.id), true)))
        .sort(pastOrder)
        .slice(0, take);
}

/** A row of Past as this viewer is shown it, with its key (the second fill reads the same operations again). */
interface PastEntry { withheld: false; op: HydratedOperation; key: PastKey }

/**
 * These operations as the list sends them to this viewer, aligned with the keys and projected as ONE batch: read with
 * OPS_LIST_SELECT (still Concluded), at most IN_LIST_CHUNK ids a statement, and projected by the list's own path. Null
 * where the viewer is not shown the operation in Past: withheld by the projection, the PIN stub, or gone from Concluded
 * since its key was read.
 */
async function projectPastWindow(user: User, organizationId: string, keys: readonly PastKey[]): Promise<Array<PastEntry | null>> {
    if (keys.length === 0) return [];
    const ownIds = keys.filter((k) => k.organization_id === organizationId).map((k) => k.id);
    const jointIds = keys.filter((k) => k.organization_id !== organizationId).map((k) => k.id);
    // A batch is at most a window's keys (OPS_PAST_WINDOW, or the largest page and one: under the 1,000-row ceiling); each
    // statement is bounded by its chunk of ids.
    const reads = [
        ...chunksOf(ownIds, IN_LIST_CHUNK).map((ids) => supabase.from('operations').select(OPS_LIST_SELECT)
            .eq('organization_id', organizationId).eq('status', OperationStatus.Concluded).in('id', ids)
            .order('id', { ascending: false }).limit(ids.length)),
        ...chunksOf(jointIds, IN_LIST_CHUNK).map((ids) => supabase.from('operations').select(OPS_LIST_SELECT)
            .neq('organization_id', organizationId).eq('status', OperationStatus.Concluded).in('id', ids)
            .order('id', { ascending: false }).limit(ids.length)),
    ];
    const answers = await Promise.all(reads);
    const rows: unknown[] = [];
    for (const r of answers) {
        handleSupabaseError({ error: r.error, message: 'Failed to read past operations' });
        rows.push(...((r.data ?? []) as unknown[]));
    }
    const shown = await projectListedRows(user, rows);
    return keys.map((k) => {
        const op = shown.get(k.id);
        if (!op || isOperationStub(op) || op.status !== OperationStatus.Concluded) return null;
        return { withheld: false as const, op, key: k };
    });
}

const sameIds = (a: readonly PastKey[], b: readonly PastKey[]): boolean => a.length === b.length && a.every((k, i) => k.id === b[i].id);

/**
 * One page of Past for this viewer (`after` an opaque cursor this read made, or null for the newest). `refused` when the
 * cursor is not one: malformed, another org's, or naming an operation the viewer is not shown in Past now (the handler's
 * one 400, in words). Org-scoped and fail closed; a failed read throws.
 */
export async function readPastOperations(user: User, opts: { limit: number; after: string | null }): Promise<PastOperationsPage | { refused: true }> {
    const organizationId = user?.organizationId;
    if (!organizationId) throw new Error('readPastOperations: organizationId is required');
    const limit = Math.min(Math.max(Math.floor(opts.limit), 1), OPS_PAST_PAGE.most);
    let after: PastKey | null = null;
    if (opts.after !== null) {
        const id = decodePastCursor(opts.after, organizationId);
        if (id === null) return { refused: true };
        // The cursor's place is the operation's own keys, read now, and only when the viewer is shown it in Past now.
        const keys = await readPastKeys(organizationId, null, 1, id);
        const anchor = keys[0];
        if (!anchor || (await projectPastWindow(user, organizationId, [anchor]))[0] === null) return { refused: true };
        after = anchor;
    }
    // Which operations the viewer is shown is decided a part of a window at a time (each operation's own facts); every batch
    // projected is kept so the common page (one part, the page and its peek, all shown) is not filled twice.
    const batches: Array<{ keys: PastKey[]; shown: Array<PastEntry | null> }> = [];
    const page = await readReadableOnly<PastKey, PastEntry, PastKey>({
        limit,
        after,
        window: OPS_PAST_WINDOW,
        slice: limit + 1,
        read: (from, take) => readPastKeys(organizationId, from, take),
        project: async (keys) => {
            const shown = await projectPastWindow(user, organizationId, keys);
            batches.push({ keys, shown });
            return shown;
        },
        cursorOf: (k) => k,
    });
    // What a row carries beside its own facts (its texts' links, its seats, a series' drafts) is read for a batch, and a
    // batch's ceilings can reach across its rows: the rows sent are filled as ONE batch of exactly the page and its peek,
    // the same operations whether or not withheld ones lay between them, so nothing sent depends on those.
    const batch = [...page.rows.map((e) => e.key), ...(page.peek ? [page.peek] : [])];
    let filled: Array<PastEntry | null>;
    if (batches.length === 1 && sameIds(batches[0].keys, batch)) filled = batches[0].shown;
    else {
        filled = await projectPastWindow(user, organizationId, batch);
        // Shown a moment ago, not now (reclassified, reopened): a failed read, never a page short of what it claims.
        if (filled.some((e) => e === null)) throw new Error('readPastOperations: the operations changed while they were read');
    }
    return {
        rows: filled.slice(0, page.rows.length).map((e) => (e as PastEntry).op),
        next: page.next ? encodePastCursor(organizationId, page.next.id) : null,
        unsure: page.unsure,
    };
}
