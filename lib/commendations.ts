// =============================================================================
// A commendation's citation, one rule for both sides
// =============================================================================
// Pure: no imports, safe in the browser and on the server. The award forms count against the same
// cap and refuse in the same words the server does (lib/db/system.ts awardCommendation /
// bulkAwardCommendation call citationOf), so a form never offers a Save the server would refuse.
//
// user_commendations.reason is NOT NULL: a blank citation used to reach the insert, fail there and
// be counted as "skipped" (bulk) or vanish (single). It is refused in words before any write, and an
// over-long one is refused, never truncated.

export const COMMENDATION_CITATION_MAX = 500;
export const CITATION_REQUIRED = 'A commendation needs a citation.';
export const CITATION_TOO_LONG = `A citation is at most ${COMMENDATION_CITATION_MAX} characters.`;
/** The award forms' help line under the Citation field. */
export const CITATION_HELP = 'The member reads this, signed with your name.';

const NUL = String.fromCharCode(0);
const isLoneSurrogate = (ch: string): boolean => {
    const c = ch.charCodeAt(0);
    return ch.length === 1 && c >= 0xd800 && c <= 0xdfff;
};

/** The citation as it is stored: trimmed, NUL and unpaired surrogates dropped (Postgres text holds neither). */
const cleanCitation = (raw: string): string =>
    Array.from(raw.split(NUL).join('')).filter((ch) => !isLoneSurrogate(ch)).join('').trim();

/** Characters as the server counts them (char_length: code points, after the clean-up). */
export const citationLength = (raw: string): number => Array.from(cleanCitation(raw)).length;

/** Why a draft citation would be refused, in the server's words; null when it would be accepted. */
export function citationProblem(raw: unknown): string | null {
    if (typeof raw !== 'string') return CITATION_REQUIRED;
    const text = cleanCitation(raw);
    if (text.length === 0) return CITATION_REQUIRED;
    if (Array.from(text).length > COMMENDATION_CITATION_MAX) return CITATION_TOO_LONG;
    return null;
}

/**
 * The citation as it is stored. Blank or over the cap is REFUSED (throws the sentence), never
 * truncated. The server's gate; the forms ask citationProblem first.
 */
export function citationOf(raw: unknown): string {
    const problem = citationProblem(raw);
    if (problem !== null) throw new Error(problem);
    return cleanCitation(raw as string);
}
