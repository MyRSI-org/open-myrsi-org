// Production signal for live-stream failures (no Supabase channel any more).
//
// WHY THIS EXISTS. Every diagnostic in the realtime path goes through `rtLog`,
// which is `debugLog` (lib/debugLog.ts) — and Vite statically replaces
// process.env.NODE_ENV, so in a production build those calls compile to a no-op.
// The stream's failure branches therefore emit NOTHING in prod. A stream that
// stops opening, stalls behind a buffering proxy or drops a tab into degraded
// mode would be invisible: the dashboard keeps rendering, the data is late.
//
// That is the exact failure the owner's standing rule forbids ("never ship this
// blind: a wrong guess takes realtime dark with no production signal"), and it is
// what a relay a proxy can quietly buffer needs most.
//
// Two outputs, deliberately:
//   * console.warn on EVERY failure — a genuine error diagnostic, which
//     lib/debugLog.ts explicitly says should keep using console.warn/error in
//     production. This is what someone debugging over a shoulder sees.
//   * ONE beacon per channel+status per page load — what the server sees. Capped
//     because the stream retries on a timer, and an endpoint that fires per
//     retry would turn a realtime outage into a second outage.
//
// DATA MINIMISATION: the beacon carries the channel KIND, the status, and the
// org id — never the topic string, never a payload, never a user id. The org id
// is what tells you whether one tenant is dark or all of them.

/** The stream kinds we report on: the tab's org stream and the op board's. */
export type RealtimeChannelKind = 'org' | 'board';

/**
 * The live client's failure statuses this beacon reports on: an open that failed, a stream silent for a minute, and a
 * tab that fell back to degraded mode (lib/liveClient.ts LiveHealthStatus).
 *
 * The server used to accept `String(body.status).slice(0, 32)` — any 32 chars an
 * unauthenticated caller cared to invent — and put it straight into the dedupe key
 * AND a production log line, while the comment beside it claimed "the only wide axis
 * is IP". It was not: one IP could mint unbounded distinct keys (bounded only by the
 * 10k blanket clear, which then drops everyone else's dedupe state) and choose the
 * text of a log entry. The emitter only ever sends these three, so an allowlist costs
 * nothing — and living HERE rather than in server.ts means the emitter and the
 * validator cannot drift.
 */
export const REALTIME_HEALTH_STATUSES = ['STREAM_ERROR', 'STREAM_STALLED', 'DEGRADED'] as const;
export type RealtimeHealthStatus = typeof REALTIME_HEALTH_STATUSES[number];

const REALTIME_CHANNEL_KINDS = ['org', 'board'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RealtimeHealthReport {
    channel: RealtimeChannelKind;
    /** The live client's status that triggered this. */
    status: RealtimeHealthStatus;
    organizationId?: string;
}

/**
 * Validate an unauthenticated beacon body, or return null.
 *
 * Pure, and shared with the server handler so there is one definition of what this
 * endpoint accepts. Every field is allowlisted: an unrecognised channel or status
 * rejects the whole report rather than being coerced, and organizationId survives
 * only if it is UUID-shaped — it is a triage hint ("is one tenant dark or all of
 * them"), never an authorisation input, so it must not be able to carry arbitrary
 * text into a log line either.
 *
 * A status the live client grows later is warned in the console but dropped here until the list above names it: the
 * safe direction, a dropped signal, never an unbounded one.
 */
export function parseRealtimeHealthReport(body: unknown): RealtimeHealthReport | null {
    if (!body || typeof body !== 'object') return null;
    const b = body as Record<string, unknown>;

    const channel = REALTIME_CHANNEL_KINDS.find(k => k === b.channel);
    if (!channel) return null;

    const status = REALTIME_HEALTH_STATUSES.find(s => s === b.status);
    if (!status) return null;

    const rawOrg = typeof b.organizationId === 'string' ? b.organizationId : '';
    return {
        channel,
        status,
        organizationId: UUID_RE.test(rawOrg) ? rawOrg : undefined,
    };
}

/** One beacon per channel+status per page load. */
const beaconed = new Set<string>();

/** Test seam — resets the once-per-load cap. */
export function _resetRealtimeHealth(): void {
    beaconed.clear();
}

/**
 * Post the beacon.
 *
 * `keepalive` so a failure recorded during teardown still leaves the tab. Errors
 * are swallowed on purpose: this is a diagnostic, and a health report that can
 * throw into a realtime handler would make the outage worse than the thing it is
 * reporting.
 */
function sendBeacon(body: RealtimeHealthReport): void {
    try {
        void fetch('/api/realtime-health', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            keepalive: true,
        }).catch(() => { /* diagnostic only */ });
    } catch { /* diagnostic only */ }
}

export function reportRealtimeHealth(report: RealtimeHealthReport): void {
    // Always visible, every time — a persistent fault should look persistent.
    console.warn(
        `[Live] ${report.channel} stream ${report.status}`
        + (report.organizationId ? ` (org ${report.organizationId})` : ''),
    );

    const key = `${report.channel}:${report.status}`;
    if (beaconed.has(key)) return;
    beaconed.add(key);
    sendBeacon(report);
}
