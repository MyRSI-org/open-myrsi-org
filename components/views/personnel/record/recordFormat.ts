import type { CSSProperties } from 'react';
import type { OperationStatus, PersonnelRecord, RecordEvent, RecordHistorySection, RecordOwner, ServiceRequestStatus } from '../../../../types';
import type { HistoryMoreMap } from './useHistoryPages';
import type { RecordEventField, RecordEventSystemActor } from '../../../../lib/memberProfile';
import type { TimelineTone } from '../../../shared/ui/surface/Timeline';

/**
 * The member file's words and the history stream's rows. Pure: no React, no context, so the
 * components and the tests read one table.
 */

/**
 * Who owns a section: the modules the server names (`RecordOwner`), plus HR, which owns the
 * conduct record and clearance (the conduct file and a clearance are HR's). HR is the file's word
 * only, never a server field.
 */
export type SectionOwner = RecordOwner | 'hr' | 'finances' | 'quartermaster' | 'fleet' | 'government';

/** The owner microlabel under every section and band cell: one word, the module's. */
export const OWNER_LABEL: Readonly<Record<SectionOwner, string>> = Object.freeze({
    personnel: 'Personnel',
    people: 'People',
    academy: 'Academy',
    operations: 'Operations',
    clients: 'Clients',
    hr: 'People Ops',
    // Your cases, the court's cases this member is in (their own record alone).
    government: 'Government',
    // The Money section (finances/money/), mounted through extraSections.
    finances: 'Finances',
    // The Q-Record (quartermaster/record/), mounted through extraSections.
    quartermaster: 'Quartermaster',
    // The unit page's "what it flies" (the members' hulls, Fleet's own projection).
    fleet: 'Fleet',
});

/** "14 Jul 2021" in the viewer's timezone; '—' for a missing or unreadable date. */
export function dayMonthYear(iso: string | null | undefined, timeZone?: string | null): string {
    return formatWith(iso, timeZone, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Jul 2021" in the viewer's timezone; '—' for a missing or unreadable date. */
export function monthYear(iso: string | null | undefined, timeZone?: string | null): string {
    return formatWith(iso, timeZone, { month: 'short', year: 'numeric' });
}

function formatWith(iso: string | null | undefined, timeZone: string | null | undefined, opts: Intl.DateTimeFormatOptions): string {
    if (!iso) return '·';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '·';
    try {
        return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: timeZone || undefined }).format(d);
    } catch {
        // An unreadable zone falls back to the browser's own, never to an error on a record.
        return new Intl.DateTimeFormat('en-GB', opts).format(d);
    }
}

/**
 * A request row's word. A completed job is "Completed"; a job still running says where it is;
 * every other end is "Closed". A member's record never says a job of theirs failed, was refused
 * or was aborted (no "missed", no failure tally on a person).
 */
export function requestStatusWord(status: ServiceRequestStatus | string): string {
    switch (status) {
        case 'Success': return 'Completed';
        case 'In-Progress': return 'In progress';
        case 'Accepted': return 'Accepted';
        case 'Triaged': return 'Triaged';
        case 'Submitted': return 'Queued';
        default: return 'Closed';
    }
}

export function operationStatusWord(status: OperationStatus | string): string {
    return status === 'Planning' || status === 'Scheduled' || status === 'Active' || status === 'Concluded' ? status : 'Unknown';
}

const FIELD_WORD: Readonly<Record<RecordEventField, string>> = Object.freeze({
    callsign: 'Callsign',
    intro: 'About line',
    week_note: 'Usual week note',
    name: 'Name',
    avatar: 'Picture',
    job_title: 'Job title',
    tenure_start: 'Tenure start',
    probation: 'Probation',
});

const SYSTEM_ACTOR_WORD: Readonly<Record<RecordEventSystemActor, string>> = Object.freeze({
    discord_roles: 'by Discord roles',
    hr_transfer: 'by a transfer',
    hr_hire: 'on hiring',
});

/** One change line's words: the title, and the "from" detail when there is one. */
export function eventWords(e: RecordEvent): { title: string; detail: string | null } {
    const from = e.fromLabel;
    const to = e.toLabel;
    switch (e.kind) {
        case 'rank':
            return { title: to ? `Rank changed to ${to}` : 'Rank removed', detail: from ? `from ${from}` : null };
        case 'unit':
            return to
                ? { title: `Moved to ${to}`, detail: from ? `from ${from}` : null }
                : { title: from ? `Left ${from}` : 'Left their unit', detail: null };
        case 'position': {
            const seat = e.seat === 'secondary' ? 'Second position' : 'Position';
            return to
                ? { title: `${seat} changed to ${to}`, detail: from ? `from ${from}` : null }
                : { title: from ? `Left ${from}` : `${seat} removed`, detail: null };
        }
        case 'profile': {
            const field = e.field ? FIELD_WORD[e.field] : 'Profile';
            return { title: to === null ? `${field} removed` : `${field} changed`, detail: null };
        }
        case 'commendation':
            // A withdrawn award: its name and who withdrew it (the line's `by`), never its citation or
            // who gave it.
            return { title: from ? `${from} withdrawn` : 'Commendation withdrawn', detail: null };
        case 'certification':
            // A withdrawn certificate, as a withdrawn commendation: its name and who withdrew it (the line's `by`),
            // never a reason.
            return { title: from ? `${from} withdrawn` : 'Certificate withdrawn', detail: null };
        case 'away':
            // The member's own act, its LAST day only (027 stores a UTC day); never a start or a reason. Neither day is a
            // spell removed before its first day: withdrawn, never "back" from an absence that never was.
            if (to) return { title: `Away until ${dayMonthYear(to, 'UTC')}`, detail: from ? `was until ${dayMonthYear(from, 'UTC')}` : null };
            return from
                ? { title: 'Back from away', detail: `was until ${dayMonthYear(from, 'UTC')}` }
                : { title: 'Away withdrawn', detail: null };
        case 'departure':
            // Who recorded it is the line's `by`; the reason is staff-only and never on the line.
            return { title: 'Left the organisation', detail: null };
        default:
            return { title: 'Record changed', detail: null };
    }
}

/** The day the org's change history began. */
export function historySinceLine(since: string, timeZone: string | null | undefined): string {
    return `Rank, unit and position changes are on record from ${dayMonthYear(since, timeZone)}.`;
}

/** The system actor's phrase ("by Discord roles"), or null when a person (or nobody left) made it. */
export function systemActorWords(e: RecordEvent): string | null {
    return e.bySystem ? SYSTEM_ACTOR_WORD[e.bySystem] : null;
}

// ── The history stream (pass [#1e]) ──────────────────────────────────────────────────────────────

export type HistoryKind = 'operations' | 'requests' | 'awards' | 'postings' | 'changes';

export const HISTORY_FILTERS: readonly { key: 'all' | HistoryKind; label: string }[] = Object.freeze([
    { key: 'all', label: 'All' },
    { key: 'operations', label: 'Operations' },
    { key: 'requests', label: 'Requests' },
    { key: 'awards', label: 'Awards' },
    { key: 'postings', label: 'Postings' },
    { key: 'changes', label: 'Changes' },
]);

/** The owner a history row names (every row names its source). */
export const HISTORY_OWNER: Readonly<Record<HistoryKind, RecordOwner>> = Object.freeze({
    operations: 'operations',
    requests: 'clients',
    awards: 'personnel',
    postings: 'people',
    changes: 'personnel',
});

/**
 * Each kind of history row in its own tone, from the kit's palette, on its node and the quiet rule at its edge (the owner,
 * 5 Dec 2026: "Service history needs colour differentials so postings, requests, operations etc. stand apart."). A withdrawn
 * award keeps the risk tone (a removal). The row's icon and words still say what it is, so colour is never the only cue.
 */
export const HISTORY_KIND_TONE: Readonly<Record<HistoryKind, TimelineTone>> = Object.freeze({
    operations: 'accent',
    requests: 'info',
    awards: 'warn',
    postings: 'ok',
    changes: 'neutral',
});

/** An operation or request row carries its record's id, so the row can open what it lists. */
export type HistoryRow =
    | { key: string; kind: 'operations'; id: string; at: string; title: string; detail: string | null; status: string; classified?: true }
    | { key: string; kind: 'requests'; id: string; at: string; title: string; detail: null; status: string }
    | { key: string; kind: 'awards'; at: string; title: string; citation: string | null; by: RecordEvent['by']; owner: RecordOwner }
    | { key: string; kind: 'postings'; at: string; title: string; detail: string | null }
    | { key: string; kind: 'changes'; at: string; event: RecordEvent };

/**
 * A history row's time, as the stream sorts by it. The history's paging horizon (HistoryStream)
 * cuts with this same function, so the cut and the order can never disagree about a row.
 */
export const historyTime = (iso: string): number => {
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? 0 : t;
};

/**
 * Every row the record carries, newest first. A section the server could not read contributes
 * nothing here and says so where it sits (its section, and the stream's own line); a section the
 * viewer may not read is absent from the payload and contributes nothing either.
 */
export function buildHistory(record: PersonnelRecord): HistoryRow[] {
    const rows: HistoryRow[] = [];
    if (record.operations?.state === 'ok') {
        for (const op of record.operations.data) {
            rows.push({ key: `op-${op.id}`, kind: 'operations', id: op.id, at: op.at, title: op.name, detail: op.role, status: operationStatusWord(op.status), ...(op.classified ? { classified: true as const } : {}) });
        }
    }
    if (record.requests.state === 'ok' && record.requests.data) {
        for (const r of record.requests.data) {
            rows.push({ key: `req-${r.id}`, kind: 'requests', id: r.id, at: r.at, title: r.serviceType, detail: null, status: requestStatusWord(r.status) });
        }
    }
    for (const c of record.certifications) {
        rows.push({ key: `cert-${c.id}-${c.awardedAt}`, kind: 'awards', at: c.awardedAt, title: `Certified: ${c.name}`, citation: null, by: c.awardedBy, owner: 'academy' });
    }
    for (const c of record.commendations) {
        rows.push({ key: `comm-${c.id}-${c.awardedAt}`, kind: 'awards', at: c.awardedAt, title: `Commended: ${c.name}`, citation: c.citation, by: c.awardedBy, owner: 'personnel' });
    }
    if (record.positions.state === 'ok') {
        for (const p of record.positions.data) {
            rows.push({ key: `post-${p.kind}-${p.id}`, kind: 'postings', at: p.startedAt, title: `Posted to ${p.positionName}`, detail: p.kind === 'government' ? 'Government seat' : null });
            if (p.endedAt) {
                rows.push({ key: `left-${p.kind}-${p.id}`, kind: 'postings', at: p.endedAt, title: `Left ${p.positionName}`, detail: p.endReason ?? null });
            }
        }
    }
    if (record.events.state === 'ok') {
        // A withdrawn conduct entry's line is the Conduct card's (withdrawnLinesOf), never a History row.
        for (const e of record.events.data) {
            if (e.kind !== 'conduct_withdrawn') rows.push({ key: `evt-${e.id}`, kind: 'changes', at: e.at, event: e });
        }
    }
    return rows.sort(historyOrder);
}

/** Within one instant the paged lists sort last, operations after requests. */
const TIE_RANK: Readonly<Record<HistoryKind, number>> = Object.freeze({ awards: 0, postings: 0, changes: 0, requests: 1, operations: 2 });

/**
 * Newest first. Rows of one instant sort as the server pages them: the paged lists last and, within a list, the higher id
 * first (its keyset runs on date then id, both descending). So a row an older page brings at the horizon's instant (the
 * same date, a lower id) sorts AFTER every row already shown, never into a page the reader has seen, and the history's
 * page offsets neither skip nor repeat it.
 */
export const historyOrder = (a: HistoryRow, b: HistoryRow): number =>
    historyTime(b.at) - historyTime(a.at) || TIE_RANK[a.kind] - TIE_RANK[b.kind] || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0);

/** Each filter's count over the rows (All included). */
export function historyCounts(rows: readonly HistoryRow[]): Record<'all' | HistoryKind, number> {
    const out: Record<'all' | HistoryKind, number> = { all: rows.length, operations: 0, requests: 0, awards: 0, postings: 0, changes: 0 };
    for (const r of rows) out[r.kind] += 1;
    return out;
}

/**
 * The history filter's counts (the counted quick row and the Service tab's count share them). A paged list the viewer
 * reads counts what the server counted (the band's number); anything else counts what is loaded; All is the sum. A kind
 * whose read failed has no count (never a 0 for "couldn't load"), and All has none with it. So has a paged list whose
 * server count could not be read while the server still has more of it: what is loaded is not the whole, and is never
 * drawn as the total.
 */
export interface HistoryChips {
    chip: Record<'all' | HistoryKind, number>;
    /** The kind's read failed (its rows could not be read). */
    unread: Record<HistoryKind, boolean>;
    anyUnread: boolean;
    /** The kind has no count to give: its read failed, or its count could not be read and more of it is on the server. */
    uncounted: Record<HistoryKind, boolean>;
    anyUncounted: boolean;
    /** The Operations module is on for this record (its part is in the payload). */
    operationsOn: boolean;
}

export function historyChips(record: PersonnelRecord, rows: readonly HistoryRow[]): HistoryChips {
    const counts = historyCounts(rows);
    const opsReadable = record.operations?.state === 'ok';
    const reqRows = record.requests.state === 'ok' ? record.requests.data : null;
    const opsCount = record.counts.operations?.state === 'ok' ? record.counts.operations.data : null;
    const reqCount = record.counts.requests.state === 'ok' ? record.counts.requests.data : null;
    const chip: Record<'all' | HistoryKind, number> = {
        ...counts,
        operations: opsReadable && opsCount !== null ? opsCount : counts.operations,
        requests: reqRows !== null && reqCount !== null ? reqCount : counts.requests,
    };
    chip.all = chip.operations + chip.requests + chip.awards + chip.postings + chip.changes;
    const unread: Record<HistoryKind, boolean> = {
        operations: record.operations?.state === 'unavailable',
        requests: record.requests.state === 'unavailable',
        awards: false,
        postings: record.positions.state === 'unavailable',
        changes: record.events.state === 'unavailable',
    };
    // A list is known complete only when its cursor is null; an absent key or a cursor means the loaded rows may be a part.
    const uncounted: Record<HistoryKind, boolean> = {
        ...unread,
        operations: unread.operations || (opsReadable && opsCount === null && record.operationsNext !== null),
        requests: unread.requests || (reqRows !== null && reqCount === null && record.requestsNext !== null),
    };
    return {
        chip, unread, anyUnread: Object.values(unread).some(Boolean), uncounted, anyUncounted: Object.values(uncounted).some(Boolean),
        operationsOn: record.operations !== undefined,
    };
}

/** The Service tab's count: the history's All, or null when a part has no count to give or there is nothing (no badge). */
export const serviceTabCount = (c: HistoryChips): number | null => (c.anyUncounted || c.chip.all === 0 ? null : c.chip.all);

/**
 * The record's staggered entrance: `animate-rise` (it folds under the device's reduced motion and the in-app
 * Reduce motion, delay included: index.css), a short step per block, capped so a long record never waits.
 */
export const ENTER_CLASS = 'animate-rise';
/** A panel's cards rise in turn from 0 each time its tab opens (the header rose once, on mount). */
export const enterDelay = (i: number): CSSProperties => ({ animationDelay: `${Math.min(Math.max(i, 0), 10) * 55}ms` });

// ── The history's filter and horizon (HistoryStream, and Overview's Latest service) ──────────────────────

export type HistoryFilter = 'all' | HistoryKind;

/** The paged lists each filter shows. */
export const PAGED_IN_VIEW: Readonly<Record<HistoryFilter, readonly RecordHistorySection[]>> = Object.freeze({
    all: ['operations', 'requests'],
    operations: ['operations'],
    requests: ['requests'],
    awards: [],
    postings: [],
    changes: [],
});

/**
 * The rows a filter shows, cut at the horizon, and the paged lists that set it. Exported so Overview's
 * "Latest service" shows the same newest rows the Service tab opens on, never one the history holds back.
 */
export function historyInView(rows: readonly HistoryRow[], more: HistoryMoreMap, filter: HistoryFilter): { cut: HistoryRow[]; horizonKinds: RecordHistorySection[] } {
    const visible = filter === 'all' ? [...rows] : rows.filter((r) => r.kind === filter);
    const openKinds = PAGED_IN_VIEW[filter].filter((k) => more[k]?.next != null);
    const oldestLoaded = (k: RecordHistorySection): number => {
        let min = Infinity;
        for (const r of rows) if (r.kind === k) min = Math.min(min, historyTime(r.at));
        return min;
    };
    const horizon = openKinds.length > 0 ? Math.max(...openKinds.map(oldestLoaded)) : null;
    const horizonKinds = horizon === null ? [] : openKinds.filter((k) => oldestLoaded(k) === horizon);
    const cut = horizon === null ? visible : visible.filter((r) => historyTime(r.at) >= horizon);
    return { cut, horizonKinds };
}

// ── The record's tabs ─────────────────────────────────────────────────────────────────────────

/** The record's own tabs: `record` is Overview (the word every link written before the tabs uses). */
export const RECORD_OWN_TABS = ['record', 'service', 'awards'] as const;
export type RecordOwnTab = typeof RECORD_OWN_TABS[number];
export const RECORD_TAB_LABEL: Readonly<Record<RecordOwnTab, string>> = Object.freeze({ record: 'Overview', service: 'Service', awards: 'Awards' });
/** The staff's tools on another member's record, the last tab, drawn only for a viewer they hold something for. */
export const MANAGE_TAB = 'manage';
export const MANAGE_TAB_LABEL = 'Manage';

/** The record's `conduct_withdrawn` lines, for the Conduct card's withdrawn entries (newest first, as sent). */
export const withdrawnLinesOf = (events: PersonnelRecord['events']): RecordEvent[] =>
    (events.state === 'ok' ? events.data.filter((e) => e.kind === 'conduct_withdrawn') : []);
