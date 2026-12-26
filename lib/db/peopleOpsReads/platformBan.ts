// `member_platform_ban?id=` (admin:user:ban, core, Client-denied): the org-side marker of a platform ban: whether
// the member's Discord account is banned from the platform, when, and why; read-only. The Discord id is the key and
// never leaves. ONE null (the handler's 404) for an id that is not a member of this org. Strict: a read that fails
// throws, never "not banned".

import { supabase } from '../common.js';
import { isId, oneOf, requireOrg } from './common.js';

export interface MemberPlatformBan { banned: boolean; bannedAt: string | null; reason: string | null }

export async function readMemberPlatformBan(organizationId: string, memberId: number): Promise<MemberPlatformBan | null> {
    requireOrg('readMemberPlatformBan', organizationId);
    if (!isId(memberId)) return null;
    const member = oneOf<{ id: number; discord_id: string | null }>(await supabase.from('users').select('id, discord_id')
        .eq('organization_id', organizationId).eq('id', memberId).maybeSingle(), 'the member');
    if (!member) return null;
    const discordId = typeof member.discord_id === 'string' ? member.discord_id.trim() : '';
    if (!/^\d{5,25}$/.test(discordId)) return { banned: false, bannedAt: null, reason: null };
    const ban = oneOf<{ created_at: string | null; reason: string | null }>(await supabase.from('platform_banned_discord_ids')
        .select('created_at, reason').eq('discord_id', discordId).maybeSingle(), 'the platform ban');
    return ban
        ? { banned: true, bannedAt: ban.created_at ?? null, reason: ban.reason ?? null }
        : { banned: false, bannedAt: null, reason: null };
}
