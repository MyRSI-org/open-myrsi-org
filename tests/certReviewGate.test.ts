// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// "Still holds it" (admin:review_certification) and the certificate's interval (admin:update_certification's
// refreshMonths)
// =============================================================================
// The review sits on admin:award:certification ONLY (never revoke or config), is refused to a Client by name, and the
// REAL writer runs over the schema-true row store (tests/fixtures/consoleDb.ts): the member and the certificate are each
// asserted in-org (another org's is the cross-org SecurityDenial, nothing written), a member who does not hold it is
// refused in words (409) with nothing written, and a holding is renewed: reviewed_at now, reviewed_by the awarder. The
// interval: the months are the client's, the set time the server's (stamped on a change, kept on the same number), a
// number outside 1 to 60 refused in words, nothing written.

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToPermission: async () => undefined }));

import { makeConsoleDb } from './fixtures/consoleDb';
import { reviewCertification, updateCertification } from '../lib/db/system';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { CERT_NOT_HELD_WORDS, REFRESH_MONTHS_WORDS } from '../lib/certCurrency';
import { cache } from '../lib/cache';

const { fullPermissionMap, CLIENT_DENIED_ACTIONS, actions } = await import('../api/services');

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const MEMBER = 1001;
const AWARDER = 1003;
const STRANGER = 1009;
const AWARDED = '2024-02-01T00:00:00.000Z';

const user = (id: number, org: string): Row => ({ id, organization_id: org, name: `user${id}`, role_id: 2, deleted_at: null, created_at: AWARDED });

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    cache.clear();
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {} }],
        users: [user(MEMBER, ORG), user(1002, ORG), user(AWARDER, ORG), user(STRANGER, OTHER)],
        certifications: [
            { id: 41, organization_id: ORG, name: 'Medic', refresh_months: null, refresh_set_at: null },
            { id: 49, organization_id: OTHER, name: 'Theirs', refresh_months: null, refresh_set_at: null },
        ],
        user_certifications: [
            { user_id: MEMBER, certification_id: 41, awarded_at: AWARDED, awarded_by: AWARDER, reviewed_at: null, reviewed_by: null },
            { user_id: MEMBER, certification_id: 49, awarded_at: AWARDED, awarded_by: null, reviewed_at: null, reviewed_by: null },
        ],
    });
});

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const holding = (userId: number, certId: number) => h.db.rows('user_certifications').find((r) => r.user_id === userId && r.certification_id === certId);

describe('the gate', () => {
    it('admin:award:certification only; refused to a Client by name; the handler is wired', () => {
        expect(fullPermissionMap['admin:review_certification']).toBe('admin:award:certification');
        expect(CLIENT_DENIED_ACTIONS.has('admin:review_certification')).toBe(true);
        expect(typeof actions['admin:review_certification']).toBe('function');
    });
});

describe('Still holds it renews the holding', () => {
    it('reviewed_at now and reviewed_by the awarder; nothing else on the holding moves', async () => {
        const before = Date.now();
        await actions['admin:review_certification']({ targetUserId: MEMBER, certificationId: 41, userId: AWARDER, organizationId: ORG } as never);
        const row = holding(MEMBER, 41);
        expect(row?.reviewed_by).toBe(AWARDER);
        expect(Date.parse(String(row?.reviewed_at))).toBeGreaterThanOrEqual(before);
        expect(row?.awarded_at).toBe(AWARDED);
        expect(row?.awarded_by).toBe(AWARDER);
    });

    it('a member who does not hold it is refused in words (409), and nothing is written', async () => {
        const e = await caught(reviewCertification(1002, 41, AWARDER, ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect((e as RenderableDenial).httpStatus).toBe(409);
        expect((e as Error).message).toBe(CERT_NOT_HELD_WORDS);
        expect(h.db.rows('user_certifications').filter((r) => r.reviewed_at !== null)).toEqual([]);
    });

    it("another org's member, or another org's certificate (even one the member holds), is the cross-org denial; nothing written", async () => {
        for (const p of [reviewCertification(STRANGER, 41, AWARDER, ORG), reviewCertification(MEMBER, 49, AWARDER, ORG), reviewCertification(MEMBER, 'x' as unknown as number, AWARDER, ORG)]) {
            const e = await caught(p);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect((e as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        }
        expect(h.db.writes('user_certifications')).toEqual([]);
    });
});

describe("the certificate's refresh interval (admin:update_certification)", () => {
    const cert = () => h.db.rows('certifications').find((c) => c.id === 41);

    it('the months are the client\'s and the set time the server\'s: stamped on a change, kept on the same number, cleared with none', async () => {
        await updateCertification({ id: 41, name: 'Medic', refreshMonths: 12, refreshSetAt: '2001-01-01T00:00:00.000Z' }, ORG);
        const first = cert();
        expect(first?.refresh_months).toBe(12);
        expect(first?.refresh_set_at).not.toBe('2001-01-01T00:00:00.000Z');
        expect(Date.now() - Date.parse(String(first?.refresh_set_at))).toBeLessThan(60_000);
        const stamped = first?.refresh_set_at;
        h.db.tables.certifications = h.db.tables.certifications.map((c) => (c.id === 41 ? { ...c, refresh_set_at: '2026-01-01T00:00:00.000Z' } : c));
        await updateCertification({ id: 41, name: 'Medic', refreshMonths: 12 }, ORG);
        expect(cert()?.refresh_set_at).toBe('2026-01-01T00:00:00.000Z');
        await updateCertification({ id: 41, name: 'Medic', refreshMonths: 24 }, ORG);
        expect(cert()?.refresh_months).toBe(24);
        expect(cert()?.refresh_set_at).not.toBe('2026-01-01T00:00:00.000Z');
        await updateCertification({ id: 41, name: 'Medic', refreshMonths: null }, ORG);
        expect(cert()).toMatchObject({ refresh_months: null, refresh_set_at: null });
        expect(stamped).toBeTruthy();
    });

    it('an edit that sends no months leaves the interval alone', async () => {
        h.db.tables.certifications = h.db.tables.certifications.map((c) => (c.id === 41 ? { ...c, refresh_months: 6, refresh_set_at: '2026-01-01T00:00:00.000Z' } : c));
        await updateCertification({ id: 41, name: 'Medic II' }, ORG);
        expect(cert()).toMatchObject({ name: 'Medic II', refresh_months: 6, refresh_set_at: '2026-01-01T00:00:00.000Z' });
    });

    it.each([0, 61, 1.5, '12'])('%s months is refused in words (400), nothing written', async (months) => {
        const e = await caught(updateCertification({ id: 41, name: 'Medic', refreshMonths: months as number }, ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect((e as RenderableDenial).httpStatus).toBe(400);
        expect((e as Error).message).toBe(REFRESH_MONTHS_WORDS);
        expect(h.db.writes('certifications')).toEqual([]);
    });

    it("another org's certificate is the cross-org denial before anything is read or written", async () => {
        const e = await caught(updateCertification({ id: 49, name: 'Mine', refreshMonths: 12 }, ORG));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes('certifications')).toEqual([]);
        expect(h.db.rows('certifications').find((c) => c.id === 49)).toMatchObject({ name: 'Theirs', refresh_months: null });
    });
});

describe('your own certificate is someone else\'s to renew', () => {
    const review = (permissions: string[], targetUserId: unknown = MEMBER) => caught(Promise.resolve().then(() =>
        actions['admin:review_certification']({ targetUserId, certificationId: 41, userId: MEMBER, organizationId: ORG, user: { id: MEMBER, permissions } } as never)));

    it('refused in the words an award to yourself is refused in, and nothing is written', async () => {
        for (const e of [await review(['admin:award:certification']), await caught(reviewCertification(MEMBER, 41, MEMBER, ORG))]) {
            expect(e).toBeInstanceOf(RenderableDenial);
            expect((e as RenderableDenial).clientCode).toBe('SELF_AWARD');
            expect((e as RenderableDenial).httpStatus).toBe(403);
        }
        expect(h.db.writes('user_certifications')).toEqual([]);
    });

    it('an admin who sets the roles renews their own: an org\'s last admin has nobody above them to ask', async () => {
        expect(await review(['admin:award:certification', 'admin:config:roles'])).toBeNull();
        expect(holding(MEMBER, 41)?.reviewed_by).toBe(MEMBER);
    });

    it('your own id sent as text is no way round it: no member id, 400, nothing written', async () => {
        expect(await review(['admin:award:certification'], String(MEMBER))).toMatchObject({ message: 'Choose a member.' });
        expect(h.db.writes('user_certifications')).toEqual([]);
    });
});
