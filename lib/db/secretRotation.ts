// The key-rotation sweep: every secret we hold at rest is written again under the CURRENT SECRETS_ENCRYPTION_KEY, so
// SECRETS_ENCRYPTION_KEY_OLD can be removed. A secret left behind is LOST the moment the old key goes, so the sweep's whole
// contract is that nothing is left behind unsaid.
//   - what it reads is derived from lib/crypto.ts (ENCRYPTED_SETTINGS_KEYS), never a list of its own;
//   - every read is keyset-paged to an empty page: PostgREST cuts one read at 1,000 rows and says nothing;
//   - each secret stands alone: one that cannot be read never keeps its row's others on the old key;
//   - what was not rewritten is named (org, where, why), and a read that failed is `complete: false`, never a clean zero;
//   - a secret already under the current key is left alone, so it can be run again and stopped halfway at any point (both keys read);
//   - a save that lands while it runs wins: the write goes only onto the value it read.
//
// Platform-wide and platform-admin only (platform:reencrypt_secrets). No secret's value is ever logged, answered, or put in a
// filter: only ciphertext is compared on.

import { supabase } from './common.js';
import { ENCRYPTED_SETTINGS_KEYS, SENSITIVE_FIELDS, SENSITIVE_STRING_KEYS, decryptSecret, encryptSecret, hasCiphertextShape, isCiphertext, isUnderCurrentKey } from '../crypto.js';
import { log as baseLog } from '../log.js';
import { forgetLiveKitDoor } from '../livekitDoor.js';

const log = baseLog.child({ module: 'db.secretRotation' });

const PAGE = 500;
const TRIES = 3;
/** The answer names this many; `failed` counts them all and each is logged. */
const LISTED_MAX = 1000;
const FEED_STORE = 'trusted_intel_feeds.api_key';

/** Neither key opens it (re-enter it). changed. The rest: the database refused. */
export type SecretLeftWhy = 'unreadable' | 'changed' | 'read_failed' | 'write_failed';
export interface SecretLeft { organizationId: string; where: string; why: SecretLeftWhy }
export interface SecretRotation {
    /** Secrets found (an empty field is not one): current + reencrypted + failed. */
    scanned: number;
    reencrypted: number;
    /** Already under the current key, left alone. */
    current: number;
    failed: number;
    /** False when a store could not be read to its end: whatever `failed` says, the old key is still needed. */
    complete: boolean;
    unread: string[];
    byKey: Record<string, number>;
    notReencrypted: SecretLeft[];
}

/** One stored secret: where it sits in its value (null: the value itself) and what is stored there. */
interface Found { field: string | null; stored: string }

/** Every secret in one settings value: the fields crypto.ts names (any non-empty value), and any other field holding the whole
 *  ciphertext shape encryptSecret writes. A free field whose text merely begins `enc:` (a note) is not a secret. */
export function secretsIn(key: string, value: unknown): Found[] {
    if (typeof value === 'string') return value !== '' && SENSITIVE_STRING_KEYS.includes(key) ? [{ field: null, stored: value }] : [];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const named = SENSITIVE_FIELDS[key] ?? [];
    return Object.entries(value as Record<string, unknown>)
        .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '' && (named.includes(e[0]) || hasCiphertextShape(e[1])))
        .map(([field, stored]) => ({ field, stored }));
}

/** What one go at a row decided: the value to write (null: nothing to write) and what cannot be read. */
interface Plan { next: unknown; moved: Found[]; current: number; unreadable: Found[] }

function planFor(key: string, value: unknown): Plan {
    const plan: Plan = { next: null, moved: [], current: 0, unreadable: [] };
    const out: Record<string, unknown> | null = value && typeof value === 'object' ? { ...(value as Record<string, unknown>) } : null;
    for (const found of secretsIn(key, value)) {
        if (isUnderCurrentKey(found.stored)) { plan.current += 1; continue; }
        let fresh: string;
        try {
            fresh = encryptSecret(decryptSecret(found.stored));
        } catch {
            plan.unreadable.push(found);
            continue;
        }
        plan.moved.push(found);
        if (found.field === null) plan.next = fresh;
        else if (out) { out[found.field] = fresh; plan.next = out; }
    }
    return plan;
}

class Tally {
    readonly result: SecretRotation = { scanned: 0, reencrypted: 0, current: 0, failed: 0, complete: true, unread: [], byKey: {}, notReencrypted: [] };

    done(byKey: string, moved: number, current: number): void {
        this.result.reencrypted += moved;
        this.result.current += current;
        this.result.scanned += moved + current;
        if (moved > 0) this.result.byKey[byKey] = (this.result.byKey[byKey] ?? 0) + moved;
    }

    left(organizationId: string, where: string, why: SecretLeftWhy): void {
        this.result.scanned += 1;
        this.result.failed += 1;
        if (this.result.notReencrypted.length < LISTED_MAX) this.result.notReencrypted.push({ organizationId, where, why });
        log.error('a secret was not re-encrypted (left as it was)', { organizationId, where, why });
    }

    unread(store: string, err: unknown): void {
        this.result.complete = false;
        this.result.unread.push(store);
        log.error('a store could not be read to its end for re-encryption', { store, err });
    }
}

const whereOf = (key: string, field: string | null): string => (field === null ? `settings.${key}` : `settings.${key}.${field}`);

async function rotateSettingsRow(tally: Tally, organizationId: string, key: string, paged: unknown): Promise<void> {
    // The page may be minutes old by the time a row's turn comes: it only says whether there is anything to do.
    let plan = planFor(key, paged);
    let stuck: SecretLeftWhy = 'changed';
    for (let go = 0; go < TRIES && plan.moved.length > 0; go += 1) {
        const read = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', key).maybeSingle();
        if (read.error) { stuck = 'read_failed'; break; }
        if (!read.data) return; // The row is gone: nothing is left under the old key.
        const readValue = (read.data as { value: unknown }).value;
        plan = planFor(key, readValue);
        if (plan.moved.length === 0) break;
        // The write goes only onto the whole value as read, so a model, a channel or any other field saved in between matches no
        // row and the next go reads it again. Every secret in it ciphertext: compared in the filter. A plaintext secret never goes
        // into a URL, so that row is compared in the database (064 settings_replace_if_unchanged, the values in the body).
        let landed: boolean;
        if ([...plan.moved, ...plan.unreadable].every((f) => isCiphertext(f.stored))) {
            const wrote = await supabase.from('settings').update({ value: plan.next }).eq('organization_id', organizationId).eq('key', key)
                .filter('value', 'eq', JSON.stringify(readValue))
                .select('organization_id');
            if (wrote.error) { stuck = 'write_failed'; break; }
            landed = (wrote.data ?? []).length > 0;
        } else {
            const wrote = await supabase.rpc('settings_replace_if_unchanged', { p_org: organizationId, p_key: key, p_expected: readValue, p_next: plan.next });
            if (wrote.error) { stuck = 'write_failed'; break; }
            landed = wrote.data === true;
        }
        if (landed) {
            // The LiveKit door holds the org's settings as last read; the secrets are the same, read them again all the same.
            if (key === 'radioConfig') forgetLiveKitDoor(organizationId);
            tally.done(key, plan.moved.length, plan.current);
            for (const f of plan.unreadable) tally.left(organizationId, whereOf(key, f.field), 'unreadable');
            return;
        }
    }
    tally.done(key, 0, plan.current);
    for (const f of plan.moved) tally.left(organizationId, whereOf(key, f.field), stuck);
    for (const f of plan.unreadable) tally.left(organizationId, whereOf(key, f.field), 'unreadable');
}

async function rotateFeedRow(tally: Tally, row: { id: string; organization_id: string; api_key: string | null }): Promise<void> {
    const where = `${FEED_STORE} (${row.id})`;
    let stored = row.api_key;
    let stuck: SecretLeftWhy = 'changed';
    for (let go = 0; go < TRIES; go += 1) {
        if (!stored) return;
        if (isUnderCurrentKey(stored)) { tally.done(FEED_STORE, 0, 1); return; }
        const read = await supabase.from('trusted_intel_feeds').select('api_key').eq('id', row.id).eq('organization_id', row.organization_id).maybeSingle();
        if (read.error) { stuck = 'read_failed'; break; }
        stored = (read.data as { api_key: string | null } | null)?.api_key ?? null;
        if (!stored) return;
        if (isUnderCurrentKey(stored)) continue;
        let fresh: string;
        try {
            fresh = encryptSecret(decryptSecret(stored));
        } catch {
            stuck = 'unreadable';
            break;
        }
        // The write goes only onto the key as read: ciphertext compared in the filter; a plaintext key, which never goes into a URL,
        // compared in the database (065 trusted_intel_feed_key_replace_if_unchanged, the values in the body).
        let landed: boolean;
        if (isCiphertext(stored)) {
            const wrote = await supabase.from('trusted_intel_feeds').update({ api_key: fresh }).eq('id', row.id).eq('organization_id', row.organization_id)
                .eq('api_key', stored).select('id');
            if (wrote.error) { stuck = 'write_failed'; break; }
            landed = (wrote.data ?? []).length > 0;
        } else {
            const wrote = await supabase.rpc('trusted_intel_feed_key_replace_if_unchanged', { p_org: row.organization_id, p_feed: row.id, p_expected: stored, p_next: fresh });
            if (wrote.error) { stuck = 'write_failed'; break; }
            landed = wrote.data === true;
        }
        if (landed) { tally.done(FEED_STORE, 1, 0); return; }
    }
    tally.left(row.organization_id, where, stuck);
}

/**
 * Rewrite every secret at rest under the current key. Refuses before any read when there is no current key. Run it after setting
 * the new key with the previous one as SECRETS_ENCRYPTION_KEY_OLD; the old key may go when the answer is `complete` with
 * `failed` 0 (a second run then answers every secret as `current`).
 */
export async function reencryptOrgSecrets(): Promise<SecretRotation> {
    encryptSecret('probe'); // Throws its own words with no key: nothing half-done, nothing reported as failed.
    const tally = new Tally();

    for (const key of ENCRYPTED_SETTINGS_KEYS) {
        for (let after: string | null = null; ;) {
            let page = supabase.from('settings').select('organization_id, value').eq('key', key).order('organization_id', { ascending: true }).limit(PAGE);
            if (after !== null) page = page.gt('organization_id', after);
            const { data, error } = await page;
            if (error) { tally.unread(`settings.${key}`, error); break; }
            const rows = (data ?? []) as Array<{ organization_id: string; value: unknown }>;
            if (rows.length === 0) break;
            for (const row of rows) await rotateSettingsRow(tally, row.organization_id, key, row.value);
            after = rows[rows.length - 1].organization_id;
        }
    }

    // A partner's key sits in its own column. Rows older than the encryption at save can still be plaintext: they are encrypted here.
    for (let after: string | null = null; ;) {
        let page = supabase.from('trusted_intel_feeds').select('id, organization_id, api_key').order('id', { ascending: true }).limit(PAGE);
        if (after !== null) page = page.gt('id', after);
        const { data, error } = await page;
        if (error) { tally.unread(FEED_STORE, error); break; }
        const rows = (data ?? []) as Array<{ id: string; organization_id: string; api_key: string | null }>;
        if (rows.length === 0) break;
        for (const row of rows) await rotateFeedRow(tally, row);
        after = rows[rows.length - 1].id;
    }

    const { scanned, reencrypted, current, failed, complete, unread, byKey } = tally.result;
    log.info('secret re-encryption sweep finished', { scanned, reencrypted, current, failed, complete, unread, byKey });
    return tally.result;
}
