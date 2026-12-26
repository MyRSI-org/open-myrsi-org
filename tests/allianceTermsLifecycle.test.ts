// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A term's life
// =============================================================================
// The REAL writers (lib/db/alliances/terms.ts) on the two-org row store: a term is the grantor's row, granted one way and
// owed to the partner's signers; a MUTUAL kind accepted writes the acceptor's own grant back, in its own tenant, by its
// own act; either side drops only its own grant (a written term either party), and a drop holds at once; a written term
// is 1 to 140 characters, never cut; one open term per grantor, alliance and kind; only the receiving org answers; only
// between allies. Each act goes on both timelines and is signalled to both orgs.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, rowsOf, owedTo, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, seedInherited, terms, termsOf, termEvents } = await import('./fixtures/allianceTermsWorld');
const t = await import('../lib/db/alliances/terms');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
const { ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');
const { SecurityDenial } = await import('../lib/errors');

const THIRD = '33333333-3333-4333-8333-333333333333';
const propose = (kind: string, extra: Record<string, unknown> = {}, org = ORG_A, actor: number = U.aSigner) =>
    t.proposeTerm(org, { partnerOrgId: org === ORG_A ? ORG_B : ORG_A, kind, ...extra }, actor);
const rowOf = (id: string) => terms().find((r) => r.id === id)!;

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
});

describe('a proposal', () => {
    it('is the grantor\'s row, proposed by the session\'s member, owed to the partner\'s signers in their tenant; nothing in force yet', async () => {
        const { termId } = await propose('intel_exchange');
        expect(rowOf(termId)).toMatchObject({
            organization_id: ORG_A, partner_org_id: ORG_B, kind: 'intel_exchange', state: 'proposed', inherited: false,
            proposed_by: U.aSigner, body: null, ceiling: null,
        });
        expect(await t.termInForce(ORG_A, ORG_B, 'intel_exchange')).toBe(false);
        expect(owedTo('alliance_terms', termId)).toEqual([`B:${U.bSigner}`, `B:${U.bSigner2}`]);
        expect(termEvents(termId).sort()).toEqual(['A:proposed', 'B:proposed']);
        expect(world.broadcasts.filter((b) => b.event === 'alliance_update').map((b) => [b.org, b.payload])).toEqual([
            [ORG_A, { allianceId: expect.any(String), kind: 'terms' }], [ORG_B, { allianceId: expect.any(String), kind: 'terms' }],
        ]);
    });

    it('one open term per grantor, alliance and kind: a second is TERM_OPEN (409), and so is the database\'s 23505; nothing more written', async () => {
        await propose('joint_ops');
        await expect(propose('joint_ops')).rejects.toMatchObject({ clientCode: 'TERM_OPEN', httpStatus: 409 });
        expect(termsOf(ORG_A, 'joint_ops')).toHaveLength(1);
        world.store.fail = (c) => (c.table === 'alliance_terms' && c.verb === 'insert' ? { code: '23505', message: 'dup' } : null);
        await expect(propose('intel_exchange')).rejects.toMatchObject({ clientCode: 'TERM_OPEN', httpStatus: 409 });
        expect(termsOf(ORG_A, 'intel_exchange')).toHaveLength(0);
    });

    it('only between allies: a Neutral standing is NOT_ALLIES, no relationship (or a third org) the ONE 404; nothing written', async () => {
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: THIRD, kind: 'written', body: 'Fly together' }, U.aSigner))
            .rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: 'not-an-org', kind: 'written', body: 'x' }, U.aSigner)).rejects.toBeInstanceOf(SecurityDenial);
        world.store.tables.org_alliances[0].type = 'Neutral';
        await expect(propose('written', { body: 'Fly together' })).rejects.toMatchObject({ clientCode: 'NOT_ALLIES', message: ALLIANCE_WORDS.NOT_ALLIES.words, httpStatus: 409 });
        expect(terms()).toEqual([]);
        expect(rowsOf('alliance_terms')).toEqual([]);
    });
});

describe('a written term: 1 to 140 characters, never cut', () => {
    it('takes 140 after trimming, and refuses 141, nothing, or words on a wired term, in words, writing nothing', async () => {
        const words = 'w'.repeat(140);
        const { termId } = await propose('written', { body: `  ${words}  ` });
        expect(rowOf(termId)).toMatchObject({ kind: 'written', body: words, state: 'proposed' });
        for (const body of ['w'.repeat(141), '   ', 42]) {
            await expect(propose('written', { body })).rejects.toThrow(t.TERMS_WORDS.BODY);
        }
        await expect(propose('joint_ops', { body: 'and this' })).rejects.toThrow(t.TERMS_WORDS.BODY_WIRED);
        await expect(propose('intel_exchange', { scope: { pageIds: [] } })).rejects.toThrow(t.TERMS_WORDS.SCOPE_SHAPE);
        await expect(propose('alliance_of_one')).rejects.toThrow(t.TERMS_WORDS.KIND);
        expect(terms()).toHaveLength(1);
    });

    it('several may wait at once; a manager may propose and withdraw one; accepting one grants nothing back', async () => {
        const first = await t.proposeWrittenTerm(ORG_A, ORG_B, 'We escort your haulers', U.aSender);
        const second = await t.proposeWrittenTerm(ORG_A, ORG_B, 'We share salvage', U.aSender);
        expect(rowOf(first.termId)).toMatchObject({ proposed_by: U.aSender, state: 'proposed' });
        await t.withdrawWrittenTerm(ORG_A, second.termId, U.aSender);
        expect(rowOf(second.termId)).toMatchObject({ state: 'withdrawn' });
        await t.acceptTerm(ORG_B, first.termId, U.bSigner);
        expect(rowOf(first.termId)).toMatchObject({ state: 'in_force', decided_at: expect.any(String) });
        expect(terms().filter((r) => r.organization_id === ORG_B)).toEqual([]);
    });
});

describe('accepting', () => {
    it('a mutual term goes in force and writes the acceptor\'s own grant back, in its own tenant, by its own act', async () => {
        const { termId } = await propose('intel_exchange');
        expect(await t.acceptTerm(ORG_B, termId, U.bSigner)).toMatchObject({ state: 'in_force', partnerOrgId: ORG_A });
        expect(rowOf(termId)).toMatchObject({ state: 'in_force', decided_at: expect.any(String) });
        expect(termsOf(ORG_B, 'intel_exchange')).toEqual([expect.objectContaining({
            partner_org_id: ORG_A, alliance_id: rowOf(termId).alliance_id, state: 'in_force', inherited: false, proposed_by: U.bSigner,
        })]);
        expect(await t.termInForce(ORG_A, ORG_B, 'intel_exchange')).toBe(true);
        expect(await t.termInForce(ORG_B, ORG_A, 'intel_exchange')).toBe(true);
        expect(await t.partnersWithTerm(ORG_A, 'intel_exchange', 'granted')).toEqual([ORG_B]);
        expect(await t.partnersWithTerm(ORG_A, 'intel_exchange', 'received')).toEqual([ORG_B]);
        expect(termEvents(termId).sort()).toEqual(['A:accepted', 'A:proposed', 'B:accepted', 'B:proposed']);
    });

    it('the acceptor\'s own waiting proposal of the same kind goes in force (one row, never two); one already in force stays one', async () => {
        const theirs = await propose('joint_ops', {}, ORG_B, U.bSigner);
        const ours = await propose('joint_ops');
        await t.acceptTerm(ORG_B, ours.termId, U.bSigner);
        expect(termsOf(ORG_B, 'joint_ops')).toEqual([expect.objectContaining({ id: theirs.termId, state: 'in_force' })]);
        seedInherited(ORG_B, 'intel_exchange', 'c0c00000-0000-4000-8000-0000000000c0');
        const ask = await propose('intel_exchange');
        await t.acceptTerm(ORG_B, ask.termId, U.bSigner);
        expect(termsOf(ORG_B, 'intel_exchange')).toHaveLength(1);
    });

    it('a grant back that cannot be written undoes the accept, and nothing is told', async () => {
        const { termId } = await propose('joint_ops');
        world.store.fail = (c) => (c.table === 'alliance_terms' && c.verb === 'insert' ? { code: 'XX000', message: 'down' } : null);
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toThrow('The term could not be accepted');
        expect(rowOf(termId)).toMatchObject({ state: 'proposed', decided_at: null });
        expect(rowsOf('alliance_terms_changed')).toEqual([]);
    });

    it('only the receiving org answers: the proposer, a third org and a malformed id get the ONE 404; a second answer too', async () => {
        const { termId } = await propose('intel_exchange');
        for (const act of [() => t.acceptTerm(ORG_A, termId, U.aSigner), () => t.declineTerm(ORG_A, termId, U.aSigner), () => t.acceptTerm(ORG_B, 'nope', U.bSigner)]) {
            const e = await act().then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
        await expect(t.acceptTerm(THIRD, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(rowOf(termId)).toMatchObject({ state: 'proposed' });
        await t.declineTerm(ORG_B, termId, U.bSigner);
        expect(rowOf(termId)).toMatchObject({ state: 'declined', decided_at: expect.any(String) });
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(t.declineTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(termsOf(ORG_B, 'intel_exchange')).toEqual([]);
    });
});

describe('dropping, at once', () => {
    it('per direction: our grant dropped stops at once and leaves theirs in force', async () => {
        const { termId } = await propose('joint_ops');
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        await t.dropTerm(ORG_A, termId, U.aSigner);
        expect(rowOf(termId)).toMatchObject({ state: 'dropped', dropped_by_org: ORG_A, dropped_at: expect.any(String) });
        expect(await t.termInForce(ORG_A, ORG_B, 'joint_ops')).toBe(false);
        expect(await t.termInForce(ORG_B, ORG_A, 'joint_ops')).toBe(true);
        expect(await t.partnersWithTerm(ORG_A, 'joint_ops', 'granted')).toEqual([]);
        expect(await t.partnersWithTerm(ORG_A, 'joint_ops', 'received')).toEqual([ORG_B]);
        await expect(t.dropTerm(ORG_A, termId, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
    });

    it('their wired grant to us is not ours to drop (TERM_NOT_YOURS); a written term either party drops', async () => {
        const { termId } = await propose('joint_ops');
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        await expect(t.dropTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'TERM_NOT_YOURS', httpStatus: 409 });
        expect(rowOf(termId)).toMatchObject({ state: 'in_force' });
        const written = await propose('written', { body: 'We share salvage' });
        await t.acceptTerm(ORG_B, written.termId, U.bSigner);
        await t.dropTerm(ORG_B, written.termId, U.bSigner);
        expect(rowOf(written.termId)).toMatchObject({ state: 'dropped', dropped_by_org: ORG_B });
    });

    it('our own waiting proposal dropped is withdrawn; theirs waiting on us is not ours to drop', async () => {
        const mine = await propose('intel_exchange');
        await t.dropTerm(ORG_A, mine.termId, U.aSigner);
        expect(rowOf(mine.termId)).toMatchObject({ state: 'withdrawn' });
        expect(rowOf(mine.termId).dropped_at ?? null).toBeNull();
        const theirs = await propose('joint_ops', {}, ORG_B, U.bSigner);
        await expect(t.dropTerm(ORG_A, theirs.termId, U.aSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(t.withdrawWrittenTerm(ORG_A, theirs.termId, U.aSender)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(rowOf(theirs.termId)).toMatchObject({ state: 'proposed' });
    });
});

describe('who hears it', () => {
    it('accepted, declined and dropped tell both orgs\' signers in their own tenants, never the actor, a Client or a manager; fixed words', async () => {
        const { termId } = await propose('written', { body: 'Secret words about salvage' });
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        const told = rowsOf('alliance_terms_changed', termId).map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${String(r.user_id)}`).sort();
        expect(told).toEqual([`A:${U.aSigner}`, `B:${U.bSigner2}`]);
        for (const r of [...rowsOf('alliance_terms_changed'), ...rowsOf('alliance_terms')]) {
            expect(`${String(r.title)} ${String(r.body)}`).not.toMatch(/salvage|written|Azure|Crimson/i);
        }
        expect(rowsOf('alliance_terms_changed')[0]).toMatchObject(ALLIANCE_NOTICE_WORDS.alliance_terms_changed.accepted);
        expect(rowsOf('alliance_terms', termId)[0]).toMatchObject(ALLIANCE_NOTICE_WORDS.alliance_terms);
    });
});

describe('the intelligence exchange rides on the sharing agreement', () => {
    const agreementOf = (org: string) => world.store.tables.alliance_sharing.find((r) => r.organization_id === org)!;

    it('proposing it needs our own agreement live: unsigned or withdrawn is NO_AGREEMENT and nothing is written', async () => {
        for (const state of ['unsigned', 'withdrawn']) {
            agreementOf(ORG_A).state = state;
            await expect(propose('intel_exchange')).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT', httpStatus: 409 });
        }
        expect(terms()).toEqual([]);
        await propose('joint_ops');
        expect(termsOf(ORG_A, 'joint_ops')).toHaveLength(1);
    });

    it('accepting it (which grants it back) needs both agreements live; the proposal waits', async () => {
        const { termId } = await propose('intel_exchange');
        agreementOf(ORG_B).state = 'unsigned';
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT', httpStatus: 409 });
        expect(rowOf(termId)).toMatchObject({ state: 'proposed' });
        expect(termsOf(ORG_B, 'intel_exchange')).toEqual([]);
        agreementOf(ORG_B).state = 'live';
        agreementOf(ORG_A).state = 'unsigned';
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'NO_AGREEMENT' });
        agreementOf(ORG_A).state = 'live';
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        expect(await t.termInForce(ORG_B, ORG_A, 'intel_exchange')).toBe(true);
    });

    it('our half is not dropped while our agreement is live (withdrawing sharing ends it); with ours withdrawn it drops', async () => {
        const { termId } = await propose('intel_exchange');
        await t.acceptTerm(ORG_B, termId, U.bSigner);
        await expect(t.dropTerm(ORG_A, termId, U.aSigner)).rejects.toMatchObject({
            clientCode: 'EXCHANGE_BY_SHARING', httpStatus: 409, message: 'The intelligence exchange ends when sharing is withdrawn.',
        });
        expect(rowOf(termId)).toMatchObject({ state: 'in_force' });
        agreementOf(ORG_A).state = 'withdrawn';
        await t.dropTerm(ORG_A, termId, U.aSigner);
        expect(rowOf(termId)).toMatchObject({ state: 'dropped', dropped_by_org: ORG_A });
    });

    it('withdrawing sharing ends the exchange both ways (a waiting one too, its owed rows closed); other terms stay', async () => {
        const { withdrawSharing } = await import('../lib/db/alliances/sharing');
        seedInherited(ORG_A, 'intel_exchange', 'e1e10000-0000-4000-8000-0000000000e1');
        seedInherited(ORG_A, 'joint_ops', 'e2e20000-0000-4000-8000-0000000000e2');
        const waiting = await propose('intel_exchange', {}, ORG_B, U.bSigner);
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        expect(rowOf('e1e10000-0000-4000-8000-0000000000e1')).toMatchObject({ state: 'ended' });
        expect(rowOf(waiting.termId)).toMatchObject({ state: 'ended' });
        expect(owedTo('alliance_terms', waiting.termId)).toEqual([]);
        expect(rowOf('e2e20000-0000-4000-8000-0000000000e2')).toMatchObject({ state: 'in_force' });
        expect(await t.termInForce(ORG_A, ORG_B, 'intel_exchange')).toBe(false);
        expect(await t.termInForce(ORG_A, ORG_B, 'joint_ops')).toBe(true);
    });
});
