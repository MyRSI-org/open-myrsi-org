// =============================================================================
// =============================================================================
// One answer per poll (the board polls every 5 s): the rows the viewer may see and LiveKit's reading of
// them, never more.
//   - scope `all` for a comms manager (comms:manage through the ladder, radio:manage its alias; never
//     a Client — `comms:` is Client-denied above the gate anyway), else `hear`: the nets the viewer
//     could join (lib/db/commsHear.ts hearableNets, the floor in bulk). The action's gate is
//     request:dispatch.
//   - request and operation nets are rows only while LiveKit lists their room as live; when LiveKit
//     cannot be read they are not listed, and the standing and unit rows are listed with no count.
//   - `livekit` is radio:status's three answers, its rooms cut to the rows' rooms, so the board never
//     counts or names a room the viewer was not given as a row.
//   - `discord` is the Discord nets' answer (lib/db/commsDiscord.ts readBoardDiscord): the people in each bound channel the viewer
//     was given as a row, linked members by id and the rest as a count; unavailable with no count while the worker cannot see.
//   - `netsMeta` describes the org-config window for a manager; for a `hear` viewer it is null.
// Not exported through lib/db.ts: it reads LiveKit through lib/radio.ts, which reaches lib/secrets.ts and
// so the barrel (a static edge back would be a cycle). api/actions/comms.ts imports it directly.
// =============================================================================

import { hearableNets, type HearViewer } from './commsHear.js';
import { readLiveKitRooms } from '../radio.js';
import { noteCarrierState } from '../carrierConfig.js';
import { parseNetKey } from '../commsNets.js';
import { readBoardDiscord, type BoardDiscordNet } from './commsDiscord.js';
import type { BoardNet, CommsBoardRead, RadioStatusRead } from '../../types.js';

/** The board's Discord nets: a standing net Discord carries, keyed `net:<id>`. Only rows the viewer was given, so the hear rule cuts them as it cuts LiveKit's. */
function discordNetsOf(nets: readonly BoardNet[]): BoardDiscordNet[] {
    const out: BoardDiscordNet[] = [];
    for (const n of nets) {
        if (n.carrier !== 'discord_voice' || n.key === null) continue;
        const ref = parseNetKey(n.key);
        if (ref?.kind !== 'net') continue;
        out.push({ netKey: n.key, netId: ref.id, channelId: n.discordChannelId });
    }
    return out;
}

export async function getCommsBoard(organizationId: string, viewer: HearViewer): Promise<CommsBoardRead> {
    if (!organizationId) throw new Error('getCommsBoard: organizationId is required');
    if (!viewer) throw new Error('getCommsBoard: a viewer is required');

    const read = await readLiveKitRooms(organizationId);
    const liveRooms = read.configured && read.source === 'live' ? new Set(read.rooms.map(r => r.name)) : null;
    const heard = await hearableNets(organizationId, viewer, { for: 'board', liveRooms });

    let livekit: RadioStatusRead;
    if (!read.configured) {
        livekit = { configured: false };
    } else if (read.source === 'unavailable') {
        livekit = { configured: true, source: 'unavailable', checkedAt: read.checkedAt, reason: read.reason };
    } else {
        const rowRooms = new Set(heard.nets.flatMap(n => (n.room === null ? [] : [n.room])));
        const activeChannels = await read.occupancy(read.rooms.filter(r => rowRooms.has(r.name)));
        noteCarrierState('livekit', 'rooms', organizationId, 'live');
        livekit = { configured: true, source: 'live', asOf: read.asOf, activeChannels };
    }

    // Discord: live with who is in each bound channel, unavailable with no count, or nothing while the bot is off.
    const discord = await readBoardDiscord(organizationId, discordNetsOf(heard.nets), Date.now());

    const scope = heard.manager ? 'all' : 'hear';
    return { scope, nets: heard.nets, netsMeta: scope === 'all' ? heard.meta : null, livekit, discord };
}
