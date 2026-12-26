// One Discord id per org: users_org_discord_live_unique holds one live member row per identity per org, a departed member's row
// included and a deleted one not. What the server answers when the database refuses a second row, and what a lookup that must
// meet one row throws when it meets two. Neither ever carries the Discord id.

/** The unique indexes that hold the rule: 065's, and v15's root-file twin where it was applied. */
export const DISCORD_ID_ONCE_INDEXES = ['users_org_discord_live_unique', 'users_active_discord_org_unique'] as const;

/** A write refused because the identity already has a live row in the org: the code and the index's name only (the error's detail
 *  quotes the Discord id, so it is never read, logged or answered). */
export function isDiscordIdTaken(error: unknown): boolean {
    const e = error as { code?: unknown; message?: unknown } | null;
    if (!e || e.code !== '23505' || typeof e.message !== 'string') return false;
    const message = e.message;
    return DISCORD_ID_ONCE_INDEXES.some((name) => message.includes(`"${name}"`));
}

/** Thrown where a lookup that must meet one live row met two: 065's index makes it impossible, and nothing ever picks one of two. */
export class DiscordIdHeldTwice extends Error {
    constructor() {
        super('Two members of this organisation hold one Discord id.');
        this.name = 'DiscordIdHeldTwice';
    }
}
