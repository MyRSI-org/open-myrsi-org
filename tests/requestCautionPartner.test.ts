// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The request card's caution partner line (lib/db/alliances/reads/cautionPartner.ts)
// =============================================================================
// The REAL reader on the two-org row store: the partner the request was stamped as at filing, or whose short code the
// client's ACCEPTED records the viewer clears name; only a live relationship of ours; its name, code, standing word and our
// member line. Only for the viewer the caution check is for (intel:view, Intelligence on, never the requester, never a
// Client by ROLE ID) with Alliances on; a partner above the viewer's clearance dropped; a failed read `not_checked`.

const h = vi.hoisted(() => ({ level: {} as Record<string, number>, switches: {} as Record<string, boolean | null> }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: async () => ({}),
    moduleSwitchOf: async (_org: string, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/intel/reads/subject', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/intel/reads/subject')>()),
    readListedSubjects: async (_o: string, reader: { level: number }, _b: unknown, ids: readonly string[]) =>
        new Set(ids.filter((id) => h.level[id] !== undefined && reader.level >= h.level[id])),
    readSubjectSight: async (_o: string, reader: { level: number }, _b: unknown, id: string) => {
        const clears = h.level[id] !== undefined && reader.level >= h.level[id];
        return { records: 0, listing: clears ? 1 : 0, above: h.level[id] !== undefined && !clears ? 1 : 0 };
    },
}));

const { resetAllianceWorld, world, ORG_A, ORG_B, ROLE } = await import('./fixtures/allianceWorld');
const { seedAlliance } = await import('./fixtures/allianceTermsWorld');
const { readCautionPartner } = await import('../lib/db/alliances/reads/cautionPartner');

const dispatcher = { id: 101, roleId: ROLE.memberA, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level: 2 }, limitingMarkers: [], rsiHandle: 'Halvorsen' };
const kestrel = { clientId: 103, handle: 'Kestrel' };
const AZURE_LINE = { name: 'Azure Lantern Syndicate', code: 'AZURE', standing: 'ally', line: null };

const record = (patch: Record<string, unknown>) => world.store.tables.intel_reports.push({
    id: `r-${world.store.tables.intel_reports.length + 1}`, organization_id: ORG_A, subject_id: 'p1', review_state: 'accepted', record_kind: 'report',
    classification_level: 1, created_by_id: 999, affiliated_org: 'azure', ...patch,
});

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    h.level = {};
    h.switches = {};
    world.store.tables.intel_subjects = [{ id: 'p1', organization_id: ORG_A, kind: 'person', handle: 'Kestrel' }];
    world.store.tables.intel_reports = [];
    world.store.tables.intel_source_tiers = [];
});

describe('the two sources', () => {
    it('the partner the request was stamped as at filing', async () => {
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, dispatcher)).toEqual({ state: 'checked', partners: [{ ...AZURE_LINE, source: 'stamped' }] });
    });

    it("the partner whose code the client's accepted records the viewer clears name, with our member line", async () => {
        record({});
        (world.store.tables.alliance_member_lines ||= []).push({ organization_id: ORG_A, partner_org_id: ORG_B, line: 'Friendly; hail on the open net.' });
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: null }, dispatcher)).toEqual({
            state: 'checked', partners: [{ ...AZURE_LINE, line: 'Friendly; hail on the open net.', source: 'records' }],
        });
    });

    it('a record above the viewer, unverified, a decision, naming the name not the code, or another code: no line', async () => {
        for (const patch of [{ classification_level: 3 }, { review_state: 'unverified' }, { record_kind: 'decision' }, { affiliated_org: 'Azure Lantern Syndicate' }, { affiliated_org: 'LYRAR' }]) {
            world.store.tables.intel_reports = [];
            record(patch);
            expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: null }, dispatcher), JSON.stringify(patch)).toBeUndefined();
        }
    });

    it('only a live relationship of ours: an ended one, or a stamp naming an org we never related to, draws nothing', async () => {
        world.store.tables.org_alliances[0].status = 'Dissolved';
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, dispatcher)).toBeUndefined();
        world.store.tables.org_alliances[0].status = 'Active';
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: '99999999-9999-4999-8999-999999999999' }, dispatcher)).toBeUndefined();
    });

    it('a Neutral or Rival relationship reads its own word', async () => {
        world.store.tables.org_alliances[0].type = 'Rivalry';
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, dispatcher)).toEqual({ state: 'checked', partners: [{ ...AZURE_LINE, standing: 'rival', source: 'stamped' }] });
    });
});

describe('who gets it', () => {
    it('never without intel:view, never a Client by role id, never the requester', async () => {
        const stamped = { ...kestrel, partnerOrgId: ORG_B };
        expect(await readCautionPartner(ORG_A, stamped, { ...dispatcher, permissions: ['request:dispatch', 'alliance:sign'] })).toBeUndefined();
        expect(await readCautionPartner(ORG_A, stamped, { ...dispatcher, roleId: ROLE.clientA })).toBeUndefined();
        expect(await readCautionPartner(ORG_A, stamped, { ...dispatcher, rsiHandle: 'kestrel' })).toBeUndefined();
        expect(await readCautionPartner(ORG_A, stamped, { ...dispatcher, id: 103 })).toBeUndefined();
    });

    it('never with Intelligence or Alliances off; a switch that cannot be read is not checked', async () => {
        const stamped = { ...kestrel, partnerOrgId: ORG_B };
        h.switches = { intel: false };
        expect(await readCautionPartner(ORG_A, stamped, dispatcher)).toBeUndefined();
        h.switches = { alliances: false };
        expect(await readCautionPartner(ORG_A, stamped, dispatcher)).toBeUndefined();
        h.switches = { intel: null };
        expect(await readCautionPartner(ORG_A, stamped, dispatcher)).toEqual({ state: 'not_checked' });
        h.switches = { alliances: null };
        expect(await readCautionPartner(ORG_A, stamped, dispatcher)).toEqual({ state: 'not_checked' });
    });

    it("a partner whose Intelligence subject is above the viewer's clearance is dropped", async () => {
        world.store.tables.intel_subjects.push({ id: 'sb', organization_id: ORG_A, kind: 'org', handle: 'AZURE' });
        h.level.sb = 5;
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, dispatcher)).toBeUndefined();
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, { ...dispatcher, clearanceLevel: { level: 5 } })).toMatchObject({ state: 'checked' });
    });

    it('a read that fails is not checked, never a confident nothing', async () => {
        world.store.fail = (c) => (c.table === 'org_alliances' ? { code: 'XX000', message: 'down' } : null);
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: ORG_B }, dispatcher)).toEqual({ state: 'not_checked' });
        world.store.fail = (c) => (c.table === 'intel_reports' ? { code: 'XX000', message: 'down' } : null);
        expect(await readCautionPartner(ORG_A, { ...kestrel, partnerOrgId: null }, dispatcher)).toEqual({ state: 'not_checked' });
    });
});
