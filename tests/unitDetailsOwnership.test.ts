import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// `unit:manage:own` means OWN, and the four fields are bounded
// =============================================================================
// unit:update_details had no ownership check: every Dispatcher holds unit:manage:own by default, so
// any of them could rename, re-motto or re-logo ANY unit in the org, restricted ones included; the
// fields had no bounds (`name: ''` was accepted). Now the caller must be the unit's lead, a
// unit:manage:own holder whose own unit it is (users.unit_id), or an admin:config:units holder —
// read in-org, failing closed, never on a role name — and name 1–80 / motto ≤ 120 / description
// ≤ 2,000 are refused, never truncated. Executed through the REAL handler over the constraint-true
// row store (the dispatcher's side — the leader bypass, the Client denial — is
// tests/unitDetailsDispatch.test.ts).

import type { Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { userActions } from '../api/actions/user';
import { assertUnitDetailsEditor, getUnitLeaderId, unitDetailsPatchOf, UNIT_DETAILS_DENIED, UNIT_NAME_MAX, UNIT_MOTTO_MAX, UNIT_DESCRIPTION_MAX } from '../lib/db/system';
import { SecurityDenial } from '../lib/errors';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const IN_ALPHA = 10;      // a unit:manage:own holder whose unit is Alpha (100)
const LEADS_BRAVO = 31;   // leads Bravo (200) while sitting in Alpha
const UNIT_ADMIN = 40;    // admin:config:units, in no unit

beforeEach(() => {
    h.store.reset({
        users: [
            { id: IN_ALPHA, organization_id: ORG, role_id: 3, deleted_at: null, unit_id: 100 },
            { id: LEADS_BRAVO, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: 100 },
            { id: UNIT_ADMIN, organization_id: ORG, role_id: 4, deleted_at: null, unit_id: null },
            // Another org's user whose unit_id names ORG's unit 100 (legacy junk): never 'own' here.
            { id: 90, organization_id: OTHER, role_id: 13, deleted_at: null, unit_id: 100 },
        ],
        units: [
            { id: 100, organization_id: ORG, name: 'Alpha', leader_id: null, parent_unit_id: null, is_restricted: false, has_radio_channel: true, linked_channel_id: 'alpha-net', motto: 'Old', description: 'Old' },
            { id: 200, organization_id: ORG, name: 'Bravo', leader_id: LEADS_BRAVO, parent_unit_id: null, is_restricted: true, has_radio_channel: true, linked_channel_id: null },
            { id: 900, organization_id: OTHER, name: 'Theirs', leader_id: 90, parent_unit_id: null, is_restricted: false },
        ],
    });
});

const unit = (id: number) => h.store.rows.units.find((u) => u.id === id);
const unitWrites = () => h.store.calls.filter((c) => c.table === 'units' && c.verb === 'update');
const call = (unitId: unknown, updates: Record<string, unknown>, caller: { id: number; permissions: string[]; role?: string }) =>
    userActions['unit:update_details']({ unitId: unitId as number, updates, organizationId: ORG, userId: caller.id, user: { permissions: caller.permissions } });

describe('who may edit a unit\'s details', () => {
    it('a unit:manage:own holder IN the unit may', async () => {
        await call(100, { name: 'Alpha Wing' }, { id: IN_ALPHA, permissions: ['unit:manage:own'] });
        expect(unit(100)?.name).toBe('Alpha Wing');
    });

    it('a unit:manage:own holder on ANOTHER unit is refused (SecurityDenial, ids only) and nothing is written', async () => {
        const p = call(200, { name: 'Hijacked' }, { id: IN_ALPHA, permissions: ['unit:manage:own'] });
        await expect(p).rejects.toBeInstanceOf(SecurityDenial);
        await expect(call(200, { name: 'Hijacked' }, { id: IN_ALPHA, permissions: ['unit:manage:own'] })).rejects.toThrow(UNIT_DETAILS_DENIED);
        await expect(assertUnitDetailsEditor(200, { id: IN_ALPHA, permissions: ['unit:manage:own'] }, ORG)).rejects.toMatchObject({
            auditEvent: 'authz.unit_details.denied',
            auditFields: { organizationId: ORG, userId: IN_ALPHA, unitId: 200 },
        });
        expect(unit(200)?.name).toBe('Bravo');
        expect(unitWrites()).toHaveLength(0);
    });

    it('the unit\'s lead may, with no permission and while sitting in another unit', async () => {
        await call(200, { motto: 'Always ready' }, { id: LEADS_BRAVO, permissions: [] });
        expect(unit(200)?.motto).toBe('Always ready');
    });

    it('an admin:config:units holder may edit any unit of the org', async () => {
        await call(200, { name: 'Bravo Wing' }, { id: UNIT_ADMIN, permissions: ['admin:config:units'] });
        expect(unit(200)?.name).toBe('Bravo Wing');
    });

    it('a role NAME grants nothing: a caller on a role called "Admin" with no permission is refused', async () => {
        await expect(call(200, { name: 'X' }, { id: UNIT_ADMIN, permissions: [], role: 'Admin' })).rejects.toThrow(UNIT_DETAILS_DENIED);
    });

    it('unit:manage:own without being in the unit (no unit at all) is refused', async () => {
        await expect(call(100, { name: 'X' }, { id: UNIT_ADMIN, permissions: ['unit:manage:own'] })).rejects.toThrow(UNIT_DETAILS_DENIED);
    });

    it('another org\'s unit is a cross-org denial, whatever the caller holds', async () => {
        await expect(call(900, { name: 'X' }, { id: UNIT_ADMIN, permissions: ['admin:config:units'] })).rejects.toBeInstanceOf(SecurityDenial);
        expect(unit(900)?.name).toBe('Theirs');
    });

    it('the caller is read in-org: the same user id in another org does not make the unit "own"', async () => {
        // User 90 is in OTHER, and its unit_id says 100: read in-org, it is nobody here.
        await expect(call(100, { name: 'X' }, { id: 90, permissions: ['unit:manage:own'] })).rejects.toThrow(UNIT_DETAILS_DENIED);
    });

    it.each([[undefined], [0], [-3], [1.5], ['100']])('a bad unit id (%s) is refused before anything is read', async (bad) => {
        await expect(call(bad, { name: 'X' }, { id: UNIT_ADMIN, permissions: ['admin:config:units'] })).rejects.toThrow('Invalid unit.');
        expect(h.store.calls).toHaveLength(0);
    });

    it('fails CLOSED: a unit read error refuses, and so does a caller read error', async () => {
        h.store.fail((c) => (c.table === 'units' ? { code: '57P01', message: 'down' } : null));
        await expect(call(100, { name: 'X' }, { id: IN_ALPHA, permissions: ['unit:manage:own'] })).rejects.toThrow("This unit couldn't be checked. Try again.");
        h.store.fail((c) => (c.table === 'users' ? { code: '57P01', message: 'down' } : null));
        await expect(call(100, { name: 'X' }, { id: IN_ALPHA, permissions: ['unit:manage:own'] })).rejects.toThrow("This unit couldn't be checked. Try again.");
        expect(unitWrites()).toHaveLength(0);
    });
});

// Fold 3: the dispatcher's leader bypass reads the lead off the UNIT through this, in the server's
// org. A lead who sits in another unit used to be refused 403 before the handler above.
describe('getUnitLeaderId — the unit\'s lead, read in this org', () => {
    it('answers the lead of this org\'s unit, and null for a unit with none', async () => {
        await expect(getUnitLeaderId(200, ORG)).resolves.toBe(LEADS_BRAVO);
        await expect(getUnitLeaderId(100, ORG)).resolves.toBeNull();
    });

    it('another org\'s unit answers null (its lead is nobody here), and the read carried the org', async () => {
        await expect(getUnitLeaderId(900, ORG)).resolves.toBeNull();
        const read = h.store.calls.find((c) => c.table === 'units');
        expect(read?.preds).toEqual([{ op: 'eq', col: 'id', val: 900 }, { op: 'eq', col: 'organization_id', val: ORG }]);
        expect(read?.columns).toBe('leader_id');
    });

    it.each([[0], [-1], [1.5], ['200'], [null], [undefined]])('a junk unit id (%s) answers null and reads nothing', async (bad) => {
        await expect(getUnitLeaderId(bad, ORG)).resolves.toBeNull();
        expect(h.store.calls).toHaveLength(0);
    });

    it('a failed read rejects in words (never a null that reads as "not the lead")', async () => {
        h.store.fail((c) => (c.table === 'units' ? { code: '57P01', message: 'down' } : null));
        await expect(getUnitLeaderId(200, ORG)).rejects.toThrow("This unit couldn't be checked. Try again.");
    });

    it('a missing org throws before any read', async () => {
        await expect(getUnitLeaderId(200, undefined as unknown as string)).rejects.toThrow(/organizationId is required/);
        await expect(getUnitLeaderId(200, '')).rejects.toThrow(/organizationId is required/);
        expect(h.store.calls).toHaveLength(0);
    });
});

describe('the four fields, bounded', () => {
    const admin = { id: UNIT_ADMIN, permissions: ['admin:config:units'] };

    it('STRUCTURAL fields never reach the write (the cosmetic allow-list stands)', async () => {
        await call(100, {
            name: 'Renamed', motto: 'New',
            parentUnitId: 200, leaderId: IN_ALPHA, isRestricted: true, sortOrder: 9, hasRadioChannel: false, linkedChannelId: 'x',
        }, admin);
        expect(Object.keys(unitWrites()[0].patch ?? {}).sort()).toEqual(['motto', 'name']);
        expect(unit(100)).toMatchObject({ parent_unit_id: null, leader_id: null, is_restricted: false, has_radio_channel: true, linked_channel_id: 'alpha-net' });
    });

    it('a blank name is refused; so is one over 80; exactly 80 is kept whole', async () => {
        await expect(call(100, { name: '   ' }, admin)).rejects.toThrow('A unit needs a name.');
        await expect(call(100, { name: '<b></b>' }, admin)).rejects.toThrow('A unit needs a name.');
        await expect(call(100, { name: 'n'.repeat(UNIT_NAME_MAX + 1) }, admin)).rejects.toThrow(`at most ${UNIT_NAME_MAX}`);
        expect(unitWrites()).toHaveLength(0);
        await call(100, { name: 'n'.repeat(UNIT_NAME_MAX) }, admin);
        expect(unit(100)?.name).toBe('n'.repeat(UNIT_NAME_MAX));
    });

    it('the motto and description are capped (refused, not cut) and a blank one clears', async () => {
        await expect(call(100, { motto: 'm'.repeat(UNIT_MOTTO_MAX + 1) }, admin)).rejects.toThrow(`at most ${UNIT_MOTTO_MAX}`);
        await expect(call(100, { description: 'd'.repeat(UNIT_DESCRIPTION_MAX + 1) }, admin)).rejects.toThrow('A description is at most 2,000 characters.');
        await call(100, { motto: '  ', description: '' }, admin);
        expect(unit(100)).toMatchObject({ motto: null, description: null });
    });

    it('markup is stripped from the name; a multi-line description keeps its lines', () => {
        expect(unitDetailsPatchOf({ name: '<i>Alpha</i>\nWing' }).name).toBe('Alpha Wing');
        expect(unitDetailsPatchOf({ description: 'Line one\nLine two' }).description).toBe('Line one\nLine two');
    });

    it('the logo must be an https image link (refused otherwise); blank clears it', async () => {
        await expect(call(100, { logoUrl: 'http://example.com/logo.png' }, admin)).rejects.toThrow('The logo must be an https link to an image.');
        await expect(call(100, { logoUrl: 'javascript:alert(1)' }, admin)).rejects.toThrow('The logo must be an https link to an image.');
        await call(100, { logoUrl: 'https://example.com/logo.png' }, admin);
        expect(unit(100)?.logo_url).toBe('https://example.com/logo.png');
        await call(100, { logoUrl: '' }, admin);
        expect(unit(100)?.logo_url).toBeNull();
    });

    it('only the keys sent are written', async () => {
        await call(100, { motto: 'Only this' }, admin);
        expect(Object.keys(unitWrites()[0].patch ?? {})).toEqual(['motto']);
        expect(unit(100)).toMatchObject({ name: 'Alpha', description: 'Old' });
    });
});
