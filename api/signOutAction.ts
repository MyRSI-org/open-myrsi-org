// The one action a member's spent request allowance never refuses. Someone holding a member's stolen session can spend that
// member's allowance; the member must still be able to end every session of theirs, the stolen one included. Read by the global
// /api limiter (api/requestAllowance.ts) and the dispatcher's own per-member throttle (api/services.ts dispatchAsMember);
// nothing else passes either.
export const SIGN_OUT_ACTION = 'user:logout';
