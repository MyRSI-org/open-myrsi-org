// The platform's Discord alerts: the one door every alert goes through.
//
// A write that makes something the platform must see (a billing ask, a fault or an ask sent up, a ToS or marketplace report for the platform, a failed payment, a refund prompt, a
// self-hosted server connecting or a flood at that door) calls emitPlatformAlert after its row has committed. The event is ids and fixed words only (the kinds below): never a report's
// words, an email, a handle, a Discord id, an amount or an invoice. What reaches Discord is built from it by the sink, which server.ts registers at boot.
//
// Import-free on purpose: lib/db writers (fileAccessAsk, writeRefundPromptOnce) emit here without importing lib/discord.ts,
// which reaches lib/secrets.ts and the lib/db.ts barrel. emitPlatformAlert answers nothing, never throws and never waits: the
// act answers first, and an access ask's answer takes the same time whether or not its address exists. Without a sink (a test,
// a script, the time before boot) it does nothing. tests/setup.ts mocks this module in every test file with a capture
// (tests/helpers/platformAlertCapture.ts), so no suite reaches Discord.

/** Every kind of alert, in the order the operator lists them. */
export const PLATFORM_ALERT_KINDS = [
    'billing_ask', 'access_ask', 'billing_response', 'fault', 'feature_ask', 'content_report', 'marketplace_report', 'payment_failed', 'refund_prompt',
    'self_hosted_server', 'self_hosted_refusals', 'directory_review',
] as const;
export type PlatformAlertKind = (typeof PLATFORM_ALERT_KINDS)[number];

/** What one alert carries: the kind, the org, the record's id and at most one fixed fact. Nothing a member or customer wrote. */
export type PlatformAlert =
    | { kind: 'billing_ask'; organizationId: string; askId: string; billingKind: string }
    | { kind: 'access_ask'; organizationId: string; askId: string }
    | { kind: 'billing_response'; organizationId: string; askId: string }
    | { kind: 'fault'; organizationId: string; reportId: string; route: 'escalated' | 'direct'; blocking: boolean }
    | { kind: 'feature_ask'; organizationId: string; reportId: string; route: 'endorsed' | 'direct' }
    /** A report about an org or a self-hosted org names neither (organizationId null): the operator does. */
    | { kind: 'content_report'; organizationId: string | null; reportId: number | null; category: string }
    | { kind: 'marketplace_report'; organizationId: string; reportId: number; route: 'filed' | 'escalated' }
    | { kind: 'payment_failed'; organizationId: string }
    | { kind: 'refund_prompt'; organizationId: string | null; prompt: 'second_plan' | 'released_plan' | 'orphaned_checkout' }
    /** Self-hosted servers belong to no org, and the alert names neither the server nor its account: the operator does. */
    | { kind: 'self_hosted_server'; organizationId: null }
    | { kind: 'self_hosted_refusals'; organizationId: null }
    /** Names or pictures wait to be looked at: once, when none waited before, and at most one a day. */
    | { kind: 'directory_review'; organizationId: null };

export type PlatformAlertSink = (alert: PlatformAlert) => void;

let sink: PlatformAlertSink | null = null;

/** The server's sink, set once at boot (server.ts). Null takes it away. */
export function setPlatformAlertSink(next: PlatformAlertSink | null): void {
    sink = next;
}

/** Hands one alert to the sink, if there is one. Answers nothing, never throws, never waits. */
export function emitPlatformAlert(alert: PlatformAlert): void {
    const to = sink;
    if (!to) return;
    try {
        to(alert);
    } catch {
        // The sink starts its own work and records its own failures; nothing it does may reach the act.
    }
}
