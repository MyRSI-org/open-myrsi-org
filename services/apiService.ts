

import type { RsiCheck } from '../lib/rsi';
import type { RecordCursor, RecordHistorySection } from '../types';
import { BOOT_BODY_STALL_MS, BOOT_READ_URL, BOOT_READ_WAIT_MS, noteBootAnswer, takeBootRead } from '../lib/bootRead';
import { bareCloseWordsOf, readPublicWindow, type PublicMaintenanceWindow } from '../lib/maintenanceWindow';
import { retryAfterMsOf, type ReadFailure } from '../lib/readRetry';
import { leaveByForce } from '../lib/forcedExit';
import { tabIsHeld } from '../lib/heldTab';
import { IMPORT_ACTION_HEADER, isImportAction } from '../lib/importActions';

const API_URL = '/api';

/** The Discord code's exchange is ended past this, so a callback that never answers falls to the boot with words. */
export const DISCORD_EXCHANGE_TIMEOUT_MS = 30_000;
/**
 * A portal call is ended past this, so a dialog or a page never waits for good on a call that will not answer. Long, since some
 * acts (a bulk delete, a transfer) run that long; the server may still finish one, so the words say to check first.
 */
export const PORTAL_RPC_TIMEOUT_MS = 120_000;
export const PORTAL_RPC_TIMEOUT_WORDS = 'MyRSI took too long to answer. It may still have gone through: check before you try again.';

// ---------------------------------------------------------------------------
// The verification + claim WIRE. Type-only import from lib/rsi so the four
// states cannot drift between server and client; nothing of lib/rsi's runtime
// reaches the bundle.
// ---------------------------------------------------------------------------

/** auth:check_rsi — the four honest states each stamped with when we looked, or the gate's "not yet". */
export type RsiCheckResult =
    | { status: 'throttled'; retryAfterMs: number }
    | (RsiCheck & { checkedAt: string });

/** user:check_rsi_update — as above, plus `none` when no handle change is pending. */
export type RsiUpdateCheckResult = RsiCheckResult | { status: 'none' };

export type ClaimRefusalReason = 'invalid' | 'expired' | 'used' | 'throttled' | 'none';

/** auth:claim_org — a refusal is DATA (reason + attempts left + the message), never a throw. */
export type ClaimOrgResult =
    | { claimed: true; fresh: boolean; adminSetupToken: string }
    | { claimed: false; reason: 'invalid'; attemptsLeft: number; message: string }
    | { claimed: false; reason: Exclude<ClaimRefusalReason, 'invalid'>; message: string };

/**
 * A boot answer's body, parsed. The server has answered, so no clock but this one runs on it: a body that keeps arriving is read
 * however long it takes, and one that has brought nothing for BOOT_BODY_STALL_MS is cancelled and rejected (a TimeoutError).
 * Without a stream to watch (no body), the bound runs on the whole parse.
 */
function readBootBody(response: Response): Promise<unknown> {
    return new Promise<unknown>((resolve, refuse) => {
        const reader = typeof response.body?.getReader === 'function' ? response.body.getReader() : null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let over = false;
        const finish = (settle: () => void) => { if (over) return; over = true; clearTimeout(timer); settle(); };
        const watch = () => {
            clearTimeout(timer);
            timer = setTimeout(() => finish(() => {
                if (reader) void reader.cancel().catch(() => undefined);
                refuse(new DOMException('The boot answer stopped arriving', 'TimeoutError'));
            }), BOOT_BODY_STALL_MS);
        };
        watch();
        if (!reader) {
            response.json().then((body: unknown) => finish(() => resolve(body)), (e: unknown) => finish(() => refuse(e)));
            return;
        }
        const decoder = new TextDecoder();
        let text = '';
        const next = (): void => {
            reader.read().then(({ done, value }) => {
                if (over) return;
                if (done) {
                    text += decoder.decode();
                    finish(() => { try { resolve(JSON.parse(text)); } catch (e) { refuse(e); } });
                    return;
                }
                if (value && value.byteLength > 0) {
                    text += decoder.decode(value, { stream: true });
                    watch();
                }
                next();
            }, (e: unknown) => finish(() => refuse(e)));
        };
        next();
    });
}

/**
 * Build an error message for a failed response whose body ISN'T our JSON envelope
 * — an edge/proxy error page (Cloudflare 502/504/524), a plain-text 429 from
 * express-rate-limit, or a dropped connection.
 *
 * Previously these fell back to `response.statusText`, which is ALWAYS empty over
 * HTTP/2, so every one of them collapsed into the same contentless "RPC action X
 * failed" / "Portal Action X failed" string. A real handler error always returns
 * JSON with a `message`, so this branch means the request never reached (or never
 * got a reply from) the app — and the HTTP status is the only thing that says
 * which. That ambiguity cost real debugging time on the item-catalog sync 524, so
 * the status now always makes it into the message.
 */
function describeNonJsonError(label: string, response: Response, raw: string): string {
    const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    // Strip markup so a CF/nginx HTML error page yields a readable phrase.
    const snippet = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    return `${label} failed: ${status}${snippet ? `: ${snippet}` : ''}`;
}

/**
 * Per-call options for `rpc`. `keepalive` asks the browser to let the request outlive the
 * document (the Fetch spec terminates a document's in-flight fetches on unload otherwise),
 * so a flush from `pagehide` / a hidden tab actually reaches the server. It is opt-in per
 * call and stays off by default: keepalive bodies are capped (64 KB in flight per origin),
 * so a large payload sent with it would be REFUSED, not queued.
 */
export interface RpcOptions {
    keepalive?: boolean;
}

/**
 * What an RPC refusal tells the shell about the platform: saving paused or the platform closed, with the refusal's
 * public window, or a server failure that may be an outage (the listener asks /api/status before it says so). A bare
 * close (no window) carries the operator's words from the refusal, null when it gave none.
 */
export type PlatformSignal =
    | { kind: 'paused'; window: PublicMaintenanceWindow | null }
    | { kind: 'closed'; window: PublicMaintenanceWindow | null; message: string | null }
    | { kind: 'server_error' };
type PlatformListener = (signal: PlatformSignal) => void;

/** The portal's CSRF header: every cookie-authenticated portal POST carries it. */
export const PORTAL_HEADER = 'X-MyRSI-Portal';
const PORTAL_HEADERS: Record<string, string> = { 'Content-Type': 'application/json', [PORTAL_HEADER]: '1' };

class ApiService {
    // 16.0.6: the session lives in an HttpOnly cookie (sent automatically on same-origin requests) and nowhere else. The
    // page never holds the token: the sign-in's answer carries none (the server takes it out), no request sends an
    // Authorization header, and the server reads none as a session. What the page keeps is only whether a sign-in on THIS
    // page was handed a session (`sessionIssued` on the answer), so a later 401 knows a session ended.
    private sessionHeld = false;

    private getHeaders(): HeadersInit {
        return { 'Content-Type': 'application/json' };
    }

    /** The document's own boot read (lib/bootRead.ts) answers this page's FIRST boot read or nothing at all. */
    private bootReadSpent = false;

    private takeDocumentBootRead(): ReturnType<typeof takeBootRead> {
        if (this.bootReadSpent) return null;
        this.bootReadSpent = true;
        const early = takeBootRead();
        return this.sessionHeld ? null : early;
    }

    /** A session came or went before the first boot read: what the document asked for is no longer this caller's. */
    private dropDocumentBootRead() {
        this.bootReadSpent = true;
        void takeBootRead();
    }

    /** A sign-in on this page was handed a session (its HttpOnly cookie; the page holds no token): the boot read is stale. */
    public noteSessionIssued() {
        this.dropDocumentBootRead();
        this.sessionHeld = true;
    }

    /** Forget that this page holds a session (the portal's boot: its session is its own two cookies). */
    public forgetSession() {
        this.dropDocumentBootRead();
        this.sessionHeld = false;
    }

    /** The sign-in's answer without the page's own mark: true when the server set the session cookie. */
    private takeSessionIssued<T>(data: T): T {
        if (!data || typeof data !== 'object') return data;
        const { sessionIssued, ...rest } = data as T & { sessionIssued?: unknown };
        if (sessionIssued === true) this.noteSessionIssued();
        return rest as T;
    }

    private logoutRedirectPending = false;
    private banReloadPending = false;
    private platformListeners = new Set<PlatformListener>();

    /**
     * The shell's ear on the platform's refusals: ConfigContext swaps the paused strip in, or the closed page, from the
     * refusal's own window; SessionContext asks /api/status after a server failure. Returns the unsubscribe.
     */
    public onPlatformSignal(listener: PlatformListener): () => void {
        this.platformListeners.add(listener);
        return () => { this.platformListeners.delete(listener); };
    }

    private emitPlatformSignal(signal: PlatformSignal): void {
        if (tabIsHeld()) return;
        for (const listener of [...this.platformListeners]) {
            try { listener(signal); } catch { /* a listener's fault never changes the refusal the caller sees */ }
        }
    }

    private actListeners = new Set<(action: string) => void>();

    /** Hears each RPC as it goes out (its screen paints it at press) and again once it was answered, or lost on the way (the page
     *  memory, lib/readMemory.ts). Returns the unsubscribe. */
    public onAct(listener: (action: string) => void): () => void {
        this.actListeners.add(listener);
        return () => { this.actListeners.delete(listener); };
    }

    private emitAct(action: string): void {
        for (const listener of [...this.actListeners]) {
            try { listener(action); } catch { /* a listener's fault never changes the answer the caller sees */ }
        }
    }

    private standingListeners = new Set<() => void>();

    /** Hears that this caller may not be who they were, as the tab is told: a call answered 401, a ban or a suspension, or whoever
     *  else heard it first (`tellStandingLost`). Returns the unsubscribe. */
    public onStandingLost(listener: () => void): () => void {
        this.standingListeners.add(listener);
        return () => { this.standingListeners.delete(listener); };
    }

    /** The word came outside a call's own refusal: a live stream ended for the session, a forced logout, Sign out as it is pressed,
     *  a boot that answered no member, a ban or a suspension. Told at the word, before any check of it. */
    public tellStandingLost(): void {
        for (const listener of [...this.standingListeners]) {
            try { listener(); } catch { /* a listener's fault never changes the refusal the caller sees */ }
        }
    }

    /** A 403 that bans or suspends: an RPC's by its code, a read's by the code or `suspended`. The response stays readable. */
    private async hearBan(response: Response): Promise<void> {
        if (response.status !== 403) return;
        try {
            const body = await response.clone().json() as { code?: unknown; suspended?: unknown } | null;
            if (body?.code === 'ORG_BANNED' || body?.code === 'ORG_SUSPENDED' || body?.suspended === true) this.tellStandingLost();
        } catch { /* not JSON: nothing was said */ }
    }

    /** An open tab's read refused 503 PLATFORM_CLOSED is the close too, told as an RPC's refusal tells it (its window as given).
     *  Answers whether it was one. */
    private async signalCloseFromRead(response: Response): Promise<boolean> {
        const answer = await this.closedAnswerOf(response);
        if (answer === null) return false;
        this.signalClosedAnswer(answer);
        return true;
    }

    /** The body of a closed platform's refusal (503, code PLATFORM_CLOSED), else null. The response stays readable. */
    private async closedAnswerOf(response: Response): Promise<object | null> {
        if (response.status !== 503) return null;
        try {
            const body: unknown = await response.clone().json();
            return body !== null && typeof body === 'object' && (body as { code?: unknown }).code === 'PLATFORM_CLOSED' ? body : null;
        } catch { return null; /* not JSON: nothing was said */ }
    }

    /**
     * A read's failure as its caller may act on it (lib/readRetry.ts ReadFailure): the status, the server's Retry-After and
     * whether the platform is closed, beside the words. `closed` given: the caller has read the body already.
     */
    private async readFailed(response: Response, words: string, closed?: boolean): Promise<Error & ReadFailure> {
        const isClosed = closed ?? (await this.closedAnswerOf(response)) !== null;
        const retryAfterMs = retryAfterMsOf(response);
        return Object.assign(new Error(words), {
            status: response.status,
            ...(retryAfterMs > 0 ? { retryAfterMs } : {}),
            ...(isClosed ? { closed: true } : {}),
        });
    }

    /** The closed answer (code PLATFORM_CLOSED) told to the shell: a held read, or the live stream's 503 or `closed`. */
    public signalClosedAnswer(answer: unknown): void {
        const body = answer as Record<string, unknown> | null;
        if (!body || typeof body !== 'object' || body.code !== 'PLATFORM_CLOSED') return;
        const window = readPublicWindow(body.window);
        this.emitPlatformSignal({ kind: 'closed', window, message: window ? null : bareCloseWordsOf(body.message) });
    }

    /**
     * Portal-only hooks. The portal's session is two HttpOnly cookies our server holds:
     * this page has no token to clear, so `portalSignedIn` is what says a 401 ended a
     * session rather than met a signed-out page. `onSessionRevoked` lets the portal drop
     * to the sign-in screen itself (returning true skips the reload). `onAccountSuspended`
     * turns the dispatcher's 403 `suspended` into the suspended wall instead of a toast
     * nobody reads.
     */
    private onSessionRevoked: (() => boolean | Promise<boolean>) | null = null;
    private onAccountSuspended: ((message: string) => void) | null = null;
    private accountSuspendedNotified = false;
    private portalSignedIn = false;

    /** The portal's boot says a session is signed in (its 401 is then a revocation); its sign-out says it is not. */
    public setPortalSignedIn(signedIn: boolean) {
        this.portalSignedIn = signedIn;
    }

    public setPortalSessionHooks(hooks: { onSessionRevoked?: () => boolean | Promise<boolean>; onAccountSuspended?: (message: string) => void }) {
        this.onSessionRevoked = hooks.onSessionRevoked ?? null;
        this.onAccountSuspended = hooks.onAccountSuspended ?? null;
        this.accountSuspendedNotified = false;
    }

    /**
     * Reload rather than patch state. A ban is a lockout, and only a reload
     * reliably drops every mounted context, realtime channel and cached subset —
     * leaving the dashboard mounted behind a screen would be a visual lock, not a
     * boundary. The boot path returns the caller's ban notice, so what comes back
     * up is the blocking screen, not the login form.
     *
     * No reload loop is possible: the screen that renders afterwards only calls
     * the two ban-exempt actions, and neither can return ORG_BANNED.
     */
    private handleOrgBanned() {
        if (typeof window === 'undefined' || this.banReloadPending) return;
        this.banReloadPending = true;
        leaveByForce();
        window.location.reload();
    }

    private handleResponseError(response: Response) {
        void this.hearBan(response);
        if (response.status === 401) {
            console.warn("Session expired or unauthorized. Clearing session.");
            // "Was logged in" is a session a sign-in on this page was handed (the cookie is
            // HttpOnly and unreadable from JS), or a portal session this tab holds.
            const hadToken = this.sessionHeld || this.portalSignedIn;
            // Only reload if we actually cleared a token — prevents infinite reload loop
            // when the user is already logged out and initial-state returns 401.
            this.clearSessionAndLeave(hadToken);
        }
    }

    /**
     * The live stream stopped for the session and the session check found no member (or could not tell after the server
     * said the session is over): the 401 path, leaving for `/` whether or not a sign-in on this page was handed the session. A reloaded tab rides
     * on the cookie alone, so the read path's "had a token" guard would leave it on the dashboard with its stream knocking
     * at the door every minute. The boot at `/` answers the login screen, or a ban notice's wall.
     */
    public endSession(): void {
        this.clearSessionAndLeave(true);
    }

    private clearSessionAndLeave(leave: boolean) {
        if (tabIsHeld()) return;
        this.tellStandingLost();
        this.dropDocumentBootRead();
        this.sessionHeld = false;
        this.portalSignedIn = false;
        if (typeof window !== 'undefined' && leave && !this.logoutRedirectPending) {
            this.logoutRedirectPending = true;
            const leaveNow = () => { leaveByForce(); window.location.replace('/'); };
            const hook = this.onSessionRevoked;
            if (hook) {
                // The portal drops its own state first, so the reload (if it still wants
                // one) lands on sign-in, not back here.
                Promise.resolve()
                    .then(() => hook())
                    .then((handled) => { if (!handled) leaveNow(); })
                    .catch(leaveNow);
            } else {
                leaveNow();
            }
        }
    }

    async validateSlugPublic(slug: string): Promise<{ available: boolean; reason: 'ok' | 'taken' | 'invalid' | 'missing' | 'error' }> {
        // Unauthenticated slug availability check — used by the landing-page
        // onboarding wizard before the user has signed in. A post-sign-in
        // re-check via the portal endpoint remains the authoritative gate.
        try {
            const response = await fetch(`${API_URL}/query?target=validate-slug&slug=${encodeURIComponent(slug)}`);
            if (!response.ok) return { available: false, reason: 'error' };
            const data = await response.json();
            return { available: !!data.available, reason: data.reason || (data.available ? 'ok' : 'taken') };
        } catch {
            return { available: false, reason: 'error' };
        }
    }

    /**
     * The boot read. `signal` (contexts/SessionContext.tsx, armed as the read is sent: BOOT_GIVE_UP_MS) ends a read that has not
     * answered, the document's and the app's alike: the caller is rejected with an AbortError and nothing more is sent. Once an
     * answer's headers are in, the server has answered and the signal no longer ends it: its body is read under its own bound
     * (readBootBody), so a boot still arriving on a slow connection is never called unreachable.
     */
    async getInitialState(signal?: AbortSignal): Promise<any> {
        const ended = () => new DOMException('The boot read was ended', 'AbortError');
        // A wait for an answer: the signal ends it (and `stop`, the fetch it waits on), even one that ignores the signal.
        const untilAnswered = <T,>(p: Promise<T>, stop?: () => void): Promise<T> => {
            if (!signal) return p;
            return new Promise<T>((resolve, refuse) => {
                const end = () => { stop?.(); refuse(ended()); };
                if (signal.aborted) { end(); return; }
                signal.addEventListener('abort', end, { once: true });
                p.then(
                    (v) => { signal.removeEventListener('abort', end); resolve(v); },
                    (e: unknown) => { signal.removeEventListener('abort', end); refuse(e); },
                );
            });
        };
        if (signal?.aborted) throw ended();
        const early = this.takeDocumentBootRead();
        if (early) {
            // Bounded: a read that never answers (a stalled connection) would hold the splash for ever, so past the wait it is
            // dropped and the read below is sent. An answer in time has its body read whole, however long it takes to arrive.
            let bound: ReturnType<typeof setTimeout> | undefined;
            const response = await untilAnswered(Promise.race([
                early.answer.catch(() => null),
                new Promise<null>((done) => { bound = setTimeout(() => done(null), BOOT_READ_WAIT_MS); }),
            ])).finally(() => clearTimeout(bound));
            // Too many requests is an answer: asking again at once is the one thing it forbids.
            if (response?.status === 429) throw this.bootRefusal(response);
            if (response?.status === 200) {
                const from = Date.now();
                const answered = await readBootBody(response).then((body) => ({ body }), () => null);
                if (answered) {
                    noteBootAnswer(early.ageMs + (Date.now() - from));
                    return answered.body;
                }
            }
            // Any other answer, none, or one that will not parse or stopped arriving: the read below, as if the document had asked
            // nothing, unless the give-up has passed meanwhile.
            if (signal?.aborted) throw ended();
        }
        // The give-up ends this fetch only until its answer is in: its own controller, never the signal itself.
        const own = signal ? new AbortController() : null;
        const response = await untilAnswered(
            fetch(BOOT_READ_URL, own ? { headers: this.getHeaders(), signal: own.signal } : { headers: this.getHeaders() }),
            () => own?.abort(),
        );
        if (!response.ok) {
            this.handleResponseError(response);
            throw this.bootRefusal(response);
        }
        const from = Date.now();
        const body = await readBootBody(response);
        // The answer is at least as old as its body took to arrive: past BOOT_READ_FRESH_MS the stream's first open reads it back.
        // Only the page's first boot (the one SessionContext arms with its signal, or the one the document had asked for) owes
        // that: a later read in an open tab notes 0, so slow refreshes never pile up read-backs.
        noteBootAnswer(signal || early ? Date.now() - from : 0);
        return body;
    }

    /**
     * A boot read that was refused. The status rides on the error (SessionContext tells a server that does not answer, 5xx, from
     * a refusal), and on a 429 how long the server asked to be left alone, null when it did not say.
     */
    private bootRefusal(response: Response): Error {
        const seconds = Number(response.headers.get('Retry-After') || NaN);
        const retryAfterMs = response.status === 429 && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
        return Object.assign(new Error('Failed to fetch initial state'), { status: response.status, retryAfterMs });
    }

    async getState(): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            await this.signalCloseFromRead(response);
            throw new Error('Failed to fetch state');
        }
        return response.json();
    }

    /** `part`: `main`'s config part alone (api/query.ts MAIN_PARTS); no part reads the whole subset. */
    async getStateSubset(subset: string, opts?: { part?: 'config' }): Promise<any> {
        const part = opts?.part === 'config' ? '&part=config' : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=${subset}${part}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            const closed = await this.signalCloseFromRead(response);
            // The status rides on the error (a caller tells a 409 "read it again" from a failure); the message is unchanged.
            throw await this.readFailed(response, `Failed to fetch state subset: ${subset}`, closed);
        }
        return response.json();
    }

    /**
     * The watch cover for one week (`duty_cover`; user:toggle_duty or request:dispatch, Client-refused by role id).
     * `week` a UTC day naming the week that holds it (null: this week); `timeZone` the viewer's zone, so the server's
     * Monday to Sunday is the one the grid draws.
     */
    async getDutyCover(week: string | null, timeZone: string): Promise<unknown> {
        const w = week ? `&week=${encodeURIComponent(week)}` : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=duty_cover${w}&tz=${encodeURIComponent(timeZone)}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw Object.assign(new Error('Failed to fetch the cover'), { status: response.status });
        }
        return response.json();
    }

    /**
     * The org's places (`places` subset, gated `org:places:view`, no module gate). A GET so
     * it survives the post-grace lock. `includeArchived` asks for the archived places too;
     * `withUsage` asks for what sits at each place (an org-wide scan). The server honours
     * both only for a places manager; only the places panel sends `withUsage`.
     */
    async getPlaces(opts: { includeArchived?: boolean; withUsage?: boolean } = {}): Promise<unknown> {
        const archived = opts.includeArchived ? '&archived=1' : '';
        const usage = opts.withUsage ? '&usage=1' : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=places${archived}${usage}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, 'Failed to fetch places');
        }
        return response.json();
    }

    async getUserDetail(userId: number): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=user_detail&id=${userId}`, {
            headers: this.getHeaders()
        });
        // user_detail is the one detail subset that 404s for a missing row instead of
        // returning 200 + null. Normalise that to null so a genuinely-deleted user is
        // handled by the caller's "row is gone" path, exactly like every sibling
        // detail fetcher — otherwise patchEntityById's confirming fetch throws and
        // every connected client falls back to a full `main` refetch on each delete.
        // Deliberately ONLY 404: a 403 or 500 must still throw and fail safe.
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch user detail: ${userId}`);
        }
        return response.json();
    }

    /**
     * One member's record. The server answers ONE 404 for a member who is missing, in another org,
     * departed or a Client; that is null here, and the caller says so in one sentence. Any other
     * failure throws (a 401 clears the session first, as every read does). `signal` lets a record
     * that closed drop its read.
     */
    async getPersonnelRecord(userId: number, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=personnel_record&id=${userId}`, {
            headers: this.getHeaders(),
            signal,
        });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error(`Failed to fetch personnel record: ${userId}`);
        }
        return response.json();
    }

    /**
     * A wiki page as this reader may read it (`wiki_page`): its body projected for them, its media signed. The server
     * answers ONE 404 for a page that is missing, another org's or unreadable; that is null here. Any other failure throws
     * (a 401 clears the session first).
     */
    async getWikiPage(pageId: string, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_page&id=${encodeURIComponent(pageId)}`, {
            headers: this.getHeaders(),
            signal,
        });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the wiki page');
        }
        return response.json();
    }

    /**
     * The Wiki's reads behind its screens, each read only while its screen is open: the home (`wiki_home`, five blocks
     * that fail alone), Wanted (`wiki_wanted`, a cursor) and Linked from's later pages (`wiki_backlinks`, the page's one
     * 404 as null). Any other failure throws, so a screen says Unavailable rather than drawing an empty list.
     */
    async getWikiHome(signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_home`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the wiki home');
        }
        return response.json();
    }

    async getWikiWanted(after: string | null, signal?: AbortSignal): Promise<unknown> {
        const a = after ? `&after=${encodeURIComponent(after)}` : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_wanted${a}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch wanted pages');
        }
        return response.json();
    }

    /** My account's Things I've reported (`support_mine`, the viewer's own; 50 a page by the server's cursor). */
    async getMyReports(after: string | null, signal?: AbortSignal): Promise<unknown> {
        const a = after ? `&after=${encodeURIComponent(after)}` : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=support_mine${a}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw Object.assign(new Error('Failed to fetch your reports'), { status: response.status });
        }
        return response.json();
    }

    /**
     * One page of the comms log as this viewer may read it (`comms_log`; the reader is the server's; all, a lead's, or their own
     * lines). `query` is the page's filters and cursor (commsLogModel.ts logQuery). The body is unchecked here: the page lands
     * it through `parseCommsLogAnswer`.
     */
    async getCommsLog(query: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
        const params = new URLSearchParams({ target: 'state', subset: 'comms_log', ...query });
        const response = await fetch(`${API_URL}/query?${params.toString()}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw Object.assign(new Error('Failed to fetch the comms log'), { status: response.status });
        }
        return response.json();
    }

    async getWikiBacklinks(pageId: string, after: string | null, signal?: AbortSignal): Promise<unknown> {
        const a = after ? `&after=${encodeURIComponent(after)}` : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_backlinks&id=${encodeURIComponent(pageId)}${a}`, { headers: this.getHeaders(), signal });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the pages linking here');
        }
        return response.json();
    }

    /**
     * A lesson author's warning before a page becomes required reading (`wiki_reading_check`): how many of the course's
     * enrolled students cannot read it. The Wiki's one 404 (not this author's course, a page they may not read) is null:
     * nothing is said. Any other failure throws, so the editor says Unavailable rather than a number.
     */
    async getWikiReadingCheck(courseId: string, pageId: string, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_reading_check&course=${encodeURIComponent(courseId)}&page=${encodeURIComponent(pageId)}`, { headers: this.getHeaders(), signal });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to check who can read the page');
        }
        return response.json();
    }

    /** Quick jump's Words in pages (`wiki_search`, the reader's pages only, the gate in SQL). A failure throws. */
    async searchWiki(q: string, limit: number, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_search&q=${encodeURIComponent(q)}&limit=${limit}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to search the wiki');
        }
        return response.json();
    }

    /** The editor's link picker, its kinds other than a page (`wiki_link_targets`, each kind's own read rule). A failure throws. */
    async getWikiLinkTargets(q: string, kinds: readonly string[], signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_link_targets&q=${encodeURIComponent(q)}&kinds=${encodeURIComponent(kinds.join(','))}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to read what can be linked');
        }
        return response.json();
    }

    /**
     * The authoring reads, each made only while its panel or dialog is open: who could read a page at a level with these
     * caveats, what a delete would touch (`wiki_delete_preview`, behind the page's own gate) and the member's own drafts
     * (`wiki_drafts`). A failure throws; the one 404 is null.
     */
    async getWikiClassifyPreview(level: number, caveatIds: readonly number[], signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_classify_preview&level=${encodeURIComponent(String(level))}&caveats=${encodeURIComponent(caveatIds.join(','))}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to read who could read the page');
        }
        return response.json();
    }

    async getWikiDeletePreview(pageId: string, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_delete_preview&id=${encodeURIComponent(pageId)}`, { headers: this.getHeaders(), signal });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to read what links to the page');
        }
        return response.json();
    }

    async getWikiDrafts(which: { page?: string; id?: string }, signal?: AbortSignal): Promise<unknown> {
        const q = which.page ? `&page=${encodeURIComponent(which.page)}` : which.id ? `&id=${encodeURIComponent(which.id)}` : '';
        const response = await fetch(`${API_URL}/query?target=state&subset=wiki_drafts${q}`, { headers: this.getHeaders(), signal });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to read your drafts');
        }
        return response.json();
    }

    /**
     * A unit's page. The server answers ONE 404 for a unit that is missing, in another org, or asked for by a Client;
     * that is null here. Any other failure throws (a 401 clears the session first). The body is unchecked here: the page
     * lands it only when it names the unit asked for.
     */
    async getUnitPage(unitId: number, signal?: AbortSignal): Promise<unknown> {
        const response = await fetch(`${API_URL}/query?target=state&subset=unit_page&id=${unitId}`, {
            headers: this.getHeaders(),
            signal,
        });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error(`Failed to fetch unit page: ${unitId}`);
        }
        return response.json();
    }

    /**
     * One page of a record's operations or requests OLDER than the cursor
     * (`personnel_history_page`, under the record's own gates). The cursor rides exactly as the
     * server sent it; URLSearchParams encodes the offset's `+`, which would otherwise arrive as a
     * space and be refused. 404 (the record's one not-found) is null; any other failure throws,
     * as the record read does. The body is unchecked here: the caller lands it through
     * `pickHistoryPage` (lib/recordHistory.ts).
     */
    async getPersonnelHistoryPage(userId: number, section: RecordHistorySection, cursor: RecordCursor, signal?: AbortSignal): Promise<unknown> {
        const params = new URLSearchParams({
            target: 'state',
            subset: 'personnel_history_page',
            id: String(userId),
            section,
            before: cursor.before,
            before_id: cursor.beforeId,
        });
        const response = await fetch(`${API_URL}/query?${params.toString()}`, {
            headers: this.getHeaders(),
            signal,
        });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error(`Failed to fetch personnel history page: ${userId}`);
        }
        return response.json();
    }

    /**
     * One emergency message by id (`eam_live&id=`, read through the viewer's own recipient row). The
     * server answers ONE 404 for a message that is missing, another org's, not theirs or past its 90
     * days: that is null here, so the caller can say "no longer available" only when it is true. Any
     * other failure throws (a 401 clears the session first, as every read does).
     */
    async getEamMessage(eamId: string): Promise<unknown> {
        const params = new URLSearchParams({ target: 'state', subset: 'eam_live', id: eamId });
        const response = await fetch(`${API_URL}/query?${params.toString()}`, { headers: this.getHeaders() });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the emergency message');
        }
        return response.json();
    }

    /**
     * "Who didn't get it" for one emergency message (`eam_delivery`, admin:broadcast:eam), the page
     * after `after` (the keyset cursor, sent exactly as the server wrote it). The server's one 404
     * (missing, another org's, past its 90 days) is null; any other failure throws.
     */
    async getEamDelivery(eamId: string, after: string | null): Promise<unknown> {
        const params = new URLSearchParams({ target: 'state', subset: 'eam_delivery', id: eamId });
        if (after !== null) params.set('after', after);
        const response = await fetch(`${API_URL}/query?${params.toString()}`, { headers: this.getHeaders() });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch who got the emergency message');
        }
        return response.json();
    }

    /** One emergency message's whole thread (`eam_thread`, admin:broadcast:eam). The one 404 is null; any other failure throws. */
    async getEamThread(eamId: string): Promise<unknown> {
        const params = new URLSearchParams({ target: 'state', subset: 'eam_thread', id: eamId });
        const response = await fetch(`${API_URL}/query?${params.toString()}`, { headers: this.getHeaders() });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the emergency message thread');
        }
        return response.json();
    }

    async getServiceRequest(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=request_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch request detail: ${id}`);
        }
        return response.json();
    }

    /**
     * One page of requests OLDER than the cursor, under the same viewer scope as the
     * `requests` window (the ALL tab's "Load more"). Both cursor halves ride as query
     * params exactly as the server stated them; the server validates their shape and
     * clamps `limit`.
     */
    async getRequestsPage(cursor: { before: string; beforeId: string }, limit: number): Promise<any> {
        const params = new URLSearchParams({
            target: 'state',
            subset: 'requests_page',
            before: cursor.before,
            before_id: cursor.beforeId,
            limit: String(limit),
        });
        const response = await fetch(`${API_URL}/query?${params.toString()}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch requests page');
        }
        return response.json();
    }

    async getOperation(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=operation_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch operation detail: ${id}`);
        }
        return response.json();
    }

    async getWarehouseCatalogItem(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=warehouse_catalog_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch warehouse catalog detail: ${id}`);
        }
        return response.json();
    }

    async getWarehouseStockRow(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=warehouse_stock_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch warehouse stock detail: ${id}`);
        }
        return response.json();
    }

    async getWarehouseRequest(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=warehouse_requests_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch warehouse request detail: ${id}`);
        }
        return response.json();
    }

    async getTreasuryAccount(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=finance_account_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch treasury account detail: ${id}`);
        }
        return response.json();
    }

    async getLedgerEntryDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=finance_ledger_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch ledger entry detail: ${id}`);
        }
        return response.json();
    }

    async getQmCatalogItemDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=qm_catalog_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch QM catalog detail: ${id}`);
        }
        return response.json();
    }

    async getQmLocationDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=qm_location_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch QM location detail: ${id}`);
        }
        return response.json();
    }

    async getQmIssuanceDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=qm_issuance_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch QM issuance detail: ${id}`);
        }
        return response.json();
    }

    // Generic HR by-id detail fetcher (Phase 4) — subset is one of the six
    // hr_*_detail endpoints, all gated hr:view server-side.
    async getHRDetail(subset: string, id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=${subset}&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch ${subset}: ${id}`);
        }
        return response.json();
    }

    async getUserShipDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=user_ship_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch user ship detail: ${id}`);
        }
        return response.json();
    }

    async getFleetGroupDetail(id: string): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=state&subset=fleet_group_detail&id=${id}`, {
            headers: this.getHeaders()
        });
        if (!response.ok) {
            this.handleResponseError(response);
            throw await this.readFailed(response, `Failed to fetch fleet group detail: ${id}`);
        }
        return response.json();
    }

    /**
     * The public page as a VISITOR would see it — the server's own projection, for the admin
     * tab's preview. Never assembled client-side from the form: what the tab shows is
     * provably what leaves the server. Gated on `admin:config:branding`; the org and slug
     * come from the session. Null when the org has no page to project (a 404), so the tab can
     * say so.
     */
    async getPublicPreview(): Promise<any> {
        const response = await fetch(`${API_URL}/query?target=public-preview`, {
            headers: this.getHeaders()
        });
        if (response.status === 404) return null;
        if (!response.ok) {
            this.handleResponseError(response);
            throw new Error('Failed to fetch the public page preview');
        }
        return response.json();
    }

    /**
     * Begin the Discord OAuth round-trip. The server mints a CSRF nonce, sets it
     * as an HttpOnly cookie (same-origin → the browser stores it automatically),
     * and returns the nonce so we can embed it in the OAuth `state`. On the
     * callback the server requires this nonce back AND a matching cookie.
     */
    async beginOAuth(): Promise<string> {
        const response = await fetch(`${API_URL}/services?target=auth&action=auth:begin_oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'auth:begin_oauth', payload: {} }),
        });
        if (!response.ok) {
            throw new Error('Failed to start login. Please try again.');
        }
        const body = await response.json();
        const nonce = body?.data?.nonce;
        if (!nonce || typeof nonce !== 'string') {
            throw new Error('Login initialization failed (no state token).');
        }
        return nonce;
    }

    /**
     * `banNotice` is present when the identity is banned from this org: the server
     * stops the login but still hands back an appeal session (the HttpOnly session
     * cookie; the answer carries no token) so the blocking screen can take one appeal. There is
     * no `user` on that branch — see api/actions/auth.ts issueBanAppealSession.
     */
    async discordCallback(code: string, state: string | null, redirectUri: string, oauthNonce: string): Promise<{ user?: any, isNewUser: boolean, banNotice?: any }> {
        // bounded, so an exchange that never answers ends in the sign-in's error words and the boot is read, never a splash for
        // good. Generous: the give-up never counts the exchange (SessionContext), so a slow Discord still signs in.
        const bound = new AbortController();
        const timer = setTimeout(() => bound.abort(), DISCORD_EXCHANGE_TIMEOUT_MS);
        try {
            return await this.exchangeDiscordCode(code, state, redirectUri, oauthNonce, bound.signal);
        } finally {
            clearTimeout(timer);
        }
    }

    private async exchangeDiscordCode(code: string, state: string | null, redirectUri: string, oauthNonce: string, signal: AbortSignal): Promise<{ user?: any, isNewUser: boolean, banNotice?: any }> {
        // Explicitly send action in query param to bypass auth middleware logic if body parsing fails
        const response = await fetch(`${API_URL}/services?target=auth&action=auth:discord_callback`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'auth:discord_callback', // Also include in body for redundancy
                // oauthNonce is verified server-side against the HttpOnly cookie set
                // by beginOAuth (server-side CSRF binding). `state` keeps only the
                // claim-key part the server already parses.
                payload: { code, state, redirectUri, oauthNonce }
            }),
            signal,
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            console.error("Auth Error Details:", error);
            const err = new Error(error?.message || 'Failed to authenticate with Discord');
            // This method has its own fetch path and does NOT go through rpc(), so it
            // needs the same treatment: a renderable denial (an org ban, with its
            // reason and expiry) arrives here, and dropping `code`/`body` would leave
            // the caller with nothing to branch on. SessionContext's ORG_BANNED
            // branch reads exactly these two fields.
            if (typeof error?.code === 'string') (err as Error & { code?: string }).code = error.code;
            if (error && typeof error === 'object') (err as Error & { body?: Record<string, unknown> }).body = error;
            (err as Error & { status?: number }).status = response.status;
            throw err;
        }

        // Unwrap RPC response structure { success: true, data: { ... } }
        const responseBody = await response.json();
        return this.takeSessionIssued(responseBody.data);
    }

    /**
     * The new member's name and avatar are not sent: the server takes them from the signed rsiCodeToken the callback
     * issued (what Discord said), never from the page.
     */
    async finalizeUserSetup(userData: { discordId: string, rsiHandle: string, verificationCode: string, isAdmin: boolean, adminSetupToken?: string, rsiCodeToken?: string, verifyLater?: boolean }): Promise<any> {
        const response = await fetch(`${API_URL}/services?target=auth&action=auth:finalize_setup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'auth:finalize_setup',
                payload: userData
            }),
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.message || 'Failed to finalize user setup');
        }

        // Unwrap RPC response structure { success: true, data: { ... } }
        const responseBody = await response.json();
        return this.takeSessionIssued(responseBody.data);
    }

    /**
     * One PUBLIC action, no Authorization header (there is no session yet): the
     * verify step's probe and the claim step both authenticate through the signed
     * rsiCodeToken inside the payload. Neither ever issues a session, so nothing
     * here marks one held. Errors keep `code`/`status`/`requestId` like
     * rpc() so the wizard can tell a 403 (token expired → restart) from a 500.
     */
    private async publicAction<T>(action: string, payload: Record<string, unknown>): Promise<T> {
        const response = await fetch(`${API_URL}/services?target=auth&action=${encodeURIComponent(action)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, payload }),
        });
        if (!response.ok) {
            const raw = await response.text().catch(() => '');
            let message = '';
            let code: string | undefined;
            let requestId: string | undefined;
            try {
                const error = JSON.parse(raw);
                if (error?.message) message = error.message;
                if (typeof error?.code === 'string') code = error.code;
                if (typeof error?.requestId === 'string') requestId = error.requestId;
            } catch {
                // Not our JSON envelope — an edge/proxy page; describeNonJsonError covers it.
            }
            const err = new Error(message || describeNonJsonError(action, response, raw)) as Error & { code?: string; status?: number; requestId?: string };
            err.status = response.status;
            if (code) err.code = code;
            if (requestId) err.requestId = requestId;
            throw err;
        }
        const body = await response.json();
        return body?.data as T;
    }

    /** The VERIFY step's watcher: one read of the RSI profile, four honest answers. */
    checkRsi(payload: { rsiHandle: string; discordId: string; rsiCodeToken: string }): Promise<RsiCheckResult> {
        return this.publicAction<RsiCheckResult>('auth:check_rsi', payload);
    }

    /** The CLAIM step: the code is verified in-app; success carries the adminSetupToken for finalize. */
    claimOrg(payload: { code: string; discordId: string; rsiCodeToken: string }): Promise<ClaimOrgResult> {
        return this.publicAction<ClaimOrgResult>('auth:claim_org', payload);
    }

    async rpc(action: string, payload: any, opts?: RpcOptions): Promise<any> {
        this.emitAct(action);
        try {
            return await this.sendRpc(action, payload, opts);
        } finally {
            this.emitAct(action);
        }
    }

    private async sendRpc(action: string, payload: any, opts?: RpcOptions): Promise<any> {
        const response = await fetch(`${API_URL}/services`, {
            method: 'POST',
            // A file import says so ahead of its body: the server holds a large one only for who may send it (lib/importActions.ts).
            headers: isImportAction(action) ? { ...this.getHeaders(), [IMPORT_ACTION_HEADER]: action } : this.getHeaders(),
            body: JSON.stringify({ action, payload }),
            // Only an explicit `true` turns it on (see RpcOptions): never every RPC.
            keepalive: opts?.keepalive === true,
        });

        if (!response.ok) {
            this.handleResponseError(response);
            let message = '';
            let requestId: string | undefined;
            let code: string | undefined;
            let body: Record<string, unknown> | undefined;
            const raw = await response.text().catch(() => '');
            try {
                const error = JSON.parse(raw);
                if (error?.message) message = error.message;
                if (typeof error?.requestId === 'string') requestId = error.requestId;
                // Some denials are meant to be RENDERED, not just reported — an org
                // ban has to reach the UI with its reason and expiry intact. Keeping
                // only `message` threw that payload away before any caller saw it,
                // so the code and the body are preserved on the error too.
                if (typeof error?.code === 'string') code = error.code;
                if (error && typeof error === 'object') body = error as Record<string, unknown>;
            } catch {
                // Not JSON — see describeNonJsonError.
            }
            if (!message) message = describeNonJsonError(`RPC action ${action}`, response, raw);
            // Surface the server-side requestId so users can quote it when
            // reporting issues; ops can grep server logs for [${requestId}].
            const err = new Error(requestId ? `${message} (ref: ${requestId})` : message);
            if (requestId) (err as Error & { requestId?: string }).requestId = requestId;
            (err as Error & { status?: number }).status = response.status;
            if (code) (err as Error & { code?: string }).code = code;
            if (body) (err as Error & { body?: Record<string, unknown> }).body = body;
            // Ambient detection: the heartbeat runs through here on an interval, so a ban
            // placed mid-session flips the tab to the blocking screen without the user
            // having to act. Fires before the throw so a caller's .catch(console.warn)
            // cannot swallow the lockout. The same holds for an org SUSPENSION landing
            // mid-session: the boot path then returns the suspension notice, and the screen
            // it renders calls only the suspend-exempt actions, so no reload loop is
            // possible either.
            if (code === 'ORG_BANNED' || code === 'ORG_SUSPENDED') this.handleOrgBanned();
            // The maintenance window: the refusal's words are already the message the caller toasts, and every
            // optimistic writer rolls back on the throw as it does on ORG_LOCKED. The shell is told too, with the window
            // the refusal carried: the paused strip swaps in, or the closed page replaces the open tab.
            if (code === 'PLATFORM_PAUSED') this.emitPlatformSignal({ kind: 'paused', window: readPublicWindow(body?.window) });
            else if (code === 'PLATFORM_CLOSED') {
                const window = readPublicWindow(body?.window);
                this.emitPlatformSignal({ kind: 'closed', window, message: window ? null : bareCloseWordsOf(body?.message) });
            }
            else if (response.status >= 500) this.emitPlatformSignal({ kind: 'server_error' });
            throw err;
        }

        if (response.headers.get('content-type')?.includes('application/json')) {
            return response.json();
        }
    }

    /**
     * Who is signed in to the portal (GET /api/portal/auth/session): the sealed cookies ride,
     * nothing else is sent. The route's whole answer (`{ user, suspended? }`, read by
     * toPortalSessionAnswer); throws when the server could not tell.
     */
    async getPortalSession(): Promise<unknown> {
        const response = await fetch(`${API_URL}/portal/auth/session`, { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw Object.assign(new Error('Sign-in could not be checked.'), { status: response.status });
        return await response.json() as unknown;
    }

    /** Ends the portal session at our server ('local': this one; 'global': every session of the account), cookies cleared. */
    async portalSignOut(scope: 'local' | 'global'): Promise<void> {
        this.portalSignedIn = false;
        const response = await fetch(`${API_URL}/portal/auth/signout`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: PORTAL_HEADERS,
            body: JSON.stringify({ scope }),
        });
        if (!response.ok) {
            // Only our route's own answer says this browser IS signed out (`signedOut: true`): a proxy's 503 while the server
            // restarts never reached it, so nothing was cleared.
            let signedOut: boolean;
            try { signedOut = (JSON.parse(await response.text()) as { signedOut?: unknown } | null)?.signedOut === true; } catch { signedOut = false; }
            throw Object.assign(new Error('Sign-out did not finish.'), { status: response.status, signedOut });
        }
    }

    async portalRpc(action: string, payload: any): Promise<any> {
        // Bounded (PORTAL_RPC_TIMEOUT_MS), the answer's body included; past it the call is refused in words, status 0.
        const bound = new AbortController();
        const timer = setTimeout(() => bound.abort(), PORTAL_RPC_TIMEOUT_MS);
        try {
            return await this.portalCall(action, payload, bound.signal);
        } catch (e) {
            if (bound.signal.aborted) throw Object.assign(new Error(PORTAL_RPC_TIMEOUT_WORDS), { status: 0, timedOut: true });
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    private async portalCall(action: string, payload: any, signal: AbortSignal): Promise<any> {
        // The cookie authenticates (no Authorization header, no token on this page); the header is the
        // dispatcher's CSRF check, which a cross-origin page cannot send without a preflight we never grant.
        const response = await fetch(`${API_URL}/portal`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: PORTAL_HEADERS,
            body: JSON.stringify({ action, payload }),
            signal,
        });

        if (!response.ok) {
            let message = '';
            let code = '';
            let suspended = false;
            let fieldErrors: { field: string; message: string }[] = [];
            // True only when the body is our own JSON envelope (a `message` in words): a proxy's or a CDN's page is not
            // our server answering, whatever its status, so a caller never takes it for a refusal.
            let envelope = false;
            const raw = await response.text().catch(() => '');
            try {
                const error = JSON.parse(raw);
                envelope = !!response.headers.get('content-type')?.includes('application/json')
                    && !!error && typeof error === 'object' && typeof error.message === 'string';
                if (error?.message) message = error.message;
                // A refusal in words carries its code (the dispatcher's PlatformRefusal branch): a caller keys on it.
                if (typeof error?.code === 'string') code = error.code;
                // A form's refusal carries its words by field (the maintenance window's acts): rebuilt key by key.
                if (Array.isArray(error?.errors)) {
                    fieldErrors = error.errors.flatMap((x: unknown) => {
                        const f = x as { field?: unknown; message?: unknown } | null;
                        return f && typeof f.field === 'string' && typeof f.message === 'string' ? [{ field: f.field, message: f.message }] : [];
                    });
                }
                suspended = response.status === 403 && error?.suspended === true;
            } catch {
                // Not JSON — see describeNonJsonError.
            }
            if (suspended) {
                // The dispatcher's account-suspension verdict. Every portal request answers
                // this way now, so notify ONCE and let the portal render the wall; nothing
                // here reloads.
                if (!this.accountSuspendedNotified) {
                    this.accountSuspendedNotified = true;
                    this.onAccountSuspended?.(message || 'This account has been suspended. Please contact support.');
                }
            } else {
                this.handleResponseError(response);
            }
            if (!message) message = describeNonJsonError(`Portal Action ${action}`, response, raw);
            // Callers that retry (services/catalogSync) need the status to tell a
            // transient edge/origin failure from a terminal 401/403/400.
            const err = new Error(message);
            (err as Error & { status?: number; suspended?: boolean }).status = response.status;
            // How long the rate limit asked to be left alone (the export waits it out).
            const retryAfterMs = retryAfterMsOf(response);
            if (retryAfterMs > 0) (err as Error & { retryAfterMs?: number }).retryAfterMs = retryAfterMs;
            if (code) (err as Error & { code?: string }).code = code;
            if (fieldErrors.length > 0) (err as Error & { errors?: { field: string; message: string }[] }).errors = fieldErrors;
            if (suspended) (err as Error & { suspended?: boolean }).suspended = true;
            if (envelope) (err as Error & { envelope?: boolean }).envelope = true;
            throw err;
        }

        if (response.headers.get('content-type')?.includes('application/json')) {
            const body = await response.json();
            return body.data;
        }
    }

    /**
     * Upload a TENANT image to Supabase Storage via the server-proxied endpoint. Sends
     * raw file bytes with the image Content-Type so the server's express.raw parser
     * accepts them; the server resolves the tenant from the subdomain, authenticates
     * the session (the same-origin cookie), gates on the feature's write
     * permission, magic-byte-validates + sharp-re-encodes, and returns { url } for a
     * public feature or { key } for a private (wiki/gov) one. `feature` selects the
     * bucket + permission (see api/orgUploadPerms.ts). Never platform-admin.
     */
    async uploadOrgMedia(file: File | Blob, feature: string): Promise<{ url: string | null; key: string; visibility: 'public' | 'private' }> {
        const headers: Record<string, string> = {};
        if (file.type) headers['Content-Type'] = file.type;
        const response = await fetch(`${API_URL}/org/upload?for=${encodeURIComponent(feature)}`, {
            method: 'POST',
            headers,
            body: file,
        });
        if (!response.ok) {
            this.handleResponseError(response);
            let message = 'Image upload failed';
            try {
                const error = await response.json();
                if (error.message) message = error.message;
            } catch {
                message = response.statusText || message;
            }
            // The status rides on the error: a report's picture tells a full space or the hourly limit from a fault.
            throw Object.assign(new Error(message), { status: response.status });
        }
        const body = await response.json();
        return {
            url: (body.url ?? null) as string | null,
            key: body.key as string,
            visibility: body.visibility as 'public' | 'private',
        };
    }
}

export default new ApiService();
