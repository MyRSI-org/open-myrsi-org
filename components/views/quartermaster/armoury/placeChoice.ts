// The viewer's last place in the armoury: a per-viewer convenience in browser storage, never trusted (the page checks
// it against the org's places, qmModel.landingPlace) and never needed (a blocked storage reads as none).

const PLACE_KEY = 'myrsi.qm.armoury.place';

export type PlaceChoice = number | 'all';

export function readStoredPlace(): PlaceChoice | null {
    try {
        const v = localStorage.getItem(PLACE_KEY);
        if (v === 'all') return 'all';
        const n = v ? Number(v) : NaN;
        return Number.isSafeInteger(n) && n > 0 ? n : null;
    } catch { return null; }
}

/** Remember a pick; null forgets it. */
export function storePlace(c: PlaceChoice | null): void {
    try {
        if (c === null) localStorage.removeItem(PLACE_KEY);
        else localStorage.setItem(PLACE_KEY, String(c));
    } catch { /* a per-viewer convenience only */ }
}
