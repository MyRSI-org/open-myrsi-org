// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Announce a certificate. The REAL writer (lib/db/academy/announce.ts) against the Academy row store
// (tests/fixtures/academyWorld.ts), the post captured at postAnnouncementToRoom. Only the member announces their own
// certificate (the dispatcher-forced userId; a certificate they do not hold, another member's or withdrawn, refused in
// words; another org's the opaque cross-org denial); one post, never twice, two requests at once included; announced_at
// stamped only on `posted`, left NULL on no_channel, no_bot and failed; never for a Client (by the system Client ROLE
// ID, failing closed when it cannot be placed); the line names only the member, the certificate and the signer, in the
// About me channel, with no link.
// =============================================================================

const post = vi.hoisted(() => ({
    calls: [] as Array<{ organizationId: string; category: string; line: string; link: string | null }>,
    outcome: 'posted' as 'posted' | 'no_channel' | 'no_bot' | 'failed' | 'unconfirmed',
    /** When set, each post waits on it (two requests at once). */
    gate: null as Promise<void> | null,
    throws: false,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/notificationRooms', () => ({
    postAnnouncementToRoom: async (organizationId: string, category: string, a: { line: string; link: string | null }) => {
        post.calls.push({ organizationId, category, line: a.line, link: a.link });
        if (post.gate) await post.gate;
        if (post.throws) throw new Error('discord down');
        return post.outcome;
    },
}));

const { resetAcademyWorld, world, ORG, U, CLIENT_ROLE } = await import('./fixtures/academyWorld');
const { announceCertificate, announcementLine } = await import('../lib/db/academy/announce');
const { ACADEMY_WORDS } = await import('../lib/academy');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');

const MEDIC = 5;
const PILOT = 8;
const FOREIGN_CERT = 77;
const holdings = () => world.store.tables.user_certifications;
const holdingOf = (userId: number, certId: number) => holdings().find((h) => h.user_id === userId && h.certification_id === certId);

beforeEach(() => {
    resetAcademyWorld();
    post.calls = [];
    post.outcome = 'posted';
    post.gate = null;
    post.throws = false;
    const t = world.store.tables;
    t.users.find((u) => u.id === U.student)!.display_name = 'Vance';
    t.users.find((u) => u.id === U.manager)!.display_name = 'T. Aldren';
    t.certifications.push({ id: PILOT, organization_id: ORG, name: 'SAR Pilot II' }, { id: FOREIGN_CERT, organization_id: 'org-other', name: 'Theirs' });
    t.user_certifications = [
        { user_id: U.student, certification_id: MEDIC, awarded_at: '2026-09-22T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.student2, certification_id: PILOT, awarded_at: '2026-09-23T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.client, certification_id: MEDIC, awarded_at: '2026-09-24T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null, reviewed_by: null, announced_at: null },
        { user_id: U.student, certification_id: FOREIGN_CERT, awarded_at: '2026-09-25T09:00:00.000Z', awarded_by: null, reviewed_at: null, reviewed_by: null, announced_at: null },
    ];
});

describe('the member announces their own certificate, once', () => {
    it('posts one line in the About me channel naming only the member, the certificate and the signer, no link; stamps announced_at', async () => {
        const res = await announceCertificate(ORG, U.student, MEDIC);
        expect(post.calls).toEqual([{ organizationId: ORG, category: 'about_me', line: 'Vance holds Medic, issued by T. Aldren', link: null }]);
        expect(res).toEqual({ certificationId: MEDIC, announcedAt: expect.any(String) });
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBe(res.announcedAt);
        // Nothing else of the holding was touched.
        expect(holdingOf(U.student, MEDIC)).toMatchObject({ awarded_at: '2026-09-22T09:00:00.000Z', awarded_by: U.manager, reviewed_at: null });
    });

    it('the line carries no grade, note, reason or date, and a signer not on record is not named', () => {
        expect(announcementLine('Vance', 'Medic', 'T. Aldren')).toBe('Vance holds Medic, issued by T. Aldren');
        expect(announcementLine('Vance', 'Medic', null)).toBe('Vance holds Medic');
    });

    it('a second request, after the first posted, posts nothing and is refused in words', async () => {
        await announceCertificate(ORG, U.student, MEDIC);
        const first = holdingOf(U.student, MEDIC)!.announced_at;
        await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.CERT_ANNOUNCED.words);
        expect(post.calls).toHaveLength(1);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBe(first);
    });

    it('two requests at once post once: the claim is a compare-and-set on NULL', async () => {
        let open!: () => void;
        post.gate = new Promise<void>((r) => { open = r; });
        const both = Promise.allSettled([announceCertificate(ORG, U.student, MEDIC), announceCertificate(ORG, U.student, MEDIC)]);
        // Both requests have read the holding unannounced and gone for the claim before the first post returns.
        await new Promise((r) => setTimeout(r, 0));
        open();
        const settled = await both;
        expect(post.calls).toHaveLength(1);
        expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
        const refused = settled.find((s) => s.status === 'rejected') as PromiseRejectedResult;
        expect((refused.reason as Error).message).toBe(ACADEMY_WORDS.CERT_ANNOUNCED.words);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toEqual(expect.any(String));
    });
});

describe('announced_at is stamped only on posted', () => {
    for (const [outcome, code] of [['no_channel', 'ANNOUNCE_NO_CHANNEL'], ['no_bot', 'ANNOUNCE_NO_BOT'], ['failed', 'ANNOUNCE_FAILED']] as const) {
        it(`${outcome}: refused in its words, announced_at left NULL, and the member may try again`, async () => {
            post.outcome = outcome;
            const err = await announceCertificate(ORG, U.student, MEDIC).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(RenderableDenial);
            expect((err as Error).message).toBe(ACADEMY_WORDS[code].words);
            expect(holdingOf(U.student, MEDIC)!.announced_at).toBeNull();
            post.outcome = 'posted';
            await announceCertificate(ORG, U.student, MEDIC);
            expect(holdingOf(U.student, MEDIC)!.announced_at).toEqual(expect.any(String));
            expect(post.calls).toHaveLength(2);
        });
    }

    it('unconfirmed (Discord may have the post): refused in its words, the claim kept, and a second press posts nothing', async () => {
        post.outcome = 'unconfirmed';
        const err = await announceCertificate(ORG, U.student, MEDIC).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe(ACADEMY_WORDS.ANNOUNCE_UNCONFIRMED.words);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toEqual(expect.any(String));
        post.outcome = 'posted';
        await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.CERT_ANNOUNCED.words);
        expect(post.calls).toHaveLength(1);
    });

    it('a post that throws is failed: refused in words, announced_at left NULL', async () => {
        post.throws = true;
        await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.ANNOUNCE_FAILED.words);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBeNull();
    });
});

describe('only the member\'s own held certificate of this org', () => {
    it('another member\'s certificate, one never held and a withdrawn one are refused in words; nothing posted or written', async () => {
        // U.student2 holds PILOT; U.student does not.
        await expect(announceCertificate(ORG, U.student, PILOT)).rejects.toThrow(ACADEMY_WORDS.CERT_NOT_HELD.words);
        // Withdrawn: the row is deleted by the withdraw.
        world.store.tables.user_certifications = holdings().filter((h) => !(h.user_id === U.student && h.certification_id === MEDIC));
        const err = await announceCertificate(ORG, U.student, MEDIC).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe(ACADEMY_WORDS.CERT_NOT_HELD.words);
        expect(post.calls).toEqual([]);
        expect(holdingOf(U.student2, PILOT)!.announced_at).toBeNull();
    });

    it('another org\'s certificate, even one the caller holds a row of, and an id that is not one, are the opaque cross-org denial', async () => {
        const foreign = await announceCertificate(ORG, U.student, FOREIGN_CERT).catch((e: unknown) => e);
        expect(foreign).toBeInstanceOf(SecurityDenial);
        expect((foreign as Error).message).toBe('Certification does not belong to this organisation.');
        // A value that is no id is the ONE 404.
        for (const id of ['5', 0, null]) {
            const err = await announceCertificate(ORG, U.student, id).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as Error).message).toBe('That is no longer available.');
        }
        expect(post.calls).toEqual([]);
        expect(holdingOf(U.student, FOREIGN_CERT)!.announced_at).toBeNull();
    });

    it('a caller who is not a member of this org is refused; nothing posted', async () => {
        await expect(announceCertificate('org-other', U.student, MEDIC)).rejects.toBeInstanceOf(SecurityDenial);
        expect(post.calls).toEqual([]);
    });
});

describe('never for a Client, by the system Client ROLE ID', () => {
    it('a Client holding the certificate is refused; nothing posted or stamped', async () => {
        expect(world.store.tables.users.find((u) => u.id === U.client)!.role_id).toBe(CLIENT_ROLE);
        const err = await announceCertificate(ORG, U.client, MEDIC).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message).toBe('This area is not available to clients.');
        expect(post.calls).toEqual([]);
        expect(holdingOf(U.client, MEDIC)!.announced_at).toBeNull();
    });

    it('a Client role that cannot be placed refuses everyone (fail closed), in words; nothing posted', async () => {
        world.clientRoleUnplaced = true;
        await expect(announceCertificate(ORG, U.student, MEDIC)).rejects.toThrow(ACADEMY_WORDS.ANNOUNCE_UNCHECKED.words);
        expect(post.calls).toEqual([]);
        expect(holdingOf(U.student, MEDIC)!.announced_at).toBeNull();
    });
});
