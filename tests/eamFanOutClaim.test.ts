// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb, Call } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// The REAL sendEam.
//   - a new thread claims, then rings, then stamps fanned out;
//   - a send that died between eam_send and its claim is finished by its retry (same request id), once;
//   - two retries racing ring once; a retry of a finished, claimed or stood-down head rings nothing;
//   - The send and its retry refuse in words, nothing rings.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return {
        ...actual,
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => {
            h.x.discordSends.push({ channelId, payload });
            return h.x.discordSend(channelId, payload);
        },
        editDiscordChannelMessage: async (channelId: string, messageId: string, payload: Record<string, unknown>) => {
            h.x.discordEdits.push({ channelId, messageId, payload });
            return h.x.discordEdit();
        },
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));

const { sendEam, standDownEam, EAM_WORDS } = await import('../lib/db/eam');
const { freshHarness, seedOrg, RECIPIENTS, heads, emitted, rid } = await import('./fixtures/eamHarness');
const { ORG, DB_SECRET_TEXT } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-11-21T14:00:00.000Z');
const KAEL = { id: 1, name: 'Kael' };
const send = (n = 1) => sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(n) });

/** Every member the bell rows named, in order, across every notify() call. */
const rung = (): number[] => h.x.notified.flatMap((c) => c.recipientIds);
const touches054 = (c: Call): boolean =>
    (c.columns ?? '').includes('fan_out_claimed_at') || c.preds.some((p) => p.col === 'fan_out_claimed_at')
    || Object.prototype.hasOwnProperty.call(c.patch ?? {}, 'fan_out_claimed_at');
/** The claim itself: the UPDATE that writes fan_out_claimed_at. */
const isClaim = (c: Call): boolean => c.table === 'eam_messages' && c.verb === 'update' && Object.prototype.hasOwnProperty.call(c.patch ?? {}, 'fan_out_claimed_at');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

describe('a new thread claims its fan-out before it rings (054)', () => {
    it('the claim is written before the first bell row, and the head ends claimed and fanned out', async () => {
        const out = await send();
        expect(out).toMatchObject({ merged: false, replayed: false });
        const head = heads(h.db)[0];
        expect(head.fan_out_claimed_at).not.toBeNull();
        expect(head.fanned_out_at).not.toBeNull();
        const claimAt = h.db.calls.findIndex(isClaim);
        expect(claimAt).toBeGreaterThan(-1);
        // The claim names the head, its org, and the three NULLs it claims on.
        const claim = h.db.calls[claimAt];
        expect(claim.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: head.id }, { op: 'eq', col: 'organization_id', val: ORG },
            expect.objectContaining({ op: 'is', col: 'fan_out_claimed_at' }), expect.objectContaining({ op: 'is', col: 'fanned_out_at' }),
        ]));
        expect([...rung()].sort((a, b) => a - b)).toEqual(RECIPIENTS);
    });

    it('a claim another process already holds: this send rings nothing and says it was a replay', async () => {
        // As if the retry claimed in the instant between this send's eam_send and its claim.
        const realFail = h.db.fail;
        h.db.fail = (c) => {
            if (isClaim(c)) { const head = heads(h.db)[0]; if (head) head.fan_out_claimed_at = new Date(T0).toISOString(); }
            return realFail(c);
        };
        const out = await send();
        expect(out).toMatchObject({ merged: false, replayed: true });
        expect(rung()).toEqual([]);
        expect(h.x.discordSends).toEqual([]);
        expect(emitted(h.db, 'eam_update')).toEqual([]);
    });
});

describe('a send that died before its fan-out is finished by its retry, once', () => {
    it('the claim fails: Not sent in words, nothing rang; the retry with the same request id rings everyone once', async () => {
        h.db.fail = (c) => (isClaim(c) ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        const err = await send(4).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe(EAM_WORDS.notSent);
        expect(rung()).toEqual([]);
        expect(h.x.discordSends).toEqual([]);
        expect(heads(h.db)).toHaveLength(1);
        expect(heads(h.db)[0].fan_out_claimed_at).toBeNull();

        h.db.fail = () => null;
        const again = await send(4);
        expect(again).toMatchObject({ eamId: heads(h.db)[0].id, merged: false, replayed: false, discord: 'posted' });
        expect([...rung()].sort((a, b) => a - b)).toEqual(RECIPIENTS);
        expect(h.x.discordSends).toHaveLength(1);
        expect(heads(h.db)[0].fanned_out_at).not.toBeNull();
        expect(emitted(h.db, 'eam_update')).toHaveLength(1);

        // A third try is a plain replay: nothing more.
        const third = await send(4);
        expect(third).toMatchObject({ replayed: true });
        expect(rung()).toHaveLength(RECIPIENTS.length);
        expect(h.x.discordSends).toHaveLength(1);
    });

    it('two retries racing ring each member once', async () => {
        h.db.fail = (c) => (isClaim(c) ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        await send(5).catch(() => null);
        h.db.fail = () => null;
        const [a, b] = await Promise.all([send(5), send(5)]);
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
        expect([...rung()].sort((x, y) => x - y)).toEqual(RECIPIENTS);
        expect(h.x.discordSends).toHaveLength(1);
    });

    it('a retry never claims before it has the recipients: a failed read leaves the next retry able to finish', async () => {
        h.db.fail = (c) => (isClaim(c) ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        await send(6).catch(() => null);
        h.db.fail = (c) => (c.table === 'eam_recipients' && c.verb === 'select' ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        await expect(send(6)).rejects.toThrow(EAM_WORDS.notSent);
        expect(heads(h.db)[0].fan_out_claimed_at).toBeNull();
        expect(rung()).toEqual([]);
        h.db.fail = () => null;
        expect(await send(6)).toMatchObject({ replayed: false });
        expect([...rung()].sort((x, y) => x - y)).toEqual(RECIPIENTS);
    });

    it('a retry of a thread stood down meanwhile rings nothing', async () => {
        h.db.fail = (c) => (isClaim(c) ? { code: 'XX000', message: DB_SECRET_TEXT } : null);
        await send(7).catch(() => null);
        h.db.fail = () => null;
        const eamId = String(heads(h.db)[0].id);
        await standDownEam(ORG, KAEL, { eamId, requestId: rid(70) });
        const before = rung().length;
        const sendsBefore = h.x.discordSends.length;
        const again = await send(7);
        expect(again).toMatchObject({ replayed: true });
        expect(rung()).toHaveLength(before);
        expect(h.x.discordSends).toHaveLength(sendsBefore);
        expect(heads(h.db)[0].fan_out_claimed_at).toBeNull();
    });
});

describe('yet applied: refused in words, nothing rings', () => {
    it('the send says Not sent and rings nobody; its retry says it could not confirm', async () => {
        h.db.fail = (c) => (touches054(c) ? { code: 'PGRST204', message: DB_SECRET_TEXT } : null);
        await expect(send(8)).rejects.toThrow(EAM_WORDS.notSent);
        expect(rung()).toEqual([]);
        expect(h.x.discordSends).toEqual([]);
        await expect(send(8)).rejects.toThrow(EAM_WORDS.notConfirmed);
        expect(rung()).toEqual([]);
        expect(h.x.discordSends).toEqual([]);
    });
});
