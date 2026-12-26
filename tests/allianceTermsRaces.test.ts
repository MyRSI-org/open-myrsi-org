// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A term act racing an end or another answer
// =============================================================================
// The REAL terms writers (lib/db/alliances/terms.ts) and the REAL end paths (lib/db/alliances.ts updateAllianceType and
// dissolveAlliance, lib/db/alliances/sharing.ts withdrawSharing) on the two-org row store, with the second request let in
// at a chosen point of the first:
//   - `race.op`: just before or just after the first query of a table and verb (the service client wrapped);
//   - `race.holder`: at the first permission-holder lookup (oweTerms reads the receiving org's signers there, before it
//     writes any owed row).
// Held: a proposal never leaves owed work on a term nobody can answer (an end landing inside oweTerms); an accept racing
// a reclassify after its claim ends with nothing in force on the Neutral pair, its grant back included; an accept that
// lost its claim writes no grant back and tells nobody.

const race = vi.hoisted(() => ({
    op: null as null | { table: string; verb: string; when: 'before' | 'after'; run: () => Promise<unknown> },
    holder: null as null | (() => Promise<unknown>),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/allianceWorld');
    const base = w.supabaseServerMock();
    const WRITES = new Set(['insert', 'update', 'upsert', 'delete']);
    /** The row store's builder, with `race.op` let in around its terminal call. */
    const wrap = (table: string, b: Record<string, unknown>): unknown => {
        let verb = 'select';
        const fire = async (when: 'before' | 'after'): Promise<void> => {
            const r = race.op;
            if (!r || r.table !== table || r.verb !== verb || r.when !== when) return;
            race.op = null;
            await r.run();
        };
        const p: Record<string, unknown> = new Proxy(b, {
            get(target, prop) {
                const v = target[prop as string];
                if (typeof v !== 'function') return v;
                if (prop === 'then') {
                    return (res: (x: unknown) => unknown, rej?: (e: unknown) => unknown) => (async () => {
                        await fire('before');
                        const out = await new Promise((ok, no) => (v as (a: unknown, b: unknown) => unknown).call(target, ok, no));
                        await fire('after');
                        return out;
                    })().then(res, rej);
                }
                if (prop === 'maybeSingle' || prop === 'single') {
                    return async () => {
                        await fire('before');
                        const out = await (v as () => Promise<unknown>).call(target);
                        await fire('after');
                        return out;
                    };
                }
                return (...args: unknown[]) => {
                    if (WRITES.has(prop as string)) verb = prop as string;
                    const out = (v as (...a: unknown[]) => unknown).apply(target, args);
                    return out === target ? p : out;
                };
            },
        });
        return p;
    };
    return { ...base, supabase: { ...base.supabase, from: (t: string) => wrap(t, base.supabase.from(t) as Record<string, unknown>) } };
});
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
        usersHoldingPermission: async (...args: Parameters<typeof w.holdersOf>) => {
            const run = race.holder;
            race.holder = null;
            if (run) await run();
            return w.holdersOf(...args);
        },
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

const { resetAllianceWorld, world, rowsOf, openOwed, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, terms, termsOf, PAIR } = await import('./fixtures/allianceTermsWorld');
const t = await import('../lib/db/alliances/terms');
const alliances = await import('../lib/db/alliances');
const sharing = await import('../lib/db/alliances/sharing');

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    race.op = null;
    race.holder = null;
});

const stateOf = (id: string) => terms().find((r) => r.id === id)?.state;
/** A's one term of a kind (the proposal refused, so its id is read off the store). */
const aTerm = (kind: string) => {
    const rows = termsOf(ORG_A, kind);
    expect(rows).toHaveLength(1);
    return rows[0].id as string;
};
const resolvedBy = (id: string) => [...new Set(rowsOf('alliance_terms', id).map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${String(r.resolved_by)}`))];
const told = (outcome: string) => world.notifies.filter((n) => n.type === 'alliance_terms_changed'
    && (n.metadata as { outcome?: string } | undefined)?.outcome === outcome);

describe('an end landing inside the proposal\'s owe: no owed work is left on an ended term', () => {
    it.each([
        ['a reclassify off Alliance', 'written', 'NOT_ALLIES', () => alliances.updateAllianceType(PAIR, ORG_B, 'Neutral', U.bSigner)],
        ['a dissolve', 'written', 'NOT_ALLIES', () => alliances.dissolveAlliance(PAIR, ORG_B, U.bSigner)],
        ['a withdrawn agreement (the exchange)', 'intel_exchange', 'NO_AGREEMENT', () => sharing.withdrawSharing(ORG_B, ORG_A, U.bSigner)],
    ] as const)('%s: the proposal is refused, the term ended and B\'s owed rows closed', async (_w, kind, code, end) => {
        race.holder = end;
        const input = kind === 'written' ? { partnerOrgId: ORG_B, kind, body: 'We escort your haulers' } : { partnerOrgId: ORG_B, kind };
        await expect(t.proposeTerm(ORG_A, input, U.aSigner)).rejects.toMatchObject({ clientCode: code });
        const id = aTerm(kind);
        expect(stateOf(id)).toBe('ended');
        expect(rowsOf('alliance_terms', id).length).toBeGreaterThan(0);
        expect(openOwed('alliance_terms', id)).toEqual([]);
        expect(resolvedBy(id)).toEqual(['B:system:closed']);
        expect(await t.proposedTermIdsFrom(ORG_A, ORG_B)).toEqual([]);
    });

    it('an end landing after the owe finds the rows and closes them itself', async () => {
        race.op = { table: 'alliance_terms', verb: 'select', when: 'after', run: () => alliances.updateAllianceType(PAIR, ORG_B, 'Neutral', U.bSigner) };
        // The select after the insert is the proposal's own read again; the end lands right after it.
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind: 'written', body: 'Escorts' }, U.aSigner)).rejects.toMatchObject({ clientCode: 'NOT_ALLIES' });
        const id = aTerm('written');
        expect(stateOf(id)).toBe('ended');
        expect(openOwed('alliance_terms', id)).toEqual([]);
    });
});

describe('a reclassify landing before the proposal\'s insert: the end could not see it, the proposal ends it', () => {
    it('the proposal is NOT_ALLIES, the term ended, B owes nothing', async () => {
        race.op = { table: 'alliance_terms', verb: 'insert', when: 'before', run: () => alliances.updateAllianceType(PAIR, ORG_B, 'Neutral', U.bSigner) };
        await expect(t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind: 'written', body: 'Escorts' }, U.aSigner)).rejects.toMatchObject({ clientCode: 'NOT_ALLIES' });
        const id = aTerm('written');
        expect(stateOf(id)).toBe('ended');
        expect(openOwed('alliance_terms', id)).toEqual([]);
        expect(resolvedBy(id)).toEqual(['B:system:closed']);
    });
});

describe('an accept racing a reclassify after its claim', () => {
    it('a written term: the accept is refused, the term ended, nobody told it was accepted', async () => {
        const { termId } = await t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind: 'written', body: 'Escorts' }, U.aSigner);
        race.op = { table: 'alliance_terms', verb: 'update', when: 'after', run: () => alliances.updateAllianceType(PAIR, ORG_A, 'Neutral', U.aSigner) };
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(stateOf(termId)).toBe('ended');
        expect(openOwed('alliance_terms', termId)).toEqual([]);
        expect(told('accepted')).toEqual([]);
    });

    it('a mutual term: the grant back written after the end is ended too; nothing is in force on the Neutral pair', async () => {
        const { termId } = await t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind: 'joint_ops' }, U.aSigner);
        race.op = { table: 'alliance_terms', verb: 'update', when: 'after', run: () => alliances.updateAllianceType(PAIR, ORG_A, 'Neutral', U.aSigner) };
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(termsOf(ORG_B, 'joint_ops')).toHaveLength(1);
        expect(terms().filter((r) => r.state === 'in_force')).toEqual([]);
        expect(told('accepted')).toEqual([]);
    });
});

describe('an accept that lost its claim: no grant back, nobody told', () => {
    it('a decline lands first: the accept is RECORD_GONE, B grants nothing back, only the decline is told', async () => {
        const { termId } = await t.proposeTerm(ORG_A, { partnerOrgId: ORG_B, kind: 'joint_ops' }, U.aSigner);
        race.op = { table: 'alliance_terms', verb: 'update', when: 'before', run: () => t.declineTerm(ORG_B, termId, U.bSigner2) };
        await expect(t.acceptTerm(ORG_B, termId, U.bSigner)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(stateOf(termId)).toBe('declined');
        expect(termsOf(ORG_B, 'joint_ops')).toEqual([]);
        expect(resolvedBy(termId)).toEqual([`B:user:${U.bSigner2}`]);
        expect(told('accepted')).toEqual([]);
        expect(told('declined').length).toBeGreaterThan(0);
    });
});
