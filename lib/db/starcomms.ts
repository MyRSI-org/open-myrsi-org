// The Star Comms shard settings: where the org's shard is, and the Owner API key for it.
//
// The key controls the org's live voice network, so the rules here are strict:
//   - It is encrypted at rest (lib/crypto.ts SENSITIVE_FIELDS) and WRITE-ONLY. The admin console
//     learns whether a key is saved, never the key or any part of it. lib/settingsProjection.ts
//     does not name this settings row, so it cannot ride a state payload either.
//   - THE KEY IS BOUND TO ITS ADDRESS. The two are saved together or not at all: there is no "change
//     the URL, keep the key". Otherwise whoever could edit the URL could point it at a server of
//     their own and be sent the saved key in the next Authorization header.
//   - The same rule holds for .env. If either STARCOMMS_* variable is set, .env supplies BOTH, so an
//     address typed into the console can never be paired with a key the operator put in .env.

import { supabase, handleSupabaseError } from './common.js';
import { encryptConfigSecrets, tryDecryptSecret } from '../crypto.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import type { StarCommsConfigSummary } from '../../types.js';

const SETTINGS_KEY = 'starCommsConfig';

/** An Owner API key: `scok_` then visible ASCII only, so it can never break out of the header it is sent in. */
const OWNER_KEY_RE = /^scok_[\x21-\x7e]{8,500}$/;
/** A Discord id, as Star Comms sends it and `users.discord_id` stores it. */
const DISCORD_ID_RE = /^\d{5,25}$/;
/** Ids per `.in()` lookup, so the request line stays short. */
const LOOKUP_CHUNK = 100;

export type StarCommsConfigRead =
    | { state: 'configured'; source: 'env' | 'settings'; baseUrl: string; apiKey: string }
    | { state: 'unconfigured' }
    | { state: 'unreadable'; source: 'env' | 'settings'; problem: NonNullable<StarCommsConfigSummary['problem']>; baseUrl: string | null };

/**
 * A shard address as its bare origin, or null. Public https only, by the rule alliance peers follow:
 * no credentials in the URL, no localhost or private address. The Owner API always sits at
 * `<origin>/api/v1`, so a path, query or fragment is dropped rather than joined into a request.
 * lib/ssrf.ts checks what the host RESOLVES to again on every request.
 */
export function normalizeShardOrigin(raw: unknown): string | null {
    const ok = sanitizePublicLinkUrl(raw);
    if (!ok || !ok.startsWith('https:')) return null;
    return new URL(ok).origin;
}

/** The shard settings with the key decrypted. SERVER-INTERNAL: never return this from a handler. */
export async function readStarCommsConfig(): Promise<StarCommsConfigRead> {
    const envUrl = (process.env.STARCOMMS_BASE_URL || '').trim();
    const envKey = (process.env.STARCOMMS_API_KEY || '').trim();
    if (envUrl || envKey) {
        const baseUrl = normalizeShardOrigin(envUrl);
        if (!envUrl || !envKey) return { state: 'unreadable', source: 'env', problem: 'env_incomplete', baseUrl };
        if (!baseUrl || !OWNER_KEY_RE.test(envKey)) return { state: 'unreadable', source: 'env', problem: 'env_invalid', baseUrl };
        return { state: 'configured', source: 'env', baseUrl, apiKey: envKey };
    }

    const { data, error } = await supabase.from('settings').select('value').eq('key', SETTINGS_KEY).maybeSingle();
    // "Nobody set this up" and "we could not read what was set up" are different facts.
    if (error) return { state: 'unreadable', source: 'settings', problem: 'read_failed', baseUrl: null };
    if (!data?.value) return { state: 'unconfigured' };

    const stored = data.value as { baseUrl?: unknown; apiKey?: unknown };
    const baseUrl = normalizeShardOrigin(stored.baseUrl);
    // We only ever store ciphertext, so anything else was not written by us and is not used.
    if (!baseUrl || typeof stored.apiKey !== 'string' || !stored.apiKey.startsWith('enc:')) {
        return { state: 'unreadable', source: 'settings', problem: 'malformed', baseUrl };
    }
    // The probing form, not decryptSecret: that one logs an error every time, and boards poll. It also
    // hands the ciphertext back when there is no encryption key, which must never be sent as the key.
    const probe = tryDecryptSecret(stored.apiKey);
    if (!probe.ok) return { state: 'unreadable', source: 'settings', problem: 'decrypt_failed', baseUrl };
    const apiKey = probe.plaintext;
    if (!OWNER_KEY_RE.test(apiKey)) return { state: 'unreadable', source: 'settings', problem: 'malformed', baseUrl };
    return { state: 'configured', source: 'settings', baseUrl, apiKey };
}

/** The admin console's view: built field by field, so the key has no path into it. */
export async function getStarCommsConfigSummary(canEdit: boolean): Promise<StarCommsConfigSummary> {
    const read = await readStarCommsConfig();
    if (read.state === 'unconfigured') return { source: 'none', baseUrl: null, hasKey: false, canEdit };
    const editable = canEdit && read.source !== 'env';
    if (read.state === 'unreadable') {
        return { source: read.source, baseUrl: read.baseUrl, hasKey: false, problem: read.problem, canEdit: editable };
    }
    return { source: read.source, baseUrl: read.baseUrl, hasKey: true, canEdit: editable };
}

function assertNotEnvManaged(): void {
    if (process.env.STARCOMMS_BASE_URL?.trim() || process.env.STARCOMMS_API_KEY?.trim()) {
        throw new Error('Star Comms is set in this server\'s .env file. Change it there and restart.');
    }
}

/** Save the shard address and its Owner key, replacing both. Returns the origin that was stored. */
export async function updateStarCommsConfig(input: { baseUrl?: unknown; apiKey?: unknown }): Promise<{ baseUrl: string }> {
    assertNotEnvManaged();
    const baseUrl = normalizeShardOrigin(input.baseUrl);
    if (!baseUrl) throw new Error('Enter your shard\'s public https address, for example https://shard.example.org.');

    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (!apiKey) throw new Error('Enter the Owner API key. It is saved together with the shard address, so both are needed each time.');
    if (/^scs[hk]_/i.test(apiKey)) {
        throw new Error('That is a guild token or a listener key. Star Comms needs an Owner API key, which starts with scok_.');
    }
    if (!OWNER_KEY_RE.test(apiKey)) throw new Error('That does not look like an Owner API key. It starts with scok_ and has no spaces.');

    // Rebuilt from the two known fields, never the caller's object. encryptConfigSecrets throws when
    // SECRETS_ENCRYPTION_KEY is unset, so nothing is written in plain text.
    const value = encryptConfigSecrets(SETTINGS_KEY, { baseUrl, apiKey });
    const { error } = await supabase.from('settings').upsert({ key: SETTINGS_KEY, value }, { onConflict: 'key' });
    handleSupabaseError({ error, message: 'Failed to save the Star Comms settings' });
    return { baseUrl };
}

/** Forget the shard address and key. Idempotent. */
export async function clearStarCommsConfig(): Promise<void> {
    assertNotEnvManaged();
    const { error } = await supabase.from('settings').delete().eq('key', SETTINGS_KEY);
    handleSupabaseError({ error, message: 'Failed to remove the Star Comms settings' });
}

/**
 * Star Comms (Discord) ids to member ids. The Discord id is only the lookup key; callers must not pass
 * it on. Throws on a read fault, so "could not check" is never mistaken for "not a member".
 */
export async function findUserIdsByDiscordIds(discordIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(discordIds)].filter(id => DISCORD_ID_RE.test(id));
    const found = new Map<string, number>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
        // discord_id is unique among live members, so a chunk can never match more rows than it holds.
        const { data, error } = await supabase.from('users').select('id, discord_id')
            .in('discord_id', ids.slice(i, i + LOOKUP_CHUNK)).is('deleted_at', null)
            .order('id').limit(LOOKUP_CHUNK);
        handleSupabaseError({ error, message: 'Failed to match Star Comms operators to members' });
        for (const row of (data || []) as Array<{ id: number; discord_id: string }>) found.set(row.discord_id, row.id);
    }
    return found;
}

/** The Discord id of one live member, or null. SERVER-INTERNAL: it goes to the shard, never to a browser. */
export async function findDiscordIdForUser(userId: number): Promise<string | null> {
    const { data, error } = await supabase.from('users').select('discord_id')
        .eq('id', userId).is('deleted_at', null).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to look up that member' });
    const id = (data as { discord_id?: string } | null)?.discord_id;
    return typeof id === 'string' && DISCORD_ID_RE.test(id) ? id : null;
}
