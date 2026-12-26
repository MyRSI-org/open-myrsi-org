/**
 * The emergency action message's pure half. One module owns every word, list, limit and
 * derivation an EAM is made of, so the server (lib/db/eam.ts, api/actions/eam.ts), the push
 * transport, the service worker and the client (the composer, the takeover, the band, the
 * delivery table) cannot drift apart.
 *
 *   - who may send and who receives (the permission strings and the receive set, ladder-aware);
 *   - the six templates and their words.
 *   - the message rule: 140 characters counted as Postgres counts them (code points),
 *     whitespace collapsed, never truncated.
 *   - the clocks: the 10-minute merge, the 30-second in-flight guard, live for 3 hours after
 *     the last line or 15 minutes after a stand-down.
 *   - what a member's screen shows for a live thread (takeover, band or nothing);
 *   - a recipient's delivery state, in the SAME order as 013's generated `state_rank`, and the
 *     reason words of "Who didn't get it".
 *   - the wire names: actions, subsets, the realtime event, the 1c address, the push tag and the
 *     service worker's message.
 *
 * Plain module, type-only imports from types.ts, so it compiles under both tsconfigs.
 */
import type { LiveEam } from '../types.js';
import type { PushUserOutcome } from './pushOutcome.js';
import { grantsSatisfying } from './permissionHolders.js';
import { STAFF_VIEW_PERMS } from './staffPerms.js';

// ── Who sends, who receives ────────────────────────────────────────────────────────────────────

/** The one sender permission. Label "Send an emergency message". */
export const EAM_SEND_PERMISSION = 'admin:broadcast:eam';

/** The receive permission every Member and Dispatcher is seeded with. */
export const EAM_RECEIVE_PERMISSION = 'user:receive:eam';

/**
 * Every grant that makes a role receive emergency messages: `user:receive:eam`, or any staff view
 * permission (lib/staffPerms.ts), each with the grants that satisfy it on the implication ladder
 * (grantsSatisfying). Deduplicated, first occurrence kept. This is the `{ anyOf }` match the
 * recipient snapshot resolves role ids with (lib/db/permissionHolders.ts rolesHoldingPermission),
 * so the roles that receive and `canReceiveEam` give one answer.
 */
export const EAM_RECEIVE_GRANTS: readonly string[] = [
    ...new Set([EAM_RECEIVE_PERMISSION, ...STAFF_VIEW_PERMS].flatMap((p) => grantsSatisfying(p))),
];

/**
 * Does a member holding `permissions` receive emergency messages? Equal, for every permission set,
 * to the rule the 16.0 code used (`hasAnyStaffViewPerm(p) || p.includes('user:receive:eam')`):
 * both are "some held grant is in one fixed set", and the sets are the same (pinned in
 * tests/eamPure.test.ts over the whole catalogue and every seeded role). A Client fails it by
 * construction, and the snapshot also refuses the Client role by its id.
 */
export function canReceiveEam(permissions: readonly string[] | null | undefined): boolean {
    if (!permissions || permissions.length === 0) return false;
    return EAM_RECEIVE_GRANTS.some((g) => permissions.includes(g));
}


/** `eam_messages.kind`: a thread's first send (the head), a later line, the stand-down. */
export const EAM_LINE_KINDS = ['send', 'update', 'stand_down'] as const;
export type EamLineKind = typeof EAM_LINE_KINDS[number];

/** Who a head reaches (045's eam_messages_reach_check): everyone, or the sender's unit and those under it. */
export const EAM_REACHES = ['org', 'wing'] as const;
export type EamReachKind = typeof EAM_REACHES[number];
/** A wing head's unit when it is no longer there (its delete emptied `reach_unit_id`; the head stays a wing's). */
export const EAM_FORMER_UNIT = 'A former unit';

/** `eam_messages.template_key`: the six templates, all present tense. */
export const EAM_TEMPLATE_KEYS = ['rtb', 'abort', 'regroup', 'medical', 'hostile', 'stand_down'] as const;
export type EamTemplateKey = typeof EAM_TEMPLATE_KEYS[number];

/**
 * `eam_recipients.push`: pending until the transport reports; then accepted (the service took it),
 * no_device (nothing to send to), gone (every subscription expired and this send removed them),
 * failed, or unknown (the subscription read failed: the transport could not tell).
 */
export const EAM_PUSH_STATES = ['pending', 'accepted', 'no_device', 'gone', 'failed', 'unknown'] as const;
export type EamPushState = typeof EAM_PUSH_STATES[number];

/** `eam_recipients.app`: the app's own receipts, upgrade only. Seen = visible, focused, takeover drawn. */
export const EAM_APP_STATES = ['none', 'delivered', 'seen'] as const;
export type EamAppState = typeof EAM_APP_STATES[number];

/** `eam_messages.discord_outcome`: the head's Discord post. */
export const EAM_DISCORD_OUTCOMES = ['posted', 'failed', 'not_set', 'no_bot'] as const;
export type EamDiscordOutcome = typeof EAM_DISCORD_OUTCOMES[number];

/** `eam_messages.discord_ping`: one of these words, or a role snowflake (EAM_DISCORD_ROLE_RE). */
export const EAM_DISCORD_PING_WORDS = ['none', 'here', 'everyone'] as const;
export type EamDiscordPingWord = typeof EAM_DISCORD_PING_WORDS[number];
/** The role-id shape 013 stores (17-20 digits: the CHECK is never stricter than DISCORD_SNOWFLAKE_RE). */
export const EAM_DISCORD_ROLE_RE = /^[0-9]{17,20}$/;
export const isEamDiscordPing = (v: unknown): v is string =>
    typeof v === 'string' && ((EAM_DISCORD_PING_WORDS as readonly string[]).includes(v) || EAM_DISCORD_ROLE_RE.test(v));

const inList = <T extends string>(list: readonly T[], v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v);

export const isEamLineKind = (v: unknown): v is EamLineKind => inList(EAM_LINE_KINDS, v);
export const isEamTemplateKey = (v: unknown): v is EamTemplateKey => inList(EAM_TEMPLATE_KEYS, v);
export const isEamPushState = (v: unknown): v is EamPushState => inList(EAM_PUSH_STATES, v);
export const isEamAppState = (v: unknown): v is EamAppState => inList(EAM_APP_STATES, v);
export const isEamDiscordOutcome = (v: unknown): v is EamDiscordOutcome => inList(EAM_DISCORD_OUTCOMES, v);

/** A thread id (`eam_messages.id`): a uuid, any case. The `?id=` of `eam_live` / `eam_delivery`, the 1c address. */
export const EAM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isEamId = (v: unknown): v is string => typeof v === 'string' && EAM_ID_RE.test(v);

// ── The templates ("Fill it in for me") ───────────────────────────────────────

/** `chip` is the button's words; `text` is what it writes into the field, editable after. */
export interface EamTemplate { key: EamTemplateKey; chip: string; text: string }

export const EAM_TEMPLATE_BY_KEY: Readonly<Record<EamTemplateKey, EamTemplate>> = {
    rtb: { key: 'rtb', chip: 'Break off and RTB', text: 'Break off and RTB. ' },
    abort: { key: 'abort', chip: 'Abort the operation', text: 'Abort the operation. ' },
    regroup: { key: 'regroup', chip: 'Regroup on me', text: 'Regroup on me at ' },
    medical: { key: 'medical', chip: 'Medical, all hands', text: 'Medical, all hands. ' },
    hostile: { key: 'hostile', chip: 'Hostile contact', text: 'Hostile contact at ' },
    stand_down: { key: 'stand_down', chip: 'Stand down', text: 'Stand down. ' },
};

/** The six, in chip order. The Stand down chip shows only while a message is live, and calls the stand-down action. */
export const EAM_TEMPLATES: readonly EamTemplate[] = EAM_TEMPLATE_KEYS.map((k) => EAM_TEMPLATE_BY_KEY[k]);

/** What a template writes into the field. */
export const applyTemplate = (key: EamTemplateKey): string => EAM_TEMPLATE_BY_KEY[key].text;

/**
 * The template a message still starts with, or null once its words were edited away: what the send
 * records as `templateKey`. The template's words must stand whole at the start (followed by a space
 * or nothing), so "Regroup on me atom" is not "Regroup on me at".
 */
export function templateKeyOf(body: string): EamTemplateKey | null {
    const text = body.replace(/\s+/gu, ' ').trim();
    for (const t of EAM_TEMPLATES) {
        const head = t.text.trim();
        if (text === head || text.startsWith(`${head} `)) return t.key;
    }
    return null;
}

// ── The message ───────────────────────────────────────────────────────────────────────

/** 140 characters, counted in code points: what Postgres `char_length` counts (013's body CHECK). */
export const EAM_BODY_MAX = 140;

/** A message's length as the database counts it (an emoji is one, not two UTF-16 units). */
export const eamBodyLength = (body: string): number => [...body].length;

export type EamBodyRefusal = 'empty' | 'too_long' | 'control';

/** The words for each refusal, the server's 400 and the composer's alike. */
export const EAM_BODY_REFUSALS: Readonly<Record<EamBodyRefusal, string>> = {
    empty: 'Write the message first.',
    too_long: `Keep it to ${EAM_BODY_MAX} characters.`,
    control: 'It has a hidden character. Type it again.',
};

// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/u;
/** A lone surrogate: not a character, and not storable as UTF-8. Paired ones are an astral character. */
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/u;

/**
 * The one message rule, run by the composer and again by the server before anything is written:
 * every run of whitespace (newlines and tabs included) becomes one space, the ends are trimmed, a
 * control character or a lone surrogate is refused, and over 140 characters is refused. NEVER
 * truncates: a long message is sent back to the sender, not cut short ("typing a sentence under
 * pressure is how the wrong one gets sent"). Anything but a string is `empty`.
 */
export function normaliseEamBody(raw: unknown):
    | { ok: true; body: string }
    | { ok: false; reason: EamBodyRefusal } {
    if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
    const body = raw.replace(/\s+/gu, ' ').trim();
    if (body.length === 0) return { ok: false, reason: 'empty' };
    if (CONTROL_RE.test(body) || LONE_SURROGATE_RE.test(body)) return { ok: false, reason: 'control' };
    if (eamBodyLength(body) > EAM_BODY_MAX) return { ok: false, reason: 'too_long' };
    return { ok: true, body };
}

/** A sentence ends at . ! or ? followed by whitespace or the end (so "3.5 km" is one sentence). */
const SENTENCE_END = /[.!?](?=\s|$)/u;

/** The headline (the first sentence, its stop kept) and the rest, which sits under it. */
export function eamBodyParts(body: string): { headline: string; rest: string } {
    const text = body.trim();
    const m = SENTENCE_END.exec(text);
    if (!m) return { headline: text, rest: '' };
    const cut = m.index + 1;
    return { headline: text.slice(0, cut), rest: text.slice(cut).trim() };
}

/** Up to the first full stop: the takeover's large line, the log's row, the band's line. */
export const eamHeadline = (body: string): string => eamBodyParts(body).headline;

// ── The clocks ───────────────────────────────────────────────

/** A second send within ten minutes of the FIRST send updates the thread. */
export const EAM_MERGE_MS = 600_000;
/** A thread whose fan-out has not finished is merged into for 30 seconds only (a send still in flight). */
export const EAM_INFLIGHT_MS = 30_000;
/** Live for three hours after the last line (one duty shift)… */
export const EAM_LIVE_MS = 3 * 3_600_000;
/** …or fifteen minutes after a stand-down, whichever applies. */
export const EAM_STOOD_DOWN_SHOW_MS = 900_000;
/** The log and its delivery rows, 90 days from the first send. */
export const EAM_RETENTION_DAYS = 90;
/** Three sent in the last hour warns the sender, and never blocks. */
export const EAM_RATE_WARN_AT = 3;
/** No tone for a message first seen more than ten minutes after it rang. */
export const EAM_TONE_FRESH_MS = 600_000;
/** The push's time to live: an EAM older than ten minutes is not worth delivering. */
export const EAM_PUSH_TTL_S = 600;
/**
 * The most members one EAM is written for: lib/db/users.ts ROSTER_CAP, restated here because that
 * module is server-only (tests/eamPure.test.ts holds the two equal). The recipient snapshot is taken
 * in SQL from role ids, so no 2,000-holder or 1,000-row cap applies below this; the excess is
 * counted (`over_cap`) and said, never silent.
 */
export const EAM_RECIPIENT_CAP = 10_000;
/** The newest lines a live read carries. */
export const EAM_LIVE_LINES_MAX = 20;
/** The most lines the thread view reads, under PostgREST's 1,000-row cut; a longer thread says how many it shows. */
export const EAM_THREAD_LINES_MAX = 500;

/** The clocks in seconds, as `eam_send` / `eam_stand_down` take them. */
export const EAM_MERGE_SECS = EAM_MERGE_MS / 1000;
export const EAM_INFLIGHT_SECS = EAM_INFLIGHT_MS / 1000;
export const EAM_LIVE_SECS = EAM_LIVE_MS / 1000;

/** What decides whether a thread is live: the head's last line, and its stand-down if any (ISO times). */
export interface EamLiveClock { lastLineAt: string; stoodDownAt: string | null }

/**
 * Is the thread live at `nowMs`? Stood down: for 15 minutes after the stand-down. Otherwise: for
 * 3 hours after its last line. A time that does not parse is not live (never a guessed "live").
 * The bounds are strict, as `eam_stand_down`'s `last_line_at > now() - p_live_secs` is.
 */
export function eamIsLive(head: EamLiveClock, nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    if (head.stoodDownAt !== null) {
        const at = Date.parse(head.stoodDownAt);
        return Number.isFinite(at) && nowMs < at + EAM_STOOD_DOWN_SHOW_MS;
    }
    const last = Date.parse(head.lastLineAt);
    return Number.isFinite(last) && nowMs < last + EAM_LIVE_MS;
}

export type EamSurface = 'takeover' | 'band' | 'none';

/**
 * What a member's screen shows for one thread:
 *   none      the thread is not live (the server's answer, or the clock has run out since);
 *   takeover  they have not acknowledged it and did not send it; or it was stood down at a
 *             revision above the one they acknowledged; band otherwise while live:
 *             acknowledged, or their own message. A merge (an update line) never re-opens a
 *             takeover: an acknowledged member keeps the band.
 */
export function eamSurfaceFor(live: LiveEam, nowMs: number): EamSurface {
    const clock: EamLiveClock = { lastLineAt: live.updatedAt, stoodDownAt: live.stoodDown?.at ?? null };
    if (!live.live || !eamIsLive(clock, nowMs)) return 'none';
    const acked = live.you.ackedRev;
    if (live.stoodDown !== null && (acked === null || live.stoodDown.rev > acked)) return 'takeover';
    if (acked === null && !live.you.sender) return 'takeover';
    return 'band';
}

const CLOCKS = new Map<string, Intl.DateTimeFormat>();

/**
 * A time as every EAM sentence says it; 24-hour, in the reader's timezone (`20:14`, or `20:14:02` with
 * seconds), whatever date format the reader picked elsewhere. The takeover, the band, the card, the
 * composer's lines, "who didn't get it" and the stand-down push all use it, so one message is never
 * named by two clocks on one screen. No zone (or one the runtime does not know): the runtime's own
 * zone, as lib/time.ts does. '—' for nothing. Moved here from contexts/EamContext.tsx so the server's
 * push and the client's screens share it.
 */
export function eamClock(iso: string | null | undefined, timezone?: string | null, seconds = false): string {
    const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) return '·';
    const tz = typeof timezone === 'string' && timezone.trim() !== '' ? timezone.trim() : undefined;
    const key = `${tz ?? ''}|${seconds ? 's' : 'm'}`;
    let fmt = CLOCKS.get(key);
    if (!fmt) {
        try {
            fmt = new Intl.DateTimeFormat('en-GB', {
                timeZone: tz, hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23',
            });
        } catch {
            // An unknown zone in a member's preference: the runtime's own zone rather than nothing.
            fmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23' });
        }
        CLOCKS.set(key, fmt);
    }
    return fmt.format(ms);
}

// ── Delivery: states, the order, the reasons ─────────────────────────────

/** One recipient's standing, strongest first: what "Who didn't get it" counts and sorts by. */
export const EAM_DELIVERY_STATES = ['acknowledged', 'seen', 'delivered', 'not_reached'] as const;
export type EamDeliveryState = typeof EAM_DELIVERY_STATES[number];

/**
 * The same order as 013's stored generated column `eam_recipients.state_rank`: 3 acknowledged,
 * 2 seen, 1 delivered (the app's receipt or a push the service accepted), 0 not reached. The
 * delivery table keysets on (state_rank, user_id), not reached first.
 */
export const EAM_DELIVERY_STATE_RANK: Readonly<Record<EamDeliveryState, 0 | 1 | 2 | 3>> = {
    not_reached: 0, delivered: 1, seen: 2, acknowledged: 3,
};

export interface EamRecipientStates { push: EamPushState; app: EamAppState; ackedRev: number | null }

/** acknowledged > seen > delivered (app delivered OR push accepted) > not_reached — exactly state_rank's CASE. */
export function eamDeliveryStateOf(r: EamRecipientStates): EamDeliveryState {
    if (r.ackedRev !== null) return 'acknowledged';
    if (r.app === 'seen') return 'seen';
    if (r.app === 'delivered' || r.push === 'accepted') return 'delivered';
    return 'not_reached';
}

/**
 * A member's push state from the transport's report: unread (the subscription read failed) or no
 * entry → unknown; no subscription → no_device; any accepted → accepted; every subscription gone
 * → gone; any failure → failed; a tuple that does not add up → unknown (never a guessed answer).
 */
export function eamPushStateOf(outcome?: PushUserOutcome, unread?: boolean): EamPushState {
    if (unread === true || outcome === undefined) return 'unknown';
    if (outcome.devices === 0) return 'no_device';
    if (outcome.accepted > 0) return 'accepted';
    if (outcome.gone === outcome.devices) return 'gone';
    if (outcome.failed > 0) return 'failed';
    return 'unknown';
}

/**
 * The reason codes of "Who didn't get it". Each says what the transports reported and nothing
 * more: no presence ("the app wasn't open" is not knowable), no time.
 */
export const EAM_REASON_CODES = [
    'seen', 'app_delivered', 'push_accepted', 'no_device', 'gone', 'push_failed', 'push_unknown', 'push_pending',
] as const;
export type EamReasonCode = typeof EAM_REASON_CODES[number];

export const EAM_REASONS: Readonly<Record<EamReasonCode, string>> = {
    seen: 'Saw it in an open tab. Not acknowledged.',
    app_delivered: 'Their app got it. No sign they saw it.',
    push_accepted: 'Push accepted. No sign they saw it.',
    no_device: 'No push device.',
    gone: 'Their push device had expired. This send removed it.',
    push_failed: 'Push failed.',
    push_unknown: "Couldn't check their push devices.",
    push_pending: 'No push result.',
};

/** Added after the reason, only for a `radio:manage` holder, only while live, when the member is on a net. */
export const EAM_ON_NET_SUFFIX = 'Call them on voice.';

/** The reason a not-yet-acknowledged member is listed for; null for an acknowledged one (never listed). */
export function eamReasonOf(r: EamRecipientStates): EamReasonCode | null {
    if (r.ackedRev !== null) return null;
    if (r.app === 'seen') return 'seen';
    if (r.app === 'delivered') return 'app_delivered';
    switch (r.push) {
        case 'accepted': return 'push_accepted';
        case 'no_device': return 'no_device';
        case 'gone': return 'gone';
        case 'failed': return 'push_failed';
        case 'unknown': return 'push_unknown';
        case 'pending': return 'push_pending';
    }
}

// ── The wire ────────────────────────────────────────────────────────────────────────────────────

/** Every EAM action sits in `broadcast:`. */
export const EAM_ACTIONS = {
    send: 'broadcast:eam',
    reach: 'broadcast:eam_reach',
    standDown: 'broadcast:eam_stand_down',
    ack: 'broadcast:eam_ack',
    receipt: 'broadcast:eam_receipt',
} as const;

/**
 * The push's Acknowledge button (Android and desktop; iPhone draws no action buttons). The push's data carries the
 * thread and the revision it rang at; the service worker (api/sw.ts) posts `broadcast:eam_ack` with them, same-origin
 * with the session cookie, and opens the app when that does not land.
 */
export const EAM_PUSH_ACK_ACTION = 'eam-ack';
export const EAM_PUSH_ACK_WORDS = 'Acknowledge';

/** The read subsets (all Client-denied; `eam_log`, `eam_delivery` and `eam_thread` on `admin:broadcast:eam`). */
export const EAM_SUBSETS = { live: 'eam_live', log: 'eam_log', delivery: 'eam_delivery', thread: 'eam_thread' } as const;

/** The base-channel realtime event; its payload is `{ eamId, rev }` only (types.ts EamUpdateSignal). */
export const EAM_UPDATE_EVENT = 'eam_update';

/** One notification tag per thread: a second thread never replaces the first on a device; a stand-down replaces its own. */
export const eamPushTag = (headId: string): string => `eam-${headId}`;

/** The service worker's message to every open window of the origin when an EAM push arrives or is clicked. */
export const EAM_SW_MESSAGE = 'myrsi:eam';

/** The 1c address every EAM link and push url uses (lib/addressable.ts resolves the `eam` kind). */
export const eamAddress = (headId: string): string => `?eam=${headId}`;
