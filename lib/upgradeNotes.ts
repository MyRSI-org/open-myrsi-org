// What the upgrade had to change, or left for a person to do. The setup page shows it to whoever pressed the button, for a while; the
// console shows it to every admin until one of them puts it away.
import { supabase } from './supabaseServer.js';
import { THE_ORG_ID } from './installation.js';

const NOTES = 'upgrade_notes';
const SEEN = 'upgrade_notes_seen';

export async function readUpgradeNotes(): Promise<{ notes: string[] }> {
    const { data, error } = await supabase.from('settings').select('key, value').eq('organization_id', THE_ORG_ID).in('key', [NOTES, SEEN]).limit(2);
    if (error) throw Object.assign(new Error('the notes of the upgrade could not be read'), { code: error.code });
    const by = new Map((data ?? []).map((r) => [r.key, r.value]));
    const notes: unknown = by.get(NOTES);
    return { notes: by.has(SEEN) || !Array.isArray(notes) ? [] : notes.filter((n): n is string => typeof n === 'string') };
}

export async function putUpgradeNotesAway(userId: number): Promise<void> {
    const { error } = await supabase.from('settings').upsert({ organization_id: THE_ORG_ID, key: SEEN, value: { at: new Date().toISOString(), userId } }, { onConflict: 'organization_id,key' });
    if (error) throw Object.assign(new Error('the notes of the upgrade could not be put away'), { code: error.code });
}
