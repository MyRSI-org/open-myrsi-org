// Changing SECRETS_ENCRYPTION_KEY, as 15.8's "Rotate Encryption Key" did: every key saved in the database is written again under the
// new one, so the old one can be removed. The hosted sweep (lib/db/secretRotation.ts) knows the settings and the sources; 15.x also
// saved the partner link's keys, which are kept for a later version and would be lost with the old key, so they are done here.
import { isAdmin, mustBeAdmin } from './adminRole.js';
import { securityAudit } from './audit.js';
import { decryptSecret, encryptSecret, hasOldKey, isCiphertext, isUnderCurrentKey } from './crypto.js';
import { reencryptOrgSecrets } from './db/secretRotation.js';
import { THE_ORG_ID } from './installation.js';
import { log as baseLog } from './log.js';
import { supabase } from './supabaseServer.js';

const log = baseLog.child({ module: 'savedKeys' });
const PAGE = 500;
const PARTNER_KEYS = ['outbound_key_enc', 'entered_peer_code_enc'] as const;
const PAIRING = 'allianceLocalPairingCode';
const MYRSI_KEY = 'myrsiLinkKey';

export interface KeysRewritten { rewritten: number; current: number; failed: number; /** True only when the old key is needed by nothing. */ done: boolean }

/** What the card shows. Whoever is not on the Admin role is told only that it is not for them. */
export async function savedKeysState(userId: number): Promise<{ mayChange: boolean; oldKeySet: boolean }> {
    const mayChange = await isAdmin(userId);
    return { mayChange, oldKeySet: mayChange && hasOldKey() };
}

type Tally = Omit<KeysRewritten, 'done'>;
/** The value under the new key, or null to leave it exactly as it is. One that neither key opens is counted and never written over. */
function renewed(stored: unknown, tally: Tally): string | null {
    if (typeof stored !== 'string' || !isCiphertext(stored)) return null;
    if (isUnderCurrentKey(stored)) { tally.current += 1; return null; }
    try {
        return encryptSecret(decryptSecret(stored));
    } catch {
        tally.failed += 1;
        return null;
    }
}
const count = (tally: Tally, landed: boolean): void => { if (landed) tally.rewritten += 1; else tally.failed += 1; };

async function partnerKeys(tally: Tally): Promise<void> {
    for (let after: string | null = null; ;) {
        let page = supabase.from('alliance_peers').select('id, outbound_key_enc, entered_peer_code_enc').eq('organization_id', THE_ORG_ID).order('id', { ascending: true }).limit(PAGE);
        if (after !== null) page = page.gt('id', after);
        const { data, error } = await page;
        if (error) throw Object.assign(new Error('the partners could not be read'), { code: error.code });
        if (!data || data.length === 0) return;
        for (const row of data) {
            for (const column of PARTNER_KEYS) {
                const stored = row[column];
                const next = renewed(stored, tally);
                if (next === null || stored === null) continue;
                // Only onto the key as read: one saved in between wins, and the next run finds it.
                const patch = column === 'outbound_key_enc' ? { outbound_key_enc: next } : { entered_peer_code_enc: next };
                const wrote = await supabase.from('alliance_peers').update(patch).eq('organization_id', THE_ORG_ID).eq('id', row.id).eq(column, stored).select('id');
                count(tally, !wrote.error && (wrote.data ?? []).length > 0);
            }
        }
        after = data[data.length - 1].id;
    }
}

/** A key that is one field of a settings row of its own. */
const inRow = (key: string, field: string) => async (tally: Tally): Promise<void> => {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', key).maybeSingle();
    if (error) throw Object.assign(new Error('a saved key could not be read'), { code: error.code });
    const value: unknown = data?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const next = renewed((value as Record<string, unknown>)[field], tally);
    if (next === null) return;
    const wrote = await supabase.from('settings').update({ value: { ...value, [field]: next } }).eq('organization_id', THE_ORG_ID).eq('key', key)
        .filter('value', 'eq', JSON.stringify(value)).select('key');
    count(tally, !wrote.error && (wrote.data ?? []).length > 0);
};

export async function rewriteSavedKeys(userId: number): Promise<KeysRewritten> {
    await mustBeAdmin(userId, 'secrets.rotation.denied');
    const swept = await reencryptOrgSecrets();
    const tally: Tally = { rewritten: swept.reencrypted, current: swept.current, failed: swept.failed };
    let complete = swept.complete;
    for (const more of [partnerKeys, inRow(PAIRING, 'codeEnc'), inRow(MYRSI_KEY, 'keyEnc')]) {
        try { await more(tally); } catch (err) { complete = false; log.error('saved keys could not be read to their end', { err }); }
    }
    const done = complete && tally.failed === 0;
    securityAudit({ event: done ? 'secrets.rotation.completed' : 'secrets.rotation.incomplete', outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:rewrite_saved_keys', ...tally, complete });
    return { ...tally, done };
}
