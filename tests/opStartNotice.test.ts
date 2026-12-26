import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withJsonPathItems } from './helpers/fakePostgrest';

// =============================================================================
// Operation "starting soon" Discord notice
// =============================================================================
// The four things that make this safe, each pinned because each fails silently:
//
//  1. CLAIM FIRST. The row is stamped before it is posted, in an UPDATE
//     conditional on the stamp still being null. That is what makes a per-minute
//     cron under a FAIL-OPEN lease exactly-once instead of at-least-once.
//  2. EGRESS GATE. A RESTRICTED operation posts ONLY to its own configured
//     channel, never the org default — that is the only case where the org has
//     consented to THIS operation appearing in THAT channel.
//  3. NO ORG, NO POST. getOrgSecret falls back to the PLATFORM bot token on a
//     falsy org, which would publish a tenant's operation into the platform guild.
//  4. The window is absolute-instant arithmetic. scheduled_start is timestamptz,
//     so no timezone conversion exists or is needed anywhere in this path.

const h = vi.hoisted(() => ({
    due: [] as Array<Record<string, unknown>>,
    scanError: null as { code?: string } | null,
    claimReturns: null as null | Array<{ id: string }>,
    claimFilters: [] as Array<{ col: string; val: unknown }>,
    scanFilters: [] as Array<{ kind: string; col: string; val: unknown }>,
    updates: [] as Array<Record<string, unknown>>,
    posted: [] as Array<{ channelId: string; input: any; organizationId: string }>,
    settings: {} as Record<string, unknown>,
    embedInputs: {} as Record<string, unknown>,
    // 055: what the coded read answers after the post, and the take-backs the cron asked for.
    coded: false as boolean | null,
    takenBack: [] as string[],
    scanSelects: [] as string[],
}));

vi.mock('../lib/db/common.js', () => ({
    supabase: {
        from: (table: string) => {
            const b: any = {
                _payload: null as unknown,
                _cols: '',
                select: (cols?: string) => { b._cols = cols ?? ''; if (table === 'operations' && !b._payload && typeof cols === 'string') h.scanSelects.push(cols); return b; },
                update: (p: unknown) => { b._payload = p; h.updates.push(p as Record<string, unknown>); return b; },
                eq: (col: string, val: unknown) => {
                    if (table === 'operations' && b._payload) h.claimFilters.push({ col, val });
                    else h.scanFilters.push({ kind: 'eq', col, val });
                    return b;
                },
                is: (col: string, val: unknown) => {
                    if (table === 'operations' && b._payload) h.claimFilters.push({ col, val });
                    else h.scanFilters.push({ kind: 'is', col, val });
                    return b;
                },
                gt: (col: string, val: unknown) => { h.scanFilters.push({ kind: 'gt', col, val }); return b; },
                lte: (col: string, val: unknown) => { h.scanFilters.push({ kind: 'lte', col, val }); return b; },
                in: (col: string, val: unknown) => {
                    // Routed the same way as eq/is: a builder with a payload is the
                    // claim UPDATE, one without is the scan. Without this the scan's
                    // status filter landed in the wrong bucket and could not be asserted.
                    if (table === 'operations' && b._payload) h.claimFilters.push({ col, val });
                    else h.scanFilters.push({ kind: 'in', col, val });
                    return b;
                },
                order: () => b,
                limit: () => b,
                // The settings row, answering the select's JSON paths as PostgREST does.
                maybeSingle: async () => ({ data: withJsonPathItems({ value: h.settings }, b._cols), error: null }),
                then: (resolve: (v: unknown) => unknown) => {
                    if (table === 'settings') return resolve({ data: withJsonPathItems({ value: h.settings }, b._cols), error: null });
                    if (b._payload) return resolve({ data: h.claimReturns ?? h.due.map(o => ({ id: o.id })), error: null });
                    return resolve({ data: h.scanError ? null : h.due, error: h.scanError });
                },
            };
            return b;
        },
    },
}));

vi.mock('../lib/push.js', () => ({ sendPushToUsers: vi.fn(async () => undefined) }));

vi.mock('../lib/discord.js', () => ({
    postOperationStartingEmbed: vi.fn(async (channelId: string, input: any, organizationId: string) => {
        h.posted.push({ channelId, input, organizationId });
        return { messageId: 'm1' };
    }),
}));
vi.mock('../lib/db/ops.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readOperationCoded: vi.fn(async () => h.coded),
}));
vi.mock('../lib/db/opStartNotice.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    takeBackStartNotice: vi.fn(async (_org: string, opId: string) => { h.takenBack.push(opId); return null; }),
}));
vi.mock('../api/actions/operations.js', () => ({
    buildAnnouncementEmbedInput: vi.fn(async (opId: string) => h.embedInputs[opId] ?? null),
}));

import { sendDueOperationStartNotices, START_NOTICE_LEAD_MS } from '../api/cron_reminders';

const ORG = 'org-1';
const NOW = Date.parse('2026-08-22T12:00:00.000Z');

function seed(ops: Array<Record<string, unknown>>, opts: { settings?: Record<string, unknown>; restricted?: Record<string, boolean> } = {}) {
    h.due = ops;
    h.scanError = null;
    h.claimReturns = null;
    h.claimFilters = [];
    h.scanFilters = [];
    h.updates = [];
    h.posted = [];
    h.settings = opts.settings ?? { defaultOperationAnnounceChannelId: '900000000000000000' };
    h.coded = false;
    h.takenBack = [];
    h.scanSelects = [];
    h.embedInputs = Object.fromEntries(ops.map(o => [
        o.id as string,
        { name: `Op ${o.id}`, restricted: !!opts.restricted?.[o.id as string] },
    ]));
}

const op = (over: Record<string, unknown> = {}) => ({
    id: 'op-1', organization_id: ORG, clearance_level: 0, status: 'Planning',
    scheduled_start: new Date(NOW + 10 * 60 * 1000).toISOString(),
    discord_announcement_channel_id: null,
    ...over,
});

beforeEach(() => seed([op()]));

describe('the scan window', () => {
    it('is absolute-instant arithmetic — no timezone conversion anywhere', () => {
        // scheduled_start is timestamptz. If this ever needs a tz, something has
        // gone wrong upstream.
        expect(START_NOTICE_LEAD_MS).toBe(15 * 60 * 1000);
    });

    it('looks only at opted-in, unsent operations still in the future', async () => {
        await sendDueOperationStartNotices(NOW);
        const f = h.scanFilters;
        expect(f).toContainEqual({ kind: 'eq', col: 'discord_start_notice', val: true });
        expect(f).toContainEqual({ kind: 'is', col: 'discord_start_notice_sent_at', val: null });
        expect(f.some(x => x.kind === 'gt' && x.col === 'scheduled_start')).toBe(true);
        expect(f.some(x => x.kind === 'lte' && x.col === 'scheduled_start')).toBe(true);
        // A concluded or already-running operation must not announce that it is about to
        // start — and neither does a draft: Planning is hidden from members until it is
        // published, so only a Scheduled operation announces.
        expect(f).toContainEqual({ kind: 'eq', col: 'status', val: 'Scheduled' });
        expect(f.some(x => x.col === 'status' && x.kind !== 'eq')).toBe(false);
    });

    it('returns 0 without throwing before the migration has run', async () => {
        // Missing COLUMNS only. A missing-relation code would mean `operations` is
        // gone or PostgREST has a stale cache on a healthy database — both must stay
        // loud rather than degrade to a silent no-op.
        seed([]);
        for (const code of ['42703', 'PGRST204']) {
            h.scanError = { code };
            await expect(sendDueOperationStartNotices(NOW)).resolves.toBe(0);
        }
    });
});

describe('claim before posting', () => {
    it('stamps the row conditionally on it still being unsent', async () => {
        await sendDueOperationStartNotices(NOW);
        expect(h.updates[0]).toHaveProperty('discord_start_notice_sent_at');
        expect(h.claimFilters).toContainEqual({ col: 'discord_start_notice_sent_at', val: null });
    });

    it('posts only for rows the claim actually won', async () => {
        // Two due, but another runner took one first: the claim returns one id.
        seed([op({ id: 'op-1' }), op({ id: 'op-2' })]);
        h.claimReturns = [{ id: 'op-2' }];

        await sendDueOperationStartNotices(NOW);

        expect(h.posted).toHaveLength(1);
        expect(h.posted[0].input.name).toBe('Op op-2');
    });

    it('posts nothing when the claim wins no rows', async () => {
        h.claimReturns = [];
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(0);
    });
});

describe('the egress gate', () => {
    it('an unrestricted op falls back to the org default channel', async () => {
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(1);
        expect(h.posted[0].channelId).toBe('900000000000000000');
    });

    it('an unrestricted op prefers its own channel when set', async () => {
        seed([op({ discord_announcement_channel_id: '800000000000000000' })]);
        await sendDueOperationStartNotices(NOW);
        expect(h.posted[0].channelId).toBe('800000000000000000');
    });

    it('a RESTRICTED op posts ONLY to its own channel, never the org default', async () => {
        seed([op({ discord_announcement_channel_id: '800000000000000000' })], { restricted: { 'op-1': true } });
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(1);
        expect(h.posted[0].channelId).toBe('800000000000000000');
    });

    it('a RESTRICTED op with no channel of its own posts NOTHING', async () => {
        // Ticking a convenience box must not push a deliberately-unannounced
        // operation's name into the busiest channel in the guild.
        seed([op({ discord_announcement_channel_id: null })], { restricted: { 'op-1': true } });
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(0);
    });

    it('still claims a restricted op it declines to post, so it is not retried every minute', async () => {
        seed([op({ discord_announcement_channel_id: null })], { restricted: { 'op-1': true } });
        await sendDueOperationStartNotices(NOW);
        expect(h.updates[0]).toHaveProperty('discord_start_notice_sent_at');
    });
});

describe('fail-closed on a missing org', () => {
    it('skips an operation with no organization_id before any Discord work', async () => {
        // getOrgSecret falls back to the PLATFORM bot token on a falsy org, which
        // would post a tenant's operation into the platform guild.
        seed([op({ organization_id: null })]);
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(0);
    });
});

describe('rescheduling re-arms the notice', () => {
    // Asserted against comment-stripped source: updateOperationDetails is deep in
    // lib/db/ops.ts behind a large mock surface, and this one line is the whole
    // reason a window scan was chosen over the operation_reminders table. Without
    // it, an operation whose notice was already claimed and is then moved later
    // never gets another one, and one moved EARLIER fires against the old instant
    // — exactly the mistiming operation_reminders already has.
    const src = (() => {
        const raw = readFileSync(resolve(process.cwd(), 'lib/db/ops.ts'), 'utf8').split('\r\n').join('\n');
        const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '')
            .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
        if (stripped.length >= raw.length) throw new Error('stripComments removed nothing from lib/db/ops.ts');
        return stripped;
    })();

    it('clears the sent stamp ONLY when the start instant actually changes', () => {
        // Keying the re-arm on the field being PRESENT was the first attempt and it was
        // wrong: OpAdministerTab sends scheduledStart on every save, so any edit inside
        // the notice window would clear an already-claimed stamp and the next cron tick
        // would post the embed a second time.
        const i = src.indexOf('dbUpdates.scheduled_start = updates.scheduledStart');
        expect(i, 'the scheduled_start write must exist').toBeGreaterThan(-1);
        const branch = src.slice(i, i + 1200);

        // It reads the stored value to compare against (the row is read once at the top of
        // updateOperationDetails, which also moves the hulls' bookings when the window moves)...
        const head = src.slice(src.indexOf('export async function updateOperationDetails'), i);
        // (the same read carries the order's three texts, for their links.)
        expect(head).toMatch(/\.select\('id, scheduled_start, scheduled_end, is_joint(, [a-z_]+)*'\)/);
        expect(branch).toMatch(/const before = row\.scheduled_start \?/);
        // ...compares parsed instants, not raw strings ('…+00:00' vs '…Z')...
        expect(branch).toMatch(/getTime\(\)/);
        // ...and the clear is GUARDED by that comparison, never unconditional.
        expect(branch).toMatch(/if \(before !== after\) dbUpdates\.discord_start_notice_sent_at = null;/);
        expect(branch).not.toMatch(/^\s*dbUpdates\.discord_start_notice_sent_at = null;\s*$/m);
    });

    it('persists the opt-in flag through an update', () => {
        expect(src).toMatch(/dbUpdates\.discord_start_notice\s*=\s*!!updates\.discordStartNotice/);
    });

    it('survives the pre-migration deploy window instead of breaking every edit', () => {
        // The code ships before the migration runs. updateOperationDetails sets
        // discord_start_notice_sent_at whenever scheduledStart is present — and the
        // Administer tab ALWAYS sends scheduledStart — so without a strip-and-retry
        // every operation edit would fail with 42703 on an unmigrated database.
        // Degrade to "no start notices", never to "operations cannot be edited".
        const i = src.indexOf('export async function updateOperationDetails');
        expect(i, 'updateOperationDetails must exist').toBeGreaterThan(-1);
        const fn = src.slice(i, src.indexOf('\nexport ', i + 10));
        expect(fn).toMatch(/42703/);
        expect(fn).toMatch(/PGRST204/);
        expect(fn).toMatch(/delete dbUpdates\.discord_start_notice;/);
        expect(fn).toMatch(/delete dbUpdates\.discord_start_notice_sent_at;/);
    });
});

describe('resilience', () => {
    it('one operation failing does not stop the others', async () => {
        seed([op({ id: 'op-1' }), op({ id: 'op-2' })]);
        const discord = await import('../lib/discord.js');
        (discord.postOperationStartingEmbed as unknown as { mockRejectedValueOnce: (e: Error) => void })
            .mockRejectedValueOnce(new Error('discord down'));

        const sent = await sendDueOperationStartNotices(NOW);
        expect(sent).toBe(1);
    });

    it('an operation whose embed input cannot be built is skipped, not thrown on', async () => {
        seed([op()]);
        h.embedInputs = {};
        await expect(sendDueOperationStartNotices(NOW)).resolves.toBe(0);
        expect(h.posted).toHaveLength(0);
    });
});

// The day's review: the starting post is kept so an edit that codes the operation can take it off Discord (lib/db/opStartNotice.ts; the
// edit's own take-back is opDiscordOrderMirror.test.ts's).
describe('the starting post is kept, and one that crossed a coding edit is taken back', () => {
    it('a post records the channel it went to and its message id', async () => {
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(1);
        expect(h.updates).toContainEqual({ discord_start_notice_channel_id: '900000000000000000', discord_start_notice_message_id: 'm1' });
        expect(h.takenBack).toEqual([]);
    });

    it('the scan \'s column, so a database without it posts nothing it could not take back', async () => {
        await sendDueOperationStartNotices(NOW);
        expect(h.scanSelects[0].split(', ')).toContain('discord_start_notice_message_id');
        seed([]);
        h.scanError = { code: '42703' };
        await expect(sendDueOperationStartNotices(NOW)).resolves.toBe(0);
        expect(h.posted).toEqual([]);
    });

    it('an open operation coded while its post went out: the post is taken back', async () => {
        h.coded = true;
        await sendDueOperationStartNotices(NOW);
        expect(h.posted).toHaveLength(1);
        expect(h.takenBack).toEqual(['op-1']);
    });

    it('a coded read that fails leaves an open operation\'s post standing (no edit asked for it)', async () => {
        h.coded = null;
        await sendDueOperationStartNotices(NOW);
        expect(h.takenBack).toEqual([]);
    });
});
