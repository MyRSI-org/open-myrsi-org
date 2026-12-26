/**
 * The Discord sync's hold on a member whose permission set or rank was just changed on the platform.
 *
 * A set change pushes the old set's mapped Discord role off and the new set's on through the guild's role queue
 * (`pushDiscordRolesForUser`, lib/discord.ts: one change every 1.1 s a guild), so after a bulk move the old role can sit on a
 * member for minutes. The sync (`syncUserRoles`) reads Discord's roles back and raises a member onto a higher mapped set; in
 * that window it would put them back on the set they were moved off, and it writes the rank from the first mapped role it
 * reads. While a member is held, the sync leaves their set and their rank alone.
 *
 * Held from the push's start (before its first await, so a sync that answers after the move's write sees it); released once
 * every call of the push answered OK. A push Discord refused, or one that could not read what to send, keeps the member held
 * for this process's life: Discord may still hold the old role, and only a set change on the platform moves them on. The holds
 * live in this process: a restart drops them. Imports nothing.
 */

/** Pushes still running, a member at a time. */
const inFlight = new Map<string, number>();
/** Members whose push Discord refused, oldest first. */
const refused = new Set<string>();
/** A bound on the refused holds kept; past it the oldest goes. */
export const ROLE_SYNC_REFUSED_HOLDS_MAX = 10_000;

const keyOf = (organizationId: string, userId: number): string => `${organizationId}:${userId}`;

/** A set change's push is starting for this member. */
export function holdRoleSync(organizationId: string, userId: number): void {
    const key = keyOf(organizationId, userId);
    inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
}

/** A set change's push for this member has finished; `ok` only when every call of it answered OK. */
export function releaseRoleSync(organizationId: string, userId: number, ok: boolean): void {
    const key = keyOf(organizationId, userId);
    const left = (inFlight.get(key) ?? 1) - 1;
    if (left > 0) inFlight.set(key, left);
    else inFlight.delete(key);
    if (ok) return;
    refused.delete(key);
    refused.add(key);
    if (refused.size > ROLE_SYNC_REFUSED_HOLDS_MAX) {
        const oldest = refused.values().next().value;
        if (oldest !== undefined) refused.delete(oldest);
    }
}

/** True while the sync must leave this member's set alone. */
export function roleSyncHeld(organizationId: string, userId: number): boolean {
    const key = keyOf(organizationId, userId);
    return inFlight.has(key) || refused.has(key);
}
