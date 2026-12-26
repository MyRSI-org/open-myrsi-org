// How our people are named to a partner: the callsign they chose, else the RSI handle. Never a name, a picture or a number of ours,
// and never a Client.
import { getSystemRoles } from '../db/common.js';
import { guestLabelOf } from '../guestLabel.js';
import { ORG, handleSupabaseError, supabase } from './store.js';

export interface Shown { label: string; handle: string | null }

/** Those of these people who may be named, by id. Whoever is missing is not. Throws when the Client role cannot be placed. */
export async function shownPeople(ids: readonly number[]): Promise<Map<number, Shown>> {
    const wanted = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
    const out = new Map<number, Shown>();
    if (wanted.length === 0) return out;
    const client = (await getSystemRoles(ORG))?.client?.id;
    if (typeof client !== 'number') throw new Error('The Client role could not be placed.');
    for (let i = 0; i < wanted.length; i += 200) {
        const some = wanted.slice(i, i + 200);
        const [users, profiles] = await Promise.all([
            supabase.from('users').select('id, rsi_handle').eq('organization_id', ORG).is('deleted_at', null).is('departed_at', null).neq('role_id', client).in('id', some).limit(some.length),
            supabase.from('member_profiles').select('user_id, callsign').eq('organization_id', ORG).in('user_id', some).limit(some.length),
        ]);
        handleSupabaseError({ error: users.error ?? profiles.error, message: 'The people could not be read' });
        const callsigns = new Map((profiles.data ?? []).map((p) => [Number(p.user_id), p.callsign as string | null]));
        for (const u of users.data ?? []) {
            const handle = typeof u.rsi_handle === 'string' && u.rsi_handle.trim() !== '' ? u.rsi_handle.trim() : null;
            out.set(Number(u.id), { label: guestLabelOf({ callsign: callsigns.get(Number(u.id)), rsiHandle: handle }, '').handle, handle });
        }
    }
    return out;
}
