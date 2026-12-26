/**
 * Government's realtime relay. `government_update` rides the STAFF channel id-only; DataCoreContext refetches the
 * `government` bundle as before and relays the change to the open Government page as `app:realtime:government-update`,
 * which re-reads only its own slice. The payload's `kind` and `id` (the server slice adds them) are carried only when
 * they have the shape of a kind this module names and a record id: rebuilt from those two fields, never the payload
 * itself, so nothing else a forged broadcast carries reaches a page. No kind: the page re-reads what it shows.
 *
 * Plain module (no React), so the server's emitters can name the same kinds.
 */

export const GOVERNMENT_UPDATE_EVENT = 'app:realtime:government-update';

// `case` and `judgment` (its uuid, on entry, appeal and every action answered; no id when its case's hearing was closed). The
// event, the STAFF channel and the parity are unchanged.
export const GOVERNMENT_UPDATE_KINDS = ['structure', 'election', 'bill', 'motion', 'order', 'case', 'judgment'] as const;
export type GovernmentUpdateKind = typeof GOVERNMENT_UPDATE_KINDS[number];

export interface GovernmentUpdateDetail {
    kind?: GovernmentUpdateKind;
    /** An election, bill, motion or office id (a positive integer), or an order's, case's or judgment's uuid. Only beside a kind. */
    id?: number | string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isKind = (v: unknown): v is GovernmentUpdateKind => typeof v === 'string' && (GOVERNMENT_UPDATE_KINDS as readonly string[]).includes(v);

/** The relay's detail, rebuilt from a broadcast payload: `{ kind, id }` when they have the right shapes, else less. */
export function governmentUpdateDetail(payload: unknown): GovernmentUpdateDetail {
    if (!payload || typeof payload !== 'object') return {};
    const p = payload as { kind?: unknown; id?: unknown };
    if (!isKind(p.kind)) return {};
    const id = p.id;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return { kind: p.kind, id };
    if (typeof id === 'string' && UUID_RE.test(id)) return { kind: p.kind, id: id.toLowerCase() };
    return { kind: p.kind };
}

/**
 * The ONE cooldown key every Government relay shares (never one per kind: a flood that rotates kinds would claim a budget
 * per kind and multiply the ceiling, the rule DataCoreContext's own patch tier keeps). What the burst suppresses coalesces
 * into one trailing relay with NO kind and NO id (`GOVERNMENT_COALESCED`): the open page re-reads what it shows, so
 * nothing is lost and no forged id rides the coalesced call.
 */
export const GOVERNMENT_RELAY_KEY = 'relay:government';
export const GOVERNMENT_COALESCED: GovernmentUpdateDetail = Object.freeze({});
