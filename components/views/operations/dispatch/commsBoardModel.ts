/**
 * The Dispatch comms board's pure half. No React, no fetch: CommsBoard.tsx renders it, DispatchCenterView.tsx
 * drives the moves through it, tests pin it.
 *
 *   - the groups: LiveKit, Discord (while the org's bot is on, the worker says who is in each bound channel) and written down (MyRSI
 *     can't see inside them); Star Comms is its own panel. One freshness / provenance line per group, never one per row.
 *   - a row's words: the net's name, its second line, its carrier by product name.
 *   - who is on it, from LiveKit's reading only: LiveKit's count, the roster's people, the listening mark, the
 *     request's client tagged. "Nobody on it" is a LIVE zero's alone; anything else without a reading is a dash.
 *   - the move: which rows take one, who the viewer may move, and the four sentences an order's answer is told in.
 *   - Open and Copy for a net MyRSI does not carry.
 *
 * Everything a net IS comes from lib/commsNets.ts and lib/commsVoice.ts and is never re-derived here.
 */
import type {
    ActiveRoom, BoardNet, CommsMoveOutcome, CommsMoveResult, CommsProvider, DiscordBoardNet, DiscordVoiceRead, OrganizationalUnit, User, VoiceNetFacts,
} from '../../../../types';
import { CARRIER_WORDS, requestNetName, roomForDiscord } from '../../../../lib/commsNets';
import { COMMS_VOICE_LIMITS } from '../../../../lib/commsVoice';
import { buildJoinLink } from '../../../../lib/commsPlanLinks';
import { ANSWER_UNREADABLE_CODE, memberIdOf, refusalOf } from '../../tools/commsNetsModel';

// ── Groups and rows ──────────────────────────────────────────────────────────────────────────────

/**
 * LiveKit carries it and MyRSI reads who is on it; Discord carries it and, while the bot is on, the worker says who is in it; anything
 * else is written down (Star Comms has its own panel). A Discord net with the bot off is written down: MyRSI does not watch the channel.
 */
export type BoardGroup = 'livekit' | 'discord' | 'written';

export const groupOf = (net: Pick<BoardNet, 'carrier'>, discordWatched = false): BoardGroup =>
    net.carrier === 'livekit' ? 'livekit' : net.carrier === 'discord_voice' && discordWatched ? 'discord' : 'written';

/** The LiveKit group's order: the standing nets, then the requests in flight, the units, the operations. */
const SCOPE_ORDER: Readonly<Record<BoardNet['scope'], number>> = { standing: 0, request: 1, unit: 2, operation: 3 };

/**
 * What a Discord row may say: a reading's members (the roster's, drawn as chips), the linked members this roster does not carry, and a
 * count of the people who are not linked (never a name or a Discord id); or unavailable, with no count and no people. A reading is live or
 * as of its time on this tab's clock, as LiveKit's is: a zero and "Nobody on it" only while live. `userIds` are the linked members by
 * member id, for the unit cards' comms chip.
 */
export type DiscordOccupancy =
    | { kind: 'reading'; live: boolean; count: number; people: User[]; userIds: readonly number[]; unseenMembers: number; notLinked: number }
    | { kind: 'unavailable' };

/** A row's identity: its room for a LiveKit net, its editor key for a written one. */
export const rowKeyOf = (net: BoardNet): string => net.room ?? net.key ?? `${net.scope}:${net.name}`;

/** One person on a LiveKit net, as the board draws them. */
export interface BoardPerson {
    /** LiveKit's identity (a member id, as minted). */
    identity: string;
    /** The roster's member, when the identity is one; else the person is drawn by LiveKit's name. */
    user: User | null;
    /** LiveKit's name for somebody the roster does not carry ("Unnamed" when it has none). */
    name: string;
    /** Their token says they are only listening. */
    listening: boolean;
    /** The request's client, on their own request's net. */
    client: boolean;
}

/** What a LiveKit row may say about who is on it. */
export type RowOccupancy =
    /** No reading (loading, unavailable, LiveKit not set up): a dash, never a zero, never a name. */
    | { kind: 'unknown' }
    /** A reading, live or as of its time. `count` is LiveKit's, not the people drawn. */
    | { kind: 'reading'; live: boolean; count: number; people: BoardPerson[]; namesComplete: boolean };

export interface BoardRow {
    key: string;
    net: BoardNet;
    group: BoardGroup;
    /** The second line: "Standing · {purpose}", "Unit net · was SQD-2ND", "Request SR-… · client and crew"… */
    subline: string;
    /** The carrier's product name, never "we do". */
    carrierWord: string;
    /** LiveKit rows only; a written-down net claims nothing about who is on it. */
    occupancy: RowOccupancy | null;
    /** Discord rows only (the bot on). */
    discord: DiscordOccupancy | null;
    /** A move may land here: a LiveKit net that is not an operation's. */
    takesMoves: boolean;
    /** Written down: what Copy puts on the clipboard (frequency · callsign · address), or null. */
    copyText: string | null;
    /** Written down: the join link Open follows, or null when there is none to build. */
    openHref: string | null;
}

/** A participant LiveKit gave no name for (an agent, a recorder): drawn, so the people add up to the count. */
export const UNNAMED_PARTICIPANT = 'Unnamed';

/** The second line of a row. */
export function sublineOf(net: BoardNet): string {
    switch (net.scope) {
        case 'standing': {
            if (net.carrier !== 'livekit') {
                const where = whereOf(net);
                if (where !== null) return where;
            }
            return net.purpose ? `Standing · ${net.purpose}` : 'Standing';
        }
        case 'unit':
            return net.legacyName ? `Unit net · was ${net.legacyName}` : 'Unit net';
        case 'request': {
            const label = net.requestId !== undefined ? requestNetName(net.requestId) : 'Request';
            // The name already says which request when the net has no name of its own.
            return net.name === label ? 'Request · client and crew' : `${label} · client and crew`;
        }
        case 'operation':
            return 'Operation · Active';
    }
}

/** A written-down net's coordinates as one line: "freq 122.8 · callsign DUSTOFF · ts.example.org:9987", or null. */
function whereOf(net: Pick<VoiceNetFacts, 'frequency' | 'callsign' | 'address' | 'port' | 'url'>): string | null {
    const parts: string[] = [];
    if (net.frequency) parts.push(`freq ${net.frequency}`);
    if (net.callsign) parts.push(`callsign ${net.callsign}`);
    if (net.address) parts.push(net.port ? `${net.address}:${net.port}` : net.address);
    if (net.url) parts.push(net.url);
    return parts.length > 0 ? parts.join(' · ') : null;
}

/** What Copy puts on the clipboard for a net MyRSI does not carry: its frequency, callsign and address. */
export const copyTextOf = (net: Pick<VoiceNetFacts, 'frequency' | 'callsign' | 'address' | 'port' | 'url'>): string | null => whereOf(net);

/** A Discord row's "N not linked": a count, never a name. */
export const notLinkedWords = (n: number): string => `${n} not linked`;

/** The Discord group's line when the worker cannot see: no count, no names, the time MyRSI checked. */
export function discordUnavailableSentence(reason: 'lost' | 'unread', checkedAt: string): string {
    return reason === 'lost'
        ? `We've lost our connection to Discord. Checked ${checkedAt}.`
        : `MyRSI couldn't check Discord just now. Checked ${checkedAt}.`;
}

/** The comms-plan providers a written net's carrier opens through (lib/commsPlanLinks.ts); others have no link. */
const LINKED_CARRIERS: ReadonlySet<string> = new Set<CommsProvider>(['teamspeak', 'mumble', 'external']);

/**
 * The join link Open follows for a written-down net, or null. A Discord net has none on the board: its link needs
 * the server's guild, which the board is not given.
 */
export function openHrefOf(net: VoiceNetFacts): string | null {
    if (!LINKED_CARRIERS.has(net.carrier)) return null;
    const link = buildJoinLink({
        provider: net.carrier as CommsProvider,
        address: net.address ?? undefined,
        port: net.port ?? undefined,
        url: net.url ?? undefined,
    }, null);
    return link.primary ?? null;
}

/** The people on a room, from a reading: the roster's members where the identity is one, LiveKit's name otherwise. */
export function peopleOf(room: ActiveRoom, usersById: ReadonlyMap<string, User>, clientUserId: number | undefined): BoardPerson[] {
    const listening = new Set(room.listening ?? []);
    return room.participants.map((identity, i) => ({
        identity,
        user: usersById.get(identity) ?? null,
        name: room.participantNames[i] || UNNAMED_PARTICIPANT,
        listening: listening.has(identity),
        client: clientUserId !== undefined && identity === String(clientUserId),
    }));
}

/**
 * The board's rows, in their three groups. `reading` is LiveKit's reading (live or as of its time) or null when there is
 * none; a room the reading does not list is a real zero (LiveKit lists a room while somebody is in it). `discordAnswer` is
 * the board's Discord answer and whether this tab still holds it live (`boardDiscordView`'s freshness): off keeps a Discord
 * net written down; unavailable draws its rows with no count; as of its time draws no zero.
 */
export function boardRows(
    nets: readonly BoardNet[],
    reading: { live: boolean; activeChannels: readonly ActiveRoom[] } | null,
    usersById: ReadonlyMap<string, User>,
    discordAnswer: { read: DiscordVoiceRead; live: boolean } = { read: { configured: false }, live: false },
): { livekit: BoardRow[]; discord: BoardRow[]; written: BoardRow[] } {
    const discordRead = discordAnswer.read;
    const rooms = new Map((reading?.activeChannels ?? []).map((r) => [r.roomName, r]));
    const watched = discordRead.configured === true;
    const ways = new Map<string, string | null>(discordRead.configured === true ? discordRead.nets.map((n) => [n.netKey as string, n.joinHref]) : []);
    const seen = new Map<string, DiscordBoardNet>(discordRead.configured === true && discordRead.source === 'live' ? discordRead.nets.map((n) => [n.netKey as string, n]) : []);
    const livekit: BoardRow[] = [];
    const discord: BoardRow[] = [];
    const written: BoardRow[] = [];
    nets.forEach((net) => {
        const group = groupOf(net, watched);
        const base = { key: rowKeyOf(net), net, group, subline: sublineOf(net), carrierWord: CARRIER_WORDS[net.carrier], discord: null };
        if (group === 'written') {
            written.push({ ...base, occupancy: null, takesMoves: false, copyText: copyTextOf(net), openHref: openHrefOf(net) });
            return;
        }
        if (group === 'discord') {
            const answer = net.key === null ? undefined : seen.get(net.key);
            let occupancy: DiscordOccupancy = { kind: 'unavailable' };
            if (answer) {
                const people = answer.userIds.flatMap((id) => { const u = usersById.get(String(id)); return u ? [u] : []; });
                occupancy = {
                    kind: 'reading', live: discordAnswer.live, count: answer.userIds.length + answer.notLinked, people, userIds: answer.userIds,
                    unseenMembers: answer.userIds.length - people.length, notLinked: answer.notLinked,
                };
            }
            // A move lands on a standing Discord voice net bound to a channel, and only while the worker is seen (a live answer);
            // the order is addressed to `discord-voice-<channel>`. Anything else takes none, hidden, never greyed.
            const moveRoom = answer !== undefined ? discordMoveRoomOf(net) : null;
            discord.push({
                ...base, net: moveRoom === null ? net : { ...net, room: moveRoom }, discord: occupancy, occupancy: null,
                takesMoves: moveRoom !== null, copyText: null, openHref: net.key === null ? null : ways.get(net.key) ?? null,
            });
            return;
        }
        let occupancy: RowOccupancy = { kind: 'unknown' };
        if (reading !== null && net.room !== null) {
            const room = rooms.get(net.room);
            // A room whose list was not read and whose count is 0 is one LiveKit gave no count for: a dash, never "nobody".
            occupancy = room && !room.participantsComplete && room.participantCount === 0
                ? { kind: 'unknown' }
                : room
                ? { kind: 'reading', live: reading.live, count: room.participantCount, people: peopleOf(room, usersById, net.clientUserId), namesComplete: room.participantsComplete }
                : { kind: 'reading', live: reading.live, count: 0, people: [], namesComplete: true };
        }
        livekit.push({ ...base, occupancy, takesMoves: net.room !== null && net.scope !== 'operation', copyText: null, openHref: null });
    });
    // A stable sort: inside a scope the server's order stands (sort order, newest request first).
    livekit.sort((a, b) => SCOPE_ORDER[a.net.scope] - SCOPE_ORDER[b.net.scope]);
    return { livekit, discord, written };
}

/** The count a row prints, LiveKit's or Discord's: the figure from a reading; a zero only from a LIVE one; else null (a dash). */
export function rowCount(occupancy: RowOccupancy | DiscordOccupancy | null): number | null {
    if (occupancy === null || occupancy.kind !== 'reading') return null;
    if (occupancy.count === 0 && !occupancy.live) return null;
    return occupancy.count;
}

/** People in Discord voice across the group's rows, from a reading; null without one. */
export function discordPeopleCount(rows: readonly BoardRow[]): number | null {
    let total = 0;
    for (const r of rows) {
        if (r.discord?.kind !== 'reading') return null;
        total += r.discord.count;
    }
    return total;
}

/** "Nobody on it" is a live zero's alone, on either carrier (never from an as-of reading or from no reading). */
export const isLiveEmpty = (occupancy: RowOccupancy | DiscordOccupancy | null): boolean =>
    occupancy !== null && occupancy.kind === 'reading' && occupancy.live && occupancy.count === 0;

/** Rows with anybody on them, from a reading: the LiveKit group header's "{n} busy". */
export const busyNets = (rows: readonly BoardRow[]): number =>
    rows.filter((r) => r.occupancy?.kind === 'reading' && r.occupancy.count > 0).length;

/**
 * Where each member is, from a LIVE reading: identity → the rooms they are in, the one they talk on first (a
 * listener's mark says the others are only heard). The unit cards' comms chip and "already on this net" read it.
 */
export function presenceOf(activeChannels: readonly ActiveRoom[]): Map<string, string[]> {
    const where = new Map<string, { talk: string[]; listen: string[] }>();
    for (const room of activeChannels) {
        const listening = new Set(room.listening ?? []);
        for (const identity of new Set(room.participants)) {
            const at = where.get(identity) ?? { talk: [], listen: [] };
            (listening.has(identity) ? at.listen : at.talk).push(room.roomName);
            where.set(identity, at);
        }
    }
    return new Map([...where].map(([identity, at]) => [identity, [...at.talk, ...at.listen]]));
}

/**
 * May this LIVE reading say somebody is on none of its nets ("Not on these nets")? Not while a room's list went unread:
 * `presenceOf` cannot place anyone in such a room.
 */
export const placesEveryone = (activeChannels: readonly ActiveRoom[]): boolean => activeChannels.every((r) => r.participantsComplete);

/**
 * Where each linked member is on Discord, from a LIVE reading: member id → the first Discord net's name (the board's order). An as-of or
 * unavailable row places nobody.
 */
/** The room a move onto this Discord net is addressed to: a standing Discord voice net with a channel, else null. */
export function discordMoveRoomOf(net: Pick<BoardNet, 'carrier' | 'scope' | 'discordChannelId'>): string | null {
    if (net.carrier !== 'discord_voice' || net.scope !== 'standing' || net.discordChannelId === null) return null;
    return roomForDiscord(net.discordChannelId);
}

/** A live Discord reading already has this member in the room's channel (a move there is not offered). */
export function onDiscordRoom(rows: readonly BoardRow[], room: string, userId: number): boolean {
    return rows.some((r) => r.net.room === room && r.discord?.kind === 'reading' && r.discord.live && r.discord.userIds.includes(userId));
}

export function discordPresenceOf(rows: readonly BoardRow[]): Map<number, string> {
    const where = new Map<number, string>();
    for (const r of rows) {
        if (r.discord?.kind !== 'reading' || !r.discord.live) continue;
        for (const id of r.discord.userIds) if (!where.has(id)) where.set(id, r.net.name);
    }
    return where;
}

/**
 * May the Discord rows join a "Not on these nets" claim? Only when every Discord net the board lists was read live: an unavailable or as-of
 * row lists a net whose occupants nobody can place right now (as `placesEveryone` for LiveKit). No Discord rows: nothing to add.
 */
export const discordPlacesEveryone = (rows: readonly BoardRow[]): boolean => rows.every((r) => r.discord?.kind === 'reading' && r.discord.live);

/**
 * A unit card's chip for somebody on none of the board's nets: true on any board, and it says nothing about a net they cannot see. Drawn
 * only from a LiveKit reading that placed everyone and, while Discord is watched, a live reading of every Discord net (DispatchCenterView's
 * `commsFor`).
 */
export const NOT_ON_THESE_NETS = 'Not on these nets';

/**
 * Under the LiveKit group's line, whenever LiveKit cannot be read: never only with a cut pending, so it says nothing about
 * anyone. The removal lands when the minute pass next reaches LiveKit.
 */
export const CUT_UNCONFIRMED_WORDS = "LiveKit can't be reached, so MyRSI can't confirm who has left a net. It tries again every minute.";

// ── Who may do what (hide, don't disable: a control the viewer may not use is never drawn) ───────────

export interface BoardPowers {
    /** comms:manage (radio:manage its alias): moves anyone, calls all stations on any net, the row menu. */
    manager: boolean;
    /** The units the viewer leads (`units.leader_id`): moves their members, calls all stations on their net. */
    ledUnitIds: readonly number[];
    viewerId: number | null;
}

/** The units `viewerId` leads, from the org's units. */
export const ledUnitIdsOf = (units: readonly OrganizationalUnit[], viewerId: number | null | undefined): number[] =>
    viewerId === null || viewerId === undefined ? [] : units.filter((u) => u.leaderId === viewerId).map((u) => u.id);

/**
 * May the viewer pick this member up to move them? A comms manager anyone; a unit lead the members of a unit they
 * lead. Never themselves: a move is an order to somebody else (016's not_self).
 */
export function canMovePerson(user: Pick<User, 'id' | 'unit'> | null | undefined, powers: BoardPowers): boolean {
    if (!user || user.id === powers.viewerId) return false;
    if (powers.manager) return true;
    const unitId = user.unit?.id;
    return typeof unitId === 'number' && powers.ledUnitIds.includes(unitId);
}

/**
 * May the viewer call all stations on this row's net? A comms manager on any LiveKit net; a unit lead on their own
 * unit's net, which is on their board only when they can hear it.
 */
export function canCallNet(net: BoardNet, powers: BoardPowers): boolean {
    if (net.carrier !== 'livekit' || net.room === null) return false;
    if (powers.manager) return true;
    return net.scope === 'unit' && net.unitId !== undefined && powers.ledUnitIds.includes(net.unitId);
}

/**
 * "Move everyone here to…": the members on the row the viewer may move (never the viewer, never the request's
 * client, who stays on their own request's net), from a reading. Empty without one.
 */
export function movableOnRow(row: BoardRow, powers: BoardPowers): User[] {
    if (row.occupancy?.kind !== 'reading') return [];
    const seen = new Set<number>();
    const out: User[] = [];
    for (const p of row.occupancy.people) {
        if (p.client || p.user === null || seen.has(p.user.id) || !canMovePerson(p.user, powers)) continue;
        seen.add(p.user.id);
        out.push(p.user);
    }
    return out;
}

/**
 * Whom "Get their attention" on this row may name. comms:hail's door is the move's (lib/radio.ts hailMember; comms:manage
 * anyone, a lead their own units' members, never themselves), so the people are the ones the viewer may move, as the board
 * reads them; this net's first ("not answering"), then the other nets' ("needed on another one"), never a request's
 * client. Only on a net a move may land on (an operation's net takes neither; 016).
 */
export function hailableFor(row: BoardRow, rows: { livekit: readonly BoardRow[]; discord: readonly BoardRow[] }, powers: BoardPowers): User[] {
    if (!row.takesMoves || row.net.carrier !== 'livekit') return [];
    const seen = new Set<number>();
    const out: User[] = [];
    const take = (u: User | null, client = false) => {
        if (u === null || client || seen.has(u.id) || !canMovePerson(u, powers)) return;
        seen.add(u.id);
        out.push(u);
    };
    const peopleOf = (r: BoardRow) => {
        if (r.occupancy?.kind === 'reading') for (const p of r.occupancy.people) take(p.user, p.client);
        if (r.discord?.kind === 'reading') for (const u of r.discord.people) take(u);
    };
    peopleOf(row);
    for (const r of [...rows.livekit, ...rows.discord]) if (r.key !== row.key) peopleOf(r);
    return out;
}

/** A LiveKit identity as a roster member id, or null (lib/radio.ts mints `identity: userId`). */
export const memberOfIdentity = (identity: string): number | null => memberIdOf(identity);

/** An order names at most 25 members (016; comms:move): a longer list goes as several orders, in order. */
export function chunkTargets(ids: readonly number[], max: number = COMMS_VOICE_LIMITS.moveTargetsMax): number[][] {
    const out: number[][] = [];
    for (let i = 0; i < ids.length; i += max) out.push(ids.slice(i, i + max));
    return out;
}

// ── The words of a move ───────────────────────────────────────────────────────────────────────────

/** "Chen", "Chen and Adeyemi", "Chen, Adeyemi and Okonkwo", "Chen, Adeyemi and 3 more". */
export function nameList(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? '';
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
    return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** The pending strip, inside the undo window: nothing has been sent, so it claims no outcome. */
export const movingSentence = (names: readonly string[], netName: string): string => `Moving ${nameList(names)} to ${netName}`;

/**
 * A line's subject: the answer's four, an order that did not go, an answer the page could not read, or an order nobody
 * answered (it may or may not have gone).
 */
export type MoveLineOutcome = CommsMoveOutcome | 'refused' | 'failed' | 'unread' | 'unknown';

/** One line of an order's answer. Moved ok, asked / invited accent, refused risk. */
export interface MoveLine {
    outcome: MoveLineOutcome;
    tone: 'ok' | 'accent' | 'risk';
    text: string;
}

const LINE_ORDER: readonly (CommsMoveOutcome | 'refused')[] = ['moved', 'asked', 'invited', 'refused'];

/**
 * An order's answer in the four sentences, one line per outcome present, in that order. For one member they are
 * exactly: "Moved Chen to Rescue 1. They're on duty." (on voice, on duty: moved, 3 s undo on their side) "Asked
 * Chen to join Rescue 1. They're off duty." (on voice, off duty: asked, 10 minutes) "Invited Chen to Rescue 1.
 * They're not on voice." (not on voice: invited) "Chen can't join that net, so they were not moved." (refused: one
 * sentence for every reason, no oracle)
 */
export function moveLines(results: readonly CommsMoveResult[], nameOf: (userId: number) => string, netName: string): MoveLine[] {
    const by = new Map<CommsMoveOutcome | 'refused', string[]>();
    for (const r of results) {
        const list = by.get(r.outcome) ?? [];
        list.push(nameOf(r.targetUserId));
        by.set(r.outcome, list);
    }
    const lines: MoveLine[] = [];
    for (const outcome of LINE_ORDER) {
        const names = by.get(outcome);
        if (!names || names.length === 0) continue;
        const who = nameList(names);
        switch (outcome) {
            case 'moved':
                lines.push({ outcome, tone: 'ok', text: `Moved ${who} to ${netName}. They're on duty.` });
                break;
            case 'asked':
                lines.push({ outcome, tone: 'accent', text: `Asked ${who} to join ${netName}. They're off duty.` });
                break;
            case 'invited':
                lines.push({ outcome, tone: 'accent', text: `Invited ${who} to ${netName}. They're not on voice.` });
                break;
            case 'refused':
                lines.push({ outcome, tone: 'risk', text: `${who} can't join that net, so they were not moved.` });
                break;
        }
    }
    return lines;
}

/** The HTTP status `services/apiService.ts` puts on a failed RPC's error; null when nothing answered (a network failure). */
function httpStatusOf(e: unknown): number | null {
    const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
    return typeof status === 'number' ? status : null;
}

/**
 * A whole order that did not go, or may not have (never claim more than is known).
 *   - a refusal the server words (the net refused for everyone, a lead naming somebody outside their unit) is shown in
 *     its words, without the transport's reference;
 *   - any other refusal MyRSI answered before acting (a 4xx) says who was not moved and keeps its reference;
 *   - an answer MyRSI sent that this page could not read is not a failure — the order went — so it names who it was for
 *     and says to reload;
 *   - an order nobody answered (the network failed, a gateway timed out, the server failed part-way) may or may not
 *     have gone: it says so and, where the viewer can look, to check — never "not moved", which a second press would
 *     act on. `check` is that last sentence: the board's own "Check the board."; null from the dock, whose wing lead
 *     may not open Dispatch (request:dispatch), so it points nowhere.
 */
export function moveFailureLine(names: readonly string[], e: unknown, check: string | null = 'Check the board.'): MoveLine {
    const r = refusalOf(e);
    const who = nameList(names);
    if (r.code === ANSWER_UNREADABLE_CODE) return { outcome: 'unread', tone: 'risk', text: `${who}: ${r.message}` };
    if (r.code) return { outcome: 'failed', tone: 'risk', text: r.message };
    const status = httpStatusOf(e);
    if (status !== null && status >= 400 && status < 500) {
        return { outcome: 'failed', tone: 'risk', text: `${who} ${names.length === 1 ? 'was' : 'were'} not moved. ${r.message}` };
    }
    const then = check ? ` ${check}` : '';
    if (status === null) {
        return { outcome: 'unknown', tone: 'risk', text: `Couldn't reach MyRSI, so ${who} may or may not have been moved.${then}` };
    }
    const requestId = (e as { requestId?: unknown }).requestId;
    const ref = typeof requestId === 'string' && requestId !== '' ? ` (ref: ${requestId})` : '';
    return { outcome: 'unknown', tone: 'risk', text: `${who} may or may not have been moved.${then}${ref}` };
}

/** An order's strip: its answer's lines, then one per chunk that did not go — a sentence said once, however many chunks share it. */
export function outcomeLines(answered: readonly MoveLine[], failed: readonly MoveLine[]): MoveLine[] {
    const seen = new Set<string>();
    const out: MoveLine[] = [];
    for (const line of [...answered, ...failed]) {
        if (seen.has(line.text)) continue;
        seen.add(line.text);
        out.push(line);
    }
    return out;
}
