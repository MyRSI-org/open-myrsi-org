/**
 * The Elections page's pure half: its quick row, how a filter becomes the server's query, who may call an election,
 * and how a page of `gov_elections` lands (only in its own shape: anything else is a failed read, never an empty
 * list). No React.
 */
import type { GovElectionRow } from '../../../../lib/governmentReads';
import type { ListMeta } from '../../../../types';
import { isSeatLive } from '../../../../lib/governmentReadTime';
import type { GovernmentPosition, GovernmentPositionHolder } from '../../../../types';

/**
 * The quick row: the passage's stages, each status in exactly ONE pill (a partition, as every quick row is), filtered by
 * the server in SQL so the page's meta still holds. A count running or stopped (Counting) waits with the counted ones:
 * both are past the polls and before a decision, and each needs an electoral officer next.
 */
export const ELECTION_QUICK = [
    { key: 'all', label: 'All', statuses: null },
    { key: 'nominations', label: 'Nominations', statuses: ['Draft', 'Candidacy'] },
    { key: 'voting', label: 'Voting', statuses: ['Voting'] },
    { key: 'certify', label: 'To certify', statuses: ['Counting', 'Counted'] },
    { key: 'decided', label: 'Decided', statuses: ['Concluded', 'Void', 'Cancelled', 'Runoff'] },
] as const;
export type ElectionQuick = typeof ELECTION_QUICK[number]['key'];

export interface ElectionsFilter {
    quick: ElectionQuick;
    officeId: number | null;
    search: string;
}

export const NO_FILTER: ElectionsFilter = Object.freeze({ quick: 'all', officeId: null, search: '' });

/** The server's own bound on a search (lib/governmentReads.ts GOV_SEARCH_MAX). */
export const ELECTION_SEARCH_MAX = 80;

/** The subset query for a page: `gov_elections&limit=…&before=…&status=…&office=…&q=…`. */
export function electionsQuery(f: ElectionsFilter, limit: number, before: number | null): string {
    const q = new URLSearchParams();
    q.set('limit', String(limit));
    if (before !== null) q.set('before', String(before));
    const statuses = ELECTION_QUICK.find((o) => o.key === f.quick)?.statuses ?? null;
    if (statuses) q.set('status', statuses.join(','));
    if (f.officeId !== null) q.set('office', String(f.officeId));
    const search = f.search.trim();
    if (search) q.set('q', search.slice(0, ELECTION_SEARCH_MAX));
    return `gov_elections&${q.toString()}`;
}

/** Every status but Draft (a draft is not there to challenge), so the server's page is a page of elections the court may hear. */
const CHALLENGEABLE_STATUSES: readonly string[] = ELECTION_QUICK.flatMap((o) => o.statuses ?? []).filter((s) => s !== 'Draft');

/** Refer a case's election picker: the newest `limit` elections past Draft matching `search`, filtered in SQL. */
export function challengeableElectionsQuery(search: string, limit: number): string {
    const q = new URLSearchParams();
    q.set('limit', String(limit));
    q.set('status', CHALLENGEABLE_STATUSES.join(','));
    const s = search.trim();
    if (s) q.set('q', s.slice(0, ELECTION_SEARCH_MAX));
    return `gov_elections&${q.toString()}`;
}

export const isFiltered =(f: ElectionsFilter): boolean => f.quick !== 'all' || f.officeId !== null || f.search.trim() !== '';

/**
 * The Office facet's choices: every office the government bundle lists (any fill method: the writer lets an election fill a
 * title too), and every office a row read so far named that the bundle no longer does (an abolished one), A to Z. The
 * chosen office stays offered while it is set.
 */
export function officeOptionsOf(
    positions: readonly Pick<GovernmentPosition, 'id' | 'name'>[],
    seen: ReadonlyMap<number, { name: string; abolished: boolean }>,
): Array<{ value: number; label: string }> {
    const out = new Map<number, string>();
    for (const p of positions) out.set(p.id, p.name);
    for (const [id, o] of seen) if (!out.has(id)) out.set(id, o.abolished ? `${o.name} (abolished)` : o.name);
    return [...out].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label) || a.value - b.value);
}

export interface ElectionsPage {
    rows: GovElectionRow[];
    meta: ListMeta;
    next: number | null;
}

/** A page of `gov_elections`, landed only in its shape. */
export function landElectionsPage(raw: unknown): ElectionsPage | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { govElections?: unknown; govElectionsMeta?: unknown; govElectionsNext?: unknown };
    if (!Array.isArray(r.govElections)) return null;
    const meta = r.govElectionsMeta as Partial<ListMeta> | undefined;
    if (!meta || typeof meta.cap !== 'number' || typeof meta.returned !== 'number' || typeof meta.saturated !== 'boolean') return null;
    const next = r.govElectionsNext;
    if (next !== null && !(typeof next === 'number' && Number.isSafeInteger(next) && next > 0)) return null;
    const rows = r.govElections.filter((e): e is GovElectionRow => !!e && typeof e === 'object'
        && typeof (e as GovElectionRow).id === 'number' && typeof (e as GovElectionRow).title === 'string' && typeof (e as GovElectionRow).status === 'string');
    if (rows.length !== r.govElections.length) return null;
    return { rows, meta: meta as ListMeta, next: next as number | null };
}

/**
 * Who may call an election: an electoral officer, or a member in a LIVE seat of an office that can call one. Read from
 * the government bundle's offices and seats, never from `user.role`. The server decides again.
 */
export function mayCallElection(
    meId: number | null | undefined,
    isOfficer: boolean,
    positions: readonly Pick<GovernmentPosition, 'id' | 'canCallElections'>[],
    holders: readonly Pick<GovernmentPositionHolder, 'userId' | 'positionId' | 'endedAt' | 'termEndsAt'>[],
    nowMs: number,
): boolean {
    if (isOfficer) return true;
    if (meId == null) return false;
    const calling = new Set(positions.filter((p) => p.canCallElections === true).map((p) => p.id));
    return holders.some((h) => h.userId === meId && calling.has(h.positionId) && isSeatLive(h, nowMs));
}

/** A decided row's outcome, in words: who won, by name, where the count elected someone (a void's reason is the record's). */
export function outcomeLine(row: Pick<GovElectionRow, 'status' | 'countOutcome' | 'winners'>): string | null {
    const names = (row.winners ?? []).map((p) => (p && p.name ? p.name : 'a former member'));
    const named = names.length === 0 ? null : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    if (row.status === 'Counted') return named ? `${named} won the count. Waiting to be certified.` : 'Counted. Waiting to be certified.';
    if (row.status === 'Concluded' && row.countOutcome === 'elected' && named) return `Elected: ${named}`;
    if (row.status === 'Void' && row.countOutcome === 'elected') return 'Voided';
    if (!row.countOutcome) return row.status === 'Concluded' && named ? `Elected: ${named}` : null;
    return OUTCOME_WORDS[row.countOutcome] ?? null;
}

/** What a decided row says about its outcome, in words (a void's reason is the record's). */
export const OUTCOME_WORDS: Readonly<Record<string, string>> = {
    elected: 'Elected',
    runoff: 'Went to a runoff',
    no_quorum: 'Below quorum',
    no_votes: 'No valid votes',
    inconclusive: 'No clear winner',
    tie: 'A tie',
};

/** Each elected office's empty seats (live seats only), by office id. */
export function vacantSeatsOf(
    positions: readonly Pick<GovernmentPosition, 'id' | 'fillMethod' | 'maxHolders'>[],
    holders: readonly Pick<GovernmentPositionHolder, 'positionId' | 'endedAt' | 'termEndsAt'>[],
    nowMs: number,
): Map<number, number> {
    const out = new Map<number, number>();
    for (const p of positions) {
        if (p.fillMethod !== 'Elected') continue;
        const live = holders.filter((h) => h.positionId === p.id && isSeatLive(h, nowMs)).length;
        const empty = p.maxHolders - live;
        if (empty > 0) out.set(p.id, empty);
    }
    return out;
}
