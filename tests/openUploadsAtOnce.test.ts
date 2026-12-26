// One member sends at most three pictures at a time: each is held in memory while it is read and drawn again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const ORG = '00000000-0000-4000-8000-000000000001';
const w = vi.hoisted(() => ({ who: 1, held: [] as Array<{ ok: () => void; no: () => void }> }));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '00000000-0000-4000-8000-000000000001', ownerId: null, slug: 'org', suspended: false }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: vi.fn() }));
vi.mock('../lib/auth', async (real) => ({ ...(await real<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.who }), tokenIssuedAt: () => new Date() }));
vi.mock('../lib/db', () => ({
    supabase: {}, getUserById: async (id: number) => ({ id, organizationId: ORG, role: 'Member', roleId: 2, permissions: ['admin:access', 'admin:config:branding'], tokensValidFrom: null, discordId: null }),
    resolveActingUser: async (u: unknown) => u, isClientCaller: async () => false, isClientCallerFailOpen: async () => false, isClientCallerFailClosed: async () => false, findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    getPlatformSettings: async () => ({}), getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }), hasFeature: async () => true, isModuleOn: async () => true, isGovernmentEnabled: async () => true, getOrgFeatures: async () => ({}),
}));
vi.mock('../lib/storage', async (real) => ({
    ...(await real<typeof import('../lib/storage')>()),
    uploadOrgMedia: () => new Promise((ok, no) => { w.held.push({ ok: () => ok({ key: 'k', url: 'https://db.example.org/k', visibility: 'public' }), no: () => no(new Error('Unsupported or invalid image')) }); }),
}));
const upload = (await import('../api/orgUpload')).default;

interface Answer { status: number; body: { message?: string }; headers: Record<string, unknown> }
function send(who: number): { answer: Answer; done: Promise<void> } {
    w.who = who;
    const answer: Answer = { status: 0, body: {}, headers: {} };
    const res = { status: (c: number) => { answer.status = c; return res; }, json: (b: Answer['body']) => { answer.body = b; return res; }, setHeader: (k: string, v: unknown) => { answer.headers[k] = v; return res; }, getHeader: () => undefined };
    const req = { method: 'POST', query: { for: 'branding' }, headers: { cookie: 'myrsi_session=tok', host: 'ops.example.org', origin: 'https://ops.example.org' }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
    return { answer, done: upload(req as unknown as Request, res as unknown as Response) };
}
/** Sent and as far as it gets: held at the store, or answered. */
async function sent(who: number) { const before = w.held.length; const s = send(who); await vi.waitFor(() => { if (w.held.length === before && s.answer.status === 0) throw new Error('not yet'); }); return s; }
beforeEach(() => { vi.stubEnv('APP_URL', 'https://ops.example.org'); w.held = []; });

describe('pictures at the same time', () => {
    it('the fourth is refused in words and kept from the store; another member is not; one that ends, well or badly, makes room', async () => {
        const three = [await sent(1), await sent(1), await sent(1)];
        expect(w.held).toHaveLength(3);
        const fourth = await sent(1);
        expect(fourth.answer).toMatchObject({ status: 429, body: { message: 'You are already uploading 3 images. Wait until one is done, then try again.' }, headers: { 'Retry-After': '5' } });
        expect(w.held).toHaveLength(3);
        const other = await sent(2);
        expect(w.held).toHaveLength(4);
        w.held[0].no(); await three[0].done;
        expect(three[0].answer.status).toBeGreaterThanOrEqual(400);
        const again = await sent(1);
        expect(w.held).toHaveLength(5);
        expect((await sent(1)).answer.status).toBe(429);
        for (const h of w.held) h.ok();
        await Promise.all([...three, other, again].map((s) => s.done));
        expect([three[1], three[2], other, again].map((s) => s.answer.status)).toEqual([200, 200, 200, 200]);
        const last = await sent(1); w.held.at(-1)!.ok(); await last.done;
        expect(last.answer.status).toBe(200);
    });
});
