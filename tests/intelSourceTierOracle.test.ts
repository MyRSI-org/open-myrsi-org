import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// Setting a source's tier is never an oracle for which org ids exist
// =============================================================================
// intel:set_source_tier (intel:manage) takes a partner org this org has an ACTIVE alliance with, one its own feed names,
// one it already holds a tier for, or one of its own feeds. Anything else, an org that exists on the platform or one that
// does not, the org itself, a Pending alliance, another org's feed, answers the SAME 404 in the same words, and writes
// nothing. A feed that names a partner org sets THAT partner's one tier. A tier change marks the subjects that source
// weighs on stale, for the tick.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { setSourceTier, ensureFeedTiers } = await import('../lib/db/intelSources');
const { ORG, OTHER, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { RenderableDenial } = await import('../lib/errors');

const ALLY = '00000000-0000-4000-8000-0000000000a1';
const PENDING = '00000000-0000-4000-8000-0000000000a2';
const STRANGER = '00000000-0000-4000-8000-0000000000a3';   // exists on the platform, no tie to us
const NOWHERE = '00000000-0000-4000-8000-0000000000a4';    // exists nowhere
const FEED_PARTNER = '00000000-0000-4000-8000-0000000000a5';
const DEPARTED = '00000000-0000-4000-8000-0000000000a6';   // left the platform; we still hold its tier
const FEED_MINE = '00000000-0000-4000-8000-000000000f01';
const FEED_NAMED = '00000000-0000-4000-8000-000000000f02';
const FEED_THEIRS = '00000000-0000-4000-8000-000000000f09';
const S1 = '00000000-0000-4000-8000-000000000101';
const S2 = '00000000-0000-4000-8000-000000000102';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    seedWorld(h.db, {
        organizations: [ORG, OTHER, ALLY, PENDING, STRANGER, FEED_PARTNER].map((id) => ({ id })),
        org_alliances: [
            { id: 'al-1', org_a_id: ALLY, org_b_id: ORG, status: 'Active' },
            { id: 'al-2', org_a_id: ORG, org_b_id: PENDING, status: 'Pending' },
            { id: 'al-3', org_a_id: STRANGER, org_b_id: OTHER, status: 'Active' },
        ],
        trusted_intel_feeds: [
            { id: FEED_MINE, organization_id: ORG, partner_organization_id: null },
            { id: FEED_NAMED, organization_id: ORG, partner_organization_id: FEED_PARTNER },
            { id: FEED_THEIRS, organization_id: OTHER, partner_organization_id: null },
        ],
        intel_source_tiers: [{ id: 't-dep', organization_id: ORG, partner_organization_id: DEPARTED, feed_id: null, tier: 'blocked' }],
        intel_subjects: [subject(S1, 'Target'), subject(S2, 'Bystander')],
        intel_reports: [
            record('00000000-0000-4000-8000-000000000201', S1, { origin: 'ext', source_feed_id: FEED_NAMED, created_by_id: null, review_state: 'accepted' }),
            record('00000000-0000-4000-8000-000000000202', S2, { origin: 'local' }),
        ],
    });
});

describe('anything not ours answers the SAME 404, and writes nothing', () => {
    const notOurs: Array<[string, Record<string, unknown>]> = [
        ['an org on the platform with no tie to us', { partnerOrganizationId: STRANGER }],
        ['an org id that exists nowhere', { partnerOrganizationId: NOWHERE }],
        ['an org we only have a Pending alliance with', { partnerOrganizationId: PENDING }],
        ['our own org', { partnerOrganizationId: ORG }],
        ['another org\'s feed', { feedId: FEED_THEIRS }],
        ['a feed id that exists nowhere', { feedId: '00000000-0000-4000-8000-000000000fff' }],
    ];
    for (const [what, source] of notOurs) {
        it(what, async () => {
            const before = JSON.stringify(h.db.rows('intel_source_tiers'));
            const err = await refused(setSourceTier(ORG, actor(MANAGE), { ...source, tier: 'trusted' }));
            expect(err).toBeInstanceOf(RenderableDenial);
            expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
            expect(err.message).toBe('That source is not available.');
            expect((err as InstanceType<typeof RenderableDenial>).clientCode).toBe('SOURCE_GONE');
            expect(JSON.stringify(h.db.rows('intel_source_tiers'))).toBe(before);
        });
    }

    it("our own org, even when one of our feeds names us (a self-loop the partner rule would otherwise admit)", async () => {
        h.db.rows('trusted_intel_feeds').push({ id: '00000000-0000-4000-8000-000000000f03', organization_id: ORG, partner_organization_id: ORG });
        const err = await refused(setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: ORG, tier: 'blocked' }));
        expect((err as InstanceType<typeof RenderableDenial>).httpStatus).toBe(404);
        expect(h.db.writes('intel_source_tiers')).toEqual([]);
    });

    it('the existing stranger and the id that exists nowhere are indistinguishable', async () => {
        const a = await refused(setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: STRANGER, tier: 'blocked' }));
        const b = await refused(setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: NOWHERE, tier: 'blocked' }));
        const shape = (e: Error) => JSON.stringify({ m: e.message, s: (e as InstanceType<typeof RenderableDenial>).httpStatus, c: (e as InstanceType<typeof RenderableDenial>).clientCode, d: (e as InstanceType<typeof RenderableDenial>).clientData });
        expect(shape(a)).toBe(shape(b));
        // Neither read the organizations table: existence is never asked.
        expect(h.db.calls.some((c) => c.table === 'organizations')).toBe(false);
    });
});

describe('what may be tiered', () => {
    it('an Active ally (either side of the alliance)', async () => {
        await setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: ALLY, tier: 'trusted' });
        expect(h.db.rows('intel_source_tiers').find((t) => t.partner_organization_id === ALLY)).toMatchObject({ tier: 'trusted', set_by: MANAGE, feed_id: null });
    });

    it('a partner that has left the platform, whose block we hold (a block outlives its partner)', async () => {
        await setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: DEPARTED, tier: 'review' });
        expect(h.db.rows('intel_source_tiers').filter((t) => t.partner_organization_id === DEPARTED)).toHaveLength(1);
        expect(h.db.rows('intel_source_tiers').find((t) => t.partner_organization_id === DEPARTED)?.tier).toBe('review');
    });

    it('our own feed; a feed naming a partner sets that partner\'s one tier, and marks the subjects it weighs on stale', async () => {
        await setSourceTier(ORG, actor(MANAGE), { feedId: FEED_MINE, tier: 'review' });
        expect(h.db.rows('intel_source_tiers').find((t) => t.feed_id === FEED_MINE)?.tier).toBe('review');
        await setSourceTier(ORG, actor(MANAGE), { feedId: FEED_NAMED, tier: 'blocked' });
        expect(h.db.rows('intel_source_tiers').find((t) => t.partner_organization_id === FEED_PARTNER)).toMatchObject({ tier: 'blocked', feed_id: null });
        expect(h.db.rows('intel_source_tiers').some((t) => t.feed_id === FEED_NAMED)).toBe(false);
        const stale = Object.fromEntries(h.db.rows('intel_subjects').map((s) => [s.id, s.stale_at !== null]));
        expect(stale).toEqual({ [S1]: true, [S2]: false });
    });

    it('a tier outside the four words, or no source / two sources, is refused in words', async () => {
        expect((await refused(setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: ALLY, tier: 'gold' }))).message).toMatch(/Trusted, Accepted, Review or Blocked/);
        expect((await refused(setSourceTier(ORG, actor(MANAGE), { tier: 'trusted' }))).message).toMatch(/Choose one source/);
        expect((await refused(setSourceTier(ORG, actor(MANAGE), { partnerOrganizationId: ALLY, feedId: FEED_MINE, tier: 'trusted' }))).message).toMatch(/Choose one source/);
    });

    it('every feed without a tier starts at Accepted; a tier already set is left alone', async () => {
        await setSourceTier(ORG, actor(MANAGE), { feedId: FEED_MINE, tier: 'review' });
        await ensureFeedTiers(ORG);
        expect(h.db.rows('intel_source_tiers').find((t) => t.feed_id === FEED_MINE)?.tier).toBe('review');
        expect(h.db.rows('intel_source_tiers').find((t) => t.partner_organization_id === FEED_PARTNER)?.tier).toBe('accepted');
        expect(h.db.rows('intel_source_tiers').some((t) => t.feed_id === FEED_THEIRS || t.organization_id === OTHER)).toBe(false);
    });
});
