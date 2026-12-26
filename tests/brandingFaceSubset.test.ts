// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `branding_face`, what Branding draws beside its own switches. Gated on admin:config:branding (Identity's own write gate),
// refused to a Client by the system Client ROLE ID before the permission gate, behind no module switch (Branding is no
// optional module). The answer: the listing state, the roster's count, whether other orgs' copy is behind the blobs, and the
// move's notice while it is open (old pictures and links re-checked on the way out). Strict: a failed read throws, never a
// confident empty.
// =============================================================================

const h = vi.hoisted(() => ({ client: false }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isClientCaller: async () => h.client,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
}));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, US } = await import('./fixtures/faceWorld');
const { readBrandingFace } = await import('../lib/db/brandIdentity');
const { assertSubsetReadable, SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
const { cache } = await import('../lib/cache');

const CTX = { type: 'TENANT' as const, organizationId: US, ownerId: 'owner-auth', slug: 'crimson' };
const viewer = (permissions: string[]) => ({ id: 7, organizationId: US, permissions });
const MOVED = (extra: Record<string, unknown> = {}) => ({
    version: 1, rev: 1, state: 'moved', startedAt: '2026-12-08T10:00:00.000Z', movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: null,
    hadRow: true, cleanedTags: [{ from: 'Escort, Medical', to: 'Escort Medical' }], target: null,
    rows: [
        { field: 'name', kind: 'replaced', old: 'Crimson Wing', kept: 'Crimson Ops', audiences: ['others'], undoable: true, undoneAt: null },
        { field: 'logo', kind: 'replaced', old: 'javascript:alert(1)', kept: 'https://img.example.org/icon.png', audiences: ['others'], undoable: false, undoneAt: null },
        { field: 'tags', kind: 'replaced', old: ['Escort'], kept: ['Salvage'], audiences: ['others'], undoable: true, undoneAt: '2026-12-08T11:00:00.000Z' },
    ],
    ...extra,
});

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    h.client = false;
    seedOrg(US, 'crimson', { memberCount: 41 });
    seedSetting(US, 'brandingConfig', { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png', rev: 1 });
    seedSetting(US, 'publicPageConfig', { enabled: true, tags: ['Salvage'], rev: 1 });
});

describe('the gates', () => {
    it('admin:config:branding; Client-refused by role id; behind no module switch', async () => {
        expect(SUBSET_REQUIRED_PERMISSION.branding_face).toBe('admin:config:branding');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('branding_face');
        expect(SUBSET_REQUIRED_FEATURE.branding_face).toBeUndefined();
        expect(await assertSubsetReadable(CTX, viewer(['admin:config:branding']), 'branding_face')).toBeNull();
        expect(await assertSubsetReadable(CTX, viewer(['alliance:manage', 'admin:access']), 'branding_face')).toMatchObject({ status: 403 });
        h.client = true;
        expect(await assertSubsetReadable(CTX, viewer(['admin:config:branding']), 'branding_face'))
            .toEqual({ status: 403, body: { message: 'This area is not available to clients.' } });
    });
});

describe('the answer', () => {
    it('the listing, the count, the copy in step, the open notice with its old values re-checked', async () => {
        seedSetting(US, 'brandingMove', MOVED());
        seedProfile(US, { display_name: 'Crimson Ops', logo_url: 'https://img.example.org/icon.png', focus_areas: ['Salvage'], recruitment_status: null, is_listed: true, accepts_diplomatic_messages: false });
        const out = await readBrandingFace(US);
        expect(out).toEqual({
            listing: { alliancesOn: true, cardListed: true, acceptsApproaches: false },
            memberCount: 41,
            copyBehind: false,
            move: {
                state: 'moved', movedAt: '2026-12-08T10:00:00.000Z', dismissed: false,
                rows: [
                    { field: 'name', kind: 'replaced', old: 'Crimson Wing', audiences: [], canUndo: true, undone: false },
                    { field: 'logo', kind: 'replaced', old: null, audiences: [], canUndo: false, undone: false },
                    { field: 'tags', kind: 'replaced', old: ['Escort'], audiences: [], canUndo: false, undone: true },
                ],
                cleanedTags: [{ from: 'Escort, Medical', to: 'Escort Medical' }],
            },
        });
        // Never the record's `kept`, its target, the profile's other columns or our code.
        const wire = JSON.stringify(out);
        for (const leak of ['kept', 'target', 'member_count_display', 'rsi', 'code']) expect(wire, leak).not.toContain(leak);
    });

    it('copyBehind: the stored copy differs from what the blobs say', async () => {
        seedSetting(US, 'brandingMove', MOVED());
        seedProfile(US, { display_name: 'A failed copy write', logo_url: 'https://img.example.org/icon.png', focus_areas: ['Salvage'], recruitment_status: null, is_listed: false });
        expect((await readBrandingFace(US)).copyBehind).toBe(true);
    });

    it('Done closed the notice: no move; no row: not listed, no copy to be behind', async () => {
        seedSetting(US, 'brandingMove', MOVED({ dismissedAt: '2026-12-09T10:00:00.000Z' }));
        expect(await readBrandingFace(US)).toMatchObject({ listing: { cardListed: false, acceptsApproaches: false }, copyBehind: false, move: null });
    });

    it('Alliances switched off reads off', async () => {
        (rows('organizations').find((o) => o.id === US) as Record<string, unknown>).features = { alliances: { enabled: false } };
        expect((await readBrandingFace(US)).listing.alliancesOn).toBe(false);
    });

    it('a failed read throws, never a confident empty', async () => {
        for (const table of ['settings', 'org_directory_profiles', 'organizations']) {
            face.failing.clear();
            face.failing.add(table);
            await expect(readBrandingFace(US), table).rejects.toThrow();
        }
    });

    it('a missing org is refused', async () => {
        await expect(readBrandingFace('')).rejects.toThrow(/organizationId is required/);
    });
});
