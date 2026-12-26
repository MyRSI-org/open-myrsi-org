/**
 * The Discord bot's fixed words. Import-free, so either program can hold it, and scanned by noEmDashOnScreen like any screen. A reply's
 * other words are the app's own, through `plainForDiscord`.
 */

/** The one sentence: an unlinked caller, a departed or banned one, a Client and a suspended org read byte-equal words, and nothing else. */
export const BOT_REFUSAL = "You can't use that here.";

/** The route's answer in a close, from the settings read alone. */
export const BOT_CLOSED = 'MyRSI is closed for maintenance.';

/** An opaque failure: never an upstream's or the database's words. */
export const BOT_SOMETHING_WRONG = 'Something went wrong. Try the app.';

/** A member past the bot's own limit (botCommandLimiter, or the dispatcher's bucket on a command that runs no action). */
export const BOT_TOO_FAST = 'Too many commands. Try again in a minute.';

/** /nets or /dispatch whose read failed: never a zero, never an empty list. */
export const BOT_NETS_UNREAD = "Couldn't read your nets. Try the app.";
export const BOT_QUEUE_UNREAD = "Couldn't read the queue. Try the app.";

/** A row whose client the app's caution rail asks a reason for. The bot takes no reason, so the claim happens in the app. */
export const BOT_NEEDS_REASON = 'This one needs a reason. Open it in MyRSI.';

// Turn on, off and Check again.
export const BOT_FOREIGN_APP = 'This Discord application answers somewhere else. Give this org a bot of its own.';
export const BOT_NO_BOT = 'This org has no bot yet. An admin connects one in the Admin console, under Connections.';
export const BOT_TOKEN_REFUSED = 'Discord refused the bot token. An admin replaces it in the Admin console, under Connections.';
export const BOT_BAD_GUILD = 'The Discord server id in the Admin console, under Connections is not a server id. An admin corrects it there.';
export const BOT_DISCORD_SILENT = "Discord didn't answer. Try again in a moment.";
/** The commands refused, each naming the button the panel draws next: a row that stays on offers Check again, a row that is off (a first Turn on, a move) offers Turn on. */
export const BOT_COMMANDS_REFUSED = "Discord wouldn't take the commands. Re-invite the bot, then check again.";
export const BOT_COMMANDS_REFUSED_OFF = "Discord wouldn't take the commands. Re-invite the bot, then turn it on.";
export const BOT_NO_ADDRESS = "This server has no public address for Discord to call, so the bot can't be turned on here.";
export const BOT_OFF_FIRST = 'Turn the bot on first.';
/** The emergency message's ✅ Acknowledge button, answered privately. */
export const BOT_EAM_ACKED = 'Acknowledged.';

/**
 * Discord link lost, to the holders of admin:config:discord: one generic title, and a body by the reason. No count, no name, no Discord id; the
 * link opens Connections.
 */
export const LINK_LOST_TITLE = 'Discord link lost';
export const LINK_LOST_BODY = {
    down: "MyRSI hasn't heard from your Discord server for 15 minutes. Commands still answer. Open Connections to check the bot.",
    token_rejected: 'Discord refused the bot token, so MyRSI stopped listening. An admin replaces it in the Admin console, under Connections, then turns the bot on again.',
    url_lost: 'Discord no longer sends commands to MyRSI. Open Connections and check again.',
} as const;

/**
 * Words that may hold a member's text, made plain for Discord: its markdown is escaped so a name or a reason cannot restyle a card or
 * hide a line. The emergency card's rule (lib/db/eam.ts) and the bot's are this one function. Mentions are stopped separately, by
 * `allowed_mentions` on every reply; `<` is escaped too, so a typed `<@id>`, `<@&id>` or `<#id>` reads as the text typed, never a
 * rendered pill naming a member, a role or a channel.
 */
export const plainForDiscord = (s: string): string => s.replace(/([\\`*_~|<>[\]])/g, '\\$1');

/** A bound Discord text channel's topic, written on bind and on rename. Names the net, nothing else (the guild includes Clients). */
export function bindingTopicText(netName: string): string {
    return `This channel is the MyRSI net ${plainForDiscord(netName.slice(0, 100))}.`;
}

/** The note in a bound voice channel's chat (risk 8: the channel says it is watched). Names the net, nothing else. */
export function bindingNoteText(netName: string): string {
    return `This channel is the MyRSI net ${plainForDiscord(netName.slice(0, 100))}. While the MyRSI bot is on, dispatchers see who is in it. MyRSI never hears or records it.`;
}
