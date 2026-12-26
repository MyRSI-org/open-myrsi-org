// =============================================================================
// The link states the stale mark moves
// =============================================================================
// Import-free. `markGatewayStale` (lib/db/commsDiscord.ts) moves a link to `unavailable` only from these states, and the supervisor's
// stale sweep (supervisor.ts) sends that UPDATE only for a link the fresh list shows in one of them: any other state is one the
// UPDATE leaves as it is, so sending it would change nothing. tests/discordGatewayStaleOnce.test.ts holds the two together.

/** The states markGatewayStale's UPDATE moves to `unavailable`; a fault (token_rejected, url_lost) and `unavailable` itself stay. */
export const STALE_MARKED_STATES = ['connecting', 'live'] as const;

/** Whether markGatewayStale's UPDATE would move a link listed in this state. */
export function staleMarkMoves(state: string): boolean {
    return (STALE_MARKED_STATES as readonly string[]).includes(state);
}
