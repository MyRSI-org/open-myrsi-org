import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Away and leave: the member's own spell, on the record
// =============================================================================
// The REAL writers (lib/db/absences.ts), the REAL recordChange and notify() over the row-store fake, which holds 027's
// member_absences rules (the org-pair key, one open spell per member, the span and created_by CHECKs) and 012's
// history CHECKs as 027 widened them. The rules:
//   - a member declares their OWN spell; it writes an `away` history line (source `self`) naming the LAST day only, and
//     tells nobody (it is their own act);
//   - over an open spell, set_away REPLACES it in place (one row, the day-before claim reset); the same dates write
//     nothing; a spell past its last day never blocks a new one (it is closed, ended_by NULL);
//   - dates are refused in words, never adjusted; a Client, a departed member or another org's member writes nothing;
//   - end_away ends it today (ended_by the member), once; with nothing open it is a no-op;
//   - others read the last day of the spell RUNNING today and nothing more; the member alone reads their own spell,
//     a future one included; the roster strip and the chip carry awayUntil and never a start.
import type { Row, Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store, notifyCalls: 0 }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
vi.mock('../lib/db/notifications.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/notifications.js')>();
    return { ...real, notify: vi.fn(async (input: Parameters<typeof real.notify>[0]) => { h.notifyCalls++; return real.notify(input); }) };
});

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import { SecurityDenial } from '../lib/errors';
import { setAway, endAway, readAwayUntil, readOwnAway, awayUntilOf, isAway } from '../lib/db/absences';
import { stripSensitiveUserFields } from '../lib/db/userFilters';
import { toChipData } from '../lib/memberChip';
import {
    AWAY_DATES_PROBLEM, AWAY_ORDER_PROBLEM, AWAY_TOO_LONG_PROBLEM, AWAY_PAST_PROBLEM, AWAY_START_PAST_PROBLEM, AWAY_START_FAR_PROBLEM,
} from '../lib/memberProfile';
import type { User } from '../types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-10-16T12:00:00.000Z');
const ME = 21;
const PEER = 22;
const CLIENT = 23;
const DEPARTED = 24;
const FOREIGN = 91;

const member = (id: number, extra: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: null, name: `Member ${id}`, timezone: null, ...extra });

beforeEach(() => {
    cache.clear();
    h.notifyCalls = 0;
    h.store.reset({
        roles: [...systemRoles(ORG, 1), ...systemRoles(OTHER, 11)],
        users: [
            member(ME), member(PEER), member(CLIENT, { role_id: 1 }), member(DEPARTED, { deleted_at: '2026-09-01T00:00:00.000Z' }),
            { id: FOREIGN, organization_id: OTHER, role_id: 12, deleted_at: null, name: 'Elsewhere' },
        ],
        member_absences: [],
        member_record_events: [],
        notifications: [],
    });
});

const spells = () => h.store.rows.member_absences ?? [];
const lines = () => h.store.rows.member_record_events ?? [];

describe('set_away: the member declares their own spell, on the record', () => {
    it('writes the spell as theirs and an away line naming the last day only; nobody is told', async () => {
        const own = await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        expect(own).toEqual({ startsOn: '2026-10-16', endsOn: '2026-11-03' });
        expect(spells()).toEqual([expect.objectContaining({ organization_id: ORG, user_id: ME, created_by: ME, starts_on: '2026-10-16', ends_on: '2026-11-03' })]);
        expect(lines()).toEqual([expect.objectContaining({ user_id: ME, kind: 'away', source: 'self', actor_user_id: ME, from_label: null, to_label: '2026-11-03' })]);
        expect(JSON.stringify(lines())).not.toContain('2026-10-16');
        expect(h.notifyCalls).toBe(0);
        expect(h.store.rows.notifications).toEqual([]);
        // The roster carries awayUntil: every reader's copy refetches, by id only.
        await vi.waitFor(() => expect(h.store.broadcasts.map((b) => [b.event, b.payload])).toContainEqual(['user_update', { userId: ME }]));
    });

    it('over an open spell it REPLACES it in place: one row, the new days, the day-before claim reset', async () => {
        await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        spells()[0].notified_at = '2026-11-02T00:15:00.000Z';
        await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-20' }, NOW);
        expect(spells()).toHaveLength(1);
        expect(spells()[0]).toMatchObject({ ends_on: '2026-11-20', notified_at: null });
        expect(lines().map((l) => [l.from_label, l.to_label])).toEqual([[null, '2026-11-03'], ['2026-11-03', '2026-11-20']]);
    });

    it('the same days again write nothing and add no line', async () => {
        await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        const absenceWrites = () => h.store.calls.filter((c) => c.verb !== 'select' && c.table === 'member_absences').length;
        const before = absenceWrites();
        await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        expect(absenceWrites()).toBe(before);
        expect(lines()).toHaveLength(1);
    });

    it('a spell past its last day never blocks a new one: it is closed (ended_by NULL) and the new one stands', async () => {
        h.store.rows.member_absences.push({ id: 'old-1', organization_id: ORG, user_id: ME, starts_on: '2026-09-01', ends_on: '2026-09-10', created_by: ME, ended_at: null, ended_by: null, notified_at: null });
        await setAway(ORG, ME, { startsOn: '2026-10-20', endsOn: '2026-10-25' }, NOW);
        const old = spells().find((r) => r.id === 'old-1');
        expect(old).toMatchObject({ ended_by: null });
        expect(old?.ended_at).toEqual(expect.any(String));
        expect(spells().filter((r) => (r.ended_at ?? null) === null)).toEqual([expect.objectContaining({ starts_on: '2026-10-20', ends_on: '2026-10-25' })]);
        expect(lines().map((l) => [l.from_label, l.to_label])).toEqual([[null, '2026-10-25']]);
    });

    const REFUSED: ReadonlyArray<readonly [string, unknown, unknown, string]> = [
        ['the last day before the first', '2026-10-20', '2026-10-19', AWAY_ORDER_PROBLEM],
        ['a spell of 366 days', '2026-10-16', '2027-10-16', AWAY_TOO_LONG_PROBLEM],
        ['a last day already passed', '2026-10-01', '2026-10-15', AWAY_PAST_PROBLEM],
        ['a start two days back', '2026-10-14', '2026-10-20', AWAY_START_PAST_PROBLEM],
        ['a start more than a year ahead', '2027-10-17', '2027-10-20', AWAY_START_FAR_PROBLEM],
        ['a day that is not a date', '2026-02-30', '2026-03-02', AWAY_DATES_PROBLEM],
        ['a timestamp, not a day', '2026-10-16T00:00:00Z', '2026-10-20', AWAY_DATES_PROBLEM],
        ['no days at all', undefined, undefined, AWAY_DATES_PROBLEM],
    ];
    for (const [what, startsOn, endsOn, words] of REFUSED) {
        it(`refuses ${what} in words, and writes nothing`, async () => {
            await expect(setAway(ORG, ME, { startsOn, endsOn }, NOW)).rejects.toThrow(words);
            expect(spells()).toEqual([]);
            expect(lines()).toEqual([]);
        });
    }

    it('a running spell is extended keeping its stored first day, however far back; another past first day is still refused', async () => {
        await setAway(ORG, ME, { startsOn: '2026-10-06', endsOn: '2026-10-20' }, new Date('2026-10-06T09:00:00Z'));
        await expect(setAway(ORG, ME, { startsOn: '2026-10-06', endsOn: '2026-10-30' }, NOW)).resolves.toEqual({ startsOn: '2026-10-06', endsOn: '2026-10-30' });
        expect(spells()).toHaveLength(1);
        expect(spells()[0]).toMatchObject({ starts_on: '2026-10-06', ends_on: '2026-10-30' });
        await expect(setAway(ORG, ME, { startsOn: '2026-10-05', endsOn: '2026-10-30' }, NOW)).rejects.toThrow(AWAY_START_PAST_PROBLEM);
        await expect(setAway(ORG, PEER, { startsOn: '2026-10-06', endsOn: '2026-10-30' }, NOW)).rejects.toThrow(AWAY_START_PAST_PROBLEM);
        expect(spells()).toHaveLength(1);
        expect(spells()[0]).toMatchObject({ starts_on: '2026-10-06', ends_on: '2026-10-30' });
    });

    it('a start one day back is accepted (a member west of UTC whose evening is already tomorrow there)', async () => {
        await expect(setAway(ORG, ME, { startsOn: '2026-10-15', endsOn: '2026-10-20' }, NOW)).resolves.toEqual({ startsOn: '2026-10-15', endsOn: '2026-10-20' });
    });

    for (const [who, id] of [['a Client', CLIENT], ['a departed member', DEPARTED], ["another org's member", FOREIGN]] as const) {
        it(`${who} writes nothing (a SecurityDenial)`, async () => {
            await expect(setAway(ORG, id, { startsOn: '2026-10-16', endsOn: '2026-10-20' }, NOW)).rejects.toBeInstanceOf(SecurityDenial);
            expect(spells()).toEqual([]);
            expect(lines()).toEqual([]);
        });
    }
});

describe('end_away: back early, once', () => {
    it('ends the open spell today, by the member, with a line from its last day to none', async () => {
        await setAway(ORG, ME, { startsOn: '2026-10-10', endsOn: '2026-11-03' }, new Date('2026-10-10T09:00:00Z'));
        await expect(endAway(ORG, ME, NOW)).resolves.toBeNull();
        expect(spells()[0]).toMatchObject({ ended_by: ME, ended_at: NOW.toISOString() });
        expect(lines().map((l) => [l.kind, l.source, l.from_label, l.to_label])).toEqual([['away', 'self', null, '2026-11-03'], ['away', 'self', '2026-11-03', null]]);
        expect(await isAway(ORG, ME, NOW)).toBe(false);
    });

    it('a spell removed before its first day is recorded as withdrawn (no day), never as back from away', async () => {
        await setAway(ORG, ME, { startsOn: '2026-11-01', endsOn: '2026-11-10' }, NOW);
        await expect(endAway(ORG, ME, NOW)).resolves.toBeNull();
        expect(spells()[0]).toMatchObject({ ended_by: ME, ended_at: NOW.toISOString() });
        expect(lines().map((l) => [l.kind, l.source, l.from_label, l.to_label])).toEqual([['away', 'self', null, '2026-11-10'], ['away', 'self', null, null]]);
        expect(h.notifyCalls).toBe(0);
    });

    it('a second end, or an end with nothing open, writes nothing', async () => {
        await setAway(ORG, ME, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        await endAway(ORG, ME, NOW);
        await endAway(ORG, ME, NOW);
        await endAway(ORG, PEER, NOW);
        expect(lines()).toHaveLength(2);
        expect(spells()).toHaveLength(1);
    });

    it('nobody ends another member\'s spell: the writer has no target, and a Client is refused', async () => {
        await setAway(ORG, PEER, { startsOn: '2026-10-16', endsOn: '2026-11-03' }, NOW);
        await endAway(ORG, ME, NOW);
        expect(spells()[0]).toMatchObject({ user_id: PEER });
        expect(spells()[0].ended_at ?? null).toBeNull();
        await expect(endAway(ORG, CLIENT, NOW)).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('who reads what (the last day, to anyone who sees the row; the spell, to the member)', () => {
    beforeEach(() => {
        h.store.rows.member_absences.push(
            { id: 'a', organization_id: ORG, user_id: ME, starts_on: '2026-10-10', ends_on: '2026-11-03', created_by: ME, ended_at: null },
            { id: 'b', organization_id: ORG, user_id: PEER, starts_on: '2026-10-20', ends_on: '2026-10-25', created_by: PEER, ended_at: null },
            { id: 'c', organization_id: ORG, user_id: CLIENT, starts_on: '2026-10-01', ends_on: '2026-10-30', created_by: CLIENT, ended_at: '2026-10-05T00:00:00Z' },
            { id: 'd', organization_id: OTHER, user_id: FOREIGN, starts_on: '2026-10-01', ends_on: '2026-10-30', created_by: FOREIGN, ended_at: null },
        );
    });

    it('the roster read: only spells running today, in this org, by member', async () => {
        expect([...(await readAwayUntil(ORG, NOW)).entries()]).toEqual([[ME, '2026-11-03']]);
        expect(await awayUntilOf(ORG, PEER, NOW)).toBeNull(); // ahead, not yet away
        expect(await awayUntilOf(ORG, ME, NOW)).toBe('2026-11-03');
        expect(await isAway(ORG, ME, NOW)).toBe(true);
        expect(await isAway(ORG, PEER, NOW)).toBe(false);
    });

    it('the member reads their own spell, a future one included', async () => {
        expect(await readOwnAway(ORG, PEER, NOW)).toEqual({ startsOn: '2026-10-20', endsOn: '2026-10-25' });
    });

    it('the roster strip and the chip carry awayUntil to another member, and no start', () => {
        const row = { id: ME, name: 'Member 21', organizationId: ORG, awayUntil: '2026-11-03', awayStartsOn: '2026-10-10' } as unknown as User;
        const seen = stripSensitiveUserFields(row, { id: PEER, role: 'Member', permissions: ['user:view:roster'] } as never);
        expect(seen.awayUntil).toBe('2026-11-03');
        expect(JSON.stringify(seen)).not.toContain('2026-10-10');
        expect(toChipData(seen).awayUntil).toBe('2026-11-03');
        expect(toChipData({ id: ME, name: 'x', awayUntil: 'soon' }).awayUntil).toBeUndefined();
    });
});
