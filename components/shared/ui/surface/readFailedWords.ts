/** The kit's one sentence for a read that failed: it names what could not be read and claims nothing else. */
export const readFailedWords = (what?: string | null): string => (what ? `Couldn't read ${what}.` : "Couldn't read this.");
