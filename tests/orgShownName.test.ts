// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// The name an org is shown by to other orgs is its Branding name, through the copy other orgs read
// (`org_directory_profiles.display_name`), else the account name, else its address; the rule partner faces already used.
// Event allies, a new marketplace contract's frozen names, feed and key provenance and Our face before its copy print it.
// Names already frozen on a contract are never rewritten. Explicit columns, chunked under the 1,000-row ceiling; a failed
// read throws, never a confident blank.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, orgId } = await import('./fixtures/faceWorld');
const { orgShownNamesOf } = await import('../lib/db/orgShownName');

const BRANDED = orgId(2);
const UNBRANDED = orgId(3);
const BLANK = orgId(4);
const GONE = orgId(5);

beforeEach(() => {
    resetFaceWorld();
    seedOrg(BRANDED, 'bravo', { name: 'Bravo Account' });
    seedProfile(BRANDED, { display_name: 'Bravo Wing' });
    seedOrg(UNBRANDED, 'charlie', { name: 'Charlie Account' });
    seedOrg(BLANK, 'delta', { name: '  ' });
    seedProfile(BLANK, { display_name: '   ' });
    // A copy left by an org whose row is gone: never a name.
    seedProfile(GONE, { display_name: 'Ghost' });
});

describe('orgShownNamesOf', () => {
    it("the copy's name, else the account name, else the address; an org that is gone is absent", async () => {
        const names = await orgShownNamesOf([BRANDED, UNBRANDED, BLANK, GONE, null, undefined, 'not-a-uuid']);
        expect(Object.fromEntries(names)).toEqual({ [BRANDED]: 'Bravo Wing', [UNBRANDED]: 'Charlie Account', [BLANK]: 'delta' });
    });

    it('explicit columns, each read capped to its chunk', async () => {
        await orgShownNamesOf([BRANDED, UNBRANDED]);
        const reads = face.store.calls.filter((c) => c.verb === 'select');
        expect(reads.map((c) => [c.table, c.columns])).toEqual(expect.arrayContaining([
            ['organizations', 'id, name, slug'], ['org_directory_profiles', 'organization_id, display_name'],
        ]));
        for (const c of reads) expect(c.limit).toBe(2);
    });

    it('a failed read throws, never a blank', async () => {
        face.failing.add('org_directory_profiles');
        await expect(orgShownNamesOf([BRANDED])).rejects.toThrow();
        face.failing.clear();
        face.failing.add('organizations');
        await expect(orgShownNamesOf([BRANDED])).rejects.toThrow();
    });

    it('nothing asked reads nothing', async () => {
        expect((await orgShownNamesOf([])).size).toBe(0);
        expect(face.store.calls).toEqual([]);
    });

    it('a renamed Branding reaches the name at once (the copy is written with the save)', async () => {
        (rows('org_directory_profiles').find((p) => p.organization_id === BRANDED) as Record<string, unknown>).display_name = 'Bravo Renamed';
        expect((await orgShownNamesOf([BRANDED])).get(BRANDED)).toBe('Bravo Renamed');
    });
});

describe('the readers that printed the account name now ask it', () => {
    const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
    it.each([
        ['lib/db/eventAllies.ts', /orgShownNamesOf\(hostIds\)/],
        ['lib/db/alliances/provenance.ts', /orgShownNamesOf\(uuids\(partnerIds\)\)/],
        ['lib/db/alliances/profile.ts', /orgShownNamesOf\(\[organizationId\]\)/],
        ['lib/db/marketplace.ts', /async function orgNamesOf[\s\S]{0,120}return orgShownNamesOf\(ids\)/],
    ])('%s', (file, call) => {
        expect(src(file)).toMatch(call);
    });

    it("a contract's frozen names are written at propose only, never rewritten", () => {
        const market = src('lib/db/marketplace.ts');
        const writes = [...market.matchAll(/(seller|buyer)_org_name\s*:/g)];
        expect(writes.length).toBeGreaterThan(0);
        // Every write of a frozen name is in the propose path's insert, beside the names read from orgNamesOf.
        expect(market).toMatch(/const orgNames = await orgNamesOf\(\[contractSellerOrgId, contractBuyerOrgId\]\)/);
        expect(market).not.toMatch(/\.update\(\{[^}]*(seller|buyer)_org_name/);
    });
});
