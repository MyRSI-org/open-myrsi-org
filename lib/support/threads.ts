// The shapes the platform's fault queue and one fault thread travel in, the decisions a fault can take, and the envelope arithmetic.
// The browser trusts nothing it is sent: a page holding a row that does not fit is a failed read, never a shorter list.
import { UNAVAILABLE, type Figure } from './billingAsk.js';
import type { SupportEnvelope } from './envelope.js';
import { SUPPORT_SIZES, SUPPORT_STATES, type SupportSize, type SupportState } from './vocabulary.js';
import { isFaultStage, type FaultStage } from './manage.js';

export { UNAVAILABLE };
export type { Figure };

/** What the platform can decide on a fault (26i "One decision, everyone hears it"). */
export const FAULT_DECISIONS = ['reproduced', 'fixed', 'not_a_bug', 'cant_reproduce', 'help_answer', 'reclassify'] as const;
export type FaultDecision = (typeof FAULT_DECISIONS)[number];
export const isFaultDecision = (v: unknown): v is FaultDecision => typeof v === 'string' && (FAULT_DECISIONS as readonly string[]).includes(v);

/** The state each decision writes on the thread and every report of it. Reclassify hands the thread back to with_platform as an ask. */
export const FAULT_DECISION_STATE: Readonly<Record<FaultDecision, SupportState>> = {
    reproduced: 'reproduced',
    fixed: 'fixed',
    not_a_bug: 'not_a_bug',
    cant_reproduce: 'cant_reproduce',
    help_answer: 'answered',
    reclassify: 'with_platform',
};

/** A thread still the platform's to decide. Every other state is a decision that closed it. */
export const THREAD_OPEN_STATES = ['with_platform', 'reproduced', 'cant_reproduce', 'considering', 'on_roadmap'] as const;
export const isOpenThreadState = (s: string): boolean => (THREAD_OPEN_STATES as readonly string[]).includes(s);

export const FAULT_WORDS_MAX = 1000;
export const FAULT_BUILD_MAX = 64;
export const FAULT_LINE_MAX = 120;
export const FAULT_TITLE_MAX = 140;
/** The one answer a reporter gives the platform's one question (046's answer CHECK). */
export const QUESTION_ANSWER_MAX = 2000;
export const FAULTS_PAGE = 50;
/** The phone breakpoint the arithmetic counts under. */
export const PHONE_WIDTH = 768;

/** One line of the envelope arithmetic: of how many reports carried the line, and how they split, largest first. */
export interface ArithmeticPart { value: string; n: number }
export const ARITHMETIC_KEYS = ['build', 'browser', 'os', 'app', 'phone', 'offline', 'duty', 'console'] as const;
export type ArithmeticKey = (typeof ARITHMETIC_KEYS)[number];
export interface ArithmeticLine { key: ArithmeticKey; of: number; parts: ArithmeticPart[] }

const tally = (key: ArithmeticKey, values: Array<string | null>): ArithmeticLine => {
    const counts = new Map<string, number>();
    let of = 0;
    for (const v of values) {
        if (v === null) continue;
        of++;
        counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const parts = [...counts].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || (a.value < b.value ? -1 : 1));
    return { key, of, parts };
};

/**
 * The envelope arithmetic (26i "What all nine have in common"): each line counted over the reports that carried it (a struck or
 * uncollected line counts for nothing), never a guess for the rest.
 */
export function arithmeticOf(envelopes: readonly SupportEnvelope[]): ArithmeticLine[] {
    const yes = (b: boolean | undefined | null): string | null => (b === undefined || b === null ? null : b ? 'yes' : 'no');
    return [
        tally('build', envelopes.map((e) => e.build?.version ?? null)),
        tally('browser', envelopes.map((e) => (e.running ? e.running.browser ?? 'unknown' : null))),
        tally('os', envelopes.map((e) => (e.running ? e.running.os ?? 'unknown' : null))),
        tally('app', envelopes.map((e) => e.running?.app ?? null)),
        tally('phone', envelopes.map((e) => yes(e.viewport ? e.viewport.width < PHONE_WIDTH : null))),
        tally('offline', envelopes.map((e) => yes(e.network ? !e.network.online : null))),
        tally('duty', envelopes.map((e) => yes(e.role ? e.role.onDuty : null))),
        tally('console', envelopes.map((e) => yes(e.console ? e.console.length > 0 : null))),
    ];
}

/** How many of a line's reports said yes ("phone", "offline", "duty", "console"). */
export const yesOf = (line: ArithmeticLine): number => line.parts.find((p) => p.value === 'yes')?.n ?? 0;

/** One fault in the queue (26i's left column). */
export interface FaultQueueRow {
    id: string;
    /** The platform's words, else the oldest report's, cut to 140. */
    title: string;
    state: SupportState;
    screen: string | null;
    /** The lowest build any report names, or null when none carried one. */
    firstBuild: string | null;
    /** How many builds the reports name: one reads "16.0.0 only". */
    builds: number;
    reports: number;
    orgs: number;
    blocking: number;
    helpAnswerId: string | null;
    /** Still with the platform, undecided, for more than 48 hours. */
    untouched: boolean;
    createdAt: string;
}

export interface FaultsHead { open: Figure; escalatedToday: Figure; untouched: Figure }
/** `stage`: the open faults, or the decided ones (to reopen, lib/support/manage.ts). The head counts the open ones either way. */
export interface FaultsPage { head: FaultsHead; stage: FaultStage; threads: FaultQueueRow[]; next: number | null }

/** One report as the thread lists it. */
export interface FaultReportRow {
    id: string;
    organizationId: string;
    orgName: string | null;
    words: string;
    build: string | null;
    blocking: boolean;
    state: SupportState;
    createdAt: string;
    /** The answers to the platform's one question: this report's, then those of the reports merged into it. */
    answers: FaultAnswer[];
    /** The picture its org sent with it (`frame_sent`), a 15-minute URL, or null. */
    frameUrl: string | null;
    /** Its org sent a picture that is still held. With no `frameUrl`, the picture would not load, never "none". */
    frameSent: boolean;
}
export interface FaultAnswer { reportId: string; words: string }

export interface FaultThreadDetail {
    id: string;
    kind: 'fault' | 'ask';
    title: string;
    /** The platform named it (its name for What's coming); false when `title` is the oldest report's words. */
    named: boolean;
    /** Its size for the desk, once the platform sized it. */
    size: SupportSize | null;
    state: SupportState;
    fixedInBuild: string | null;
    releaseLine: string | null;
    /** The help answer the platform sent, else the first answer for the screen the reports were on. */
    helpAnswerId: string | null;
    screen: string | null;
    reports: number;
    orgs: number;
    /** Every report of the thread was read (the arithmetic is over all of them). */
    complete: boolean;
    /** The platform's one question, once asked. */
    question: string | null;
    /** The reports the question reached (merged reports included) and how many of them answered. */
    asked: number;
    answered: number;
    arithmetic: ArithmeticLine[];
    rows: FaultReportRow[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown): string | null | undefined => (v === null ? null : typeof v === 'string' ? v : undefined);
const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isState = (v: unknown): v is SupportState => typeof v === 'string' && (SUPPORT_STATES as readonly string[]).includes(v);
const isSize = (v: unknown): v is SupportSize => typeof v === 'string' && (SUPPORT_SIZES as readonly string[]).includes(v);
const figure = (v: unknown): Figure | undefined => (v === UNAVAILABLE ? UNAVAILABLE : count(v) ? v : undefined);

export function landFaultRow(v: unknown): FaultQueueRow | null {
    if (!isObj(v) || typeof v.id !== 'string' || v.id === '' || typeof v.title !== 'string' || !isState(v.state)) return null;
    const screen = strOrNull(v.screen);
    const firstBuild = strOrNull(v.firstBuild);
    const helpAnswerId = strOrNull(v.helpAnswerId);
    if (screen === undefined || firstBuild === undefined || helpAnswerId === undefined || !instant(v.createdAt)) return null;
    if (!count(v.builds) || !count(v.reports) || !count(v.orgs) || !count(v.blocking)) return null;
    return {
        id: v.id, title: v.title, state: v.state, screen, firstBuild, builds: v.builds, reports: v.reports, orgs: v.orgs,
        blocking: v.blocking, helpAnswerId, untouched: v.untouched === true, createdAt: v.createdAt,
    };
}

/** The queue off the wire. Throws when it is not a page or any row does not fit. */
export function landFaultsPage(raw: unknown): FaultsPage {
    if (!isObj(raw) || !isObj(raw.head) || !Array.isArray(raw.threads) || !isFaultStage(raw.stage)) throw new Error('Faults: not a page');
    const open = figure(raw.head.open);
    const escalatedToday = figure(raw.head.escalatedToday);
    const untouched = figure(raw.head.untouched);
    if (open === undefined || escalatedToday === undefined || untouched === undefined) throw new Error('Faults: not a head');
    const threads = raw.threads.map(landFaultRow);
    if (threads.some((t) => t === null)) throw new Error('Faults: a fault could not be read');
    const next = raw.next;
    if (next !== null && !count(next)) throw new Error('Faults: not a page number');
    return { head: { open, escalatedToday, untouched }, stage: raw.stage, threads: threads as FaultQueueRow[], next };
}

function landArithmetic(v: unknown): ArithmeticLine | null {
    if (!isObj(v) || !(ARITHMETIC_KEYS as readonly string[]).includes(v.key as string) || !count(v.of) || !Array.isArray(v.parts)) return null;
    const parts: ArithmeticPart[] = [];
    for (const p of v.parts) {
        if (!isObj(p) || typeof p.value !== 'string' || !count(p.n)) return null;
        parts.push({ value: p.value, n: p.n });
    }
    return { key: v.key as ArithmeticKey, of: v.of, parts };
}

function landReport(v: unknown): FaultReportRow | null {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.organizationId !== 'string' || typeof v.words !== 'string' || !isState(v.state)) return null;
    const orgName = strOrNull(v.orgName);
    const build = strOrNull(v.build);
    const answers = Array.isArray(v.answers) && v.answers.every((a) => isObj(a) && typeof a.reportId === 'string' && typeof a.words === 'string')
        ? (v.answers as Array<Record<string, unknown>>).map((a): FaultAnswer => ({ reportId: a.reportId as string, words: a.words as string }))
        : undefined;
    const frameUrl = v.frameUrl === undefined ? null : strOrNull(v.frameUrl);
    if (orgName === undefined || build === undefined || answers === undefined || frameUrl === undefined || !instant(v.createdAt)) return null;
    if (frameUrl !== null && !/^https?:\/\//i.test(frameUrl)) return null;
    return { id: v.id, organizationId: v.organizationId, orgName, words: v.words, build, blocking: v.blocking === true, state: v.state, createdAt: v.createdAt, answers, frameUrl, frameSent: v.frameSent === true || frameUrl !== null };
}

/** One thread off the wire. Throws when any part does not fit. */
export function landFaultThread(raw: unknown): FaultThreadDetail {
    if (!isObj(raw) || typeof raw.id !== 'string' || (raw.kind !== 'fault' && raw.kind !== 'ask') || typeof raw.title !== 'string' || !isState(raw.state)) {
        throw new Error('Fault: not a thread');
    }
    const size = raw.size === null ? null : isSize(raw.size) ? raw.size : undefined;
    if (typeof raw.named !== 'boolean' || size === undefined) throw new Error('Fault: not a thread');
    const fixedInBuild = strOrNull(raw.fixedInBuild);
    const releaseLine = strOrNull(raw.releaseLine);
    const helpAnswerId = strOrNull(raw.helpAnswerId);
    const screen = strOrNull(raw.screen);
    const question = strOrNull(raw.question);
    if ([fixedInBuild, releaseLine, helpAnswerId, screen, question].some((x) => x === undefined)) throw new Error('Fault: not a thread');
    if (!count(raw.reports) || !count(raw.orgs) || !count(raw.asked) || !count(raw.answered) ||!Array.isArray(raw.arithmetic) || !Array.isArray(raw.rows)) throw new Error('Fault: not a thread');
    const arithmetic = raw.arithmetic.map(landArithmetic);
    const rows = raw.rows.map(landReport);
    if (arithmetic.some((a) => a === null) || rows.some((r) => r === null)) throw new Error('Fault: a part could not be read');
    return {
        id: raw.id, kind: raw.kind, title: raw.title, named: raw.named, size, state: raw.state, fixedInBuild: fixedInBuild as string | null,
        releaseLine: releaseLine as string | null, helpAnswerId: helpAnswerId as string | null, screen: screen as string | null,
        reports: raw.reports, orgs: raw.orgs, complete: raw.complete === true, question: question as string | null, asked: raw.asked, answered: raw.answered,
        arithmetic: arithmetic as ArithmeticLine[], rows: rows as FaultReportRow[],
    };
}

/** The Desk's support columns: each its own count, Unavailable when it could not be counted, never 0. */
export interface SupportDesk { faults: Figure; asks: Figure }

export function landSupportDesk(raw: unknown): SupportDesk {
    if (!isObj(raw)) throw new Error('Desk: not a desk');
    const faults = figure(raw.faults);
    const asks = figure(raw.asks);
    if (faults === undefined || asks === undefined) throw new Error('Desk: not a figure');
    return { faults, asks };
}
