// A Supabase Auth user's Discord identity (the platform's customers and the operator's operator sign in by Discord only).
// Import-free: lib/db/platform.ts (the operator's cross-reference) and the portal's sign-in and doors read the same id
// through it.

export interface CustomerDiscordIdentity {
    discordId: string;
    username: string | null;
    avatarUrl: string | null;
}

// A Supabase Auth user's Discord identity can live in three places, and which ones
// are populated depends on the GoTrue version + which admin endpoint fetched the
// record. The original "Not linked" bug read ONLY `identities`, which the admin API
// (both listUsers AND getUserById) returns EMPTY on this project — so resolution
// silently failed for every customer. We therefore read defensively, first-hit-wins:
//   1. identities[] where provider==='discord'  → identity_data.provider_id|sub|<id>
//   2. user_metadata (raw_user_meta_data)        → flattened OAuth profile; for an
//      OAuth user the snowflake is mirrored onto provider_id/sub. The portal's ONLY
//      sign-in is Discord OAuth, so every platform customer carries this.
//   3. app_metadata                              → records provider/providers, used
//      only to confirm the account is Discord before trusting the ambiguous `sub`.
// `provider_id` is a Discord-OAuth artifact (email/password users never have it), so
// it's trusted unconditionally; the more ambiguous `sub` is gated behind a Discord
// provider check so a future second provider can't be mislabeled as a Discord id.

export type SupabaseAuthUserLike = {
    identities?: Array<{ provider?: string | null; id?: string | null; identity_data?: Record<string, unknown> | null } | null> | null;
    user_metadata?: Record<string, unknown> | null;
    app_metadata?: Record<string, unknown> | null;
};

const asStr = (v: unknown): string | null =>
    typeof v === 'string' && v ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

/** Pure extractor: pull a Discord identity out of a Supabase Auth user object,
 *  reading from identities[] → user_metadata → app_metadata. Returns null when the
 *  account has no resolvable Discord id. Exported for unit testing against the real
 *  (identities-empty) record shape. */
export function extractDiscordIdentity(user: SupabaseAuthUserLike | null | undefined): CustomerDiscordIdentity | null {
    if (!user) return null;

    const di = (user.identities || []).find((x) => x?.provider === 'discord') || null;
    const idData = (di?.identity_data || null) as Record<string, unknown> | null;
    const meta = (user.user_metadata || null) as Record<string, unknown> | null;
    const appMeta = (user.app_metadata || null) as Record<string, unknown> | null;

    const providers = Array.isArray(appMeta?.providers) ? (appMeta!.providers as unknown[]) : [];
    const usesDiscord = !!di || appMeta?.provider === 'discord' || providers.includes('discord');

    const discordId =
        asStr(idData?.provider_id) ?? asStr(idData?.sub) ?? asStr(di?.id)
        ?? asStr(meta?.provider_id)                       // provider_id ⇒ OAuth; portal is Discord-only
        ?? (usesDiscord ? asStr(meta?.sub) : null);
    if (!discordId) return null;

    const username =
        asStr(idData?.full_name) ?? asStr(idData?.name) ?? asStr(idData?.user_name) ?? asStr(idData?.global_name)
        ?? asStr(meta?.full_name) ?? asStr(meta?.name) ?? asStr(meta?.user_name) ?? asStr(meta?.global_name)
        ?? asStr(meta?.preferred_username);

    const avatarUrl =
        asStr(idData?.avatar_url) ?? asStr(idData?.picture)
        ?? asStr(meta?.avatar_url) ?? asStr(meta?.picture);

    return { discordId, username, avatarUrl };
}
