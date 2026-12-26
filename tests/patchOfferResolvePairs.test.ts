// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { permissionCatalogue } from './fixtures/permissionCatalogue';
import { PATCH_DAY_STORE_READS } from '../lib/patchDayReach';
import { isRetiredPermission } from '../lib/retiredPermissions';

// =============================================================================
// Events EA, patch day. The offer is owed work to the org's `admin:data:era` holders (action, work, push false, source
// patch_day_offer, subject the row), and each resolve pair is driven through its real writer over the events fake and a
// model of the spine that writes and resolves rows.
//   - Start the era by EITHER door: the logistics:start_era handler takes the open offer (taken, the era's id), by the member;
//     undo_era turns it declined with no era and tells nobody;
//   - Not this patch (logistics:patch_decline): declined, by the member, remembered (a press again does not ask);
//   - a newer patch: system:superseded; the operator's withdraw: system:withdrawn, and the label is never offered again;
//   - Logistics switched off (updateOrgFeatures): system:switched_off, the open row gone;
//   - the second press: finishes an org whose notify failed and tells none twice;
//   - a superseded row was never decided: a press of its label offers it again (a mistyped press is undone by the right one);
//   - Operations off: the take moves the row, and neither it nor the undo signals or tells (the event read is switched off).
//
// Mutation-proved (each red, each restored): the take dropped from start_era; the decline's resolve dropped; supersede's
// reason swapped; the withdrawn-label refusal dropped; the switch-off hook dropped; hasOpenCopy forced false (told twice); a
// row still offered held (the failed org never finished); push false taken off the offer; the superseded re-offer dropped
// (the typo press leaves the real patch unofferable: red); the Operations gate dropped from the take and from the undo
// (signalled: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());

const h = vi.hoisted(() => ({
    notifies: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    notifyFails: new Set<string>(),
    holders: {} as Record<string, number[]>,
    /** `<org>|<permission>` -> who holds it (usersHoldingPermission); absent: the org's holders. */
    perms: {} as Record<string, number[]>,
    holderReadFails: new Set<string>(),
    orgs: [] as string[],
    nextId: 1,
    resolveFails: new Set<string>(),
    /** Runs once inside the next resolve, after it lands: an org's act between a close's resolve and its compare-and-set. */
    duringResolve: null as null | (() => void),
}));

vi.mock('../lib/db/notifications', async (orig) => {
    const { db } = await import('./fixtures/eventsDb');
    const { formatResolvedBy } = await import('../lib/notificationSpine');
    return {
        ...(await orig<typeof import('../lib/db/notifications')>()),
        notify: async (i: Record<string, unknown>) => {
            h.notifies.push(i);
            const org = i.organizationId as string;
            if (h.notifyFails.has(org)) throw new Error('notify failed');
            const named = (i.to as { users?: number[] } | undefined)?.users;
            const users = (named ?? h.holders[org] ?? []).filter((u) => !((i.excludeUserIds as number[] | undefined) ?? []).includes(u));
            for (const u of users) {
                (db.tables.notifications ??= []).push({
                    id: h.nextId++, organization_id: org, user_id: u, kind: i.kind, source: i.source ?? null, source_id: i.sourceId ?? null,
                    type: i.type, resolved_at: null, resolved_by: null,
                });
            }
            return { recipientIds: users, notificationIds: [] };
        },
        resolveNotifications: async (i: Record<string, unknown>) => {
            if (h.resolveFails.has(`${String(i.organizationId)}|${String(i.sourceId)}`)) throw new Error('resolve failed');
            h.resolves.push(i);
            const during = h.duringResolve;
            h.duringResolve = null;
            let n = 0;
            for (const r of db.tables.notifications ?? []) {
                if (r.organization_id === i.organizationId && r.source === i.source && r.source_id === i.sourceId && r.kind === 'action' && r.resolved_at === null) {
                    r.resolved_at = new Date().toISOString();
                    r.resolved_by = formatResolvedBy(i.resolvedBy as Parameters<typeof formatResolvedBy>[0]);
                    n++;
                }
            }
            during?.();
            return n;
        },
    };
});
vi.mock('../lib/db/permissionHolders', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    usersHoldingPermission: async (org: string, permission: string) => {
        if (h.holderReadFails.has(org)) throw new Error('holders read failed');
        return { ids: h.perms[`${org}|${permission}`] ?? h.holders[org] ?? [], saturated: false };
    },
}));
vi.mock('../lib/db/sweeps/orgGate', async (orig) => ({
    ...(await orig<typeof import('../lib/db/sweeps/orgGate')>()),
    // Patch day reaches an org only with a store on, so the offer lists each store's orgs; each answers from the org's own
    // features through the real moduleOn (a store is on only with Logistics).
    listModuleOrgs: async (key: string | null) => {
        const { moduleOn, childModules } = await import('../lib/modules');
        if (key !== 'logistics' && !childModules('logistics').some((m) => m.key === key)) throw new Error('wrong module');
        const { db } = await import('./fixtures/eventsDb');
        const featuresOf = (id: string) => ((db.tables.organizations ?? []).find((o) => o.id === id)?.features ?? {}) as Parameters<typeof moduleOn>[0];
        return h.orgs.filter((id) => moduleOn(featuresOf(id), key as string));
    },
}));
vi.mock('../lib/db/eras', async (orig) => ({
    ...(await orig<typeof import('../lib/db/eras')>()),
    startEra: async () => ({
        eraId: 7, number: 2, kitLines: 0, stockLines: 0, issuancesWiped: 0, listingsPaused: 0, holders: [], withdrawalsDenied: [],
        requesters: [], unitAsksWiped: 0, unitAskers: [], supplyAsksClosed: 0, supplyOfferers: [],
    }),
    undoEra: async () => ({ eraId: 7, number: 2, kitLines: 0, stockLines: 0, issuancesReopened: 0, holders: [] }),
}));

const { db, resetDb } = await import('./fixtures/eventsDb');
const { offerPatchDay, withdrawPatchDay, readPatchOffer, PATCH_OFFER_SOURCE, PATCH_WITHDRAW_MARK } = await import('../lib/db/patchDay');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');
const { logisticsActions } = await import('../api/actions/logistics');
const { updateOrgFeatures } = await import('../lib/db/organizations');

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const ERA_HOLDER = 11;
const OTHER_HOLDER = 12;
const OPERATOR = 'operator-uid';

const offers = (org?: string) => (db.tables.org_events ?? []).filter((r) => r.kind === 'patch_day' && (org === undefined || r.organization_id === org));
const offerOf = (org: string, label: string) => offers(org).find((r) => r.patch_label === label);
const owed = (org: string, eventId?: unknown) => (db.tables.notifications ?? [])
    .filter((r) => r.organization_id === org && r.source === PATCH_OFFER_SOURCE && (eventId === undefined || r.source_id === eventId));
const open = (org: string, eventId?: unknown) => owed(org, eventId).filter((r) => r.resolved_at === null);
const offerNotices = () => h.notifies.filter((n) => n.source === PATCH_OFFER_SOURCE);

beforeEach(() => {
    resetDb({
        organizations: [
            { id: A, features: { logistics: { enabled: true }, quartermaster: { enabled: true } } },
            { id: B, features: { logistics: { enabled: true }, warehouse: { enabled: true } } },
        ],
        notifications: [],
    });
    h.notifies = []; h.resolves = []; h.notifyFails = new Set(); h.resolveFails = new Set(); h.nextId = 1; h.duringResolve = null;
    h.perms = {}; h.holderReadFails = new Set();
    h.holders = { [A]: [ERA_HOLDER, OTHER_HOLDER], [B]: [ERA_HOLDER] };
    h.orgs = [A, B];
    invalidateFeatureCache(A); invalidateFeatureCache(B);
    resetRealtimeCapture();
});
const eventSignals = () => capturedRealtimeSignals().filter((x) => x.event === 'event_update');

describe('the offer', () => {
    it('owed work to admin:data:era holders: action, work, push false, source patch_day_offer, generic words', async () => {
        const r = await offerPatchDay('Alpha 4.2');
        expect(r).toMatchObject({ reached: 2, held: 0, notReached: 0 });
        expect(offerNotices()).toHaveLength(2);
        for (const n of offerNotices()) {
            expect(n).toMatchObject({ kind: 'action', category: 'work', push: false, source: PATCH_OFFER_SOURCE });
            expect(n.to).toEqual({ users: h.holders[n.organizationId as string] });
            expect(`${n.title} ${n.body}`).not.toMatch(/Alpha|4\.2/);
        }
        expect(offerOf(A, 'Alpha 4.2')).toMatchObject({ offer_state: 'offered', audience: 'org', on_public_page: false });
        expect(open(A)).toHaveLength(2);
    });

    it('a second press tells nobody twice, and finishes an org whose notify failed', async () => {
        h.notifyFails.add(B);
        const first = await offerPatchDay('Alpha 4.2');
        expect(first).toMatchObject({ reached: 1, notReached: 1 });
        expect(open(B)).toHaveLength(0);
        h.notifyFails.clear();
        h.notifies = [];
        const second = await offerPatchDay('Alpha 4.2');
        expect(second).toMatchObject({ reached: 1, held: 1, notReached: 0 });
        expect(offerNotices().map((n) => n.organizationId)).toEqual([B]);
        expect(open(A)).toHaveLength(2);
        expect(open(B)).toHaveLength(1);
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 0, held: 2 });
        expect(offerNotices()).toHaveLength(0);
    });
});

describe('each resolve pair', () => {
    it('Start the era (the start_era handler, either door): taken by that era, resolved by the member, the org told', async () => {
        await offerPatchDay('Alpha 4.2');
        const ev = offerOf(A, 'Alpha 4.2')!;
        await logisticsActions['logistics:start_era']({ organizationId: A, userId: ERA_HOLDER, name: 'x', phrase: 'x', expected: {} });
        expect(ev).toMatchObject({ offer_state: 'taken', era_id: 7 });
        expect(open(A, ev.id)).toHaveLength(0);
        expect(owed(A, ev.id).every((r) => r.resolved_by === `user:${ERA_HOLDER}`)).toBe(true);
        const told = h.notifies.find((n) => n.source === 'event' && n.sourceId === ev.id);
        expect(told).toMatchObject({ kind: 'fyi', category: 'org_business', push: false, to: { permission: 'operations:view' } });
        expect(eventSignals()).toHaveLength(1);
        expect(open(B)).toHaveLength(1);
        // Undo: declined with no era, and nobody told.
        h.notifies = [];
        await logisticsActions['logistics:undo_era']({ organizationId: A, userId: ERA_HOLDER, eraId: 7, phrase: 'x' });
        expect(ev).toMatchObject({ offer_state: 'declined', era_id: null });
        expect(h.notifies.filter((n) => n.source === 'event' || n.source === PATCH_OFFER_SOURCE)).toHaveLength(0);
        expect(eventSignals()).toHaveLength(2);
    });

    // Sweep (events-left review-combined 1): only the newest era's patch day draws "The week after", so a take hands the
    // section on from the page before it and an undo hands it back: that page is signalled too, by its id.
    it('a take, and its undo, also signal the newest earlier patch day, so its open page reads again', async () => {
        const OLDER = '00000000-0000-4000-8000-0000000000e1';
        db.tables.org_events = [...(db.tables.org_events ?? []), {
            id: OLDER, organization_id: A, kind: 'patch_day', offer_state: 'taken', era_id: 6, patch_label: 'Alpha 4.1',
            starts_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
        }];
        await offerPatchDay('Alpha 4.2');
        const ev = offerOf(A, 'Alpha 4.2')!;
        await logisticsActions['logistics:start_era']({ organizationId: A, userId: ERA_HOLDER, name: 'x', phrase: 'x', expected: {} });
        expect(eventSignals().map((s) => (s.payload as { eventId: string }).eventId)).toEqual([ev.id, OLDER]);
        resetRealtimeCapture();
        await logisticsActions['logistics:undo_era']({ organizationId: A, userId: ERA_HOLDER, eraId: 7, phrase: 'x' });
        expect(eventSignals().map((s) => (s.payload as { eventId: string }).eventId)).toEqual([ev.id, OLDER]);
        for (const s of eventSignals()) expect(Object.keys(s.payload as object)).toEqual(['eventId']);
    });

    it('Start the era while Operations is off: the row is taken, the owed row resolved, and nobody told or signalled (undo too)', async () => {
        resetDb({
            organizations: [
                { id: A, features: { logistics: { enabled: true }, quartermaster: { enabled: true }, operations: { enabled: false } } },
                { id: B, features: { logistics: { enabled: true }, warehouse: { enabled: true } } },
            ],
            notifications: [],
        });
        invalidateFeatureCache(A);
        await offerPatchDay('Alpha 4.2');
        const ev = offerOf(A, 'Alpha 4.2')!;
        await logisticsActions['logistics:start_era']({ organizationId: A, userId: ERA_HOLDER, name: 'x', phrase: 'x', expected: {} });
        expect(ev).toMatchObject({ offer_state: 'taken', era_id: 7 });
        expect(open(A, ev.id)).toHaveLength(0);
        expect(h.notifies.filter((n) => n.source === 'event')).toEqual([]);
        expect(eventSignals()).toEqual([]);
        await logisticsActions['logistics:undo_era']({ organizationId: A, userId: ERA_HOLDER, eraId: 7, phrase: 'x' });
        expect(ev).toMatchObject({ offer_state: 'declined', era_id: null });
        expect(eventSignals()).toEqual([]);
    });

    it('Not this patch: declined, resolved by the member, remembered; another org untouched', async () => {
        await offerPatchDay('Alpha 4.2');
        const ev = offerOf(A, 'Alpha 4.2')!;
        await logisticsActions['logistics:patch_decline']({ organizationId: A, userId: OTHER_HOLDER, eventId: ev.id });
        expect(ev.offer_state).toBe('declined');
        expect(owed(A, ev.id).map((r) => r.resolved_by)).toEqual([`user:${OTHER_HOLDER}`, `user:${OTHER_HOLDER}`]);
        expect(open(B)).toHaveLength(1);
        h.notifies = [];
        await offerPatchDay('Alpha 4.2');
        expect(offerNotices().map((n) => n.organizationId)).toEqual([]);
        await expect(logisticsActions['logistics:patch_decline']({ organizationId: A, userId: OTHER_HOLDER, eventId: ev.id })).rejects.toThrow(/no longer open/);
        // Another org's offer by id is the same refusal, and resolves nothing of theirs.
        const evB = offerOf(B, 'Alpha 4.2')!;
        await expect(logisticsActions['logistics:patch_decline']({ organizationId: A, userId: OTHER_HOLDER, eventId: evB.id })).rejects.toThrow(/no longer open/);
        expect(open(B, evB.id)).toHaveLength(1);
    });

    it('a newer patch: every open offer of another label superseded first (system:superseded), then the new one offered', async () => {
        await offerPatchDay('Alpha 4.2');
        const old = offerOf(A, 'Alpha 4.2')!;
        await offerPatchDay('Alpha 4.3');
        expect(old.offer_state).toBe('superseded');
        expect(owed(A, old.id).every((r) => r.resolved_by === 'system:superseded')).toBe(true);
        expect(offerOf(A, 'Alpha 4.3')).toMatchObject({ offer_state: 'offered' });
        expect(open(A, offerOf(A, 'Alpha 4.3')!.id)).toHaveLength(2);
    });

    it('a superseded row was never decided: a typo press, then the right label, offers the right one again and tells afresh', async () => {
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 2 });
        const real = offerOf(A, 'Alpha 4.2')!;
        expect(await offerPatchDay('Alpah 4.2')).toMatchObject({ reached: 2, superseded: 2 });
        expect(real.offer_state).toBe('superseded');
        await withdrawPatchDay('Alpah 4.2', OPERATOR);
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 2, held: 0, notReached: 0 });
        expect(real.offer_state).toBe('offered');
        expect(offerNotices().map((n) => n.organizationId)).toEqual([A, B]);
        expect(open(A, real.id)).toHaveLength(2);
        expect((await readPatchOffer(A)).offer?.patchLabel).toBe('Alpha 4.2');
        expect((await readPatchOffer(B)).offer?.patchLabel).toBe('Alpha 4.2');
        // Pressed again: held, nobody told twice.
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 0, held: 2 });
        expect(offerNotices()).toHaveLength(0);
    });

    it('re-pressing the older label after a newer one: the newer is superseded, the older offered again', async () => {
        await offerPatchDay('Alpha 4.2');
        await offerPatchDay('Alpha 4.3');
        const r = await offerPatchDay('Alpha 4.2');
        expect(r).toMatchObject({ reached: 2, held: 0, superseded: 2 });
        expect(offerOf(A, 'Alpha 4.3')!.offer_state).toBe('superseded');
        expect((await readPatchOffer(A)).offer?.patchLabel).toBe('Alpha 4.2');
    });

    it('a declined or taken row of the label stays held on a press (only a superseded one is offered again)', async () => {
        await offerPatchDay('Alpha 4.2');
        await logisticsActions['logistics:patch_decline']({ organizationId: A, userId: ERA_HOLDER, eventId: offerOf(A, 'Alpha 4.2')!.id });
        await offerPatchDay('Alpha 4.3');
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 1, held: 1 });
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('declined');
        expect(offerNotices().map((n) => n.organizationId)).toEqual([B]);
    });

    it("the operator's withdraw: system:withdrawn, and the label is never offered again", async () => {
        await offerPatchDay('Alpha 4.2');
        expect(await withdrawPatchDay('Alpha 4.2', OPERATOR)).toMatchObject({ withdrawn: 2, left: 0 });
        for (const org of [A, B]) {
            const ev = offerOf(org, 'Alpha 4.2')!;
            expect(ev.offer_state).toBe('withdrawn');
            expect(owed(org, ev.id).every((r) => r.resolved_by === 'system:withdrawn')).toBe(true);
        }
        h.notifies = [];
        await expect(offerPatchDay('Alpha 4.2')).rejects.toThrow(/withdrawn/);
        expect(offerNotices()).toHaveLength(0);
    });

    it('Logistics switched off: the switch writer withdraws (system:switched_off) and the open row goes', async () => {
        await offerPatchDay('Alpha 4.2');
        const ev = offerOf(A, 'Alpha 4.2')!;
        await updateOrgFeatures({ logistics: { enabled: false } }, A, ERA_HOLDER);
        expect(offerOf(A, 'Alpha 4.2')).toBeUndefined();
        expect(owed(A, ev.id).every((r) => r.resolved_by === 'system:switched_off')).toBe(true);
        expect(open(B)).toHaveLength(1);
        // A save that leaves it ON withdraws nothing.
        await updateOrgFeatures({ logistics: { enabled: true } }, B, ERA_HOLDER);
        expect(open(B)).toHaveLength(1);
    });

    it('Logistics on with no store, or with Blueprints alone, is offered nothing', async () => {
        const C = '00000000-0000-4000-8000-00000000000c';
        const D = '00000000-0000-4000-8000-00000000000d';
        db.tables.organizations!.push({ id: C, features: { logistics: { enabled: true } } });
        db.tables.organizations!.push({ id: D, features: { logistics: { enabled: true }, blueprints: { enabled: true } } });
        h.orgs = [A, B, C, D];
        h.holders[C] = [ERA_HOLDER];
        h.holders[D] = [ERA_HOLDER];
        const r = await offerPatchDay('Alpha 4.2');
        expect(r).toMatchObject({ reached: 2, held: 0, notReached: 0 });
        for (const org of [C, D]) {
            expect(offers(org)).toHaveLength(0);
            expect(owed(org)).toHaveLength(0);
            expect(offerNotices().map((n) => n.organizationId)).not.toContain(org);
        }
        expect(offerOf(A, 'Alpha 4.2')).toMatchObject({ offer_state: 'offered' });
    });

    it('the last counting store switched off withdraws (system:switched_off); one of two off keeps it; Blueprints left on counts for nothing', async () => {
        await updateOrgFeatures({ quartermaster: { enabled: true }, blueprints: { enabled: true } }, B, ERA_HOLDER);
        await offerPatchDay('Alpha 4.2');
        const a = offerOf(A, 'Alpha 4.2')!;
        const b = offerOf(B, 'Alpha 4.2')!;
        await updateOrgFeatures({ warehouse: { enabled: false } }, B, ERA_HOLDER);
        expect(open(B)).toHaveLength(1);
        expect(offerOf(B, 'Alpha 4.2')).toMatchObject({ offer_state: 'offered' });
        await updateOrgFeatures({ quartermaster: { enabled: false } }, B, ERA_HOLDER);
        expect(offerOf(B, 'Alpha 4.2')).toBeUndefined();
        expect(owed(B, b.id).length).toBeGreaterThan(0);
        expect(owed(B, b.id).every((r) => r.resolved_by === 'system:switched_off')).toBe(true);
        await updateOrgFeatures({ quartermaster: { enabled: false } }, A, ERA_HOLDER);
        expect(offerOf(A, 'Alpha 4.2')).toBeUndefined();
        expect(owed(A, a.id).length).toBeGreaterThan(0);
        expect(owed(A, a.id).every((r) => r.resolved_by === 'system:switched_off')).toBe(true);
    });
});

describe('Owed only by era holders who can open Logistics', () => {
    it('told only the era holders holding the read of a store that is on; an org where none can is not reached, and told once one can', async () => {
        // A: Quartermaster on; ERA_HOLDER reads it, OTHER_HOLDER reads only the Warehouse, which is off in A.
        // B: Warehouse on; its era holder reads only the Quartermaster, which is off in B.
        h.perms = {
            [`${A}|qm:view`]: [ERA_HOLDER], [`${A}|warehouse:view`]: [OTHER_HOLDER],
            [`${B}|qm:view`]: [ERA_HOLDER], [`${B}|warehouse:view`]: [],
        };
        const r = await offerPatchDay('Alpha 4.2');
        expect(r).toMatchObject({ reached: 1, held: 0, notReached: 1 });
        expect(offerNotices()).toHaveLength(1);
        expect(offerNotices()[0]).toMatchObject({ organizationId: A, to: { users: [ERA_HOLDER] } });
        expect(open(A).map((x) => x.user_id)).toEqual([ERA_HOLDER]);
        expect(open(B)).toHaveLength(0);
        expect(offerOf(B, 'Alpha 4.2')).toMatchObject({ offer_state: 'offered' });

        h.perms[`${B}|warehouse:view`] = [ERA_HOLDER];
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 1, held: 1, notReached: 0 });
        expect(offerNotices().map((n) => n.organizationId)).toEqual([B]);
        expect(open(B).map((x) => x.user_id)).toEqual([ERA_HOLDER]);
    });

    it('each store read the offer asks is a catalogue permission, never retired', () => {
        const catalogue = permissionCatalogue();
        for (const read of Object.values(PATCH_DAY_STORE_READS)) {
            expect(catalogue.has(read), read).toBe(true);
            expect(isRetiredPermission(read), read).toBe(false);
        }
    });

    it('a holders read that fails tells nobody in that org (not reached); the next press finishes it', async () => {
        h.holderReadFails.add(B);
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 1, notReached: 1 });
        expect(offerNotices().map((n) => n.organizationId)).toEqual([A]);
        expect(open(B)).toHaveLength(0);
        h.holderReadFails.clear();
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ reached: 1, held: 1, notReached: 0 });
        expect(offerNotices().map((n) => n.organizationId)).toEqual([B]);
    });
});

describe('the withdraw bars the label for good', () => {
    const refusedQuietly = async (label: string) => {
        h.notifies = [];
        await expect(offerPatchDay(label)).rejects.toMatchObject({ clientCode: 'PATCH_WITHDRAWN' });
        expect(offerNotices()).toHaveLength(0);
    };

    it('A typo label superseded by the right one: its superseded copies turn withdrawn, a press of it is refused, the right one stays offered', async () => {
        await offerPatchDay('Alpah 4.2');
        await offerPatchDay('Alpha 4.2');
        expect(await withdrawPatchDay('Alpah 4.2', OPERATOR)).toMatchObject({ withdrawn: 2, left: 0 });
        for (const org of [A, B]) {
            const typo = offerOf(org, 'Alpah 4.2')!;
            expect(typo.offer_state).toBe('withdrawn');
            // Already resolved system:superseded: nothing resolved again.
            expect(owed(org, typo.id).every((r) => r.resolved_by === 'system:superseded')).toBe(true);
        }
        await refusedQuietly('Alpah 4.2');
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('offered');
        expect((await readPatchOffer(A)).offer?.patchLabel).toBe('Alpha 4.2');
    });

    it('A label one org declined and another let be superseded: the press is refused and nobody is told', async () => {
        await offerPatchDay('Beta 4.3');
        await logisticsActions['logistics:patch_decline']({ organizationId: A, userId: ERA_HOLDER, eventId: offerOf(A, 'Beta 4.3')!.id });
        await offerPatchDay('Beta 4.4');
        expect(await withdrawPatchDay('Beta 4.3', OPERATOR)).toMatchObject({ withdrawn: 1, left: 0 });
        expect(offerOf(A, 'Beta 4.3')!.offer_state).toBe('declined');
        expect(offerOf(B, 'Beta 4.3')!.offer_state).toBe('withdrawn');
        await refusedQuietly('Beta 4.3');
        expect(offerOf(B, 'Beta 4.4')!.offer_state).toBe('offered');
    });

    it('A label no org holds open is still barred, by its mark, for an org that never had it', async () => {
        h.orgs = [A];
        await offerPatchDay('Beta 4.3');
        await logisticsActions['logistics:patch_decline']({ organizationId: A, userId: ERA_HOLDER, eventId: offerOf(A, 'Beta 4.3')!.id });
        expect(await withdrawPatchDay('Beta 4.3', OPERATOR)).toMatchObject({ withdrawn: 0, left: 0 });
        expect(db.tables.platform_audit_log).toEqual([
            expect.objectContaining({ actor_uid: OPERATOR, action: PATCH_WITHDRAW_MARK, target_type: 'patch_label', target_id: 'Beta 4.3' }),
        ]);
        h.orgs = [A, B];
        await refusedQuietly('Beta 4.3');
        expect(offerOf(B, 'Beta 4.3')).toBeUndefined();
        // A label never pressed at all, withdrawn: barred too.
        await withdrawPatchDay('Gamma 5.0', OPERATOR);
        await refusedQuietly('Gamma 5.0');
    });

    it('the mark cannot be read: the press is refused in words and nothing is offered (fail closed)', async () => {
        db.faults.add('platform_audit_log:select');
        h.notifies = [];
        await expect(offerPatchDay('Alpha 4.2')).rejects.toMatchObject({ clientCode: 'PATCH_BAR_UNREADABLE' });
        expect(offers()).toHaveLength(0);
        expect(offerNotices()).toHaveLength(0);
    });

    it("An org that takes the offer between the withdraw's resolve and its compare-and-set is neither withdrawn nor left", async () => {
        await offerPatchDay('Alpha 4.2');
        // The org's take lands after the system resolved its owed rows and before the row's compare-and-set.
        h.duringResolve = () => { Object.assign(offerOf(A, 'Alpha 4.2')!, { offer_state: 'taken', era_id: 7 }); };
        expect(await withdrawPatchDay('Alpha 4.2', OPERATOR)).toEqual({ label: 'Alpha 4.2', withdrawn: 1, left: 0 });
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('taken');
        expect(offerOf(B, 'Alpha 4.2')!.offer_state).toBe('withdrawn');
    });

    it("A superseded copy another hand moved before the withdraw's compare-and-set is not counted", async () => {
        // A holds Alpha 4.2 open; B holds it superseded (B was not reached by the last press).
        await offerPatchDay('Alpha 4.2');
        await offerPatchDay('Alpha 4.3');
        h.orgs = [A];
        await offerPatchDay('Alpha 4.2');
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('offered');
        expect(offerOf(B, 'Alpha 4.2')!.offer_state).toBe('superseded');
        // While A's offer closes, B's copy is moved by another hand (another replica's withdraw).
        h.duringResolve = () => { Object.assign(offerOf(B, 'Alpha 4.2')!, { offer_state: 'withdrawn' }); };
        expect(await withdrawPatchDay('Alpha 4.2', OPERATOR)).toEqual({ label: 'Alpha 4.2', withdrawn: 1, left: 0 });
    });

    it('A close that failed is left for the next press, and counted so', async () => {
        await offerPatchDay('Alpha 4.2');
        h.resolveFails.add(`${A}|${String(offerOf(A, 'Alpha 4.2')!.id)}`);
        expect(await withdrawPatchDay('Alpha 4.2', OPERATOR)).toMatchObject({ withdrawn: 1, left: 1 });
        h.resolveFails.clear();
        expect(await withdrawPatchDay('Alpha 4.2', OPERATOR)).toMatchObject({ withdrawn: 1, left: 0 });
    });

    it('the mark cannot be written: the withdraw fails and no offer moves', async () => {
        await offerPatchDay('Alpha 4.2');
        db.faults.add('platform_audit_log:insert');
        await expect(withdrawPatchDay('Alpha 4.2', OPERATOR)).rejects.toThrow();
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('offered');
        expect(open(A)).toHaveLength(2);
    });
});

describe('one press at a time', () => {
    it('A withdraw while an offer is running is refused (PATCH_BUSY), and an offer while a withdraw runs', async () => {
        const running = offerPatchDay('Alpha 4.2');
        await expect(withdrawPatchDay('Alpha 4.2', OPERATOR)).rejects.toMatchObject({ clientCode: 'PATCH_BUSY', httpStatus: 409 });
        expect(await running).toMatchObject({ reached: 2 });
        expect(db.tables.platform_audit_log ?? []).toHaveLength(0);
        const withdrawing = withdrawPatchDay('Alpha 4.2', OPERATOR);
        await expect(offerPatchDay('Alpha 4.3')).rejects.toMatchObject({ clientCode: 'PATCH_BUSY' });
        expect(await withdrawing).toMatchObject({ withdrawn: 2, left: 0 });
        // Free again once each finishes.
        expect(await offerPatchDay('Alpha 4.3')).toMatchObject({ reached: 2 });
    });
});

describe("a newer patch's supersede counts what it moved", () => {
    it('an older offer an org declines between the resolve and the compare-and-set is neither superseded nor left', async () => {
        await offerPatchDay('Alpha 4.2');
        h.duringResolve = () => { Object.assign(offerOf(A, 'Alpha 4.2')!, { offer_state: 'declined' }); };
        expect(await offerPatchDay('Alpha 4.3')).toMatchObject({ superseded: 1, supersedeLeft: 0 });
        expect(offerOf(A, 'Alpha 4.2')!.offer_state).toBe('declined');
        expect(offerOf(B, 'Alpha 4.2')!.offer_state).toBe('superseded');
    });
});

describe("047's one open offer per org", () => {
    it('another label still open (its supersede failed) refuses the re-offer by org_events_one_open_offer: notReached, never two open', async () => {
        await offerPatchDay('Alpha 4.2');
        await offerPatchDay('Alpha 4.3');
        h.resolveFails.add(`${A}|${offerOf(A, 'Alpha 4.3')!.id}`);
        h.notifies = [];
        const r = await offerPatchDay('Alpha 4.2');
        expect(r).toMatchObject({ supersedeLeft: 1, reached: 1, notReached: 1 });
        expect(offers(A).filter((x) => x.offer_state === 'offered').map((x) => x.patch_label)).toEqual(['Alpha 4.3']);
        expect(offerOf(B, 'Alpha 4.2')!.offer_state).toBe('offered');
        expect(offerNotices().map((n) => n.organizationId)).toEqual([B]);
        // The next press finishes A.
        h.resolveFails.clear();
        h.notifies = [];
        expect(await offerPatchDay('Alpha 4.2')).toMatchObject({ superseded: 1, reached: 1, held: 1, notReached: 0 });
        expect((await readPatchOffer(A)).offer?.patchLabel).toBe('Alpha 4.2');
    });

    it('a new label beside an open one that could not be superseded: the insert is refused, notReached', async () => {
        await offerPatchDay('Alpha 4.2');
        h.resolveFails.add(`${A}|${offerOf(A, 'Alpha 4.2')!.id}`);
        const r = await offerPatchDay('Alpha 4.3');
        expect(r).toMatchObject({ supersedeLeft: 1, reached: 1, notReached: 1 });
        expect(offerOf(A, 'Alpha 4.3')).toBeUndefined();
        expect(offers(A).filter((x) => x.offer_state === 'offered')).toHaveLength(1);
    });
});

describe('the label', () => {
    it('is refused in words when empty, too long, or marked up', async () => {
        for (const bad of ['', '   ', 'x'.repeat(41), '<b>4.2</b>', 'a\u0007b', 42]) {
            await expect(offerPatchDay(bad)).rejects.toThrow(/Type the patch/);
        }
        expect(offers()).toHaveLength(0);
    });
});
