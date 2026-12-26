// The roster's ceiling and the early warning before it, import-free so the server reader that
// counts rosters (lib/db/platform.ts readRosterCapHealth) and the roster reader itself
// (lib/db/users.ts readRosterWindow) share one number without importing each other.

/** Every roster read (members and Clients alike, every non-deleted user) stops here. Why 10,000: lib/db/users.ts. */
export const ROSTER_CAP = 10_000;

/**
 * The operator's health strip names an org whose live roster passes this many users, so
 * "unlimited" on the pricing page stays true in practice: the operator hears of it well before the
 * roster is cut at ROSTER_CAP.
 */
export const ROSTER_ALERT_AT = 7_500;
