// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BASE_CHANNEL_EVENTS, STAFF_CHANNEL_EVENTS } from '../contexts/DataCoreContext';
import { STAFF_EVENTS, isStaffEvent } from '../lib/db/common';

// =============================================================================
// Reference-table changes actually propagate now
// =============================================================================
// Adding a rank, certification, commendation, specialization tag, location, radio
// channel, service type, clearance, limiting marker, unit or role emitted NOTHING.
// Propagation depended entirely on the `postgres_changes` subscriptions in
// DataCoreContext — whose own comment said they existed so these changes "propagate
// to other clients".
//
// They could never fire. The dashboard socket authenticates to Supabase as `anon`;
// every tenant policy resolves through private.get_org_id(), which reads
// organization_id from users WHERE auth_user_id = auth.uid() — NULL for anon — so
// the subscriptions matched zero rows. Roughly a dozen admin workflows silently
// reached nobody until they reloaded.
//
// Deleting those entries has a second payoff. They requested FULL ROW payloads on
// the BASE channel — the one every member joins, Client-tier customers included —
// for security_clearances, security_limiting_markers, ranks, units, roles and
// locations: exactly the clearance ladder and org taxonomy the read path withholds
// from Client callers. Only the accident of anon RLS returning nothing was closing
// that. Now it is closed by design.
//
// -----------------------------------------------------------------------------
// THIS FILE USED TO BE A SOURCE SCAN, and that is how the bug it was written to
// prevent shipped anyway. It brace-matched each writer's body and grepped it for
// `broadcastReferenceUpdate(organizationId)` — which is satisfied by a call sitting
// AFTER `return`, and that is exactly where the script that added them put two of
// the 31. `no-unreachable` resolves to severity 0 under the TS ESLint config, so
// nothing else in the toolchain objected.
//
// Every writer is now EXECUTED against a fake and the emit observed.

const h = vi.hoisted(() => ({
    broadcasts: [] as Array<{ org?: string; event: string; payload?: unknown }>,
    rows: {} as Record<string, Array<Record<string, unknown>>>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
        const matched = () => (h.rows[table] || []).filter(r => eqs.every(([c, v]) => r[c] === v));
        const settle = () => {
            if (verb === 'select') return { data: matched().map(r => ({ ...r })), count: matched().length, error: null };
            return { data: [{ id: 1 }], count: 0, error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: () => { verb = 'insert'; return builder; },
            update: () => { verb = 'update'; return builder; },
            upsert: () => { verb = 'upsert'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            neq: () => builder, in: () => builder, is: () => builder, or: () => builder,
            not: () => builder, ilike: () => builder, order: () => builder, limit: () => builder, contains: () => builder,
            single: async () => { const r = settle(); return { data: (r.data as unknown[])[0] ?? { id: 1 }, error: null }; },
            maybeSingle: async () => { const r = settle(); return { data: (r.data as unknown[])[0] ?? null, error: null }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        ...actual,
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        broadcastToOrg: (org: string | undefined, event: string, payload?: unknown) => {
            h.broadcasts.push({ org, event, payload });
        },
        // A seeded org's four system roles: the structure deletes count members by the Client ROLE ID and refuse in
        // words when it cannot be placed, so a fake org has one, as every real one does.
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const system = await import('../lib/db/system');

const ORG = 'org-1';

/**
 * Every exported writer that mutates a reference table, with arguments good
 * enough to reach the end of its body. Signatures differ (most take
 * `(data, orgId)` or `(id, orgId)`; four are positional), so they are listed
 * explicitly rather than inferred — a wrong arity here would call the function
 * with organizationId undefined, it would fail closed, and that reads exactly
 * like a missing emit.
 */
const WRITERS: Array<[string, (org: string) => Promise<unknown>]> = [
    ['addRank', o => system.addRank({ name: 'Ensign' } as never, o)],
    ['updateRank', o => system.updateRank({ id: 1, name: 'Ensign' } as never, o)],
    ['deleteRank', o => system.deleteRank(1, o)],
    ['addCertification', o => system.addCertification({ name: 'EVA' } as never, o)],
    ['updateCertification', o => system.updateCertification({ id: 1, name: 'EVA' } as never, o)],
    ['deleteCertification', o => system.deleteCertification(1, o)],
    ['addCommendation', o => system.addCommendation({ name: 'Valour' } as never, o)],
    ['updateCommendation', o => system.updateCommendation({ id: 1, name: 'Valour' } as never, o)],
    ['deleteCommendation', o => system.deleteCommendation(1, o)],
    ['addSpecializationTag', o => system.addSpecializationTag({ name: 'Medic' } as never, o)],
    ['updateSpecializationTag', o => system.updateSpecializationTag({ id: 1, name: 'Medic' } as never, o)],
    ['deleteSpecializationTag', o => system.deleteSpecializationTag(1, o)],
    ['addLocation', o => system.addLocation({ name: 'Hangar 3' } as never, o)],
    ['updateLocation', o => system.updateLocation({ id: 1, name: 'Hangar 3' } as never, o)],
    ['deleteLocation', o => system.deleteLocation(1, o)],
    ['addRadioChannel', o => system.addRadioChannel({ id: 'ch-1', name: 'Dispatch' } as never, o)],
    ['updateRadioChannel', o => system.updateRadioChannel('ch-1', 'Dispatch', '#fff', 0, o)],
    ['deleteRadioChannel', o => system.deleteRadioChannel('ch-1', o)],
    ['addServiceType', o => system.addServiceType({ name: 'Medical' } as never, o)],
    ['updateServiceType', o => system.updateServiceType({ id: 1, name: 'Medical' } as never, o)],
    ['deleteServiceType', o => system.deleteServiceType(1, o)],
    ['updateSecurityClearance', o => system.updateSecurityClearance(1, 'Confidential', 'desc', o)],
    ['addLimitingMarker', o => system.addLimitingMarker('Vetting', 'VET', 'desc', false, o)],
    ['updateLimitingMarker', o => system.updateLimitingMarker(1, 'Vetting', 'VET', 'desc', false, o)],
    ['deleteLimitingMarker', o => system.deleteLimitingMarker(1, o)],
    ['addUnit', o => system.addUnit({ name: 'Alpha' } as never, o)],
    ['updateUnit', o => system.updateUnit({ id: 1, name: 'Alpha' } as never, o)],
    ['deleteUnit', o => system.deleteUnit(1, o)],
    ['addRole', o => system.addRole({ name: 'Scout' } as never, o)],
    ['updateRole', o => system.updateRole({ id: 1, name: 'Scout' } as never, o)],
    ['deleteRole', o => system.deleteRole(1, o)],
];

const events = () => h.broadcasts.map(b => b.event);

beforeEach(() => {
    h.broadcasts = [];
    h.rows = {
        ranks: [{ id: 1, organization_id: ORG, name: 'Ensign' }],
        certifications: [{ id: 1, organization_id: ORG, name: 'EVA' }],
        commendations: [{ id: 1, organization_id: ORG, name: 'Valour' }],
        specialization_tags: [{ id: 1, organization_id: ORG, name: 'Medic' }],
        locations: [{ id: 1, organization_id: ORG, name: 'Hangar 3', parent_id: null }],
        radio_channels: [{ id: 'ch-1', organization_id: ORG, name: 'Dispatch' }],
        service_types: [{ id: 1, organization_id: ORG, name: 'Medical' }],
        security_clearances: [{ id: 1, organization_id: ORG, level: 1, name: 'Confidential' }],
        security_limiting_markers: [{ id: 1, organization_id: ORG, code: 'VET', name: 'Vetting' }],
        units: [{ id: 1, organization_id: ORG, name: 'Alpha', parent_unit_id: null }],
        roles: [{ id: 1, organization_id: ORG, name: 'Scout' }],
        users: [],
        settings: [],
    };
});

describe('every reference writer EMITS when executed', () => {
    it.each(WRITERS.map(([name]) => name))('%s broadcasts reference_update', async (name) => {
        const entry = WRITERS.find(([n]) => n === name)!;
        await entry[1](ORG);
        expect(events(), `${name} emitted: ${events().join(', ') || '(nothing)'}`)
            .toContain('reference_update');
    });

    it('the emit is org-scoped', async () => {
        await system.addRank({ name: 'Ensign' } as never, ORG);
        expect(h.broadcasts.find(b => b.event === 'reference_update')?.org).toBe(ORG);
    });

    it('the payload is id-LESS — nothing rides a public channel', async () => {
        // The recipient re-reads through the permission-gated path. These tables are
        // the clearance ladder and the org taxonomy, and the base channel carries
        // Client-tier members.
        await system.addRank({ name: 'Ensign' } as never, ORG);
        expect(h.broadcasts.find(b => b.event === 'reference_update')?.payload).toEqual({});
    });

    it('does NOT reuse settings_update', async () => {
        // settings_update's handler used to force a two-channel teardown and
        // rebuild — the amplification an unauthenticated forger can already exploit.
        // A reference change must not cost that.
        for (const [name, call] of WRITERS) {
            h.broadcasts = [];
            await call(ORG);
            expect(events(), `${name} must not emit settings_update`).not.toContain('settings_update');
        }
    });

    it('fails closed with no org, and emits nothing', async () => {
        await expect(system.addRank({ name: 'Ensign' } as never, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.broadcasts).toEqual([]);
    });
});

describe('channel parity for the event', () => {
    it('is registered on the BASE channel', () => {
        expect(BASE_CHANNEL_EVENTS).toContain('reference_update');
    });

    it('is NOT a staff event — every member renders these names', () => {
        expect(STAFF_CHANNEL_EVENTS).not.toContain('reference_update');
        expect([...STAFF_EVENTS]).not.toContain('reference_update');
        expect(isStaffEvent('reference_update')).toBe(false);
    });
});
