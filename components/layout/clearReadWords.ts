/** What Clear read says after it ran (the bell's foot, the Needs-you page's notices): how many went (the server's count), or nothing to say a number on. */
export function clearedWords(cleared: number | null): string {
    if (cleared === null) return 'Read alerts cleared.';
    if (cleared === 0) return 'No read alerts to clear.';
    return cleared === 1 ? 'Cleared 1 read alert.' : `Cleared ${cleared} read alerts.`;
}

export const CLEAR_READ_FALLBACK = "Couldn't clear read alerts. Try again.";
