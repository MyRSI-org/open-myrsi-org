// The sign-in door's words when Discord turns down the org's own Discord app (auth:discord_callback). They are plain words, so
// the dispatcher's opacity check (lib/errors.ts isOpaqueServerError) forwards them; a lead such as `DISCORD_OAUTH_...: ` is held
// back as our own identifier. The door (contexts/SessionContext.tsx) knows them by these constants. Import-free: the browser
// program reads this file.

/** Discord refused the org's client id or secret. */
export const DISCORD_SIGN_IN_CREDENTIALS_WORDS = "Discord rejected this organisation's sign-in credentials. Reset the Client Secret in the Discord Developer Portal (OAuth2 → General Information → Reset Secret), then save the new one in the Admin console, under Connections › Discord, or in the server's settings if it is set there.";

/** The first sentence of the redirect refusal; the rest names the address to add. */
export const DISCORD_SIGN_IN_REDIRECT_LEAD = 'Discord rejected the sign-in address.';

/** Discord refused the redirect address: the words name the exact address the org admin must add. */
export function discordSignInRedirectWords(redirectUri: string): string {
    return `${DISCORD_SIGN_IN_REDIRECT_LEAD} Ask the org admin to add exactly "${redirectUri}" as a Redirect in the Discord Developer Portal (OAuth2 → Redirects), with no trailing slash and no path.`;
}

/** Are these the words of a sign-in the org's Discord app refused (shown on the door as they are)? */
export function isDiscordSignInSetupWords(raw: string): boolean {
    return raw === DISCORD_SIGN_IN_CREDENTIALS_WORDS || raw.startsWith(`${DISCORD_SIGN_IN_REDIRECT_LEAD} `);
}
