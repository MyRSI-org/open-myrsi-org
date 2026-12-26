// =============================================================================
// A plain operation's post carries its name, brief, location and unit, and the channel it went to is the guild's; once the operation
// is PIN or classified nothing of it may stay there.
// =============================================================================

import { supabase } from './common.js';
import { getOrgSecret } from '../secrets.js';
import { deleteBotMessage } from '../discord.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.opStartNotice' });

/** What an edit says when the T-minus post could not be taken off Discord. */
export const START_NOTICE_KEPT_WORDS = 'MyRSI couldn\'t take this operation\'s starting post off Discord.';

/** Record where the T-minus post went (055). Answers whether it was recorded; a failure is logged (the post can then not be taken back). */
export async function keepStartNoticePost(organizationId: string, operationId: string, channelId: string, messageId: string): Promise<boolean> {
    if (!organizationId) throw new Error('keepStartNoticePost: organizationId is required');
    const { error } = await supabase.from('operations')
        .update({ discord_start_notice_channel_id: channelId, discord_start_notice_message_id: messageId })
        .eq('id', operationId)
        .eq('organization_id', organizationId);
    if (error) log.warn('start notice: the post could not be recorded', { organizationId, operationId, code: error.code });
    return !error;
}

/**
 * Delete the operation's T-minus post, when one is recorded, and forget it (on a compare-and-set on the message it read). A message
 * Discord no longer has is gone already. Answers null when nothing is left posted, or START_NOTICE_KEPT_WORDS when the read, the
 * token, Discord or the write failed (logged). Throws only on a missing org.
 */
export async function takeBackStartNotice(organizationId: string, operationId: string): Promise<string | null> {
    if (!organizationId) throw new Error('takeBackStartNotice: organizationId is required');
    try {
        const { data, error } = await supabase.from('operations')
            .select('discord_start_notice_channel_id, discord_start_notice_message_id')
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error) {
            log.warn('start notice: the post could not be read to take it back', { organizationId, operationId, code: error.code });
            return START_NOTICE_KEPT_WORDS;
        }
        const row = data as { discord_start_notice_channel_id?: string | null; discord_start_notice_message_id?: string | null } | null;
        const channelId = row?.discord_start_notice_channel_id ?? null;
        const messageId = row?.discord_start_notice_message_id ?? null;
        if (!channelId || !messageId) return null;
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (typeof token !== 'string' || token === '') {
            log.warn('start notice: no bot token to take the post back', { organizationId, operationId });
            return START_NOTICE_KEPT_WORDS;
        }
        const gone = await deleteBotMessage(token, channelId, messageId);
        if (!gone.ok) {
            log.warn('start notice: Discord kept the post', { organizationId, operationId, status: gone.status, code: gone.code });
            return START_NOTICE_KEPT_WORDS;
        }
        const { error: writeError } = await supabase.from('operations')
            .update({ discord_start_notice_channel_id: null, discord_start_notice_message_id: null })
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .eq('discord_start_notice_message_id', messageId);
        if (writeError) log.warn('start notice: the post was deleted but could not be forgotten', { organizationId, operationId, code: writeError.code });
        return null;
    } catch (e) {
        log.warn('start notice: the post could not be taken back', { organizationId, operationId, kind: e instanceof Error ? e.name : typeof e });
        return START_NOTICE_KEPT_WORDS;
    }
}
