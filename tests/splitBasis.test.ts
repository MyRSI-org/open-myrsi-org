import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeSettlementDb, type SettlementDb, type Row } from './fixtures/settlementDb';
import {
    closedHullsOf, draftSplitBasis, hullAllowancePercentOf, memberSeatRoles, roleWeightOf, seatRolesOf, storedSplitBasisRead,
    type ClosedHull, type SplitBasis,
} from '../lib/operations/splitBasis';
import type { SeatEventInput } from '../lib/operations/seatTime';

// =============================================================================
// The seat roles, the weights, the hulls (lib/operations/splitBasis.ts) and its reads (lib/db/splitBasis.ts)
// =============================================================================
// A member's role is the seat they held longest while the operation ran where the seat log vouches, else the seat held at
// the close, else none; it matches the org's list case-folded and trimmed; unlisted and unseated weigh ×1. The hulls come
// from operations.closed_hulls ONLY (recorded at the close, never read again). A settled operation reads only its own
// basis; an unsettled one reads the org's settings row itself, and a failed read or a stored value out of shape is
// `unread`, never a dropped role or an allowance of 0.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/settlementDb').SettlementDb }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) } };
});
const { readSplitBasis, readSplitSettings, splitSettingsAtLock, splitHistoryAfterSave, splitHistoryOverCap, SPLIT_HISTORY_MAX } = await import('../lib/db/splitBasis');

const ORG = 'org-1';
const OP = '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01';
const T0 = Date.parse('2026-10-01T19:00:00.000Z');
const M = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const START = iso(T0);
const END = iso(T0 + 180 * M);

const SLOTS = [{ id: 10, seatRole: 'Pilot' }, { id: 11, seatRole: ' Gunner ' }, { id: 12, seatRole: null }, { id: 13, seatRole: 'Medic' }];
const ev = (id: number, kind: 'claim' | 'release', userId: number, slotId: number, atMin: number): SeatEventInput =>
    ({ id, kind, userId, slotId, at: iso(T0 + atMin * M) });
// Member 1: Pilot for 30 minutes, then Gunner to the close (held longest: Gunner). Member 2: a seat with no role. Member 3
// never sat. Member 4 holds Medic but the log never saw them claim it (an operation live across 015: the log cannot vouch).
const EVENTS = [ev(1, 'claim', 1, 10, 0), ev(2, 'release', 1, 10, 30), ev(3, 'claim', 1, 11, 30), ev(4, 'claim', 2, 12, 5)];
const HOLDS = [{ userId: 1, slotId: 10 }, { userId: 2, slotId: 12 }];

describe('a member\'s seat role', () => {
    const base = { slots: SLOTS, events: EVENTS, holds: HOLDS, startMs: T0, endMs: T0 + 180 * M, closed: [], stamped: true };

    it('is the seat held longest while the operation ran, where the log vouches', () => {
        const roles = memberSeatRoles(base);
        expect(roles.get(1)).toBe('Gunner');
        expect(roles.get(2)).toBeNull();
        expect(roles.has(3)).toBe(false);
    });

    it('is the seat held at the close where the log cannot vouch (no stamped lock, or a hold it never saw claimed)', () => {
        expect(memberSeatRoles({ ...base, stamped: false }).get(1)).toBe('Pilot');
        const unvouched = memberSeatRoles({ ...base, holds: [...HOLDS, { userId: 4, slotId: 13 }] });
        expect(unvouched.get(1)).toBe('Pilot');
        expect(unvouched.get(4)).toBe('Medic');
    });

    it('takes the list\'s weight and label case-folded and trimmed; unlisted keeps its words at ×1; no seat is ×1', () => {
        const list = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 12 }];
        expect(roleWeightOf('  pILOT ', list)).toEqual({ tenths: 15, role: 'Pilot' });
        expect(roleWeightOf('gunner', list)).toEqual({ tenths: 12, role: 'Gunner' });
        expect(roleWeightOf('Cargo', list)).toEqual({ tenths: 10, role: 'Cargo' });
        expect(roleWeightOf(null, list)).toEqual({ tenths: 10, role: null });
    });
});

describe('the stored settings and hull record, read whole or not at all', () => {
    it('seat roles: absent is no list; one entry out of shape is the whole list unread, never that role dropped', () => {
        expect(seatRolesOf(undefined)).toEqual([]);
        expect(seatRolesOf([{ label: ' Pilot ', tenths: 15 }])).toEqual([{ label: 'Pilot', tenths: 15 }]);
        for (const bad of [
            [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 51 }],
            [{ label: 'Pilot', tenths: 15 }, { label: 'pilot', tenths: 10 }],
            [{ label: 'x'.repeat(41), tenths: 10 }],
            [{ label: '  ', tenths: 10 }],
            [{ label: 'Pilot', tenths: 1.5 }],
            Array.from({ length: 31 }, (_, i) => ({ label: `R${i}`, tenths: 10 })),
            null, 'Pilot',
        ]) expect(seatRolesOf(bad), JSON.stringify(bad).slice(0, 60)).toBeNull();
    });

    it('the allowance: absent is off; a whole 0-20 only', () => {
        expect(hullAllowancePercentOf(undefined)).toBe(0);
        expect(hullAllowancePercentOf(10)).toBe(10);
        for (const bad of [21, -1, 1.5, '10', null]) expect(hullAllowancePercentOf(bad)).toBeNull();
    });

    it('closed_hulls: NULL is no hulls; out of shape is unread', () => {
        expect(closedHullsOf(null)).toEqual([]);
        expect(closedHullsOf([{ ship_id: 1, owner_id: null, via: 'operation' }])).toEqual([{ ship_id: 1, owner_id: null, via: 'operation' }]);
        expect(closedHullsOf([{ ship_id: 1, owner_id: 2, via: 'borrowed' }])).toBeNull();
        expect(closedHullsOf({})).toBeNull();
    });

    it('A settled op\'s stored basis; anything out of its one shape is unread', () => {
        const kept: SplitBasis = { v: 1, mode: 'role', percent: 10, per_hull: 500, weights: [{ user_id: 1, tenths: 15, role: 'Pilot' }], hulls: [{ user_id: 1, count: 2 }] };
        expect(storedSplitBasisRead(null)).toEqual({ state: 'none_before_041' });
        expect(storedSplitBasisRead(kept)).toEqual({ state: 'stored', basis: kept });
        expect(storedSplitBasisRead({ ...kept, v: 2 }).state).toBe('unread');
        expect(storedSplitBasisRead({ ...kept, hulls: [{ user_id: 1, count: 21 }] }).state).toBe('unread');
    });
});

describe('the hulls, from closed_hulls only', () => {
    const hulls: ClosedHull[] = [
        { ship_id: 1, owner_id: 1, via: 'operation' },
        { ship_id: 2, owner_id: null, via: 'operation' },   // org-owned: nobody's
        { ship_id: 3, owner_id: 2, via: 'loan' },            // lent by member 2 to whoever flew it: still member 2's
        { ship_id: 4, owner_id: 9, via: 'loan' },            // its owner is not on the roster: nobody's
        { ship_id: 5, owner_id: 1, via: 'operation' },
    ];
    const draft = (over: Partial<Parameters<typeof draftSplitBasis>[0]> = {}): SplitBasis => draftSplitBasis({
        mode: 'equal', percent: 10, seatRoles: [], rosterUserIds: [3, 1, 2], memberRoles: null, closedHulls: hulls, ...over,
    });

    it('counts each rostered owner\'s hulls (a lent one its owner\'s); an org-owned hull and an owner off the roster none', () => {
        expect(draft().hulls).toEqual([{ user_id: 1, count: 2 }, { user_id: 2, count: 1 }]);
        expect(draft().weights).toEqual([]);
    });

    it('none with the allowance off, none under Custom (its percent is 0), none for an op closed', () => {
        expect(draft({ percent: 0 }).hulls).toEqual([]);
        expect(draft({ mode: 'custom' })).toMatchObject({ percent: 0, hulls: [] });
        expect(draft({ closedHulls: closedHullsOf(null) ?? [] }).hulls).toEqual([]);
    });

    it('weights only under By role weight, one per roster member in user order, unseated ×1', () => {
        const d = draft({ mode: 'role', seatRoles: [{ label: 'Pilot', tenths: 15 }], memberRoles: new Map([[1, 'pilot'], [2, 'Cargo']]) });
        expect(d.weights).toEqual([{ user_id: 1, tenths: 15, role: 'Pilot' }, { user_id: 2, tenths: 10, role: 'Cargo' }, { user_id: 3, tenths: 10, role: null }]);
    });
});

// ── The reads ────────────────────────────────────────────────────────────────

const opSrc = (over: Partial<Parameters<typeof readSplitBasis>[1]> = {}): Parameters<typeof readSplitBasis>[1] => ({
    id: OP, status: 'Concluded', payoutMode: 'equal', settledAt: null, splitBasis: null,
    closedHulls: [{ ship_id: 1, owner_id: 1, via: 'operation' }, { ship_id: 3, owner_id: 2, via: 'loan' }],
    activeStartTime: START, activeEndTime: END, closedSpans: null, debriefLocksAt: END, ...over,
});
const seed = (settings: Row[] | null): SettlementDb => makeSettlementDb({
    settings: settings ?? [],
    operation_ship_slots: SLOTS.map((s) => ({ id: s.id, operation_id: OP, seat_role: s.seatRole, label: `S${s.id}` })),
    operation_seat_events: EVENTS.map((e) => ({ id: e.id, organization_id: ORG, operation_id: OP, kind: e.kind, user_id: e.userId, slot_id: e.slotId, created_at: e.at })),
    operation_slot_assignments: HOLDS.map((x, i) => ({ id: i + 1, operation_id: OP, user_id: x.userId, slot_id: x.slotId, status: 'assigned' })),
});
const settingsRow = (value: unknown): Row => ({ organization_id: ORG, key: 'operationsConfig', value });
const tablesRead = (): string[] => [...new Set(h.db.calls.map((c) => c.table))].sort();

beforeEach(() => { h.db = seed(null); });

describe('readSplitBasis', () => {
    it('a settled operation reads its stored basis and nothing else: no settings, no seats', async () => {
        const kept: SplitBasis = { v: 1, mode: 'equal', percent: 10, per_hull: 100, weights: [], hulls: [{ user_id: 1, count: 1 }] };
        h.db = seed([settingsRow({ hullAllowancePercent: 20 })]);
        expect(await readSplitBasis(ORG, opSrc({ settledAt: END, splitBasis: kept }), [1, 2])).toEqual({ state: 'stored', basis: kept });
        expect(await readSplitBasis(ORG, opSrc({ settledAt: END, splitBasis: null }), [1, 2])).toEqual({ state: 'none_before_041' });
        expect(h.db.calls).toEqual([]);
    });

    it('no settings row: no list and the allowance off', async () => {
        const read = await readSplitBasis(ORG, opSrc(), [1, 2]);
        expect(read).toEqual({ state: 'live', basis: { v: 1, mode: 'equal', percent: 0, per_hull: 0, weights: [], hulls: [] } });
    });

    it('the allowance on: the hulls from closed_hulls, never Fleet (a loan ended since the close moves nothing)', async () => {
        h.db = seed([settingsRow({ debriefLockDays: 14, hullAllowancePercent: 10 })]);
        const read = await readSplitBasis(ORG, opSrc(), [1, 2]);
        expect(read).toEqual({ state: 'live', basis: { v: 1, mode: 'equal', percent: 10, per_hull: 0, weights: [], hulls: [{ user_id: 1, count: 1 }, { user_id: 2, count: 1 }] } });
        expect(tablesRead()).toEqual(['settings']);
    });

    it('By role weight reads the seats, the log and the holds, and weighs each member from the org\'s list', async () => {
        h.db = seed([settingsRow({ seatRoles: [{ label: 'gunner', tenths: 20 }, { label: 'Pilot', tenths: 15 }] })]);
        const read = await readSplitBasis(ORG, opSrc({ payoutMode: 'role' }), [1, 2, 3]);
        expect(read.state).toBe('live');
        expect(read.state === 'live' && read.basis.weights).toEqual([
            { user_id: 1, tenths: 20, role: 'gunner' }, { user_id: 2, tenths: 10, role: null }, { user_id: 3, tenths: 10, role: null },
        ]);
        expect(tablesRead()).toEqual(['operation_seat_events', 'operation_ship_slots', 'operation_slot_assignments', 'settings']);
    });

    it('Custom reads nothing and takes no allowance', async () => {
        h.db = seed([settingsRow({ hullAllowancePercent: 20 })]);
        expect(await readSplitBasis(ORG, opSrc({ payoutMode: 'custom' }), [1, 2])).toEqual({ state: 'live', basis: { v: 1, mode: 'custom', percent: 0, per_hull: 0, weights: [], hulls: [] } });
        expect(h.db.calls).toEqual([]);
    });

    it('a failed or out-of-shape read is unread: never a dropped role, never an allowance of 0', async () => {
        h.db = seed([settingsRow({ hullAllowancePercent: 10 })]);
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        expect(await readSplitBasis(ORG, opSrc(), [1, 2])).toEqual({ state: 'unread' });
        expect(await readSplitSettings(ORG)).toBeNull();

        h.db = seed([settingsRow({ seatRoles: [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 99 }] })]);
        expect(await readSplitBasis(ORG, opSrc({ payoutMode: 'role' }), [1, 2])).toEqual({ state: 'unread' });
        h.db = seed([settingsRow({ hullAllowancePercent: 25 })]);
        expect(await readSplitBasis(ORG, opSrc(), [1, 2])).toEqual({ state: 'unread' });
        h.db = seed([settingsRow('not an object')]);
        expect(await readSplitBasis(ORG, opSrc(), [1, 2])).toEqual({ state: 'unread' });

        h.db = seed(null);
        expect(await readSplitBasis(ORG, opSrc({ closedHulls: [{ ship_id: 'x' }] }), [1, 2])).toEqual({ state: 'unread' });
        h.db.fail = (c) => (c.table === 'operation_seat_events' ? { code: '57014', message: 'timeout' } : null);
        expect(await readSplitBasis(ORG, opSrc({ payoutMode: 'role' }), [1, 2])).toEqual({ state: 'unread' });
        expect(await readSplitBasis(ORG, opSrc({ payoutMode: 'role' }), [1, 2], null)).toEqual({ state: 'unread' });
    });

    it('fails closed on a missing org', async () => {
        await expect(readSplitBasis(undefined as unknown as string, opSrc(), [])).rejects.toThrow(/organizationId is required/);
        await expect(readSplitSettings('')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the split fixed at the debrief lock', () => {
    const H = 60 * M;
    const LOCK = Date.parse(END);
    const PILOT = [{ label: 'Gunner', tenths: 15 }];
    const change = (hullAllowancePercent: number, untilMs: number, seatRoles: unknown = []) => ({ seatRoles, hullAllowancePercent, until: iso(untilMs) });
    // 5% stood until an hour before the lock, then 10% with Gunner ×1.5 until an hour after it; 20% now.
    const history = { since: null, changes: [change(10, LOCK + H, PILOT), change(5, LOCK - H)] };

    it('past the lock an operation reads the settings that stood at its lock; before it, and on a live one, the settings now', async () => {
        h.db = seed([settingsRow({ hullAllowancePercent: 20, splitHistory: history })]);
        expect(await readSplitBasis(ORG, opSrc(), [1, 2])).toMatchObject({ state: 'live', basis: { percent: 10 } });
        expect(await readSplitBasis(ORG, opSrc({ payoutMode: 'role' }), [1, 2, 3])).toMatchObject({ state: 'live', basis: { percent: 10, weights: [{ user_id: 1, tenths: 15 }, { user_id: 2, tenths: 10 }, { user_id: 3, tenths: 10 }] } });
        expect(await readSplitBasis(ORG, opSrc({ debriefLocksAt: iso(Date.now() + 24 * H) }), [1, 2])).toMatchObject({ state: 'live', basis: { percent: 20 } });
        expect(await readSplitBasis(ORG, opSrc({ status: 'Active', debriefLocksAt: null }), [1, 2])).toMatchObject({ state: 'live', basis: { percent: 20 } });
    });

    it('the history at a lock: a save at the very instant reads as before it, a lock after every change reads now, none stored is now', () => {
        const row = { value: { hullAllowancePercent: 20, splitHistory: history } };
        expect(splitSettingsAtLock(row, LOCK - H)).toEqual({ seatRoles: [], percent: 5 });
        expect(splitSettingsAtLock(row, LOCK - 2 * H)).toEqual({ seatRoles: [], percent: 5 });
        expect(splitSettingsAtLock(row, LOCK)).toEqual({ seatRoles: PILOT, percent: 10 });
        expect(splitSettingsAtLock(row, LOCK + 2 * H)).toEqual({ seatRoles: [], percent: 20 });
        expect(splitSettingsAtLock(row, null)).toEqual({ seatRoles: [], percent: 5 });
        expect(splitSettingsAtLock({ value: { hullAllowancePercent: 20 } }, LOCK)).toEqual({ seatRoles: [], percent: 20 });
        expect(splitSettingsAtLock(null, LOCK)).toEqual({ seatRoles: [], percent: 0 });
        // What stood at the lock is read even when the settings now are out of shape.
        expect(splitSettingsAtLock({ value: { hullAllowancePercent: 99, splitHistory: history } }, LOCK)).toEqual({ seatRoles: PILOT, percent: 10 });
    });

    it('a history out of shape, or cut after the lock, is unread: never a guess', async () => {
        for (const bad of ['x', [], { changes: 'x' }, { since: 'not a time', changes: [] }, { changes: [change(25, LOCK)] }, { changes: [{ seatRoles: [], hullAllowancePercent: 5 }] }]) {
            expect(splitSettingsAtLock({ value: { hullAllowancePercent: 20, splitHistory: bad } }, LOCK), JSON.stringify(bad)).toBeNull();
        }
        const cut = { value: { hullAllowancePercent: 20, splitHistory: { since: iso(LOCK + 1), changes: [change(5, LOCK + H)] } } };
        expect(splitSettingsAtLock(cut, LOCK)).toBeNull();
        expect(splitSettingsAtLock(cut, null)).toBeNull();
        // A lock at the very instant the history starts reads what stood before it, which the history no longer says.
        expect(splitSettingsAtLock(cut, LOCK + 1)).toBeNull();
        expect(splitSettingsAtLock(cut, LOCK + 2)).toEqual({ seatRoles: [], percent: 5 });
        h.db = seed([settingsRow({ hullAllowancePercent: 20, splitHistory: 'x' })]);
        expect(await readSplitBasis(ORG, opSrc(), [1, 2])).toEqual({ state: 'unread' });
    });

    it('a save appends what a change replaces, nothing when the split stays, and past SPLIT_HISTORY_MAX drops only what no lock reads', () => {
        const at = iso(LOCK);
        const was = { seatRoles: PILOT, percent: 10 };
        expect(splitHistoryAfterSave(undefined, was, { seatRoles: PILOT, percent: 20 }, at)).toEqual({ since: null, changes: [{ seatRoles: PILOT, hullAllowancePercent: 10, until: at }] });
        expect(splitHistoryAfterSave(undefined, was, { seatRoles: [{ label: 'gunner', tenths: 15 }], percent: 10 }, at)).toMatchObject({ changes: [{ until: at }] });
        expect(splitHistoryAfterSave(undefined, was, { seatRoles: PILOT, percent: 10 }, at)).toBeUndefined();
        expect(splitHistoryAfterSave(history, was, { seatRoles: PILOT, percent: 10 }, at)).toEqual({ since: null, changes: [change(5, LOCK - H), change(10, LOCK + H, PILOT)] });
        expect(splitHistoryAfterSave(undefined, null, { seatRoles: [], percent: 5 }, at)).toBeUndefined();
        expect(splitHistoryAfterSave('x', was, { seatRoles: PILOT, percent: 20 }, at)).toEqual({ since: at, changes: [{ seatRoles: PILOT, hullAllowancePercent: 10, until: at }] });
        // A cut never makes a locked payout's split unread. With no locks given nothing goes.
        const full = { since: null, changes: Array.from({ length: SPLIT_HISTORY_MAX }, (_, i) => change(i % 20, LOCK + i * H)) };
        const now = { seatRoles: PILOT, percent: 20 };
        const after = iso(LOCK + 100 * H);
        type Hist = { since: string | null; changes: unknown[] };
        const whole = splitHistoryAfterSave(full, was, now, after) as Hist;
        expect(whole.changes).toHaveLength(SPLIT_HISTORY_MAX + 1);
        expect(splitHistoryOverCap(whole)).toBe(true);
        expect(splitHistoryOverCap(full)).toBe(false);
        // With them, the oldest change no lock reads goes; since stays null (the history still says what stood at every lock).
        const read = (hist: unknown, lock: number | null) => splitSettingsAtLock({ value: { hullAllowancePercent: 20, splitHistory: hist } }, lock);
        for (const locks of [[LOCK - H, null], [LOCK + H / 2], [LOCK + 30 * H, LOCK + 200 * H]]) {
            const cut = splitHistoryAfterSave(full, was, now, after, locks) as Hist;
            expect(cut.changes, JSON.stringify(locks)).toHaveLength(SPLIT_HISTORY_MAX);
            expect(cut.since).toBeNull();
            for (const lock of locks) expect(read(cut, lock), String(lock)).toEqual(read(whole, lock));
        }
        expect((splitHistoryAfterSave(full, was, now, after, [LOCK + H / 2]) as Hist).changes[0]).toEqual(change(1, LOCK + H));
        expect((splitHistoryAfterSave(full, was, now, after, []) as Hist).changes[0]).toEqual(change(1, LOCK + H));
        // Every change read by a lock: none goes, however long the history.
        const all = [...full.changes.map((_, i) => LOCK + i * H), LOCK + 100 * H];
        expect((splitHistoryAfterSave(full, was, now, after, all) as Hist).changes).toHaveLength(SPLIT_HISTORY_MAX + 1);
    });
});
