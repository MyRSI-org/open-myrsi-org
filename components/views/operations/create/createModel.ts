/**
 * The create page's form, pure; its state, a template's pre-fill, the checklist it shows, the refusals
 * it says before asking the server, and the one payload operation:create takes.
 *
 * Canon 9e / canvas 1i: template first, three steps. Everything a template fills stays editable and
 * nothing it fills is hidden. The checklist that refuses a publish is the server's own
 * (lib/operations/checklist.ts): the page draws the same lines and says the same words first.
 */
import {
    OperationType,
    type CommsPlanEntry, type CommsProvider, type OperationPayoutMode, type OperationTemplate, type OperationTemplatePhase,
} from '../../../../types';
import { checklistGaps, notReadyWords, operationChecklist, type OperationChecklistItem, type OperationChecklistPurpose } from '../../../../lib/operations/checklist';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { joinCodeProblem } from '../../../../lib/operations/joinCode';
import { PAYOUT_MODE_LABELS, PAYOUT_MODE_NOTES, SETTABLE_PAYOUT_MODES } from '../../../../lib/operations/payoutModes';
import { zonedParts } from '../../../../lib/operations/lanes';
import {
    SERIES_WORDS, ruleWords, seriesRuleOf, seriesRuleProblem, viewerSeriesZone, type SeriesEveryWeeks,
} from '../../../../lib/opSeries';

export type CreateStep = 'template' | 'when' | 'need';
export const CREATE_STEPS: ReadonlyArray<{ key: CreateStep; label: string }> = Object.freeze([
    { key: 'template', label: 'Template' },
    { key: 'when', label: 'When and where' },
    { key: 'need', label: 'What you need' },
]);

/** Who can see it: everyone in the org, members cleared to a level, or only with the code. */
export type Visibility = 'everyone' | 'clearance' | 'code';

export interface SeatDraft { key: string; label: string; role: string; requiredCertificationId?: number }
export interface ElementDraft { key: string; label: string; shipId?: number; seats: SeatDraft[]; requiredCertificationId?: number }
export interface NetDraft { key: string; label: string; provider: CommsProvider | ''; channel: string; base?: CommsPlanEntry }

export interface CreateDraft {
    /** The template picked, null for "From scratch"; undefined until one or the other is chosen. */
    templateId: number | null | undefined;
    name: string;
    type: OperationType;
    mission: string;
    situation: string;
    roe: string;
    /** The start, as the viewer's wall clock in their zone: 'YYYY-MM-DD' and 'HH:MM'. */
    date: string;
    time: string;
    durationMins: number;
    locationText: string;
    visibility: Visibility;
    clearanceLevel: number;
    joinCode: string;
    allies: string[];
    deputies: number[];
    elements: ElementDraft[];
    nets: NetDraft[];
    split: OperationPayoutMode;
    phases: OperationTemplatePhase[];
    tracksUec: boolean;
    discordEvent: boolean;
    discordAnnounce: boolean;
    discordChannelId: string;
    discordStartNotice: boolean;
    /** Repeats. 0 is Never; a series starts only when the wizard ends in Publish. */
    repeatEvery: RepeatEvery;
    /** "N times", as typed. */
    repeatTimes: string;
}

/** 0 is Never, else the series' rhythm in weeks. */
export type RepeatEvery = 0 | SeriesEveryWeeks;

/** The wizard's Repeats, and the header's Make this repeat without the first. */
export const REPEAT_OPTIONS: ReadonlyArray<{ value: RepeatEvery; label: string }> = Object.freeze([
    { value: 0, label: 'Never' }, { value: 1, label: 'Every week' }, { value: 2, label: 'Every 2 weeks' }, { value: 4, label: 'Every 4 weeks' },
]);

/** What the times field opens on. */
export const REPEAT_FIRST_TIMES = '8';

/** A whole number as typed; anything else is no number, and the rule's own refusal says so. */
export const repeatTimesOf = (text: string): number => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** A code or an ally means no series (the server refuses both in words), so Repeats is not offered at all. */
export const repeatOffered = (d: Pick<CreateDraft, 'visibility' | 'allies'>): boolean => d.visibility !== 'code' && d.allies.length === 0;

let keySeq = 0;
export const newKey = (): string => `k${(++keySeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const DURATIONS: ReadonlyArray<{ mins: number; label: string }> = Object.freeze([
    { mins: 30, label: '30 minutes' }, { mins: 60, label: '1 hour' }, { mins: 90, label: '1 hour 30' },
    { mins: 120, label: '2 hours' }, { mins: 180, label: '3 hours' }, { mins: 240, label: '4 hours' },
    { mins: 360, label: '6 hours' }, { mins: 480, label: '8 hours' },
]);

/**
 * The split: the four an officer may pick, in the pass's order, with the debrief's own words and notes
 * (lib/operations/payoutModes.ts keeps them for both pickers).
 */
export const SPLIT_OPTIONS: ReadonlyArray<{ value: OperationPayoutMode; label: string; note: string }> = Object.freeze(
    SETTABLE_PAYOUT_MODES.map((m) => ({ value: m, label: PAYOUT_MODE_LABELS[m], note: PAYOUT_MODE_NOTES[m] })),
);

/** The wizard's line under the split: the split's note, and that nobody is paid until the treasury settles it. */
export function splitNoteOf(mode: OperationPayoutMode): string {
    return `${PAYOUT_MODE_NOTES[mode]} Nobody is paid until the treasury settles it.`;
}

export function emptyDraft(): CreateDraft {
    return {
        templateId: undefined,
        name: '', type: OperationType.PvE, mission: '', situation: '', roe: '',
        date: '', time: '', durationMins: 120, locationText: '',
        visibility: 'everyone', clearanceLevel: 1, joinCode: '',
        allies: [], deputies: [],
        elements: [], nets: [], split: 'equal', phases: [],
        tracksUec: false,
        discordEvent: false, discordAnnounce: false, discordChannelId: '', discordStartNotice: false,
        repeatEvery: 0, repeatTimes: REPEAT_FIRST_TIMES,
    };
}

/** The start the centre's calendar hands the create page: a day, and a time when a slot was picked. */
export interface CreateStart { date: string; time: string }
let stagedStart: CreateStart | null = null;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** Staged by the calendar just before it opens the create page; anything not a real date and time is dropped. */
export function stageCreateStart(start: { date: string; time?: string } | null): void {
    stagedStart = start && DATE_RE.test(start.date)
        ? { date: start.date, time: start.time && TIME_RE.test(start.time) ? start.time : '' }
        : null;
}
/** Read without clearing (a state initialiser may run twice); the page clears it once mounted. */
export const peekCreateStart = (): CreateStart | null => stagedStart;
export function clearCreateStart(): void {
    stagedStart = null;
}

/** A blank element ("Element 2") with one seat. */
export function blankElement(index: number): ElementDraft {
    return { key: newKey(), label: `Element ${index + 1}`, seats: [{ key: newKey(), label: 'Seat 1', role: '' }] };
}

export function blankNet(): NetDraft {
    return { key: newKey(), label: '', provider: 'op_radio', channel: '' };
}

/**
 * A template's pre-fill: its ROE, its comms plan, its elements and seats, and its phases (sent as the operation's inline phases,
 * so an edit here is what the operation gets). "From scratch" (null) fills nothing and clears what a template filled. A
 * certificate the org no longer has (a template outlives its catalogue, the JSON holds no key) is left behind, as the slot's own
 * key is unlinked when one is deleted; the server refuses it otherwise.
 */
export function applyTemplate(draft: CreateDraft, tpl: OperationTemplate | null, certificates?: ReadonlySet<number>): CreateDraft {
    if (!tpl) {
        return { ...draft, templateId: null, roe: '', nets: [], elements: [], phases: [] };
    }
    const p = tpl.payload ?? { phases: [] };
    const kept = (id: number | undefined) => (id !== undefined && (!certificates || certificates.has(id)) ? { requiredCertificationId: id } : {});
    return {
        ...draft,
        templateId: tpl.id,
        name: draft.name || tpl.name,
        roe: p.roe ?? '',
        nets: (p.commsPlan ?? []).map((entry) => ({
            key: newKey(),
            label: entry.label ?? entry.channel ?? entry.purpose ?? '',
            provider: entry.provider ?? '',
            channel: entry.channel ?? entry.frequency ?? '',
            base: entry,
        })),
        elements: (p.elements ?? []).map((el) => ({
            key: newKey(),
            label: el.label,
            ...(el.shipId ? { shipId: el.shipId } : {}),
            ...kept(el.requiredCertificationId),
            seats: (el.seats ?? []).map((s) => ({ key: newKey(), label: s.label, role: s.role ?? '', ...kept(s.requiredCertificationId) })),
        })),
        phases: p.phases ?? [],
    };
}

/** What a template brings, in one line ("4 phases · 12 seats · MED-NET"). */
export function templateSummary(tpl: OperationTemplate): string {
    const p = tpl.payload ?? { phases: [] };
    const seats = seatCountOf((p.elements ?? []).map((e) => ({ key: '', label: e.label, seats: (e.seats ?? []).map((s) => ({ key: '', label: s.label, role: '' })) })));
    const parts = [
        p.phases?.length ? `${p.phases.length} phase${p.phases.length === 1 ? '' : 's'}` : null,
        seats ? `${seats} seat${seats === 1 ? '' : 's'}` : null,
        p.commsPlan?.[0]?.label ?? p.commsPlan?.[0]?.channel ?? null,
        p.roe ? 'ROE' : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'Phases only';
}

/** Seats a member can claim, as the server counts them: each seat, and an element with none is one seat. */
export function seatCountOf(elements: readonly ElementDraft[]): number {
    return elements.reduce((n, e) => n + Math.max(1, e.seats.length), 0);
}

const named = (n: NetDraft) => n.label.trim().length > 0 || n.channel.trim().length > 0;

// ── Time ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The instant a wall-clock time in a zone names ('2026-10-14', '20:00' in Europe/London → its UTC
 * ISO string). Two passes of the zone's offset settle a time next to a daylight-saving change. Null for
 * an incomplete or impossible entry.
 */
export function wallTimeToIso(date: string, time: string, timeZone?: string | null): string | null {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const t = /^(\d{2}):(\d{2})$/.exec(time);
    if (!d || !t) return null;
    const [y, mo, da, h, mi] = [Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2])];
    if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59) return null;
    const wall = Date.UTC(y, mo - 1, da, h, mi);
    const offsetAt = (ms: number) => {
        const p = zonedParts(ms, timeZone);
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms;
    };
    let guess = wall - offsetAt(wall);
    guess = wall - offsetAt(guess);
    return Number.isFinite(guess) ? new Date(guess).toISOString() : null;
}

/**
 * A typed 24-hour time as 'HH:MM': "2000" and "20.00" are 20:00, "9:5" is 09:05. Anything that is not a
 * time is left as typed (the start then stays unset, and the checklist says so).
 */
export function normalizeClock(raw: string): string {
    const t = raw.trim();
    const m = /^(\d{1,2})[:.h]?(\d{2})$/.exec(t) ?? /^(\d{1,2}):(\d)$/.exec(t);
    if (!m) return t;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return t;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** The draft's window as instants (null when the start is not set). */
export function windowOf(draft: Pick<CreateDraft, 'date' | 'time' | 'durationMins'>, timeZone?: string | null): { start: string | null; end: string | null } {
    const start = wallTimeToIso(draft.date, draft.time, timeZone);
    if (!start) return { start: null, end: null };
    return { start, end: new Date(Date.parse(start) + draft.durationMins * 60_000).toISOString() };
}

// ── The checklist and the refusals ───────────────────────────────────────────────────────────────

/** The publish checklist over the form (the server's own lines and order). */
export function draftChecklist(draft: CreateDraft, purpose: OperationChecklistPurpose, timeZone?: string | null): OperationChecklistItem[] {
    return operationChecklist({
        scheduledStart: windowOf(draft, timeZone).start,
        description: draft.mission,
        seatCount: seatCountOf(draft.elements),
        commsPlanCount: draft.nets.filter(named).length,
        payoutMode: draft.split,
    }, purpose);
}

export type CreateIntent = 'draft' | 'publish' | 'goLive';

/**
 * What stops this save before it reaches the server, in the member's words, or null. A draft needs a
 * name (and a code when only the code opens it); publishing and going live also need the checklist's
 * blocking lines — the same refusal the server would give.
 */
export function createRefusal(draft: CreateDraft, intent: CreateIntent, nowMs: number, timeZone?: string | null): string | null {
    if (!draft.name.trim()) return 'Name the operation.';
    if (draft.visibility === 'code' && !draft.joinCode.trim()) return 'Set the code members will need.';
    if (draft.visibility === 'code') { const weak = joinCodeProblem(draft.joinCode); if (weak) return weak; }
    if (intent === 'draft') return null;
    const gaps = checklistGaps(draftChecklist(draft, intent, timeZone));
    if (gaps.length) return notReadyWords(intent, gaps);
    if (intent === 'publish' && draft.discordEvent) {
        const { start } = windowOf(draft, timeZone);
        if (start && Date.parse(start) <= nowMs) return 'A Discord event needs a start in the future.';
    }
    if (intent === 'publish' && draft.repeatEvery !== 0 && repeatOffered(draft)) {
        const { start, end } = windowOf(draft, timeZone);
        const problem = seriesRuleProblem({ startIso: start, endIso: end, timeZone: viewerSeriesZone(timeZone), everyWeeks: draft.repeatEvery, occurrences: repeatTimesOf(draft.repeatTimes) });
        if (problem) return problem;
        if (start && Date.parse(start) <= nowMs) return SERIES_WORDS.startPassed;
    }
    return null;
}

// ── Repeats ─────────────────────────────────────────────────────────────────────────────────

export interface RepeatAsk { everyWeeks: SeriesEveryWeeks; occurrences: number; timeZone: string }

/** What operation:make_series is asked once the publish has landed; null for Never, or when a code or an ally rule a series out. */
export function repeatAskOf(draft: CreateDraft, timeZone?: string | null): RepeatAsk | null {
    if (draft.repeatEvery === 0 || !repeatOffered(draft)) return null;
    const zone = viewerSeriesZone(timeZone);
    return zone ? { everyWeeks: draft.repeatEvery, occurrences: repeatTimesOf(draft.repeatTimes), timeZone: zone } : null;
}

/** The series' line as members will read it, "Every Tue 20:00 · 8 left"; null with nothing to say yet. */
export function repeatLineOf(rule: { startIso: string | null; endIso?: string | null; timeZone: string | null | undefined; everyWeeks: number; occurrences: number }): string | null {
    if (seriesRuleProblem(rule) !== null) return null;
    return `${ruleWords(seriesRuleOf(rule))} · ${rule.occurrences} left`;
}

// ── The payload ──────────────────────────────────────────────────────────────────────────────────

/** The one call: operation:create with the order, the seats, the deputies and the intent. */
export function createPayload(draft: CreateDraft, intent: CreateIntent, timeZone?: string | null): Record<string, unknown> {
    const { start, end } = windowOf(draft, timeZone);
    const elements = draft.elements.slice(0, OPERATION_TEXT_LIMITS.elements).map((e) => ({
        label: e.label.trim(),
        ...(e.shipId ? { shipId: e.shipId } : {}),
        // An element with seats is a ship: only a seat names a certificate.
        ...(e.seats.length === 0 && e.requiredCertificationId ? { requiredCertificationId: e.requiredCertificationId } : {}),
        seats: e.seats.slice(0, OPERATION_TEXT_LIMITS.seatsPerElement).map((s) => ({
            label: s.label.trim(),
            ...(s.role.trim() ? { role: s.role.trim() } : {}),
            ...(s.requiredCertificationId ? { requiredCertificationId: s.requiredCertificationId } : {}),
        })),
    }));
    const commsPlan: CommsPlanEntry[] = draft.nets.filter(named).map((n) => ({
        ...(n.base?.id ? { id: n.base.id } : {}),
        ...(n.base?.purpose ? { purpose: n.base.purpose } : {}),
        label: n.label.trim() || n.channel.trim(),
        ...(n.provider ? { provider: n.provider } : {}),
        ...(n.channel.trim() ? { channel: n.channel.trim() } : {}),
    }));
    const payload: Record<string, unknown> = {
        name: draft.name.trim(),
        type: draft.type,
        description: draft.mission.trim(),
        situation: draft.situation.trim() || null,
        roe: draft.roe.trim() || null,
        scheduledStart: start,
        scheduledEnd: end,
        locationText: draft.locationText.trim() || undefined,
        isSpecial: draft.visibility === 'code',
        joinCode: draft.visibility === 'code' ? draft.joinCode.trim() : undefined,
        clearanceLevel: draft.visibility === 'clearance' ? draft.clearanceLevel : 0,
        isTraining: draft.type === OperationType.Training,
        tracksUec: draft.tracksUec,
        isJoint: draft.allies.length > 0,
        alliedOrgIds: draft.allies,
        deputies: draft.deputies,
        elements,
        commsPlan,
        payoutMode: draft.split,
        createDiscordEvent: intent === 'publish' && draft.discordEvent,
        postDiscordAnnouncement: draft.discordAnnounce && !!draft.discordChannelId,
        discordAnnouncementChannelId: draft.discordAnnounce && draft.discordChannelId ? draft.discordChannelId : undefined,
        discordStartNotice: draft.discordStartNotice,
    };
    if (draft.phases.length) payload.inlinePhases = { phases: draft.phases };
    if (typeof draft.templateId === 'number') payload.templateId = draft.templateId;
    if (intent === 'publish') payload.publish = true;
    if (intent === 'goLive') payload.goLive = true;
    return payload;
}
