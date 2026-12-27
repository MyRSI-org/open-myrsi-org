
// v16: environment identity check runs BEFORE any module reads SUPABASE_URL (lib/envGuard.ts).
import './lib/envGuardBoot.js';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import compression from 'compression';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { randomBytes } from 'node:crypto';
import { getClientIp, isSharedAddress } from './lib/clientIp.js';
import { abuseKeyOf, countable404, IPV6_KEY_SUBNET, pageMadeRequest, providerDoor } from './lib/abuseBlackhole.js';
import { jsonOnly, JSON_ONLY_ROUTES } from './lib/jsonOnly.js';
import { parseRealtimeHealthReport } from './lib/realtimeHealth.js';
import { buildConnectSrc } from './lib/cspConnectSrc.js';

import { pruneAuthRateLimitBuckets, prunePortalTransferBuckets, pruneAiSummaryBuckets, pruneStarCommsBuckets, pruneOrgCreateBuckets, pruneRadioTokenBuckets, pruneHrApplicationBuckets, prunePlatformActionBuckets, pruneRsiProbeGate, pruneEamReachBuckets, pruneCommsVoiceBuckets, pruneLedgerSearchBuckets, pruneGovProjectionBuckets, pruneSearchBuckets, pruneWeekBuckets } from './lib/authRateLimit.js';
import { pruneEamNetCache } from './lib/db/eam.js';
import { pruneCapabilityStatusCache } from './lib/db/capabilityStatus.js';
import { postsSettled } from './lib/startedPosts.js';
import { log as baseLog } from './lib/log.js';

const log = baseLog.child({ module: 'server' });

// =============================================================================
// Security: scanner-path early 404 + per-IP abuse blackhole. Lives at the top
// of the middleware stack so probes never reach body parsing, static, or any
// downstream handler. Client IP extraction is in lib/clientIp.ts (shared with
// the services dispatcher's per-action rate limit).
// =============================================================================

/**
 * Paths matched here are returned 404 immediately with no logging beyond a
 * deduped one-liner per IP per minute. They are scanner / probe paths that
 * have no legitimate use on this site (we don't run WordPress, expose .git,
 * etc.). Update sparingly — false positives cost less than false negatives
 * here, but adding a path that overlaps a real route would 404 real users.
 */
const SCANNER_PATH_RE = /^\/(wp-|wordpress|xmlrpc\.php|\.git\b|\.env\b|\.aws\b|\.svn\b|cgi-bin|phpmyadmin|phpMyAdmin|admin\.php|setup\.php|server-status|server-info|wp\d*\/|blog\/wp-|web\/wp-|website\/wp-|news\/wp-|shop\/wp-|cms\/wp-|sito\/wp-|test\/wp-|site\/wp-|wp\/wp-|\d{4}\/wp-)/i;

interface AbuseTracker {
    count: number;        // total bad requests in the current sliding window
    firstSeen: number;    // window start
    blockedUntil: number; // epoch ms; 0 if not blocked
}
const ipAbuseTracker = new Map<string, AbuseTracker>();
const ABUSE_WINDOW_MS = 60_000;       // sliding window for counting
const ABUSE_THRESHOLD = 20;           // bad requests to trip blackhole
const BLOCK_DURATION_MS = 5 * 60_000; // 5 minutes
const MAX_TRACKER_ENTRIES = 5_000;    // hard cap; sheds new entries when full to prevent memory blowup from spray attacks

const lastScannerLog = new Map<string, number>();
const SCANNER_LOG_DEDUPE_MS = 60_000;

// Per-IP dedupe for the stray-navigation recovery log (same cadence as the
// scanner-probe log) so an unauthenticated sprayer can't amplify the log sink.
const lastRecoveryLog = new Map<string, number>();

// Per-IP dedupe for CSP violation reports (same cadence) so a hostile or buggy
// client can't flood the log sink with /api/csp-report posts.
const lastCspReportLog = new Map<string, number>();

/** The scanner and recovery log maps' size bound (the CSP map's): a spray of new addresses clears a map rather than growing it. */
export const LOG_DEDUPE_MAX = 10_000;
/**
 * Whether a once-a-minute log line for this address is due, noting it when it is. Keyed by abuseKeyOf, so an IPv6 visitor is one
 * entry per /56 as the blackhole counts them, never one per address; bounded at LOG_DEDUPE_MAX.
 */
export function logDue(map: Map<string, number>, ip: string, now: number): boolean {
    const key = abuseKeyOf(ip);
    if (now - (map.get(key) || 0) <= SCANNER_LOG_DEDUPE_MS) return false;
    if (!map.has(key) && map.size >= LOG_DEDUPE_MAX) map.clear();
    map.set(key, now);
    return true;
}
/** The two maps logDue keeps, named for the process's own test (tests/serverProcess.test.ts). */
export const logDedupeMaps = { scanner: lastScannerLog, recovery: lastRecoveryLog } as const;

// Periodic cleanup of expired trackers. .unref() so this timer doesn't keep
// the process alive on shutdown.
setInterval(() => {
    const now = Date.now();
    for (const [ip, t] of ipAbuseTracker) {
        if (t.blockedUntil < now && (now - t.firstSeen) > ABUSE_WINDOW_MS * 5) {
            ipAbuseTracker.delete(ip);
        }
    }
    for (const [ip, ts] of lastScannerLog) {
        if (now - ts > SCANNER_LOG_DEDUPE_MS * 5) lastScannerLog.delete(ip);
    }
    for (const [ip, ts] of lastRecoveryLog) {
        if (now - ts > SCANNER_LOG_DEDUPE_MS * 5) lastRecoveryLog.delete(ip);
    }
    for (const [ip, ts] of lastCspReportLog) {
        if (now - ts > SCANNER_LOG_DEDUPE_MS * 5) lastCspReportLog.delete(ip);
    }
    for (const [key, ts] of lastRealtimeHealthLog) {
        if (now - ts > SCANNER_LOG_DEDUPE_MS * 5) lastRealtimeHealthLog.delete(key);
    }
    pruneAuthRateLimitBuckets(now);
    pruneRsiProbeGate(now);
    prunePortalTransferBuckets(now);
    pruneAiSummaryBuckets(now);
    pruneStarCommsBuckets(now);
    pruneOrgCreateBuckets(now);
    pruneRadioTokenBuckets(now);
    pruneHrApplicationBuckets(now);
    pruneEamReachBuckets(now);
    pruneLedgerSearchBuckets(now);
    pruneSearchBuckets(now);
    pruneWeekBuckets(now);
    pruneGovProjectionBuckets(now);
    pruneCommsVoiceBuckets(now);
    pruneEamNetCache(now);
    pruneCapabilityStatusCache(now);
    prunePlatformActionBuckets(now);
    prunePerUserActionBuckets(now);
    pruneOrgUploadBuckets(now);
    pruneFeedRateLimitBuckets(now);
    pruneServiceWorkerCache(now);
    if (isOpen()) void billingDb.learnEndedSessions();
}, 60_000).unref?.();

/** One bad request counted against its address's key (lib/abuseBlackhole.ts says which count, and the key). */
function bumpAbuseCounter(ip: string): void {
    if (ip === 'unknown') return;
    const key = abuseKeyOf(ip);
    const now = Date.now();
    let t = ipAbuseTracker.get(key);
    if (!t) {
        // Evict the oldest entry to make room when the cap is hit. Previously we
        // returned early, which silently stopped tracking *every* new IP for up
        // to 60s — an attacker could fill the map with spray traffic and pin
        // out everyone else's protection. Map iteration order is insertion
        // order, so the first key is the oldest. Prefer evicting an entry whose
        // block has already expired so an actively-blocked IP isn't released
        // simply because it happens to be the oldest.
        if (ipAbuseTracker.size >= MAX_TRACKER_ENTRIES) {
            let evicted = false;
            for (const [oldIp, oldT] of ipAbuseTracker) {
                if (oldT.blockedUntil < now) {
                    ipAbuseTracker.delete(oldIp);
                    evicted = true;
                    break;
                }
            }
            if (!evicted) {
                const oldest = ipAbuseTracker.keys().next().value;
                if (oldest) ipAbuseTracker.delete(oldest);
            }
        }
        t = { count: 0, firstSeen: now, blockedUntil: 0 };
        ipAbuseTracker.set(key, t);
    }
    if (now - t.firstSeen > ABUSE_WINDOW_MS) {
        t.count = 0;
        t.firstSeen = now;
    }
    t.count += 1;
    if (t.count >= ABUSE_THRESHOLD && t.blockedUntil < now) {
        t.blockedUntil = now + BLOCK_DURATION_MS;
        log.info('ip blackholed', { ip, blockSeconds: BLOCK_DURATION_MS / 1000, badRequests: t.count, windowSeconds: ABUSE_WINDOW_MS / 1000 });
        // Fires ONCE per trip (guarded by blockedUntil) — blocked IPs are 404'd at the
        // gate before reaching any handler, so this never write-amplifies.
        securityAudit({ event: 'abuse.ip.blackholed', outcome: 'locked_out', actorIp: ip, details: { badRequests: t.count, blockSeconds: BLOCK_DURATION_MS / 1000 } });
    }
}

function isBlocked(ip: string): boolean {
    const t = ipAbuseTracker.get(abuseKeyOf(ip));
    return !!t && t.blockedUntil > Date.now();
}

// Import Handlers
// Note: We need to import the built versions or ensure ts-node is used. 
// Since we are compiling to dist-server, these relative imports will be resolved relative to dist-server/server.js
// api/index -> ./api/index.js
import handlerFn from './api/index.js';
import servicesFn, { validatePermissionMap, prunePerUserActionBuckets, AUTH_RATE_LIMIT_EXEMPT } from './api/services.js';
import { bodyCapOf, bodyPlaceOf, declaredWithin, jsonAnyone, jsonMember, readImportBody } from './api/importBody.js';
import { bodyRoom } from './api/bodyRoom.js';
import { requestAllowance } from './api/requestAllowance.js';
import { staticFileHeaders } from './lib/staticHeaders.js';
import { requestHostKey, requestHostOf } from './lib/requestHost.js';
import queryFn, { handleManifest, pruneFeedRateLimitBuckets } from './api/query.js';
import orgUploadFn, { pruneOrgUploadBuckets } from './api/orgUpload.js';
import swFn from './api/sw.js';
import versionFn from './api/version.js';
import statusFn from './api/status.js';
import publicFn from './api/public.js';

import discordInteractionsFn from './api/discordInteractions.js';
import livekitWebhookFn from './api/livekitWebhook.js';
import liveFn from './api/live.js';
import liveBoardFn from './api/liveBoard.js';
import { liveHub } from './lib/live/hub.js';
import { LIVE_OPENS_PER_MINUTE } from './lib/liveWire.js';
import { holdInPlatformClose, holdUploads } from './lib/maintenanceAdmin.js';
import { cookiesAreSecure, trustProxyHops } from './lib/installation.js';
import { letRestart } from './lib/restart.js';
import { isOpen, startGate, whenOpen } from './lib/start.js';
import { startUp } from './lib/setup/startUp.js';
import { cspReportLine } from './lib/cspReport.js';
import { discordDoorLimiters, interactionBody } from './lib/commsBot/doorLimit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Fail fast at startup if required secrets are missing in production — catches
// misconfig on boot instead of on the first webhook / first token verify.
if (process.env.NODE_ENV === 'production') {
    const requiredEnvVars: Array<[string, string]> = [
        ['SECRETS_ENCRYPTION_KEY', 'Org integration secrets (Discord/LiveKit/Gemini/feed keys) would otherwise be stored UNENCRYPTED. encryptSecret now fails closed, so saving any secret would error. Set it before serving traffic.'],
    ];
    const missing = requiredEnvVars.filter(([name]) => !process.env[name]);
    if (missing.length > 0) {
        for (const [name, hint] of missing) {
            log.error('required env var not set', { name, hint });
        }
        throw new Error(`Startup aborted: missing required env vars: ${missing.map(m => m[0]).join(', ')}`);
    }

}

const app = express();
// Don't advertise the framework (Express sets `X-Powered-By: Express` by default).
app.disable('x-powered-by');
app.set('trust proxy', trustProxyHops());
const port = process.env.PORT || 3000;

// The security headers before anything can answer (securityHeaders, below).
app.use(securityHeaders);

// For the host's health check: the process is up. No database, no limit, and the same answer while the app waits to open.
app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok' });
});

// --- Early scanner / blackhole gate ---
// First middleware in the chain so blocked IPs and known-scanner paths
// never trigger body parsing, static lookup, or any downstream handler.
// Stashes the resolved client IP on req for downstream use. The bot's interactions pass a blocked address
// (providerDoor, lib/abuseBlackhole.ts): Discord calls from shared addresses, and a stranger can make one of them trip the block.
app.use((req, res, next) => {
    const ip = getClientIp(req);
    (req as any)._clientIp = ip;

    if (isBlocked(ip) && !isSharedAddress(req) && !providerDoor(req.method, req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(404).send('Not Found');
    }
    if (SCANNER_PATH_RE.test(req.path)) {
        if (!pageMadeRequest(req.headers) && !isSharedAddress(req)) bumpAbuseCounter(ip);
        if (logDue(lastScannerLog, ip, Date.now())) log.info('scanner probe', { ip, method: req.method, path: req.path });
        res.setHeader('Cache-Control', 'no-store');
        return res.status(404).send('Not Found');
    }
    next();
});

// Until the database is ready, nothing past here answers but the waiting page (lib/start.ts).
app.use(startGate);

// Every limit counts by the visitor's own address (getClientIp, lib/clientIp.ts), as the abuse block and the sign-in limits do: by a
// proxy's address all visitors would share one bucket. IPv6 counts by /56, so nobody walks through their own range for more, and the
// size is written out so a new default of the library cannot change it. Declared here because the bot's route below needs it first.
const clientIpKey = (req: express.Request): string => ipKeyGenerator(getClientIp(req), IPV6_KEY_SUBNET);

// The Discord bot's signed route: the signature covers the RAW bytes, so it sits ahead of express.json, and ahead of the global limiter, because Discord
// calls from few addresses and a real member's command must never queue behind a flood. Its own limiter counts only refusals, and rightly: a signed
// interaction is provably Discord's, so what an outsider can produce (a 401) is all that counts, per address AND door, so one org's refusals never hold
// another org's deliveries from Discord's shared addresses. The door is the path's org only when the body names that org's application, so the limiter runs
// behind the raw parser (64 kb): a capped caller's body is read before its 429, and a body the parser refuses is counted at the unknown door
// (lib/commsBot/doorLimit.ts). An aborted delivery gives its slot back. The window's rule is the handler's, from the settings read: a close answers in
// words (HTTP 200), because Discord shows a member its own failure text for anything else.
const [discordInteractionAbortRelease, discordInteractionLimiter] = discordDoorLimiters(clientIpKey);
app.post('/api/discord/interactions/:orgId', discordInteractionAbortRelease, interactionBody(declaredWithin('64kb', 'application/json', express.raw({ type: 'application/json', limit: '64kb' }))), discordInteractionLimiter, async (req, res) => {
    try {
        await discordInteractionsFn(req, res);
    } catch {
        // Fixed words: nothing a failure can carry (the body, a token) reaches a log.
        log.error('discord interaction error');
        if (!res.headersSent) res.status(500).json({ message: 'Internal Server Error' });
    }
});

// An org's own LiveKit telling us who joined (api/livekitWebhook.ts), beside the bot's door and for the same reasons: the signature (LiveKit's JWT,
// with the org's own key and secret) covers the RAW body's hash, and LiveKit Cloud sends every project's webhooks from shared addresses, so the
// global limiter (100 a minute an address) would hold one org's joins behind another's. Its limiters count only refusals: a signed delivery is
// provably that org's LiveKit (its joins have their own ceiling, per org, in lib/livekitDoor.ts). A 401 counts per address AND door (the path's org,
// 120 a minute), so one org's refusals never hold another's, and on the address alone (600 a minute, high enough for LiveKit Cloud's shared
// addresses), so an address that names a fresh door each time is still bounded. Every refusal is the same 401, an org with LiveKit or without and a
// door that is no org id, so counting them on the address tells nobody which doors exist; none reads anything: the door answers from memory. The
// platform-wide close answers 503 before any read, and LiveKit retries. 64 kb: a join event is a few hundred bytes.
const livekitWebhookRefusalLimiter = rateLimit({
    windowMs: 60_000, max: 600, standardHeaders: true, skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
    keyGenerator: clientIpKey,
});
const livekitWebhookLimiter = rateLimit({
    windowMs: 60_000, max: 120, standardHeaders: true, skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
    keyGenerator: (req) => `${clientIpKey(req)}|${String(req.params.orgId ?? '').slice(0, 40)}`,
});
app.post('/api/livekit/webhook/:orgId', livekitWebhookRefusalLimiter, livekitWebhookLimiter, holdInPlatformClose,
    declaredWithin('64kb', ['application/webhook+json', 'application/json'], express.raw({ type: ['application/webhook+json', 'application/json'], limit: '64kb' })),
    async (req, res) => {
        try {
            await livekitWebhookFn(req, res);
        } catch {
            // Fixed words: nothing a failure can carry (the body, the header) reaches a log.
            log.error('livekit webhook error');
            if (!res.headersSent) res.status(500).json({ message: 'Internal Server Error' });
        }
    });

// The global limiter (api/requestAllowance.ts, mounted on '/api' below the parsers): its body-free first pass here, ahead of every
// parser. A request with a body whose count is already spent is refused 429 before a byte of it is read, and the connection
// closed; a member past their own allowance has their body read at 64 kB. It counts nothing: the limiter below counts what it lets
// through, so the body-dependent rules (sign-out, the auth limiter) run after the parse as before.
const apiLimiter = requestAllowance(clientIpKey);
const bodyFreeApiLimiter = apiLimiter.beforeBody;
app.use('/api', bodyFreeApiLimiter);
// Partners' servers. Ahead of every other door: a key is asked for before a body is read. Every server of this family paces
// itself under this many calls a minute from one address.
const partnerLimiter = rateLimit({ windowMs: 60_000, max: 20, standardHeaders: true, keyGenerator: clientIpKey });
app.use('/api/alliance', partnerLimiter, linkRoutes());
// myrsi.org, once, while this server connects to it: from memory, before anything reads a body or the database.
const myrsiProofLimiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, keyGenerator: clientIpKey });
app.get('/api/myrsi-link', myrsiProofLimiter, answerProof);
// A body takes room before it is read and gives it back when its request is over, so a burst cannot fill the process. No path here:
// the size rule reads the whole address.
app.use(bodyRoom((req) => bodyPlaceOf(req, clientIpKey)));

// The doors that speak JSON refuse everything else here, ahead of the parsers (lib/jsonOnly.ts): a same-site form carries the
// member's cookie and can send anything but application/json.
app.post([...JSON_ONLY_ROUTES], jsonOnly);

// Parse JSON/form bodies under a cap set by who is sending and to where (api/importBody.ts): 64kb for anyone on any route, 4mb
// for a signed session at the dispatcher, and the 10mb a file import needs only once its sender is known to hold the import's
// permission (readImportBody, behind the global limiter). Discord's door keeps its raw parser above; the beacons their own below.
//
// The two beacons have their own small parsers, mounted by path and above the global ones: the first parser to read a request is the
// only limit it has, so a limit set later would do nothing. Each takes JSON and forms, because a parser passes on a type it does not
// name, and the next one would then read it under a larger limit.
const FORM = 'application/x-www-form-urlencoded';
const CSP_REPORT_TYPES = ['application/csp-report', 'application/reports+json', 'application/json'];
app.use('/api/realtime-health', declaredWithin('2kb', 'application/json', express.json({ limit: '2kb' })));
app.use('/api/realtime-health', declaredWithin('2kb', FORM, express.urlencoded({ extended: true, limit: '2kb' })));
app.use('/api/csp-report', declaredWithin('16kb', CSP_REPORT_TYPES, express.json({
    type: CSP_REPORT_TYPES,
    limit: '16kb',
})));
app.use('/api/csp-report', declaredWithin('16kb', FORM, express.urlencoded({ extended: true, limit: '16kb' })));

// The token is read and verified as the dispatcher reads it, header or cookie (a reloaded tab holds only the cookie), so a forged
// or expired one earns nothing. A named import is left unread here: readImportBody takes it once its sender has been judged.
app.use((req, res, next) => {
    const cap = bodyCapOf(req);
    if (cap === 'import') return next();
    return (cap === 'member' ? jsonMember : jsonAnyone)(req, res, next);
});
// No global form parser: no door of ours reads a form but the two above (each on its own small cap), and every JSON door
// refuses one (jsonOnly above).
/** A parser's limit in bytes, as a person reads it. */
const sizeWords = (bytes: unknown): string | null => {
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
    if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
    if (bytes % 1024 === 0) return `${bytes / 1024} kB`;
    return `${bytes} bytes`;
};
// A body the parser refused is answered in words (JSON), never by Express's default page (an HTML page carrying the parser's
// SyntaxError, and in production a logged stack holding a slice of the body). An over-cap body names the limit that applied to
// this door; a body that is not JSON, or in an encoding or charset the parser cannot read, says so. Nothing of the body, the
// parser's message or its stack is logged or answered. Every other error goes on to next().
const BODY_REFUSAL_WORDS: Readonly<Record<string, { status: number; message: string }>> = {
    'entity.parse.failed': { status: 400, message: 'The request body is not valid JSON.' },
    'encoding.unsupported': { status: 415, message: 'The request body is in an encoding this server does not read.' },
    'charset.unsupported': { status: 415, message: 'The request body is in a character set this server does not read. Send it as UTF-8.' },
};
const bodyRefused: express.ErrorRequestHandler = (err: { type?: string; status?: number; statusCode?: number; limit?: unknown } | null, _req, res, next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
        const limit = sizeWords(err.limit);
        return res.status(413).json({ success: false, message: limit ? `Request body too large. This request may carry at most ${limit}.` : 'Request body too large.' });
    }
    const refusal = err && typeof err.type === 'string' && Object.prototype.hasOwnProperty.call(BODY_REFUSAL_WORDS, err.type)
        ? BODY_REFUSAL_WORDS[err.type] : undefined;
    if (refusal) return res.status(refusal.status).json({ success: false, message: refusal.message });
    return next(err as Error);
};
app.use(bodyRefused);
app.use(compression());

// Security Headers Middleware: registered first of all, above the early gate (app.use(securityHeaders) there), so every answer carries
// them, the early refusals, the signed doors, the parsers' words and the last error handler's included.
function securityHeaders(_req: express.Request, res: express.Response, next: express.NextFunction): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    // X-XSS-Protection is deprecated (dropped by modern browsers; its legacy
    // auditor had its own info-leak issues). Explicitly disable — CSP is the control.
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Isolate the browsing context (cross-window XS-leaks / window.opener abuse).
    // OAuth here is a top-level redirect, not a popup postMessage handshake, so
    // same-origin is safe.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Block this origin's responses from being read as a no-cors subresource by an
    // unrelated site (Spectre-class / cross-origin resource inclusion hardening).
    // `same-site` (not same-origin) so cross-subdomain loads tenant<->TLD still work;
    // the intentionally-public /media + /api/manifest routes override to cross-origin.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    // Legacy Adobe cross-domain policy file lookups — deny.
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    // Lock down powerful features. microphone=(self) stays for LiveKit voice
    // (radio); camera/geolocation/payment/usb are unused → fully disabled. Video
    // embeds manage their own fullscreen via the iframe `allow` attribute, so we
    // deliberately do NOT restrict fullscreen here.
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');

    // Per-request CSP nonce. The SSR handler (api/index.ts) stamps this onto the <script> tags it serves so script-src can drop
    // 'unsafe-inline' — any XSS sink that bypasses DOMPurify can no longer execute injected inline script. HTML responses are
    // no-store, so the nonce is always fresh per document. style-src keeps 'unsafe-inline' — REQUIRED by React's inline style={{...}}
    // attributes + the boot splash's many style="" attributes, which cannot carry a nonce (CSP nonces apply to <style>/<script>
    // elements, not style attributes); removing it would mean rewriting every inline style to a class for no real gain. connect-src
    // names the project's storage object path (the report picture inlines images) and nothing else of Supabase, never the platform
    // wildcard: no browser code talks to it. LiveKit keeps its wildcard on purpose — LIVEKIT_URL is per-org. See
    // lib/cspConnectSrc.ts. img-src/media-src keep `https:` by necessity (arbitrary org logo/hero/sound URLs); `blob:` is the
    // report's own picture, drawn from memory before it is sent (an <img> runs nothing). The vestigial Tailwind CDN allowance is
    // dropped — Tailwind v4 is compiled via vite. font-src is 'self' alone: the build inlines no font (vite.config.ts
    // assetsInlineLimit), so no face loads a data: font.
    const cspNonce = randomBytes(16).toString('base64');
    res.locals.cspNonce = cspNonce;
    // For every answer: the voice server is the one in force now, saved in the console or set here (lib/liveKitAddress.ts).
    const connectSrc = buildConnectSrc();

    // CSP violation reports -> /api/csp-report (Reporting API `report-to` for modern
    // browsers; legacy `report-uri` for Safari/Firefox). Helps catch a missed
    // connect-src host or a real XSS-probe attempt instead of failing silently.
    res.setHeader('Reporting-Endpoints', 'csp-endpoint="/api/csp-report"');
    res.setHeader('Content-Security-Policy', `default-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${cspNonce}' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src ${connectSrc}; font-src 'self'; frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://open.spotify.com https://calendar.google.com https://www.google.com https://docs.google.com https://drive.google.com; media-src 'self' blob: https:; manifest-src 'self'; report-uri /api/csp-report; report-to csp-endpoint;`);
    // Only when this address is https, and never `preload`: the domain is the owner's to promise for.
    if (process.env.NODE_ENV === 'production' && cookiesAreSecure()) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
}

// Request Logging
// - Production: method + status + path + tenant subdomain (no query string, avoids
//   leaking session/auth params like ?code=, ?token= to log storage).
// - Dev: full URL with query string for easier debugging.
// Tenant subdomain is derived from the Host header so faults can be traced to an org.
app.use((req, res, next) => {
    const isProd = process.env.NODE_ENV === 'production';
    const start = Date.now();
    const host = requestHostOf(req);
    const cleanHost = host.split(':')[0].toLowerCase();
    const subdomain = cleanHost.split('.')[0] || '-';
    const ip = (req as any)._clientIp || getClientIp(req);
    res.on('finish', () => {
        const dur = Date.now() - start;
        // Count non-scanner 404s towards the abuse threshold so wordlist
        // scanners that don't match SCANNER_PATH_RE still trip the blackhole.
        // Scanner-path 404s are already counted by the early-block middleware.
        // Never an API's 404, a hashed asset's (a stale service worker in a deploy
        // window), or one a page made the browser ask for (lib/abuseBlackhole.ts).
        if (res.statusCode === 404 && countable404(req.originalUrl.split('?')[0]) && !pageMadeRequest(req.headers) && !isSharedAddress(req)) bumpAbuseCounter(ip);

        // Response size (when Express set Content-Length — i.e. most JSON/string
        // responses) so the log store can surface large payloads; omitted for
        // streamed responses with no known length.
        const bytes = Number(res.getHeader('content-length')) || undefined;
        if (isProd) {
            // Path only, no query — avoids persisting sensitive params.
            log.info('request', { method: req.method, status: res.statusCode, path: req.path, ip, org: subdomain, durationMs: dur, bytes });
        } else {
            log.info('request', { method: req.method, status: res.statusCode, hostname: req.hostname, url: req.originalUrl, ip, durationMs: dur, bytes });
        }
    });
    next();
});

// Serve Static Frontend (Vite Build Output)
// We assume 'dist' is sibling to 'dist-server' or in root.
// If running from dist-server/server.js, root is ../
const distPath = path.resolve(__dirname, '../dist');

// Serve static assets, but NOT index.html automatically for the root route, so we can let the SSR handler do its job. The headers
// (lib/staticHeaders.ts): HTML never cached by CDN/browser (prevents stale chunk references after deploys), hashed assets
// (JS/CSS) long-term, and a file under media/ readable cross-origin so tenant subdomains load the platform's icons. A request to
// /api/ never asks the disk: nothing is served from there, and the stat it cost waits on the same four threads as an image being
// re-encoded.
const serveStatic = express.static(distPath, {
    index: false,
    setHeaders: staticFileHeaders(distPath),
});
app.use((req, res, next) => (req.path.startsWith('/api/') ? next() : serveStatic(req, res, next)));
// A /media address that matches no file is a 404 here, never the page: the page is not a picture, and the SSR catch-all
// below would otherwise answer it under any path that has no dot.
app.use('/media', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).type('text/plain').send('Not Found');
});

// Rate Limiting
// GET /api/status (api/status.ts): what the closed and outage pages poll every 30 s. Ahead of the global limiter, on its own: a
// household of tabs on a closed page must not use up the budget for everything else. Public, memory only, never a close's 503.
const statusLimiter = rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true, keyGenerator: clientIpKey });
app.get('/api/status', statusLimiter, async (req, res) => {
    try {
        await statusFn(req, res);
    } catch (e) {
        log.error('status route error', { err: e });
        if (!res.headersSent) res.status(500).json({ error: 'status error' });
    }
});

// GET /api/live: the live relay's stream, one per tab. Here, after the security headers and the request log (both apply) and ahead
// of the global limiter, with its own (opens a minute per address): an open stream is one request however long it lives, and a
// tab's reconnects must never use up the budget for everything else.
const liveLimiter = rateLimit({ windowMs: 60_000, max: LIVE_OPENS_PER_MINUTE, standardHeaders: true, keyGenerator: clientIpKey });
app.get('/api/live', liveLimiter, async (req, res) => {
    try {
        await liveFn(req, res);
    } catch (e) {
        log.error('live route error', { err: e });
        if (!res.headersSent) res.status(500).json({ message: 'Internal Server Error' });
        else res.end();
    }
});
// The board's stream (api/liveBoard.ts): the same place and the same limiter (its opens count with the org stream's).
app.get('/api/live/board/:operationId', liveLimiter, async (req, res) => {
    try {
        await liveBoardFn(req, res);
    } catch (e) {
        log.error('live board route error', { err: e });
        if (!res.headersSent) res.status(500).json({ message: 'Internal Server Error' });
        else res.end();
    }
});

// The global limiter (api/requestAllowance.ts): a verified member's session is counted on the member (300 a minute, with 1,500 a
// minute for the address's signed-in requests together), everything else and every portal door on the address (100 a minute).
app.use('/api', apiLimiter);

// A file import's body, read behind the limiter and for its own permission's holders alone (api/importBody.ts).
app.post('/api/services', readImportBody);
app.use('/api/services', bodyRefused);

// Public page endpoints — unauth, GET-only, tighter per-(ip+slug) rate limit.
// The global apiLimiter already applies; this is an additional cap to deter
// scraping/abuse of the unauthenticated endpoints.
const publicLimiter = rateLimit({
    windowMs: 60_000,
    max: 30,
    standardHeaders: true,
    // Key on the real client IP only. The slug used to be part of the key, but that
    // let a scraper multiply its 30/min budget by varying the attacker-controlled
    // ?slug param; per-IP is the cap that matters for the unauthenticated surface.
    keyGenerator: clientIpKey,
});
app.get('/api/public', publicLimiter, holdInPlatformClose, async (req, res) => {
    try {
        await publicFn(req, res);
    } catch (e) {
        log.error('api public error', { err: e });
        if (!res.headersSent) res.status(404).json({ error: 'not_found' });
    }
});

// Per-user, per-org dynamic data must NEVER be cached at the edge.
// Without an explicit Cache-Control, Cloudflare (and other intermediaries)
// can cache JSON GET responses based on URL alone, serving one user's data
// to another user in the same org. Apply on every dynamic RPC endpoint.
function noStore(res: express.Response): void {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vary', 'Authorization, Cookie');
}

// Auth actions (Discord OAuth callback, initial setup finalisation) ride
// the global limiter (100 a minute per address, signed out), which leaves enough headroom for
// credential-stuffing-style probing across many user accounts via the
// callback. This limiter caps auth:* dispatches at 10/min/IP — well above
// any legitimate retry pattern, well below useful probing throughput.
// Applied as a per-route middleware that inspects the parsed JSON body
// and only triggers when action.startsWith('auth:'), so non-auth RPCs are
// unaffected and continue to hit the global limiter alone.
//
// AUTH_RATE_LIMIT_EXEMPT is honoured HERE as well as in the dispatcher. This
// middleware runs first, so an exemption written only at api/services.ts:1201 was
// dead on the wire: auth:begin_oauth's documented "rides the global limiter" had
// never been true (this bucket counted it since 42b03f6), and the VERIFY step's
// auth:check_rsi poll (7.5 req/min per tab, more with CHECK NOW) was tripping the
// 10/min cap for anyone sharing an IP — the venue case the exemption exists for —
// and telling a member who was only waiting "too many authentication attempts".
// tests/authLimiterExempt.test.ts drives this chain over real HTTP.
const authActionLimiter = rateLimit({
    windowMs: 60_000,
    max: 10,
    standardHeaders: true,
    keyGenerator: clientIpKey,
    message: { message: 'Too many authentication attempts. Please wait a minute and try again.' },
});
app.use('/api/services', (req, res, next) => {
    const action = (req as express.Request).body?.action;
    if (typeof action === 'string' && action.startsWith('auth:') && !AUTH_RATE_LIMIT_EXEMPT.includes(action)) {
        return authActionLimiter(req, res, next);
    }
    next();
});

// API Routes
app.post('/api/services', async (req, res) => {
    noStore(res);
    try {
        // Adapt Express req/res to Vercel-like handler expectation
        await servicesFn(req, res);
    } catch (e) {
        log.error('api service error', { err: e });
        if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
    }
});

app.get('/api/query', async (req, res) => {
    noStore(res);
    try {
        await queryFn(req, res);
    } catch (e) {
        log.error('api query error', { err: e });
        if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' });
    }
});

// Tenant image upload (raw image bytes, not JSON). A dedicated per-IP limiter on top of the global /api cap; the
// auth gate (same-origin + tenant session + feature-perm) + a per-user throttle live in the handler, which reads the
// body after them (lib/uploadBody.ts); every byte is re-encoded through sharp before it lands.
const orgUploadLimiter = rateLimit({ windowMs: 60_000, max: 40, standardHeaders: true, keyGenerator: clientIpKey });
app.post('/api/org/upload',
    orgUploadLimiter,
    holdUploads('org'),
    async (req, res) => {
        noStore(res);
        try {
            await orgUploadFn(req, res);
        } catch (e) {
            log.error('api org upload error', { err: e });
            if (!res.headersSent) res.status(500).json({ message: 'Upload failed' });
        }
    });

// CSP violation report sink (referenced by the CSP report-uri/report-to above).
// Unauthenticated by design — browsers post reports without credentials. Always 204
// fast, never throws, per-IP deduped so a hostile/buggy client can't flood the log
// sink, and a small body cap. Rides the global /api limiter. Its own json parser
// handles the report content-types the global application/json parser skips
// (application/csp-report, application/reports+json). Body cap + content types are
// mounted by path above, ahead of the global parsers — a parser declared here would
// never see the stream.
app.post('/api/csp-report',
    (req, res) => {
        res.status(204).end();
        try {
            const ip = (req as any)._clientIp || getClientIp(req);
            const now = Date.now();
            if (now - (lastCspReportLog.get(ip) || 0) < SCANNER_LOG_DEDUPE_MS) return;
            if (lastCspReportLog.size > 10_000) lastCspReportLog.clear();
            lastCspReportLog.set(ip, now);
            // An origin and a path, never a whole address (lib/cspReport.ts).
            const line = cspReportLine(req.body);
            if (line) log.warn('csp violation', { ip, ...line });
        } catch { /* ignore malformed reports */ }
    });

// Realtime health beacon.
//
// The client posts here when a realtime channel fails to join or drops. It exists
// because every other realtime diagnostic is `debugLog`, which compiles to a no-op
// in production (lib/debugLog.ts) — so without this endpoint a channel that stops
// joining is invisible: the dashboard renders, the data silently stops updating.
// That is the signal the private-channel rollout is gated on.
//
// Shaped exactly like /api/csp-report above: 204 first, tiny body cap, per-IP
// dedupe against the same window, and everything inside a try/catch so a malformed
// report can never be more than a dropped line. UNAUTHENTICATED by design — a
// client whose session is the thing that broke must still be able to tell us — so
// the body is treated as untrusted and only three narrow fields are logged.
const lastRealtimeHealthLog = new Map<string, number>();

// Body cap mounted by path above.
app.post('/api/realtime-health',
    (req, res) => {
        res.status(204).end();
        try {
            const ip = (req as any)._clientIp || getClientIp(req);
            // Every field allowlisted, in the module that also defines what the client
            // emits, so the two cannot drift. An unrecognised channel or status
            // rejects the whole report rather than being coerced into the dedupe key.
            const report = parseRealtimeHealthReport(req.body);
            if (!report) return;
            const { channel, status, organizationId } = report;

            // Deduped on IP + CHANNEL + STATUS, not on IP alone.
            //
            // IP-alone is what /api/csp-report does, and it is the wrong shape here:
            // members of one org share a NAT address, so the first client to report
            // would silence every other client behind it for the whole window —
            // including a genuinely dark tab reporting a different failure. This
            // signal exists precisely to catch "SOME clients are dark", so collapsing
            // distinct reports from distinct clients defeats its only purpose.
            const now = Date.now();
            const dedupeKey = `${ip}|${channel}|${status}`;
            if (now - (lastRealtimeHealthLog.get(dedupeKey) || 0) < SCANNER_LOG_DEDUPE_MS) return;
            // Bounded, like the other trackers. The outright cap stays as the
            // backstop against IP spray.
            if (lastRealtimeHealthLog.size > 10_000) lastRealtimeHealthLog.clear();
            lastRealtimeHealthLog.set(dedupeKey, now);

            log.warn('realtime channel failure reported by client', { ip, channel, status, organizationId });
        } catch { /* ignore malformed reports */ }
    });

// PWA Service Worker — must never be cached by Cloudflare/browser.
//
// It sits OUTSIDE the `/api` limiter mount and api/sw.ts runs an org-scoped settings
// query on every hit, while pwa-init.js fetches it twice per page load (register +
// a forced update()). So it was an unauthenticated, unthrottled, uncached DB read.
// Two bounds, in this order:
//   1. A short-TTL in-process cache of the GENERATED script, keyed by the normalised
//      Host header — the exact input resolveContext() keys on, so a hit can never
//      serve one tenant's branding under another tenant's host. The body varies only
//      by host (DEPLOY_ID is fixed for the process lifetime), so host is the complete
//      key. A branding edit takes effect within the TTL.
//   2. A per-IP limiter. Sized generously (60/min ≈ 30 page loads/min from a single
//      IP) because a 429 here breaks service-worker registration for a real user, and
//      the cache above has already removed the per-request DB cost. The response is
//      still no-store at the CDN — the DEPLOY_ID inside it must change per deploy.
const SW_CACHE_TTL_MS = 30_000;
const SW_CACHE_MAX = 500;
const swCache = new Map<string, { body: string; expires: number }>();

function pruneServiceWorkerCache(now: number): void {
    for (const [key, entry] of swCache) {
        if (entry.expires <= now) swCache.delete(key);
    }
}

/** The host resolveContext() keys on, normalised (port stripped, lower-cased): lib/requestHost.ts, one rule for every door. */
function hostCacheKey(req: express.Request): string {
    return requestHostKey(req);
}

// 150/min/IP, NOT 60. public/pwa-init.js fetches /sw.js TWICE per page load
// (register() + registration.update()), so a 60 budget is really ~30 page loads —
// tighter than the 60 the SSR route itself allows, i.e. the service worker would be the
// first thing to 429. That matters most exactly when it must not: on a deploy,
// `controllerchange` reloads every open tab at once, so an office NAT with a dozen
// members × a few tabs bursts well past 60 and the losers are stranded on the stale
// worker until the window clears. 150 keeps ~75 page loads/min per address while still
// bounding the uncached settings read this route performs.
const swLimiter = rateLimit({ windowMs: 60_000, max: 150, standardHeaders: true, keyGenerator: clientIpKey });
app.get('/sw.js', swLimiter, async (req, res) => {
    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

    const key = hostCacheKey(req);
    const now = Date.now();
    const hit = swCache.get(key);
    if (hit && hit.expires > now) {
        return res.status(200).send(hit.body);
    }

    try {
        // Capture the generated script on its way out. Scoped to THIS response object
        // (the prototype method is untouched), and only a 200 string body is stored —
        // an error page or a partial write is never cached.
        const originalSend = res.send.bind(res);
        (res as unknown as { send: (body: unknown) => unknown }).send = (body: unknown) => {
            if (typeof body === 'string' && res.statusCode === 200) {
                if (swCache.size >= SW_CACHE_MAX && !swCache.has(key)) {
                    const oldest = swCache.keys().next().value;
                    if (oldest !== undefined) swCache.delete(oldest);
                }
                swCache.set(key, { body, expires: Date.now() + SW_CACHE_TTL_MS });
            }
            return originalSend(body as string);
        };
        await swFn(req, res);
    } catch (e) {
        log.error('sw error', { err: e });
        if (!res.headersSent) res.status(500).send('SW Error');
    }
});

// Build-version probe — the client polls this and compares the returned buildId
// against the window.__BUILD_ID__ injected into its loaded HTML to detect a new
// deploy and show a graceful "reload to update" banner (DeployUpdateBanner) before
// it hits a stale chunk. Public, no DB, never cached.
app.get('/api/version', (req, res) => {
    try {
        versionFn(req, res);
    } catch (e) {
        log.error('version route error', { err: e });
        if (!res.headersSent) res.status(500).json({ error: 'version error' });
    }
});

// PWA Manifest — CORS enabled for cross-origin tenant subdomain → TLD fetches
app.options('/api/manifest', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
});
app.get('/api/manifest', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    // Public branding manifest, fetched cross-origin (tenant subdomain -> TLD); relax
    // the global same-site CORP default to match the ACAO above.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    try {
        // Call the manifest sub-handler DIRECTLY.
        //
        // A trailing `#` makes Express/parseurl treat the appended text as a fragment and
        // DISCARD it, so `/api/manifest?target=state#` reached handleState (verified
        // against express 5.2.1). handleState still fully authenticates, so no new data
        // was readable, but the response then rode THIS route:
        // `Access-Control-Allow-Origin: *`, no noStore(), and the one route deliberately
        // marked edge-cacheable. Do not reintroduce the rewrite — the target must be
        // structurally unforgeable, not dependent on two parsers agreeing.
        await handleManifest(req, res);
    } catch (e) {
        log.error('manifest error', { err: e });
        if (!res.headersSent) res.status(500).json({ error: 'Manifest Error' });
    }
});

// SSR / Metadata Handler (The Catch-All)
// Intercept all GET requests that accept HTML
//
// RATE LIMIT. Every request that reaches here renders HTML through api/index.ts, which
// resolves the tenant context and reads branding/OpenGraph settings — uncached DB work
// on an unauthenticated path, and the only /api-free surface with no limiter at all.
//
// SIZING: this is the HTML DOCUMENT, not the data path. The dashboard is a SPA — after
// the first load it routes client-side and talks to /api (its own limiter),
// so a real member generates a handful of hits here per session (initial load, a
// reload, a second tab, a PWA relaunch, the post-deploy update reload). 60/min/IP is
// therefore ~1 full page load per second sustained from one address: an order of
// magnitude above the worst legitimate pattern, including several people behind one
// office NAT, while still capping a scraper/flood at 60 uncached renders a minute.
// A 429 here is a blank page for a real user, so the limit is deliberately loose.
//
// The limiter SKIPS only requests that genuinely DON'T RENDER, and it must use the
// EXACT SAME predicate the handler's 404 short-circuit uses.
//
// It previously skipped on STATIC_ASSET_404_RE, which also matches the `/assets/` PREFIX
// — while the 404 short-circuit below keys on a DOT. The two disagreed for any
// `/assets/<segment-with-no-dot>`: skipped by the limiter, yet falling straight through
// to a full SSR render (express.static defaults to fallthrough, and the 200 response
// means the 404 abuse-counter never fires either). That inverted the whole point of the
// limiter — real users navigating `/requests` were capped at 60/min while an
// unauthenticated attacker had an UNBOUNDED path to the same uncached
// resolveContext + branding/OpenGraph reads on the shared service-role pool.
//
// STATIC_ASSET_404_RE keeps its prefix branch for the abuse blackhole
// (lib/abuseBlackhole.ts), where matching `/assets/` broadly is the correct behaviour.
const rendersSsr = (path: string) => !(path.includes('.') && !path.endsWith('.html'));
const ssrLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    standardHeaders: true,
    keyGenerator: clientIpKey,
    skip: (req) => !rendersSsr(req.path),
});
// An /api path no route above answers is a JSON 404, never the app page. The non-GET verbs' twin is below. Bare /api and any case
// (/API/...) too, as lib/abuseBlackhole.ts reads an API path: Express's string routes match either case.
const API_PATH = /^\/api(?:\/|$)/i;
app.get(API_PATH, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ error: 'not_found' });
});
app.get(/(.*)/, ssrLimiter, async (req, res) => {
    // If it's a static file request that fell through express.static (e.g. missing asset), 404 it.
    // no-store prevents Cloudflare from caching the 404 at the edge — without this,
    // a missing asset during a deploy window can stay "stuck" as a cached 404.
    if (req.path.includes('.') && !req.path.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('CDN-Cache-Control', 'no-store');
        return res.status(404).send('Not Found');
    }

    try {
        await handlerFn(req, res);
    } catch (e) {
        log.error('ssr handler error', { err: e });
        // Fallback to static index.html if SSR fails
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('CDN-Cache-Control', 'no-store');
        res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
        res.sendFile(path.join(distPath, 'index.html'));
    }
});

// =============================================================================
// Recovery: stray non-GET navigations to SPA routes.
//
// A returning user can still be controlled by a service worker from an OLD
// deploy. Pre-v19 workers precached '/' + '/index.html' and intercepted EVERY
// navigation (no `mode === 'navigate'` guard), and their /sw.js lacked a
// no-store header so the CDN/browser pinned them. Such a worker — or a browser
// bfcache/session-restore replay — can issue a top-level POST to '/' (or another
// non-/api path). The current app NEVER POSTs to '/': all mutations go through
// /api/* (handled above) and every <form> defaults to GET with a synchronous
// preventDefault. So any non-GET request reaching here is a stray/stale
// navigation, not a real API call.
//
// Without this handler it falls through to Express's finalhandler, which returns
// "Cannot POST /" AND overwrites our CSP with `default-src 'none'` (finalhandler
// sets it unconditionally) — blanking the page and blocking the very scripts
// that would let the app self-recover. That error page is not our index.html, so
// pwa-init.js never runs and the stale SW never updates → the user is stuck
// until a manual hard refresh.
//
// Convert it to a clean app load via 303 See Other, which forces the browser to
// re-issue the follow-up as GET '/' (Post/Redirect/Get). The GET flows back
// through the security-headers middleware + SSR handler, so the recovered page
// carries the correct CSP + nonce and renders normally, and the history entry
// becomes a GET so Back can't replay the POST.
//
// Security: the redirect Location is the HARDCODED literal '/', never derived
// from req.path/query/host — so it can never be an open redirect. It sits AFTER
// the scanner/blackhole gate (blocked IPs are still 404'd first). It bumps the
// IP abuse counter — keeping parity with the prior finalhandler-404 path — so a
// deliberate sprayer of non-GET verbs still self-blackholes (and, once blocked,
// the early gate 404s it before it reaches the redirect or the log). A genuine
// stale-SW client's stray navigations, and any a page elsewhere makes a browser
// send, carry the browser's marks and never count (lib/abuseBlackhole.ts).
// Unknown /api verbs are NOT redirected: they 404, and no /api 404 counts.
app.all(/(.*)/, (req, res) => {
    // GET/HEAD were already served by the SSR catch-all above; only other
    // methods reach here.
    if (API_PATH.test(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(404).json({ error: 'not_found' });
    }
    const ip = (req as any)._clientIp || getClientIp(req);
    if (!pageMadeRequest(req.headers) && !isSharedAddress(req)) bumpAbuseCounter(ip);
    // Per-address-deduped (like the scanner-probe log, logDue) so the emit can't be amplified.
    if (logDue(lastRecoveryLog, ip, Date.now())) log.info('recovered stray non-GET navigation', { method: req.method, path: req.path, ip });
    // A CORS preflight never targets these top-level SPA paths, but answer
    // OPTIONS idiomatically rather than 303-redirecting a preflight-shaped request.
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    res.setHeader('CDN-Cache-Control', 'no-store');
    return res.redirect(303, '/');
});

// The last word on an error nothing above answered (a bad percent escape in the path, a body the parsers refuse in a way bodyRefused does not
// name, a throw outside a route's own catch): JSON words, never Express's default page or a stack. A 4xx is the caller's and is not logged
// (these answer before any limiter); anything else is ours and logs its error, which the logger bounds.
const lastErrorHandler: express.ErrorRequestHandler = (err: { status?: unknown; statusCode?: unknown } | null, req, res, next) => {
    if (res.headersSent) return next(err);
    const raw = Number(err?.status ?? err?.statusCode);
    const status = Number.isInteger(raw) && raw >= 400 && raw < 600 ? raw : 500;
    if (status >= 500) log.error('unanswered request error', { method: req.method, path: req.path, err });
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json({ success: false, message: status >= 500 ? 'Something went wrong. Try again in a moment.' : 'The request could not be read.' });
};
app.use(lastErrorHandler);

// Cron Jobs
//
// Schedules and lease holds come from lib/cronJobs.ts (CRON_JOBS) — the same table
// the operator health strip reads to know when a job is overdue, so the two cannot
// drift. Each hourly and daily job is wrapped in withCronLease (a table-based lease,
// see lib/cronLock.ts) so they are safe under multi-instance deploys — only the
// instance holding the unexpired lease runs a given job per tick. The jobs that tick
// more than once an hour (SCHEDULER_JOB_NAMES) run instead under ONE lease held by
// the running server, `scheduler`, renewed each minute: `schedulerJobs` below,
// handed to scheduleSchedulerMinute. A dedicated worker process is an optional,
// ops-driven follow-up and is not required for correctness.
import { scheduleJob, scheduleHeldJobsCatchUp, scheduleSchedulerMinute, isCronDisabled } from './lib/cronScheduler.js';
import { runDutyCleanupMinute, runDailyRetention, DUTY_CLEANUP_BACKSTOPS } from './lib/db/sweeps/retention.js';
import { runGovernmentWindows, runGovernmentTerms } from './lib/db/sweeps/governmentJobs.js';
import { runCommsLapse } from './lib/db/sweeps/comms.js';
import { runCommsLogMirror, QUIET_SESSIONS_BACKSTOP } from './lib/db/sweeps/commsLogMirror.js';
import { readMinuteDueNow, schedulerMinuteChecks } from './lib/db/sweeps/minuteDueChecks.js';
import { minuteDueHeld } from './lib/db/sweeps/minuteDue.js';
import { runFleetClock } from './lib/db/sweeps/fleet.js';
import { runIntelTick, runIntelNightly } from './lib/db/sweeps/intel.js';
import { runPersonnelAway } from './lib/db/sweeps/personnel.js';
import { runSupportFrames } from './lib/db/sweeps/supportFrames.js';
import { runPeopleOpsDaily } from './lib/db/sweeps/peopleOps.js';
import { runAcademyClock } from './lib/db/academy/clock.js';
import { linkRound } from './lib/link/engine.js';
import { answerProof } from './lib/myrsiLink/proof.js';
import { linkMinute } from './lib/myrsiLink/run.js';
import { allyMinute } from './lib/myrsiAlly/round.js';
import { startLink } from './lib/link/index.js';
import { linkRoutes } from './lib/link/routes.js';
import { runMarketplaceClock } from './lib/db/marketplace/clock.js';
import { runFederationPull } from './lib/db/sweeps/federation.js';
import { runQuietHoursRelease, type QuietHoursReleaseResume } from './lib/db/notificationHolds.js';
import { runAccessAsksClock, type AccessAsksResume } from './lib/db/accessAsks.js';
import { runFinanceDrift } from './lib/db/sweeps/financeDrift.js';
import { runOperationSeriesFill } from './lib/db/sweeps/operationSeriesFill.js';
import { sendDueOperationReminders, sendDueOperationStartNotices } from './api/cron_reminders.js';
import { catchUpHeldJobs, withCronLease, runSchedulerMinute, stopSchedulerAndRelease, startMinuteHold } from './lib/cronLock.js';
import { gatewaySupervisor } from './lib/discordGateway/supervisor.js';
import { CRON_JOBS, type CronJobName } from './lib/cronJobs.js';
import { runOrgMediaGc } from './lib/orgMediaGc.js';
import * as billingDb from './lib/db.js';
import { registerSecurityEventSink, securityAudit } from './lib/audit.js';
import { persistSecurityEvent, pruneSecurityEvents, prunePlatformAuditLog } from './lib/db/platform.js';

// Mirror securityAudit() denials / abuse signals into the queryable security_events
// table (the operator forensics). Fire-and-forget; persistSecurityEvent is
// best-effort, self-throttling, and tolerates the table being absent pre-migration.
registerSecurityEventSink((f) => { if (isOpen()) void persistSecurityEvent(f); });

// Closed until the database is known to be ready: it is looked at now, and every half minute until it is.
startUp();

const server = app.listen(Number(port), '0.0.0.0', () => {
    log.info('server running', { port });
    log.info('deployment timestamp', { timestamp: new Date().toISOString() });
    log.info('serving static files', { distPath });

    // Validate permission-map coverage. A protected action missing from
    // fullPermissionMap silently 403s in production; surface it at boot so
    // deploy logs catch the drift immediately.
    const permCheck = validatePermissionMap();
    if (permCheck.missing.length > 0) {
        log.error('protected actions missing from permission map (will silently 403)', { count: permCheck.missing.length, actions: permCheck.missing });
    }
    if (permCheck.stale.length > 0) {
        log.warn('stale permission map entries (no matching action)', { count: permCheck.stale.length, entries: permCheck.stale });
    }
    if (permCheck.missing.length === 0 && permCheck.stale.length === 0) {
        log.info('permission map ok');
    }

    // Everything from here reads or writes the database by itself: it starts when the app opens (lib/start.ts).
    whenOpen(() => {
    // Whose sessions ended this week, for the request allowance: one paged read, held by a close, asked again each minute until it lands.
    void billingDb.learnEndedSessions();
    startLink();

    // The jobs that tick more than once an hour, by name: each body as it ran inside its own withCronLease. The scheduler's one
    // minute task (registered after the last of them, below) runs the ones due each minute under its held lease.
    const schedulerJobs: Partial<Record<CronJobName, () => Promise<void>>> = {};

    // Duty shift expiry (every five minutes, inside the minute job). The sweep RECORDS shifts whose clock ran out (ended_reason
    // 'expired') and mirrors the legacy is_duty flag — it never switches anyone off for a quiet heartbeat any more. Expiry is
    // read-time everywhere; this only makes the row say so. Same CRON_JOBS key/cadence/hold: the health strip pins them. The
    // expiry and the watch tick's stale gaps read are backstops, run at most once per five-minute window (lib/cronBackstop.ts);
    // the watch tick's reminder, no-show and slot end still run every minute. 16.0.6 perf; the four minute jobs (this one,
    // op_reminders, comms_lapse, comms_log_mirror) first read the minute's one due question (lib/db/sweeps/minuteDue.ts, shared,
    // never throws) and scan at its instant; a scan whose table it answered idle is not read. No answer runs every scan.
    schedulerJobs.duty_cleanup = async () => {
        const t0 = Date.now();
        const due = await readMinuteDueNow(t0);
        // Never throws: a failed expiry is logged inside and tried again the next minute.
        const { expiry, watch } = await runDutyCleanupMinute(new Date(due.at), DUTY_CLEANUP_BACKSTOPS, due);
        if (typeof expiry === 'object') log.info('cron duty-expiry', { orgs: expiry.orgs, expired: expiry.expired, durationMs: Date.now() - t0 });
        // The watch tick (the reminder, the no-show's gap, the slot's end), claim-first.
        if (watch.reminded + watch.gaps + watch.settled > 0) log.info('cron duty-watches', { ...watch });
    };

    // Intelligence's tick (every 5 minutes) files the bulletins whose window ended (never deletes them: it replaces v15's
    // bulletin_cleanup) and recomputes stale subjects; the nightly refreshes rows whose path stepped and raises the owed
    // reviews. The bodies (lib/db/sweeps/intel.ts) are claim-first, because the lease fails open.
    schedulerJobs.intel_tick = async () => {
        const t0 = Date.now();
        try {
            const due = await minuteDueHeld(t0);
            const s = await runIntelTick(due.at, { due });
            if (s.filed > 0 || s.recomputed > 0 || s.deferred || s.failed) {
                log.info('cron intel-tick', { orgs: s.orgs, filed: s.filed, recomputed: s.recomputed, deferred: s.deferred, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron intel tick failed', { err: e });
        }
    };
    scheduleJob('intel_nightly', async () => {
      await withCronLease('intel_nightly', CRON_JOBS.intel_nightly.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runIntelNightly();
            log.info('cron intel-nightly', { orgs: s.orgs, decayed: s.decayed, reviews: s.reviewsFlagged, bulletins: s.bulletinsFlagged, tasks: s.tasksClosed, told: s.told, deferred: s.deferred, failed: s.failed, durationMs: Date.now() - t0 });
        } catch (e) {
            log.error('cron intel nightly failed', { err: e });
        }
      });
    });

    // Schedule Operation Reminder delivery (Every 1 minute). remind_at has
    // minute precision, so this mirrors duty_cleanup's cadence/lease-hold.
    // Previously orphaned: lib/db/ops.ts wrote operation_reminders rows but
    // nothing delivered them.
    schedulerJobs.op_reminders = async () => {
        const t0 = Date.now();
        const due = await readMinuteDueNow(t0);
        try {
            const sent = due.mayHave('operation_reminders') ? await sendDueOperationReminders(due.at) : 0;
            if (sent > 0) {
                log.info('cron op-reminders', { sent, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron op reminders failed', { err: e });
        }
        // Discord "starting soon" notices ride the SAME minute tick and the same
        // lease — no second cron, no second lease. Its own try/catch so a Discord
        // outage cannot stop the web-push reminders above.
        try {
            const notices = due.mayHave('operations') ? await sendDueOperationStartNotices(due.at) : 0;
            if (notices > 0) {
                log.info('cron op-start-notices', { notices, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron op start notices failed', { err: e });
        }
    };

    // Daily platform-metrics snapshot + retention sweeps, 03:10 UTC. Lease hold
    // 280s (< the once-a-day cadence). Snapshot first so a snapshot row exists
    // even if a prune later errors.
    scheduleJob('platform_daily', async () => {
      await withCronLease('platform_daily', CRON_JOBS.platform_daily.holdSeconds, async () => {
        try {
            const events = await pruneSecurityEvents(90);
            const audit = await prunePlatformAuditLog(365);
            // Emergency-message threads 90 days, their lines and delivery rows with them. Comms
            // orders and all-stations calls 90 days (never an open order). Each pass is independent
            // and never throws.
            const retention = await runDailyRetention();
            log.info('cron platform-daily done', {
                prunedSecurityEvents: events,
                prunedAuditRows: audit,
                prunedNotifications: retention.notifications,
                prunedDutyShifts: retention.dutyShifts,
                prunedSweepLog: retention.sweepLog,
                prunedEams: retention.eams,
                prunedCommsMoves: retention.commsMoves,
                prunedCommsCalls: retention.commsCalls,
                prunedAccessAsks: retention.accessAsks,
                closedOrphanAskRows: retention.accessAskOrphans,
                prunedSubdomainHolds: retention.subdomainHolds,
            });
        } catch (e) {
            log.error('cron platform-daily failed', { err: e });
        }
      });
    });

    // The Government clock, every 5 minutes. Per eligible org (Government on, not suspended, not
    // locked — read fresh; an unreadable gate advances nothing): the watch row, then elections,
    // motions, bills and orders. It counts but never certifies or seats. A window that came due
    // while the clock was not watching is flagged for a person, never advanced.
    schedulerJobs.government_windows = async () => {
        const t0 = Date.now();
        try {
            const s = await runGovernmentWindows();
            if (!s.ran || s.changed > 0 || s.failed > 0 || s.deferred > 0) {
                log.info('cron government-windows', { ran: s.ran, eligible: s.eligible, ticked: s.ticked, changed: s.changed, failed: s.failed, deferred: s.deferred, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron government windows failed', { err: e });
        }
    };

    // Government terms, hourly at :20 — the 14-day warning, recorded term ends, and seats of
    // members who left. Reads the clock's watch row; an org it has not watched yet waits.
    scheduleJob('government_terms', async () => {
      await withCronLease('government_terms', CRON_JOBS.government_terms.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runGovernmentTerms();
            log.info('cron government-terms', { ran: s.ran, eligible: s.eligible, ticked: s.ticked, waiting: s.waiting, changed: s.changed, failed: s.failed, deferred: s.deferred, durationMs: Date.now() - t0 });
        } catch (e) {
            log.error('cron government terms failed', { err: e });
        }
      });
    });

    // Every minute, comms orders that ran out are lapsed (an ask's bell row resolves `expired`) and
    // voice leases nobody renewed are deleted. The lease fails open, so the body
    // (lib/db/sweeps/comms.ts) is claim-first: only the replica whose UPDATE flipped a row tells anyone.
    schedulerJobs.comms_lapse = async () => {
        const t0 = Date.now();
        try {
            const due = await readMinuteDueNow(t0);
            const s = await runCommsLapse(due.at, due);
            if (s.lapsed > 0 || s.leasesDeleted > 0 || s.netChecksRemoved > 0 || s.failed) {
                log.info('cron comms-lapse', { lapsed: s.lapsed, resolved: s.resolved, leasesDeleted: s.leasesDeleted, netChecksRemoved: s.netChecksRemoved, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron comms lapse failed', { err: e });
        }
    };

    // Every minute, an operation's net session is mirrored to the org's log channel, and once per five-minute window quiet net
    // sessions close. The lease fails open, so the body (lib/db/sweeps/commsLogMirror.ts) is claim-first.
    schedulerJobs.comms_log_mirror = async () => {
        try {
            const due = await readMinuteDueNow();
            const s = await runCommsLogMirror(due.at, QUIET_SESSIONS_BACKSTOP, due);
            if (s.closed > 0 || s.posted > 0 || s.edited > 0 || s.failed) log.info('cron comms-log-mirror', { closed: s.closed, posted: s.posted, edited: s.edited, failed: s.failed });
        } catch (e) {
            log.error('cron comms log mirror failed', { err: e });
        }
    };

    // Pass 7: the five-minute sweeps (fleet_clock, intel_tick, academy_clock, quiet_hours_release, access_asks) read the minute's
    // answer the scheduler's lease call brought with their checks (lib/db/sweeps/fiveMinuteDue.ts), never asking themselves: a probe
    // answered idle is not read; no answer (074 absent, a failed call) sends every probe as before. Every five minutes, booking
    // requests past their lapse time lapse (the owner's action row resolves `expired`, the officer is told) and cover running out is
    // told — 14 days out, then on the day, never again. The lease fails open, so the body (lib/db/sweeps/fleet.ts) is claim-first:
    // only the replica whose UPDATE flipped a row tells anyone.
    schedulerJobs.fleet_clock = async () => {
        const t0 = Date.now();
        try {
            const due = await minuteDueHeld(t0);
            const s = await runFleetClock(due.at, { due });
            if (s.lapsed > 0 || s.coverTold > 0 || s.failed) {
                log.info('cron fleet-clock', { lapsed: s.lapsed, resolved: s.resolved, coverTold: s.coverTold, silent: s.coverClaimedSilently, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron fleet clock failed', { err: e });
        }
    };

    // Every five minutes, a dated run starting within two hours reminds its roster and instructors once, never late.
    // The lease fails open, so the body (lib/db/academy/clock.ts) is claim-first on reminded_at.
    schedulerJobs.academy_clock = async () => {
        const t0 = Date.now();
        try {
            const due = await minuteDueHeld(t0);
            const s = await runAcademyClock(due.at, { due });
            if (s.reminded > 0 || s.failed) {
                log.info('cron academy-clock', { orgs: s.orgs, reminded: s.reminded, told: s.told, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron academy clock failed', { err: e });
        }
    };

    // Partners: what is due for each one, a few at a time (lib/link/engine.ts).
    schedulerJobs.alliance_sync = async () => {
        try {
            await linkRound();
        } catch (e) {
            log.error('cron partner sync failed', { kind: e instanceof Error ? e.name : typeof e });
        }
    };

    // Every 15 minutes, listing expiry warned once and recorded, offers that no longer reach withdrawn, waiting unwinding
    // retried, orphans dropped. The lease fails open, so the body (lib/db/marketplace/clock.ts) is claim-first on each row's
    // own column.
    schedulerJobs.marketplace_clock = async () => {
        const t0 = Date.now();
        try {
            const s = await runMarketplaceClock();
            if (s.warned > 0 || s.expired > 0 || s.withdrawn > 0 || s.unwound > 0 || s.orphans > 0 || s.failed) {
                log.info('cron marketplace-clock', { orgs: s.orgs, allOrgs: s.allOrgs, warned: s.warned, told: s.told, expired: s.expired, withdrawn: s.withdrawn, unwound: s.unwound, orphans: s.orphans, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron marketplace clock failed', { err: e });
        }
    };

    // Every 30 minutes, per org with Intelligence on, each partner feed not blocked by its tier is pulled once. The lease fails open, so the body
    // (lib/db/sweeps/federation.ts) is claim-first on pull_claimed_at.
    schedulerJobs.federation_pull = async () => {
        const t0 = Date.now();
        try {
            const s = await runFederationPull();
            if (s.claimed > 0 || s.deferred > 0 || s.broken) {
                log.info('cron federation-pull', { orgs: s.orgs, claimed: s.claimed, ok: s.ok, failed: s.failed, refused: s.refused, blocked: s.blocked, deferred: s.deferred, logged: s.logged, broken: s.broken, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron federation pull failed', { err: e });
        }
    };

    // Every five minutes, members whose quiet hours ended get one summary push of what they missed. The lease fails
    // open, so the body (lib/db/notificationHolds.ts) claims by DELETE ... RETURNING. A tick that runs out of time
    // hands its place to the next, which starts there.
    let quietHoursResume: QuietHoursReleaseResume | null = null;
    schedulerJobs.quiet_hours_release = async () => {
        const t0 = Date.now();
        try {
            const s = await runQuietHoursRelease({ stopAtMs: t0 + (CRON_JOBS.quiet_hours_release.holdSeconds - 30) * 1000, resume: quietHoursResume, due: await minuteDueHeld(t0) });
            quietHoursResume = s.resume;
            if (s.released > 0 || s.dropped > 0 || s.failed) {
                log.info('cron quiet-hours-release', { members: s.members, released: s.released, pushed: s.pushed, dropped: s.dropped, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron quiet hours release failed', { err: e });
        }
    };

    // Every five minutes, each open access ask is asked the gate's own question (granted by any route, the module off, the
    // member gone, a giver no longer able). The lease fails open, so the body (lib/db/accessAsks.ts) claims each close on
    // the ask's status. A tick that runs out of time hands its place to the next, which starts there.
    let accessAsksResume: AccessAsksResume | null = null;
    schedulerJobs.access_asks = async () => {
        const t0 = Date.now();
        try {
            const s = await runAccessAsksClock({ stopAtMs: t0 + (CRON_JOBS.access_asks.holdSeconds - 30) * 1000, resume: accessAsksResume, due: await minuteDueHeld(t0) });
            accessAsksResume = s.resume;
            if (s.granted > 0 || s.closed > 0 || s.gone > 0 || s.unable > 0 || s.owed > 0 || s.left > 0 || s.failed) {
                log.info('cron access-asks', { orgs: s.orgs, open: s.open, granted: s.granted, closed: s.closed, gone: s.gone, unable: s.unable, owed: s.owed, left: s.left, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron access asks failed', { err: e });
        }
    };

    // daily, away spells past their last day are closed and a member whose spell ends tomorrow is told, once. The
    // lease fails open, so the body (lib/db/sweeps/personnel.ts) is claim-first on notified_at.
    scheduleJob('personnel_away', async () => {
      await withCronLease('personnel_away', CRON_JOBS.personnel_away.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runPersonnelAway();
            if (s.closed > 0 || s.told > 0 || s.failed) {
                log.info('cron personnel-away', { closed: s.closed, told: s.told, silent: s.claimedSilently, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron personnel away failed', { err: e });
        }
      });
    });

    scheduleJob('support_frames', async () => {
      await withCronLease('support_frames', CRON_JOBS.support_frames.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runSupportFrames();
            if (s.deleted > 0 || s.failed) {
                log.info('cron support-frames', { deleted: s.deleted, removed: s.removed, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron support frames failed', { err: e });
        }
      });
    });

    // daily, a ban-appeal case whose ban ended is closed (system:expired). The lease fails open, so the body
    // (lib/db/sweeps/peopleOps.ts) is claim-first on the case's outcome.
    scheduleJob('people_ops_daily', async () => {
      await withCronLease('people_ops_daily', CRON_JOBS.people_ops_daily.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runPeopleOpsDaily();
            if (s.closed > 0 || s.failed) {
                log.info('cron people-ops-daily', { closed: s.closed, logged: s.logged, failed: s.failed, durationMs: Date.now() - t0 });
            }
        } catch (e) {
            log.error('cron people ops daily failed', { err: e });
        }
      });
    });

    // nightly, every treasury account's stored balance against its ledger, per org with Finances on.
    scheduleJob('finance_drift', async () => {
      await withCronLease('finance_drift', CRON_JOBS.finance_drift.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runFinanceDrift({ stopAtMs: t0 + (CRON_JOBS.finance_drift.holdSeconds - 30) * 1000 });
            log.info('cron finance-drift', { orgs: s.orgs, checked: s.checked, newFaults: s.newFaults, cleared: s.cleared, told: s.told, deferred: s.deferred, failed: s.failed, durationMs: Date.now() - t0 });
        } catch (e) {
            log.error('cron finance drift failed', { err: e });
        }
      });
    });

    // hourly, each repeating operation keeps 8 instances made ahead. The lease fails open, so each series is claimed on next_make_at
    // and each instance keyed on (series, seq).
    scheduleJob('operation_series_fill', async () => {
      await withCronLease('operation_series_fill', CRON_JOBS.operation_series_fill.holdSeconds, async () => {
        const t0 = Date.now();
        try {
            const s = await runOperationSeriesFill({ stopAtMs: t0 + (CRON_JOBS.operation_series_fill.holdSeconds - 30) * 1000 });
            log.info('cron operation-series-fill', { orgs: s.orgs, series: s.series, made: s.made, drafted: s.drafted, halted: s.halted, deferred: s.deferred, failed: s.failed, durationMs: Date.now() - t0 });
        } catch (e) {
            log.error('cron operation series fill failed', { err: e });
        }
      });
    });

    // Weekly org-media GC (Sundays 04:30 UTC) — reclaim orphaned tenant uploads from both storage
    // buckets. Leased so a single instance runs; per-org fail-safe (skips an org on any
    // reference-gathering error — never deletes on incomplete data). Set
    // MEDIA_GC_DRY_RUN=true to log candidates without deleting.
    scheduleJob('org_media_gc', async () => {
      await withCronLease('org_media_gc', CRON_JOBS.org_media_gc.holdSeconds, async () => {
        try {
            await runOrgMediaGc(Date.now());
        } catch (e) {
            log.error('cron org-media-gc failed', { err: e });
        }
      });
    });

    // The scheduler: every minute, the close, then the held `scheduler` lease, then the jobs above due that minute at once, then one
    // stamp of their rows for the health strip (lib/cronLock.ts runSchedulerMinute). Throws at boot unless the handlers above name
    // exactly the jobs that tick more than once an hour. Pass 7: its lease and the gateway's renew in one call a minute, which also asks
    // the minute jobs' due question (seeded for them: they read it as if the first of them had asked). Off with the rest under
    // CRON_DISABLED.
    if (scheduleSchedulerMinute(schedulerJobs, (due) => runSchedulerMinute(due, { minuteChecks: (atMs, jobs) => schedulerMinuteChecks(atMs, jobs) })) !== null) {
        startMinuteHold();
    }

    // Every minute under its HELD lease (holdCronLease, 90 s, fails closed); the first tick runs at boot, so a deploy is back on Discord
    // within seconds of the old process giving the lease back. CRON_DISABLED stops it with the rest. The tick never throws
    // (lib/discordGateway/supervisor.ts). Its renewal shares the scheduler's minute call (startMinuteHold above, lib/cronLock.ts): a
    // failed call still answers it "not held", so it still fails closed.
    if (scheduleJob('discord_gateway', async () => { await (await gatewaySupervisor()).tick(); }) !== null) {
        void gatewaySupervisor().then((s) => s.tick()).catch((e) => log.error('discord gateway boot tick failed', { err: e }));
    }

    // myrsi.org, only with MYRSI_LINK on. Scheduled as the catch-up below is because it also runs in a close: what somebody took back
    // must still get there. One message at a time under a lease of its own (lib/myrsiLink/run.ts).
    scheduleHeldJobsCatchUp(async () => { await Promise.all([linkMinute(), allyMinute()]); });

    // The daily jobs a maintenance close held, in the first minute after Open up.
    scheduleHeldJobsCatchUp(catchUpHeldJobs);

    log.info(isCronDisabled() ? 'cron jobs NOT scheduled — CRON_DISABLED is set' : 'cron jobs initialized');
    });
});

// How long the server waits to RECEIVE a request, not how long an answer may take, so long admin work is unaffected. A slow sender cannot
// hold a connection open. An idle connection is held for longer than the 90 s common proxies hold theirs, so the proxy is the side that
// closes: the other way round, a proxy can reuse a connection just as it closes, and somebody's save fails with a 502.
server.keepAliveTimeout = 95_000;
server.requestTimeout = 60_000;   // entire request must arrive within 60s
server.headersTimeout = 20_000;   // headers must arrive within 20s (classic slowloris)

// Graceful Shutdown
const gracefulShutdown = (signal: string, code = 0) => {
    log.info('signal received, starting graceful shutdown', { signal });
    // The live streams, in this order: a new one is answered 503 while this process drains; server.close() below; then every open one is
    // told to come back after a random 0 to 10 s and ended, so server.close() is not left waiting on them until the forced exit.
    liveHub.beginDrain();
    // A connection that answers while draining is held for Node's own 5 s, not the 95 s above: server.close() waits for it.
    server.keepAliveTimeout = 5_000;
    // The Discord sockets close and the gateway lease goes back, so the next process takes them on its first tick. The exit waits for
    // it, bounded at 5 s: a lease left behind only expires on its own.
    const gatewayDown = Promise.race([
        gatewaySupervisor().then((s) => s.shutdown()).catch((e) => log.warn('discord gateway shutdown failed', { err: e })),
        new Promise<void>((resolve) => { setTimeout(resolve, 5_000).unref(); }),
    ]);
    // The scheduler stops first (no later minute starts a job), then its lease goes back, so the next process runs the frequent jobs
    // on its first minute. Bounded at 5 s as the gateway's: a lease left behind expires on its own (90 s).
    const schedulerDown = Promise.race([
        stopSchedulerAndRelease(),
        new Promise<void>((resolve) => { setTimeout(resolve, 5_000).unref(); }),
    ]);
    server.close(() => {
        log.info('all connections drained, server closed cleanly');
        // A Discord post started beside an act holds no connection once the act has answered: the exit waits for those still
        // out, at most 5 s, and says how many it left. Asked here, when no act is left to start another.
        void Promise.all([gatewayDown, schedulerDown, postsSettled(5_000)]).finally(() => process.exit(code));
    });
    const reconnecting = liveHub.reconnectAll();
    if (reconnecting > 0) log.info('live streams told to reconnect', { count: reconnecting });
    // Force exit after 30 seconds if connections don't drain
    setTimeout(() => {
        log.error('forced shutdown after 30s timeout');
        process.exit(1);
    }, 30_000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
letRestart(() => gracefulShutdown('restart', 1));

// Last-resort handlers for async faults that escape a request/cron try-catch
// (fire-and-forget background work). DELIBERATE asymmetry:
//   * unhandledRejection -> LOG ONLY. This overrides Node's modern default (crash on
//     unhandled rejection) on purpose: request + cron paths are already individually
//     try-caught, so a reachable unhandled rejection is a stray background promise that
//     should NOT take the whole server down (availability > fail-fast here). It now
//     gets an audit line instead of vanishing.
//   * uncaughtException -> LOG + exit(1). A synchronous throw escaping to here leaves
//     the process state undefined, so we exit, and whatever runs the server starts a clean one.
process.on('unhandledRejection', (reason) => {
    log.error('unhandledRejection (logged, not fatal)', { err: reason });
});
process.on('uncaughtException', (err) => {
    log.error('uncaughtException — exiting for a clean restart', { err });
    process.exit(1);
});
