import { GROUND_PREF_CACHE, GROUND_PREF_PATH, HOUSE_CHROME_ATTR, ORG_GROUND_ATTR, themeChromeOf, type ConsoleGround } from './themeGround.js';

/**
 * The member's own ground (light mode in the member dashboard). The organisation sets the default (Branding › Colour,
 * `settings.themeConfig.surface`); each member may keep it or choose Dark or Light for themselves, the way Reduce motion is
 * their own (lib/motion.ts, the model for everything here).
 *
 * The choice is a per-browser preference (localStorage, per origin, so per organisation): there is no per-member display store
 * without a migration, and a phone and a desk can sensibly differ. Absent is "Org default".
 *
 * The effective ground is the member's choice, else the organisation's, else dark. It is worn by the dashboard's one body root
 * (components/layout/TenantSurface.tsx) for a signed-in member; a visitor (the door, the wizard before a session) sees the
 * organisation's. Before the first paint the server writes the organisation's ground on <body> and, on a document that carries
 * the session cookie, a body script (lib/bootSplashMarkup.ts GROUND_BODY_SCRIPT) applies the member's own, so a light choice
 * never flashes dark.
 *
 * All of it rides on lib/themeGround.ts DASHBOARD_LIGHT_LIVE: set false, the dashboard would be dark for everyone, no reader
 * would act on a stored choice (the server, TenantSurface, the worker), and Settings would offer none.
 */

export type Ground = ConsoleGround;
/** The member's choice: the organisation's default, or one of the two grounds. */
export type GroundChoice = 'org' | Ground;

export const GROUND_STORE = 'myrsi.ground.v1';
export const GROUND_ATTR = 'data-ground';
/** Raised on window when the member changes the choice, so every open reader re-reads it. */
export const GROUND_CHANGE_EVENT = 'app:ground-change';

const isGround = (v: unknown): v is Ground => v === 'dark' || v === 'light';

export function readGroundChoice(): GroundChoice {
    try {
        const stored = typeof window !== 'undefined' ? window.localStorage.getItem(GROUND_STORE) : null;
        return isGround(stored) ? stored : 'org';
    } catch {
        return 'org';
    }
}

/** The ground a choice comes to on an organisation whose own ground is `orgGround`. */
export function effectiveGround(choice: GroundChoice, orgGround: Ground): Ground {
    return choice === 'org' ? orgGround : choice;
}

/**
 * Keeps the worker's copy in step with the choice (best effort: a browser without Cache Storage, or one that refuses it, answers
 * offline on the org's ground). On every change, and once as the dashboard mounts, since the crash page's Reload clears every
 * cache. "Org default" opens no cache only to empty it.
 */
export function mirrorGroundForWorker(choice: GroundChoice = readGroundChoice()): void {
    try {
        if (typeof caches === 'undefined') return;
        const done = choice === 'org'
            ? caches.has(GROUND_PREF_CACHE).then((held) => (held ? caches.open(GROUND_PREF_CACHE).then((cache) => cache.delete(GROUND_PREF_PATH)) : false))
            : caches.open(GROUND_PREF_CACHE).then((cache) => cache.put(GROUND_PREF_PATH, new Response(choice, { headers: { 'Content-Type': 'text/plain' } })));
        void done.catch(() => undefined);
    } catch {
        // Cache Storage is a convenience for the offline page; the choice itself is in localStorage.
    }
}

/** Saves the member's choice for this browser and tells every open reader (TenantSurface wears it). */
export function setGroundChoice(choice: GroundChoice): void {
    try {
        if (choice === 'org') window.localStorage.removeItem(GROUND_STORE);
        else window.localStorage.setItem(GROUND_STORE, choice);
    } catch {
        // A per-browser convenience: the event below still moves this tab.
    }
    mirrorGroundForWorker(choice);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(GROUND_CHANGE_EVENT, { detail: choice }));
}

/** The ground the document's body wears now (the server's, the body script's or TenantSurface's). */
export function documentGround(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): Ground {
    return doc?.body?.getAttribute(GROUND_ATTR) === 'light' ? 'light' : 'dark';
}

/** The org's own ground as the server marked it on the body (api/index.ts, `data-org-ground`): dark where it marked none. */
export function documentOrgGround(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): Ground {
    return doc?.body?.getAttribute(ORG_GROUND_ATTR) === 'light' ? 'light' : 'dark';
}

/**
 * Puts a ground on the document: the body root's attribute (the light block in styles/surfaces.css matches it there), the
 * browser's own parts (`color-scheme`) and the status bar where it is the house default. Never an organisation's own colour.
 */
export function applyDocumentGround(ground: Ground, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
    const body = doc?.body;
    if (!doc || !body) return;
    // Only a change is written: the body already on this ground (the server's, the body script's) is left untouched.
    if (ground === 'light') { if (body.getAttribute(GROUND_ATTR) !== 'light') body.setAttribute(GROUND_ATTR, 'light'); }
    else body.removeAttribute(GROUND_ATTR);
    doc.querySelector('meta[name="color-scheme"]')?.setAttribute('content', ground);
    doc.querySelector(`meta[name="theme-color"][${HOUSE_CHROME_ATTR}]`)?.setAttribute('content', themeChromeOf(ground));
}

/**
 * The status bar's colour: the organisation's own where it set one (it stands on both grounds), else the chrome of the ground
 * the body wears, marked as the house default so a later change of ground moves it.
 */
export function writeThemeColour(own: string | null, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
    if (!doc) return;
    let meta = doc.querySelector('meta[name="theme-color"]');
    if (!meta) {
        meta = doc.createElement('meta');
        meta.setAttribute('name', 'theme-color');
        doc.head.appendChild(meta);
    }
    if (own) {
        meta.setAttribute('content', own);
        meta.removeAttribute(HOUSE_CHROME_ATTR);
    } else {
        meta.setAttribute('content', themeChromeOf(documentGround(doc)));
        meta.setAttribute(HOUSE_CHROME_ATTR, '');
    }
}
