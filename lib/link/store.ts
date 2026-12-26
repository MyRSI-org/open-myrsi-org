// What every part of the partner link shares: the organisation, its settings rows, our own address, a partner's address, and the
// one way out to a partner.
import { THE_ORG_ID, resolvedAddress } from '../installation.js';
import { supabase, handleSupabaseError, broadcastToOrg } from '../db/common.js';
import { refusedDenial, type RenderableDenial } from '../errors.js';
import { decryptSecret } from '../crypto.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { assertPublicShardUrl, safeShardFetch } from '../ssrfGuard.js';
import { log as baseLog } from '../log.js';

export { THE_ORG_ID as ORG, supabase, handleSupabaseError };
export const log = baseLog.child({ module: 'link' });
export const nowIso = (): string => new Date().toISOString();

/** A refusal in plain words. */
export const refuse = (words: string, auditEvent = 'link.refused', fields: Record<string, unknown> = {}, httpStatus = 400, clientCode?: string): RenderableDenial =>
    refusedDenial(words, { auditEvent, fields: { organizationId: THE_ORG_ID, ...fields }, httpStatus, clientCode });

export const PARTNER_GONE_WORDS = 'That partner is no longer here.';

export async function readSetting<T>(key: string): Promise<T | null> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', key).maybeSingle();
    handleSupabaseError({ error, message: 'A setting could not be read' });
    return (data?.value as T | undefined) ?? null;
}
export async function writeSetting(key: string, value: unknown): Promise<void> {
    const { error } = await supabase.from('settings').upsert({ organization_id: THE_ORG_ID, key, value }, { onConflict: 'organization_id,key' });
    handleSupabaseError({ error, message: 'A setting could not be saved' });
}
export async function dropSetting(key: string): Promise<void> {
    const { error } = await supabase.from('settings').delete().eq('organization_id', THE_ORG_ID).eq('key', key);
    handleSupabaseError({ error, message: 'A setting could not be cleared' });
}

/** The partners' pages read again. The signal names nobody. */
export function partnersChanged(): void {
    broadcastToOrg(THE_ORG_ID, 'alliance_update', {});
}
/** The operations lists and an open operation read again. */
export function operationsChanged(): void {
    broadcastToOrg(THE_ORG_ID, 'operation_update', {});
}

/** Two servers on one machine, for development: never in production. */
const loopbackAllowed = (): boolean => process.env.NODE_ENV !== 'production' && process.env.ALLIANCE_DEV_ALLOW_LOOPBACK === '1';

/** A partner's address as its origin, or null: https on a public name. */
export function partnerOrigin(raw: unknown): string | null {
    const ok = sanitizePublicLinkUrl(raw);
    if (ok?.startsWith('https:')) {
        try { return new URL(assertPublicShardUrl(new URL(ok).origin, { allowAnyHttpsPort: true })).origin; } catch { return null; }
    }
    if (loopbackAllowed()) {
        try {
            const u = new URL(String(raw));
            if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
        } catch { /* not an address */ }
    }
    return null;
}

/** Our own origin, the one a partner typed in: APP_URL first, then the saved address. Null when it is not public. */
export async function ourOrigin(): Promise<string | null> {
    const saved = await readSetting<{ appUrl?: unknown }>('systemConfig').catch(() => null);
    return partnerOrigin(resolvedAddress(saved?.appUrl).url);
}

export interface PartnerAnswer { status: number; ok: boolean; body: string }
/** Quiet on the line, and in all. */
const IDLE_MS = 15_000;
const TOTAL_MS = 25_000;
/** The most a partner may answer: a full page of reports, or a big roster. */
export const ANSWER_MAX_BYTES = 10 * 1024 * 1024;

async function loopbackFetch(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<PartnerAnswer> {
    const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(IDLE_MS) });
    const body = await res.text();
    if (body.length > ANSWER_MAX_BYTES) throw new Error('The answer is too large.');
    return { status: res.status, ok: res.ok, body };
}

/** One request to a partner's server. The address is checked again and pinned, a redirect is refused, time and size are bounded. */
export async function reach(origin: string, path: string, opts: { method?: string; key?: string; body?: unknown } = {}): Promise<PartnerAnswer> {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = {
        accept: 'application/json',
        ...(opts.key ? { 'x-api-key': opts.key } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
    };
    const method = opts.method ?? 'GET';
    if (loopbackAllowed() && !origin.startsWith('https:')) return loopbackFetch(`${origin}${path}`, { method, headers, body });
    const res = await safeShardFetch(`${origin}${path}`, { method, headers, body, timeoutMs: IDLE_MS, deadlineMs: TOTAL_MS, maxBytes: ANSWER_MAX_BYTES, allowAnyHttpsPort: true });
    return { status: res.status, ok: res.status >= 200 && res.status < 300, body: res.body };
}

/** A partner's answer as an object, or null. */
export function objectOf(body: string): Record<string, unknown> | null {
    try {
        const v: unknown = JSON.parse(body);
        return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
    } catch { return null; }
}

/** Our key for a partner, or null when it was saved under another SECRETS_ENCRYPTION_KEY. */
export function openKey(saved: string): string | null {
    try { return decryptSecret(saved); } catch { return null; }
}
export const KEY_LOST_WORDS = 'Our saved key for this partner cannot be opened. Put the old SECRETS_ENCRYPTION_KEY back, or pair again.';

export interface Line { origin: string; key: string }
/** The way to a partner we are paired with, or null when there is none: no such active partner, no key we can read, no address we call. */
export async function lineTo(partnerId: string): Promise<Line | null> {
    const { data, error } = await supabase.from('alliance_peers').select('base_url, outbound_key_enc')
        .eq('organization_id', THE_ORG_ID).eq('id', partnerId).eq('status', 'Active').maybeSingle();
    if (error || !data?.outbound_key_enc) return null;
    const origin = partnerOrigin(data.base_url);
    if (!origin) return null;
    const key = openKey(String(data.outbound_key_enc));
    if (key === null) {
        log.warn('a partner key could not be opened; the partner is not called', { partnerId });
        return null;
    }
    return { origin, key };
}

/** A request to a partner we are paired with, with our key. Null when there is no way to it; throws when the line fails. */
export async function callPartner(partnerId: string, path: string, init?: { method?: string; body?: unknown }): Promise<PartnerAnswer | null> {
    const line = await lineTo(partnerId);
    return line && reach(line.origin, path, { ...init, key: line.key });
}

/** Whatever `work` comes to, or null once the time is up. What is left running is not waited for. */
export async function withinTime<T>(ms: number, work: Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const up = new Promise<null>((done) => { timer = setTimeout(() => done(null), Math.max(0, ms)); });
    try { return await Promise.race([work, up]); } finally { clearTimeout(timer); work.catch(() => undefined); }
}
