// What waits for an org on myrsi.org, noted by whoever changed it, and the word that a call should follow soon. The round listens
// (./round.ts); it is not imported here, so the operations and the partners stay free of it.
import { isPartnerId } from '../link/partnerId.js';
import { MYRSI_ADDRESS, handleSupabaseError, isMyrsi, markAlly, supabase, ORG } from './store.js';

let wake: ((ms: number) => void) | null = null;
export function onSoon(fn: ((ms: number) => void) | null): void { wake = fn; }
export const callSoon = (ms = 0): void => wake?.(ms);

/** Whether this partner is an org on myrsi.org: nothing ever calls a server of its own. */
export async function onMyrsi(partnerId: string): Promise<boolean> {
    if (!isPartnerId(partnerId)) return false;
    const { data, error } = await supabase.from('alliance_peers').select('base_url').eq('organization_id', ORG).eq('id', partnerId).maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    return data !== null && isMyrsi(data);
}
/** Our side of an operation changed: the plan if it is named, and the list of all of them after it. */
export async function markOperations(partnerId: string, opId: string | null, soonMs = 0): Promise<void> {
    if (opId !== null) await markAlly(partnerId, 'op', opId);
    await markAlly(partnerId, 'ops');
    callSoon(soonMs);
}
/** Our answer to an operation of theirs. */
export async function markOpAnswer(partnerId: string, opId: string, yes: boolean): Promise<void> {
    await markAlly(partnerId, 'op_answer', opId, { yes });
    if (yes) await markAlly(partnerId, 'op_people', opId);
    callSoon();
}
export async function markOpPeople(partnerId: string, opId: string): Promise<void> {
    await markAlly(partnerId, 'op_people', opId);
    callSoon();
}
export { MYRSI_ADDRESS, isMyrsi };
