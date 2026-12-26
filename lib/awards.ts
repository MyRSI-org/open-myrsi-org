// =============================================================================
// Awards from the debrief; one rule for both sides
// =============================================================================
// Pure: no imports, safe in the browser and on the server. The debrief's panel and the wall count against the same caps
// and refuse in the same words the server does (lib/db/opAwards.ts, lib/db/system.ts).
//
// What a commendation is worth is the org's number: never negative, no upper cap. The column is an int4, so a whole number
// past its end is refused as not a number rather than failing at the insert. A nomination is one line of why.
//
// A citation shows on the member's record to every roster reader, so its prefill never names a withheld operation: an
// operation with a clearance, a marker or a PIN prefills nothing, and the field stays required (lib/commendations.ts).

export const AWARD_RIBBONS = Object.freeze(['accent', 'ok', 'info', 'risk', 'violet'] as const);
export type AwardRibbon = typeof AWARD_RIBBONS[number];

export const NOMINATION_WHY_MAX = 120;
export const AWARD_NAME_MAX = 60;
/** The most members one press awards (bulkAwardCommendation's cap). */
export const AWARD_ISSUE_CAP = 100;
/** The column's own end (integer), not a cap the org meets. */
const REPUTATION_VALUE_END = 2_147_483_647;

export const AWARD_WORDS = Object.freeze({
    ribbon: 'Pick one of the five ribbons.',
    value: 'Member reputation is a whole number, zero or more.',
    name: `An award needs a name of at most ${AWARD_NAME_MAX} characters.`,
    nameTaken: 'An award of that name already exists with another value or ribbon. Reuse it, or name this one differently.',
    why: `A nomination needs a line of why, at most ${NOMINATION_WHY_MAX} characters.`,
    pickAward: 'Name an award or pick one from the catalogue, not both.',
    pickMembers: 'Pick who the award goes to.',
    tooMany: `One press awards at most ${AWARD_ISSUE_CAP} members.`,
    catalogue: 'Adding to the catalogue needs its own permission.',
    /** Never says which id: an answer is no membership oracle. */
    notOurs: "Only your own org's members on this operation can be awarded.",
    nominateNotOurs: "Only your own org's members on this operation's roster can be nominated.",
    nominationGone: 'That nomination is not on this operation.',
    /** The citation field's line on an operation whose prefill is withheld. */
    citationShows: 'This shows on their record.',
    /** No award reaches the one pressing it: a reputation only the member sees is raised by someone else. */
    self: "You can't award yourself. Take your own name off, or ask another award holder.",
    /** Nominating yourself is the same act, one step earlier. */
    selfNominate: "You can't nominate yourself. Ask another officer.",
});

/** What `admin:add_commendation` and `admin:update_commendation` take beyond the catalogue line's words (each refused in words if wrong). */
export interface CommendationValueInput {
    reputationValue?: unknown;
    ribbon?: unknown;
}

/** One line of `admin:list_commendation_values`: Admin's editor, and nobody's bundle. */
export interface CommendationValueRow {
    id: number;
    name: string;
    reputationValue: number;
    ribbon: AwardRibbon;
    catalogued: boolean;
}

// ── What the server answers (the wire's shapes, read by the screens: browser code never imports from server code) ──────

export interface OpAwardNomination {
    id: string;
    memberId: number;
    nominatedBy: number | null;
    why: string;
    createdAt: string;
    /** What the citation field offers when this line is picked; null on a withheld operation. */
    citationPrefill: string | null;
}
export interface OpAwardCatalogueRow {
    id: number;
    name: string;
    description?: string;
    icon?: string;
    imageUrl?: string;
    ribbon: AwardRibbon;
    reputationValue: number;
}
export interface OpIssuedAward {
    id: number;
    memberId: number | null;
    commendationId: number | null;
    name: string | null;
    ribbon: AwardRibbon | null;
    citation: string;
    awardedAt: string;
    awardedBy: number | null;
    reputationValue: number;
}
/** `operation:get_awards`. */
export interface OperationAwards {
    /** False once the debrief has locked: the read stands, nothing can be issued or dropped. */
    open: boolean;
    locksAt: string | null;
    /** Whether Add to the org's catalogue is offered: the viewer also holds admin:config:commendations. */
    mayCatalogue: boolean;
    /** "Operation THRESHER."; null on an operation with a clearance, a marker or a PIN. */
    citationPrefill: string | null;
    nominations: OpAwardNomination[];
    catalogue: OpAwardCatalogueRow[];
    awards: OpIssuedAward[];
}
/** One operation of `ops_awards_pending`. */
export interface AwardsPendingRow {
    operationId: string;
    name: string;
    nominations: number;
    locksAt: string | null;
    closedAt: string | null;
}
/** `operation:issue_awards`. */
export interface IssueAwardsResult {
    awarded: number;
    already: number;
    skipped: number;
    commendationId: number;
    nominationsClosed: number;
    nominationsLeftOpen: boolean;
}

const NUL = String.fromCharCode(0);
const isLoneSurrogate = (ch: string): boolean => {
    const c = ch.charCodeAt(0);
    return ch.length === 1 && c >= 0xd800 && c <= 0xdfff;
};
/** As it is stored: trimmed, NUL and unpaired surrogates dropped (Postgres text holds neither). */
const cleanText = (raw: string): string =>
    Array.from(raw.split(NUL).join('')).filter((ch) => !isLoneSurrogate(ch)).join('').trim();

export const isAwardRibbon = (v: unknown): v is AwardRibbon =>
    typeof v === 'string' && (AWARD_RIBBONS as readonly string[]).includes(v);

/** The ribbon as stored, or the refusal in words. */
export function ribbonOf(raw: unknown): AwardRibbon {
    if (!isAwardRibbon(raw)) throw new Error(AWARD_WORDS.ribbon);
    return raw;
}

/** The value as stored, or the refusal in words: a whole number, zero or more (no cap but the column's own end). */
export function reputationValueOf(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > REPUTATION_VALUE_END) throw new Error(AWARD_WORDS.value);
    return raw;
}

/** A stepper's text as a value; null when it is not a whole number, zero or more (the server's rule is reputationValueOf). */
export function reputationValueFromText(text: string): number | null {
    const t = text.trim();
    if (t.length === 0 || [...t].some((ch) => ch < '0' || ch > '9')) return null;
    const n = Number(t);
    return Number.isInteger(n) && n <= REPUTATION_VALUE_END ? n : null;
}

/** A made award's name as stored, or the refusal in words. */
export function awardNameOf(raw: unknown): string {
    const text = typeof raw === 'string' ? cleanText(raw) : '';
    if (text.length === 0 || Array.from(text).length > AWARD_NAME_MAX) throw new Error(AWARD_WORDS.name);
    return text;
}

/** Why the draft line would be refused, in the server's words; null when it would be accepted. */
export function nominationWhyProblem(raw: unknown): string | null {
    const text = typeof raw === 'string' ? cleanText(raw) : '';
    return text.length === 0 || Array.from(text).length > NOMINATION_WHY_MAX ? AWARD_WORDS.why : null;
}

/** The line as stored (char_length: code points), or the refusal in words. Never truncated. */
export function nominationWhyOf(raw: unknown): string {
    const problem = nominationWhyProblem(raw);
    if (problem !== null) throw new Error(problem);
    return cleanText(raw as string);
}

/** What the prefill rule reads of an operation. */
export interface AwardPrefillSource {
    name: string;
    clearanceLevel?: number | null;
    limitingMarkers?: ReadonlyArray<unknown> | null;
    isSpecial?: boolean | null;
}

/** Whether a citation may be offered for this operation at all: no clearance, no marker, no PIN. */
export function citationPrefillAllowed(op: AwardPrefillSource): boolean {
    return !(op.clearanceLevel ?? 0) && (op.limitingMarkers ?? []).length === 0 && op.isSpecial !== true;
}

/**
 * The citation offered for an award: the nomination's words, else "Operation THRESHER."; null on a withheld operation,
 * which offers nothing (a person still writes one, and the field says it shows on their record). Editable; a person presses
 * Issue. citationOf still holds the result to its own rule.
 */
export function citationPrefillOf(op: AwardPrefillSource, why?: string | null): string | null {
    if (!citationPrefillAllowed(op)) return null;
    const words = typeof why === 'string' ? cleanText(why) : '';
    return words.length > 0 ? words : `Operation ${op.name}.`;
}
