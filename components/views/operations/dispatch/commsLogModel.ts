import {
    COMMS_LOG_PAGE, COMMS_LOG_RETENTION_DAYS, isCommsLogKind,
    type CommsLogCursor, type CommsLogKind, type CommsLogLineView, type CommsLogPage, type CommsLogReader,
} from '../../../../lib/commsLogShapes';
import type { MonoLabelTone } from '../../../shared/ui/surface/MonoLabel';

/*
 * The line grammar the comms log page and the debrief's "On the net" both draw, the page's filters as the server's query
 * (lib/db/commsLog.ts getCommsLog, api/query.ts `comms_log`), and the landing check of an answer. Pure: no React, no fetch. A
 * line names people only by id (each a MemberChip where it is drawn), never by a name in the text.
 */

/** A piece of a drawn line: words, a member (a chip), a net's name, or a call's own words. */
export type LineSeg =
    | { t: 'text'; v: string }
    | { t: 'member'; id: number | null }
    | { t: 'net'; v: string }
    | { t: 'said'; v: string };

/** What a line needs to be drawn: a log line and an operation's record line both carry it. */
export type DrawnLine = Pick<CommsLogLineView, 'kind' | 'netName' | 'actorId' | 'subjectId' | 'reached' | 'words'>
    & Partial<Pick<CommsLogLineView, 'carrier' | 'listen' | 'requestId' | 'fromNetName'>>;

/** 1k's mono word for each kind. */
export const KIND_WORD: Readonly<Record<CommsLogKind, string>> = {
    net_opened: 'Net opened', joined: 'Joined', left: 'Left', moved: 'Moved', asked: 'Asked', invited: 'Invited',
    accepted: 'Accepted', declined: 'Declined', undone: 'Undone', withdrawn: 'Withdrawn', lapsed: 'Lapsed',
    all_stations: 'All stations', client_on: 'Client on', cut_off: 'Cut off', hailed: 'Attention',
};

/** 1k's colour for each kind, on the kit's tones: an opening and an order in the accent, a join in the go colour, a call loud. */
export const KIND_TONE: Readonly<Record<CommsLogKind, MonoLabelTone>> = {
    net_opened: 'accent', joined: 'ok', left: 'dim', moved: 'accent', asked: 'accent', invited: 'accent',
    accepted: 'ok', declined: 'mute', undone: 'mute', withdrawn: 'mute', lapsed: 'dim',
    all_stations: 'risk', client_on: 'info', cut_off: 'warn', hailed: 'accent',
};

/** 1k draws a move on a tinted row: somebody was put somewhere by somebody else. */
export const isMarkedKind = (kind: CommsLogKind): boolean => kind === 'moved';

const text = (v: string): LineSeg => ({ t: 'text', v });
const member = (id: number | null): LineSeg => ({ t: 'member', id });
const net = (v: string): LineSeg => ({ t: 'net', v });
const orderedBy = (actorId: number | null): LineSeg[] => (actorId === null ? [] : [text(', ordered by '), member(actorId)]);

/** "1 reached", "4 reached"; nothing when the line does not say. */
const reachedWords = (n: number | null): string => (n === null ? '' : ` · ${n} reached`);

/**
 * 1k's grammar, one sentence a line. Where a line carries no actor (the server wrote none), the sentence leaves them out rather
 * than inventing one; a missing subject is a chip's own "not known". On a request's net nobody the server left out is a stranger:
 * it is the request's client, never named.
 */
export function lineSegs(line: DrawnLine): LineSeg[] {
    const segs = kindSegs(line);
    if (typeof line.requestId !== 'string' || line.requestId === '') return segs;
    return segs.map((s, i) => (s.t === 'member' && s.id === null ? text(i === 0 ? 'The request\'s client' : 'the request\'s client') : s));
}

function kindSegs(line: DrawnLine): LineSeg[] {
    const { actorId: actor, subjectId: subject, netName } = line;
    const from = typeof line.fromNetName === 'string' && line.fromNetName.trim() !== '' ? line.fromNetName : null;
    const discord = line.carrier === 'discord_voice' ? [text(' · Discord')] : [];
    switch (line.kind) {
        case 'net_opened':
            return actor === null ? [net(netName), text(' opened')] : [net(netName), text(' opened by '), member(actor)];
        case 'joined':
            return [member(subject), text(' joined '), net(netName), ...(line.listen === 'monitor' ? [text(' to listen')] : []), ...discord];
        case 'left':
            return [member(subject), text(' left '), net(netName), ...discord];
        case 'moved':
            // Canon 1k: "Adeyemi moved from Command to Rescue 1, ordered by Okonkwo" (054 keeps the net they were taken from).
            return from
                ? [member(subject), text(' moved from '), net(from), text(' to '), net(netName), ...orderedBy(actor)]
                : [member(subject), text(' moved to '), net(netName), ...orderedBy(actor)];
        case 'asked':
            if (from) {
                return actor === null
                    ? [member(subject), text(' was asked to move from '), net(from), text(' to '), net(netName)]
                    : [member(actor), text(' asked '), member(subject), text(' to move from '), net(from), text(' to '), net(netName)];
            }
            return actor === null
                ? [member(subject), text(' was asked onto '), net(netName)]
                : [member(actor), text(' asked '), member(subject), text(' onto '), net(netName)];
        case 'invited':
            return actor === null
                ? [member(subject), text(' was invited onto '), net(netName)]
                : [member(actor), text(' invited '), member(subject), text(' onto '), net(netName)];
        case 'accepted':
            return [member(subject), text(' took the move to '), net(netName), ...orderedBy(actor)];
        case 'declined':
            return [member(subject), text(' declined the move to '), net(netName), ...orderedBy(actor)];
        case 'undone':
            return [member(subject), text(' undid the move to '), net(netName)];
        case 'withdrawn':
            return [text('The order moving '), member(subject), text(' to '), net(netName), text(' gave way to a newer one')];
        case 'lapsed':
            // With an actor: an order nobody answered. Without: the member's radio stopped reporting and its lease ran out.
            return actor === null
                ? [member(subject), text(' stopped reporting on '), net(netName), text(', shown off voice')]
                : [member(subject), text(' never answered the move to '), net(netName), ...orderedBy(actor)];
        case 'all_stations':
            return [
                ...(line.words ? [{ t: 'said', v: line.words } as LineSeg, text(' · ')] : []),
                ...(actor === null ? [text('To ')] : [member(actor), text(' to ')]),
                net(netName),
                text(reachedWords(line.reached)),
            ].filter((s) => !(s.t === 'text' && s.v === ''));
        case 'client_on':
            return [text('The request\'s client joined '), net(netName)];
        case 'cut_off':
            return [member(subject), text(' was cut off from '), net(netName)];
        case 'hailed':
            return actor === null
                ? [member(subject), text(' was wanted on '), net(netName)]
                : [member(actor), text(' wanted '), member(subject), text(' on '), net(netName)];
    }
}

/** The segments with a stable key each (their place in the sentence), for a renderer. */
export const keyedSegs = (line: DrawnLine): Array<LineSeg & { k: string }> => lineSegs(line).map((s, i) => ({ ...s, k: `${i}${s.t}` }));

/** The page's When row: how far back the page reads (the server's `since`), the 90 days at most. */
export type LogWhen = 'all' | 'day' | 'week' | 'month';
export const WHEN_OPTIONS: ReadonlyArray<{ key: LogWhen; label: string }> = [
    { key: 'all', label: `All ${COMMS_LOG_RETENTION_DAYS} days` },
    { key: 'day', label: 'Last 24 hours' },
    { key: 'week', label: 'Last 7 days' },
    { key: 'month', label: 'Last 30 days' },
];
const WHEN_MS: Readonly<Record<Exclude<LogWhen, 'all'>, number>> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };

export interface LogFilters {
    when: LogWhen;
    /** The When pick's moment, so a page read later in the same pick asks the same window. */
    pickedAt: number;
    /** A net's key as the lines carry it (`netKey`). */
    net: string | null;
    member: number | null;
}

/** The query the server reads: every filter runs in SQL there, so the page and its pager are the server's. */
export function logQuery(f: LogFilters, cursor: CommsLogCursor | null): Record<string, string> {
    const q: Record<string, string> = {};
    if (f.when !== 'all') q.since = new Date(f.pickedAt - WHEN_MS[f.when]).toISOString();
    if (f.net !== null) q.net = f.net;
    if (f.member !== null) q.member = String(f.member);
    if (cursor !== null) {
        q.beforeAt = cursor.at;
        q.beforeId = cursor.id;
    }
    return q;
}

/** What every page read on this visit named (nets and people), whatever the filter now: the filters' choices. */
export interface NamedSoFar { nets: ReadonlyArray<Pick<CommsLogLineView, 'netKey' | 'netName'>>; ids: readonly number[] }
export const NOTHING_NAMED: NamedSoFar = { nets: [], ids: [] };

export function addNamed(prev: NamedSoFar, lines: readonly Pick<CommsLogLineView, 'netKey' | 'netName' | 'actorId' | 'subjectId'>[]): NamedSoFar {
    const nets = new Map(prev.nets.map((n) => [n.netKey, n.netName] as const));
    for (const l of lines) if (!nets.has(l.netKey)) nets.set(l.netKey, l.netName);
    const ids = memberIdsOf([...prev.ids.map((id) => ({ actorId: id, subjectId: null })), ...lines], null);
    return { nets: [...nets].map(([netKey, netName]) => ({ netKey, netName })), ids };
}

/** The nets the lines read so far name, by key, the picked one kept even when no line on the page names it. */
export function netOptions(lines: readonly Pick<CommsLogLineView, 'netKey' | 'netName'>[], picked: { key: string; name: string } | null): Array<{ key: string; label: string }> {
    const seen = new Map<string, string>();
    for (const l of lines) if (!seen.has(l.netKey)) seen.set(l.netKey, l.netName);
    if (picked !== null && !seen.has(picked.key)) seen.set(picked.key, picked.name);
    return [...seen].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** The members the lines read so far name (actor or subject), the picked one kept. */
export function memberIdsOf(lines: readonly Pick<CommsLogLineView, 'actorId' | 'subjectId'>[], picked: number | null): number[] {
    const ids = new Set<number>();
    for (const l of lines) {
        if (l.actorId !== null) ids.add(l.actorId);
        if (l.subjectId !== null) ids.add(l.subjectId);
    }
    if (picked !== null) ids.add(picked);
    return [...ids];
}

/** 1k's "who can read it", in order; `reader` marks the viewer's own. */
export const WHO_READS: ReadonlyArray<{ reader: CommsLogReader | 'debrief'; icon: string; words: string }> = [
    { reader: 'own', icon: 'fa-user', words: 'A member: their own lines, always.' },
    { reader: 'lead', icon: 'fa-users', words: 'A wing lead: their own unit\'s nets.' },
    { reader: 'all', icon: 'fa-headset', words: `Comms and dispatch: everything, for ${COMMS_LOG_RETENTION_DAYS} days.` },
    { reader: 'debrief', icon: 'fa-box-archive', words: `An operation's own lines are copied into its debrief, where they become part of the record and outlive the ${COMMS_LOG_RETENTION_DAYS} days.` },
];

// ── Landing an answer ──────────────────────────────────────────────────────────────────────────────────────

const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isIdOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
const isCountOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);

function lineOf(v: unknown): CommsLogLineView | null {
    if (v === null || typeof v !== 'object') return null;
    const r = v as Record<string, unknown>;
    if (!isStr(r.id) || !isStr(r.at) || !Number.isFinite(Date.parse(r.at)) || !isCommsLogKind(r.kind)) return null;
    if (!isStr(r.netKey) || !isStr(r.netName) || !isStrOrNull(r.carrier)) return null;
    if (!(r.listen === null || r.listen === 'talk' || r.listen === 'monitor')) return null;
    if (!isIdOrNull(r.actorId) || !isIdOrNull(r.subjectId) || !isCountOrNull(r.reached)) return null;
    if (!isStrOrNull(r.words) || !isStrOrNull(r.requestId) || !isStrOrNull(r.operationId)) return null;
    // 054: where a moved or asked member came from; absent reads as not known.
    const fromNetName = r.fromNetName === undefined ? null : r.fromNetName;
    if (!isStrOrNull(fromNetName)) return null;
    return {
        id: r.id, at: r.at, kind: r.kind, netKey: r.netKey, netName: r.netName, fromNetName, carrier: r.carrier, listen: r.listen,
        actorId: r.actorId, subjectId: r.subjectId, reached: r.reached, words: r.words, requestId: r.requestId, operationId: r.operationId,
    };
}

/**
 * `comms_log`'s answer (`{ commsLog: CommsLogPage }`), or null when it cannot be read whole: a page with one line it cannot
 * read is not drawn as a shorter page (never a confident list it could not read).
 */
export function parseCommsLogAnswer(v: unknown): CommsLogPage | null {
    const page = v !== null && typeof v === 'object' ? (v as { commsLog?: unknown }).commsLog : undefined;
    if (page === null || typeof page !== 'object') return null;
    const p = page as Record<string, unknown>;
    if (p.reader !== 'all' && p.reader !== 'lead' && p.reader !== 'own') return null;
    if (!Array.isArray(p.lines) || p.lines.length > COMMS_LOG_PAGE) return null;
    const lines: CommsLogLineView[] = [];
    for (const raw of p.lines) {
        const line = lineOf(raw);
        if (line === null) return null;
        lines.push(line);
    }
    const m = p.meta as Record<string, unknown> | null | undefined;
    if (m === null || typeof m !== 'object' || typeof m.cap !== 'number' || typeof m.returned !== 'number' || typeof m.saturated !== 'boolean'
        || !isStrOrNull(m.oldestIncludedAt)) return null;
    let next: CommsLogCursor | null = null;
    if (p.next !== null) {
        const n = p.next as Record<string, unknown> | undefined;
        if (n === undefined || typeof n !== 'object' || !isStr(n.at) || !isStr(n.id)) return null;
        next = { at: n.at, id: n.id };
    }
    return {
        reader: p.reader,
        lines,
        meta: { cap: m.cap, returned: m.returned, saturated: m.saturated, oldestIncludedAt: m.oldestIncludedAt },
        next,
    };
}
