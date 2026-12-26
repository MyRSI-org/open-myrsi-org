// Canonical security-audit log emitter.
//
// Every "naughty action" signal — authorization denials, claim-code abuse,
// auth rate-limiting, force-logout enforcement, identity-spoof attempts —
// flows through securityAudit() so the central log store (SigNoz) can pivot and
// alert on a single, uniform record shape:
//
//   { ts, level:'warn', module:'audit', audit:true,
//     msg:<event>, event:<event>, outcome, organizationId, actorUserId,
//     actorIp, action, ...extra }
//
// Emitted at WARN so it lands on stderr and is trivial to filter/alert on
// (`audit:true` or `module:"audit"`). The `event` is the stable enum-like field
// you build dashboards/alerts on (e.g. `authz.role_escalation.denied`), not the
// free-text message.
//
// DATA-MINIMISATION CONTRACT: callers pass ONLY non-identifying identifiers —
// organizationId, the numeric in-app user id, and target ids. NEVER tokens,
// secrets, API keys, emails, Discord ids, OAuth nonces, or raw request bodies.
// This is the same discipline applied to client-facing payloads, extended to
// telemetry that gets shipped to a central store.

import { log } from './log.js';

const auditLog = log.child({ module: 'audit', audit: true });

export interface SecurityAuditFields {
    /** Stable enum-like event name — the field you pivot/alert on. */
    event: string;
    /** What the guard did about it. */
    outcome?: 'denied' | 'locked_out' | 'rate_limited' | 'overridden' | string;
    organizationId?: string | null;
    /** The in-app numeric user id (or supabase uuid for portal actors). Never a name/email. */
    actorUserId?: number | string | null;
    actorIp?: string | null;
    /** The RPC action / route the actor was attempting. */
    action?: string;
    [key: string]: unknown;
}

// Optional persistence sink. securityAudit() stays log-only by default; the server
// registers a sink at startup (registerSecurityEventSink -> persistSecurityEvent)
// to ALSO mirror events into the queryable security_events table. Kept as a
// registered hook (not a direct import of the DB layer) so this low-level util has
// no dependency on lib/db — avoiding an import cycle and keeping it usable anywhere.
type SecurityEventSink = (fields: SecurityAuditFields) => void;
let securityEventSink: SecurityEventSink | null = null;

/** Register the durable security-event sink (called once at server startup). */
export function registerSecurityEventSink(sink: SecurityEventSink): void {
    securityEventSink = sink;
}

/** Emit a canonical security-audit record. See module header for the contract. */
export function securityAudit(fields: SecurityAuditFields): void {
    const { event, ...rest } = fields;
    auditLog.warn(event, { event, ...rest });
    // Best-effort durable mirror. MUST NOT throw — capturing a signal can never be
    // allowed to break the audited code path.
    if (securityEventSink) {
        try { securityEventSink(fields); } catch { /* swallow — log emit above already succeeded */ }
    }
}
