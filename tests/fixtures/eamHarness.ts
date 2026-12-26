// The standard org, a notify() stand-in over the fake (it models what notify() decides for a `{
// users }` audience; ids outside the org or departed are dropped, `excludeUserIds` applied; and
// hands `push.onSettled` a report when the test supplies one), and the Discord / LiveKit stand-ins.
// The vi.mock calls stay in each test file (they must be hoisted there); their factories call into
// this module.
import type { EamFakeDb, Row } from './eamDb';
import { ORG, OTHER_ORG, member, seedRoles } from './eamDb';
import type { NotifyInput, NotifyResult } from '../../lib/db/notifications';
import type { PushDeliveryReport } from '../../lib/pushOutcome';

export interface NotifyCall { input: NotifyInput; recipientIds: number[] }

export interface Harness {
    db: EamFakeDb;
    notified: NotifyCall[];
    /** Thrown by the next notify() call (once), when set. */
    notifyThrows: Error | null;
    /** The transport's report for a chunk, when the test wants `onSettled` to run. */
    report: ((ids: number[]) => PushDeliveryReport) | null;
    settled: Array<Promise<void>>;
    discordSends: Array<{ channelId: string; payload: Record<string, unknown> }>;
    discordEdits: Array<{ channelId: string; messageId: string; payload: Record<string, unknown> }>;
    discordSend: (channelId: string, payload: Record<string, unknown>) => Promise<{ messageId?: string; error?: string }>;
    discordEdit: () => Promise<{ ok: boolean; error?: string }>;
    guildChannels: { channels: Array<{ id: string; name: string; type: number; parentId: string | null; position: number }>; error?: string; guildId: string | null; guildName: string | null };
    secrets: Record<string, string | null>;
    carrier: unknown;
    rooms: Array<{ name: string; numParticipants: number }> | Error;
    participants: Record<string, Array<{ identity: string; name?: string }> | Error>;
}

export const DISCORD_CHANNEL = '100000000000000001';
export const DISCORD_MESSAGE = '300000000000000001';

export function freshHarness(db: EamFakeDb): Harness {
    return {
        db,
        notified: [],
        notifyThrows: null,
        report: null,
        settled: [],
        discordSends: [],
        discordEdits: [],
        discordSend: async () => ({ messageId: DISCORD_MESSAGE }),
        discordEdit: async () => ({ ok: true }),
        guildChannels: { channels: [{ id: DISCORD_CHANNEL, name: 'ops-alerts', type: 0, parentId: null, position: 1 }], guildId: 'g', guildName: 'G' },
        secrets: { DISCORD_BOT_TOKEN: 'bot-token' },
        carrier: { state: 'unconfigured' },
        rooms: [],
        participants: {},
    };
}

/** notify() as the EAM relies on it, over the fake's users. */
export async function fakeNotify(h: Harness, input: NotifyInput): Promise<NotifyResult> {
    if (h.notifyThrows) { const e = h.notifyThrows; h.notifyThrows = null; throw e; }
    if (!('users' in input.to)) throw new Error('fakeNotify: the EAM names its recipients');
    const excluded = new Set(input.excludeUserIds ?? []);
    const live = new Set((h.db.tables.users ?? [])
        .filter((u) => u.organization_id === input.organizationId && (u.deleted_at === null || u.deleted_at === undefined))
        .map((u) => Number(u.id)));
    const recipientIds = input.to.users.filter((id) => live.has(id) && !excluded.has(id));
    h.notified.push({ input, recipientIds });
    const push = input.push;
    if (push && h.report && push.onSettled) {
        const run = Promise.resolve(push.onSettled(h.report(recipientIds))).then(() => undefined);
        h.settled.push(run);
    }
    return { recipientIds, notificationIds: recipientIds.map((id) => 10_000 + id) };
}

/**
 * The standard org (tests/fixtures/eamDb.ts seedRoles):
 *   1  Kael        Dispatcher (13)  — the sender in most tests
 *   2-6            Members (12)
 *   7  Clara       Client (11, drifted into user:receive:eam)       — never a recipient
 *   8  Gone        Member, departed                                  — never a recipient
 *   9  Banned      Member, banned with no end                        — never a recipient
 *   10 Lifted      Member, ban lifted                                — a recipient
 *   11 Ops         Ops Lead (15, operations:view)                    — a recipient
 *   12 Cmdr        "Commander" (16, no permission)                   — never a recipient
 *   13 Teach       Instructor (17, academy:manage → the ladder)      — a recipient
 *   14 Ada         Admin (14)                                        — a recipient
 *   15 Ex          Member, banned until yesterday (expired)          — a recipient
 * OTHER_ORG: 30 (its Member) and 31 (on ORG's Member role id 12 by a stray row) — never recipients.
 */
export const RECIPIENTS = [2, 3, 4, 5, 6, 10, 11, 13, 14, 15];
export function seedOrg(db: EamFakeDb, nowMs: number = Date.now()): void {
    seedRoles(db);
    const day = 86_400_000;
    db.tables.organizations = [{ id: ORG, name: 'Night Owls Org' }, { id: OTHER_ORG, name: 'Them' }];
    db.tables.users = [
        member(1, 13, 'kael-discord', { display_name: 'Kael' }),
        member(2, 12, 'Wren'), member(3, 12, 'Ash'), member(4, 12, 'Bo'), member(5, 12, 'Cy'), member(6, 12, 'Dee'),
        member(7, 11, 'Clara'),
        member(8, 12, 'Gone', { deleted_at: new Date(nowMs - day).toISOString() }),
        member(9, 12, 'Banned'),
        member(10, 12, 'Lifted'),
        member(11, 15, 'Ops'),
        member(12, 16, 'Cmdr'),
        member(13, 17, 'Teach'),
        member(14, 14, 'Ada'),
        member(15, 12, 'Ex'),
        { ...member(30, 21, 'Other'), organization_id: OTHER_ORG },
        { ...member(31, 12, 'Stray'), organization_id: OTHER_ORG },
    ];
    db.tables.organization_bans = [
        { id: 1, organization_id: ORG, user_id: 9, lifted_at: null, expires_at: null },
        { id: 2, organization_id: ORG, user_id: 10, lifted_at: new Date(nowMs - day).toISOString(), expires_at: null },
        { id: 3, organization_id: ORG, user_id: 15, lifted_at: null, expires_at: new Date(nowMs - day).toISOString() },
        { id: 4, organization_id: OTHER_ORG, user_id: 2, lifted_at: null, expires_at: null },
    ];
    db.tables.settings = [
        { organization_id: ORG, key: 'brandingConfig', value: { name: 'Night Owls' } },
        { organization_id: ORG, key: 'discordConfig', value: { eamChannelId: DISCORD_CHANNEL } },
    ];
    db.tables.synced_discord_roles = [
        { id: '200000000000000001', organization_id: ORG, name: 'Pilots' },
        { id: '200000000000000002', organization_id: OTHER_ORG, name: 'Theirs' },
    ];
    db.tables.push_subscriptions = [{ id: 1, user_id: 2 }, { id: 2, user_id: 2 }, { id: 3, user_id: 3 }, { id: 4, user_id: 7 }];
    db.tables.eam_messages = [];
    db.tables.eam_recipients = [];
}

/** The org's heads, oldest first. */
export const heads = (db: EamFakeDb): Row[] =>
    (db.tables.eam_messages ?? []).filter((r) => r.head_id === null || r.head_id === undefined)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

/** A head's recipient rows, by member id. */
export const recipientsOf = (db: EamFakeDb, headId: unknown): Row[] =>
    (db.tables.eam_recipients ?? []).filter((r) => r.eam_id === headId).sort((a, b) => Number(a.user_id) - Number(b.user_id));

/** The event payloads emitted on a channel. */
export const emitted = (db: EamFakeDb, event: string) => db.broadcasts.filter((b) => b.event === event);

/** A uuid for a request id. */
export const rid = (n: number): string => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
