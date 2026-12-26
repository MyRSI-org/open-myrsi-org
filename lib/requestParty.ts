// A request's party: the party status a client writes and the other handles they name. ONE rule, both programs: the
// new-request forms (CreateRequestModal, CreateAdHocRequestModal) bound what they send with it, and the server
// (lib/db/requests.ts) refuses anything past it before a row is written. Import-free but for the handle's shape, so the
// browser program holds no server path.
import { RSI_HANDLE_RE } from './rsiHandle.js';

/** The party status at most, in characters (the board reads it on every request it lists). */
export const REQUEST_PARTY_INFO_MAX = 500;
/** The other handles one request names at most. */
export const REQUEST_PARTY_HANDLES_MAX = 10;

export const REQUEST_PARTY_WORDS = Object.freeze({
    infoText: 'The party status is text.',
    infoLong: `Keep the party status to ${REQUEST_PARTY_INFO_MAX} characters.`,
    handlesList: 'Name the party as a list of RSI handles.',
    handleShape: 'An RSI handle is letters, numbers, _ and - only, 60 at most.',
    handlesMany: `Name ${REQUEST_PARTY_HANDLES_MAX} people in the party at most.`,
});

/** A handle as it is checked and stored: trimmed, or null when it is not shaped like an RSI handle. */
export function partyHandleOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    return RSI_HANDLE_RE.test(t) ? t : null;
}

/**
 * The handles a filing names: absent or null is none; otherwise a list of RSI-handle-shaped strings, trimmed and de-duplicated
 * without regard to case (the first spelling kept), REQUEST_PARTY_HANDLES_MAX at most. Answers the words that refuse it, or
 * the list.
 */
export function partyHandlesOf(raw: unknown): { handles: string[] } | { problem: string } {
    if (raw === undefined || raw === null) return { handles: [] };
    if (!Array.isArray(raw)) return { problem: REQUEST_PARTY_WORDS.handlesList };
    // Bounded before the walk: a list far past the cap is refused without reading each entry.
    if (raw.length > REQUEST_PARTY_HANDLES_MAX * 4) return { problem: REQUEST_PARTY_WORDS.handlesMany };
    const seen = new Set<string>();
    const handles: string[] = [];
    for (const item of raw) {
        const h = partyHandleOf(item);
        if (h === null) return { problem: REQUEST_PARTY_WORDS.handleShape };
        const key = h.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        handles.push(h);
    }
    if (handles.length > REQUEST_PARTY_HANDLES_MAX) return { problem: REQUEST_PARTY_WORDS.handlesMany };
    return { handles };
}
