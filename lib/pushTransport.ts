/**
 * (push.ts → notifications.ts → pushTransport.ts; no cycle.)
 *
 * Nothing in here decides WHO is told or writes a row: it takes user ids and a payload and
 * delivers to their stored subscriptions, SSRF-pinned, timed out per send, dead subscriptions
 * cleaned up. Every caller outside notifications.ts goes through `notify()`.
 *
 *   - the subscription read is PAGED. One `.in('user_id', ids)` was cut at PostgREST's 1,000
 *     rows with no error (an org whose recipients held more devices never rang the rest), and a
 *     long id list risks the URL ceiling. Ids go 100 at a time, each chunk keyset-paged on the
 *     subscription id to an EMPTY page, never a short one (a server set below 1,000 shortens
 *     every page). A chunk whose read fails is reported as unread: those members are "could not
 *     tell", never "no device".
 *   - at most MAX_SENDS_IN_FLIGHT requests are open at once, across the whole process. notify()
 *     fires the push and returns, so a chunked fan-out (the EAM is 200 members per call) runs
 *     many deliveries side by side; a per-call bound would not bound the process. A high-urgency
 *     send (the EAM) takes the next free slot ahead of everything else;
 *   - `TTL` and `Urgency` reach the push service when the caller sets them (the EAM: 600 s, high).
 *     Unset, web-push's defaults apply, as before.
 */

import { Agent } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { PushSubscription as WebPushSubscription, RequestOptions as WebPushRequestOptions } from 'web-push';
import { supabase } from './db/common.js';
import { isAllowedPushEndpoint } from './pushEndpoint.js';
import { pinnedSafeLookup } from './ssrfGuard.js';
import { log as baseLog } from './log.js';
import type { PushNotice } from './notificationSpine.js';
import type { PushDeliveryReport, PushUrgency, PushUserOutcome } from './pushOutcome.js';

const log = baseLog.child({ module: 'lib.pushTransport' });

// Pin web-push's outbound socket to a vetted PUBLIC address. isAllowedPushEndpoint
// is only a string pre-filter — a public host can still resolve to private/loopback/
// metadata space (DNS rebinding). pinnedSafeLookup rejects any private/reserved
// resolution and pins the connection, closing the rebind window on every push
// fan-out. keepAlive amortizes TLS across a batch.
const pinnedPushAgent = new Agent({ keepAlive: true, lookup: pinnedSafeLookup as unknown as LookupFunction });

/**
 * Per-send ceiling so a slow/black-holing endpoint can't stall the fan-out (web-push's own request
 * has no default timeout). It is passed to web-push as the socket timeout, which destroys an idle
 * request, AND raced here, which frees the send slot even if a socket lingers.
 */
const PUSH_SEND_TIMEOUT_MS = 10_000;

/** Members per subscription read: `.in('user_id', …)` rides the URL, so it stays short. */
export const SUBSCRIPTION_READ_CHUNK = 100;
/** Rows per page: PostgREST's default max-rows. A server set lower shortens a page without ending the list. */
export const SUBSCRIPTION_PAGE = 1000;
/**
 * Pages one chunk may take before the read is refused as runaway. A member holds at most 20
 * subscriptions (lib/db/users.ts evicts past that on every registration), so 100 members fill about
 * two pages; fifty is a backstop against an endless loop, never a cap on real devices.
 */
const SUBSCRIPTION_MAX_PAGES = 50;
/** Open web-push requests across the process. */
export const MAX_SENDS_IN_FLIGHT = 50;
/** Members per profile read (timezone / date format for a per-recipient payload). */
const PROFILE_READ_CHUNK = 200;

export interface PushPayload {
    title: string;
    body: string;
    icon?: string;
    tag?: string;
    data?: Record<string, unknown>;
    requireInteraction?: boolean;
    renotify?: boolean;
    /** The notification's buttons (the emergency message's Acknowledge, set by notify() for the org voice alone). */
    actions?: Array<{ action: string; title: string }>;
    /**
     * The spine fields a call site attaches (kind / category / subject / link / voice) so the wrapper
     * in lib/push.ts writes an honest row. The transport never reads it and `notify()` strips it —
     * nothing under `notice` ever reaches a device.
     */
    notice?: PushNotice;
}

/** Resolved profile passed to a `payloadFn` so it can format per-recipient. */
export interface RecipientProfile {
    userId: number;
    timezone: string | null;
    dateFormat: string | null;
}

/**
 * Builder signature: receives the recipient's prefs and returns the payload
 * to send to that specific user. Used when the body needs to render a
 * timestamp (or anything else user-specific) in the recipient's locale.
 */
export type PushPayloadBuilder = (recipient: RecipientProfile) => PushPayload;

/** What the push service is told about one delivery, beyond the payload. Unset = web-push's defaults. */
export interface DeliverPushOptions {
    /** Seconds the push service keeps an undelivered message (`TTL`). web-push's default is four weeks. */
    ttlSeconds?: number;
    /** RFC 8030 urgency. `high` also puts the sends ahead of every waiting one (the EAM). */
    urgency?: PushUrgency;
    /**
     * Whose sends these are (notify() passes the org). Waiting `high` sends are served one lane at a
     * time, round-robin: one org's backlog of rings never holds back another org's emergency, and an
     * org that rings again and again waits behind the others' turns, not in front of them.
     */
    lane?: string;
}

// ── web-push, loaded once ────────────────────────────────────────────────────────────────────

type WebPush = {
    sendNotification(subscription: WebPushSubscription, payload: string, options: WebPushRequestOptions): Promise<unknown>;
    setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
};

// Loaded on the first send, so a route that never sends a push never loads web-push or its dependencies.
let webpush: WebPush | null = null;

async function getWebPush(): Promise<WebPush> {
    if (webpush) return webpush;

    // web-push 4 is an ES module of named exports with no default: the module namespace is the API.
    const wp: WebPush = await import('web-push');

    // Initialize VAPID
    const publicVapidKey = process.env.VAPID_PUBLIC_KEY;
    const privateVapidKey = process.env.VAPID_PRIVATE_KEY;
    const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';

    if (publicVapidKey && privateVapidKey) {
        wp.setVapidDetails(vapidSubject, publicVapidKey, privateVapidKey);
    } else {
        log.warn('vapid keys not configured, push notifications will fail');
    }

    webpush = wp;
    return wp;
}

// ── the send slots ───────────────────────────────────────────────────────────────────────────

let sendsInFlight = 0;
/** Urgent waiters by lane (the org), in turn order: the lane at the front goes next, then to the back. */
const waitingUrgent = new Map<string, Array<() => void>>();
const waitingOther: Array<() => void> = [];

function takeSendSlot(urgent: boolean, lane: string): Promise<void> {
    if (sendsInFlight < MAX_SENDS_IN_FLIGHT) {
        sendsInFlight += 1;
        return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
        if (!urgent) {
            waitingOther.push(resolve);
            return;
        }
        const queue = waitingUrgent.get(lane);
        if (queue) queue.push(resolve);
        else waitingUrgent.set(lane, [resolve]);
    });
}

/** The next urgent waiter, round-robin across lanes: the front lane gives one and goes to the back. */
function nextUrgent(): (() => void) | undefined {
    for (const [lane, queue] of waitingUrgent) {
        const next = queue.shift();
        waitingUrgent.delete(lane);
        if (queue.length > 0) waitingUrgent.set(lane, queue);
        if (next) return next;
    }
    return undefined;
}

/** The freed slot passes straight to the next waiter, urgent first; with nobody waiting it is returned. */
function giveSendSlot(): void {
    const next = nextUrgent() ?? waitingOther.shift();
    if (next) next();
    else sendsInFlight -= 1;
}

async function inSendSlot<T>(urgent: boolean, lane: string, send: () => Promise<T>): Promise<T> {
    await takeSendSlot(urgent, lane);
    try {
        return await send();
    } finally {
        giveSendSlot();
    }
}

function withSendTimeout<T>(p: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('push send timeout')), PUSH_SEND_TIMEOUT_MS);
        (timer as { unref?: () => void }).unref?.();
    });
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

// ── reading the subscriptions ────────────────────────────────────────────────────────────────

interface SubscriptionRow { id: string; user_id: number; subscription: unknown }

type SubscriptionRead = { ok: true; rows: SubscriptionRow[] } | { ok: false; code?: string };

/**
 * Every stored subscription of `userIds`, keyset-paged on the subscription id until an EMPTY page.
 * A page the server shortened is not the end. A failed read, a page that does not move the cursor
 * forward, or a runaway page count refuses the whole chunk: its members are then "could not tell".
 */
async function readSubscriptions(userIds: readonly number[]): Promise<SubscriptionRead> {
    const rows: SubscriptionRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SUBSCRIPTION_MAX_PAGES; page++) {
        let query = supabase.from('push_subscriptions')
            .select('id, user_id, subscription')
            .in('user_id', [...userIds]);
        if (cursor !== null) query = query.gt('id', cursor);
        const { data, error } = await query.order('id', { ascending: true }).limit(SUBSCRIPTION_PAGE);
        if (error) return { ok: false, code: error.code };
        const pageRows = data ?? [];
        if (pageRows.length === 0) return { ok: true, rows };
        for (const row of pageRows) {
            // A server that ignored the cursor (or the order) would hand the same rows back for ever.
            if (typeof row.id !== 'string' || (cursor !== null && row.id <= cursor)) return { ok: false };
            cursor = row.id;
            rows.push({ id: row.id, user_id: row.user_id, subscription: row.subscription });
        }
    }
    return { ok: false };
}

/** The stored blob, rebuilt to what web-push needs (endpoint + keys), or null when it cannot be used. */
function subscriptionOf(raw: unknown): WebPushSubscription | null {
    let value: unknown = raw;
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { return null; }
    }
    if (value === null || typeof value !== 'object') return null;
    const blob = value as { endpoint?: unknown; keys?: unknown };
    // Defence-in-depth: re-validate the stored endpoint at send time so a row that predates the
    // save-time SSRF guard (or a mutated row) can never be dialed against an internal host.
    if (typeof blob.endpoint !== 'string' || !isAllowedPushEndpoint(blob.endpoint)) return null;
    const keys = blob.keys as { p256dh?: unknown; auth?: unknown } | null | undefined;
    if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
    return { endpoint: blob.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

// ── sending ──────────────────────────────────────────────────────────────────────────────────

type SendResult = 'accepted' | 'gone' | 'failed';

const statusCodeOf = (err: unknown): number | undefined => {
    const code = (err as { statusCode?: unknown } | null)?.statusCode;
    return typeof code === 'number' ? code : undefined;
};

/** A short reason for the log: never the error object (a web-push error carries the endpoint and the body). */
const reasonOf = (err: unknown): string =>
    (err instanceof Error ? err.message : String(err)).slice(0, 200);

/**
 * One subscription. Accepted = the push service took it (2xx) — what it said, nothing more. Gone =
 * 404/410: the subscription is deleted by the send that found it. Anything else — an unusable row,
 * a refusal, a timeout, web-push not loading — is failed.
 */
async function sendOne(wp: WebPush | null, row: SubscriptionRow, body: string, options: WebPushRequestOptions): Promise<SendResult> {
    const subscription = subscriptionOf(row.subscription);
    if (!subscription) {
        log.warn('skipping unusable push subscription', { subscriptionId: row.id });
        return 'failed';
    }
    if (!wp) return 'failed';
    try {
        await withSendTimeout(wp.sendNotification(subscription, body, options));
        return 'accepted';
    } catch (err) {
        const statusCode = statusCodeOf(err);
        if (statusCode === 404 || statusCode === 410) {
            const { error } = await supabase.from('push_subscriptions').delete().eq('id', row.id);
            if (error) log.warn('dead push subscription not removed', { subscriptionId: row.id, code: error.code });
            return 'gone';
        }
        log.warn('push send failed', { subscriptionId: row.id, statusCode, reason: reasonOf(err) });
        return 'failed';
    }
}

/** One round-trip per 200 members: timezone / date format for a per-recipient payload. A failed read renders in UTC. */
export async function loadRecipientProfiles(userIds: number[]): Promise<Map<number, RecipientProfile>> {
    const map = new Map<number, RecipientProfile>();
    const ids = [...new Set(userIds)];
    for (let i = 0; i < ids.length; i += PROFILE_READ_CHUNK) {
        const chunk = ids.slice(i, i + PROFILE_READ_CHUNK);
        const { data, error } = await supabase
            .from('users')
            .select('id, timezone, date_format')
            .in('id', chunk)
            .limit(PROFILE_READ_CHUNK);
        if (error) log.warn('recipient profiles unreadable; rendering in UTC', { members: chunk.length, code: error.code });
        for (const row of data ?? []) {
            map.set(row.id, {
                userId: row.id,
                timezone: row.timezone ?? null,
                dateFormat: row.date_format ?? null,
            });
        }
    }
    return map;
}

const isUserId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

const emptyOutcome = (): PushUserOutcome => ({ devices: 0, accepted: 0, gone: 0, failed: 0 });

function webPushOptions(opts: DeliverPushOptions): WebPushRequestOptions {
    const options: WebPushRequestOptions = { agent: pinnedPushAgent, timeout: PUSH_SEND_TIMEOUT_MS };
    if (opts.ttlSeconds !== undefined) options.TTL = opts.ttlSeconds;
    if (opts.urgency !== undefined) options.urgency = opts.urgency;
    return options;
}

/**
 * Deliver a payload (or a per-recipient builder) to the stored subscriptions of the given user
 * ids, and say what happened (lib/pushOutcome.ts). This is the raw transport — it writes no row
 * and is org-blind by design (the caller has already resolved an org-scoped recipient list). Only
 * `notify()` and the quiet-hours release (lib/db/notificationHolds.ts) call it (tests/deliverPushImporters.test.ts).
 *
 * It never rejects. Every member whose subscriptions were read is in `byUser` (devices 0 = no
 * device); a member whose read failed is in `unreadUserIds` and nowhere else. A row the read
 * returns for a member who was not asked about is never sent to.
 */
export async function deliverPush(
    userIds: readonly number[],
    payload: PushPayload | PushPayloadBuilder,
    opts: DeliverPushOptions = {},
): Promise<PushDeliveryReport> {
    const ids = [...new Set(userIds.filter(isUserId))];
    const byUser = new Map<number, PushUserOutcome>();
    const unreadUserIds: number[] = [];
    if (ids.length === 0) return { byUser, unreadUserIds };

    try {
        const urgent = opts.urgency === 'high';
        const lane = typeof opts.lane === 'string' ? opts.lane : '';
        const options = webPushOptions(opts);
        const builder = typeof payload === 'function' ? payload : null;
        const staticBody = builder ? null : JSON.stringify(payload);
        let wp: WebPush | null = null;
        try {
            wp = await getWebPush();
        } catch (err) {
            log.error('web-push did not load; every send fails', { reason: reasonOf(err) });
        }

        const sends: Array<Promise<void>> = [];
        for (let i = 0; i < ids.length; i += SUBSCRIPTION_READ_CHUNK) {
            const chunk = ids.slice(i, i + SUBSCRIPTION_READ_CHUNK);
            const read = await readSubscriptions(chunk);
            if (!read.ok) {
                unreadUserIds.push(...chunk);
                log.warn('push subscriptions unreadable; those members are reported as unknown', { members: chunk.length, code: read.code });
                continue;
            }
            const asked = new Set(chunk);
            for (const id of chunk) byUser.set(id, emptyOutcome());
            const rows = read.rows.filter((row) => asked.has(row.user_id));
            const profiles = builder && rows.length > 0 ? await loadRecipientProfiles([...new Set(rows.map((r) => r.user_id))]) : null;
            const rendered = new Map<number, string>();
            const bodyFor = (userId: number): string => {
                if (!builder) return staticBody ?? '';
                const done = rendered.get(userId);
                if (done !== undefined) return done;
                const body = JSON.stringify(builder(profiles?.get(userId) ?? { userId, timezone: null, dateFormat: null }));
                rendered.set(userId, body);
                return body;
            };
            for (const row of rows) {
                const outcome = byUser.get(row.user_id);
                if (!outcome) continue;
                outcome.devices += 1;
                const body = bodyFor(row.user_id);
                sends.push(inSendSlot(urgent, lane, () => sendOne(wp, row, body, options)).then((result) => { outcome[result] += 1; }));
            }
        }
        await Promise.all(sends);
    } catch (err) {
        // A defect, not a delivery outcome: say nothing about anyone rather than something untrue.
        log.error('push delivery failed; every member reported as unknown', { members: ids.length, reason: reasonOf(err) });
        return { byUser: new Map(), unreadUserIds: ids };
    }

    let devices = 0;
    let accepted = 0;
    let gone = 0;
    let failed = 0;
    for (const o of byUser.values()) {
        devices += o.devices;
        accepted += o.accepted;
        gone += o.gone;
        failed += o.failed;
    }
    const summary = { members: ids.length, devices, accepted, gone, failed, unread: unreadUserIds.length };
    if (failed > 0 || unreadUserIds.length > 0) log.warn('push delivered with failures', summary);
    else log.info('push delivered', summary);
    return { byUser, unreadUserIds };
}
