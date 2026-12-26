// v16 Events EA: a member gone takes their event answers with them. Called best effort at the six gone sites, held there by
// tests/notificationSettingsGoneParity.test.ts. Its own module (common only), so the users and portal paths load none of the
// events server. The reads never lean on it: every count and name joins the live member in SQL.
import { supabase, handleSupabaseError } from './common.js';

/** Their answers in this org go. Strict: a failed delete throws (each caller logs it). */
export async function eventsMemberGone(organizationId: string, userId: number): Promise<void> {
    if (!organizationId) throw new Error('eventsMemberGone: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) return;
    const { error } = await supabase.from('org_event_answers').delete().eq('organization_id', organizationId).eq('user_id', userId);
    handleSupabaseError({ error, message: 'Failed to remove their event answers' });
}
