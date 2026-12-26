import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { opsClient } from './fixtures/opsRowStoreClient';

// =============================================================================
// An operation's location text — lib/db/ops.ts, executed
// =============================================================================
// The Administer tab's location edit sent `locationText`, and updateOperationDetails had no line
// for it: the edit was dropped without a word. Now both writers store the same shape through
// normalizeOpLocationText: trimmed, null when blank, a NUL refused, and a 200-character cap (the
// platform catalogue's longest path, measured against UEX, is 71). The AAR draft reads the text
// first and the legacy location's name after.

const h = vi.hoisted(() => ({
    client: null as unknown as { from: (t: string) => unknown },
    aarInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
    isModuleOn: async () => true,
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined }));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell' }),
}));
vi.mock('../lib/ai.js', () => ({
    generateAARSummary: async (input: Record<string, unknown>) => { h.aarInputs.push(input); return { summary: '', lessonsLearned: '' }; },
}));

const { updateOperationDetails, createOperation, generateAARDraftForOperation, normalizeOpLocationText, OP_LOCATION_TEXT_MAX } = await import('../lib/db/ops');

const ORG = 'org-a';
const OP = '11111111-1111-4111-8111-111111111111';
const PATH = 'Stanton > MicroTech > Calliope > Shubin Processing Facility SPMC-11';
const LEGACY = 'location:locations!operations_location_id_fkey(name)';

let store: RowStore;
beforeEach(() => {
    store = makeRowStore({
        operations: [{ id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Planning', is_joint: false, location_id: 12, location_text: 'Old text' }],
        operation_log_entries: [],
        operation_participants: [],
        operation_aar_entries: [],
    });
    h.client = opsClient(store);
    h.aarInputs = [];
});

const opRow = () => store.tables.operations.find((r) => r.id === OP);
const opWrites = () => store.calls.filter((c) => c.table === 'operations' && c.verb === 'update');

describe('normalizeOpLocationText', () => {
    it('trims, and reads blank or absent as null', () => {
        expect(normalizeOpLocationText(`  ${PATH}  `)).toBe(PATH);
        expect(normalizeOpLocationText('   ')).toBeNull();
        expect(normalizeOpLocationText('')).toBeNull();
        expect(normalizeOpLocationText(null)).toBeNull();
        expect(normalizeOpLocationText(undefined)).toBeNull();
    });

    it(`holds ${OP_LOCATION_TEXT_MAX} characters and refuses one more`, () => {
        expect(OP_LOCATION_TEXT_MAX).toBe(200);
        expect(normalizeOpLocationText('x'.repeat(200))).toHaveLength(200);
        expect(() => normalizeOpLocationText('x'.repeat(201))).toThrow('Location must be 200 characters or fewer.');
        // Measured after the trim: padding does not count.
        expect(normalizeOpLocationText(`  ${'x'.repeat(200)}  `)).toHaveLength(200);
    });

    it('refuses a NUL and anything that is not text', () => {
        expect(() => normalizeOpLocationText('Port\u0000Olisar')).toThrow("Location can't contain that character.");
        expect(() => normalizeOpLocationText(42)).toThrow('Location must be text.');
        expect(() => normalizeOpLocationText({ name: 'x' })).toThrow('Location must be text.');
    });
});

describe('updateOperationDetails stores the location text', () => {
    it('writes the trimmed text, and leaves the legacy link alone when it is not sent', async () => {
        await updateOperationDetails(OP, { locationText: `  ${PATH} ` }, 7, ORG);
        expect(opRow()).toMatchObject({ location_text: PATH, location_id: 12 });
    });

    it('a cleared field clears the text (and the legacy link, when the tab sends it)', async () => {
        await updateOperationDetails(OP, { locationText: null, locationId: null }, 7, ORG);
        expect(opRow()).toMatchObject({ location_text: null, location_id: null });
    });

    it('blank text is stored as null', async () => {
        await updateOperationDetails(OP, { locationText: '   ' }, 7, ORG);
        expect(opRow()).toMatchObject({ location_text: null });
    });

    it('an over-long location is refused and nothing is written', async () => {
        await expect(updateOperationDetails(OP, { name: 'Renamed', locationText: 'x'.repeat(201) }, 7, ORG))
            .rejects.toThrow('Location must be 200 characters or fewer.');
        expect(opWrites()).toHaveLength(0);
        expect(opRow()).toMatchObject({ name: 'RUSTED CROWN', location_text: 'Old text' });
    });

    it('a NUL is refused and nothing is written', async () => {
        await expect(updateOperationDetails(OP, { locationText: 'a\u0000b' }, 7, ORG)).rejects.toThrow("Location can't contain that character.");
        expect(opWrites()).toHaveLength(0);
    });

    it('an edit without a location leaves the stored text as it was', async () => {
        await updateOperationDetails(OP, { name: 'Renamed' }, 7, ORG);
        expect(opRow()).toMatchObject({ name: 'Renamed', location_text: 'Old text' });
        expect(opWrites()[0].rows?.[0]).not.toHaveProperty('location_text');
    });
});

describe('createOperation stores the same shape', () => {
    it('trims the primary and the secondaries and drops blanks', async () => {
        await createOperation({ userId: 7, organizationId: ORG, name: 'NEW', type: 'PvP', locationText: `  ${PATH} `, additionalLocationTexts: [' Lorville ', '', '  ', 5, 'Area18'] });
        const created = store.tables.operations.find((r) => r.name === 'NEW');
        expect(created).toMatchObject({ location_text: PATH, additional_location_texts: ['Lorville', 'Area18'] });
    });

    it('refuses an over-long primary or secondary before anything is inserted', async () => {
        await expect(createOperation({ userId: 7, organizationId: ORG, name: 'LONG', type: 'PvP', locationText: 'x'.repeat(201) })).rejects.toThrow('Location must be 200 characters or fewer.');
        await expect(createOperation({ userId: 7, organizationId: ORG, name: 'LONG', type: 'PvP', additionalLocationTexts: ['x'.repeat(201)] })).rejects.toThrow('Location must be 200 characters or fewer.');
        expect(store.tables.operations.filter((r) => r.name === 'LONG')).toHaveLength(0);
    });

    it('no location at all is null and an empty list', async () => {
        await createOperation({ userId: 7, organizationId: ORG, name: 'BARE', type: 'PvP' });
        expect(store.tables.operations.find((r) => r.name === 'BARE')).toMatchObject({ location_text: null, additional_location_texts: [] });
    });
});

describe('the AAR draft reads the location text first', () => {
    it('the text wins over the legacy location name', async () => {
        Object.assign(opRow() ?? {}, { location_text: PATH, [LEGACY]: { name: 'Port Olisar' } });
        await generateAARDraftForOperation(OP, ORG);
        expect(h.aarInputs[0]).toMatchObject({ location: PATH });
    });

    it('without text, the legacy location name is used', async () => {
        Object.assign(opRow() ?? {}, { location_text: null, [LEGACY]: { name: 'Port Olisar' } });
        await generateAARDraftForOperation(OP, ORG);
        expect(h.aarInputs[0]).toMatchObject({ location: 'Port Olisar' });
    });
});
