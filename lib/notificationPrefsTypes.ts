/**
 * Each has the generated row's keys exactly, its words narrowed to lib/notificationPrefs.ts
 * (tests/notificationSettingsSchemaParity holds both to lib/database.types.ts). All three tables are server only and every
 * read of them is scoped by organization_id and the member. Imports only the pure words.
 */
import type { DigestState, DigestStopReason } from './notificationPrefs.js';

/** notification_preferences: one row per member who changed anything. NULL in a switch is the default. */
export interface NotificationPreferencesRow {
    organization_id: string;
    user_id: number;
    push_work: boolean | null;
    push_about_me: boolean | null;
    push_ops_duty: boolean | null;
    push_org_business: boolean | null;
    push_trade: boolean | null;
    discord_work: boolean | null;
    discord_about_me: boolean | null;
    discord_ops_duty: boolean | null;
    discord_org_business: boolean | null;
    discord_trade: boolean | null;
    /** Minutes after local midnight; both NULL, or both set and different. */
    quiet_start: number | null;
    quiet_end: number | null;
    /** The bot's DM channel with the member, cached (a snowflake). */
    discord_dm_channel_id: string | null;
    discord_failed_at: string | null;
    updated_at: string;
}

/** notification_push_holds: a push held by quiet hours, by its bell row's id (no key onto notifications). */
export interface NotificationPushHoldRow {
    id: number;
    organization_id: string;
    user_id: number;
    notification_id: number;
    held_at: string;
}

/** notification_digest_subscriptions: one row per member who turned the digest on. The address is `enc:` ciphertext only. */
export interface NotificationDigestSubscriptionRow {
    organization_id: string;
    user_id: number;
    state: DigestState;
    stopped_reason: DigestStopReason | null;
    email_ciphertext: string | null;
    email_hmac: string | null;
    confirm_token_hash: string | null;
    confirm_expires_at: string | null;
    confirm_sent_at: string | null;
    confirm_sends: number;
    confirm_sends_since: string | null;
    unsubscribe_token_hash: string | null;
    mail_tag: string | null;
    claimed_at: string | null;
    last_sent_at: string | null;
    last_failed_at: string | null;
    created_at: string;
    updated_at: string;
}
