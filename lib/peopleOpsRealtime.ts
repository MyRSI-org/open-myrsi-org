/**
 * People Ops' realtime relay. `hr_update` rides the STAFF channel as `{ kind, id? }` (a case's or an interview's change
 * carries no id at all, lib/db/hrCases.ts caseChanged); DataCoreContext keeps its v15 HR refetch and relays the change to
 * the open People Ops pages as `app:realtime:people-ops-update`, which re-read their own slice through the gated reads.
 * The detail is rebuilt from `kind` and `id` alone, and only when they have the shape of a kind this module names and a
 * record id: nothing else a forged broadcast carries reaches a page.
 *
 * Plain module (no React), so the server's emitters can name the same kinds.
 */

export const PEOPLE_OPS_UPDATE_EVENT = 'app:realtime:people-ops-update';

export const PEOPLE_OPS_UPDATE_KINDS = ['case', 'vacancy', 'interview', 'pipeline', 'onboarding'] as const;
export type PeopleOpsUpdateKind = typeof PEOPLE_OPS_UPDATE_KINDS[number];

export interface PeopleOpsUpdateDetail {
    kind?: PeopleOpsUpdateKind;
    /** A record's uuid (lower case) or positive integer id. Only beside a kind. */
    id?: number | string;
}

/** Who hears the relay: the readers of the casework (the HR ladder) and of ban appeals (api/query.ts people_casework). */
export const PEOPLE_OPS_RELAY_PERMS = ['hr:recruiter', 'admin:user:ban'] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isKind = (v: unknown): v is PeopleOpsUpdateKind => typeof v === 'string' && (PEOPLE_OPS_UPDATE_KINDS as readonly string[]).includes(v);

/** The relay's detail, rebuilt from a broadcast payload: `{ kind, id }` when they have the right shapes, else less. */
export function peopleOpsUpdateDetail(payload: unknown): PeopleOpsUpdateDetail {
    if (!payload || typeof payload !== 'object') return {};
    const p = payload as { kind?: unknown; id?: unknown };
    if (!isKind(p.kind)) return {};
    const id = p.id;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return { kind: p.kind, id };
    if (typeof id === 'string' && UUID_RE.test(id)) return { kind: p.kind, id: id.toLowerCase() };
    return { kind: p.kind };
}

/**
 * The ONE cooldown key every People Ops relay shares (never one per kind: a flood that rotates kinds would claim a budget
 * per kind). What the burst suppresses coalesces into one trailing relay with NO kind and NO id: the open page re-reads
 * what it shows, so nothing is lost and no forged id rides the coalesced call.
 */
export const PEOPLE_OPS_RELAY_KEY = 'relay:people-ops';
export const PEOPLE_OPS_COALESCED: PeopleOpsUpdateDetail = Object.freeze({});
