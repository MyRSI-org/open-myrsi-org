// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeDutyDb, spineModel } from './fixtures/dutyDb';

// =============================================================================
// A no-show's watch is taken in one statement. The claim on the holder and the holder having no live shift are one
// UPDATE, so a holder going on duty never loses the slot, not even for a moment, and there is nothing to hand back. The
// function's answers read in words; an open slot's claim never calls it; a take that did not land resolves nothing.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDutyDb, spine: null as unknown as ReturnType<typeof spineModel> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeDutyDb, spineModel: model } = await import('./fixtures/dutyDb');
    h.db = makeDutyDb();
    h.spine = model(() => h.db);
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Parameters<ReturnType<typeof spineModel>['resolveNotifications']>[0]) => h.spine.resolveNotifications(i),
    createNotification: async () => null,
}));
vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/dutyDb');
const { ORG, M, HOUR, isoIn } = W;
const MIN = 60_000;
const { cache } = await import('../lib/cache');
const watches = await import('../lib/db/dutyWatches');
const { WATCH_WORDS } = await import('../lib/dutyWatch');

const slot = (id: unknown) => (h.db.tables.duty_watches ?? []).find((w) => w.id === id)!;
const claim = (userId: number, watchId: unknown) => watches.claimWatch({ organizationId: ORG, userId, watchId });
const running = (holder: number = M.mate) => h.db.addWatch({ holder_id: holder, claimed_at: isoIn(-HOUR), reminded_at: isoIn(-30 * MIN), gap_told_at: isoIn(-MIN), starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR) });

/** Every direct write on the watch table, and every call of the function (its args). */
const directWrites = () => h.db.calls.filter((c) => c.table === 'duty_watches' && (c.verb === 'update' || c.verb === 'insert' || c.verb === 'delete'));
const client = () => h.db.client as unknown as { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };
const realRpc = client().rpc;

/** The next call of the function runs `before` first, or answers `answer` in its place. Puts itself back. */
function onTake(o: { before?: () => void; answer?: { data: unknown; error: unknown } }): { asked: Array<Record<string, unknown>> } {
    const seen = { asked: [] as Array<Record<string, unknown>> };
    client().rpc = async (fn: string, args: Record<string, unknown>) => {
        if (fn !== 'duty_take_watch') return realRpc(fn, args);
        seen.asked.push(args);
        client().rpc = realRpc;
        o.before?.();
        return o.answer ?? realRpc(fn, args);
    };
    return seen;
}

beforeEach(() => {
    client().rpc = realRpc;
    W.seedDutyWorld(h.db, { mode: 'watches' });
    h.spine.reset();
    cache.clear();
    h.db.calls.length = 0;
});

describe('a no-show\'s slot, taken', () => {
    it('lands in one call of the function: the org, the slot, the caller and the holder as read; no direct write', async () => {
        const w = running();
        const seen = onTake({});
        await expect(claim(M.third, w.id)).resolves.toEqual({ watchId: w.id });
        expect(seen.asked).toEqual([{ p_org: ORG, p_watch: w.id, p_taker: M.third, p_holder: M.mate }]);
        expect(directWrites().filter((c) => (c.patch as Record<string, unknown> | null)?.holder_id !== undefined)).toEqual([]);
        expect(slot(w.id)).toMatchObject({ holder_id: M.third, reminded_at: null });
        expect(slot(w.id).claimed_at).not.toBeNull();
    });
});

describe('a holder who goes on duty', () => {
    it('before the press: its words, and the slot stays theirs', async () => {
        const w = running();
        h.db.startShift(M.mate);
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.holderOnDuty);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });

    it('between the read and the function: never loses the slot, and nothing is handed back', async () => {
        const w = running();
        const before = { ...slot(w.id) };
        onTake({ before: () => h.db.startShift(M.mate) });
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.holderOnDuty);
        expect(slot(w.id)).toEqual(before);
        expect(directWrites()).toEqual([]);
    });

    it('a shift that has ended or run past its end is not on duty', async () => {
        const w = running();
        h.db.startShift(M.mate, { ends_at: isoIn(-MIN) });
        await claim(M.third, w.id);
        expect(slot(w.id).holder_id).toBe(M.third);
    });
});

describe("the function's other answers", () => {
    it('gone (another member took it, or it ended, between the read and the function) reads as taken', async () => {
        const w = running();
        onTake({ before: () => { slot(w.id).holder_id = M.lead; } });
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.taken);
        expect(slot(w.id).holder_id).toBe(M.lead);
    });

    it('the holder dropped it and took it again between the read and the function (054): gone, and the fresh holding stays theirs', async () => {
        const w = running();
        let retaken = '';
        onTake({ before: () => { retaken = new Date().toISOString(); Object.assign(slot(w.id), { holder_id: M.mate, claimed_at: retaken, reminded_at: null }); } });
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.taken);
        expect(slot(w.id)).toMatchObject({ holder_id: M.mate, claimed_at: retaken });
        expect(directWrites()).toEqual([]);
    });

    it('an overlap with a watch the taker holds is the EXCLUDE\'s words, nothing written', async () => {
        h.db.addWatch({ holder_id: M.third, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR) });
        const w = running();
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.overlap);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });

    it('a failed call refuses, and an answer it has no words for is no take', async () => {
        const w = running();
        onTake({ answer: { data: null, error: { code: 'XX000', message: 'boom' } } });
        await expect(claim(M.third, w.id)).rejects.toThrow('Failed to take the watch');
        onTake({ answer: { data: 'perhaps', error: null } });
        await expect(claim(M.third, w.id)).rejects.toThrow('Failed to take the watch');
        expect(slot(w.id).holder_id).toBe(M.mate);
    });
});

describe("a member who has just taken the slot keeps it (the tick's rule: a fresh taker is no no-show)", () => {
    const held = (holder: number, claimedAgo: number) => h.db.addWatch({ holder_id: holder, claimed_at: isoIn(-claimedAgo), starts_at: isoIn(-40 * MIN), ends_at: isoIn(2 * HOUR) });

    it('the next member to press Take on a no-show just taken is refused in words: the first taker keeps it, the function not called again', async () => {
        const w = running();
        await expect(claim(M.third, w.id)).resolves.toEqual({ watchId: w.id });
        const seen = onTake({});
        await expect(claim(M.lead, w.id)).rejects.toThrow(WATCH_WORDS.taken);
        expect(seen.asked).toEqual([]);
        expect(slot(w.id).holder_id).toBe(M.third);
    });

    it('so is the next press on an open slot just claimed while it runs', async () => {
        const w = h.db.addWatch({ starts_at: isoIn(-20 * MIN), ends_at: isoIn(2 * HOUR) });
        await claim(M.third, w.id);
        await expect(claim(M.lead, w.id)).rejects.toThrow(WATCH_WORDS.taken);
        expect(slot(w.id).holder_id).toBe(M.third);
    });

    it('held under 15 minutes is refused; held 15 minutes it can be taken, the same as any no-show', async () => {
        const fresh = held(M.third, 14 * MIN);
        await expect(claim(M.lead, fresh.id)).rejects.toThrow(WATCH_WORDS.taken);
        expect(slot(fresh.id).holder_id).toBe(M.third);
        const settled = held(M.mate, 15 * MIN + 1000);
        const seen = onTake({});
        await expect(claim(M.lead, settled.id)).resolves.toEqual({ watchId: settled.id });
        expect(seen.asked).toEqual([{ p_org: ORG, p_watch: settled.id, p_taker: M.lead, p_holder: M.mate }]);
    });

    it('the claim time is only filtered on, in this org, and never comes back', async () => {
        const w = running();
        const due = Date.now() - 15 * MIN;
        await claim(M.third, w.id);
        const read = h.db.calls.find((c) => c.table === 'duty_watches' && c.verb === 'select' && c.filters.some((f) => f[1] === 'claimed_at'))!;
        expect(read.columns).toBe('id');
        expect(read.filters).toEqual(expect.arrayContaining([['eq', 'id', w.id], ['eq', 'organization_id', ORG]]));
        const claimed = read.filters.find((f) => f[1] === 'claimed_at')!;
        expect(claimed[0]).toBe('lte');
        expect(Math.abs(Date.parse(String(claimed[2])) - due)).toBeLessThan(5000);
    });

    it('a failed read refuses: nothing is taken and the function is not called', async () => {
        const w = running();
        const seen = onTake({});
        const db = h.db.client as unknown as { from: (t: string) => unknown };
        const realFrom = db.from;
        let reads = 0; // the slot's own read first, then the claim time's: the second fails
        db.from = (t: string) => {
            if (t === 'duty_watches' && ++reads === 2) h.db.failNext.push({ table: 'duty_watches', verb: 'select' });
            return realFrom.call(h.db.client, t);
        };
        try {
            await expect(claim(M.lead, w.id)).rejects.toThrow('Failed to read the watch');
        } finally {
            db.from = realFrom;
        }
        expect(seen.asked).toEqual([]);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });
});

describe('what does not reach the function', () => {
    it('an open slot is claimed as ever; the function is not called', async () => {
        const w = h.db.addWatch();
        const seen = onTake({});
        await claim(M.third, w.id);
        expect(seen.asked).toEqual([]);
        expect(slot(w.id).holder_id).toBe(M.third);
    });

    it('before 15 minutes in, or before it starts: its words, the function not called', async () => {
        const early = h.db.addWatch({ holder_id: M.mate, starts_at: isoIn(-14 * MIN), ends_at: isoIn(2 * HOUR) });
        const later = h.db.addWatch({ holder_id: M.lead, starts_at: isoIn(HOUR), ends_at: isoIn(3 * HOUR) });
        const seen = onTake({});
        await expect(claim(M.third, early.id)).rejects.toThrow(WATCH_WORDS.notYet);
        await expect(claim(M.third, later.id)).rejects.toThrow(WATCH_WORDS.held);
        expect(seen.asked).toEqual([]);
    });

    it('a taker away then: its words, the function not called', async () => {
        const w = running();
        (h.db.tables.member_absences ||= []).push({ id: 'a1', organization_id: ORG, user_id: M.third, starts_on: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), ends_on: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), ended_at: null });
        const seen = onTake({});
        await expect(claim(M.third, w.id)).rejects.toThrow(WATCH_WORDS.away);
        expect(seen.asked).toEqual([]);
        expect(slot(w.id).holder_id).toBe(M.mate);
    });
});
