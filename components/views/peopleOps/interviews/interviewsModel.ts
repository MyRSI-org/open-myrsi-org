import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import type { InterviewEntry } from '../peopleOpsClient';

/**
 * Interviews' pure parts: who sits where, the Tonight band, the panel line, and the autosave's words. No React, so each rule
 * is tested on its own.
 */

/** The viewer leads it or sits on its panel: their seat is their reach (the protocol is theirs to work). */
export const isSeated = (row: PeopleInterviewRow, viewerId: number): boolean =>
    row.interviewerId === viewerId || row.panelIds.includes(viewerId);

const dayKey = (d: Date, timeZone?: string) => d.toLocaleDateString('en-CA', { timeZone });
const hourOf = (d: Date, timeZone?: string) => Number(d.toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone }));

export interface InterviewBands {
    /** Today's, not yet done, soonest first. */
    tonight: PeopleInterviewRow[];
    /** Later, or with no slot yet (first), soonest first. */
    upcoming: PeopleInterviewRow[];
    /** Done, newest first. */
    completed: PeopleInterviewRow[];
    /** Kept in place on All: when, never who. */
    withheld: InterviewEntry[];
}

const at = (iso: string | null) => (iso ? Date.parse(iso) : NaN);

export function bandsOf(rows: readonly InterviewEntry[], now: number, timeZone?: string): InterviewBands {
    const today = dayKey(new Date(now), timeZone);
    const out: InterviewBands = { tonight: [], upcoming: [], completed: [], withheld: [] };
    for (const r of rows) {
        if (r.withheld) { out.withheld.push(r); continue; }
        if (r.completedAt) out.completed.push(r);
        else if (r.scheduledAt && Number.isFinite(at(r.scheduledAt)) && dayKey(new Date(r.scheduledAt), timeZone) === today) out.tonight.push(r);
        else out.upcoming.push(r);
    }
    const soonest = (a: PeopleInterviewRow, b: PeopleInterviewRow) => {
        if (!a.scheduledAt || !b.scheduledAt) return a.scheduledAt ? 1 : b.scheduledAt ? -1 : 0;
        return at(a.scheduledAt) - at(b.scheduledAt);
    };
    out.tonight.sort(soonest);
    out.upcoming.sort(soonest);
    out.completed.sort((a, b) => at(b.completedAt) - at(a.completedAt));
    return out;
}

/** The band's word: "Tonight" when every one of today's is in the evening, else "Today". */
export function tonightWord(rows: readonly PeopleInterviewRow[], timeZone?: string): string {
    return rows.length > 0 && rows.every((r) => r.scheduledAt && hourOf(new Date(r.scheduledAt), timeZone) >= 17) ? 'Tonight' : 'Today';
}

/** "in 2h", "in 40 min", "now", "2h ago": the row's small line under its time. */
export function untilWords(iso: string | null, now: number): string | null {
    const t = at(iso);
    if (!Number.isFinite(t)) return null;
    const mins = Math.round((t - now) / 60_000);
    if (Math.abs(mins) < 5) return 'now';
    const abs = Math.abs(mins);
    const span = abs < 60 ? `${abs} min` : `${Math.round(abs / 60)}h`;
    return mins > 0 ? `in ${span}` : `${span} ago`;
}

/** Everyone sitting (the lead and the panel), once each, the viewer first. */
export function sittingIds(row: PeopleInterviewRow, viewerId: number): number[] {
    const ids = [...new Set([row.interviewerId, ...row.panelIds].filter((id): id is number => typeof id === 'number'))];
    const you = ids.indexOf(viewerId);
    if (you > 0) { ids.splice(you, 1); ids.unshift(viewerId); }
    return ids;
}

/** Everyone sitting, the viewer first as "you": "you + Brandt", "Kova + Brandt". */
export function sittingWords(row: PeopleInterviewRow, viewerId: number, nameOf: (id: number) => string): string {
    return sittingIds(row, viewerId).map((id) => (id === viewerId ? 'you' : nameOf(id))).join(' + ');
}

/**
 * The parallel panel line: who else is scoring the same protocol while the viewer is, and that the combined sheet comes
 * at the end. Null when the viewer sits alone.
 */
export function panelLine(row: PeopleInterviewRow, viewerId: number, nameOf: (id: number) => string): string | null {
    const others = [...new Set([row.interviewerId, ...row.panelIds].filter((id): id is number => typeof id === 'number' && id !== viewerId))].map(nameOf);
    if (others.length === 0) return null;
    if (others.length === 1) return `${others[0]} is scoring the same protocol in parallel. You will both see the combined sheet at the end.`;
    const who = others.length === 2 ? `${others[0]} and ${others[1]}` : `${others[0]}, ${others[1]} and ${others.length - 2} more`;
    return `${who} are scoring the same protocol in parallel. You will all see the combined sheet at the end.`;
}

/** Where one question's answer stands. */
export type SaveState =
    | { status: 'idle' }
    | { status: 'saving' }
    | { status: 'saved'; at: number }
    | { status: 'failed'; words: string }
    | { status: 'stale'; words: string };

/** The autosave's line: "Saving", "Saved 14 s ago", a failed save in words, a stale one in the server's words. */
export function saveWords(s: SaveState, now: number): string | null {
    switch (s.status) {
        case 'idle': return null;
        case 'saving': return 'Saving';
        case 'saved': {
            const secs = Math.max(0, Math.floor((now - s.at) / 1000));
            if (secs < 2) return 'Saved just now';
            return secs < 60 ? `Saved ${secs} s ago` : `Saved ${Math.floor(secs / 60)} min ago`;
        }
        case 'failed': return `Not saved. ${s.words}`;
        case 'stale': return s.words;
    }
}

/**
 * Who seated on an open interview can no longer sit on it, because recusal now refuses them (never why), and, for a
 * viewer who may change the seats, the act that does (Reschedule's lead and panel).
 */
export function seatOffWords(names: readonly string[], canChange: boolean): string {
    const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return `${who} can no longer sit on this interview.${canChange ? ' Reschedule to change who sits on it.' : ''}`;
}
