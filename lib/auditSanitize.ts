// Single redaction contract for BOTH durable audit stores. A scalar is kept only if its
// key is neither an explicit redact key NOR matches the secret-name pattern, so a future
// caller dropping a secret under an obvious-but-unlisted key (webhookSecret,
// clientSecret, privateKey, refreshToken, connectionString…) can't land verbatim in a
// table the admin reads on-screen. Objects/arrays are summarized; long strings capped.
// Over-redaction is acceptable; a leak is not.

// 'discordid'/'discord_id' are redacted because a Discord id is a real-person
// identifier the data-min rule forbids in any audit payload (the platform ban
// actions pass {discordId} through the backstop audit — keep it out of the log).
const AUDIT_REDACT_KEYS = new Set(['value', 'livekitconfig', 'discordconfig', 'returnorigin', 'successpath', 'discordid', 'discord_id']);
const AUDIT_SECRET_RE = /secret|token|password|key|credential|dsn|connection|bearer|auth|signature|webhook|private|session/i;
const MAX_STR = 500;
// Key count is capped as well as string length: the platform:* audit row keeps the
// whole sanitized body, so without this a 64KB body of distinct keys (each under
// MAX_STR) landed verbatim. Sixty-four is far above any real portal payload — the
// largest is the pricing-tier editor at eleven keys.
const MAX_KEYS = 64;

export function sanitizeAuditDetails(payload: Record<string, unknown>): Record<string, unknown> | null {
    try {
        const out: Record<string, unknown> = {};
        const entries = Object.entries(payload);
        if (entries.length > MAX_KEYS) out.__truncatedKeys = entries.length - MAX_KEYS;
        for (const [k, v] of entries.slice(0, MAX_KEYS)) {
            if (AUDIT_REDACT_KEYS.has(k.toLowerCase()) || AUDIT_SECRET_RE.test(k)) { out[k] = '[redacted]'; continue; }
            if (v == null || typeof v === 'number' || typeof v === 'boolean') { out[k] = v; continue; }
            if (typeof v === 'string') { out[k] = v.length > MAX_STR ? v.slice(0, MAX_STR) : v; continue; }
            out[k] = Array.isArray(v) ? `[${v.length} items]` : '[object]';
        }
        return Object.keys(out).length ? out : null;
    } catch { return null; }
}
