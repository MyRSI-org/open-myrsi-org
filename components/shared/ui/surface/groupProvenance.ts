// =============================================================================
// GroupProvenance's words: four states and never a fifth, at desk and phone width. The kit part is GroupProvenance in
// Provenance.tsx.
// =============================================================================

/** The four states a group answers in. */
export type GroupProvenanceState = 'server' | 'recent' | 'failed' | 'off';

/** The words, desk and phone (27l). The line draws them in mono capitals; the text stays sentence case for a reader. */
export const GROUP_PROVENANCE_WORDS: Readonly<Record<GroupProvenanceState, { desk: string; phone: string }>> = Object.freeze({
    server: { desk: 'Searched on the server', phone: 'Server' },
    recent: { desk: 'Recent records only', phone: 'Recent only' },
    failed: { desk: 'Did not answer', phone: 'No answer' },
    off: { desk: 'Not switched on', phone: 'Off' },
});

/** A group cut at its cap with a further readable row proved: never a total. */
export const groupCappedWords = (cap: number): string => `First ${cap} shown, more match`;

/** A group not answered yet. */
export const GROUP_PENDING_WORDS = 'Searching';
