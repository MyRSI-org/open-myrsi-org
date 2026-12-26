// The words on the ALERTS step, in a `.ts` sibling so AlertsStep.tsx stays a pure
// component file (react-refresh/only-export-components).
//
// The route rows themselves carry NO copy of their own: name, description, the honest
// empty-route sentence and the EAM caveat all come from `lib/alertRoutes.ts`. What lives
// here is the step's frame — the bot strip, the eyebrow, the lede, the option words, the
// foot — and the three connection states the strip can be in.
//
// The NOT-CONFIGURED sentinel is NOT here: the step keys that state on the server's own
// sentence, `DISCORD_BOT_NOT_CONFIGURED_MESSAGE` from `lib/discordConfigKeys.ts`, which
// `lib/discord.ts` answers with. One const, two programs — a client copy of the literal
// drifted green once, and the wizard would then have shown LIST UNAVAILABLE (snowflake
// inputs + Try again) for a bot that was simply never connected.

import { placeOf } from '../../../../lib/adminConsole/pages';

/** Where alert routing lives once setup is done: the console's Discord page, in the words the console renders. */
const DISCORD_PLACE = placeOf('connections.discord');

export const ALERTS_COPY = {
    title: 'Where should alerts land?',
    lede: 'Point each kind of message at a channel in your server. Leave any of them empty and that alert simply won’t post. It still reaches the people who can act on it inside the app, and you can wire it up later.',

    // The bot strip — three states.
    connected: 'CONNECTED',
    /** The strip's title when the guild's name did not come back with the list. */
    unnamedGuild: 'Your Discord server',
    /** The strip's wait: the label of its skeleton. */
    reading: 'Reading your server',
    notConfiguredTitle: 'The bot isn’t connected yet.',
    notConfiguredBody: `Add its token and your server’s ID later, in ${DISCORD_PLACE}.`,
    unavailableTitle: 'The channel list didn’t come back.',
    unavailableBody: `You can still paste a channel ID into each row, or leave them and wire alerts up later in ${DISCORD_PLACE}.`,
    retry: 'Try again',

    // The rows.
    notSet: 'Not set',
    notSetWord: 'NOT SET',
    unknownChannel: 'The bot can’t see this channel',
    inAppOnly: 'in-app only',
    channelIdPlaceholder: 'Channel ID',

    // Under the rows.
    foot: 'The bot posts directly. No webhooks. If a channel is missing from the list, the bot can’t see it: check its permissions in Discord and reopen this step.',
    /** Every step says where it is changeable later — and names the two Discord settings this step does not carry. */
    later: `Everything here is changeable later in ${DISCORD_PLACE}, along with the ping roles; a service type’s own channel is set in ${placeOf('platform.servicetypes')}.`,

    // The footer.
    back: 'Back',
    save: 'Save and continue',
    saveFailed: 'The alert routes did not save.',

    // The viewer holds the wizard's permission but not Discord's.
    noPermissionTitle: 'Routing alerts needs the Discord permission.',
    noPermissionBody: `An admin who holds it does this in ${DISCORD_PLACE}. Nothing here is lost by continuing.`,
    continueWord: 'Continue',
} as const;

/** `BOT IN “JIM'S RESCUE” · 6 CHANNELS VISIBLE` — the canvas's mono line under the guild name. */
export const botInLine = (guildName: string | null, channelsVisible: number): string =>
    `BOT IN “${guildName ?? '…'}” · ${channelsVisible} ${channelsVisible === 1 ? 'CHANNEL' : 'CHANNELS'} VISIBLE`;

/** `→ inherits #dispatch` — the craft row's word when it is empty and the request channel is set. */
export const inheritsLine = (channelName: string | null): string =>
    channelName ? `→ inherits #${channelName}` : '→ inherits the request channel';

/** `unknown · 123456789012345678` — the option drawn for a stored id the bot cannot see. */
export const unknownOption = (id: string): string => `unknown · ${id}`;

/** The accessible name of a row's picker (Select or the ID fallback): `New service request channel`. */
export const channelControlName = (routeName: string): string => `${routeName} channel`;
