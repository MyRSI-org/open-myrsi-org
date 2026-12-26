// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// The comms_log_mirror job, lib/db/sweeps/commsLogMirror.ts, on the voice fixture with the real writer, Discord at the fetch.
//   - one message per operation net session, edited in place as it grows; past 1,900 characters a new message, the old one kept;
//   - only an operation's net: a standing net, a unit's or a request's never; a classified or joint operation never; off until a log
//     channel is named and while the bot is off;
//   - every post and edit mentions nobody;
//   - an edit Discord refused is the same edit next minute, never a second message; two replicas post once;
//   - a session closes 15 quiet minutes after its net empties, not while someone is on it.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : null) }));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { logComms } = await import('../lib/db/commsLog');
const { runCommsLogMirror, takeBackOperationMirror, MIRROR_SPLIT_AT, SESSION_QUIET_MS, MIRROR_CLAIM_MS } = await import('../lib/db/sweeps/commsLogMirror');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, OP_SECRET, M, isoIn, seedWorld, seedLease } = W;

const LOG_CH = '700000000000000099';
const OP_ROOM = `op-radio-${OP_LIVE}`;
let nextId = 600000000000000001n;
const posts = () => discord.sent().filter((r) => r.method === 'POST' && r.path === `/channels/${LOG_CH}/messages`);
const edits = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path.startsWith(`/channels/${LOG_CH}/messages/`));
const contentOf = (r: { body: unknown }) => String((r.body as { content?: unknown }).content);
const sessions = (): Row[] => h.db.tables.comms_log_sessions ?? [];
let editStatus = 200;
/** Run inside Discord's answer to each call, by method: what changes in the app while a run is posting. */
let duringCall: ((method: string) => void) | null = null;
/** What Discord shows of each message, by id. */
const shown = new Map<string, string>();
/** Messages Discord will not delete (403). */
const keepOnDelete = new Set<string>();

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    discord.clear();
    editStatus = 200;
    duringCall = null;
    shown.clear();
    keepOnDelete.clear();
    // Discord keeps what it was sent: a post's text, then each edit's, and shows it back (the mirror adds to what is shown).
    discord.on(
        route('POST', /^\/channels\/\d+\/messages$/, (req) => {
            duringCall?.('POST');
            const id = String(nextId++);
            shown.set(id, contentOf(req));
            return { status: 200, json: { id } };
        }),
        route('PATCH', /^\/channels\/\d+\/messages\/\d+$/, (req) => {
            if (editStatus !== 200) return { status: editStatus, json: { code: 0 } };
            shown.set(req.path.split('/').at(-1)!, contentOf(req));
            return { status: 200, json: { id: 'x' } };
        }),
        route('DELETE', /^\/channels\/\d+\/messages\/\d+$/, (req) => {
            const id = req.path.split('/').at(-1)!;
            if (keepOnDelete.has(id)) return { status: 403, json: { code: 50013 } };
            shown.delete(id);
            return { status: 204 };
        }),
        route('GET', /^\/channels\/\d+\/messages\/\d+$/, (req) => {
            duringCall?.('GET');
            const text = shown.get(req.path.split('/').at(-1)!);
            return text === undefined ? { status: 404, json: { code: 10008 } } : { status: 200, json: { id: 'x', content: text } };
        }),
    );
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    for (const op of h.db.tables.operations) op.is_joint = false;
    h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value: { commsLogChannelId: LOG_CH } });
    h.db.tables.comms_discord_links = [{ organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: isoIn(0), guild_id: '900000000000000001', keep_op_channels: false, application_id: '800000000000000001', updated_at: isoIn(0) }];
});

const join = (room: string, who: number, nowMs = Date.now()) => logComms(ORG, { kind: 'joined', room, subjectId: who, listen: 'talk' }, nowMs);

describe('one message per operation net session', () => {
    it('posts once, then edits the same message as the session grows; mentioning nobody', async () => {
        expect(CRON_JOBS.comms_log_mirror).toMatchObject({ schedule: '* * * * *', intervalSeconds: 60 });
        await join(OP_ROOM, M.onDuty);
        await runCommsLogMirror();
        expect(posts()).toHaveLength(1);
        expect(contentOf(posts()[0])).toMatch(/^Comms log · Op Nightfall\n<t:\d+:T> NET OPENED Op Nightfall opened by Chen\n<t:\d+:T> JOINED Chen joined Op Nightfall$/);
        await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: 'Hold at Yela.' }, Date.now() + 1000);
        await runCommsLogMirror(Date.now() + 61_000);
        expect(posts()).toHaveLength(1);
        expect(edits()).toHaveLength(1);
        expect(contentOf(edits()[0])).toContain('ALL STATIONS "Hold at Yela." Kael to Op Nightfall · 1 reached');
        for (const r of [...posts(), ...edits()]) expect((r.body as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
        // Nothing new: nothing sent.
        await runCommsLogMirror(Date.now() + 122_000);
        expect(posts()).toHaveLength(1);
        expect(edits()).toHaveLength(1);
    });

    it('past 1,900 characters the next lines start a new message; the old one keeps its lines', async () => {
        await join(OP_ROOM, M.onDuty);
        for (let i = 0; i < 40; i++) await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: `Call number ${i} on the net, all stations hold position now please.` }, Date.now() + i);
        await runCommsLogMirror();
        expect(posts().length).toBeGreaterThanOrEqual(2);
        for (const p of posts()) expect(contentOf(p).length).toBeLessThanOrEqual(MIRROR_SPLIT_AT);
        const all = posts().map(contentOf).join('\n');
        for (let i = 0; i < 40; i++) expect(all).toContain(`Call number ${i} on the net`);
        const session = sessions()[0];
        expect(session.discord_message_id).toBe(String(nextId - 1n));
    });

    it('never a standing net, a unit\'s or a request\'s; never a classified or a joint operation', async () => {
        await join('radio-ops', M.onDuty);
        await join('radio-unit-10', M.onDuty);
        await logComms(ORG, { kind: 'client_on', room: 'radio-req-SR-OPEN01' });
        await join(`op-radio-${OP_SECRET}`, M.cleared);
        await runCommsLogMirror();
        expect(posts()).toHaveLength(0);
        h.db.tables.operations.find((o) => o.id === OP_LIVE)!.is_joint = true;
        await join(OP_ROOM, M.onDuty);
        await runCommsLogMirror();
        h.db.tables.operations.find((o) => o.id === OP_LIVE)!.is_joint = false;
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: W.OTHER, accepted: true }];
        await runCommsLogMirror();
        expect(discord.sent()).toHaveLength(0);
    });

    it('off until a log channel is named, and while the bot is off', async () => {
        await join(OP_ROOM, M.onDuty);
        h.db.tables.comms_discord_links[0].enabled = false;
        await runCommsLogMirror();
        h.db.tables.comms_discord_links[0].enabled = true;
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        cache.clear();
        await runCommsLogMirror();
        expect(discord.sent()).toHaveLength(0);
    });
});

describe('only an operation a plain member reads in full is posted', () => {
    // The log channel's readers include guild members off the roster and Clients.
    const nightOn = async (opId: string) => {
        const now = Date.now();
        await logComms(ORG, { kind: 'joined', room: `op-radio-${opId}`, subjectId: M.cleared, listen: 'talk' }, now);
        await logComms(ORG, { kind: 'all_stations', room: `op-radio-${opId}`, actorId: M.cleared, reached: 3, words: 'Hit the depot at 2200.' }, now + 1000);
        await runCommsLogMirror(now + 20_000);
    };

    it('a PIN operation (is_special) is never posted: not its name, who was on it or the words', async () => {
        const PIN = '88888888-8888-4888-8888-888888888888';
        h.db.tables.operations.push({ id: PIN, organization_id: ORG, name: 'Op Ghost Rider', status: 'Active', owner_id: null, clearance_level: 0, is_special: true, is_joint: false, active_start_time: isoIn(-3_600_000) });
        await nightOn(PIN);
        expect(h.db.tables.comms_log.filter((r) => r.operation_id === PIN)).toHaveLength(3);
        expect(discord.sent()).toHaveLength(0);
    });

    it('a draft (Planning) is never posted', async () => {
        const DRAFT = '99999999-9999-4999-8999-999999999999';
        h.db.tables.operations.push({ id: DRAFT, organization_id: ORG, name: 'Op Quiet Harbour', status: 'Planning', owner_id: null, clearance_level: 0, is_special: false, is_joint: false, active_start_time: null });
        await nightOn(DRAFT);
        expect(h.db.tables.comms_log.filter((r) => r.operation_id === DRAFT)).toHaveLength(3);
        expect(discord.sent()).toHaveLength(0);
    });

    it('the same night on a plain Active operation is posted (the refusals above are the PIN and the draft, nothing else)', async () => {
        const PLAIN = '77777777-7777-4777-8777-777777777777';
        h.db.tables.operations.push({ id: PLAIN, organization_id: ORG, name: 'Op Open Road', status: 'Active', owner_id: null, clearance_level: 0, is_special: false, is_joint: false, active_start_time: isoIn(-3_600_000) });
        await nightOn(PLAIN);
        expect(posts()).toHaveLength(1);
        expect(contentOf(posts()[0])).toContain('ALL STATIONS "Hit the depot at 2200." Rho to Op Open Road');
    });
});

describe('a claim is timed from when it is taken', () => {
    it('a session claimed late in a long run is still held MIRROR_CLAIM_MS from its claim, so the next run cannot take it mid-post', async () => {
        const SECOND = '55555555-5555-4555-8555-555555555555';
        h.db.tables.operations.push({ id: SECOND, organization_id: ORG, name: 'Op Second Wind', status: 'Active', owner_id: null, clearance_level: 0, is_special: false, is_joint: false, active_start_time: isoIn(-3_600_000) });
        const realNow = Date.now.bind(Date);
        const T = realNow();
        await join(OP_ROOM, M.onDuty, T - 2_000);
        await join(`op-radio-${SECOND}`, M.onDuty, T - 1_000);
        let offset = 0;
        let heldUntil: string | null = null;
        const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
        duringCall = (verb) => {
            if (verb !== 'POST') return;
            const mine = sessions().find((s) => s.net_key === OP_ROOM);
            if (offset === 0) offset = 70_000; // the first post (the newer session's) took 70 s
            else heldUntil = String(mine?.mirror_claimed_until ?? '');
        };
        try {
            await runCommsLogMirror(T);
        } finally {
            spy.mockRestore();
        }
        expect(posts()).toHaveLength(2);
        expect(Date.parse(heldUntil ?? '')).toBeGreaterThanOrEqual(T + 70_000 + MIRROR_CLAIM_MS);
    });
});

describe('a failed edit is retried, never doubled', () => {
    it('Discord refusing the edit leaves the mark where it was; next minute the same message is edited, no second post', async () => {
        await join(OP_ROOM, M.onDuty);
        await runCommsLogMirror();
        await join(OP_ROOM, M.offDuty, Date.now() + 1000);
        editStatus = 500;
        const failed = await runCommsLogMirror(Date.now() + 61_000);
        expect(failed.failed).toBe(true);
        editStatus = 200;
        await runCommsLogMirror(Date.now() + 122_000);
        expect(posts()).toHaveLength(1);
        expect(edits()).toHaveLength(2);
        expect(edits()[0].path).toBe(edits()[1].path);
        expect(contentOf(edits()[1])).toContain('JOINED Ada joined Op Nightfall');
    });

    it('two replicas in one minute post the session once', async () => {
        await join(OP_ROOM, M.onDuty);
        await Promise.all([runCommsLogMirror(), runCommsLogMirror()]);
        expect(posts()).toHaveLength(1);
    });
});

describe('a session closes 15 quiet minutes after its net empties', () => {
    it('not while someone is on the net; then closed, and the next presence opens a new session', async () => {
        await join(OP_ROOM, M.onDuty);
        const later = Date.now() + SESSION_QUIET_MS + 60_000;
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM }, SESSION_QUIET_MS + 120_000);
        await runCommsLogMirror(later);
        expect(sessions()[0].closed_at).toBeNull();
        h.db.tables.comms_voice_leases = [];
        const out = await runCommsLogMirror(later);
        expect(out.closed).toBe(1);
        expect(sessions()[0].closed_at).not.toBeNull();
        await join(OP_ROOM, M.offDuty, later + 1000);
        expect(sessions()).toHaveLength(2);
        expect(h.db.tables.comms_log.filter((l) => l.kind === 'net_opened')).toHaveLength(2);
    });
});

describe('a busy platform never starves a live session (review fixes)', () => {
    const session = (i: number, over: Row): Row => ({
        id: `5e55aaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, net_key: `radio-x${i}`, opened_at: isoIn(-3600_000),
        closed_at: null, last_line_at: isoIn(-3600_000), discord_channel_id: null, discord_message_id: null, mirrored_through_at: null,
        mirrored_through_id: null, mirror_claimed_until: null, ...over,
    });

    it('a live operation session is posted while 100 newer-or-older op sessions in the window have nothing to post', async () => {
        const now = Date.now();
        for (let i = 0; i < 150; i++) {
            const t = new Date(now - 5 * 3600_000 + i * 1000).toISOString();
            h.db.tables.comms_log_sessions.push(session(i, {
                net_key: `op-radio-aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, closed_at: t, last_line_at: t, mirrored_through_at: t,
                mirrored_through_id: `109eaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
            }));
        }
        // 100 more of another org with no log channel, newer than the live one.
        for (let i = 0; i < 100; i++) {
            h.db.tables.comms_log_sessions.push(session(200 + i, {
                organization_id: W.OTHER, net_key: `op-radio-bbbbbbbb-0000-4000-8000-${String(i).padStart(12, '0')}`, last_line_at: new Date(now + 5000).toISOString(),
            }));
        }
        await join(OP_ROOM, M.onDuty, now);
        const out = await runCommsLogMirror(now + 1000);
        expect(posts()).toHaveLength(1);
        expect(out.posted).toBe(1);
    });

    it('a quiet, empty session closes while 100 older quiet sessions have someone idling on their net', async () => {
        const now = Date.now();
        const old = new Date(now - 30 * 60_000).toISOString();
        const rooms = Array.from({ length: 100 }, (_, i) => `radio-x${i}`);
        rooms.forEach((room, i) => h.db.tables.comms_log_sessions.push(session(i, { net_key: room, opened_at: old, last_line_at: old })));
        seedLease(h.db, M.onDuty, ORG, { talk: rooms[0], monitors: rooms.slice(1) }, 10 * 60_000);
        const quiet = new Date(now - 20 * 60_000).toISOString();
        h.db.tables.comms_log_sessions.push(session(500, { net_key: 'radio-ops', opened_at: quiet, last_line_at: quiet }));
        const out = await runCommsLogMirror(now);
        expect(sessions().find((s) => s.net_key === 'radio-ops')!.closed_at).not.toBeNull();
        expect(out.closed).toBe(1);
        expect(sessions().filter((s) => s.closed_at !== null)).toHaveLength(1);
    });
});

describe('what is posted never moves (review fix)', () => {
    const labels = (text: string) => text.split('\n').slice(1).map((l) => l.replace(/^<t:\d+:T> /, '').split(' ').slice(0, 2).join(' '));

    it('a name that grows never changes or moves what is posted: the next line is added under it', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        const words = 'W'.repeat(130);
        for (let i = 1; i <= 5; i++) await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words }, now + i * 1000);
        await runCommsLogMirror(now + 20_000);
        expect(posts()).toHaveLength(1);
        const first = contentOf(posts()[0]);
        expect(labels(first)).toEqual(['NET OPENED', 'JOINED Chen', ...Array(5).fill('ALL STATIONS')]);
        // The dispatcher's display name grows by 200 characters (five calls would no longer fit a message as drawn); one more call.
        const u = h.db.tables.users.find((x) => x.id === M.dispatcher)!;
        u.display_name = `Kael${'x'.repeat(200)}`;
        await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: 'Hold at Yela.' }, now + 30_000);
        await runCommsLogMirror(now + 90_000);
        expect(posts()).toHaveLength(1);
        expect(edits()).toHaveLength(1);
        const firstNow = contentOf(edits()[0]);
        expect(labels(firstNow)).toEqual(['NET OPENED', 'JOINED Chen', ...Array(6).fill('ALL STATIONS')]);
        expect(firstNow.startsWith(`${first}\n`)).toBe(true);
        expect(firstNow.length).toBeLessThanOrEqual(MIRROR_SPLIT_AT);
        // A name is clipped for the channel.
        expect(firstNow).toContain('Kaelxxx');
        expect(firstNow).not.toContain('x'.repeat(60));
    });

    it('across messages, a longer name never moves a line out of the message it was posted in', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        for (let i = 1; i <= 14; i++) await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: 'W'.repeat(130) }, now + i * 1000);
        await runCommsLogMirror(now + 20_000);
        const before = posts().map(contentOf);
        expect(before.length).toBeGreaterThanOrEqual(2);
        const stamps = (text: string) => text.split('\n').slice(1).map((l) => l.split(' ')[0]);
        const stored = stamps(before[before.length - 1]);
        // A name at the most the channel shows (40 characters, from 4), then one more call.
        h.db.tables.users.find((x) => x.id === M.dispatcher)!.display_name = `Kael${'x'.repeat(36)}`;
        await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: 'Hold at Yela.' }, now + 30_000);
        await runCommsLogMirror(now + 90_000);
        for (const e of edits()) expect(stamps(contentOf(e)).slice(0, stored.length)).toEqual(stored);
        const shown = [...before, ...edits().map(contentOf), ...posts().slice(before.length).map(contentOf)].join('\n');
        expect(shown).toContain('Hold at Yela.');
        for (const r of [...posts(), ...edits()]) expect(contentOf(r).length).toBeLessThanOrEqual(MIRROR_SPLIT_AT);
    });
});

describe('what is posted is never written again (verify fixes)', () => {
    const call = (words: string, at: number) => logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words }, at);
    /** Every message as Discord shows it now, oldest first. */
    const channel = () => [...shown.entries()].sort((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : 1)).map(([, text]) => text).join('\n');

    it('a line stamped before the last line posted is written after it, and shown under what is posted', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        for (let i = 1; i <= 7; i++) await call('W'.repeat(130), now + i * 1000);
        await runCommsLogMirror(now + 20_000);
        expect(posts()).toHaveLength(1);
        const first = contentOf(posts()[0]);
        const through = String(sessions()[0].mirrored_through_at);
        // A writer that stamped its instant before that run (comms_lapse's lines carry the sweep's start), then one new call.
        await join(OP_ROOM, M.offDuty, now + 6_500);
        const late = h.db.tables.comms_log.find((l) => l.kind === 'joined' && l.subject_id === M.offDuty)!;
        expect(Date.parse(String(late.at))).toBeGreaterThan(Date.parse(through));
        await call('Hold at Yela.', now + 30_000);
        await runCommsLogMirror(now + 90_000);
        for (const e of edits()) expect(contentOf(e).startsWith(`${first}\n`)).toBe(true);
        const all = channel();
        expect(all.startsWith(first)).toBe(true);
        expect(all.indexOf('JOINED Ada joined Op Nightfall')).toBeGreaterThan(first.length);
        expect(all.indexOf('Hold at Yela.')).toBeGreaterThan(all.indexOf('JOINED Ada joined Op Nightfall'));
    });

    it('a line that still lands behind what is posted never replaces a posted message (the edit adds to what Discord shows)', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        for (let i = 1; i <= 7; i++) await call('W'.repeat(130), now + i * 1000);
        await runCommsLogMirror(now + 20_000);
        const first = contentOf(posts()[0]);
        const s = sessions()[0];
        // The race the writer cannot see: a line committed after the run that posted past its instant.
        h.db.tables.comms_log.push({
            id: 'f0000000-0000-4000-8000-000000000001', organization_id: ORG, at: new Date(now + 6_500).toISOString(), kind: 'joined', net_key: OP_ROOM,
            net_name: 'Op Nightfall', carrier: 'livekit', listen: 'talk', actor_id: null, subject_id: M.offDuty, reached: null, words: null,
            request_id: null, operation_id: OP_LIVE, session_id: s.id,
        });
        await call('Hold at Yela.', now + 30_000);
        await runCommsLogMirror(now + 90_000);
        for (const e of edits()) expect(contentOf(e).startsWith(`${first}\n`)).toBe(true);
        expect(shown.get(String(s.discord_message_id))!.startsWith(first)).toBe(true);
        expect(channel()).toContain('Hold at Yela.');
    });

    it('a posted message Discord no longer has stays gone; the new lines start a message of their own, nothing is edited', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 20_000);
        expect(posts()).toHaveLength(1);
        shown.clear();
        await call('Hold at Yela.', now + 30_000);
        await runCommsLogMirror(now + 90_000);
        expect(edits()).toHaveLength(0);
        expect(posts()).toHaveLength(2);
        expect(contentOf(posts()[1])).toMatch(/^Comms log · Op Nightfall\n<t:\d+:T> ALL STATIONS "Hold at Yela\." Kael to Op Nightfall · 1 reached$/);
        expect(sessions()[0].discord_message_id).toBe(String(nextId - 1n));
    });
});

describe('Judged again right before each post or edit, and never while Operations is off', () => {
    const OP_B = '55555555-5555-4555-8555-555555555555';
    const ROOM_B = `op-radio-${OP_B}`;
    const opRow = (id: string): Row => h.db.tables.operations.find((o) => o.id === id)!;
    const switchOperations = (enabled: boolean) => {
        h.db.tables.organizations.find((o) => o.id === ORG)!.features = { operations: { enabled } };
        cache.clear();
    };
    beforeEach(() => {
        h.db.tables.operations.push({ id: OP_B, organization_id: ORG, name: 'Op Ghost Rider', status: 'Active', owner_id: null, clearance_level: 0, is_joint: false, is_special: false });
    });

    for (const [made, flip] of [
        ['PIN', (op: Row) => { op.is_special = true; }],
        ['classified', (op: Row) => { op.clearance_level = 3; }],
    ] as const) {
        it(`an operation made ${made} while the run posts another is not posted by that run`, async () => {
            const now = Date.now();
            await join(ROOM_B, M.noUnit, now - 5_000);
            await join(OP_ROOM, M.onDuty, now);
            duringCall = (method) => { if (method === 'POST') flip(opRow(OP_B)); };
            await runCommsLogMirror(now + 1_000);
            expect(posts().map(contentOf)).toHaveLength(1);
            expect(contentOf(posts()[0])).toContain('Op Nightfall');
            expect(posts().map(contentOf).join(' ')).not.toContain('Ghost Rider');
            expect(sessions().find((x) => x.net_key === ROOM_B)!.discord_message_id ?? null).toBeNull();
        });
    }

    it('made PIN between the claim and the edit: the posted message is not edited', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 1_000);
        expect(posts()).toHaveLength(1);
        await join(OP_ROOM, M.offDuty, now + 30_000);
        duringCall = (method) => { if (method === 'GET') opRow(OP_LIVE).is_special = true; };
        await runCommsLogMirror(now + 90_000);
        expect(edits()).toHaveLength(0);
        expect(posts()).toHaveLength(1);
        expect(JSON.stringify(discord.sent().map((r) => r.body))).not.toContain('Ada');
    });

    it('Operations switched off: nothing posted and a posted message not edited; on again, it carries on', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 1_000);
        expect(posts()).toHaveLength(1);
        switchOperations(false);
        await join(OP_ROOM, M.offDuty, now + 30_000);
        await join(ROOM_B, M.noUnit, now + 31_000);
        await runCommsLogMirror(now + 90_000);
        expect(posts()).toHaveLength(1);
        expect(edits()).toHaveLength(0);
        switchOperations(true);
        await runCommsLogMirror(now + 180_000);
        expect(edits()).toHaveLength(1);
        expect(posts()).toHaveLength(2);
    });

    it('a switch that cannot be read is off: nothing is posted', async () => {
        await join(OP_ROOM, M.onDuty);
        h.db.failNext.push({ table: 'organizations', verb: 'select' }, { table: 'organizations', verb: 'select' }, { table: 'organizations', verb: 'select' });
        await runCommsLogMirror(Date.now() + 1_000);
        expect(posts()).toHaveLength(0);
    });
});

// The day's review: an operation made PIN or classified after its net was mirrored. Its name heads every message and every line
// names a member; the log channel is the guild's (Clients and members off the roster).
describe('a mirrored operation made PIN or classified: what was posted is taken back', () => {
    const deletes = () => discord.sent().filter((r) => r.method === 'DELETE' && r.path.startsWith(`/channels/${LOG_CH}/messages/`));
    const opLive = () => h.db.tables.operations.find((o) => o.id === OP_LIVE)!;
    const flips = [
        ['PIN', () => { opLive().is_special = true; }],
        ['classified', () => { opLive().clearance_level = 3; }],
    ] as const;
    afterEach(() => { opLive().is_special = false; opLive().clearance_level = 0; });

    for (const [made, flip] of flips) {
        it(`made ${made} (the edit's take-back): every message the session posted is deleted, the session forgets them, and nothing is posted again`, async () => {
            const now = Date.now();
            await join(OP_ROOM, M.onDuty, now);
            for (let i = 0; i < 40; i++) await logComms(ORG, { kind: 'all_stations', room: OP_ROOM, actorId: M.dispatcher, reached: 1, words: `Call number ${i} on the net, all stations hold position now please.` }, now + i);
            await runCommsLogMirror(now + 1_000);
            expect(posts().length).toBeGreaterThanOrEqual(2);
            const ids = [...shown.keys()];
            expect(sessions()[0].mirror_posts).toEqual(ids.map((id) => `${LOG_CH}:${id}`));
            flip();
            await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBeNull();
            expect(deletes().map((r) => r.path.split('/').at(-1)).sort()).toEqual([...ids].sort());
            expect(shown.size).toBe(0);
            expect(sessions()[0]).toMatchObject({ mirror_posts: null, discord_message_id: null, mirrored_through_at: null, mirrored_through_id: null });
            const before = discord.sent().length;
            await join(OP_ROOM, M.offDuty, now + 30_000);
            await runCommsLogMirror(now + 90_000);
            await runCommsLogMirror(now + SESSION_QUIET_MS + 120_000);
            expect(discord.sent().length).toBe(before);
            await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBeNull();
        });

        it(`made ${made} while a run posts: the run that posted takes its post back once it is done`, async () => {
            const now = Date.now();
            await join(OP_ROOM, M.onDuty, now);
            duringCall = (method) => { if (method === 'POST') flip(); };
            await runCommsLogMirror(now + 1_000);
            expect(posts()).toHaveLength(1);
            expect(deletes()).toHaveLength(1);
            expect(shown.size).toBe(0);
            expect(sessions()[0]).toMatchObject({ mirror_posts: null, discord_message_id: null });
        });
    }

    it('more sessions than one page: every page is taken back, never a quiet "nothing left" over the rest (review-1121 )', async () => {
        h.db.tables.comms_log_sessions = Array.from({ length: 101 }, (_, i) => ({
            id: `5e5e5e5e-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, net_key: OP_ROOM,
            opened_at: new Date(Date.parse('2026-11-20T20:00:00.000Z') + i * 1000).toISOString(), last_line_at: '2026-11-20T21:00:00.000Z',
            closed_at: '2026-11-20T22:00:00.000Z', discord_channel_id: null, discord_message_id: null, mirrored_through_at: null,
            mirrored_through_id: null, mirror_claimed_until: null, mirror_posts: [`${LOG_CH}:${String(700000000000001000n + BigInt(i))}`],
        }));
        opLive().is_special = true;
        await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBeNull();
        expect(deletes()).toHaveLength(101);
        expect(sessions().filter((s) => s.mirror_posts !== null)).toEqual([]);
    });

    it('The message it last posted is taken back', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 1_000);
        const [id] = [...shown.keys()];
        sessions()[0].mirror_posts = null;
        opLive().is_special = true;
        await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBeNull();
        expect(deletes().map((r) => r.path)).toEqual([`/channels/${LOG_CH}/messages/${id}`]);
        expect(sessions()[0]).toMatchObject({ mirror_posts: null, discord_message_id: null });
    });

    it('Discord keeping a message (403): it stays in the list for the next take-back, and the answer says so', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 1_000);
        const [id] = [...shown.keys()];
        keepOnDelete.add(id);
        opLive().is_special = true;
        await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBe('MyRSI couldn\'t take this operation\'s comms log off Discord.');
        expect(sessions()[0].mirror_posts).toEqual([`${LOG_CH}:${id}`]);
        keepOnDelete.clear();
        await expect(takeBackOperationMirror(ORG, OP_LIVE)).resolves.toBeNull();
        expect(shown.size).toBe(0);
    });

    it('an open operation is never touched by a run (vacuity): its posts stand', async () => {
        const now = Date.now();
        await join(OP_ROOM, M.onDuty, now);
        await runCommsLogMirror(now + 1_000);
        await join(OP_ROOM, M.offDuty, now + 30_000);
        await runCommsLogMirror(now + 90_000);
        expect(deletes()).toHaveLength(0);
        expect(shown.size).toBe(1);
        expect(sessions()[0].mirror_posts).toHaveLength(1);
    });
});
