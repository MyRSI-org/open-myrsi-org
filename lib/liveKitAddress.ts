// The voice server an admin saved in the console, kept in memory: every page says which addresses its scripts may reach
// (lib/cspConnectSrc.ts), and a voice server that is not among them is blocked in the browser. A page that is already open keeps what
// it was told, so a new address counts from the next time the page is loaded.
import { serverKey, THE_ORG_ID } from './installation.js';
import { log as baseLog } from './log.js';
import { supabase } from './supabaseServer.js';

const log = baseLog.child({ module: 'lib.liveKitAddress' });

let saved: string | undefined;
let again: NodeJS.Timeout | null = null;

/** The address in force: the server's own setting, else the saved one. It is checked where it is used. */
export const liveKitAddress = (): string | undefined => serverKey('LIVEKIT_URL') ?? saved;

/** Reads the saved address: when the site opens, and after an admin changed it. A failed read is tried again, and changes nothing until then. */
export async function readSavedLiveKit(): Promise<boolean> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', 'radioConfig').maybeSingle();
    if (error) { log.warn('the saved voice server could not be read', { code: error.code }); return false; }
    const url = (data?.value as { url?: unknown } | null | undefined)?.url;
    saved = typeof url === 'string' && url !== '' ? url : undefined;
    return true;
}

export function rememberSavedLiveKit(): void {
    if (again) clearTimeout(again);
    again = null;
    void readSavedLiveKit().catch(() => false).then((read) => {
        if (!read) again = setTimeout(rememberSavedLiveKit, 30_000).unref();
    });
}
