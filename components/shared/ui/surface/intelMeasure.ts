/**
 * The pure words and measures behind the Intelligence kit parts; the threat words (StandingMark), the confidence steps
 * (ConfidencePips), a subject's id and address (SubjectChip), and where each segment of a window or a decay path sits on
 * the WindowRail. No React; the components draw these and the tests hold them.
 *
 * The words are the subject's, one per subject for the whole org: nothing here takes a reader.
 */

/** The six threat words, worst first. */
export const STANDING_KEYS = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'] as const;
export type StandingKey = typeof STANDING_KEYS[number];

/** The six words as they are written (sentence case; the mark sets them in capitals). */
export const STANDING_WORDS: Readonly<Record<StandingKey, string>> = Object.freeze({
    hostile: 'Hostile', caution: 'Caution', watch: 'Watch', unknown: 'Unknown', clear: 'Clear', trusted: 'Trusted',
});

/** The word for a reading that could not be taken. Never "Unknown", which is a verdict. */
export const NOT_CHECKED_WORD = 'Not checked';

export const isStandingKey = (v: unknown): v is StandingKey => typeof v === 'string' && (STANDING_KEYS as readonly string[]).includes(v);

/** The word a value reads as: one of the six for a key the mark knows, else "Not checked". */
export const standingWord = (v: unknown): string => (isStandingKey(v) ? STANDING_WORDS[v] : NOT_CHECKED_WORD);

/** The six standings' hues: the status hues plus caution, the orange only Caution wears, and dim, Unknown's quieter grey. */
export type StandingHue = 'risk' | 'caution' | 'warn' | 'dim' | 'neutral' | 'info' | 'ok';

/**
 * Each threat word its own hue: Hostile risk, Caution the caution orange, Watch warn, Unknown dim (the quieter grey 1a draws, kept apart from Clear's blue, which shares its lightness), Clear
 * info (blue), Trusted ok. Keyed by the standing KEY, not looked up in the status vocabulary: the vocabulary's words are shared across modules and two of these mean something else elsewhere
 * ("Clear" is a hull that passes Fleet's readiness tests, ok; "Caution" names a caution note's level, Caution / High / Extreme), so the threat assessment keeps its own map and no other
 * module's word changes hue. Every standing dot is solid; "Not checked" (no key) is neutral (mute) with a dashed ring (StandingMark), never one of the six.
 */
export const STANDING_HUE: Readonly<Record<StandingKey, StandingHue>> = Object.freeze({
    hostile: 'risk', caution: 'caution', watch: 'warn', unknown: 'dim', clear: 'info', trusted: 'ok',
});

/** The text utility each standing hue is drawn with (neutral is the quiet ink, mute), shared by every part that says a word. */
export const STANDING_TEXT: Readonly<Record<StandingHue, string>> = Object.freeze({
    risk: 'text-risk', caution: 'text-caution', warn: 'text-warn', dim: 'text-dim', neutral: 'text-mute', info: 'text-info', ok: 'text-ok',
});

/** The hue a value wears: its standing's for a key the mark knows, else neutral (Not checked). */
export const standingHue = (v: unknown): StandingHue => (isStandingKey(v) ? STANDING_HUE[v] : 'neutral');

/** A linked subject chip's name: what it says, in order (the handle, its threat word, then its classification when asked). */
export function subjectChipName(
    subject: { readonly handle: string; readonly standing?: unknown; readonly classification?: string | null },
    withClassification: boolean,
): string {
    const parts = [subject.handle];
    if (subject.standing !== undefined) parts.push(standingWord(subject.standing));
    if (withClassification && subject.classification) parts.push(subject.classification);
    return parts.join(', ');
}

/**
 * A classification (or a line holding one) cut into the pieces it may wrap between: after a space, a slash or a closing
 * bracket, and before an opening one ("CONFIDENTIAL ", "(NOFORN/", "SEC)"). Joined, the pieces are the text exactly; a
 * marking is wrapped at its seams, never cut.
 */
export function markingBreaks(text: string): string[] {
    return text.split(/(?<=[\s/)])|(?=\()/).filter((p) => p !== '');
}

/** The same pieces, each with where it starts in the text (a stable key for a drawn piece). */
export function markingPieces(text: string): Array<{ text: string; from: number }> {
    const out: Array<{ text: string; from: number }> = [];
    let from = 0;
    for (const piece of markingBreaks(text)) {
        out.push({ text: piece, from });
        from += piece.length;
    }
    return out;
}

/** The four confidence steps, filling one to four pips. */
export const CONFIDENCE_STEPS = ['unconfirmed', 'single_source', 'corroborated', 'confirmed'] as const;
export type ConfidenceStep = typeof CONFIDENCE_STEPS[number];

export const CONFIDENCE_WORDS: Readonly<Record<ConfidenceStep, string>> = Object.freeze({
    unconfirmed: 'Unconfirmed', single_source: 'Single source', corroborated: 'Corroborated', confirmed: 'Confirmed',
});
/** Nothing on file: no pip filled. */
export const NO_RECORD_WORD = 'No record';
export const CONFIDENCE_PIPS = 4;

export const isConfidenceStep = (v: unknown): v is ConfidenceStep => typeof v === 'string' && (CONFIDENCE_STEPS as readonly string[]).includes(v);

/** The pips a value fills: 1 to 4 for a step, 0 for no record, null for anything else (not checked: no pips drawn). */
export function confidenceFill(v: unknown): number | null {
    if (isConfidenceStep(v)) return CONFIDENCE_STEPS.indexOf(v) + 1;
    return v === 'none' ? 0 : null;
}

/** The word a value reads as. */
export function confidenceWord(v: unknown): string {
    if (isConfidenceStep(v)) return CONFIDENCE_WORDS[v];
    return v === 'none' ? NO_RECORD_WORD : NOT_CHECKED_WORD;
}

const SUBJECT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A subject's id on file is a uuid; anything else (a handle, a blob) is not an id. */
export const isSubjectId = (v: unknown): v is string => typeof v === 'string' && SUBJECT_ID_RE.test(v);

/** The subject's address (lib/addressable.ts, kind `subject`): an id, never a handle. */
export const subjectHref = (id: string): string => `?view=intel&subject=${id.toLowerCase()}`;

export interface RailSegmentInput {
    readonly key: string;
    /** ISO instant the segment ends at. Each segment starts where the one before it ended (the first at `startsAt`). */
    readonly endsAt: string;
}

export interface RailPart {
    readonly key: string;
    /** Instants, ms. */
    readonly from: number;
    readonly to: number;
    /** The segment's share of the rail, 0 to 100. */
    readonly widthPct: number;
    /** How much of THIS segment has run by now, 0 to 100. */
    readonly runPct: number;
}

export interface RailMeasure {
    readonly parts: readonly RailPart[];
    /** Where now sits on the whole rail, 0 to 100; null when now is before the start or after the end (not drawn). */
    readonly nowPct: number | null;
    /** Before the first segment starts, inside the rail, or past its end. */
    readonly state: 'before' | 'running' | 'over';
    /** The segment now falls in (its key), or null outside the rail. */
    readonly current: string | null;
}

const clampPct = (n: number): number => Math.min(100, Math.max(0, n));

/**
 * The rail's parts. A segment whose end is not a date, or not after the one before it, is left out (a rail never draws
 * a segment of negative length); a rail with nothing left is empty and has no now.
 */
export function railMeasure(startsAt: string, segments: readonly RailSegmentInput[], now: number): RailMeasure {
    const start = Date.parse(startsAt);
    if (!Number.isFinite(start)) return { parts: [], nowPct: null, state: 'over', current: null };
    const spans: Array<{ key: string; from: number; to: number }> = [];
    let edge = start;
    for (const s of segments) {
        const to = Date.parse(s.endsAt);
        if (!Number.isFinite(to) || to <= edge) continue;
        spans.push({ key: s.key, from: edge, to });
        edge = to;
    }
    if (spans.length === 0) return { parts: [], nowPct: null, state: 'over', current: null };
    const end = edge;
    const total = end - start;
    const parts = spans.map((p) => ({
        key: p.key,
        from: p.from,
        to: p.to,
        widthPct: ((p.to - p.from) / total) * 100,
        runPct: clampPct(((now - p.from) / (p.to - p.from)) * 100),
    }));
    const okNow = Number.isFinite(now);
    const state: RailMeasure['state'] = !okNow || now >= end ? 'over' : now < start ? 'before' : 'running';
    const current = state === 'running' ? (spans.find((p) => now >= p.from && now < p.to)?.key ?? null) : null;
    return { parts, nowPct: state === 'running' ? clampPct(((now - start) / total) * 100) : null, state, current };
}

const DAY_MS = 86_400_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function formatterIn(timeZone: string | undefined, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    try {
        return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone });
    } catch {
        // A zone the runtime does not know reads in the runtime's own zone, never a thrown render.
        return new Intl.DateTimeFormat('en-GB', opts);
    }
}

/** The day, month (1 to 12) and year of an instant in a zone. */
function dayIn(ms: number, timeZone: string | undefined): { day: number; month: number; year: number } {
    const parts = formatterIn(timeZone, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(ms);
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    return { day: n('day'), month: n('month'), year: n('year') };
}

/**
 * When a rail's segment starts or ends, as its label says it: within a day of now the 24-hour time ("14:41", beside the
 * module's 24-hour clock), else the day and month ("23 Sep"), with the year only when it is not this year ("4 Jan 2027").
 * Never a two-digit year (it reads as a day) and never a 12-hour clock. In the reader's zone when one is given.
 */
export function railWhen(ms: number, now: number, timeZone?: string | null): string {
    if (!Number.isFinite(ms)) return '';
    const tz = timeZone && timeZone.trim() !== '' ? timeZone : undefined;
    if (Number.isFinite(now) && Math.abs(ms - now) < DAY_MS) {
        return formatterIn(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
    }
    const d = dayIn(ms, tz);
    const head = `${d.day} ${MONTHS[d.month - 1] ?? ''}`;
    return Number.isFinite(now) && dayIn(now, tz).year === d.year ? head : `${head} ${d.year}`;
}

/** "2d 4h", "3h 12m", "45m", "under a minute": the time left until `to`, at most two units. Null once it has passed. */
export function timeLeftWords(to: string | number, now: number): string | null {
    const end = typeof to === 'number' ? to : Date.parse(to);
    if (!Number.isFinite(end) || !Number.isFinite(now) || end <= now) return null;
    const mins = Math.floor((end - now) / 60_000);
    if (mins < 1) return 'under a minute';
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
    if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
    return `${m}m`;
}

/**
 * The ladder (the Index boards' three-bar mark, a StandingMark variant): how many of its three rungs a word fills. The
 * threat words climb (Watch one, Caution two, Hostile three); Unknown, Clear and Trusted fill none, their word says the rest.
 * Null for anything the mark does not know (Not checked: three hollow rungs, never a verdict).
 */
export const LADDER_RUNGS = 3;
export const STANDING_RUNGS: Readonly<Record<StandingKey, number>> = Object.freeze({
    hostile: 3, caution: 2, watch: 1, unknown: 0, clear: 0, trusted: 0,
});
export const standingRungs = (v: unknown): number | null => (isStandingKey(v) ? STANDING_RUNGS[v] : null);

/** The thresholds a score crosses into each threat word (the server's, lib/intelStanding.ts). */
export interface StandingThresholds { readonly watch: number; readonly caution: number; readonly hostile: number }

export interface StandingScaleMeasure {
    /** The scale's top: Hostile's threshold and two more, the same for every subject so two scales compare. */
    readonly max: number;
    /** Where the score sits, 0 to 100; null when there is no score to place (nothing is drawn, never a 0). */
    readonly scorePct: number | null;
    /** The score is past the scale's top: it is pinned at the end and said in figures. */
    readonly over: boolean;
    /** The four bands under the rule, each from its threshold to the next, as shares of the scale. */
    readonly bands: ReadonlyArray<{ key: 'unknown' | 'watch' | 'caution' | 'hostile'; from: number; fromPct: number; widthPct: number }>;
}

/**
 * The scale the boards draw under a verdict: the score on a fixed rule from 0 to Hostile's threshold and two more, with the
 * bands where Watch, Caution and Hostile start. The rule never grows with the score (its bands would move from one subject
 * to the next and its labels crowd); a score past the top sits at the end and `over` says so. A score below 0 sits at 0
 * (the rule does not draw the trusted side); a score that is not a number is not placed.
 */
export function standingScale(score: number | null | undefined, t: StandingThresholds): StandingScaleMeasure {
    const placed = typeof score === 'number' && Number.isFinite(score) ? score : null;
    const max = Math.max(1, t.hostile + 2);
    const edges: Array<{ key: 'unknown' | 'watch' | 'caution' | 'hostile'; from: number }> = [
        { key: 'unknown', from: 0 }, { key: 'watch', from: t.watch }, { key: 'caution', from: t.caution }, { key: 'hostile', from: t.hostile },
    ];
    const bands = edges.map((e, i) => {
        const to = i + 1 < edges.length ? edges[i + 1].from : max;
        return { key: e.key, from: e.from, fromPct: (e.from / max) * 100, widthPct: (Math.max(0, to - e.from) / max) * 100 };
    });
    return { max, scorePct: placed === null ? null : clampPct((placed / max) * 100), over: placed !== null && placed > max, bands };
}
