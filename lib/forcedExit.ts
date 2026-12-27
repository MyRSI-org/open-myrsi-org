/**
 * The app itself is taking this page away: a ban or a suspension, a session that ended, a forced sign-out. A question that
 * would let the person stay ("Leave site?") is not asked then. Sign out is the person's own act, so it still asks.
 */
let forced = false;

/** Said straight before the page is left. */
export const leaveByForce = (): void => { forced = true; };
export const leavingByForce = (): boolean => forced;
