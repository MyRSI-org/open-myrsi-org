import type { CaseSource } from '../../../../lib/peopleOps';
import type { PeopleInterviewRow, RecruitmentState } from '../../../../lib/peopleOpsReads';
import type { MonoLabelTone, StageTone } from '../../../shared/ui';
import type { InterviewEntry, PipelineStageView, PriorBanView, RecruitmentRowView } from '../peopleOpsClient';
import type { Fact } from '../shell/peopleOpsShellModel';
import { daysSince } from '../peopleOpsWords';
import { OUTCOME_WORDS } from '../caseFile/caseFileModel';

/**
 * Recruitment's pure parts: the words on a card, a column's alert, the next stage a card moves to, the header's facts, the
 * List's State facet and its words, and the words the Decline and Accept dialogs say before the click. No React, so each
 * rule is tested on its own.
 */

/** Where an applicant came from, as the card says it. */
export const SOURCE_WORDS: Readonly<Record<CaseSource, string>> = Object.freeze({
    discord: 'Discord', public_page: 'Public page', nomination: 'Nomination', walk_in: 'Walk-in', member: 'Member', unknown: 'Unknown',
});
/** The doors a recruiter records for someone they add. */
export const ADD_SOURCES: readonly CaseSource[] = Object.freeze(['discord', 'public_page', 'walk_in', 'unknown']);
/** The Source facet: every door a card can carry. */
export const FACET_SOURCES: readonly CaseSource[] = Object.freeze(['discord', 'public_page', 'nomination', 'walk_in', 'member', 'unknown']);

/** The column's rule, by the stage's type (the org names its stages). */
const STAGE_TONE: Readonly<Record<string, StageTone>> = Object.freeze({
    review: 'ok', screening: 'warn', conversation: 'info', trial: 'accent', decision: 'ok',
});
export const stageTone = (stageType: string): StageTone => STAGE_TONE[stageType] ?? 'neutral';

/** An internal card: a member moving (their own application, or a nomination). It skips screening and takes no seat. */
export const isInternalCard = (row: RecruitmentRowView): boolean => row.card?.source === 'member' || row.card?.source === 'nomination';

/** Whole days the card has waited in its stage (the card's own clock; the case's age where the card is not read). */
export const stageDays = (row: RecruitmentRowView, now: number): number => daysSince(row.card?.stageEnteredAt ?? row.createdAt, now);

/** On hold is an outcome, never a column. */
export const isOnHold = (row: { outcome: string | null }): boolean => row.outcome === 'on_hold';

/**
 * Decided: any outcome but on hold (accepted, declined, withdrawn, closed; with command too, which the Recruitment writers
 * refuse as decided). The List draws it; the board never reads it.
 */
export const isDecided = (row: { outcome: string | null }): boolean => row.outcome !== null && row.outcome !== 'on_hold';

const OUTCOME_TONE: Readonly<Record<string, MonoLabelTone>> = Object.freeze({ accepted: 'ok', declined: 'risk', withdrawn: 'mute', closed: 'mute' });

/** A decided application's outcome where the List draws its stage, in the case file's words, with its tone. */
export function outcomeLabel(outcome: string): { words: string; tone: MonoLabelTone } {
    return { words: OUTCOME_WORDS[outcome] ?? 'Decided', tone: OUTCOME_TONE[outcome] ?? 'mute' };
}

/** The State facet: Any (every application), then these. The board draws the open ones, so On hold and Decided open the List. */
export const STATE_OPTIONS: ReadonlyArray<{ value: RecruitmentState; label: string }> = Object.freeze([
    { value: 'open', label: 'Open' }, { value: 'held', label: 'On hold' }, { value: 'decided', label: 'Decided' },
]);
export const stateOf = (v: unknown): RecruitmentState | null => STATE_OPTIONS.find((o) => o.value === v)?.value ?? null;
/** A state the board cannot draw: its applications are read on the List. */
export const listOnly = (state: RecruitmentState | null): boolean => state === 'held' || state === 'decided';

const LIST_CAPTION: Readonly<Record<RecruitmentState, string>> = Object.freeze({ open: 'Open applications', held: 'Applications on hold', decided: 'Decided applications' });

/** The List's name, by its state (Any is every application). */
export const listCaption = (state: RecruitmentState | null): string => (state === null ? 'Applications' : LIST_CAPTION[state]);

const EMPTY_WORDS: Readonly<Record<RecruitmentState, readonly [string, string]>> = Object.freeze({
    open: ['No open applications.', 'No open applications match.'],
    held: ['No applications on hold.', 'No applications on hold match.'],
    decided: ['No decided applications.', 'No decided applications match.'],
});

/** The List's empty words, by its state; `narrowed` when a search, Opening or Source narrows it too. */
export function listEmptyWords(state: RecruitmentState | null, narrowed: boolean): string {
    const [bare, match] = state === null ? ['No applications.', 'No applications match.'] : EMPTY_WORDS[state];
    return narrowed ? match : bare;
}

/** The stage after this card's, in the org's order: an internal card passes over screening. */
export function nextStageOf(stages: readonly PipelineStageView[], row: RecruitmentRowView): PipelineStageView | null {
    const at = stages.findIndex((s) => s.id === row.stageId);
    if (at < 0) return null;
    const internal = isInternalCard(row);
    return stages.slice(at + 1).find((s) => !(internal && s.stageType === 'screening')) ?? null;
}

/** The card sits in the org's last stage (the decision): its next step is Accept, not a move. */
export const atFinalStage = (stages: readonly PipelineStageView[], row: RecruitmentRowView): boolean =>
    stages.length > 0 && stages[stages.length - 1].id === row.stageId;

/** What is wrong in a column, in words ("1 over 7d"): cards past the stage's typical days. None when the stage sets none. */
export function columnAlert(stage: PipelineStageView, rows: readonly RecruitmentRowView[], now: number): string | undefined {
    if (stage.dueDays === null || stage.dueDays <= 0) return undefined;
    const over = rows.filter((r) => r.stageId === stage.id && !isOnHold(r) && stageDays(r, now) > (stage.dueDays as number)).length;
    return over > 0 ? `${over.toLocaleString('en-GB')} over ${stage.dueDays}d` : undefined;
}

/** The match, as the card's flag says it ("3/4"); null when the card stores none. */
export function matchWords(row: RecruitmentRowView): { text: string; met: boolean } | null {
    const m = row.card?.matchMet;
    const t = row.card?.matchTotal;
    if (typeof m !== 'number' || typeof t !== 'number' || t <= 0) return null;
    return { text: `${m}/${t}`, met: m >= t };
}

const WEEKDAY = (d: Date, timeZone?: string) => d.toLocaleDateString('en-GB', { weekday: 'short', timeZone });
const TIME = (d: Date, timeZone?: string) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
const DAY_MONTH = (d: Date, timeZone?: string) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone });
const dayKey = (d: Date, timeZone?: string) => d.toLocaleDateString('en-CA', { timeZone });

/** "Tonight 20:30", "Today 10:00", "Sat 19:00" (inside a week), "12 Oct 19:00" (later). */
export function slotWords(iso: string, now: number, timeZone?: string): string {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return 'No slot yet';
    const today = new Date(now);
    if (dayKey(at, timeZone) === dayKey(today, timeZone)) {
        const hour = Number(at.toLocaleTimeString('en-GB', { hour: '2-digit', hour12: false, timeZone }));
        return `${hour >= 17 ? 'Tonight' : 'Today'} ${TIME(at, timeZone)}`;
    }
    const days = (at.getTime() - now) / 86_400_000;
    return days > 0 && days < 6 ? `${WEEKDAY(at, timeZone)} ${TIME(at, timeZone)}` : `${DAY_MONTH(at, timeZone)} ${TIME(at, timeZone)}`;
}

/** "panel of 3" when more than the lead sits. */
export const panelWords = (row: Pick<PeopleInterviewRow, 'panelIds'>): string | null =>
    row.panelIds.length > 0 ? `panel of ${row.panelIds.length + 1}` : null;

/**
 * The card's interview line, from the interviews the viewer read: the next open one ("Tonight 20:30 · panel of 2", or "Interview
 * to schedule" with no slot), else the last one done ("Interviewed 11 Sep"). Null when none is in the read (never "no
 * interview": the read is a page).
 */
export function interviewLine(applicationId: string, interviews: readonly InterviewEntry[], now: number, timeZone?: string): string | null {
    const mine = interviews.filter((i): i is PeopleInterviewRow => !i.withheld && i.applicationId === applicationId);
    const open = mine.filter((i) => !i.completedAt);
    if (open.length > 0) {
        const unscheduled = open.find((i) => !i.scheduledAt);
        const next = open.filter((i) => i.scheduledAt).sort((a, b) => Date.parse(a.scheduledAt as string) - Date.parse(b.scheduledAt as string))[0];
        if (next) return [slotWords(next.scheduledAt as string, now, timeZone), panelWords(next)].filter(Boolean).join(' · ');
        if (unscheduled) return 'Interview to schedule';
    }
    const done = mine.filter((i) => i.completedAt).sort((a, b) => Date.parse(b.completedAt as string) - Date.parse(a.completedAt as string))[0];
    return done ? `Interviewed ${DAY_MONTH(new Date(done.completedAt as string), timeZone)}` : null;
}

/** A date as the applicant and the decider read it: "16 Oct 2026" (UTC, as the server's cooldown words). */
export const dateWords = (iso: string | number): string =>
    new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * The card's line where this org lifted a ban on the applicant, "Banned here before, lifted 3 Sep 2026, <why>". The ban's own
 * reason follows only for an `admin:user:ban` holder (`canSeeReason`); the server sends it to no one else.
 */
export function liftedBanWords(ban: PriorBanView, canSeeReason: boolean): string {
    const lifted = `Banned here before, lifted ${dateWords(ban.liftedAt)}${ban.liftReason ? `, ${ban.liftReason}` : ''}`;
    return canSeeReason && ban.reason ? `${lifted}. The ban's reason: ${ban.reason}` : lifted;
}

/**
 * The Accept dialog's capacity line, said before the click. An internal move takes no seat; an applicant with no account
 * yet takes none now; otherwise the seats the org has left, from its member count and limit, or "no limit".
 */
export function capacityWords(opts: { internal: boolean; hasAccount: boolean; count: number | null | undefined; limit: number | null | undefined }): string {
    if (opts.internal) return "They're already a member, so no member seat is taken.";
    if (!opts.hasAccount) return 'They have no account here yet, so no member seat is taken now.';
    if (typeof opts.limit !== 'number' || opts.limit <= 0) return 'They take a member seat. Your organisation has no member limit.';
    if (typeof opts.count !== 'number') return `They take a member seat. Your limit is ${opts.limit.toLocaleString('en-GB')}; the count couldn't be read, so it is checked when you accept.`;
    const spare = Math.max(0, opts.limit - opts.count);
    const used = `${opts.count.toLocaleString('en-GB')} of ${opts.limit.toLocaleString('en-GB')} seats used`;
    return spare === 0
        ? `You have no spare member seats (${used}). Accepting them is refused until one frees up.`
        : `They take one of your ${spare.toLocaleString('en-GB')} spare member ${spare === 1 ? 'seat' : 'seats'} (${used}).`;
}

/** The Decline dialog's cooldown line, said before the click: the date they may apply again, or why it isn't known yet. */
export function cooldownWords(days: number | null, now: number): string {
    if (days === null) return "The organisation's cooldown sets when they may apply again. The date is shown once you decline.";
    if (days === 0) return 'They may apply again whenever they like.';
    return `They may apply again from ${dateWords(now + days * 86_400_000)}.`;
}

/** The header's facts, from the read the page draws; a floor while more rows exist. */
export function recruitmentFacts(rows: readonly RecruitmentRowView[], more: boolean, now: number): Fact[] {
    const open = rows.filter((r) => !isOnHold(r));
    const stale = open.filter((r) => stageDays(r, now) > 7).length;
    return [
        `${open.length.toLocaleString('en-GB')}${more ? '+' : ''} open`,
        ...(stale > 0 ? [{ text: `${stale.toLocaleString('en-GB')}${more ? '+' : ''} over 7 days`, tone: 'warn' as const }] : []),
    ];
}
