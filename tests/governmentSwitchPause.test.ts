// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Government switch and the clock (lib/db/system.ts updateGovernmentsConfig).
//
//   - the switch MOVING pauses the org's watch row BEFORE the value is saved (the next tick restarts the line,
//     so nothing that came due while the switch was the other way advances); a failed pause saves nothing; an
//     unreadable prior value is refused in words, nothing paused or saved.
//   - a save that does not move the switch leaves the watch row alone;
//   - OFF closes the org's open Government actions as `system:closed` — their resolvers all 403
//     while Government is off, so they would be permanent badge items — and forgets the tells,
//     so the first tick after re-enabling tells the electoral officers again; only that org,
//     only those types, only open actions.
//   - the close runs on EVERY save that leaves Government off, so saving again finishes a
//     switch-off that failed half-way; a failed un-tell leaves the actions OPEN and says so.
// =============================================================================

import type { FakeDb, Row } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger, reopened: [] as string[], reopenThrows: false, told: [] as Array<[string, boolean]>, tellThrows: false, justice: [] as unknown[][], justiceThrows: false };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: () => Promise.resolve(), loadRecipientProfiles: async () => new Map() }));
// Switched back ON, the owed bill and motion votes are opened again (lib/db/government/notices.ts).
vi.mock('../lib/db/government/notices.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    reopenOwedVotes: async (org: string) => { h.reopened.push(org); if (h.reopenThrows) throw new Error('down'); return { bills: 0, motions: 0 }; },
}));

// The court's hooks (tests/justiceSwitchWork.test.ts holds what they do); here, that the save calls them and how.
vi.mock('../lib/db/government/justice/switch.js', () => ({
    justiceSwitchedOff: async (org: string) => { const { rev: _rev, ...value } = (h.db.tables.settings.find((r) => r.organization_id === org && r.key === 'governmentsConfig')?.value ?? {}) as Record<string, unknown>; h.justice.push(['off', org, value]); if (h.justiceThrows) throw new Error("Government is off, but the court's open cases could not be paused. Save again to retry."); },
    justiceSwitchedOn: async (org: string, moved: boolean) => { h.justice.push(['on', org, moved]); },
}));

// Offices grant only while Government is on, so a move of the switch tells the granting offices' holders.
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    tellOfficeGrantsOnGovernmentFlip: async (org: string, nowOn: boolean) => { h.told.push([org, nowOn]); if (h.tellThrows) throw new Error('down'); },
}));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { updateGovernmentsConfig, GOVERNMENT_SWITCH_WORDS, GOVERNMENT_SWITCH_UNREAD_WORDS } from '../lib/db/system';
import { BadRequest } from '../api/actions/badRequest';
import { GOVERNMENT_SWITCH_OFF_TYPES } from '../lib/db/sweeps/watch';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const T0 = '2026-09-23T11:00:00.000Z';

function world(on: boolean | null): FakeDb {
    const settings: Row[] = on === null ? [] : [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: on } }];
    const clockRow = (org: string): Row => ({ organization_id: org, first_watched_at: T0, watching_since: T0, last_tick_at: T0, updated_at: T0 });
    const action = (id: number, org: string, type: string, extra: Row = {}): Row => ({
        id, organization_id: org, user_id: 7, kind: 'action', source: 'government', source_id: `election:${id}`, type, resolved_at: null, resolved_by: null, ...extra,
    });
    return makeFakeDb({
        settings,
        government_clock: [clockRow(ORG), clockRow(OTHER)],
        government_elections: [
            { id: 1, organization_id: ORG, flag_told_at: T0, certify_told_at: null },
            { id: 2, organization_id: ORG, flag_told_at: null, certify_told_at: T0 },
            { id: 3, organization_id: OTHER, flag_told_at: T0, certify_told_at: T0 },
        ],
        government_motions: [
            { id: 1, organization_id: ORG, flag_told_at: T0 },
            { id: 2, organization_id: OTHER, flag_told_at: T0 },
        ],
        notifications: [
            action(1, ORG, 'election_flag'),
            action(2, ORG, 'election_certify'),
            action(3, ORG, 'motion_flag', { source_id: 'motion:1' }),
            action(4, ORG, 'election_flag', { resolved_at: T0, resolved_by: 'user:5' }),       // already done: untouched
            { id: 5, organization_id: ORG, user_id: 7, kind: 'fyi', source: 'government', source_id: 'bill:1', type: 'bill_stalled', resolved_at: null, resolved_by: null },
            action(6, ORG, 'finance_approval', { source: 'finance', source_id: 'x' }),          // another module's owed work
            action(7, OTHER, 'election_flag'),                                                 // another org
            action(8, ORG, 'gov_other_owed', { source_id: 'bill:2' }),                         // Government owed work of another type
            // The owed votes (a cast 403s while Government is off, so each would be a badge nobody can clear).
            action(9, ORG, 'election_voting_open', { user_id: 101 }),
            action(10, ORG, 'bill_vote_open', { user_id: 101, source_id: 'bill:3' }),
            action(11, ORG, 'motion_vote_open', { user_id: 102, source_id: 'motion:1' }),
            action(12, OTHER, 'bill_vote_open', { user_id: 103, source_id: 'bill:4' }),         // another org's vote
        ],
    });
}

const clock = (org: string) => h.db.tables.government_clock.find((r) => r.organization_id === org) as Row;
const note = (id: number) => h.db.tables.notifications.find((r) => r.id === id) as Row;
const row = () => h.db.tables.settings.find((r) => r.organization_id === ORG && r.key === 'governmentsConfig');
/** The value as saved, but its revision (every save stamps one; savedRev reads it). */
const saved = () => { const v = row()?.value as Row | undefined; if (!v) return v; const { rev: _rev, ...rest } = v; return rest; };
const savedRev = () => (row()?.value as Row | undefined)?.rev;

beforeEach(() => {
    for (const k of ['debug', 'info', 'warn', 'error']) (h.logger[k] as ReturnType<typeof vi.fn>).mockClear();
    h.reopened = [];
    h.reopenThrows = false;
    h.told = [];
    h.tellThrows = false;
    h.justice = [];
    h.justiceThrows = false;
});

// The court pauses on every save that leaves Government off, AFTER the value is saved (a case opened after it reads off and
// stamps itself), and resumes on every save that leaves it on; a pause or close that fails fails the save in words.
describe('updateGovernmentsConfig: the court moves with the switch', () => {
    it('OFF calls the court after the value is saved, on every OFF save; ON calls it with whether the switch moved', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(h.justice).toEqual([['off', ORG, { enabled: false }], ['off', ORG, { enabled: false }]]);
        h.justice = [];
        await updateGovernmentsConfig({ enabled: true }, ORG);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(h.justice).toEqual([['on', ORG, true], ['on', ORG, false]]);
    });

    it("a court that cannot be paused fails the OFF save in words (saving again finishes it)", async () => {
        h.db = world(true);
        h.justiceThrows = true;
        await expect(updateGovernmentsConfig({ enabled: false }, ORG)).rejects.toThrow("Government is off, but the court's open cases could not be paused. Save again to retry.");
        expect(saved()).toEqual({ enabled: false });
    });
});

describe('updateGovernmentsConfig — the switch moves the clock', () => {
    it('ON → OFF: pauses the watch row, closes the open Government actions as system:closed, forgets the tells — that org only', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(saved()).toEqual({ enabled: false });
        expect(clock(ORG).watching_since).toBeNull();
        expect(clock(ORG).first_watched_at).toBe(T0);
        expect(clock(OTHER).watching_since).toBe(T0);

        for (const id of [1, 2, 3, 9, 10, 11]) expect(note(id)).toMatchObject({ resolved_by: 'system:closed' });
        expect(note(4)).toMatchObject({ resolved_by: 'user:5' });
        expect(note(5)).toMatchObject({ resolved_at: null });
        expect(note(6)).toMatchObject({ resolved_at: null });
        expect(note(7)).toMatchObject({ resolved_at: null });
        expect(note(8)).toMatchObject({ resolved_at: null });
        expect(note(12)).toMatchObject({ resolved_at: null });

        const els = h.db.tables.government_elections;
        expect(els.filter((e) => e.organization_id === ORG).every((e) => e.flag_told_at === null && e.certify_told_at === null)).toBe(true);
        expect(els.find((e) => e.organization_id === OTHER)).toMatchObject({ flag_told_at: T0, certify_told_at: T0 });
        expect(h.db.tables.government_motions.map((m) => [m.organization_id, m.flag_told_at])).toEqual([[ORG, null], [OTHER, T0]]);
        expect([...GOVERNMENT_SWITCH_OFF_TYPES]).toEqual([
            'election_flag', 'election_certify', 'motion_flag', 'election_voting_open', 'bill_vote_open', 'motion_vote_open',
        ]);
    });

    it('the pause lands BEFORE the value is saved', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        const order = h.db.calls.filter((c) => c.verb !== 'select').map((c) => c.table);
        expect(order.indexOf('government_clock')).toBeLessThan(order.indexOf('settings'));
    });

    it('OFF → ON: pauses the watch row, resolves nothing', async () => {
        h.db = world(false);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(saved()).toEqual({ enabled: true });
        expect(clock(ORG).watching_since).toBeNull();
        expect(h.db.writes('notifications')).toEqual([]);
        expect(h.db.writes('government_elections')).toEqual([]);
    });

    it('OFF → ON opens the owed votes again (once, for that org); ON → ON, ON → OFF and OFF → OFF never do', async () => {
        h.db = world(false);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(h.reopened).toEqual([ORG]);
        for (const [from, to] of [[true, true], [true, false], [false, false]] as const) {
            h.reopened = [];
            h.db = world(from);
            await updateGovernmentsConfig({ enabled: to }, ORG);
            expect(h.reopened).toEqual([]);
        }
    });

    it('a reopen that fails never fails the save (logged)', async () => {
        h.db = world(false);
        h.reopenThrows = true;
        await expect(updateGovernmentsConfig({ enabled: true }, ORG)).resolves.toBeUndefined();
        expect(saved()).toEqual({ enabled: true });
        expect(h.logger.warn).toHaveBeenCalledWith('government switch-on: owed votes were not reopened', expect.objectContaining({ organizationId: ORG }));
    });

    it('never saved before, now ON: counts as a move', async () => {
        h.db = world(null);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(clock(ORG).watching_since).toBeNull();
    });

    it('ON → ON (a save that does not move the switch): the watch row is left alone', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(clock(ORG).watching_since).toBe(T0);
        expect(h.db.writes('government_clock')).toEqual([]);
        expect(h.db.writes('notifications')).toEqual([]);
    });

    // A save never lands over a value it could not read (the chamber layouts beside the switch were dropped).
    it.each([true, false])('an unreadable prior value is refused in words: nothing paused or saved (saving enabled=%s)', async (enabled) => {
        h.db = world(true);
        h.db.fail = (c) => (c.table === 'settings' && c.verb === 'select' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(updateGovernmentsConfig({ enabled }, ORG)).rejects.toThrow(GOVERNMENT_SWITCH_UNREAD_WORDS);
        expect(clock(ORG).watching_since).toBe(T0);
        expect(h.db.writes('settings')).toEqual([]);
        expect(h.db.writes('government_clock')).toEqual([]);
        expect(saved()).toEqual({ enabled: true });
    });

    it('every save stamps the next revision (a row saved before revisions reads as none)', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(savedRev()).toBe(1);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(savedRev()).toBe(2);
    });

    it('a failed pause saves NOTHING', async () => {
        h.db = world(true);
        h.db.fail = (c) => (c.table === 'government_clock' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(updateGovernmentsConfig({ enabled: false }, ORG)).rejects.toThrow('The Government switch was not saved. Try again.');
        expect(saved()).toEqual({ enabled: true });
        expect(h.db.writes('settings')).toEqual([]);
    });

    it('a watch table that does not exist yet has no line to break — the save goes ahead', async () => {
        h.db = world(true);
        h.db.fail = (c) => (c.table === 'government_clock' ? { code: '42P01', message: 'relation does not exist' } : null);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(saved()).toEqual({ enabled: false });
    });
});

describe('updateGovernmentsConfig — a switch-off that fails half-way can be finished', () => {
    it('a failed un-tell throws plainly and leaves the actions OPEN (still owed, still visible)', async () => {
        h.db = world(true);
        h.db.fail = (c) => (c.table === 'government_motions' && c.verb === 'update' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(updateGovernmentsConfig({ enabled: false }, ORG)).rejects.toThrow('Government is off, but its open notices could not be cleared. Save again to retry.');
        expect(saved()).toEqual({ enabled: false });
        for (const id of [1, 2, 3]) expect(note(id)).toMatchObject({ resolved_at: null });
    });

    it('saving again while OFF finishes it (the close is idempotent and runs on every OFF save)', async () => {
        h.db = world(true);
        let failOnce = true;
        h.db.fail = (c) => {
            if (failOnce && c.table === 'government_motions' && c.verb === 'update') { failOnce = false; return { code: 'PGRST000', message: 'down' }; }
            return null;
        };
        await expect(updateGovernmentsConfig({ enabled: false }, ORG)).rejects.toThrow();
        await updateGovernmentsConfig({ enabled: false }, ORG);
        for (const id of [1, 2, 3]) expect(note(id)).toMatchObject({ resolved_by: 'system:closed' });
        expect(h.db.tables.government_motions.find((m) => m.organization_id === ORG)?.flag_told_at).toBeNull();
    });

    it('the org guard still comes first', async () => {
        h.db = world(true);
        await expect(updateGovernmentsConfig({ enabled: false }, undefined)).rejects.toThrow('updateGovernmentsConfig: organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

describe('updateGovernmentsConfig — the office grants move with the switch', () => {
    it('a move either way tells the granting offices once, with the switch it moved to; a save that does not move tells nobody', async () => {
        h.db = world(true);
        await updateGovernmentsConfig({ enabled: false }, ORG);
        expect(h.told).toEqual([[ORG, false]]);
        h.told = [];
        h.db = world(false);
        await updateGovernmentsConfig({ enabled: true }, ORG);
        expect(h.told).toEqual([[ORG, true]]);
        for (const on of [true, false]) {
            h.told = [];
            h.db = world(on);
            await updateGovernmentsConfig({ enabled: on }, ORG);
            expect(h.told).toEqual([]);
        }
    });

    it('a tell that fails never fails the save (logged)', async () => {
        h.db = world(true);
        h.tellThrows = true;
        await expect(updateGovernmentsConfig({ enabled: false }, ORG)).resolves.toBeUndefined();
        expect(saved()).toEqual({ enabled: false });
        expect(h.logger.warn).toHaveBeenCalledWith('government switch: office holders were not told', expect.objectContaining({ organizationId: ORG }));
    });
});

// The stored value is BUILT from its known keys, and a malformed switch is a 400 in words with nothing read, paused or
// saved (never a quiet switch-off).
describe('updateGovernmentsConfig: the stored value is built from its known keys', () => {
    it('stores { enabled } alone: every other key the client sent is dropped', async () => {
        h.db = world(false);
        await updateGovernmentsConfig({ enabled: true, junk: 'x', features: { finances: true }, nested: { a: 1 } }, ORG);
        expect(saved()).toEqual({ enabled: true });
    });

    it.each([
        ['a string', { enabled: 'true' }],
        ['a number', { enabled: 1 }],
        ['null', { enabled: null }],
        ['missing', { other: true }],
        ['not an object', 'on'],
        ['an array', [true]],
        ['no config', undefined],
    ])('a switch that is %s is refused in words: nothing read, paused or saved', async (_label, sent) => {
        h.db = world(true);
        const err = await updateGovernmentsConfig(sent, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequest);
        expect((err as Error).message).toBe(GOVERNMENT_SWITCH_WORDS);
        expect(saved()).toEqual({ enabled: true });
        expect(clock(ORG).watching_since).toBe(T0);
        expect(h.db.calls).toEqual([]);
        expect(h.justice).toEqual([]);
        expect(h.told).toEqual([]);
    });
});
