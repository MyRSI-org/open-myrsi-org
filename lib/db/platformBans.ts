// What a platform ban does to the person as it lands: every session they hold in every organisation ends, their live streams
// close, their voice nets are cut and no push reaches their devices. Cross-org on purpose, and only here: a platform ban is
// the operator's act on a person (platform:add_banned_discord_id), never an organisation's on a member.
import { supabase, handleSupabaseError } from './common.js';
import { dropPushSubscriptions } from './bans.js';
import { signalCutOff } from './commsCutSignal.js';
import { noteSessionsEnded } from '../endedSessions.js';
import { liveHub } from '../live/hub.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.platformBans' });

/** Ends what this Discord account holds everywhere. One write stamps every row, so it is all of them or a thrown fault. */
export async function endSessionsOfDiscordId(discordId: string): Promise<{ accounts: number }> {
    if (!/^\d{5,25}$/.test(discordId)) throw new Error('endSessionsOfDiscordId: a Discord id is required');
    const endedAt = new Date().toISOString();
    const { data, error } = await supabase
        .from('users')
        .update({ tokens_valid_from: endedAt })
        .eq('discord_id', discordId)
        .select('id, organization_id');
    handleSupabaseError({ error, message: "The ban is in place, but this account's open sessions could not be ended. Place it again." });
    const rows = (data ?? []) as Array<{ id: number; organization_id: string | null }>;
    for (const row of rows) {
        noteSessionsEnded(row.id, endedAt);
        if (row.organization_id) {
            liveHub.endMemberStreams(row.organization_id, row.id, 'revoked');
            signalCutOff(row.organization_id, row.id, 'banned');
        }
        // The one channel no gate reaches: a push is sent to a device. Best effort; the ban and the sessions stand.
        try {
            await dropPushSubscriptions(row.id);
        } catch (err) {
            log.error('failed to drop push subscriptions after a platform ban', { organizationId: row.organization_id, targetUserId: row.id, err });
        }
    }
    return { accounts: rows.length };
}
