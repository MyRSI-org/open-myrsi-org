// Help and feedback, the drawn pieces left (2/2): a notice that lands on the right card. A voicer's "has moved" opens What's coming
// on that card (`?view=whats-coming&card=<thread id>`), "was fixed" or "has shipped" the changelog on the line it shipped in
// (`?view=changelog&line=<key>`) (lib/db/support/notices.ts). The bell's opener (hooks/useOpenNotificationLink.ts) and the boot
// read of a pushed address (components/layout/AddressableRecords.tsx) hand the target here; the page takes it once as it opens and
// brings that card into view. A target the page does not hold (a card since closed, a line this build lacks) lands on the page as
// it is. Import-free: the browser's, never the server's. Below, the held landing that opens What changed for you whole.

export type HelpLandingView = 'whats-coming' | 'changelog';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

let pending: { view: HelpLandingView; target: string } | null = null;

/** The card or line an address names, or null: a What's coming card by its thread's id, a changelog line by its key. */
export function helpLandingOf(search: unknown): { view: HelpLandingView; target: string } | null {
    if (typeof search !== 'string' || !search.startsWith('?')) return null;
    let params: URLSearchParams;
    try { params = new URLSearchParams(search); } catch { return null; }
    const view = params.get('view');
    if (view === 'whats-coming') {
        const card = params.get('card');
        return card !== null && UUID_RE.test(card) ? { view, target: card.toLowerCase() } : null;
    }
    if (view === 'changelog') {
        const line = params.get('line');
        return line !== null && LINE_KEY_RE.test(line) ? { view, target: line } : null;
    }
    return null;
}

/** Hold the card an address names until its page opens; an address naming none leaves nothing held. */
export function landHelp(search: unknown): void {
    pending = helpLandingOf(search);
}

/** The card held for this page, once: taking it clears it. */
export function takeHelpLanding(view: HelpLandingView): string | null {
    if (pending === null || pending.view !== view) return null;
    const { target } = pending;
    pending = null;
    return target;
}

// The changelog's "What changed for you" draws its first five rows. The home card's See all and its fold row ("More that changed
// for you", whose words name the rows past the card's fourth) and the release band's "See what changed for you" open it with every
// row drawn: held until that list opens, or handed to it at once when it is already open (the band shows on the changelog too).
// "Read the full changelog" and the Changelog tab open it at five: the reader came for the releases.
let whatChangedWhole = false;
const whatChangedWholeListeners = new Set<() => void>();

/** Open the changelog's "What changed for you" with every row drawn: call it, then open the changelog. */
export function landWhatChangedWhole(): void {
    if (whatChangedWholeListeners.size > 0) {
        whatChangedWholeListeners.forEach((open) => open());
        return;
    }
    whatChangedWhole = true;
}

/** True once when the list is opened by a way in that draws it whole: taking it clears it. */
export function takeWhatChangedWhole(): boolean {
    const held = whatChangedWhole;
    whatChangedWhole = false;
    return held;
}

/** The open list hears a landing that comes while it is up; returns the unsubscribe. */
export function onWhatChangedWhole(open: () => void): () => void {
    whatChangedWholeListeners.add(open);
    return () => { whatChangedWholeListeners.delete(open); };
}
