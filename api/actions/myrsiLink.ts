// The connection to myrsi.org. The Admin role is asked for again inside: the permission alone does not open it.
import { connectMyrsi, disconnectMyrsi, myrsiLink, sendMyrsi, switchMyrsi } from '../../lib/myrsiLink/index.js';

interface Payload { userId: number; code?: unknown; which?: unknown; on?: unknown }
export const myrsiLinkActions = {
    'admin:myrsi_link': ({ userId }: Payload) => myrsiLink(userId),
    'admin:connect_myrsi': ({ userId, code }: Payload) => connectMyrsi(userId, code),
    'admin:switch_myrsi': ({ userId, which, on }: Payload) => switchMyrsi(userId, which, on),
    'admin:send_myrsi': ({ userId }: Payload) => sendMyrsi(userId),
    'admin:disconnect_myrsi': ({ userId }: Payload) => disconnectMyrsi(userId),
};
export const MYRSI_LINK_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(myrsiLinkActions));
