// OAuth state/CSRF verification for the Discord login flow.
//
// Before redirecting to Discord, the SPA asks the server for a nonce (see
// SessionContext `login` → apiService.beginOAuth), stores it in sessionStorage,
// and embeds it as the LAST ':'-delimited segment of the `state` param:
//   - login:               `login:<nonce>`
// That is the ONE grammar. The `admin_setup:<claimKey>:<nonce>` shape that once
// carried a portal claim key through Discord is gone: the claim is an in-app
// step (auth:claim_org) and the founding admin signs in like anybody else. The
// check below reads the trailing segment only, so it is grammar-agnostic by
// construction — the test pins the login shape. On the callback we re-check
// that the returned state's trailing nonce matches the one we stored.
//
// FAIL-CLOSED contract: a legitimate callback ALWAYS carries a nonce, so a
// missing state, a missing stored nonce, an empty trailing nonce, or a mismatch
// are ALL treated as a forged / replayed callback (login CSRF) and rejected.
// The previous inline check only validated `if (state)` — an attacker could omit
// the `state` param entirely to skip CSRF validation and have a victim's browser
// complete an attacker-supplied `code` (login CSRF). This guard removes that gap.
//
// Pure + side-effect free so it is unit-testable independently of the React
// effect and the browser (sessionStorage / window.location) that drive it.
export function verifyOAuthState(
    rawState: string | null | undefined,
    storedNonce: string | null | undefined,
): boolean {
    if (!rawState || !storedNonce) return false;
    const receivedNonce = rawState.split(':').pop() ?? '';
    if (!receivedNonce) return false;
    return receivedNonce === storedNonce;
}
