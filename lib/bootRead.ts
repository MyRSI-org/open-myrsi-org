/**
 * The boot read the document starts (api/index.ts injects BOOT_READ_SCRIPT on a tenant host, the first thing in its head): the
 * ONE `initial-state` fetch, sent while the app's code is still on its way instead of after it has run. The browser sends the
 * session cookie by itself; the script holds no member's data and no token, and the answer stays a promise on `window` until
 * services/apiService.ts takes it, at most once (takeBootRead). With no script (a raw index.html) nothing is there and the app
 * reads as it always did. Imports nothing: the server and the browser both read it.
 */
export const BOOT_READ_URL = '/api/query?target=initial-state';
/** Older than this when the app first asks, it is dropped and the app reads for itself. */
export const BOOT_READ_MAX_AGE_MS = 15_000;
/** Taken, it is waited for this long at most: one that has not answered by then is dropped and the app reads for itself. */
export const BOOT_READ_WAIT_MS = 5_000;
/**
 * An answer whose headers are in has been given: no wait above runs on its body. A body that has brought nothing for this long has
 * stopped arriving and is given up (services/apiService.ts readBootBody), the document's answer as the app's; one that keeps
 * arriving is read however long it takes.
 */
export const BOOT_BODY_STALL_MS = 30_000;
/**
 * The live stream opens once the boot is drawn, and no signal sent before its first `ready` reaches this tab. A boot answer the
 * document asked for longer than this before the app took it, or whose body took longer than this to arrive, leaves that gap open:
 * the first open reads it back (DashboardApp).
 */
export const BOOT_READ_FRESH_MS = 2_000;

let agedBoot = false;
/**
 * How old the page's first boot answer was as it landed: the document's read's age when taken, or 0 for the app's, plus its body's
 * arrival. Every later read (a refresh, a session check) notes 0: only the first boot owes the stream's first open its read-back.
 */
export function noteBootAnswer(ageMs: number): void { agedBoot = ageMs > BOOT_READ_FRESH_MS; }
/** The boot on screen was asked for long before the app took it. */
export const bootAnswerAged = (): boolean => agedBoot;

/**
 * A boot refused 429 (the server's limit for the address) says nothing about the member, so the splash stays and the read is
 * tried again after the wait the server named: held to these bounds, BOOT_HOLD_TRIES times, then as any refusal is.
 */
export const BOOT_HOLD_TRIES = 2;
export function bootHoldMs(asked: unknown): number {
    return Math.min(Math.max(typeof asked === 'number' && Number.isFinite(asked) ? asked : 5_000, 1_000), 30_000);
}

export const bootHold = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

interface BootReadWindow { __BOOT_READ__?: { at: number; answer: Promise<Response> } }

// `?code=` is a sign-in coming back from Discord: the session does not exist yet, so its boot is read after the exchange.
// The empty catch keeps a failed fetch from being an unhandled rejection (public/pwa-init.js reads those).
export const BOOT_READ_SCRIPT = `(function(){if(/[?&]code=/.test(location.search))return;try{var r=fetch(${JSON.stringify(BOOT_READ_URL)},{credentials:'same-origin'});r.catch(function(){});window.__BOOT_READ__={at:Date.now(),answer:r}}catch(e){}})()`;

/** The document's boot read and its age, cleared as it is taken. Null when there is none, it is old, or a sign-in is coming back. */
export function takeBootRead(): { answer: Promise<Response>; ageMs: number } | null {
    if (typeof window === 'undefined') return null;
    const held = (window as unknown as BootReadWindow).__BOOT_READ__;
    delete (window as unknown as BootReadWindow).__BOOT_READ__;
    if (!held || typeof held.answer?.then !== 'function') return null;
    const ageMs = Date.now() - held.at;
    if (!(ageMs < BOOT_READ_MAX_AGE_MS)) return null;
    return new URLSearchParams(window.location.search).get('code') ? null : { answer: held.answer, ageMs };
}
