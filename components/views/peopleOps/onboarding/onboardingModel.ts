import { pickListMeta } from '../../../../lib/listMeta';
import type { ListMeta, OnboardingSponsorWord } from '../../../../types';
import type { Fact } from '../shell/peopleOpsShellModel';

/**
 * Onboarding's words and figures, pure. A track lands through an allowlist (never a spread); the clock is days since the
 * start against the track's own length (its start to its end, so an extension lengthens the ring); the focal card is the
 * most pressing started track unless one was chosen; a row says its day, its sponsor or that it has none, and its
 * checklist. Probation ends in one of three verdicts, each with a reason; Extend is offered once.
 */

const DAY_MS = 86_400_000;

export interface TrackView {
    id: string;
    userId: number;
    /** The track's case, only where the viewer reads it; never drawn here, kept for a later link. */
    caseId: string | null;
    acceptedAt: string;
    startedAt: string | null;
    endsAt: string | null;
    sponsorUserId: number | null;
    extendedAt: string | null;
    extensionReason: string | null;
    tickedItemIds: string[];
    /** The sponsor's word: present only for its readers (the verdict's rung, the sponsor); null when none is written. */
    sponsorWord?: OnboardingSponsorWord | null;
}
export interface ChecklistItem { id: string; label: string; position: number }
export interface OnboardingRead { tracks: TrackView[]; meta: ListMeta | null; next: string | null; checklist: ChecklistItem[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const id = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/** The sponsor's word as sent: absent stays absent (not the reader's), anything else is a word or none. */
export function landSponsorWord(raw: unknown): OnboardingSponsorWord | null {
    return isObj(raw) && typeof raw.text === 'string' && raw.text.length > 0 && typeof raw.at === 'string' ? { text: raw.text, at: raw.at } : null;
}

function landTrack(raw: unknown): TrackView | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || id(raw.userId) === null || typeof raw.acceptedAt !== 'string') return null;
    return {
        id: raw.id,
        userId: raw.userId as number,
        caseId: str(raw.caseId),
        acceptedAt: raw.acceptedAt,
        startedAt: str(raw.startedAt),
        endsAt: str(raw.endsAt),
        sponsorUserId: id(raw.sponsorUserId),
        extendedAt: str(raw.extendedAt),
        extensionReason: str(raw.extensionReason),
        tickedItemIds: Array.isArray(raw.tickedItemIds) ? raw.tickedItemIds.filter((t): t is string => typeof t === 'string') : [],
        ...('sponsorWord' in raw ? { sponsorWord: landSponsorWord(raw.sponsorWord) } : {}),
    };
}

function landItem(raw: unknown): ChecklistItem | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.label !== 'string') return null;
    return { id: raw.id, label: raw.label, position: typeof raw.position === 'number' ? raw.position : 0 };
}

/** `people_onboarding`, landed. Throws when the answer is not one (the page says it could not read, never "nobody"). */
export function landOnboarding(data: unknown): OnboardingRead {
    if (!isObj(data) || !Array.isArray(data.peopleOnboarding) || !Array.isArray(data.peopleChecklist)) throw new Error('people_onboarding unreadable');
    return {
        tracks: data.peopleOnboarding.map(landTrack).filter((t): t is TrackView => t !== null),
        meta: pickListMeta(data.peopleOnboardingMeta),
        next: str(data.peopleOnboardingNext),
        checklist: data.peopleChecklist.map(landItem).filter((i): i is ChecklistItem => i !== null).sort((a, b) => a.position - b.position),
    };
}

/**
 * `people_onboarding?id=` (one open track by its id), landed: the track and how many items the org's checklist holds; null
 * when it is not open (any more). Throws when the answer is not one.
 */
export function landOnboardingTrack(data: unknown): { track: TrackView; checklist: number } | null {
    if (!isObj(data) || !('peopleOnboardingTrack' in data) || !Array.isArray(data.peopleChecklist)) throw new Error('people_onboarding track unreadable');
    if (data.peopleOnboardingTrack === null) return null;
    const track = landTrack(data.peopleOnboardingTrack);
    if (!track) throw new Error('people_onboarding track unreadable');
    return { track, checklist: data.peopleChecklist.map(landItem).filter((i): i is ChecklistItem => i !== null).length };
}

const at = (iso: string | null): number => (iso ? Date.parse(iso) : NaN);

/** The day of probation it is: day 1 on the day it started; null before it starts. */
export function dayOf(track: Pick<TrackView, 'startedAt'>, now: number): number | null {
    const s = at(track.startedAt);
    if (!Number.isFinite(s)) return null;
    return Math.max(0, Math.floor((now - s) / DAY_MS)) + 1;
}

/** The track's length in days, start to end (an extension lengthens it); null when not started. */
export function lengthOf(track: Pick<TrackView, 'startedAt' | 'endsAt'>): number | null {
    const s = at(track.startedAt);
    const e = at(track.endsAt);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
    return Math.max(1, Math.round((e - s) / DAY_MS));
}

export type ReviewState = 'overdue' | 'due' | 'running';

/** Where the review stands: past its end, due within a day, or running. */
export function reviewOf(track: Pick<TrackView, 'endsAt'>, now: number): ReviewState {
    const e = at(track.endsAt);
    if (!Number.isFinite(e)) return 'running';
    if (now >= e) return 'overdue';
    return e - now <= DAY_MS ? 'due' : 'running';
}

export const REVIEW_WORDS: Readonly<Record<Exclude<ReviewState, 'running'>, string>> = Object.freeze({
    overdue: 'Review overdue',
    due: 'Review due today',
});

/** The ring's colour: no sponsor or past its end is risk, due is warn, anything else ok. */
export function toneOf(track: TrackView, now: number): 'ok' | 'warn' | 'risk' {
    const review = reviewOf(track, now);
    if (track.sponsorUserId === null || review === 'overdue') return 'risk';
    return review === 'due' ? 'warn' : 'ok';
}

/** How many of the org's live items the track has ticked (a tick of an archived item no longer counts). */
export function ticksOf(track: Pick<TrackView, 'tickedItemIds'>, checklist: readonly ChecklistItem[]): number {
    const live = new Set(checklist.map((i) => i.id));
    return new Set(track.tickedItemIds.filter((t) => live.has(t))).size;
}

/** The started tracks, most pressing first: the earliest end, then the earliest start. */
export function pressing(tracks: readonly TrackView[]): TrackView[] {
    return tracks.filter((t) => t.startedAt !== null).sort((a, b) => (at(a.endsAt) - at(b.endsAt)) || (at(a.startedAt) - at(b.startedAt)) || a.id.localeCompare(b.id));
}

/** The focal card's track: the one chosen while it is still listed, else the most pressing; none when nothing started. */
export function focalOf(tracks: readonly TrackView[], chosen: string | null): TrackView | null {
    const started = pressing(tracks);
    return started.find((t) => t.id === chosen) ?? started[0] ?? null;
}

/** A started row's line: "Day 8 · no sponsor assigned · checklist 2 of 4" (the sponsor named when there is one). */
export function rowLine(track: TrackView, now: number, sponsorName: string | null, checklist: readonly ChecklistItem[]): string[] {
    const parts: string[] = [];
    const day = dayOf(track, now);
    if (day !== null) parts.push(`Day ${day}`);
    parts.push(track.sponsorUserId === null ? 'no sponsor assigned' : `sponsor ${sponsorName ?? 'a member'}`);
    if (checklist.length > 0) parts.push(`checklist ${ticksOf(track, checklist)} of ${checklist.length}`);
    return parts;
}

/** Extend is offered once: never on a track already extended. */
export const extendOffered = (track: Pick<TrackView, 'extendedAt' | 'startedAt'>): boolean => track.startedAt !== null && track.extendedAt === null;

export type Verdict = 'confirm' | 'extend' | 'part_ways';

/** Each verdict's button and what it does, said before the click. */
export const VERDICT_WORDS: Readonly<Record<Verdict, { label: string; title: string; consequence: string }>> = Object.freeze({
    confirm: { label: 'Confirm as full member', title: 'Confirm them', consequence: 'Probation ends and they are a full member. They and their sponsor are told.' },
    extend: { label: 'Extend once', title: 'Extend probation', consequence: "Probation runs on by the org's probation length. It is extended once only: the next verdict is confirm or part ways." },
    part_ways: { label: 'Part ways', title: 'Part ways', consequence: 'They leave the org and their record stays.' },
});

/** Who runs onboarding: every act on the page (start, sponsor, verdicts) is People Ops' manager rung's. */
export const MANAGE_ONBOARDING = 'hr:manager';

/** The header's facts: how many are in the track and how many reviews are due (a floor when more pages). */
export function onboardingFacts(tracks: readonly TrackView[], more: boolean, now: number): Fact[] {
    const started = tracks.filter((t) => t.startedAt !== null);
    const due = started.filter((t) => reviewOf(t, now) !== 'running').length;
    const plus = more ? '+' : '';
    const facts: Fact[] = [`${started.length}${plus} in track`];
    if (due > 0) facts.push({ text: `${due}${plus} due`, tone: 'warn' });
    return facts;
}

/** The verdict's reason: required, at most this long (hr:probation_verdict's bound). */
export const VERDICT_REASON_LIMIT = 500;

/** The sponsor's word: at most this long (hr:write_sponsor_word's bound, 059's CHECK). */
export const SPONSOR_WORD_LIMIT = 500;
