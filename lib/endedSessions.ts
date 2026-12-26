// When each member's sessions were last ended, as this process has heard it: what the request allowance asks of a session beyond
// its signature, with no read (api/requestAllowance.ts).
//
// It decides whose count a request spends and nothing else. No door asks it: each reads the member's own row and judges that
// (lib/live/admit.ts sessionRevocation), so a mark missing here opens nothing, and one held here refuses nobody.
//
// Heard where the fact already passes: the three writers of `users.tokens_valid_from` (revokeUserSessions, deleteUser and the
// platform ban, lib/db/platformBans.ts), every read of a session's member (sessionMember), and once at the server's start
// (learnEndedSessions, lib/db/users.ts). This module imports nothing.

/** A mark is kept as long as a session lives (lib/auth.ts): none issued before an older one can still verify. */
export const SESSIONS_ENDED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** The most marks held, one a member; past it the one heard longest ago goes. */
export const SESSIONS_ENDED_MAX = 20_000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

const endedBefore = new Map<number, string>();
/**
 * Members whose mark came from a session read that found no row (sessionMember's `gone`), not from their row or a writer of the
 * cut-off. A live member the read cannot see for a moment (no role: the read joins it) is not gone, so the mark is undone when
 * their row reads again (noteMemberRead). Bounded by the marks: a mark that goes takes its entry with it.
 */
const heardUnread = new Set<number>();
let prunedAt = 0;

function prune(now: number): void {
    if (now - prunedAt < PRUNE_EVERY_MS) return;
    prunedAt = now;
    for (const [id, iso] of endedBefore) if (now - Date.parse(iso) > SESSIONS_ENDED_KEPT_MS) endedBefore.delete(id);
}

/** Every session of this member issued before `before` has ended. Nothing to say (null, or not a time) is ignored; a mark only moves forward. */
export function noteSessionsEnded(userId: number, before: string | null | undefined): void {
    const at = before ? Date.parse(before) : Number.NaN;
    const now = Date.now();
    if (!Number.isFinite(at) || now - at > SESSIONS_ENDED_KEPT_MS) return;
    const held = endedBefore.get(userId);
    if (held !== undefined && Date.parse(held) >= at) return;
    prune(now);
    endedBefore.delete(userId);
    endedBefore.set(userId, new Date(at).toISOString());
    // Heard from its row or a writer now, not only from a read that found none.
    heardUnread.delete(userId);
    if (endedBefore.size > SESSIONS_ENDED_MAX) {
        const oldest = endedBefore.keys().next();
        if (!oldest.done) endedBefore.delete(oldest.value);
    }
}

/** A session read found no row for this member: every session of theirs issued before now is heard as ended, until their row reads again. */
export function noteMemberUnread(userId: number): void {
    noteSessionsEnded(userId, new Date().toISOString());
    if (endedBefore.has(userId)) heardUnread.add(userId);
    if (heardUnread.size > endedBefore.size) for (const id of heardUnread) if (!endedBefore.has(id)) heardUnread.delete(id);
}

/** A session read found this member's row: its own cut-off is the mark, and a mark heard only from an unread row is undone. */
export function noteMemberRead(userId: number, tokensValidFrom: string | null | undefined): void {
    if (heardUnread.delete(userId)) endedBefore.delete(userId);
    noteSessionsEnded(userId, tokensValidFrom);
}

/** The mark held for this member, as evaluateSessionRevocation takes it; null when none has been heard. */
export function sessionsEndedBefore(userId: number): string | null {
    return endedBefore.get(userId) ?? null;
}

/** How many marks are held. */
export const sessionsEndedCount = (): number => endedBefore.size;
