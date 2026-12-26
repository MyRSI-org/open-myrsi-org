// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Alliances follow-ups: `alliance_partners?for=` never names a partner withheld from the reader
// (lib/db/alliances/reads/partners.ts, intelSight.ts readPartnerSight)
// =============================================================================
// The REAL reader on the two-org row store. ORG_B's Intelligence subject in ORG_A is the org subject filed under its code;
// whether the reader may open it and what it holds above them are Intelligence's OWN readers (readListedSubjects,
// readSubjectSight), modelled per subject by the level its records sit at, as allianceBoardWithheld models them. Above the
// reader: ORG_B is in no picker (Create operation and Administer, the Raise bulletin modal, the client record's "Flies
// with"), and a client's mark naming it is `{ withheld: true }`, never its id or name. At or under: it is listed as before.

const h = vi.hoisted(() => ({ level: {} as Record<string, number> }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/intel/reads/subject', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/intel/reads/subject')>()),
    readListedSubjects: async (_org: string, reader: { level: number }, _b: unknown, ids: readonly string[]) =>
        new Set(ids.filter((id) => h.level[id] !== undefined && reader.level >= h.level[id])),
    readSubjectSight: async (_org: string, reader: { level: number }, _b: unknown, id: string) => {
        const clears = h.level[id] !== undefined && reader.level >= h.level[id];
        return { records: clears ? 1 : 0, listing: clears ? 1 : 0, above: h.level[id] !== undefined && !clears ? 1 : 0 };
    },
}));

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, PAIR } = await import('./fixtures/allianceTermsWorld');
const { readAlliancePartners } = await import('../lib/db/alliances/reads/partners');
const { landAlliancePartners } = await import('../lib/alliancePartners');

const SUBJECT = '5b000000-0000-4000-8000-0000000000b5';
const reader = (level: number) => ({ id: U.aSender, permissions: ['operations:create', 'intel:create', 'request:dispatch'], clearanceLevel: { level }, limitingMarkers: [] });
const term = (from: string, to: string, kind: string) => world.store.tables.alliance_terms.push({
    id: `t-${from}-${kind}`, organization_id: from, partner_org_id: to, alliance_id: PAIR, kind, body: null, ceiling: null,
    state: 'in_force', inherited: false, proposed_by: null, proposed_at: '2026-10-20T00:00:00.000Z', decided_at: '2026-10-21T00:00:00.000Z',
    dropped_by_org: null, dropped_at: null,
});

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    const t = world.store.tables;
    term(ORG_A, ORG_B, 'joint_ops');
    term(ORG_B, ORG_A, 'joint_ops');
    term(ORG_A, ORG_B, 'partner_priority');
    Object.assign(t.alliance_sharing.find((r) => r.organization_id === ORG_A)!, {
        send_advisories: true, send_reports: true, send_places: false, report_words: ['hostile'], send_bulletins: true, ceiling: 2,
    });
    t.alliance_partner_clients = [{ organization_id: ORG_A, user_id: U.aClient, partner_org_id: ORG_B, marked_by: null, marked_at: '2026-10-22T00:00:00.000Z' }];
    // ORG_B's subject in OUR Intelligence, filed under its short code; its records sit at level 3.
    t.intel_subjects = [{ id: SUBJECT, organization_id: ORG_A, kind: 'org', handle: 'azure' }];
    h.level = { [SUBJECT]: 3 };
});

describe('a partner whose Intelligence subject holds something above the reader', () => {
    it.each(['joint_ops', 'bulletins', 'priority'] as const)('for=%s: dropped from the list, its id and name nowhere on the wire', async (forWhat) => {
        const answer = await readAlliancePartners(ORG_A, reader(2), forWhat);
        expect(answer).toEqual({ for: forWhat, partners: [] });
        expect(JSON.stringify(answer)).not.toContain(ORG_B);
        expect(JSON.stringify(answer)).not.toContain('Azure');
    });

    it('for=priority with a client marked as flying with it: the mark is `{ withheld: true }` alone, and the screen lands it so', async () => {
        const answer = await readAlliancePartners(ORG_A, reader(2), 'priority', { client: U.aClient });
        expect(answer).toEqual({ for: 'priority', partners: [], fliesWith: { withheld: true } });
        expect(JSON.stringify(answer)).not.toContain(ORG_B);
        expect(JSON.stringify(answer)).not.toContain('Azure');
        expect(landAlliancePartners({ alliancePartners: answer }, 'priority')).toEqual(answer);
    });

    it('a reader who cannot be placed is the narrowest reader: withheld', async () => {
        expect((await readAlliancePartners(ORG_A, null, 'joint_ops')).partners).toEqual([]);
    });
});

describe('a failed sight read fails closed', () => {
    it.each(['intel_subjects', 'intel_source_tiers'])('%s failing: every list throws, never an empty or a full one', async (table) => {
        world.store.fail = (call) => (call.table === table ? { code: 'XX000', message: 'the read failed' } : null);
        for (const forWhat of ['joint_ops', 'bulletins', 'priority'] as const) {
            await expect(readAlliancePartners(ORG_A, reader(5), forWhat), forWhat).rejects.toThrow();
        }
    });
});

describe('a subject at or under the reader, or none on file: listed as before', () => {
    it.each([['at the reader\'s level', 3], ['under it', 5]] as const)('%s', async (_label, level) => {
        const partner = { orgId: ORG_B, name: 'Azure Lantern Syndicate', code: 'AZURE' };
        expect(await readAlliancePartners(ORG_A, reader(level), 'joint_ops')).toEqual({ for: 'joint_ops', partners: [partner] });
        expect(await readAlliancePartners(ORG_A, reader(level), 'bulletins')).toEqual({ for: 'bulletins', partners: [{ ...partner, ceiling: 0 }] });
        expect(await readAlliancePartners(ORG_A, reader(level), 'priority', { client: U.aClient }))
            .toEqual({ for: 'priority', partners: [partner], fliesWith: { orgId: ORG_B, inForce: true } });
    });

    it('a subject filed under another org\'s words withholds nothing here', async () => {
        world.store.tables.intel_subjects[0].handle = 'Somebody Else';
        expect((await readAlliancePartners(ORG_A, reader(0), 'joint_ops')).partners.map((p) => p.orgId)).toEqual([ORG_B]);
    });
});
