import type { SupportState } from '../../../lib/support/vocabulary';
import type { MyReportRow } from '../../../lib/support/myReports';

/**
 * Where a report is, in the reporter's words, the hue those words wear, and where it stands on the four-segment rail. A bug
 * goes With your org › With the platform › Reproduced › an outcome; an ask With your org › With the platform › Considering ›
 * On the roadmap, and the roadmap's last segment settles on Shipped or Not planned. "Can't reproduce" is the one state waiting
 * on the reporter: its segment stays live and its words are amber.
 *
 * Hues are the four status hues and carry meaning: ok a closed report, warn one that needs the reporter, info one
 * proposed or moving, mute one still with the org.
 */
export type ReportTone = 'ok' | 'warn' | 'info' | 'mute';

export interface ReportStateView {
    words: string;
    tone: ReportTone;
    /** The live segment, 1 to 4. */
    reached: 1 | 2 | 3 | 4;
    /** A closed report: every segment full, nothing pulses. */
    settled: boolean;
}

const STATE: Record<SupportState, { words: string; tone: ReportTone; reached: 1 | 2 | 3 | 4; settled: boolean }> = {
    with_org: { words: "With your org's admins", tone: 'mute', reached: 1, settled: false },
    with_platform: { words: 'Passed on', tone: 'info', reached: 2, settled: false },
    reproduced: { words: 'Reproduced', tone: 'info', reached: 3, settled: false },
    considering: { words: 'Considering', tone: 'info', reached: 3, settled: false },
    on_roadmap: { words: 'Planned', tone: 'info', reached: 4, settled: false },
    cant_reproduce: { words: "Can't reproduce", tone: 'warn', reached: 4, settled: false },
    answered: { words: 'Answered', tone: 'ok', reached: 4, settled: true },
    fixed: { words: 'Fixed', tone: 'ok', reached: 4, settled: true },
    not_a_bug: { words: 'Not a bug', tone: 'ok', reached: 4, settled: true },
    shipped: { words: 'Shipped', tone: 'ok', reached: 4, settled: true },
    not_planned: { words: 'Not planned', tone: 'ok', reached: 4, settled: true },
    declined: { words: 'Declined', tone: 'ok', reached: 4, settled: true },
    by_email: { words: 'Moved to email', tone: 'ok', reached: 4, settled: true },
    closed: { words: 'Closed', tone: 'ok', reached: 4, settled: true },
};

/**
 * A fixed report names its build ("Fixed in 16.0.1"); Can't reproduce is over to the reporter until they answer the one
 * question, then theirs is said. An ask the platform answered as Already implemented reads Already in MyRSI; its words say
 * where.
 */
export function reportStateView(row: Pick<MyReportRow, 'state'> & Partial<Pick<MyReportRow, 'fixedIn' | 'canAnswer' | 'answered' | 'alreadyIn'>>): ReportStateView {
    const base = STATE[row.state];
    if (row.state === 'fixed' && row.fixedIn) return { ...base, words: `Fixed in ${row.fixedIn}` };
    if (row.state === 'answered' && row.alreadyIn) return { ...base, words: 'Already in MyRSI' };
    if (row.state === 'cant_reproduce' && row.canAnswer) return { ...base, words: "Can't reproduce, over to you" };
    if (row.state === 'cant_reproduce' && row.answered) return { ...base, words: 'You answered their question', tone: 'info' };
    return base;
}

/** The states a report may still ship from, or shipped in. My reports draws the credit choice on these alone. */
export function reportStateNote(row: Pick<MyReportRow, 'state' | 'stateWords' | 'untouched' | 'merged'>): string | null {
    if (row.stateWords && row.stateWords.trim() !== '') return row.stateWords.trim();
    if (row.untouched) return 'Nobody has opened it yet';
    if (row.merged) return 'Joined to a report like it';
    return null;
}
