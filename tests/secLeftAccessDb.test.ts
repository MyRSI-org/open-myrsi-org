import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Access leftovers from the security fix lanes, as the database layer runs them against a PostgREST-shaped fake holding two
// orgs, A (the caller's) and B (tests/fixtures/wikiWorld.ts).
//   - request:create's service type is one of ours and offered on the form; another org's, none and a value that is no
//     name answer the one 404 alike; a hidden one of ours is refused in words
//   - the branding save stores BrandingConfig's keys alone.
//   - A draft only to its staff and its roster, and a roster that could not be read withholds.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The filing's other reads are their own suites' (requestQueued, alliancePartnerPriority, oneOpenRequest): held still here.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/duty.js', async (io) => ({ ...(await io<object>()), getDutyReading: async () => ({ mode: 'availability', onDutyCount: 1 }) }));
vi.mock('../lib/db/alliances/priority.js', async (io) => ({ ...(await io<object>()), partnerStampAtFiling: async () => null }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: async () => undefined, sendPushToUsers: async () => undefined }));
// The branding blob's revision compare-and-set is tests/brandingWritersMerge's (this world models no JSON path): here it merges
// what the save builds onto the stored row, so the allowlist is what is judged.
vi.mock('../lib/db/brandIdentity.js', async (io) => ({
    ...(await io<object>()),
    afterBrandingWrite: async () => undefined,
    writeSettingsBlobAtRev: async (org: string, key: string, build: (stored: Record<string, unknown>, found: boolean) => Record<string, unknown> | null) => {
        const row = h.world.tables.settings.find((r) => r.organization_id === org && r.key === key);
        const next = build({ ...((row?.value ?? {}) as Record<string, unknown>) }, row !== undefined);
        if (next && row) row.value = next;
        else if (next) h.world.tables.settings.push({ organization_id: org, key, value: next });
        return { value: next ?? {}, wrote: next !== null };
    },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { createServiceRequest, SERVICE_TYPE_NOT_OFFERED_WORDS } from '../lib/db/requests';
import { updateBrandingConfig } from '../lib/db/system';
import { visibleOperationIds } from '../lib/db/ledgerRedaction';
import { withholdKitOps } from '../lib/db/kitOps';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial } from '../lib/errors';
import type { QmIssuance } from '../types';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const CLIENT_A = 12;
const OP_DRAFT = 'aaaaaaaa-00ae-4000-8111-000000000071';
const OP_LIVE = 'aaaaaaaa-00ae-4000-8111-000000000072';
const OP_SECRET = 'aaaaaaaa-00ae-4000-8111-000000000073';
const OP_B = 'bbbbbbbb-00ae-4000-8111-000000000071';
const OWNER = 99;

const seed = (): Record<string, Row[]> => ({
    organizations: [{ id: A, name: 'A', slug: 'a', features: {}, owner_id: null }, { id: B, name: 'B', slug: 'b', features: {}, owner_id: null }],
    users: [{ id: CLIENT_A, organization_id: A, name: 'Client A', role_id: 1, reputation: 60, deleted_at: null }],
    service_types: [
        { id: 33, organization_id: A, name: 'Medical', is_active: true },
        { id: 34, organization_id: A, name: 'Retired', is_active: false },
        { id: 35, organization_id: A, name: 'Unset', is_active: null },
        { id: 43, organization_id: B, name: 'Bounty', is_active: true },
    ],
    service_requests: [],
    status_history: [],
    settings: [{ organization_id: A, key: 'brandingConfig', value: { name: 'Acme', iconUrl: '' } }],
    operations: [
        { id: OP_DRAFT, organization_id: A, status: 'Planning', owner_id: OWNER, clearance_level: 0 },
        { id: OP_LIVE, organization_id: A, status: 'Scheduled', owner_id: OWNER, clearance_level: 0 },
        { id: OP_SECRET, organization_id: A, status: 'Scheduled', owner_id: OWNER, clearance_level: 5 },
        { id: OP_B, organization_id: B, status: 'Scheduled', owner_id: 21, clearance_level: 0 },
    ],
    operation_limiting_markers: [],
    operation_participants: [],
});

beforeEach(() => { h.world = makeWorld(seed()); });

type Answer = 'ok' | { status: number; words: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS };
const filed = () => h.world.tables.service_requests;

describe("request:create's service type (sec-harden )", () => {
    const file = (serviceType: unknown) => answer(createServiceRequest(
        { serviceType, location: 'Port Olisar', description: 'help', urgency: 'Medium' } as never, CLIENT_A, A, 'client_home'));

    it("another org's type, one no org has, and a value that is no name: the one 404 alike, nothing filed", async () => {
        expect(await file('Bounty')).toEqual(GONE);
        expect(await file('Nothing like it')).toEqual(GONE);
        expect(await file(['Medical'])).toEqual(GONE);
        expect(await file('')).toEqual(GONE);
        expect(await file(undefined)).toEqual(GONE);
        expect(filed()).toEqual([]);
    });

    it('a type of ours hidden from the form (off, or never set) is refused in words, nothing filed', async () => {
        const hidden = { status: 400, words: SERVICE_TYPE_NOT_OFFERED_WORDS };
        expect(await file('Retired')).toEqual(hidden);
        expect(await file('Unset')).toEqual(hidden);
        expect(filed()).toEqual([]);
    });

    it('A name no type could have is the one 404', async () => {
        const legacy = `Search and rescue ${'r'.repeat(232)}`;
        h.world.tables.service_types.push({ id: 36, organization_id: A, name: legacy, is_active: true });
        expect(legacy).toHaveLength(250);
        expect(await file('x'.repeat(1001))).toEqual(GONE);
        expect(await file(legacy)).toBe('ok');
        expect(filed()[0]).toMatchObject({ organization_id: A, service_type: legacy });
    });

    it('an offered type of ours files, under the name checked', async () => {
        expect(await file('Medical')).toBe('ok');
        expect(filed()).toHaveLength(1);
        expect(filed()[0]).toMatchObject({ organization_id: A, client_id: CLIENT_A, service_type: 'Medical' });
    });

    it('A hidden type sharing its name with an offered one (no (organization_id, name) key yet); the offered one files', async () => {
        // The hidden twins read first in the table's own order, so only the read's order on is_active finds the offered one.
        h.world.tables.service_types.unshift(
            { id: 31, organization_id: A, name: 'Medical', is_active: false },
            { id: 32, organization_id: A, name: 'Medical', is_active: null },
        );
        expect(await file('Medical')).toBe('ok');
        expect(filed()).toHaveLength(1);
    });

    it('a read of the types that fails files nothing', async () => {
        h.world.failOn = (table, verb) => (table === 'service_types' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        expect(await file('Medical')).not.toBe('ok');
        expect(filed()).toEqual([]);
    });
});

describe('the branding save stores its own keys only', () => {
    const stored = () => h.world.tables.settings.find((s) => s.organization_id === A && s.key === 'brandingConfig')!.value as Record<string, unknown>;

    it('a key BrandingConfig does not have is dropped; its own keys are kept as judged', async () => {
        await updateBrandingConfig({
            // The name and logo as stored (a differing one is Identity's, refused: tests/brandingWritersMerge.test.ts).
            name: 'Acme', iconUrl: '', loginTitle: 'Welcome', loginSubtitle: 'Sign in',
            bootSoundUrl: 'https://sounds.example.org/boot.mp3', dutyMode: 'off', dutyTimeoutMinutes: 45, eamTone: 'builtin',
            themeColor: '#AABBCC', termsOfService: '<p>Terms</p>',
            discordConfig: { botToken: 'xyz' }, aiApiKey: 'sk-live', isAdmin: true, publicPageConfig: { enabled: true },
        }, A);
        const v = stored();
        for (const k of Object.keys(v)) {
            expect([
                'name', 'iconUrl', 'notificationSoundUrl', 'themeColor', 'loginTitle', 'loginSubtitle', 'dutyTimeoutMinutes', 'dutyMode',
                'bootSoundUrl', 'newRequestSoundUrl', 'assignmentSoundUrl', 'eamSoundUrl', 'eamTone', 'radioMicCueUrl', 'radioSquelchUrl', 'termsOfService',
            ]).toContain(k);
        }
        expect(v).toMatchObject({ name: 'Acme', loginTitle: 'Welcome', loginSubtitle: 'Sign in', dutyMode: 'off', dutyTimeoutMinutes: 45, eamTone: 'builtin' });
        expect(v.discordConfig).toBeUndefined();
        expect(v.aiApiKey).toBeUndefined();
        expect(v.isAdmin).toBeUndefined();
        expect(v.publicPageConfig).toBeUndefined();
    });

    it('a text key sent as something other than text is left out', async () => {
        await updateBrandingConfig({ name: 'Acme', loginTitle: ['x'], loginSubtitle: { y: 1 } }, A);
        expect(stored().loginTitle).toBeUndefined();
        expect(stored().loginSubtitle).toBeUndefined();
    });
});

describe("the ledger's and kit's operation gate keeps the draft rule", () => {
    const viewer = (over: Record<string, unknown> = {}) => ({
        id: CLIENT_A, permissions: ['operations:view', 'finance:view'], clearanceLevel: { level: 0 }, limitingMarkers: [], ...over,
    });
    const ALL = [OP_DRAFT, OP_LIVE, OP_SECRET, OP_B];
    const seen = async (v: ReturnType<typeof viewer>, undecided?: Set<string>) => [...await visibleOperationIds(A, ALL, v, undecided)].sort();

    it('a draft is hidden from a reader who neither runs it nor is on its roster; a published one, ours and cleared, is not', async () => {
        expect(await seen(viewer())).toEqual([OP_LIVE]);
    });

    it('the draft shows to its roster, its owner and an operations manager', async () => {
        h.world.tables.operation_participants.push({ operation_id: OP_DRAFT, user_id: CLIENT_A });
        expect(await seen(viewer())).toEqual([OP_DRAFT, OP_LIVE].sort());
        h.world.tables.operation_participants.length = 0;
        expect(await seen(viewer({ id: OWNER }))).toEqual([OP_DRAFT, OP_LIVE, OP_SECRET].sort());
        expect(await seen(viewer({ permissions: ['operations:manage'] }))).toEqual([OP_DRAFT, OP_LIVE, OP_SECRET].sort());
    });

    it('a roster that could not be read withholds the chunk, and says it was not decided', async () => {
        h.world.failOn = (table, verb) => (table === 'operation_participants' && verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
        const undecided = new Set<string>();
        expect(await seen(viewer(), undecided)).toEqual([]);
        expect([...undecided].sort()).toEqual([...ALL].sort());
    });

    it("kit naming a draft the reader may not see loses the operation's id and says it was withheld", async () => {
        const kit = (operationId: string) => ({ id: 1, operationId } as unknown as QmIssuance);
        const [draft, live] = await withholdKitOps(A, viewer(), [kit(OP_DRAFT), kit(OP_LIVE)]);
        expect(draft).toMatchObject({ operationId: null, operationWithheld: true });
        expect(live).toMatchObject({ operationId: OP_LIVE });
    });
});
