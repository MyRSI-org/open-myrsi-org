// Pure: the screen hands it the viewer's facts.
//
//   - A module that is off leaves its answers out, the folded line included (the module's switch, as the navigation reads it).
//   - A Client (by the system Client ROLE ID, the gate context's isClient) reads Getting set up and the Client's own answers, and no
//     staff answer at all: nothing folded, nothing named.
//   - A member reads every answer whose permission they hold (or that names none) as theirs; a job that needs a permission they
//     do not hold folds into one line, there to read and marked as another role's, never to start.
//   - The search keeps an answer when every word of the query starts a word of its title or its keywords (the portal's rule).

import { HELP_ANSWERS, type HelpAnswer } from './answers.js';

export interface HubViewer {
    /** The system Client ROLE ID, never the role's name or what it holds. */
    readonly isClient: boolean;
    readonly hasPermission: (permission: string) => boolean;
    readonly moduleOn: (key: string) => boolean;
}

export interface HubAnswers {
    /** The jobs this viewer can start (or that need nothing). */
    readonly mine: readonly HelpAnswer[];
    /** The jobs another role does: the folded line. Always empty for a Client. */
    readonly theirs: readonly HelpAnswer[];
}

export function answersForViewer(viewer: HubViewer, answers: readonly HelpAnswer[] = HELP_ANSWERS): HubAnswers {
    const mine: HelpAnswer[] = [];
    const theirs: HelpAnswer[] = [];
    for (const a of answers) {
        if (a.module !== null && !viewer.moduleOn(a.module)) continue;
        const holds = a.permission === null || viewer.hasPermission(a.permission);
        if (viewer.isClient) {
            if (a.audience !== 'member' && holds) mine.push(a);
            continue;
        }
        (holds ? mine : theirs).push(a);
    }
    return { mine, theirs };
}

/** Words that carry nothing in a question ("how do I go on duty"). */
const STOP_WORDS = new Set(['a', 'an', 'and', 'the', 'i', 'im', 'my', 'me', 'to', 'do', 'does', 'how', 'what', 'can', 'is', 'it', 'of', 'for', 'in', 'why', 'where', 'get']);

const wordsOf = (text: string): string[] =>
    text.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter((w) => w !== '');

/** The query's words that the search matches on. Empty: no search (every answer). */
export const searchWords = (query: string): string[] => wordsOf(query).filter((w) => !STOP_WORDS.has(w));

export function answerMatches(answer: Pick<HelpAnswer, 'title' | 'keywords'>, words: readonly string[]): boolean {
    if (words.length === 0) return true;
    const own = wordsOf(`${answer.title} ${answer.keywords}`);
    return words.every((w) => own.some((t) => t.startsWith(w)));
}

/** The answer's crumb beside its band: a Client's answer read by a member is "As a client", another role's job "Another role". */
export function answerAside(answer: HelpAnswer, viewer: Pick<HubViewer, 'isClient'>, theirs: boolean): string | null {
    if (theirs) return 'Another role';
    if (!viewer.isClient && answer.audience === 'client') return 'As a client';
    return null;
}

/** "Checked against 16.0 · 21 Nov 2026" (26b's stamp). */
export function stampWords(stamp: HelpAnswer['checked']): string {
    const day = new Date(`${stamp.on}T00:00:00Z`);
    const when = Number.isNaN(day.getTime()) ? stamp.on : day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `Checked against ${stamp.line} · ${when}`;
}
