// One row of `support_mine` (My account's Things I've reported, 26g) and the page it comes in. Import-free and shared:
// lib/db/support/mine.ts builds these, the browser lands them (`landMyReportsPage`), so the two can never drift. The browser
// trusts nothing it is sent: a page holding a row that does not fit is a failed read, never a shorter list.
import type { ListMeta } from '../../types.js';
import { SUPPORT_STATES, type SupportState } from './vocabulary.js';

export interface MyReportRow {
    id: string;
    kind: 'bug' | 'ask';
    words: string;
    screen: string | null;
    build: string | null;
    state: SupportState;
    stateWords: string | null;
    blocking: boolean;
    creditOk: boolean;
    /** Merged into another report: the state and words are that report's. */
    merged: boolean;
    /** With the org and never acted on. */
    untouched: boolean;
    /** The seven-day valve is open: untouched, and the reporter may send it to the platform themselves (support:go_direct). */
    valveOpen: boolean;
    lastMovedAt: string;
    createdAt: string;
    closedAt: string | null;
    /** The member who answered or declined it ("Answered by Mercer"), or null. */
    closedBy: number | null;
    /** The build a fixed report's fault names ("Fixed in 16.0.1"), or null. */
    fixedIn: string | null;
    /**
     * The platform answered it on a feature ask: MyRSI already does it, and the state words say where. An org admin's own Answer
     * is not this: it decides no thread.
     */
    alreadyIn: boolean;
    /** The changelog line a credited report is named on (opted in, fixed or shipped, the thread naming a line), or null. */
    namedOn: string | null;
    /** The platform asked its one question (Can't reproduce) and the reporter has not answered it yet. */
    canAnswer: boolean;
    /** The reporter answered the platform's one question. */
    answered: boolean;
    /** A picture went with it and is still kept (support_report reads it, under its rule). */
    hasFrame: boolean;
}

/** One card the member backed (26s "you've voiced 4 things" with their states): the platform's title and where it is now. */
export interface MyVoicedRow {
    threadId: string;
    kind: 'fault' | 'ask';
    /** The card's name as What's coming shows it, or null when the platform gave none. */
    title: string | null;
    state: SupportState;
    /** A fixed fault's build ("Fixed in 16.0.1"), or null. */
    fixedIn: string | null;
}

/** Every voice the member holds in this org (`count`, exact) and the newest of them (`items`, at most MY_VOICED_SHOWN). */
export interface MyVoiced {
    count: number;
    items: MyVoicedRow[];
}

/** The newest voices the line lists; past it the line says how many more. */
export const MY_VOICED_SHOWN = 50;

export interface MyReportsPage {
    supportMine: MyReportRow[];
    supportMineMeta: ListMeta;
    supportMineNext: string | null;
    /** The first page alone carries what the member backed; a later page carries null. */
    supportVoiced: MyVoiced | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null | undefined => (v === null ? null : typeof v === 'string' ? v : undefined);
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/** One row off the wire, or null when it does not fit. */
export function landMyReportRow(v: unknown): MyReportRow | null {
    if (!isObj(v)) return null;
    const { id, kind, words, state } = v;
    if (typeof id !== 'string' || id === '' || (kind !== 'bug' && kind !== 'ask') || typeof words !== 'string') return null;
    if (typeof state !== 'string' || !(SUPPORT_STATES as readonly string[]).includes(state)) return null;
    const screen = strOrNull(v.screen);
    const build = strOrNull(v.build);
    const stateWords = strOrNull(v.stateWords);
    const closedAt = v.closedAt === null ? null : instant(v.closedAt) ? v.closedAt : undefined;
    if (screen === undefined || build === undefined || stateWords === undefined || closedAt === undefined) return null;
    if (!instant(v.lastMovedAt) || !instant(v.createdAt)) return null;
    return {
        id, kind, words, screen, build, state: state as SupportState, stateWords,
        blocking: v.blocking === true, creditOk: v.creditOk === true, merged: v.merged === true, untouched: v.untouched === true,
        valveOpen: v.untouched === true && v.valveOpen === true,
        lastMovedAt: v.lastMovedAt, createdAt: v.createdAt, closedAt,
        closedBy: typeof v.closedBy === 'number' && Number.isSafeInteger(v.closedBy) && v.closedBy > 0 ? v.closedBy : null,
        fixedIn: typeof v.fixedIn === 'string' && v.fixedIn !== '' ? v.fixedIn : null,
        alreadyIn: state === 'answered' && v.alreadyIn === true,
        namedOn: v.creditOk === true && (state === 'fixed' || state === 'shipped') && typeof v.namedOn === 'string' && v.namedOn !== '' ? v.namedOn : null,
        canAnswer: state === 'cant_reproduce' && v.canAnswer === true && v.answered !== true,
        answered: v.answered === true,
        hasFrame: kind === 'bug' && v.hasFrame === true,
    };
}

/** What the member backed, off the wire: null when the page carries none, undefined when it does not fit. */
export function landMyVoiced(v: unknown): MyVoiced | null | undefined {
    if (v === null || v === undefined) return null;
    if (!isObj(v) || !Array.isArray(v.items) || typeof v.count !== 'number' || !Number.isSafeInteger(v.count) || v.count < 0) return undefined;
    if (v.items.length > MY_VOICED_SHOWN || v.items.length > v.count) return undefined;
    const items: MyVoicedRow[] = [];
    for (const it of v.items) {
        if (!isObj(it) || typeof it.threadId !== 'string' || it.threadId === '' || (it.kind !== 'fault' && it.kind !== 'ask')) return undefined;
        if (typeof it.state !== 'string' || !(SUPPORT_STATES as readonly string[]).includes(it.state)) return undefined;
        const title = strOrNull(it.title);
        const fixedIn = strOrNull(it.fixedIn);
        if (title === undefined || fixedIn === undefined) return undefined;
        items.push({ threadId: it.threadId, kind: it.kind, title: title === '' ? null : title, state: it.state as SupportState, fixedIn: fixedIn === '' ? null : fixedIn });
    }
    return { count: v.count, items };
}

/**
 * The page off the wire. Throws when it is not a page, or when any row does not fit: a list that drops a row it could not
 * read would claim to be the member's whole list, so the screen says it could not load instead. What the member backed fails
 * the page the same way.
 */
export function landMyReportsPage(raw: unknown): { rows: MyReportRow[]; next: string | null; voiced: MyVoiced | null } {
    if (!isObj(raw) || !Array.isArray(raw.supportMine)) throw new Error('My reports: not a page');
    const rows = raw.supportMine.map(landMyReportRow);
    if (rows.some((r) => r === null)) throw new Error('My reports: a row could not be read');
    const next = raw.supportMineNext;
    if (next !== null && typeof next !== 'string') throw new Error('My reports: not a cursor');
    const voiced = landMyVoiced(raw.supportVoiced);
    if (voiced === undefined) throw new Error('My reports: what you backed could not be read');
    return { rows: rows as MyReportRow[], next, voiced };
}
