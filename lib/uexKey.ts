// The key for UEX, which gives commodities, items and places: the server's own setting first, else the one saved in the console.
import { decryptSecret } from './crypto.js';
import { serverKey, THE_ORG_ID } from './installation.js';
import { log as baseLog } from './log.js';
import { supabase } from './supabaseServer.js';

const log = baseLog.child({ module: 'uexKey' });
export const UEX_KEY_SETTING = 'uexKey';

/** Null when there is none, or when the saved one cannot be read. The reason is logged, never the key. */
export async function uexKey(): Promise<string | null> {
    const own = serverKey('UEX_API_KEY');
    if (own) return own;
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', UEX_KEY_SETTING).maybeSingle();
    if (error) { log.warn('the saved key could not be read', { code: error.code }); return null; }
    const saved: unknown = data?.value;
    if (typeof saved !== 'string' || saved === '') return null;
    try {
        return decryptSecret(saved) || null;
    } catch {
        log.warn('the saved key does not open with this encryption key');
        return null;
    }
}
