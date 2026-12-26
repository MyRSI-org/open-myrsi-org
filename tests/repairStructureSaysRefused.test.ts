// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore, type Call, type DbError } from './fixtures/upliftRowStore';

// =============================================================================
// The owner's Repair structure (org:repair_structure -> resetOrgDefaults) re-seeds as Repair does, and the seeder answers whether its roles and their defaults went in. A
// refused write, or an org name that could not be read, is a PlatformRefusal in words (503) before the branding is touched, marked attempted (the seed wrote first), so
// the portal files its FAILED row and the org its repair_failed line (review MEDIUM); a seed that lands answers success as before. The REAL seeder and resetOrgDefaults
// over the row store.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));

const { resetOrgDefaults, STRUCTURE_REPAIR_REFUSED_WORDS } = await import('../lib/db/seeder');
const { PlatformRefusal } = await import('../lib/errors');

const ORG = '00000000-0000-4000-8000-0000000000b1';
let store: RowStore;
function bare(fail?: (c: Call) => boolean): void {
    store = makeRowStore({
        permissions: [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: id === 1 ? 'admin:access' : `test:perm${id}`, description: 'x', category: 'System' })),
        roles: [], role_permissions: [], users: [], settings: [], service_types: [], security_clearances: [], ranks: [], specialization_tags: [],
        certifications: [], commendations: [], units: [], radio_channels: [], hr_settings: [], hr_pipeline_stages: [],
        organizations: [{ id: ORG, name: 'Org' }],
    });
    h.store = store as unknown as typeof h.store;
    if (fail) store.fail = (c: Call): DbError | null => (fail(c) ? { code: 'XX000', message: 'relation "x" does not exist' } : null);
}
const branding = () => store.tables.settings.filter((r) => r.key === 'brandingConfig');
async function refusal(p: Promise<unknown>): Promise<InstanceType<typeof PlatformRefusal>> {
    const e = await p.then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(PlatformRefusal);
    return e as InstanceType<typeof PlatformRefusal>;
}

beforeEach(() => bare());

describe("the owner's Repair structure says a refused re-seed", () => {
    it("the roles' defaults refused: the words and 503, never a success over an Admin role holding nothing", async () => {
        bare((c) => c.table === 'role_permissions' && c.verb === 'upsert');
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e).toMatchObject({ message: STRUCTURE_REPAIR_REFUSED_WORDS, httpStatus: 503, clientCode: 'STRUCTURE_REPAIR_FAILED', attempted: true });
        expect(e.message).not.toMatch(/relation|does not exist/);
        const admin = store.tables.roles.find((r) => r.name === 'Admin');
        expect(store.tables.role_permissions.filter((rp) => rp.role_id === admin?.id)).toHaveLength(0);
    });

    it('the roles write refused where two roles survive: the words, and the two missing are not there', async () => {
        bare((c) => c.table === 'roles' && c.verb === 'upsert');
        store.tables.roles.push(
            { id: 1, organization_id: ORG, name: 'Client', is_system: true, description: null },
            { id: 2, organization_id: ORG, name: 'Member', is_system: true, description: null },
        );
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e.message).toBe(STRUCTURE_REPAIR_REFUSED_WORDS);
        expect(store.tables.roles.map((r) => r.name).sort()).toEqual(['Client', 'Member']);
        expect(e.attempted).toBe(true);
    });

    it("the org's name unread: the words, and the forced branding reset never runs", async () => {
        bare((c) => c.table === 'organizations');
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e.message).toBe(STRUCTURE_REPAIR_REFUSED_WORDS);
        expect(e.attempted).toBe(true);
        // Only the seed's own row (ignoreDuplicates, the default name) is there: no reset wrote over it.
        expect(branding().map((r) => (r.value as { name?: string }).name)).toEqual(['Operations']);
    });

    it("The forced branding reset refused; the words and 503 (it was logged and answered success)", async () => {
        // The seed's own branding row is written with ignoreDuplicates; the forced reset is the revision compare-and-set's update
        // over it.
        bare((c) => c.table === 'settings' && c.verb === 'update');
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e).toMatchObject({ message: STRUCTURE_REPAIR_REFUSED_WORDS, httpStatus: 503, clientCode: 'STRUCTURE_REPAIR_FAILED', attempted: true });
        expect(e.message).not.toMatch(/relation|does not exist/);
        // The re-seed before it stands: its roles are in.
        expect(store.tables.roles.map((r) => r.name).sort()).toEqual(['Admin', 'Client', 'Dispatcher', 'Member']);
    });

    // The seed's own throws (its roles read, no role after the write, the catalogue read) were a plain Error the portal filed no
    // repair_failed line for; now the same attempted refusal in words, and the branding reset never runs.
    it.each([
        ['the roles read refused', (c: Call) => c.table === 'roles' && c.verb === 'select'],
        ['no role after the write (the roles write refused on an empty org)', (c: Call) => c.table === 'roles' && c.verb === 'upsert'],
        ['the permissions catalogue unread', (c: Call) => c.table === 'permissions'],
    ])('%s: the attempted refusal in words, never the seed\'s own words', async (_label, fail) => {
        bare(fail);
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e).toMatchObject({ message: STRUCTURE_REPAIR_REFUSED_WORDS, httpStatus: 503, clientCode: 'STRUCTURE_REPAIR_FAILED', attempted: true });
        expect(branding().map((r) => (r.value as { name?: string }).name)).not.toContain('Org');
    });

    // The forced branding reset keeps the duty mode as stored (a write of it reconciles crews and watches, which the repair does
    // not run); the name, logo and terms too (Identity's); the rest of the blob goes back to the defaults. A blob unread writes
    // nothing over it.
    it('a repair under the crews mode keeps the mode and the logo; the timeout goes back to the default', async () => {
        store.tables.settings.push({ organization_id: ORG, key: 'brandingConfig', value: { name: 'Org', dutyMode: 'crews', dutyTimeoutMinutes: 90, iconUrl: '/mine.png' } });
        await expect(resetOrgDefaults(ORG)).resolves.toEqual({ success: true });
        expect(branding().at(-1)?.value).toMatchObject({ name: 'Org', dutyMode: 'crews', dutyTimeoutMinutes: 30, iconUrl: '/mine.png' });
    });

    it('the branding unread: the attempted refusal in words, and the blob is not written over', async () => {
        store.tables.settings.push({ organization_id: ORG, key: 'brandingConfig', value: { name: 'Org', dutyMode: 'crews', iconUrl: '/mine.png' } });
        store.fail = (c: Call): DbError | null => (c.table === 'settings' && c.verb === 'select' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const e = await refusal(resetOrgDefaults(ORG));
        expect(e).toMatchObject({ message: STRUCTURE_REPAIR_REFUSED_WORDS, attempted: true });
        expect(branding().at(-1)?.value).toMatchObject({ dutyMode: 'crews', iconUrl: '/mine.png' });
    });

    it('a seed that lands: success, the roles and their defaults written, the branding reset to the org name', async () => {
        await expect(resetOrgDefaults(ORG)).resolves.toEqual({ success: true });
        expect(store.tables.roles.map((r) => r.name).sort()).toEqual(['Admin', 'Client', 'Dispatcher', 'Member']);
        const admin = store.tables.roles.find((r) => r.name === 'Admin');
        expect(store.tables.role_permissions.filter((rp) => rp.role_id === admin?.id).length).toBeGreaterThan(0);
        expect(branding().at(-1)?.value).toMatchObject({ name: 'Org' });
    });
});
