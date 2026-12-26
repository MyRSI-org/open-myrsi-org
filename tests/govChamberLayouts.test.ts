// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The government chamber (v16 design wave): each chamber's layout is kept in the org's existing
// `settings.governmentsConfig` row (no migration), written only through the switch's own action
// (`gov:update_feature_config`, gov:admin) and read back on the gov:view `government` bundle.
//   - a layouts-only save stores the map beside `enabled` and never moves the switch;
//   - a malformed map is a 400 in words; a branch of another org (or none) is refused; Government off is refused; nothing saved;
//   - a switch save keeps the stored layouts;
//   - the bundle reads them back (a chamber with none reads as hemicycle on the page); a row it cannot read is null (unread);
//   - Every save lands only over the row as read (its rev): a save that lost the row runs once more on what the other
//     wrote, so neither change is lost; a second loss is a 409 in words.
// =============================================================================

import type { FakeDb, Row } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: () => Promise.resolve(), loadRecipientProfiles: async () => new Map() }));
vi.mock('../lib/db/government/notices.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    reopenOwedVotes: async () => ({ bills: 0, motions: 0 }),
}));
vi.mock('../lib/db/government/justice/switch.js', () => ({ justiceSwitchedOff: async () => undefined, justiceSwitchedOn: async () => undefined }));
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    tellOfficeGrantsOnGovernmentFlip: async () => undefined,
}));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { CHAMBER_ABOLISHED_WORDS, CHAMBER_LAYOUT_MOVED_WORDS, CHAMBER_LAYOUT_WORDS, GOVERNMENT_SWITCH_CHANGED_WORDS, updateGovernmentsConfig } from '../lib/db/system';
import { getGovernmentState } from '../lib/db/government/structure';
import { BadRequest } from '../api/actions/badRequest';
import { RenderableDenial, SecurityDenial } from '../lib/errors';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';
import { chamberLayoutsOf } from '../lib/governmentSwitch';
import { timeBudget } from './helpers/timeBudget';
import { jsonbNumeric } from './helpers/jsonbNumeric';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

function world(on: boolean | null, extra: Row = {}): FakeDb {
    return makeFakeDb({
        settings: on === null ? [] : [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: on, ...extra } }],
        government_branches: [
            { id: 11, organization_id: ORG, name: 'The Council', branch_type: 'legislative', sort_order: 0, archived_at: null, icon: null, description: null },
            { id: 12, organization_id: ORG, name: 'Wing Board', branch_type: 'legislative', sort_order: 1, archived_at: null, icon: null, description: null },
            { id: 13, organization_id: ORG, name: 'Old Senate', branch_type: 'legislative', sort_order: 2, archived_at: '2026-10-01T00:00:00.000Z', icon: null, description: null },
            { id: 21, organization_id: OTHER, name: 'Their council', branch_type: 'legislative', sort_order: 0, archived_at: null, icon: null, description: null },
        ],
        government_clock: [],
        notifications: [],
        government_elections: [],
        government_motions: [],
    });
}

const row = () => h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'governmentsConfig');
/** The value as saved, but its revision (every save stamps one; savedRev reads it). */
const saved = () => { const v = row()?.value as Row | undefined; if (!v) return v; const { rev: _rev, ...rest } = v; return rest; };
const savedRev = () => (row()?.value as Row | undefined)?.rev;

beforeEach(() => {
    for (const k of ['debug', 'info', 'warn', 'error']) (h.logger[k] as ReturnType<typeof vi.fn>).mockClear();
});

describe('chamber layouts: saved through the switch path', () => {
    it('a layouts-only save stores the map beside the switch and leaves the switch exactly as it was', async () => {
        h.db = world(true);
        const res = await updateGovernmentsConfig({ chamberLayouts: { 11: 'benches', 12: 'round' } }, ORG);
        expect(res).toEqual({ chamberLayouts: { 11: 'benches', 12: 'round' } });
        expect(saved()).toEqual({ enabled: true, chamberLayouts: { 11: 'benches', 12: 'round' } });
    });

    it('a malformed map is a 400 in words and nothing is saved', async () => {
        for (const bad of [{ 11: 'pyramid' }, { abc: 'round' }, ['round'], 'round', { 0: 'round' }]) {
            h.db = world(true);
            const err = await updateGovernmentsConfig({ chamberLayouts: bad }, ORG).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(BadRequest);
            expect((err as Error).message).toBe(CHAMBER_LAYOUT_WORDS);
            expect(saved()).toEqual({ enabled: true });
        }
    });

    it("another org's branch, or none, is the cross-org denial and nothing is saved", async () => {
        for (const id of [21, 999]) {
            h.db = world(true);
            const err = await updateGovernmentsConfig({ chamberLayouts: { 11: 'round', [id]: 'round' } }, ORG).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
            expect(saved()).toEqual({ enabled: true });
        }
        // One of ours abolished beside one of theirs: still the cross-org denial, naming theirs alone.
        h.db = world(true);
        const both = await updateGovernmentsConfig({ chamberLayouts: { 13: 'round', 21: 'round' } }, ORG).catch((e: unknown) => e);
        expect(both).toBeInstanceOf(SecurityDenial);
        expect((both as SecurityDenial).auditFields).toEqual({ organizationId: ORG, branchIds: [21] });
    });

    it('a chamber of ours abolished since the page read it is a 409 in words with its own audit event, never a cross-org denial', async () => {
        h.db = world(true);
        const err = await updateGovernmentsConfig({ chamberLayouts: { 11: 'round', 13: 'round' } }, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as SecurityDenial).auditEvent).not.toBe('authz.cross_org.denied');
        expect(err).toMatchObject({ message: CHAMBER_ABOLISHED_WORDS, httpStatus: 409, clientCode: 'CHAMBER_ABOLISHED', auditEvent: 'gov.chamber_layouts.abolished' });
        expect((err as RenderableDenial).auditFields).toEqual({ organizationId: ORG, branchIds: [13] });
        expect(saved()).toEqual({ enabled: true });
    });

    it('a layouts save tells the Government pages on the staff topic, and sends no settings_update to every member', async () => {
        h.db = world(true);
        resetRealtimeCapture();
        await updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG);
        const signals = capturedRealtimeSignals();
        expect(signals.filter((s) => s.event === 'settings_update')).toEqual([]);
        expect(signals.filter((s) => s.event === 'government_update')).toEqual([
            { channel: `db-staff-${ORG}`, event: 'government_update', payload: { kind: 'structure' } },
        ]);
    });

    it('with Government off (or no switch row) the layouts are refused in words and the switch stays off', async () => {
        h.db = world(false);
        await expect(updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG)).rejects.toThrow(CHAMBER_LAYOUT_MOVED_WORDS);
        expect(saved()).toEqual({ enabled: false });
        h.db = world(null);
        await expect(updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG)).rejects.toThrow(CHAMBER_LAYOUT_MOVED_WORDS);
        expect(saved()).toBeUndefined();
    });

    it('a switch moved off between the read and the write is a 409 in words, and the switch stays off', async () => {
        h.db = world(true);
        // Admin B's switch-off lands after A's read of the row and before A's write.
        h.db.beforeWrite = (call) => {
            if (call.table !== 'settings' || call.verb !== 'update') return;
            const row = h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'governmentsConfig');
            if (row) row.value = { enabled: false };
        };
        await expect(updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG)).rejects.toThrow(CHAMBER_LAYOUT_MOVED_WORDS);
        expect(saved()).toEqual({ enabled: false });
    });

    it('the chambers sent are laid over the layouts stored; a stored chamber since abolished is dropped', async () => {
        h.db = world(true, { chamberLayouts: { 11: 'horseshoe', 12: 'benches', 13: 'round' } });
        const res = await updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG);
        expect(res).toEqual({ chamberLayouts: { 11: 'round', 12: 'benches' } });
        expect(saved()).toEqual({ enabled: true, chamberLayouts: { 11: 'round', 12: 'benches' } });
    });

    it('a switch save keeps the stored layouts (a later switch-on finds them again)', async () => {
        h.db = world(true, { chamberLayouts: { 11: 'horseshoe' } });
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(saved()).toEqual({ enabled: false, chamberLayouts: { 11: 'horseshoe' } });
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(saved()).toEqual({ enabled: true, chamberLayouts: { 11: 'horseshoe' } });
    });

    it('the switch with neither key is still the switch: a 400, never a quiet switch-off', async () => {
        h.db = world(true);
        await expect(updateGovernmentsConfig({}, ORG)).rejects.toBeInstanceOf(BadRequest);
        expect(saved()).toEqual({ enabled: true });
    });
});

// Two saves at once never lose a change. `beforeWrite` lands the other save between this one's read and its write.
describe('governmentsConfig: a save lands only over the row as it read it', () => {
    const landOnce = (value: Row) => {
        let done = false;
        h.db.beforeWrite = (call) => {
            if (done || call.table !== 'settings') return;
            done = true;
            const r = row();
            if (r) r.value = value;
            else h.db.tables.settings.push({ organization_id: ORG, key: 'governmentsConfig', value });
        };
    };

    it("a switch save racing a layouts save keeps the layouts (the switch runs once more on what that one wrote)", async () => {
        h.db = world(true);
        landOnce({ enabled: true, chamberLayouts: { 11: 'round' }, rev: 1 });
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(saved()).toEqual({ enabled: false, chamberLayouts: { 11: 'round' } });
        expect(savedRev()).toBe(2);
    });

    it("two layouts saves at once keep both chambers", async () => {
        h.db = world(true, { chamberLayouts: { 11: 'benches' }, rev: 4 });
        landOnce({ enabled: true, chamberLayouts: { 11: 'benches', 12: 'horseshoe' }, rev: 5 });
        const res = await updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG);
        expect(res).toEqual({ chamberLayouts: { 11: 'round', 12: 'horseshoe' } });
        expect(saved()).toEqual({ enabled: true, chamberLayouts: { 11: 'round', 12: 'horseshoe' } });
        expect(savedRev()).toBe(6);
    });

    it('a first save racing another first save runs once more over the row that one inserted', async () => {
        h.db = world(null);
        landOnce({ enabled: true, chamberLayouts: { 12: 'round' }, rev: 1 });
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(h.db.tables.settings.filter((r) => r.key === 'governmentsConfig')).toHaveLength(1);
        expect(saved()).toEqual({ enabled: false, chamberLayouts: { 12: 'round' } });
    });

    it('a save that loses twice is a 409 in words and leaves what the others wrote', async () => {
        h.db = world(true);
        let n = 0;
        h.db.beforeWrite = (call) => { if (call.table === 'settings') { n += 1; const r = row(); if (r) r.value = { enabled: true, chamberLayouts: { 12: 'benches' }, rev: 10 + n }; } };
        const err = await updateGovernmentsConfig({ enabled: false }, ORG).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ message: GOVERNMENT_SWITCH_CHANGED_WORDS, httpStatus: 409, clientCode: 'SETTINGS_CHANGED' });
        expect(saved()).toEqual({ enabled: true, chamberLayouts: { 12: 'benches' } });
        h.db = world(true);
        h.db.beforeWrite = (call) => { if (call.table === 'settings') { const r = row(); if (r) r.value = { enabled: true, rev: Math.random() }; } };
        await expect(updateGovernmentsConfig({ chamberLayouts: { 11: 'round' } }, ORG)).rejects.toThrow(CHAMBER_LAYOUT_MOVED_WORDS);
    });

    it('a revision stored in another shape never refuses every save for good', async () => {
        for (const rev of ['7', 3.5, { x: 1 }, ['a'], true]) {
            h.db = world(true, { chamberLayouts: { 11: 'benches' }, rev });
            await updateGovernmentsConfig({ enabled: false }, ORG);
            expect(saved()).toEqual({ enabled: false, chamberLayouts: { 11: 'benches' } });
        }
    });

    it('a hand-edited number is compared by the text the database prints for it (2.50, 1.0, 1e21, past 2^53), never 409 for good', async () => {
        for (const text of ['2.50', '1.0', '1e21', '9007199254740993']) {
            h.db = world(true, { chamberLayouts: { 11: 'benches' }, rev: jsonbNumeric(text) });
            await updateGovernmentsConfig({ chamberLayouts: { 12: 'round' } }, ORG);
            expect(saved()).toEqual({ enabled: true, chamberLayouts: { 11: 'benches', 12: 'round' } });
            h.db = world(true, { rev: jsonbNumeric(text) });
            await updateGovernmentsConfig({ enabled: false }, ORG);
            expect(saved()).toEqual({ enabled: false });
        }
        // Still a compare: a save landing over a hand-edited 2.50 is caught, and the switch runs once more on what it wrote.
        h.db = world(true, { rev: jsonbNumeric('2.50') });
        landOnce({ enabled: true, chamberLayouts: { 11: 'round' }, rev: 3 });
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(saved()).toEqual({ enabled: false, chamberLayouts: { 11: 'round' } });
        expect(savedRev()).toBe(4);
    });
});

describe('chamber layouts: read back on the government bundle', () => {
    it('a settings row the bundle cannot read sends the layouts as null (unread), never "none chosen"', async () => {
        h.db = world(true, { chamberLayouts: { 11: 'round' } });
        h.db.fail = (c) => (c.table === 'settings' ? { code: 'PGRST000', message: 'down' } : null);
        const state = await getGovernmentState(ORG, 1);
        expect(state.governmentChamberLayouts).toBeNull();
    });

    it('the bundle carries the saved layouts, and the switch it carries is still { enabled } alone', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ chamberLayouts: { 12: 'round' } }, ORG);
        const state = await getGovernmentState(ORG, 1);
        expect(state.governmentChamberLayouts).toEqual({ 12: 'round' });
        expect(state.governmentsConfig).toEqual({ enabled: true });
    });

    it("every key the bundle carries but the switch goes only where gov:view goes, should it ever ride another bundle", async () => {
        const { GATED_BUNDLE_SLICES } = await import('../api/query');
        h.db = world(true, { chamberLayouts: { 11: 'round' } });
        const state = await getGovernmentState(ORG, 1);
        const govView = new Set(GATED_BUNDLE_SLICES.filter((s) => s.perms.length === 1 && s.perms[0] === 'gov:view').flatMap((s) => s.keys));
        const keys = Object.keys(state).filter((k) => k !== 'governmentsConfig');
        expect(keys).toContain('governmentChamberLayouts');
        expect(keys.filter((k) => !govView.has(k))).toEqual([]);
    }, timeBudget(60_000)); // api/query is a heavy first import under a loaded pool

    it('a stored map with junk in it lands only its good entries', () => {
        expect(chamberLayoutsOf({ 11: 'round', 12: 'pyramid', x: 'benches', 13: 7 })).toEqual({ 11: 'round' });
        expect(chamberLayoutsOf(null)).toEqual({});
        expect(chamberLayoutsOf(['round'])).toEqual({});
    });
});
