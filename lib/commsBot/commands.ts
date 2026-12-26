import { ServiceRequestStatus, type CommsBoardRead, type CommsCarrier, type CommsMoveResult, type HydratedServiceRequest, type User, type VoiceNetFacts } from '../../types.js';
import { botAutocompleteLimiter, botCommandLimiter } from '../authRateLimit.js';
import { securityAudit } from '../audit.js';
import { CARRIER_WORDS, discordChannelOfRoom, roomForDiscord } from '../commsNets.js';
import { readDiscordSight } from '../db/commsDiscord.js';
import { isMoveRoom } from '../commsVoice.js';
import type { RequestContext } from '../context.js';
import { dutyCapabilityWords, findUserByDiscordId, getDutyReading, getOrgTenantUrl, getRequestsState, ledUnitIds, listVoiceNets, memberHoldsOpenRequest, netNameOfRoom } from '../db.js';
import type { BotInteractionLink } from '../db/mappers.js';
import { readRequestClient, readRiskVerdict } from '../db/requestCaution.js';
import { safeExternalHref } from '../linkUrl.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { MOVE_REFUSED_WORDS } from '../radio.js';
import { refusalWords, type BotChoice, type BotReply, type RecordedAnswer, type SubsetRefusal } from './reply.js';
import { BOT_EAM_ACKED, BOT_NEEDS_REASON, BOT_NETS_UNREAD, BOT_QUEUE_UNREAD, BOT_REFUSAL, BOT_TOO_FAST, plainForDiscord } from './words.js';

/**
 * The commands: /onduty, /offduty, /nets, /dispatch with Claim, /move. api/discordInteractions.ts verifies, defers, resolves the caller (`resolveBotCaller`) and
 * finishes the reply; a handler here only answers. It reaches a write through `dispatch` (the one dispatcher, BOT_ACTIONS only) and asks `assertReadable` before a read,
 * so no handler holds a gate of its own: what a permission here decides is which read to ask for, or whether to look a target up at all. A thrown handler reads
 * "Something went wrong. Try the app." Every reply is ephemeral and carries empty `allowed_mentions` (lib/commsBot/reply.ts); everything of a member's or an org's goes
 * through `shown` before it goes in `content`.
 */

/** The fields of Discord's interaction the bot reads. Signed, so it is Discord's word; `data` values are a member's input and go through the gates. */
export interface DiscordInteraction {
    id: string;
    type: number;
    application_id: string;
    token: string;
    guild_id?: string;
    member?: { user?: { id?: string } };
    data?: {
        name?: string;
        custom_id?: string;
        options?: ReadonlyArray<{ name: string; type?: number; value?: unknown; focused?: boolean }>;
    };
}

/** What one verified member's one interaction is handed. */
export interface BotCall {
    interaction: DiscordInteraction;
    organizationId: string;
    link: BotInteractionLink;
    ctx: RequestContext;
    /** The member row the dispatcher resolves itself. */
    member: User;
    /** The member as a read sees them: office grants resolved, read strictly. */
    viewer: User;
    /** A BOT_ACTIONS action through dispatchAsMember. Read a failure with `refusalWords`. */
    dispatch(action: string, payload: Record<string, unknown>): Promise<RecordedAnswer>;
    /** handleState's own gates for this viewer, in their order (assertSubsetReadable). Null means the read may go on. */
    assertReadable(subset: string): Promise<SubsetRefusal | null>;
    /** The dispatcher's own per-member bucket, for a command that reads without running an action. False: over it. */
    spendThrottle(): boolean;
}

export type BotCommand = (call: BotCall) => Promise<BotReply>;
export type BotAutocomplete = (call: BotCall) => Promise<readonly BotChoice[]>;

/** A button: `update` edits the message it sits on (a Claim, type 6), `reply` answers privately (the ✅ button, type 5). */
export interface BotComponent {
    defer: 'update' | 'reply';
    run: BotCommand;
}

/** A reply, and whether the member was turned away: the audit record's outcome and nothing else. */
type Answered = BotReply & { refused?: true };

const refused = (words: string, extra?: Pick<BotReply, 'components'>): Answered => ({ content: words, refused: true, ...extra });

// ── Words ─────────────────────────────────────────────────────────────────────────────

const LINE_MAX = 80;
const LINK_MAX = 200;
const SHOWN_ROWS = 5;

/** Someone's words on one line: bounded, and with nothing that restyles the reply. */
function shown(raw: unknown): string {
    const line = (typeof raw === 'string' ? raw : '').replace(/\s+/g, ' ').trim();
    return plainForDiscord(line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1).trimEnd()}…` : line);
}

/** Discord's own time mark: it draws the clock in each reader's own zone and locale, as the emergency card does. */
const clockMark = (iso: string): string | null => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:t>` : null;
};

function ageWords(createdAt: string, nowMs: number): string {
    const minutes = Math.max(0, Math.floor((nowMs - Date.parse(createdAt)) / 60_000));
    if (!Number.isFinite(minutes)) return '';
    if (minutes < 60) return `${minutes} min`;
    if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
    return `${Math.floor(minutes / (24 * 60))} d`;
}

function optionText(call: BotCall, name: string): string | null {
    const value = call.interaction.data?.options?.find((o) => o.name === name)?.value;
    return typeof value === 'string' && value.trim() !== '' ? value : null;
}

const focusedText = (call: BotCall): string => {
    const value = call.interaction.data?.options?.find((o) => o.focused)?.value;
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
};

const dataOf = <T>(answer: RecordedAnswer): T | undefined => (answer.body as { data?: T } | null | undefined)?.data;

// ── /onduty, /offduty ─────────────────────────────────────────────────────────────────

/** Who else is on duty, or nothing: the header's own reading, which says so when it was not taken. */
async function othersOnDuty(organizationId: string): Promise<string> {
    const reading = await getDutyReading(organizationId);
    if (reading.unknown) return '';
    const others = Math.max(0, reading.onDutyCount - 1);
    if (others === 0) return ' Nobody else on duty.';
    return others === 1 ? ' 1 other on duty.' : ` ${others} others on duty.`;
}

const onDuty = async (call: BotCall): Promise<Answered> => {
    const role = optionText(call, 'role');
    const answer = await call.dispatch('duty:start', role === null ? {} : { capability: role });
    const words = refusalWords(answer);
    if (words !== null) return refused(plainForDiscord(words));
    const shift = dataOf<{ ends_at?: unknown; capability?: unknown }>(answer);
    const until = typeof shift?.ends_at === 'string' ? clockMark(shift.ends_at) : null;
    const as = typeof shift?.capability === 'string' && shift.capability !== '' ? ` as ${shown(shift.capability)}` : '';
    return { content: `On duty${as}${until === null ? '' : ` until ${until}`}.${await othersOnDuty(call.organizationId)}` };
};

const offDuty = async (call: BotCall): Promise<Answered> => {
    const answer = await call.dispatch('duty:end', {});
    const words = refusalWords(answer);
    if (words !== null) return refused(plainForDiscord(words));
    return { content: dataOf<boolean>(answer) === false ? "You weren't on duty." : 'Off duty.' };
};

// ── /nets ─────────────────────────────────────────────────────────────────────────────

const SNOWFLAKE = /^[0-9]{17,20}$/;
const DISCORD_CARRIERS: readonly CommsCarrier[] = ['discord_voice', 'discord_text'];

/** Where a net is, past its name: a channel link for Discord's, the carrier's own link for one that has it. */
function netPlace(net: VoiceNetFacts): string {
    if (DISCORD_CARRIERS.includes(net.carrier)) {
        return net.discordChannelId && SNOWFLAKE.test(net.discordChannelId) ? ` <#${net.discordChannelId}>` : '';
    }
    if (net.carrier === 'livekit') return '';
    const href = safeExternalHref(net.url);
    // Angle brackets keep Discord from unfurling it. A link that could close them is not drawn, nor one so long that five of them would pass Discord's 2,000 characters and lose the reply.
    return href && href.length <= LINK_MAX && !/[\s<>]/.test(href) ? ` <${href}>` : '';
}

/** One line. `count` only from a reading of that carrier, so a net with no reading never reads zero. */
const netLine = (net: VoiceNetFacts, count: number | null | 'uncounted'): string =>
    `${shown(net.name)} (${CARRIER_WORDS[net.carrier]})${count === null ? '' : count === 'uncounted' ? ": couldn't be counted" : `: ${count} on`}${netPlace(net)}`;

function netsReply(lines: readonly string[], lead: string | null, cut: boolean): BotReply {
    const more = lines.length - SHOWN_ROWS;
    const tail = more > 0 ? `And ${more} more in MyRSI.` : cut ? 'And more in MyRSI.' : null;
    return { content: [lead, ...lines.slice(0, SHOWN_ROWS), tail].filter((l): l is string => l !== null).join('\n') };
}

/** A dispatcher's /nets: the board, through the dispatcher's own gate. Its counts are LiveKit's reading of the rows this viewer may see. */
async function boardNets(call: BotCall): Promise<Answered> {
    const answer = await call.dispatch('comms:board', {});
    const words = refusalWords(answer);
    if (words !== null) return refused(plainForDiscord(words));
    const board = dataOf<CommsBoardRead>(answer);
    if (!board || !Array.isArray(board.nets)) return { content: BOT_NETS_UNREAD };
    if (board.nets.length === 0) return { content: 'No nets you can hear.' };
    const live = board.livekit.configured && board.livekit.source === 'live' ? board.livekit.activeChannels : null;
    const unavailable = board.livekit.configured && board.livekit.source === 'unavailable';
    const lines = board.nets.map((net) => {
        if (live === null || net.carrier !== 'livekit' || !net.room) return netLine(net, null);
        // No open room is nobody on it. An open room whose list was not read and that LiveKit gave no count for is not counted, never 0.
        const room = live.find((r) => r.roomName === net.room);
        if (!room) return netLine(net, 0);
        return netLine(net, !room.participantsComplete && room.participantCount === 0 ? 'uncounted' : room.participantCount);
    });
    return netsReply(lines, unavailable ? "LiveKit isn't reporting right now, so nothing here is counted." : null, board.netsMeta?.saturated === true);
}

/** Anyone else's /nets: the nets they can hear, the dock's own list. No occupant and no count. */
async function myNets(call: BotCall): Promise<Answered> {
    if (!call.spendThrottle()) return refused(BOT_TOO_FAST);
    const refusal = await call.assertReadable('voice_nets');
    if (refusal) return refused(plainForDiscord(refusalWords(refusal) ?? BOT_REFUSAL));
    let nets;
    try {
        nets = (await listVoiceNets(call.organizationId, call.viewer)).nets;
    } catch {
        return { content: BOT_NETS_UNREAD };
    }
    if (nets.length === 0) return { content: 'No nets you can hear.' };
    return netsReply(nets.map((net) => netLine(net, null)), null, false);
}

// Which read, never whether: the board has the dispatcher's gate behind it, and voice_nets carries nothing a member could not already read.
const nets = (call: BotCall): Promise<Answered> => (permissionSatisfied(call.viewer.permissions, 'request:dispatch') ? boardNets(call) : myNets(call));

// ── /dispatch and Claim ───────────────────────────────────────────────────────────────

/** The words the app's caution rail asks a reason at (RequestCautionRail ASKS). Below them it accepts with one press, and so does Claim. */
const CAUTION_ASKS: ReadonlySet<string> = new Set(['watch', 'caution', 'hostile']);
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** What Claim can take: a row with nobody on it, in a status that can still be accepted (allowedTransitions). */
const isUnclaimed = (r: HydratedServiceRequest): boolean =>
    (r.status === ServiceRequestStatus.Submitted || r.status === ServiceRequestStatus.Triaged)
    && !r.leadResponderId && !r.leadResponder && (r.assignedMembers?.length ?? 0) === 0;

const claimId = (requestId: string): string => `claim:${requestId}`;

async function queueReply(call: BotCall, lead: string | null): Promise<Answered> {
    const refusal = await call.assertReadable('requests');
    if (refusal) {
        const words = plainForDiscord(refusalWords(refusal) ?? BOT_REFUSAL);
        // A claim already made stays said, and is not the refusal's: the list alone was refused.
        return lead === null ? refused(words, { components: [] }) : { content: `${lead}\n${words}`, components: [] };
    }
    let state;
    try {
        // The viewer's own row scope: a member off the board reads their own requests here, as they do in the app.
        state = await getRequestsState(call.organizationId, call.viewer);
    } catch {
        return { content: [lead, BOT_QUEUE_UNREAD].filter((l) => l !== null).join('\n'), components: [] };
    }
    const open = state.requests.filter(isUnclaimed);
    const mayClaim = permissionSatisfied(call.viewer.permissions, 'request:accept');
    const cut = state._meta.saturated === true;
    const nowMs = Date.now();
    const rows = open.slice(0, SHOWN_ROWS);
    const lines = rows.map((r) => {
        const facts = [shown(r.serviceType), shown(r.location), ageWords(r.createdAt, nowMs)].filter((w) => w !== '').join(', ');
        const asks = r.assessment !== undefined && CAUTION_ASKS.has(r.assessment);
        return `#${shown(r.id)} ${facts}.${asks && mayClaim ? ` ${BOT_NEEDS_REASON}` : ''}`;
    });
    // A cut window cannot vouch for a total, so it says at least; and an empty one cannot say nothing is open.
    const head = open.length === 0
        ? (cut ? `Nothing open in the newest ${state._meta.cap}.` : 'Nothing open.')
        : `${cut ? 'At least ' : ''}${open.length} open.`;
    const claimable = mayClaim ? rows.filter((r) => r.assessment === undefined || !CAUTION_ASKS.has(r.assessment)) : [];
    const buttons: unknown[] = claimable.map((r) => ({ type: 2, style: 1, label: `Claim #${r.id}`.slice(0, 80), custom_id: claimId(r.id) }));
    const components: unknown[] = buttons.length > 0 ? [{ type: 1, components: buttons }] : [];
    // The link is a courtesy: a failed read of it costs the link and nothing else. That view is gated on request:dispatch (lib/navManifest.ts), and a control its viewer may not use is not drawn.
    const base = permissionSatisfied(call.viewer.permissions, 'request:dispatch') ? await getOrgTenantUrl(call.organizationId).catch(() => null) : null;
    if (base) components.push({ type: 1, components: [{ type: 2, style: 5, label: 'Open Dispatch', url: `${base.replace(/\/+$/, '')}/?view=dispatch` }] });
    const more = open.length - rows.length;
    return {
        content: [lead, head, ...lines, more > 0 ? `And ${more} more in MyRSI.` : null].filter((l): l is string => l !== null).join('\n'),
        components,
    };
}

const dispatchQueue = (call: BotCall): Promise<Answered> => (call.spendThrottle() ? queueReply(call, null) : Promise.resolve(refused(BOT_TOO_FAST)));

/**
 * A second press. A Claim shows nothing until its finish lands, which is when a member presses again; each press is its own interaction, and the later finish is the one that stays on the
 * message. So a refused accept asks whether the caller is now on the request, and if so the first press stands. Only the accept itself refusing asks (a 500, a handler's own throw): the
 * dispatcher's gates answer 4xx or 503, and a member a gate turned away stays turned away. A read that failed keeps the refusal.
 */
const heldAfterRefusal = async (call: BotCall, requestId: string, answer: RecordedAnswer): Promise<boolean> => {
    if (answer.status !== 500) return false;
    return memberHoldsOpenRequest(call.organizationId, requestId, call.member.id).catch(() => false);
};

/**
 * Claim: `request:accept` for the caller themselves. The `custom_id` is a member's input: it is shape-checked, and the dispatcher decides. The app's rail asks a reason of a viewer who
 * reads a word at or above WATCH, and asks it at the press, so the press asks again here: a warrant filed since the list was drawn still sends them to the app.
 */
const claim = async (call: BotCall): Promise<Answered> => {
    const customId = call.interaction.data?.custom_id ?? '';
    const requestId = customId.slice(customId.indexOf(':') + 1);
    if (!REQUEST_ID.test(requestId)) return refused(BOT_REFUSAL);
    const client = await readRequestClient(call.organizationId, requestId);
    const verdict = client === null ? undefined : await readRiskVerdict(call.organizationId, client, call.viewer);
    if (verdict?.state === 'checked' && CAUTION_ASKS.has(verdict.word)) {
        const reply = await queueReply(call, `#${shown(requestId)}: ${BOT_NEEDS_REASON}`);
        return { ...reply, refused: true };
    }
    const answer = await call.dispatch('request:accept', { requestId });
    const words = refusalWords(answer);
    // The one sentence (a ban or a suspension landing mid-command, a role changed, no permission): the dispatcher turned the member away,
    // so the queue is not drawn again under it, and no Claim button with it.
    if (words === BOT_REFUSAL) return refused(`#${shown(requestId)}: ${BOT_REFUSAL}`, { components: [] });
    if (words !== null && !await heldAfterRefusal(call, requestId, answer)) {
        const reply = await queueReply(call, `#${shown(requestId)}: ${plainForDiscord(words)}`);
        return { ...reply, refused: true };
    }
    return queueReply(call, `#${shown(requestId)}: Claimed.`);
};

// ── /move ─────────────────────────────────────────────────────────────────────────────

/**
 * The door, before anything about a target is read, so a caller without it cannot learn who is linked to whom (no member oracle). The dispatcher's gate and lib/radio.ts
 * still decide the order itself; this only says whether to look at all. A failed read throws, and reads "Something went wrong".
 */
async function passesMoveDoor(call: BotCall): Promise<boolean> {
    if (permissionSatisfied(call.viewer.permissions, 'comms:manage')) return true;
    return (await ledUnitIds(call.organizationId, call.viewer.id)).length > 0;
}

const move = async (call: BotCall): Promise<Answered> => {
    if (!await passesMoveDoor(call)) return refused(BOT_REFUSAL);
    const discordId = optionText(call, 'member');
    const roomName = optionText(call, 'net');
    if (discordId === null || !SNOWFLAKE.test(discordId) || roomName === null) return refused(MOVE_REFUSED_WORDS);
    // One live row (065): a target two members share throws, and reads "Something went wrong", never one of them moved.
    const target = await findUserByDiscordId(discordId, call.organizationId, false, { oneLiveRow: true });
    // An unlinked target, a departed one and one who cannot join read alike: past the door the caller may order, but not ask who exists.
    if (!target || target.departedAt || target.organizationId !== call.organizationId) return refused(MOVE_REFUSED_WORDS);
    const reason = optionText(call, 'reason');
    const answer = await call.dispatch('comms:move', { targetUserIds: [target.id], roomName, ...(reason === null ? {} : { reason }) });
    const words = refusalWords(answer);
    if (words !== null) {
        // A lead's bare 403 is a target outside their units: the same plain refusal as a target who is not linked at all.
        return refused(words === BOT_REFUSAL ? MOVE_REFUSED_WORDS : plainForDiscord(words));
    }
    const result = dataOf<CommsMoveResult[]>(answer)?.[0];
    if (!result || result.outcome === 'refused') return refused(MOVE_REFUSED_WORDS);
    const name = shown(target.name);
    if (result.outcome === 'asked') return { content: `Asked ${name}.` };
    if (result.outcome === 'invited') return { content: `Invited ${name}.` };
    // The order stands whatever this read does: a failed name read costs the name. A Discord net goes by its own name.
    const net = discordChannelOfRoom(roomName) !== null
        ? (await listVoiceNets(call.organizationId, call.viewer).catch(() => null))?.nets.find((n) => n.carrier === 'discord_voice' && n.discordChannelId === discordChannelOfRoom(roomName))?.name ?? null
        : await netNameOfRoom(call.organizationId, roomName).catch(() => null);
    return { content: net === null ? `Moved ${name}.` : `Moved ${name} to ${shown(net)}.` };
};

// ── The emergency message's ✅ Acknowledge button ─────────────────────────────────────

/** `eam_ack:<thread>:<revision>`, as lib/db/eam.ts draws it: the revision the post showed when it was drawn. */
const EAM_ACK_ID = /^eam_ack:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9][0-9]{0,8})$/i;

/**
 * broadcast:eam_ack for the caller themselves, at the revision on the button, answered privately. The `custom_id` is a member's input: it is
 * shape-checked and the dispatcher decides (the caller's own row, the one 404 for a message that is not theirs or is gone). No read here.
 */
const eamAck = async (call: BotCall): Promise<Answered> => {
    const match = EAM_ACK_ID.exec(call.interaction.data?.custom_id ?? '');
    if (!match) return refused(BOT_REFUSAL);
    const answer = await call.dispatch('broadcast:eam_ack', { eamId: match[1].toLowerCase(), rev: Number(match[2]) });
    const words = refusalWords(answer);
    if (words !== null) return refused(plainForDiscord(words));
    return { content: BOT_EAM_ACKED };
};

// ── Autocomplete ──────────────────────────────────────────────────────────────────────

const CHOICE_NAME_MAX = 100;
const choiceOf = (name: string, value: string): BotChoice => ({ name: name.slice(0, CHOICE_NAME_MAX), value });

/** A member typing asks once a keystroke: a bucket of its own, and past it an empty list, never an error. */
const typed = (run: BotAutocomplete): BotAutocomplete => async (call) => {
    if (!botAutocompleteLimiter.check(`${call.organizationId}:${call.member.id}`).ok) return [];
    return run(call);
};

const dutyRoles: BotAutocomplete = async (call) => {
    const wanted = focusedText(call);
    // Read strictly: a failed read offers nothing, never the specialisations alone as though they were every word.
    const words = await dutyCapabilityWords(call.organizationId).catch(() => null);
    if (words === null) return [];
    return words
        .filter((word) => word.toLowerCase().includes(wanted))
        .map((word) => choiceOf(word, word));
};

/**
 * The caller's move rooms: their LiveKit nets, and a standing Discord voice net with its channel while the worker sees the guild, by its
 * `discord-voice-<channel>` room, which comms:move takes. The worker unseen, or its read failing, offers the LiveKit nets alone.
 */
const moveRooms: BotAutocomplete = async (call) => {
    if (!await passesMoveDoor(call)) return [];
    const wanted = focusedText(call);
    const nets = (await listVoiceNets(call.organizationId, call.viewer)).nets.filter((net) => net.name.toLowerCase().includes(wanted));
    const onDiscord = (net: (typeof nets)[number]): string | null =>
        net.scope === 'standing' && net.carrier === 'discord_voice' && typeof net.discordChannelId === 'string' && SNOWFLAKE.test(net.discordChannelId)
            ? net.discordChannelId : null;
    const seen = nets.some((net) => onDiscord(net) !== null)
        && (await readDiscordSight(call.organizationId).catch(() => null))?.seen === true;
    return nets.flatMap((net) => {
        if (isMoveRoom(net.room)) return [choiceOf(net.name, net.room as string)];
        const channel = seen ? onDiscord(net) : null;
        return channel === null ? [] : [choiceOf(net.name, roomForDiscord(channel))];
    });
};

// ── The maps ──────────────────────────────────────────────────────────────────────────

/**
 * One limit and one audit record round every command and button: the action's name and the outcome, never a Discord id or a member's words. The dispatcher's throttle covers
 * `dispatch`, and a command that only reads spends it through `spendThrottle`. A thrown handler is audited here and read by the route.
 */
function logged(action: string, run: (call: BotCall) => Promise<Answered>): BotCommand {
    return async (call) => {
        const record = (outcome: string) => securityAudit({ event: 'comms.bot.command', outcome, actorUserId: call.member.id, organizationId: call.organizationId, action });
        if (!botCommandLimiter.check(`${call.organizationId}:${call.member.id}`).ok) {
            record('rate_limited');
            return { content: BOT_TOO_FAST };
        }
        try {
            const { refused: turnedAway, ...reply } = await run(call);
            record(turnedAway ? 'denied' : 'allowed');
            return reply;
        } catch (e) {
            record('failed');
            throw e;
        }
    };
}

/** Keyed by the slash command's name, exactly lib/commsBot/commandSet.ts's five (tests/botCommandSet.test.ts). */
export const BOT_COMMANDS: Readonly<Record<string, BotCommand>> = Object.freeze({
    onduty: logged('onduty', onDuty),
    offduty: logged('offduty', offDuty),
    nets: logged('nets', nets),
    dispatch: logged('dispatch', dispatchQueue),
    move: logged('move', move),
});

/** Keyed by the slash command's name. */
export const BOT_AUTOCOMPLETES: Readonly<Record<string, BotAutocomplete>> = Object.freeze({
    onduty: typed(dutyRoles),
    move: typed(moveRooms),
});

/** Keyed by the part of `custom_id` before its first colon. What follows the colon is untrusted input, and goes through the gates. */
export const BOT_COMPONENTS: Readonly<Record<string, BotComponent>> = Object.freeze({
    claim: { defer: 'update', run: logged('claim', claim) },
    eam_ack: { defer: 'reply', run: logged('eam_ack', eamAck) },
});
