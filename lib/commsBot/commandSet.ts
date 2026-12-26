/**
 * The whole command set: what Turn on hands Discord through `PUT .../guilds/{guild}/commands`, on the org's one guild and no other. Import-free.
 *
 * A command registered on a guild cannot be reached from a DM. Discord takes `contexts` and `integration_types` on global commands only, so a guild's set does not carry them.
 * `default_member_permissions` stays unset on purpose: no Discord role is authority here, and setting it would have Discord decide who sees a command before our gates are asked.
 * "Claim" and the emergency message's acknowledge are buttons on our replies, not names here.
 */

/** Raise it when this list changes: `comms_discord_links.commands_rev` says which revision Discord last took. */
export const BOT_COMMANDS_REV = 1;

const SLASH = 1;
const USER_OPTION = 6;
const TEXT_OPTION = 3;

export const BOT_COMMAND_SET = [
    {
        type: SLASH,
        name: 'onduty',
        description: 'Go on duty.',
        options: [{ type: TEXT_OPTION, name: 'role', description: 'What you are on duty as.', required: false, autocomplete: true }],
    },
    { type: SLASH, name: 'offduty', description: 'Go off duty.' },
    { type: SLASH, name: 'nets', description: 'The nets you can hear.' },
    { type: SLASH, name: 'dispatch', description: 'Requests nobody has claimed yet.' },
    {
        type: SLASH,
        name: 'move',
        description: 'Order a member onto a net.',
        options: [
            { type: USER_OPTION, name: 'member', description: 'Who to move.', required: true },
            { type: TEXT_OPTION, name: 'net', description: 'The net to move them to.', required: true, autocomplete: true },
            { type: TEXT_OPTION, name: 'reason', description: 'Why. They read it.', required: false, max_length: 140 },
        ],
    },
] as const;

export type BotCommandName = typeof BOT_COMMAND_SET[number]['name'];
