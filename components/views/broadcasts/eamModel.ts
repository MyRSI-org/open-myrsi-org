/**
 * The sending side's pure half: what the composer, OPERATE › Broadcasts and "Who didn't get it"
 * decide without React. Kept apart from lib/eam.ts (the substrate's, shared with the server)
 * because these are the screens' own rules.
 *
 *   - the LANDING GUARDS for the three reads (`broadcast:eam_reach`, `eam_log`, `eam_delivery`)
 *     and the two send results. A body that is not what the screen asked for is unreadable — it
 *     says so — never a guessed zero or a confident empty.
 *   - the composer's text rules on top of lib/eam.ts: an edit past 140 characters is refused
 *     whole, never cut (the substrate's "never truncate"); a template replaces the template the
 *     message starts with and keeps the detail after it.
 *   - what a send would do right now: a new thread, an update of a thread still inside its ten
 *     minutes, or a stand-down of a live thread — the last only ever chosen by the sender, never
 *     read from the text.
 *   - the words: the reach lines, the delivery states, the "why" of each row, the transport
 *     lines and the 1d tail.
 *
 * Nothing here names a member before sending: the reach is counts only.
 */
import type {
    EamDelivery, EamDeliveryRow, EamDeliveryState, EamDiscordResult, EamLine, EamLogEntry, EamLogPage, EamPerson, EamReach, EamReachTag, EamStandDownTarget, EamThread,
    EamWingReach, LiveEam,
} from '../../../types';
import {
    EAM_BODY_MAX, EAM_DISCORD_OUTCOMES, EAM_MERGE_MS, EAM_ON_NET_SUFFIX, EAM_RATE_WARN_AT, EAM_REASONS, EAM_RECIPIENT_CAP,
    EAM_TEMPLATE_BY_KEY, eamBodyLength, eamHeadline, eamIsLive, eamReasonOf, isEamAppState, isEamId, isEamLineKind, isEamPushState, isEamTemplateKey, templateKeyOf,
    type EamTemplateKey,
} from '../../../lib/eam';

// ── Numbers and people ──────────────────────────────────────────────────────────────────────

/** Grouped digits, as the kit's Reach prints them: 4,312. */
export const grouped = (n: number): string => n.toLocaleString('en-GB');

/** "1 person", "41 people" — never "1 people". */
export const people = (n: number): string => `${grouped(n)} ${n === 1 ? 'person' : 'people'}`;

// ── The window events this side listens to (DataCoreContext relays them) ───────────────────────

/** The base channel's `eam_update { eamId, rev }`, relayed to the window (a new thread, a merge, a stand-down). */
export const EAM_UPDATE_WINDOW_EVENT = 'app:realtime:eam-update';
/** The realtime socket came back after a drop: anything read before it may be stale. */
export const RECONNECTED_WINDOW_EVENT = 'app:realtime:reconnected';

// ── Landing guards ────────────────────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const isCursor = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;

function pickPerson(v: unknown): EamPerson | null {
    if (!isObj(v) || typeof v.name !== 'string') return null;
    if (v.id === null) return { id: null, name: v.name };
    if (typeof v.id === 'number' && Number.isSafeInteger(v.id) && v.id > 0) return { id: v.id, name: v.name };
    return null;
}

const DISCORD_RESULTS: readonly string[] = [...EAM_DISCORD_OUTCOMES, 'edited'];
const isDiscordResult = (v: unknown): v is EamDiscordResult => typeof v === 'string' && DISCORD_RESULTS.includes(v);

function pickStoodDown(v: unknown): LiveEam['stoodDown'] | undefined {
    if (v === null) return null;
    if (!isObj(v) || !isTime(v.at) || !isCount(v.rev)) return undefined;
    const by = pickPerson(v.by);
    return by ? { at: v.at, by, rev: v.rev } : undefined;
}

/**
 * Who a thread reached. Absent reads as everyone; a value present but out of shape is unreadable
 * (undefined), never a guess.
 */
function pickReachTag(v: unknown): EamReachTag | undefined {
    if (v === undefined || v === null) return { kind: 'org' };
    if (!isObj(v)) return undefined;
    if (v.kind === 'org') return { kind: 'org' };
    if (v.kind === 'wing' && (v.unitName === null || typeof v.unitName === 'string')) return { kind: 'wing', unitName: v.unitName };
    return undefined;
}

/** One `eam_log` entry, or null when any field the screen draws is not what it should be. */
export function pickEamLogEntry(v: unknown): EamLogEntry | null {
    if (!isObj(v) || !isEamId(v.id) || !isTime(v.sentAt) || typeof v.headline !== 'string') return null;
    if (!isCount(v.lines) || !isCount(v.recipients) || !isCount(v.overCap)) return null;
    if (!(v.acknowledged === null || isCount(v.acknowledged)) || typeof v.live !== 'boolean') return null;
    if (!(v.discord === null || isDiscordResult(v.discord))) return null;
    const sender = pickPerson(v.sender);
    const stoodDown = pickStoodDown(v.stoodDown);
    const reach = pickReachTag(v.reach);
    if (!sender || stoodDown === undefined || reach === undefined) return null;
    return {
        id: v.id, sentAt: v.sentAt, sender, headline: v.headline, lines: v.lines, recipients: v.recipients,
        overCap: v.overCap, acknowledged: v.acknowledged, stoodDown, live: v.live, discord: v.discord, reach,
    };
}

/**
 * One page of the log (`eam_log`, newest first). Every entry must land: one that does not makes the
 * page unreadable, because a log that quietly drops a row would read as complete. `next` is the
 * keyset cursor for the page after it, or null at the end.
 */
export function pickEamLogPage(raw: unknown): EamLogPage | null {
    if (!isObj(raw) || !Array.isArray(raw.entries) || !(raw.next === null || isCursor(raw.next))) return null;
    // The log's first day while it is inside the 90 days; absent reads as not known (the 90-day words).
    if (!(raw.since === undefined || raw.since === null || isTime(raw.since))) return null;
    const entries: EamLogEntry[] = [];
    for (const e of raw.entries) {
        const entry = pickEamLogEntry(e);
        if (!entry) return null;
        entries.push(entry);
    }
    return { entries, next: raw.next, since: isTime(raw.since) ? raw.since : null };
}

const ROW_STATES: readonly string[] = ['not_reached', 'delivered', 'seen'];

function pickNet(v: unknown): EamDeliveryRow['net'] | null {
    if (v === undefined) return undefined;
    if (!isObj(v)) return null;
    if (v.state === 'on') return typeof v.label === 'string' ? { state: 'on', label: v.label } : null;
    if (v.state === 'off' || v.state === 'unknown') return { state: v.state };
    return null;
}

/** A delivery row's person: a member by their id, or a joint operation's allied guest by their negative guest key. */
function pickDeliveryRow(v: unknown): EamDeliveryRow | null {
    if (!isObj(v) || typeof v.userId !== 'number' || !Number.isSafeInteger(v.userId) || v.userId === 0) return null;
    if (typeof v.name !== 'string' || typeof v.state !== 'string' || !ROW_STATES.includes(v.state)) return null;
    if (!isEamPushState(v.push) || !isEamAppState(v.app)) return null;
    const net = pickNet(v.net);
    if (net === null) return null;
    const row: EamDeliveryRow = { userId: v.userId, name: v.name, state: v.state as EamDeliveryRow['state'], push: v.push, app: v.app };
    if (net !== undefined) row.net = net;
    return row;
}

/** One page of "Who didn't get it" (`eam_delivery`): the thread, four exact counts, the not-yet-acknowledged rows. */
export function pickEamDelivery(raw: unknown): EamDelivery | null {
    if (!isObj(raw) || !isObj(raw.counts) || !Array.isArray(raw.rows)) return null;
    const eam = pickEamLogEntry(raw.eam);
    const c = raw.counts;
    if (!eam || !isCount(c.acknowledged) || !isCount(c.seen) || !isCount(c.delivered) || !isCount(c.not_reached)) return null;
    if (!(raw.next === null || isCursor(raw.next)) || typeof raw.netsReadable !== 'boolean' || !isTime(raw.asOf)) return null;
    const rows: EamDeliveryRow[] = [];
    for (const r of raw.rows) {
        const row = pickDeliveryRow(r);
        if (!row) return null;
        rows.push(row);
    }
    return {
        eam,
        counts: { acknowledged: c.acknowledged, seen: c.seen, delivered: c.delivered, not_reached: c.not_reached },
        rows, next: raw.next, netsReadable: raw.netsReadable, asOf: raw.asOf,
    };
}

function pickLine(v: unknown): EamLine | null {
    if (!isObj(v) || typeof v.id !== 'string' || !isEamLineKind(v.kind) || !isCount(v.rev) || typeof v.body !== 'string' || !isTime(v.at)) return null;
    if (!(v.templateKey === null || isEamTemplateKey(v.templateKey))) return null;
    const sender = pickPerson(v.sender);
    return sender ? { id: v.id, kind: v.kind, rev: v.rev, body: v.body, templateKey: v.templateKey, sender, at: v.at } : null;
}

/**
 * One thread whole, oldest first. Every line must land: a thread that quietly drops one would read as the whole
 * record. `total` is the thread's line count; fewer lines than that is a cut read, said on screen.
 */
export function pickEamThread(raw: unknown): EamThread | null {
    if (!isObj(raw) || !isEamId(raw.eamId) || !Array.isArray(raw.lines) || !isCount(raw.total)) return null;
    const lines: EamLine[] = [];
    for (const l of raw.lines) {
        const line = pickLine(l);
        if (!line) return null;
        lines.push(line);
    }
    if (lines.length === 0 || raw.total < lines.length) return null;
    return { eamId: raw.eamId, lines, total: raw.total };
}

function pickNets(v: unknown): EamReach['nets'] | null {
    if (!isObj(v)) return null;
    if (v.state === 'live') return isCount(v.people) && typeof v.complete === 'boolean' && isTime(v.asOf) ? { state: 'live', people: v.people, complete: v.complete, asOf: v.asOf } : null;
    if (v.state === 'unavailable') return isTime(v.checkedAt) ? { state: 'unavailable', checkedAt: v.checkedAt } : null;
    if (v.state === 'not_configured') return { state: 'not_configured' };
    return null;
}

function pickDiscord(v: unknown): EamReach['discord'] | null {
    if (!isObj(v)) return null;
    if (v.state === 'set') return v.channelName === null || typeof v.channelName === 'string' ? { state: 'set', channelName: v.channelName } : null;
    if (v.state === 'not_set' || v.state === 'no_bot') return { state: v.state };
    return null;
}

function pickMergeLive(v: unknown): EamReach['live'] | undefined {
    if (v === null) return null;
    if (!isObj(v) || !isEamId(v.eamId) || !isTime(v.sentAt) || typeof v.headline !== 'string' || !isCount(v.recipients)) return undefined;
    const sender = pickPerson(v.sender);
    return sender ? { eamId: v.eamId, sentAt: v.sentAt, sender, headline: v.headline, recipients: v.recipients } : undefined;
}

/** The org's live messages a stand-down may name; one entry out of shape makes the whole list unreadable. */
function pickStandDownTargets(v: unknown): EamStandDownTarget[] | null {
    if (!Array.isArray(v)) return null;
    const out: EamStandDownTarget[] = [];
    for (const t of v) {
        if (!isObj(t) || !isEamId(t.eamId) || !isTime(t.sentAt) || !isTime(t.updatedAt) || typeof t.headline !== 'string' || !isCount(t.recipients)) return null;
        const reach = pickReachTag(t.reach);
        if (reach === undefined) return null;
        out.push({ eamId: t.eamId.toLowerCase(), sentAt: t.sentAt, updatedAt: t.updatedAt, headline: t.headline, recipients: t.recipients, reach });
    }
    return out;
}

/**
 * The wing side. Absent or null: no wing (the sender sits in no unit). Out of shape: `undefined`,
 * which makes the whole reach unreadable (a wrong figure on the narrow button is worse than none).
 */
function pickWing(v: unknown): EamWingReach | null | undefined {
    if (v === undefined || v === null) return null;
    if (!isObj(v)) return undefined;
    if (v.state === 'unavailable') {
        if (v.unitName !== null && typeof v.unitName !== 'string') return undefined;
        if (v.live === undefined) return { state: 'unavailable', unitName: v.unitName };
        const known = pickMergeLive(v.live);
        return known === undefined ? undefined : { state: 'unavailable', unitName: v.unitName, live: known };
    }
    if (v.state !== 'ready' || typeof v.unitName !== 'string' || !isCount(v.recipients) || !isCount(v.overCap) || !isCount(v.noPushNoNet) || !isObj(v.push)) return undefined;
    const p = v.push;
    if (!isCount(p.people) || !isCount(p.devices) || typeof p.configured !== 'boolean') return undefined;
    const nets = pickNets(v.nets);
    const live = pickMergeLive(v.live);
    if (!nets || live === undefined) return undefined;
    return {
        state: 'ready', unitName: v.unitName, recipients: v.recipients, overCap: v.overCap,
        push: { people: p.people, devices: p.devices, configured: p.configured }, nets, noPushNoNet: v.noPushNoNet, live,
    };
}

/** The reach preflight (`broadcast:eam_reach`): counts only. Anything else is unreadable, never a 0. */
export function pickEamReach(raw: unknown): EamReach | null {
    if (!isObj(raw) || !isCount(raw.recipients) || !isCount(raw.overCap) || !isCount(raw.noPushNoNet)) return null;
    if (!isCount(raw.sentLastHour) || !isTime(raw.checkedAt) || !isObj(raw.push)) return null;
    const p = raw.push;
    if (!isCount(p.people) || !isCount(p.devices) || typeof p.configured !== 'boolean') return null;
    const nets = pickNets(raw.nets);
    const discord = pickDiscord(raw.discord);
    const live = pickMergeLive(raw.live);
    const standDown = pickStandDownTargets(raw.standDown);
    const wing = pickWing(raw.wing);
    // A count, `unavailable`, or absent (no operation was named); anything else is not a reach.
    const guests = raw.guests === undefined ? undefined : raw.guests === 'unavailable' || isCount(raw.guests) ? raw.guests : null;
    if (!nets || !discord || live === undefined || !standDown || wing === undefined || guests === null) return null;
    return {
        recipients: raw.recipients, overCap: raw.overCap,
        push: { people: p.people, devices: p.devices, configured: p.configured },
        nets, discord, noPushNoNet: raw.noPushNoNet, live, standDown, sentLastHour: raw.sentLastHour, checkedAt: raw.checkedAt, wing,
        ...(guests !== undefined ? { guests } : {}),
    };
}

/** What the composer reads back from a send or a stand-down: the thread, and how many it reached. */
export interface EamSentAnswer { eamId: string | null; merged: boolean; recipients: number | null }

/** `broadcast:eam`'s answer. A 2xx whose body is not readable still SENT: it lands as "sent, count unknown". */
export function pickSendAnswer(raw: unknown): EamSentAnswer {
    if (!isObj(raw)) return { eamId: null, merged: false, recipients: null };
    return {
        eamId: isEamId(raw.eamId) ? raw.eamId : null,
        merged: raw.merged === true,
        recipients: isCount(raw.recipients) ? raw.recipients : null,
    };
}

/** `broadcast:eam_stand_down`'s answer, on the thread the sender chose. */
export function pickStandDownAnswer(raw: unknown, eamId: string): EamSentAnswer {
    const recipients = isObj(raw) && isCount(raw.recipients) ? raw.recipients : null;
    return { eamId, merged: false, recipients };
}

// ── The composer's text ───────────────────────────────────────────────────────────────────────────

/**
 * An edit to the message field: kept when it fits in 140 characters (code points, as Postgres
 * counts them), refused WHOLE when it does not. Never cut: a pasted sentence chopped at 140 is how
 * the wrong message gets sent, so the field keeps what it had and the sender is told.
 */
export function capEdit(prev: string, next: string, max: number = EAM_BODY_MAX): { value: string; refused: boolean } {
    if (eamBodyLength(next) <= max) return { value: next, refused: false };
    return { value: prev, refused: true };
}

/**
 * What tapping a template writes. The template's words go first; when the message already starts
 * with a template, its words are swapped and the detail after them is kept (tap Break off and RTB,
 * type where, tap Regroup on me: the where stays). Free text already typed becomes the detail.
 * Tapping the template the message already starts with changes nothing.
 */
export function applyTemplateTo(body: string, key: EamTemplateKey): string {
    const text = EAM_TEMPLATE_BY_KEY[key].text;
    const flat = body.replace(/\s+/gu, ' ').replace(/^ /u, '');
    const current = templateKeyOf(flat);
    const detail = (current === null ? flat : flat.slice(EAM_TEMPLATE_BY_KEY[current].text.trim().length)).replace(/^ /u, '');
    return detail === '' ? text : `${text}${detail}`;
}

/** A uuid for the send's `requestId`: the platform's when it has one, else v4 from its random source. */
export function newRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ── What a send would do right now ────────────────────────────────────────────────────────────────

const byNewest = (a: Pick<LiveEam, 'sentAt'>, b: Pick<LiveEam, 'sentAt'>): number => Date.parse(b.sentAt) - Date.parse(a.sentAt);

/** A message a stand-down may name: the thread, when it was first sent, its first sentence, how many it reached (null: not known), its wing if it went to one. */
export interface StandDownCandidate { eamId: string; sentAt: string; headline: string; recipients: number | null; reach?: EamReachTag }

/**
 * The threads a stand-down may name: live, not stood down, inside the window `eam_stand_down`
 * accepts (three hours after the last line), newest first. The Stand down chip shows only while
 * there is one — "while one of the sender's org's EAMs is live": the org's list from the reach
 * (`reach.standDown`), so a sender who holds no row on a thread (joined, promoted or over the cap
 * since the send) still finds it, joined with the member's own live threads, which stand in before
 * the count lands. A thread this tab has seen stood down is never offered.
 */
export function standDownCandidates(live: readonly LiveEam[], reach: EamReach | null, nowMs: number): StandDownCandidate[] {
    const open = (lastLineAt: string) => eamIsLive({ lastLineAt, stoodDownAt: null }, nowMs);
    const stoodDown = new Set(live.filter((e) => e.stoodDown !== null).map((e) => e.id));
    const tags = new Map((reach?.standDown ?? []).map((t) => [t.eamId, t.reach] as const));
    const byId = new Map<string, StandDownCandidate>();
    for (const e of live) {
        // A thread read as an allied guest is another org's: never this member's to stand down.
        if (e.guest || !e.live || e.stoodDown !== null || !open(e.updatedAt)) continue;
        // The org's list names the wing; a member's own thread stands in before it lands (a wing with no name yet).
        const wingNoName: EamReachTag = { kind: 'wing', unitName: null };
        const tag = tags.get(e.id) ?? (e.reach === 'wing' ? wingNoName : undefined);
        byId.set(e.id, { eamId: e.id, sentAt: e.sentAt, headline: liveHeadline(e), recipients: e.acks?.of ?? null, ...(tag ? { reach: tag } : {}) });
    }
    for (const t of reach?.standDown ?? []) {
        if (byId.has(t.eamId) || stoodDown.has(t.eamId) || !open(t.updatedAt)) continue;
        byId.set(t.eamId, { eamId: t.eamId, sentAt: t.sentAt, headline: t.headline, recipients: t.recipients, ...(t.reach ? { reach: t.reach } : {}) });
    }
    return [...byId.values()].sort(byNewest);
}

/** A live thread's first sentence, from its first send (the line the log and the band lead with). */
export function liveHeadline(e: Pick<LiveEam, 'lines'>): string {
    const head = e.lines.find((l) => l.kind === 'send') ?? e.lines[e.lines.length - 1];
    return head ? eamHeadline(head.body) : '';
}

/** The thread a send now would update instead of ringing again: when it was first sent, and how many it reached. */
export interface MergeTarget { eamId: string; sentAt: string; recipients: number | null }

/** Which side of the reach the composer is on: everyone, or the sender's own wing. */
export type ReachSide = 'org' | 'wing';

/**
 * A second send within ten minutes of a thread's FIRST send updates that thread, and only a thread
 * of the same reach (045: everyone and a wing never merge, nor two wings). The server's preflight
 * names the thread (`reach.live`, or the wing's own `live`) when it has answered; before that, or
 * when it could not, the member's own live everyone threads stand in on the everyone side (a wing is
 * only offered once the preflight answered, so its side has no stand-in). Either way the window is
 * checked against this tab's clock, and a thread the member has seen stood down is never the target.
 */
export function mergeTarget(reach: EamReach | null, live: readonly LiveEam[], nowMs: number, side: ReachSide = 'org'): MergeTarget | null {
    const stoodDown = new Set(live.filter((e) => e.stoodDown !== null).map((e) => e.id));
    const open = (id: string, sentAt: string) => !stoodDown.has(id) && nowMs < Date.parse(sentAt) + EAM_MERGE_MS;
    if (side === 'wing') {
        // The wing's own thread, read even when the wing was not counted.
        const t = reach?.wing?.live ?? null;
        return t && open(t.eamId, t.sentAt) ? { eamId: t.eamId, sentAt: t.sentAt, recipients: t.recipients } : null;
    }
    if (reach) {
        const t = reach.live;
        return t && open(t.eamId, t.sentAt) ? { eamId: t.eamId, sentAt: t.sentAt, recipients: t.recipients } : null;
    }
    // A thread read as an allied guest is another org's: never this member's to update.
    const mine = live.filter((e) => !e.guest && e.live && e.stoodDown === null && e.reach !== 'wing' && open(e.id, e.sentAt)).sort(byNewest)[0];
    return mine ? { eamId: mine.id, sentAt: mine.sentAt, recipients: mine.acks?.of ?? null } : null;
}

// ── The reach, in words ─────────────────────────

/** Never "on duty". */
export const REACH_AUDIENCE = 'Every member who gets emergency messages';

/** The wing's audience line (28b). */
export const wingAudience = (unitName: string): string => `Your wing: ${unitName}`;

/** The kit tag on a wing's thread in the log, the delivery panel and the stand-down picker: "Wing: {unit}". */
export const wingTagWord = (tag: EamReachTag | undefined): string | null =>
    tag?.kind === 'wing' ? (tag.unitName ? `Wing: ${tag.unitName}` : 'Wing') : null;

/** The narrow button: "Just my wing (9)" (plain when the wing could not be counted), "Back to everyone (41)". */
export const justMyWingLabel = (n: number | null): string => (n === null ? 'Just my wing' : `Just my wing (${grouped(n)})`);
export const backToEveryoneLabel = (n: number | null): string => (n === null ? 'Back to everyone' : `Back to everyone (${grouped(n)})`);

/** Said under a wing's reach and on its delivery: the Discord channel is read by the whole org. */
export const WING_NOT_POSTED = 'Not posted to Discord: this goes to one wing.';

/** The wing the sender chose is no longer offered by a later count (a send would be refused): said, never widened. */
export const WING_GONE = {
    noUnit: "You're no longer in a unit, so there's no wing to send to.",
    nobody: 'Nobody else in your wing gets emergency messages now.',
} as const;
export const WING_NOT_POSTED_SENT = 'Not posted to Discord: this went to one wing.';

/**
 * What the reach lines read, on either side: the everyone side is the reach itself; the wing side its
 * own counts, with Discord marked `wing` (nothing is posted there for a wing) and the hour's count the
 * org's.
 */
export type ReachView = Pick<EamReach, 'push' | 'nets' | 'noPushNoNet' | 'overCap' | 'sentLastHour'> & {
    discord: EamReach['discord'] | { state: 'wing' };
};

/** The wing side as a ReachView, or null when the wing was not counted. */
export function wingView(reach: EamReach): ReachView | null {
    const w = reach.wing;
    if (!w || w.state !== 'ready') return null;
    return { push: w.push, nets: w.nets, noPushNoNet: w.noPushNoNet, overCap: w.overCap, sentLastHour: reach.sentLastHour, discord: { state: 'wing' } };
}

/** The kit Reach's tiles: humans per path. Discord has no count before the worker exists, so its figure is "—". */
export function reachChannels(reach: ReachView): { key: string; label: string; count: number }[] {
    const tiles: { key: string; label: string; count: number }[] = [];
    if (reach.push.configured) tiles.push({ key: 'push', label: 'Push device', count: reach.push.people });
    if (reach.nets.state !== 'not_configured') {
        const known = reach.nets.state === 'live' && reach.nets.complete;
        tiles.push({ key: 'net', label: 'On a LiveKit net', count: known && reach.nets.state === 'live' ? reach.nets.people : Number.NaN });
    }
    if (reach.discord.state === 'set') {
        const channel = reach.discord.channelName;
        tiles.push({ key: 'discord', label: channel ? `Discord · #${channel}` : 'Discord', count: Number.NaN });
    }
    return tiles;
}

/**
 * The not-reached line (counted before sending, named only after). Nobody here is "unreachable at
 * all": they still see it when they open the app — or Discord, but only where the message is posted
 * there (a Discord route that is not set up is said under it, and promised nowhere). "Aren't on a
 * net" is said only when every net could be read; otherwise the line claims the push half alone.
 */
export function notReachedLine(reach: ReachView): string | null {
    const n = reach.noPushNoNet;
    if (!(n > 0)) return null;
    const netsKnown = reach.nets.state === 'live' && reach.nets.complete;
    const after = reach.discord.state === 'set'
        ? "They'll see it when they open the app or Discord."
        : "They'll see it when they open the app.";
    if (n === 1) return `1 has no push device${netsKnown ? " and isn't on a net" : ''}. ${after}`;
    return `${grouped(n)} have no push device${netsKnown ? " and aren't on a net" : ''}. ${after}`;
}

/** The lines under a new send's reach: the transport gaps, the net read, the cap, the rate, the floor. */
export function sendNotes(reach: ReachView): string[] {
    const lines: string[] = [];
    if (!reach.push.configured) lines.push("Push isn't set up on this server.");
    if (reach.discord.state === 'wing') lines.push(WING_NOT_POSTED);
    else if (reach.discord.state !== 'set') lines.push("Discord isn't set up for emergency messages.");
    if (reach.nets.state === 'unavailable' || (reach.nets.state === 'live' && !reach.nets.complete)) lines.push("Can't read who's on a net right now.");
    if (reach.overCap > 0) lines.push(`${grouped(reach.overCap)} more are over the ${grouped(EAM_RECIPIENT_CAP)}-person limit and won't get it.`);
    if (reach.sentLastHour >= EAM_RATE_WARN_AT) lines.push(`${grouped(reach.sentLastHour)} sent in the last hour.`);
    lines.push("Can't be muted.");
    return lines;
}

/** The line under a send from a live operation that has allied guests seated on it (null: none, or none asked). */
export function guestReachLine(guests: EamReach['guests']): string | null {
    if (guests === undefined || guests === 0) return null;
    if (guests === 'unavailable') return "Couldn't count the allied guests on this operation.";
    return guests === 1 ? 'Includes 1 allied guest seated on this operation.' : `Includes ${grouped(guests)} allied guests seated on this operation.`;
}

/** A new send's figure: the members, and the operation's allied guests when they were counted. */
export const sendFigureOf = (reach: EamReach): number => reach.recipients + (typeof reach.guests === 'number' ? reach.guests : 0);

/** The merge line: the thread's first-send time, and that nothing rings again. */
export const mergeLine = (hhmm: string): string => `Updates the ${hhmm} message. No new push.`;

/** The stand-down line: the thread's first-send time and how many it goes to (unknown → "the same people"). */
export const standDownLine = (hhmm: string, n: number | null): string =>
    n === null ? `Stands down the ${hhmm} message for the same people.` : `Stands down the ${hhmm} message for the same ${people(n)}.`;

/** The words for a send that failed. A refusal (a 4xx, or a renderable denial) is the server's own words. */
export const NOT_SENT = 'Not sent. Try again.';

export function refusalWords(e: unknown): string {
    if (!isObj(e)) return NOT_SENT;
    const status = typeof e.status === 'number' ? e.status : null;
    const body = isObj(e.body) ? e.body : null;
    const message = body && typeof body.message === 'string' && body.message.trim() !== '' ? body.message.trim() : null;
    if (message === null) return NOT_SENT;
    if (typeof e.code === 'string') return message;
    if (status !== null && status >= 400 && status < 500 && status !== 401) return message;
    return NOT_SENT;
}

// ── Who didn't get it (1d) ───────────────────────────────────────────────────────────────────────

/** The registered status word (lib/statusVocabulary.ts) for each state a not-acknowledged row can be in. */
export const DELIVERY_WORD: Readonly<Record<Exclude<EamDeliveryState, 'acknowledged'>, string>> = {
    not_reached: 'Not reached',
    delivered: 'Delivered only',
    seen: 'Seen',
};

/** One row's "why": what the transports reported, plus "Call them on voice." when they are on a net. No time, no presence. */
export function whyOf(row: EamDeliveryRow): string {
    const code = eamReasonOf({ push: row.push, app: row.app, ackedRev: null });
    const reason = code === null ? '' : EAM_REASONS[code];
    return row.net?.state === 'on' ? `${reason} ${EAM_ON_NET_SUFFIX}`.trim() : reason;
}

/** The "On a net?" cell, for a viewer the server lets read it (`netsReadable`). */
export function netWord(row: EamDeliveryRow): string {
    if (row.net === undefined || row.net.state === 'unknown') return 'Unknown';
    if (row.net.state === 'off') return 'No';
    return row.net.label ? `Yes · ${row.net.label}` : 'Yes';
}

/** The log row's lifecycle word: stood down beats live (a stood-down thread shows for 15 more minutes), then closed. */
export const logStatusWord = (e: Pick<EamLogEntry, 'live' | 'stoodDown'>): 'Stood down' | 'Live' | 'Closed' =>
    e.stoodDown !== null ? 'Stood down' : e.live ? 'Live' : 'Closed';

/** "{41} reached · {31} acknowledged"; a count the server could not take is left out, never shown as 0. */
export function reachedLine(e: Pick<EamLogEntry, 'recipients' | 'acknowledged'>): string {
    const reached = `${grouped(e.recipients)} reached`;
    return e.acknowledged === null ? reached : `${reached} · ${grouped(e.acknowledged)} acknowledged`;
}

/**
 * The transport lines under 1d's header: the Discord post, and pushes that failed — counted only
 * when every not-acknowledged row is on screen (`complete`), never a partial count dressed as the
 * whole.
 */
export function transportLines(eam: Pick<EamLogEntry, 'discord' | 'reach'>, rows: readonly EamDeliveryRow[], complete: boolean): string[] {
    const lines: string[] = [];
    if (eam.reach?.kind === 'wing') lines.push(WING_NOT_POSTED_SENT);
    else if (eam.discord === 'failed') lines.push('Discord post failed.');
    else if (eam.discord === 'not_set' || eam.discord === 'no_bot') lines.push("Discord isn't set up.");
    if (complete) {
        const failed = rows.filter((r) => r.push === 'failed').length;
        if (failed > 0) lines.push(`${grouped(failed)} ${failed === 1 ? 'push' : 'pushes'} failed.`);
    }
    return lines;
}

/** 1d's tail while only the not-reached are shown: "All 3 not reached are named. 5 more: 2 delivered only, 3 seen." */
export function namedTail(counts: Pick<EamDelivery['counts'], 'not_reached' | 'delivered' | 'seen'>): string {
    const n = counts.not_reached;
    const named = n === 1 ? 'The 1 not reached is named.' : `All ${grouped(n)} not reached are named.`;
    const parts = [
        counts.delivered > 0 ? `${grouped(counts.delivered)} delivered only` : null,
        counts.seen > 0 ? `${grouped(counts.seen)} seen` : null,
    ].filter((p): p is string => p !== null);
    const more = counts.delivered + counts.seen;
    return more > 0 ? `${named} ${grouped(more)} more: ${parts.join(', ')}.` : named;
}

/** The footnote under 1d. */
export const DELIVERY_FOOTNOTE = 'Kept 90 days with this message. Only people who can send emergency messages can read it.';

/** 1d for the server's one 404 (missing, another org's, past its 90 days): the server's own words. */
export const DELIVERY_GONE = 'That message is no longer available.';

/** A thread line's word: the first send, an update, the stand-down. */
export const THREAD_LINE_WORD: Readonly<Record<EamLine['kind'], string>> = { send: 'Sent', update: 'Update', stand_down: 'Stood down' };

/** The thread view for the server's one 404: the same words, and why a thread goes (its 90 days). */
export const THREAD_GONE = 'That message is no longer available. Emergency messages are kept for 90 days.';

/** A thread read cut at its line cap: how many of how many are shown, never the cut drawn as the whole. */
export const threadCutLine = (shown: number, total: number): string => `The first ${grouped(shown)} of ${grouped(total)} lines.`;
