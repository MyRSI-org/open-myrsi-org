// The member id a numeric LiveKit identity names. Imports nothing, so the removals (lib/commsCut.ts), the operation nets' identity
// reader (lib/db/opGuests.ts) and the EAM nets read (lib/db/eam.ts) share one bound without an import cycle among them.

/** users.id is a Postgres integer: no member id is larger. */
export const MEMBER_ID_MAX = 2_147_483_647;

/**
 * The member id a numeric LiveKit identity names, or null. MyRSI mints a member under their own id, never a number past users.id's
 * range, so one past it (another tool's participant on a shared project, a phone bridge's caller number) names nobody and is never
 * sent to a read, where Postgres refuses it (22003) and the whole room's check with it.
 */
export function memberIdOfIdentity(identity: string): number | null {
    if (!/^[1-9][0-9]{0,9}$/.test(identity)) return null;
    const id = Number(identity);
    return id <= MEMBER_ID_MAX ? id : null;
}
