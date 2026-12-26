import { useCallback, useEffect, useMemo, useState } from 'react';
import apiService from '../services/apiService';
import { isNotificationLink } from '../lib/notificationSpine';
import { isSearchedKind, recheckItemOf, type SearchedKind, type SearchRecheckItem, type SearchRecord } from '../lib/search/kinds';
import { holdCandidates, holdClassified, type HeldCandidate } from '../lib/capture/heldClassified';

// =============================================================================
// Eight recents on the device. A record goes in only when it is opened from Search or Jump to, never for a page merely
// visited. At rest each is its kind and its id, nothing else: no title, no term, so a shared machine shows nobody what a
// withdrawn record was called. When Jump to opens, ONE re-check (`search:global { recheck }`) asks which the viewer may still
// open; rows are drawn only from its answer, a record they may no longer open is gone with no sentence, and a check that
// failed draws none and says so. Oldest out at eight; Clear empties them. Keyed per org and member. Every storage read and
// write is in a try (a private window, blocked site data).
// =============================================================================

export const RECENTS_MAX = 8;
export const RECENTS_FAILED_WORDS = 'Recent records could not be checked.';
export const RECENTS_PARTLY_WORDS = 'Some recent records could not be checked.';

/** Whose recents: one member of one org. */
export interface RecentsScope { organizationId: string; memberId: number }

/** The scope for a signed-in member, or null (no recents are read or written without one). */
export function recentsScopeOf(user: { id?: unknown; organizationId?: unknown } | null | undefined): RecentsScope | null {
    if (!user || typeof user.id !== 'number' || !Number.isSafeInteger(user.id) || typeof user.organizationId !== 'string' || user.organizationId === '') return null;
    return { organizationId: user.organizationId, memberId: user.id };
}

export const recentsKey = (s: RecentsScope): string => `myrsi.searchRecents.v1:${s.organizationId}:${s.memberId}`;

const keyOf = (i: { kind: string; id: string }): string => `${i.kind}:${i.id}`;

function store(): Storage | null {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
        return null;
    }
}

/** The ids held for this member, newest first, each a searched kind and an id of its shape; anything else is dropped. */
export function readRecents(scope: RecentsScope): SearchRecheckItem[] {
    try {
        const raw = store()?.getItem(recentsKey(scope));
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: SearchRecheckItem[] = [];
        const seen = new Set<string>();
        for (const r of parsed) {
            const item = recheckItemOf(r);
            if (!item || item === 'unbuilt' || seen.has(keyOf(item))) continue;
            seen.add(keyOf(item));
            out.push(item);
            if (out.length === RECENTS_MAX) break;
        }
        return out;
    } catch {
        return [];
    }
}

function writeRecents(scope: RecentsScope, items: readonly SearchRecheckItem[]): void {
    try {
        // The kind and the id, field by field: nothing else is ever at rest.
        store()?.setItem(recentsKey(scope), JSON.stringify(items.slice(0, RECENTS_MAX).map((i) => ({ kind: i.kind, id: i.id }))));
    } catch {
        // Storage refused (a private window, a full quota): recents are a convenience, so nothing is said.
    }
}

/** A record opened from Search or Jump to: first in the list, once, the oldest out past eight. */
export function addSearchRecent(scope: RecentsScope | null, record: { kind: string; id: string }): void {
    if (!scope) return;
    const item = recheckItemOf({ kind: record.kind, id: record.id });
    if (!item || item === 'unbuilt') return;
    writeRecents(scope, [item, ...readRecents(scope).filter((i) => keyOf(i) !== keyOf(item))]);
}

export function clearSearchRecents(scope: RecentsScope | null): void {
    if (!scope) return;
    try {
        store()?.removeItem(recentsKey(scope));
    } catch {
        // Nothing to say: the list shows empty either way.
    }
}

const str = (v: unknown): v is string => typeof v === 'string';

/**
 * The re-check's answer, rebuilt field by field: a record only for a pair that was asked, once, with a link that is a record
 * address; the kinds that could not be checked. Anything else is a failed check (null), never an empty one.
 */
export function landRecheckAnswer(raw: unknown, asked: readonly SearchRecheckItem[]): { records: SearchRecord[]; failed: SearchedKind[] } | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { records, failed } = raw as { records?: unknown; failed?: unknown };
    if (!Array.isArray(records) || !Array.isArray(failed) || !failed.every(isSearchedKind)) return null;
    const wanted = new Set(asked.map(keyOf));
    const byKey = new Map<string, SearchRecord>();
    for (const r of records) {
        if (!r || typeof r !== 'object') return null;
        const x = r as Record<string, unknown>;
        if (!isSearchedKind(x.kind) || !str(x.id) || !str(x.title) || !str(x.sub) || !str(x.link)) return null;
        const key = keyOf({ kind: x.kind, id: x.id });
        if (!wanted.has(key) || byKey.has(key) || !isNotificationLink(x.link)) continue;
        const rec: SearchRecord = { kind: x.kind, id: x.id, title: x.title, sub: x.sub, link: x.link };
        if (str(x.status) && x.status !== '') rec.status = x.status;
        if (str(x.mono) && x.mono !== '') rec.mono = x.mono;
        if (typeof x.classified === 'boolean') rec.classified = x.classified;
        byKey.set(key, rec);
    }
    return {
        records: asked.map((i) => byKey.get(keyOf(i))).filter((r): r is SearchRecord => r !== undefined),
        failed: [...new Set(failed)],
    };
}

/** Intelligence is rule 1 whatever its level: a recent subject's or report's title is classified. */
const INTEL_KINDS: ReadonlySet<SearchedKind> = new Set(['subject', 'report']);

/** A wiki page or an operation: the re-check says whether it is classified. */
const isMarkedKind = (r: SearchRecord): r is SearchRecord & { kind: HeldCandidate['kind'] } => r.kind === 'wiki' || r.kind === 'operation';

/**
 * What the recents draw, held for the report picture's classified net (lib/capture/heldClassified.ts): an Intelligence
 * record's title; a wiki page's or an operation's title by the marking the re-check answered (classified: held; open: left
 * alone); and, only where the answer did not say, the record as a candidate the stores judge when the sheet opens (fail
 * closed).
 */
export function holdRecentsForTheNet(records: readonly SearchRecord[]): void {
    holdClassified('search:recents', records.filter((r) => INTEL_KINDS.has(r.kind) || (isMarkedKind(r) && r.classified === true)).map((r) => r.title));
    holdCandidates('search:recents', records
        .filter((r): r is SearchRecord & { kind: HeldCandidate['kind'] } => isMarkedKind(r) && typeof r.classified !== 'boolean')
        .map((r) => ({ kind: r.kind, id: r.id, title: r.title })));
}

export type RecentsStatus = 'idle' | 'checking' | 'ready' | 'failed';

export interface SearchRecents {
    status: RecentsStatus;
    /** Drawn only from the re-check's answer, newest first. */
    records: SearchRecord[];
    /** Some kinds could not be checked: their records are not drawn, and kept on the device. */
    partly: boolean;
    clear: () => void;
}

/**
 * The recents, re-checked once each time `active` turns on (Jump to opening): nothing is asked with no scope or nothing held.
 * A record a kind answered without is dropped from the device too, so it never comes back as a name.
 */
export function useSearchRecents(scope: RecentsScope | null, active: boolean): SearchRecents {
    const org = scope?.organizationId ?? null;
    const member = scope?.memberId ?? null;
    // What is held, read once a turn-on: the answer below belongs to exactly this list (its identity), so a new opening asks
    // again and an old answer is never drawn for it.
    const held = useMemo(
        () => (active && org !== null && member !== null ? readRecents({ organizationId: org, memberId: member }) : null),
        [active, org, member],
    );
    const [answer, setAnswer] = useState<{ for: readonly SearchRecheckItem[]; status: 'ready' | 'failed'; records: SearchRecord[]; partly: boolean } | null>(null);

    useEffect(() => {
        if (held === null || held.length === 0 || org === null || member === null) return;
        const s: RecentsScope = { organizationId: org, memberId: member };
        let live = true;
        apiService.rpc('search:global', { recheck: held }).then(
            (res: unknown) => {
                if (!live) return;
                const landed = landRecheckAnswer((res as { data?: unknown } | null)?.data, held);
                if (!landed) { setAnswer({ for: held, status: 'failed', records: [], partly: false }); return; }
                const failed = new Set<string>(landed.failed);
                const found = new Set(landed.records.map(keyOf));
                const gone = new Set(held.filter((i) => !failed.has(i.kind) && !found.has(keyOf(i))).map(keyOf));
                // Re-read before writing: a record opened meanwhile stays.
                if (gone.size > 0) writeRecents(s, readRecents(s).filter((i) => !gone.has(keyOf(i))));
                holdRecentsForTheNet(landed.records);
                setAnswer({ for: held, status: 'ready', records: landed.records, partly: landed.failed.length > 0 });
            },
            () => { if (live) setAnswer({ for: held, status: 'failed', records: [], partly: false }); },
        );
        return () => { live = false; };
    }, [held, org, member]);

    const clear = useCallback(() => {
        if (org !== null && member !== null) clearSearchRecents({ organizationId: org, memberId: member });
        if (held !== null) setAnswer({ for: held, status: 'ready', records: [], partly: false });
    }, [org, member, held]);

    if (held === null) return { status: 'idle', records: [], partly: false, clear };
    if (held.length === 0) return { status: 'ready', records: [], partly: false, clear };
    if (answer === null || answer.for !== held) return { status: 'checking', records: [], partly: false, clear };
    return { status: answer.status, records: answer.records, partly: answer.partly, clear };
}
