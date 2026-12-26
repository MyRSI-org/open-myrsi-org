// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The notification_settings read is honest. A part that cannot be read is ABSENT from the answer, never a default in its
// place (a member must never see "on" for a choice we could not read). And the quiet-hours write says what it did with the
// zone: with no stored zone it stores the browser's, if it is a real zone, through updateUserPreferences, and says so; a
// stored zone is never replaced. The REAL lib/db/notificationPrefs.ts over a row store.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    zoneWrites: [] as Array<{ userId: number; timezone: unknown }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { ...actual, supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) } };
});
vi.mock('../lib/db/users', () => ({
    updateUserPreferences: vi.fn(async (userId: number, p: { timezone?: unknown }) => {
        h.zoneWrites.push({ userId, timezone: p.timezone });
        const row = h.db.rows('users').find((u) => u.id === userId);
        if (row) row.timezone = p.timezone;
    }),
}));

const { readOwnSettings, setQuietHours, setOwnPrefs } = await import('../lib/db/notificationPrefs');

const ORG = 'org-honest';
const ME = 5;
const fail = (table: string, verb: 'select' | 'upsert' = 'select') => h.db.failNext.push({ table, verb, error: { code: '57014', message: 'canceled' } });
const seedMe = (timezone: string | null) => h.db.rows('users').push({ id: ME, organization_id: ORG, timezone });
const seedPrefs = (more: Record<string, unknown>) => h.db.rows('notification_preferences').push({
    organization_id: ORG, user_id: ME, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: null,
    discord_work: null, discord_about_me: null, discord_ops_duty: null, discord_org_business: null, discord_trade: null, quiet_start: null, quiet_end: null, ...more,
});
const me = { id: ME, permissions: [] as string[] };

beforeEach(() => {
    h.db.reset();
    h.zoneWrites = [];
});

describe('readOwnSettings: a part that cannot be read is absent', () => {
    it('everything read, nothing stored: every kind at its drawn default (Org business and Trade off), marked default; no window; no zone', async () => {
        seedMe(null);
        const s = await readOwnSettings(ORG, me);
        expect(s.kinds).toHaveLength(5);
        const on = { work: true, about_me: true, ops_duty: true, org_business: false, trade: false } as const;
        for (const k of s.kinds!) expect(k).toMatchObject({ push: on[k.category], pushIsDefault: true, discord: false, discordIsDefault: true });
        expect(s.quietHours).toBeNull();
        expect(s.timezone).toBeNull();
        expect(s.receivesEmergency).toBe(false);
    });

    it('stored choices read back as stored, not default', async () => {
        seedMe('Europe/London');
        seedPrefs({ push_trade: false, discord_work: true, quiet_start: 1320, quiet_end: 420 });
        const s = await readOwnSettings(ORG, me);
        expect(s.kinds!.find((k) => k.category === 'trade')).toMatchObject({ push: false, pushIsDefault: false });
        expect(s.kinds!.find((k) => k.category === 'work')).toMatchObject({ discord: true, discordIsDefault: false, pushIsDefault: true });
        expect(s.quietHours).toEqual({ start: 1320, end: 420 });
        expect(s.timezone).toBe('Europe/London');
    });

    it('the preferences read fails: no kinds and no window in the answer (never the defaults); the zone still there', async () => {
        seedMe('Europe/London');
        seedPrefs({ push_trade: false });
        fail('notification_preferences');
        const s = await readOwnSettings(ORG, me);
        expect('kinds' in s).toBe(false);
        expect('quietHours' in s).toBe(false);
        expect(s.timezone).toBe('Europe/London');
        expect(s.receivesEmergency).toBe(false);
    });

    it('the zone read fails, or finds no member row: no zone in the answer (never "none stored"); the kinds still there', async () => {
        seedMe('Europe/London');
        fail('users');
        const failed = await readOwnSettings(ORG, me);
        expect('timezone' in failed).toBe(false);
        expect(failed.kinds).toHaveLength(5);
        const missing = await readOwnSettings(ORG, { id: 999, permissions: [] });
        expect('timezone' in missing).toBe(false);
    });

    it('a reader that rejects outright is a failed read too', async () => {
        seedMe('Europe/London');
        const client = h.db.client as unknown as { from: (t: string) => unknown };
        const real = client.from;
        client.from = (t: string) => {
            if (t !== 'notification_preferences') return real.call(client, t);
            const chain = { select: () => chain, eq: () => chain, maybeSingle: () => Promise.reject(new Error('socket hang up')) };
            return chain;
        };
        try {
            const s = await readOwnSettings(ORG, me);
            expect('kinds' in s).toBe(false);
            expect(s.timezone).toBe('Europe/London');
        } finally {
            client.from = real;
        }
    });

    it('fails closed without an org', async () => {
        await expect(readOwnSettings(undefined as unknown as string, me)).rejects.toThrow(/organizationId is required/);
    });
});

describe('discordAvailable and discordFailedAt, honest and self only', () => {
    const bot = (value: Record<string, unknown>, org = ORG) => h.db.rows('settings').push({ organization_id: org, key: 'discordConfig', value });

    it('the org has a bot: available; none stored, or no settings row: false (a read that worked); never the token', async () => {
        seedMe(null);
        bot({ botToken: 'enc:SECRET-TOKEN', guildId: '123456789012345678' });
        const on = await readOwnSettings(ORG, me);
        expect(on.discordAvailable).toBe(true);
        expect(JSON.stringify(on)).not.toContain('SECRET-TOKEN');
        h.db.rows('settings').splice(0);
        bot({ guildId: '123456789012345678' });
        expect((await readOwnSettings(ORG, me)).discordAvailable).toBe(false);
        h.db.rows('settings').splice(0);
        expect((await readOwnSettings(ORG, me)).discordAvailable).toBe(false);
    });

    it("another org's bot is not this org's", async () => {
        seedMe(null);
        bot({ botToken: 'enc:x' }, 'org-elsewhere');
        expect((await readOwnSettings(ORG, me)).discordAvailable).toBe(false);
    });

    it('the settings read fails: discordAvailable ABSENT (never a guess); the rest still there', async () => {
        seedMe('Europe/London');
        bot({ botToken: 'enc:x' });
        fail('settings');
        const s = await readOwnSettings(ORG, me);
        expect('discordAvailable' in s).toBe(false);
        expect(s.kinds).toHaveLength(5);
        expect(s.timezone).toBe('Europe/London');
    });

    it('discordFailedAt: the member\'s own last refusal, null when none; the cached channel never in the answer', async () => {
        seedMe(null);
        seedPrefs({ discord_work: true, discord_failed_at: '2026-10-30T09:00:00.000Z', discord_dm_channel_id: '900000000000000077' });
        h.db.rows('notification_preferences').push({ organization_id: ORG, user_id: 6, discord_failed_at: '2026-10-29T08:00:00.000Z', discord_dm_channel_id: '900000000000000066' });
        const s = await readOwnSettings(ORG, me);
        expect(s.discordFailedAt).toBe('2026-10-30T09:00:00.000Z');
        expect(JSON.stringify(s)).not.toContain('900000000000000077');
        expect(JSON.stringify(s)).not.toContain('900000000000000066');
        const other = await readOwnSettings(ORG, { id: 8, permissions: [] });
        expect(other.discordFailedAt).toBeNull();
    });

    it('the preferences read fails: discordFailedAt ABSENT with the kinds, never "none"', async () => {
        seedMe(null);
        seedPrefs({ discord_failed_at: '2026-10-30T09:00:00.000Z' });
        fail('notification_preferences');
        const s = await readOwnSettings(ORG, me);
        expect('discordFailedAt' in s).toBe(false);
        expect('kinds' in s).toBe(false);
    });
});

describe('setQuietHours and the zone', () => {
    it('no stored zone: the browser\'s zone is stored through updateUserPreferences, and the answer says so', async () => {
        seedMe(null);
        const out = await setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Australia/Sydney');
        expect(out).toEqual({ quietHours: { start: 1320, end: 420 }, timezone: 'Australia/Sydney', timezoneSaved: true });
        expect(h.zoneWrites).toEqual([{ userId: ME, timezone: 'Australia/Sydney' }]);
    });

    it('a stored zone is never replaced by the browser\'s', async () => {
        seedMe('Europe/London');
        const out = await setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Australia/Sydney');
        expect(out).toMatchObject({ timezone: 'Europe/London', timezoneSaved: false });
        expect(h.zoneWrites).toEqual([]);
    });

    it('a browser zone that is not a zone is not stored: the window runs on UTC, and the answer says no zone', async () => {
        seedMe(null);
        const out = await setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Mars/Olympus_Mons');
        expect(out).toMatchObject({ timezone: null, timezoneSaved: false });
        expect(h.zoneWrites).toEqual([]);
    });

    it('the zone read fails: refused in words, nothing written', async () => {
        seedMe(null);
        fail('users');
        await expect(setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Australia/Sydney')).rejects.toThrow('Your quiet hours could not be saved. Try again.');
        expect(h.db.rows('notification_preferences')).toEqual([]);
        expect(h.zoneWrites).toEqual([]);
    });

    it("The window write fails: refused, and the browser's zone is not stored behind it", async () => {
        seedMe(null);
        fail('notification_preferences', 'upsert');
        await expect(setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Australia/Sydney')).rejects.toThrow('Your quiet hours could not be saved. Try again.');
        expect(h.zoneWrites).toEqual([]);
    });

    it('The zone cannot be stored after the window is: the window stands, on UTC, and the answer says no zone', async () => {
        seedMe(null);
        const { updateUserPreferences } = await import('../lib/db/users');
        vi.mocked(updateUserPreferences).mockRejectedValueOnce(Object.assign(new Error('down'), { code: '57014' }));
        const out = await setQuietHours(ORG, ME, { start: 1320, end: 420 }, 'Australia/Sydney');
        expect(out).toEqual({ quietHours: { start: 1320, end: 420 }, timezone: null, timezoneSaved: false });
        expect(h.db.rows('notification_preferences')[0]).toMatchObject({ quiet_start: 1320, quiet_end: 420 });
    });

    it('turning quiet hours off reads and writes no zone', async () => {
        seedMe(null);
        seedPrefs({ quiet_start: 60, quiet_end: 120 });
        const out = await setQuietHours(ORG, ME, null, 'Australia/Sydney');
        expect(out).toEqual({ quietHours: null, timezone: null, timezoneSaved: false });
        expect(h.db.rows('notification_preferences')[0]).toMatchObject({ quiet_start: null, quiet_end: null });
        expect(h.zoneWrites).toEqual([]);
    });

    it.each([[{ start: 60, end: 60 }], [{ start: -1, end: 60 }], [{ start: 60 }], [{ start: 60.5, end: 120 }], [undefined]])('a window that is not one is refused: %j', async (w) => {
        seedMe(null);
        await expect(setQuietHours(ORG, ME, w, 'Australia/Sydney')).rejects.toThrow('Quiet hours need a start and an end, at different times.');
        expect(h.db.rows('notification_preferences')).toEqual([]);
    });
});

describe('setOwnPrefs says when it could not save', () => {
    it('a failed write is refused in words', async () => {
        fail('notification_preferences', 'upsert');
        await expect(setOwnPrefs(ORG, ME, { push_trade: false })).rejects.toThrow('Your notification settings could not be saved. Try again.');
    });
});
