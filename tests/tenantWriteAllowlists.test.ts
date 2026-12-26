/**
 * Write-side guards for the tenant-controlled blobs and FKs hardened on
 * `harden/tenant-write-allowlists`.
 *
 * These are BEHAVIOURAL, not source-level: each test drives the real db function
 * through a chainable Supabase stub and asserts on the payload that actually
 * reaches the table, plus the filters that were applied on the way. A source-level
 * regex ("the file mentions an allowlist") would still pass if the allowlist were
 * built and then ignored — which is precisely the failure mode being guarded here.
 *
 * The stub models .eq() narrowing ONLY on columns the seeded row actually declares:
 * seed `organization_id` on a fixture and an org-scoped read stops returning it,
 * omit the column and the filter is ignored. That is what lets the no-oracle test
 * below distinguish "foreign-org row" from "no row at all" — with a stub that never
 * narrows, both misses look identical and the test passes with the guard removed.
 * Org-scope assertions still inspect the RECORDED filters, which is the stricter
 * check (it fails even when the seeded fixture would have matched anyway).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const h = vi.hoisted(() => {
    const rows = new Map<string, unknown>();
    const lists = new Map<string, unknown[]>();
    /** Seed a table here to make its single()/maybeSingle() read come back as an error. */
    const readErrors = new Map<string, unknown>();
    /** Every write, with the table and the payload as persisted. */
    const writes: Array<{ table: string; op: 'insert' | 'update' | 'upsert'; payload: any }> = [];
    /** Every filter applied, so "is this query org-scoped?" is directly assertable. */
    const filters: Array<{ table: string; col: string; val: unknown }> = [];

    const makeBuilder = (table: string) => {
        const b: Record<string, unknown> = {};
        /** Filters on THIS query, so single()/maybeSingle() can narrow the fixture. */
        const applied: Array<{ col: string; val: unknown }> = [];
        const chain = () => b;
        for (const m of ['select', 'in', 'neq', 'not', 'is', 'or', 'gt', 'order', 'limit', 'range', 'delete', 'ilike']) b[m] = chain;
        b.eq = (col: string, val: unknown) => { filters.push({ table, col, val }); applied.push({ col, val }); return b; };
        /** A settings write reads back the row it landed. */
        let landed: unknown = null;
        b.insert = (payload: unknown) => { writes.push({ table, op: 'insert', payload }); return b; };
        b.update = (payload: unknown) => { writes.push({ table, op: 'update', payload }); if (table === 'settings') landed = payload; return b; };
        b.upsert = (payload: unknown) => { writes.push({ table, op: 'upsert', payload }); if (table === 'settings') landed = payload; return b; };
        // A seeded row survives only if every filter over a column it DECLARES matches.
        const narrow = () => {
            const row = rows.get(table) as Record<string, unknown> | undefined;
            if (!row) return null;
            for (const f of applied) if (Object.hasOwn(row, f.col) && row[f.col] !== f.val) return null;
            return row;
        };
        const readError = () => readErrors.get(table) ?? null;
        b.maybeSingle = async () => ({ data: readError() ? null : narrow(), error: readError() });
        b.single = async () => ({ data: readError() ? null : narrow(), error: readError() });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: landed !== null ? [landed] : lists.get(table) ?? [], error: null, count: 0 });
        return b;
    };

    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        // The short lease a LiveKit project save takes (lib/db/shortLease.ts) is free here.
        rpc: async (fn: string) => ({ data: fn === 'try_acquire_cron_lock' ? true : null, error: null }),
        channel: () => ({ send: async () => ({}), httpSend: async () => ({}), subscribe: () => ({}) }),
    };

    /** Every structured log line, so a caller-controlled log payload is assertable. */
    const logs: Array<{ level: string; msg: string; meta: Record<string, unknown> }> = [];
    const record = (level: string) => (msg: string, meta?: Record<string, unknown>) => { logs.push({ level, msg, meta: meta || {} }); };
    const logStub: Record<string, unknown> = { debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') };
    logStub.child = () => logStub;

    return { rows, lists, readErrors, writes, filters, logs, supabaseStub, logStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

// Capture structured log lines. Modules take a `.child()` logger at import time, so
// spying on the exported object is not enough — the whole logger is replaced.
vi.mock('../lib/log.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log.js')>();
    return { ...actual, log: h.logStub };
});

// Identity crypto so assertions read plaintext. SECRETS_ENCRYPTION_KEY is not set in
// the test env and encryptSecret is fail-closed; the allowlist is what is under test
// here, not the at-rest encryption.
vi.mock('../lib/crypto.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/crypto.js')>();
    return { ...actual, encryptConfigSecrets: (_k: string, c: unknown) => c, decryptConfigSecrets: (_k: string, c: unknown) => c };
});
// The wiki home save is the Wiki's (refused with it off; on here) and keeps only pages its saver may read (that gate is
// proved over the wiki world, tests/wikiHomeConfigGate.test.ts): here every page id reads, so the blob's allowlist, clamp
// and round trips are what is under test.
vi.mock('../lib/db/common.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db/common')>()), isModuleOn: async () => true }));
vi.mock('../lib/db/wikiLinks.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/wikiLinks')>();
    const ids = (raw: readonly unknown[]) => new Set(raw.filter((x): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)));
    return {
        ...actual,
        readableWikiPageIds: async (_o: string, _v: unknown, raw: readonly unknown[]) => ids(raw),
        wikiHomeForReader: async (_o: string, _v: unknown, c: { featuredPageIds?: unknown }) => (Array.isArray(c.featuredPageIds) ? { ...c, featuredPageIds: [...ids(c.featuredPageIds)] } : c),
    };
});
/** A page id as the home save takes it. */
const pg = (n: number | string) => `9d000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

import { updateBrandingConfig, updateDiscordSettings, updateRadioConfig, updateStarCommsConfig, updateWikiHomeConfig } from '../lib/db/system';
import { updateLogisticsItem } from '../lib/db/ops';
import { applyForJob } from '../lib/db/hr';
import { initiateRsiHandleUpdate } from '../lib/db/users';
import { importWikiPages } from '../lib/db/wiki';
import { SecurityDenial } from '../lib/errors';

beforeEach(() => { h.rows.clear(); h.lists.clear(); h.readErrors.clear(); h.writes.length = 0; h.filters.length = 0; h.logs.length = 0; });

const lastWrite = (table: string) => [...h.writes].reverse().find((w) => w.table === table);

// ---------------------------------------------------------------------------
// discordConfig — the blob getOrgSecret resolves DISCORD_* credentials out of
// ---------------------------------------------------------------------------
describe('updateDiscordSettings: tenant callers cannot write Discord credentials', () => {
    const CREDENTIAL_PAYLOAD = {
        newRequestChannelId: '111111111111111111',
        clientId: 'attacker-app',
        clientSecret: 'attacker-secret',
        botToken: 'attacker-token',
        guildId: 'attacker-guild',
    };

    it('drops every credential key when the caller does not opt in', async () => {
        h.rows.set('settings', { value: { clientId: 'real-app', clientSecret: 'real-secret', botToken: 'real-token', guildId: 'real-guild' } });

        await updateDiscordSettings(CREDENTIAL_PAYLOAD, 'org1');

        const written = lastWrite('settings')?.payload.value;
        // The one legitimate field lands...
        expect(written.newRequestChannelId).toBe('111111111111111111');
        // ...and every credential retains its EXISTING value, not the attacker's.
        expect(written.clientId).toBe('real-app');
        expect(written.clientSecret).toBe('real-secret');
        expect(written.botToken).toBe('real-token');
        expect(written.guildId).toBe('real-guild');
    });

    it('does not let a credential be established where none existed', async () => {
        // The dangerous case is an org with NO Discord credentials yet: a merge with an
        // empty existing blob would silently promote the attacker's values to canonical.
        h.rows.set('settings', { value: {} });

        await updateDiscordSettings(CREDENTIAL_PAYLOAD, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written).not.toHaveProperty('clientSecret');
        expect(written).not.toHaveProperty('botToken');
        expect(written).not.toHaveProperty('clientId');
        expect(written).not.toHaveProperty('guildId');
    });

    it('writes all four channel ids the tenant UI actually sends', async () => {
        h.rows.set('settings', { value: {} });
        await updateDiscordSettings({
            newRequestChannelId: '100000000000000001', intelChannelId: '100000000000000002',
            eamChannelId: '100000000000000003', defaultOperationAnnounceChannelId: '100000000000000004',
        }, 'org1');

        expect(lastWrite('settings')?.payload.value).toEqual({
            newRequestChannelId: '100000000000000001', intelChannelId: '100000000000000002',
            eamChannelId: '100000000000000003', defaultOperationAnnounceChannelId: '100000000000000004',
        });
    });

    it('a partial tenant save still cannot erase the stored credentials', async () => {
        // The original reason the merge exists — keep it working.
        h.rows.set('settings', { value: { botToken: 'real-token', clientSecret: 'real-secret' } });
        await updateDiscordSettings({ intelChannelId: '999999999999999999' }, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.botToken).toBe('real-token');
        expect(written.clientSecret).toBe('real-secret');
        expect(written.intelChannelId).toBe('999999999999999999');
    });

    it('the CAN still write credentials via allowCredentials', async () => {
        h.rows.set('settings', { value: {} });
        await updateDiscordSettings({ clientId: '100000000000000001', clientSecret: 'sec', botToken: 'tok', guildId: '100000000000000002' }, 'org1', { allowCredentials: true });

        const written = lastWrite('settings')?.payload.value;
        expect(written.clientId).toBe('100000000000000001');
        expect(written.clientSecret).toBe('sec');
        expect(written.botToken).toBe('tok');
        expect(written.guildId).toBe('100000000000000002');
    });

    it('is org-scoped on both the read and the write', async () => {
        h.rows.set('settings', { value: {} });
        await updateDiscordSettings({ intelChannelId: '100000000000000001' }, 'org1');

        expect(h.filters).toContainEqual({ table: 'settings', col: 'organization_id', val: 'org1' });
        expect(lastWrite('settings')?.payload.organization_id).toBe('org1');
    });

    it('refuses a CHANGED channel id that is not a Discord snowflake', async () => {
        // These land in `${API}/channels/${id}/messages`. A junk value stored here
        // surfaces later as "the bot doesn't post", with nothing in the logs.
        h.rows.set('settings', { value: {} });
        await expect(updateDiscordSettings({ intelChannelId: 'general' }, 'org1'))
            .rejects.toThrow(/Invalid Discord ID for intelChannelId/);
        expect(h.writes).toHaveLength(0);
    });

    it('Writes the five notice channel ids and refuses a changed one that is not a snowflake', async () => {
        h.rows.set('settings', { value: {} });
        const notices = {
            noticeWorkChannelId: '100000000000000011', noticeAboutMeChannelId: '100000000000000012', noticeOpsDutyChannelId: '100000000000000013',
            noticeOrgBusinessChannelId: '100000000000000014', noticeTradeChannelId: '100000000000000015',
        };
        await updateDiscordSettings(notices, 'org1');
        expect(lastWrite('settings')?.payload.value).toEqual(notices);
        h.writes.length = 0;
        await expect(updateDiscordSettings({ noticeTradeChannelId: '#trade' }, 'org1')).rejects.toThrow(/Invalid Discord ID for noticeTradeChannelId/);
        expect(h.writes).toHaveLength(0);
    });

    it('accepts an empty string as an explicit clear', async () => {
        h.rows.set('settings', { value: { intelChannelId: '100000000000000002' } });
        await updateDiscordSettings({ intelChannelId: '' }, 'org1');
        expect(lastWrite('settings')?.payload.value.intelChannelId).toBeNull();
    });

    it('lets an UNCHANGED legacy value through, so one bad field cannot block every save', async () => {
        // The settings tab posts all four fields on every save. Validating
        // unconditionally would lock an org out of saving ANY Discord setting because
        // one unrelated field holds a pre-validation non-snowflake value.
        h.rows.set('settings', { value: { intelChannelId: 'legacy-junk' } });
        await updateDiscordSettings({
            intelChannelId: 'legacy-junk',
            newRequestChannelId: '100000000000000001',
        }, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.intelChannelId).toBe('legacy-junk');
        expect(written.newRequestChannelId).toBe('100000000000000001');
    });

    it('refuses a missing org rather than writing platform-level config', async () => {
        await expect(updateDiscordSettings({ intelChannelId: '100000000000000001' }, undefined))
            .rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// radioConfig — the SAME allowlist shape, and it had no test at all
// ---------------------------------------------------------------------------
// updateRadioConfig guards url/apiKey/apiSecret exactly as updateDiscordSettings guards
// the Discord credentials, and the guard was written in the same commit. It was never
// covered: deleting the allowlist loop left the whole suite green. Worth keeping in mind
// when reading a mutation report — the harness that "proved" this file's guards anchored
// on a snippet that occurs in BOTH functions, matched twice, and skipped silently.
describe('updateRadioConfig: tenant callers cannot write LiveKit credentials', () => {
    const CREDENTIAL_PAYLOAD = { channelName: 'ops', url: 'wss://attacker', apiKey: 'attacker-key', apiSecret: 'attacker-secret' };

    // A tenant's channelName (the start net) must be one of the org's channels.
    beforeEach(() => { h.rows.set('radio_channels', { id: 'ops', organization_id: 'org1' }); });

    it('drops every credential key when the caller does not opt in', async () => {
        h.rows.set('settings', { value: { url: 'wss://real', apiKey: 'real-key', apiSecret: 'real-secret' } });

        await updateRadioConfig(CREDENTIAL_PAYLOAD, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.channelName).toBe('ops');
        expect(written.url).toBe('wss://real');
        expect(written.apiKey).toBe('real-key');
        expect(written.apiSecret).toBe('real-secret');
    });

    it('does not let a credential be established where none existed', async () => {
        h.rows.set('settings', { value: {} });

        await updateRadioConfig(CREDENTIAL_PAYLOAD, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written).not.toHaveProperty('url');
        expect(written).not.toHaveProperty('apiKey');
        expect(written).not.toHaveProperty('apiSecret');
        expect(written.channelName).toBe('ops');
    });

    it('writes the fields the tenant UI actually sends', async () => {
        h.rows.set('settings', { value: {} });
        h.rows.set('radio_channels', { id: 'alpha', organization_id: 'org1' });
        await updateRadioConfig({ channelName: 'alpha', enabled: true }, 'org1');

        expect(lastWrite('settings')?.payload.value).toEqual({ channelName: 'alpha', enabled: true });
    });

    it('refuses a start net that is not one of the org\'s channels — another org\'s id included — and writes nothing', async () => {
        h.rows.set('settings', { value: { channelName: 'ops' } });
        h.rows.set('radio_channels', { id: 'theirs', organization_id: 'org2' });
        for (const channelName of ['theirs', 'nowhere', 7]) {
            h.writes.length = 0;
            h.filters.length = 0;
            await expect(updateRadioConfig({ channelName, enabled: true }, 'org1')).rejects.toThrow('That net isn\'t one of this org\'s nets.');
            expect(h.writes, String(channelName)).toHaveLength(0);
        }
        expect(h.filters).not.toContainEqual({ table: 'radio_channels', col: 'id', val: 7 });
    });

    it('checks the start net in THIS org, refuses an unusable legacy channel, and lets an empty one clear it', async () => {
        h.rows.set('settings', { value: { channelName: 'ops' } });
        await updateRadioConfig({ channelName: 'ops' }, 'org1');
        expect(h.filters).toContainEqual({ table: 'radio_channels', col: 'organization_id', val: 'org1' });
        expect(h.filters).toContainEqual({ table: 'radio_channels', col: 'id', val: 'ops' });

        h.rows.set('radio_channels', { id: 'unit-1', organization_id: 'org1' });
        h.writes.length = 0;
        await expect(updateRadioConfig({ channelName: 'unit-1' }, 'org1')).rejects.toThrow('That net can\'t be used, so nobody can start on it. Pick another.');
        expect(h.writes).toHaveLength(0);

        await updateRadioConfig({ channelName: '' }, 'org1');
        expect(lastWrite('settings')?.payload.value.channelName).toBe('');
    });

    it('a save without a start net (the voice switch alone) reads no channel', async () => {
        h.rows.set('settings', { value: { channelName: 'ops' } });
        await updateRadioConfig({ enabled: false }, 'org1');
        expect(h.filters.filter((f) => f.table === 'radio_channels')).toEqual([]);
        expect(lastWrite('settings')?.payload.value).toEqual({ channelName: 'ops', enabled: false });
    });

    // The org's default push-to-talk key — a key code the dock can listen for, or nothing.
    it('writes the org\'s push-to-talk key when it is a key code, and clears it on null or an empty string', async () => {
        h.rows.set('settings', { value: { channelName: 'ops', url: 'wss://real.livekit.cloud', apiKey: 'k', apiSecret: 's' } });
        await updateRadioConfig({ pttKey: 'KeyV' }, 'org1');
        expect(lastWrite('settings')?.payload.value).toMatchObject({ channelName: 'ops', pttKey: 'KeyV', apiKey: 'k' });
        h.rows.set('settings', { value: { channelName: 'ops', pttKey: 'KeyV' } });
        for (const cleared of [null, '']) {
            await updateRadioConfig({ pttKey: cleared }, 'org1');
            expect(lastWrite('settings')?.payload.value).toEqual({ channelName: 'ops' });
        }
    });

    it('refuses a push-to-talk key the dock cannot listen for, and writes nothing', async () => {
        h.rows.set('settings', { value: { channelName: 'ops', pttKey: 'ControlRight' } });
        for (const pttKey of ['1', 'K', 'Key V', 'x'.repeat(25), '<script>', 7, { code: 'KeyV' }]) {
            h.writes.length = 0;
            await expect(updateRadioConfig({ pttKey }, 'org1')).rejects.toThrow('That key can\'t be used for push-to-talk. Pick another.');
            expect(h.writes, JSON.stringify(pttKey)).toHaveLength(0);
        }
    });

    it('the CAN still write credentials via allowCredentials', async () => {
        h.rows.set('settings', { value: {} });
        await updateRadioConfig({ url: 'wss://real.livekit.cloud', apiKey: 'k', apiSecret: 's' }, 'org1', { allowCredentials: true });

        const written = lastWrite('settings')?.payload.value;
        // Stored EXACTLY as supplied: scheme intact, no trailing slash added. The
        // browser's livekit-client receives this string and expects wss://.
        expect(written.url).toBe('wss://real.livekit.cloud');
        expect(written.apiKey).toBe('k');
        expect(written.apiSecret).toBe('s');
    });

    it('REFUSES a LiveKit URL that is not a public host, even from the', async () => {
        // This branch stored the client blob verbatim, and the value is dialed
        // server-side.
        for (const url of [
            'wss://localhost', 'wss://127.0.0.1', 'wss://169.254.169.254', 'wss://10.0.0.5',
            'wss://internal', 'wss://box.local', 'http://evil.example.com', 'ws://evil.example.com',
            'https://user:pass@evil.example.com', 'not a url',
        ]) {
            h.writes.length = 0;
            await expect(
                updateRadioConfig({ url, apiKey: 'k', apiSecret: 's' }, 'org1', { allowCredentials: true }),
                `${url} must be refused`,
            ).rejects.toThrow();
            expect(h.writes, `${url} must not be persisted`).toHaveLength(0);
        }
    });

    it('a partial save that omits url still works — the merge keeps the stored one', async () => {
        // Validating an absent field would lock an org out of saving channelName.
        h.rows.set('settings', { value: { url: 'wss://real.livekit.cloud' } });
        await updateRadioConfig({ channelName: 'alpha' }, 'org1', { allowCredentials: true });
        expect(lastWrite('settings')?.payload.value.channelName).toBe('alpha');
    });

    it('refuses a missing org rather than writing platform-level config', async () => {
        await expect(updateRadioConfig({ channelName: 'x' }, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// brandingConfig — the duty mode + quiet threshold
// ---------------------------------------------------------------------------
// updateBrandingConfig spreads the client blob (only url/terms/theme were sanitised). dutyMode rides that blob to EVERY
// member as "does this org run shifts", so a value outside the four modes must never persist — a client could otherwise
// pre-write a mode nothing renders. dutyTimeoutMinutes is the quiet threshold lib/duty.ts clamps on read; the write clamps
// to the same band so the stored value and the rendered one never disagree, and a non-number is dropped rather than stored
// as NaN. The emergency tone's choice rides the same spread blob to every member: only the three choices lib/eamTone.ts
// knows persist; anything else is DROPPED, so a stored key never means something the reader cannot say. The save merges
// onto the stored blob by its revision and never writes the name (Identity's); the sign-in title stands in as the key that
// "still lands".
describe('updateBrandingConfig: eamTone is none, builtin or file, or it is dropped', () => {
    it.each(['none', 'builtin', 'file'] as const)('persists eamTone %s verbatim', async (choice) => {
        await updateBrandingConfig({ loginTitle: 'Acme', eamTone: choice }, 'org1');
        expect(lastWrite('settings')?.payload.value.eamTone).toBe(choice);
    });

    it.each([['loop'], ['BUILTIN'], [''], [1], [null], [true], [{ kind: 'synth' }]])(
        'drops an unknown eamTone (%j) rather than storing it',
        async (choice) => {
            await updateBrandingConfig({ loginTitle: 'Acme', eamTone: choice }, 'org1');
            const written = lastWrite('settings')?.payload.value;
            expect(written).not.toHaveProperty('eamTone');
            expect(written.loginTitle).toBe('Acme');
        },
    );

    it('the file goes through the sound-URL sanitiser beside it: a non-https link is stored empty', async () => {
        await updateBrandingConfig({ loginTitle: 'Acme', eamTone: 'file', eamSoundUrl: 'http://cdn.example.org/a.mp3' }, 'org1');
        const written = lastWrite('settings')?.payload.value;
        expect(written.eamTone).toBe('file');
        expect(written.eamSoundUrl).toBe('');
    });
});

describe('updateBrandingConfig: dutyMode is one of the four modes or it is dropped; the quiet threshold is clamped', () => {
    it.each(['off', 'availability', 'elements', 'watches'] as const)('persists dutyMode %s verbatim', async (mode) => {
        await updateBrandingConfig({ loginTitle: 'Acme', dutyMode: mode }, 'org1');
        expect(lastWrite('settings')?.payload.value.dutyMode).toBe(mode);
    });

    // Mutation proven red: replace `delete safeConfig.dutyMode` with a default of
    // 'availability' — the key then lands, and this pins ABSENT, not defaulted.
    it.each([['crews'], ['ELEMENTS'], ['Watches'], [' watches'], ['Off'], [''], [42], [null], [true], [{ mode: 'off' }]])(
        'drops an unknown dutyMode (%j) rather than storing or defaulting it',
        async (mode) => {
            await updateBrandingConfig({ loginTitle: 'Acme', dutyMode: mode }, 'org1');
            const written = lastWrite('settings')?.payload.value;
            expect(written).not.toHaveProperty('dutyMode');
            // The rest of the save still lands — one bad key does not block the form.
            expect(written.loginTitle).toBe('Acme');
        },
    );

    it('leaves dutyMode absent when the save does not mention it (missing = availability, by omission)', async () => {
        await updateBrandingConfig({ loginTitle: 'Acme' }, 'org1');
        expect(lastWrite('settings')?.payload.value).not.toHaveProperty('dutyMode');
    });

    it.each([[1, 5], [4.9, 5], [5, 5], [30, 30], [30.7, 30], [720, 720], [721, 720], [999999, 720]])(
        'clamps dutyTimeoutMinutes %s → %s',
        async (raw, stored) => {
            await updateBrandingConfig({ loginTitle: 'Acme', dutyTimeoutMinutes: raw }, 'org1');
            expect(lastWrite('settings')?.payload.value.dutyTimeoutMinutes).toBe(stored);
        },
    );

    it.each([['30'], ['abc'], [Number.NaN], [Number.POSITIVE_INFINITY], [null], [true], [{}]])(
        'drops a non-numeric dutyTimeoutMinutes (%j) instead of persisting it',
        async (raw) => {
            await updateBrandingConfig({ loginTitle: 'Acme', dutyTimeoutMinutes: raw }, 'org1');
            expect(lastWrite('settings')?.payload.value).not.toHaveProperty('dutyTimeoutMinutes');
        },
    );

    it('writes the brandingConfig row scoped to the org', async () => {
        await updateBrandingConfig({ loginTitle: 'Acme', dutyMode: 'off' }, 'org1');
        const w = lastWrite('settings');
        expect(w?.op).toBe('upsert');
        expect(w?.payload).toMatchObject({ organization_id: 'org1', key: 'brandingConfig' });
    });

    it('refuses a missing org rather than writing platform-level config', async () => {
        await expect(updateBrandingConfig({ dutyMode: 'off' }, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// wikiHomeConfig — Tiptap fanned to every wiki:view holder
// ---------------------------------------------------------------------------
describe('updateWikiHomeConfig: welcome content is sanitised before it is stored', () => {
    it('strips a disallowed node from the Tiptap document', async () => {
        await updateWikiHomeConfig({
            welcomeContent: {
                type: 'doc',
                content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] },
                    { type: 'evilNode', attrs: { onerror: 'alert(1)' } },
                ],
            },
        } as never, 'org1');

        const stored = JSON.stringify(lastWrite('settings')?.payload.value);
        expect(stored).not.toMatch(/evilNode/);
        expect(stored).not.toMatch(/onerror/);
        expect(stored).toMatch(/hello/);
    });

    it('strips a javascript: link mark', async () => {
        await updateWikiHomeConfig({
            welcomeContent: {
                type: 'doc',
                content: [{
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }],
                }],
            },
        } as never, 'org1');

        expect(JSON.stringify(lastWrite('settings')?.payload.value)).not.toMatch(/javascript:/i);
    });

    it('drops an unknown top-level key instead of persisting it', async () => {
        await updateWikiHomeConfig({ hideRecentlyUpdated: true, isAdmin: true, __proto__: { x: 1 } } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written).not.toHaveProperty('isAdmin');
        expect(written.hideRecentlyUpdated).toBe(true);
    });

    it('bounds the dropped-key warning — the key set is caller-controlled', async () => {
        const flood: Record<string, unknown> = { hideRecentlyUpdated: true };
        for (let i = 0; i < 200; i += 1) flood[`k${i}`.padEnd(500, 'x')] = 1;

        await updateWikiHomeConfig(flood as never, 'org1');

        const warn = h.logs.find((l) => l.msg === 'wikiHomeConfig: dropped unknown fields');
        expect(warn?.meta.droppedCount).toBe(200);
        const sample = warn?.meta.droppedSample as string[];
        expect(sample).toHaveLength(10);
        expect(Math.max(...sample.map((k) => k.length))).toBeLessThanOrEqual(64);
        // The raw array must not ride along beside the bounded sample.
        expect(warn?.meta).not.toHaveProperty('droppedKeys');
    });

    it('does not throw on an unknown key — the editor round-trips the whole blob', async () => {
        // Throwing here would make an org whose stored config has drifted unable to
        // save anything at all. The rebuild is the guard; the throw would be a brick.
        await expect(updateWikiHomeConfig({ legacyField: 'x' } as never, 'org1')).resolves.toBeUndefined();
    });

    it('preserves the three legitimate fields', async () => {
        await updateWikiHomeConfig({ featuredPageIds: [pg(1), pg(2)], hideRecentlyUpdated: false } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.featuredPageIds).toEqual([pg(1), pg(2)]);
        expect(written.hideRecentlyUpdated).toBe(false);
    });

    it('CLAMPS featuredPageIds instead of bricking the save', async () => {
        // Throwing here is the brick the cap was meant to avoid: every client save
        // path round-trips the stored array and the editor never enforced a cap, so
        // an org that already has 25+ featured pages could not save ANY field.
        await updateWikiHomeConfig({
            featuredPageIds: Array.from({ length: 30 }, (_, i) => pg(i)),
            hideRecentlyUpdated: true,
        } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.featuredPageIds).toHaveLength(24);
        expect(written.featuredPageIds[0]).toBe(pg(0));
        expect(written.featuredPageIds[23]).toBe(pg(23));
        // The rest of the save still lands — that is the whole point.
        expect(written.hideRecentlyUpdated).toBe(true);
    });

    it('Drops a duplicate featured id; a junk one refuses the edit', async () => {
        await updateWikiHomeConfig({ featuredPageIds: [pg(1), pg(1).toUpperCase(), pg(1)] } as never, 'org1');
        expect(lastWrite('settings')?.payload.value.featuredPageIds).toEqual([pg(1)]);
        h.writes.length = 0;
        for (const junk of [{ evil: true }, 'a', '', null]) {
            await expect(updateWikiHomeConfig({ featuredPageIds: [pg(1), junk] } as never, 'org1')).rejects.toBeInstanceOf(SecurityDenial);
        }
        expect(h.writes).toHaveLength(0);
    });

    it('does not brick the save when the STORED welcomeContent is not a Tiptap doc', async () => {
        // The featured-pages save and the hide-panel toggle both round-trip the stored
        // welcomeContent verbatim. sanitizeTiptapJson throws on an object whose
        // type !== 'doc', so without a coercion a legacy org could never save again.
        for (const legacy of [{}, { type: 'paragraph' }, 'a plain string', 42]) {
            h.writes.length = 0;
            await expect(updateWikiHomeConfig({ welcomeContent: legacy, featuredPageIds: [pg(1)] } as never, 'org1')).resolves.toBeUndefined();
            const written = lastWrite('settings')?.payload.value;
            expect(written.welcomeContent).toEqual({ type: 'doc', content: [] });
            expect(written.featuredPageIds).toEqual([pg(1)]);
        }
    });

    it('refuses a missing org', async () => {
        await expect(updateWikiHomeConfig({ hideRecentlyUpdated: true } as never, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// wikiHomeConfig — sanitising a doc nobody edited is a data-loss bug, not a fix
// ---------------------------------------------------------------------------
describe('updateWikiHomeConfig: an untouched round-trip is written back verbatim', () => {
    // All three client save paths POST `{...config, <the one field>}`, so a featured-
    // page change or a checkbox tick hands the whole stored document back to us.
    // Re-sanitising on those saves mutates content nobody touched.
    const seedStored = (value: unknown) => h.rows.set('settings', { key: 'wikiHomeConfig', organization_id: 'org1', value });

    // A /watch URL is a real stored shape: tiptap's Youtube extension persists the URL
    // exactly as pasted, and the sanitiser now REWRITES it to the canonical embed host
    // (normalizeEmbedSrc, lib/embedHosts.ts) so the public render path stops framing a
    // page YouTube refuses to serve. That rewrite is precisely what must NOT happen to
    // a document nobody edited, which is what makes this fixture load-bearing.
    //
    // Normalisation retired that example: an assertion that merely checks the youtu.be
    // string is gone still passes, but now for the opposite reason — the embed survived
    // and was canonicalised rather than dropped. The assertions below name the exact
    // URL they expect so the meaning cannot invert silently again.
    const STORED_WATCH_SRC = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const NORMALISED_SRC = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';
    const STORED_DOC = {
        type: 'doc',
        content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'welcome' }] },
            { type: 'youtube', attrs: { src: STORED_WATCH_SRC } },
        ],
    };

    it('leaves an embed the sanitiser would rewrite alone, when the doc is unchanged', async () => {
        seedStored({ welcomeContent: STORED_DOC, featuredPageIds: [], hideRecentlyUpdated: false });

        // The hide-panel toggle: one boolean changes, welcomeContent rides along.
        await updateWikiHomeConfig({ welcomeContent: STORED_DOC, featuredPageIds: [], hideRecentlyUpdated: true } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.welcomeContent).toEqual(STORED_DOC);
        // Named explicitly: the stored /watch URL must come back verbatim, NOT
        // normalised. A checkbox tick is not consent to rewrite the document.
        expect(JSON.stringify(written)).toContain(STORED_WATCH_SRC);
        expect(JSON.stringify(written)).not.toContain(NORMALISED_SRC);
        expect(written.hideRecentlyUpdated).toBe(true);
    });

    it('still sanitises when the doc genuinely changed', async () => {
        seedStored({ welcomeContent: STORED_DOC });
        const edited = {
            type: 'doc',
            content: [...STORED_DOC.content, { type: 'evilNode', attrs: { onerror: 'alert(1)' } }],
        };

        await updateWikiHomeConfig({ welcomeContent: edited } as never, 'org1');

        const stored = JSON.stringify(lastWrite('settings')?.payload.value);
        expect(stored).not.toMatch(/evilNode/);
        expect(stored).not.toMatch(/onerror/);
        expect(stored).toMatch(/welcome/);
        // ...and because this WAS an edit, the sanitise path ran end to end: the stored
        // /watch URL is canonicalised to the embed host.
        expect(stored).toContain(NORMALISED_SRC);
        expect(stored).not.toContain(STORED_WATCH_SRC);
    });

    it('does not enforce the image cap on an unchanged doc', async () => {
        const heavy = {
            type: 'doc',
            content: Array.from({ length: 60 }, (_, i) => ({ type: 'image', attrs: { src: `https://cdn.example.com/${i}.png` } })),
        };
        seedStored({ welcomeContent: heavy });

        // An org over the 50-image cap must still be able to save the other two fields.
        await expect(updateWikiHomeConfig({ welcomeContent: heavy, hideRecentlyUpdated: true } as never, 'org1')).resolves.toBeUndefined();
        expect(lastWrite('settings')?.payload.value.welcomeContent).toEqual(heavy);
    });

    it('DOES enforce the image cap on a genuine edit', async () => {
        seedStored({ welcomeContent: { type: 'doc', content: [] } });
        const heavy = {
            type: 'doc',
            content: Array.from({ length: 60 }, (_, i) => ({ type: 'image', attrs: { src: `https://cdn.example.com/${i}.png` } })),
        };

        await expect(updateWikiHomeConfig({ welcomeContent: heavy } as never, 'org1')).rejects.toThrow(/Too many images/);
        expect(h.writes).toHaveLength(0);
    });

    it('passes through only what is actually stored — a near-miss still sanitises', async () => {
        // The comparison must be against the STORED value, not a client-asserted
        // "unchanged" flag: a doc that merely resembles the stored one takes the
        // sanitise path, so the passthrough can never launder new content.
        seedStored({ welcomeContent: STORED_DOC });
        const nearMiss = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'welcome!' }] },
                { type: 'youtube', attrs: { src: 'https://youtu.be/dQw4w9WgXcQ' } },
            ],
        };

        await updateWikiHomeConfig({ welcomeContent: nearMiss } as never, 'org1');
        const written = lastWrite('settings')?.payload.value;
        // Had the passthrough fired, the write would be the stored doc verbatim. It is
        // not: the near-miss took the sanitise path and its youtu.be src was normalised.
        expect(written.welcomeContent).not.toEqual(STORED_DOC);
        expect(JSON.stringify(written)).toContain(NORMALISED_SRC);
        expect(JSON.stringify(written)).not.toMatch(/youtu\.be/);
    });

    it('sanitises when there is nothing stored at all', async () => {
        // First-ever save: `stored` is empty, so there is no unchanged case to hit.
        await updateWikiHomeConfig({ welcomeContent: STORED_DOC } as never, 'org1');
        const stored = JSON.stringify(lastWrite('settings')?.payload.value);
        expect(stored).toContain(NORMALISED_SRC);
        expect(stored).not.toContain(STORED_WATCH_SRC);
    });

    it('keeps a stored over-cap featuredPageIds list when the save did not touch it', async () => {
        // The clamp must not run on a round-trip. An org that accumulated 30 featured
        // pages before the cap existed would otherwise lose six of them the first time
        // anyone ticked an unrelated checkbox — a lossy write, worse than the refusal
        // the clamp replaced, and invisible to the tenant.
        const thirty = Array.from({ length: 30 }, (_, i) => pg(i));
        seedStored({ welcomeContent: STORED_DOC, featuredPageIds: thirty, hideRecentlyUpdated: false });

        await updateWikiHomeConfig({ welcomeContent: STORED_DOC, featuredPageIds: thirty, hideRecentlyUpdated: true } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.featuredPageIds).toEqual(thirty);
        expect(written.hideRecentlyUpdated).toBe(true);
    });

    it('DOES clamp when the featured list itself was edited', async () => {
        seedStored({ featuredPageIds: Array.from({ length: 30 }, (_, i) => pg(i)) });

        // One id changed — a genuine edit, so the cap applies.
        await updateWikiHomeConfig({ featuredPageIds: [...Array.from({ length: 29 }, (_, i) => pg(i)), pg('a1')] } as never, 'org1');

        expect(lastWrite('settings')?.payload.value.featuredPageIds).toHaveLength(24);
    });

    it('writes a stored non-doc welcomeContent back verbatim instead of coercing it', async () => {
        // A legacy org whose stored value was never a Tiptap doc. The coercion path
        // would replace it with an empty doc on a save that never touched the field.
        const legacy = { blocks: ['legacy'] };
        seedStored({ welcomeContent: legacy });

        await updateWikiHomeConfig({ welcomeContent: legacy, hideRecentlyUpdated: true } as never, 'org1');

        expect(lastWrite('settings')?.payload.value.welcomeContent).toEqual(legacy);
    });

    it('refuses the save when the stored blob cannot be read', async () => {
        // Fail CLOSED: a `stored` we could not read makes every field look edited,
        // which silently re-enables the exact data loss this read exists to prevent.
        h.readErrors.set('settings', { code: '08006', message: 'connection failure' });

        await expect(updateWikiHomeConfig({ hideRecentlyUpdated: true } as never, 'org1')).rejects.toBeTruthy();
        expect(h.writes).toHaveLength(0);
    });

    // The three credential blobs merge the caller's keys over the STORED row. If that read
    // errors and is ignored, the merge base is {} and the write becomes a replace — a
    // tenant saving a Discord channel id during a transient DB blip would wipe the org's
    // botToken and clientSecret, with the save reporting success. Same fail-closed rule.
    it.each([
        ['updateDiscordSettings', () => updateDiscordSettings({ newRequestChannelId: '111111111111111111' }, 'org1')],
        ['updateRadioConfig', () => updateRadioConfig({ channelName: 'alpha' }, 'org1')],
        ['updateStarCommsConfig', () => updateStarCommsConfig({ apiKey: 'scok_new' }, 'org1')],
    ])('%s refuses the save when the stored blob cannot be read — never merges onto {}', async (_name, save) => {
        h.rows.set('settings', { value: { botToken: 'real-token', clientSecret: 'real-secret', apiKey: 'real-key', apiSecret: 'real-secret', url: 'wss://real.example.test' } });
        h.readErrors.set('settings', { code: '57014', message: 'statement timeout' });

        await expect(save()).rejects.toBeTruthy();
        expect(h.writes).toHaveLength(0);
    });

    it('reads the stored blob under both the org and the key filter', async () => {
        seedStored({ welcomeContent: STORED_DOC });
        await updateWikiHomeConfig({ hideRecentlyUpdated: true } as never, 'org1');

        expect(h.filters).toContainEqual({ table: 'settings', col: 'organization_id', val: 'org1' });
        expect(h.filters).toContainEqual({ table: 'settings', col: 'key', val: 'wikiHomeConfig' });
    });

    // -----------------------------------------------------------------------
    // Private media: store the KEY, sign on read — and do not let that break
    // the untouched-round-trip passthrough above.
    // -----------------------------------------------------------------------
    // Every fixture above uses an EXTERNAL cdn.example.com src, which normalisation
    // passes through untouched. That is exactly why none of them could catch the
    // regression this block exists for: the read path now hands the client a freshly
    // SIGNED url while the row holds a durable KEY, so those two strings differ on
    // every single save. A byte-comparing isSameJson would therefore call every
    // round-trip an edit and re-sanitise content nobody touched — the data-loss bug
    // the passthrough was built to prevent, reintroduced as a side effect of its fix.
    const KEY = 'org/org1/wiki/photo.webp';
    const signedFor = (key: string, token = 'tok1') =>
        `https://proj.supabase.co/storage/v1/object/sign/org-media/${key}?token=${token}`;
    const docWithImage = (src: string) => ({
        type: 'doc',
        content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'welcome' }] },
            { type: 'image', attrs: { src } },
        ],
    });

    it('stores the durable KEY, not the 30-minute signed URL, on a genuine edit', async () => {
        // The wiki-home editor uploads with uploadFeature="wiki" (a PRIVATE bucket
        // feature) and inserts uploadOrgMedia's signed url. Persisting that verbatim
        // is why every image uploaded here died half an hour later.
        seedStored({ welcomeContent: { type: 'doc', content: [] } });
        // The saver's own upload, named for them.
        const OWN = 'org/org1/wiki/5-aaaaaaaa-0000-4000-8000-000000000001.webp';

        await updateWikiHomeConfig({ welcomeContent: docWithImage(signedFor(OWN)) } as never, 'org1', { id: 5 });

        const written = lastWrite('settings')?.payload.value;
        expect(written.welcomeContent.content[1].attrs.src).toBe(OWN);
        expect(JSON.stringify(written)).not.toContain('token=');
    });

    // Drop bindDocMediaToSaver from the home save and a key copied from a page the saver could read lands on the home, signed
    // for every member.
    it('A key of ours neither the saver uploaded nor already on the home is dropped; the home keeps its own key', async () => {
        seedStored({ welcomeContent: docWithImage(KEY) });
        const COPIED = 'org/org1/wiki/9-aaaaaaaa-0000-4000-8000-000000000002.webp';
        const both = { type: 'doc', content: [...docWithImage(signedFor(KEY)).content, { type: 'image', attrs: { src: signedFor(COPIED) } }, { type: 'paragraph', content: [{ type: 'text', text: 'edited' }] }] };
        await updateWikiHomeConfig({ welcomeContent: both } as never, 'org1', { id: 5 });
        const text = JSON.stringify(lastWrite('settings')?.payload.value);
        expect(text).toContain(KEY);
        expect(text).not.toContain(COPIED);
    });

    it('treats a re-signed round-trip of stored content as UNCHANGED', async () => {
        // THE REGRESSION GUARD. Stored holds the key; the client returns the same
        // document carrying a freshly-signed url for that key, having only ticked a
        // checkbox. That must take the passthrough, not the sanitise path.
        //
        // The stored doc carries a node the 'wiki' sanitiser would DROP but that
        // normalisation preserves, because that is the only thing here that tells the
        // two paths apart: normalisation now runs on BOTH, so asserting on the image
        // src alone would pass either way and prove nothing. Legacy blobs really do
        // contain such nodes — they were stored before any validation existed.
        const legacyNode = { type: 'legacyNode', attrs: { note: 'stored before validation existed' } };
        const storedDoc = {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'welcome' }] }, { type: 'image', attrs: { src: KEY } }, legacyNode],
        };
        const roundTripped = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'welcome' }] },
                { type: 'image', attrs: { src: signedFor(KEY, 'a-completely-different-token') } },
                legacyNode,
            ],
        };
        seedStored({ welcomeContent: storedDoc, hideRecentlyUpdated: false });

        await updateWikiHomeConfig({ welcomeContent: roundTripped, hideRecentlyUpdated: true } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.welcomeContent).toEqual(storedDoc);
        // The discriminator: only the passthrough leaves this node standing.
        expect(JSON.stringify(written)).toContain('legacyNode');
        expect(written.hideRecentlyUpdated).toBe(true);
    });

    it('the passthrough survives a token change that the sanitiser would punish', async () => {
        // Same round-trip, but the stored doc is over the image cap. If the re-signed
        // url made this look like an edit, assertDocImageCap would REJECT a save that
        // only touched a checkbox — the "cannot save the other two fields" failure.
        const overCap = {
            type: 'doc',
            content: Array.from({ length: 60 }, (_, i) => ({ type: 'image', attrs: { src: `org/org1/wiki/${i}.webp` } })),
        };
        const reSigned = {
            type: 'doc',
            content: Array.from({ length: 60 }, (_, i) => ({ type: 'image', attrs: { src: signedFor(`org/org1/wiki/${i}.webp`, `t${i}`) } })),
        };
        seedStored({ welcomeContent: overCap });

        await expect(
            updateWikiHomeConfig({ welcomeContent: reSigned, hideRecentlyUpdated: true } as never, 'org1'),
        ).resolves.toBeUndefined();
        expect(lastWrite('settings')?.payload.value.welcomeContent).toEqual(overCap);
    });

    it('heals a legacy stored signed URL into a key without re-sanitising', async () => {
        // No backfill migration exists, and none is needed: classifyOrgMediaRef reads a
        // signed url structurally and ignores expiry, so an already-dead url still
        // resolves to its key. An untouched round-trip writes the normalised form.
        const legacyStored = docWithImage(signedFor(KEY, 'long-expired'));
        seedStored({ welcomeContent: legacyStored, hideRecentlyUpdated: false });

        await updateWikiHomeConfig({ welcomeContent: legacyStored, hideRecentlyUpdated: true } as never, 'org1');

        const written = lastWrite('settings')?.payload.value;
        expect(written.welcomeContent).toEqual(docWithImage(KEY));
        expect(JSON.stringify(written)).not.toContain('long-expired');
    });

    it('drops ANOTHER org’s private ref rather than storing or signing it', async () => {
        seedStored({ welcomeContent: { type: 'doc', content: [] } });

        await updateWikiHomeConfig(
            { welcomeContent: docWithImage(signedFor('org/org2/wiki/stolen.webp')) } as never,
            'org1',
        );

        const written = JSON.stringify(lastWrite('settings')?.payload.value);
        expect(written).not.toContain('org2');
        expect(written).not.toContain('stolen');
    });

    it('still passes an external image through untouched', async () => {
        seedStored({ welcomeContent: { type: 'doc', content: [] } });
        const external = 'https://cdn.example.com/a.png';

        await updateWikiHomeConfig({ welcomeContent: docWithImage(external) } as never, 'org1');

        expect(lastWrite('settings')?.payload.value.welcomeContent.content[1].attrs.src).toBe(external);
    });
});

// ---------------------------------------------------------------------------
// The bundle paths project the home config, after the permission gate
// ---------------------------------------------------------------------------
describe('wikiHomeConfig is projected for its reader on every bundle path, after the permission gate', () => {
    // The welcome's media are signed by the home's own read (lib/db/wikiHome.ts readWikiHome, its `welcome` block,
    // tests/wikiHomeBlocks.test.ts); the bundle paths carry the config with no welcome and its page keys for this reader.
    // This is a source-level check because api/query.ts cannot be imported here (it pulls the whole server bundle): the
    // projection must run on BOTH bundle paths and AFTER projectBundleForViewer, which removes the config for a caller
    // without wiki:view.
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const QUERY_TS = readFileSync(path.join(HERE, '..', 'api', 'query.ts'), 'utf8');

    // A call may hand the projection the verdict its reads were skipped by (a fourth argument).
    const projections = [...QUERY_TS.matchAll(/await projectBundleForViewer\(state, currentUser, ctx(?:, [^;]+)?\);/g)].map(m => m.index as number);
    const signings = [...QUERY_TS.matchAll(/await projectWikiHomeConfig\(/g)].map(m => m.index as number);

    it('finds the call sites it means to check', () => {
        // Guards the guard: an empty scan makes every assertion below vacuous.
        expect(projections.length, 'projectBundleForViewer call sites not found').toBeGreaterThan(0);
    });

    it('projects on every bundle path that applies the permission projection', () => {
        expect(signings.length, 'a bundle path applies the projection but never projects the wiki home config').toBe(projections.length);
    });

    it('projects AFTER the permission projection, never before', () => {
        // The projection is what removes wikiHomeConfig for a caller without
        // wiki:view, so signing what survives is permission-gated by construction.
        for (const [i, projectionIdx] of projections.entries()) {
            const signIdx = signings[i];
            expect(signIdx, `no signing paired with projection ${i}`).toBeGreaterThan(projectionIdx);
        }
    });

    it('projects with the org the request resolved, never a client-supplied one', () => {
        for (const m of QUERY_TS.matchAll(/await projectWikiHomeConfig\(([^,]+),/g)) {
            expect(['ctx.organizationId', 'oid']).toContain(m[1].trim());
        }
    });
});

// ---------------------------------------------------------------------------
// operation_logistics — attribution FKs are server-derived only
// ---------------------------------------------------------------------------
describe('updateLogisticsItem: fulfilment attribution is not client-writable', () => {
    // The update answers success only when it matched a line of this operation (its RETURNING row). How
    // many is moved over the count read, so the line itself is seeded too.
    beforeEach(() => {
        h.lists.set('operation_logistics', [{ id: 7 }]);
        h.rows.set('operation_logistics', { id: 7, operation_id: 'op1', quantity_fulfilled: 0 });
    });

    it('ignores client-supplied fulfilledBy* while still applying the real fields', async () => {
        await updateLogisticsItem(7, {
            itemName: 'Medpen',
            quantityNeeded: 5,
            fulfilledByOrgId: 'some-other-org',
            fulfilledByUserId: 4211,
        }, 'op1', 'org1');

        const payload = lastWrite('operation_logistics')?.payload;
        expect(payload).not.toHaveProperty('fulfilled_by_org_id');
        expect(payload).not.toHaveProperty('fulfilled_by_user_id');
        expect(payload.item_name).toBe('Medpen');
        expect(payload.quantity_needed).toBe(5);
    });

    it('stays scoped to the operation', async () => {
        await updateLogisticsItem(7, { notes: 'x' }, 'op1', 'org1');
        expect(h.filters).toContainEqual({ table: 'operation_logistics', col: 'operation_id', val: 'op1' });
    });
});

// ---------------------------------------------------------------------------
// hr_job_postings — no cross-tenant existence oracle
// ---------------------------------------------------------------------------
describe('applyForJob: the posting lookup is org-scoped and fails closed', () => {
    it('scopes the posting lookup by the caller org, and the application still lands', async () => {
        h.rows.set('hr_job_postings', { id: 'j1', title: 'Pilot', position_id: 1, organization_id: 'org1' });
        h.rows.set('users', { id: 5, organization_id: 'org1', name: 'A', discord_id: null, rsi_handle: null });

        await applyForJob({ jobId: 'j1', userId: 5, statement: 's', organizationId: 'org1' });

        expect(h.filters).toContainEqual({ table: 'hr_job_postings', col: 'organization_id', val: 'org1' });
        // Assert the OUTCOME, not just the filter: the guard has to be a gate, not a
        // wall. Swallowing the result here would keep this test green even if the
        // in-org path had stopped writing anything at all.
        expect(lastWrite('hr_job_applications')?.payload).toMatchObject({ job_id: 'j1', applicant_id: 5, statement: 's' });
        expect(lastWrite('hr_applications')?.payload).toMatchObject({ organization_id: 'org1', linked_user_id: 5, status: 'Applied' });
    });

    it('denies with SecurityDenial when the posting is not in the caller org', async () => {
        // No seeded row — the org-scoped lookup comes back empty, which is the same
        // state a foreign-org posting id produces once the filter is applied.
        await expect(applyForJob({ jobId: 'j-foreign', userId: 5, statement: 's', organizationId: 'org1' }))
            .rejects.toBeInstanceOf(SecurityDenial);
    });

    it('gives a nonexistent and a foreign-org posting the SAME denial (no oracle)', async () => {
        // A REAL posting is seeded, in another tenant. Without the org filter the old
        // code found it, fell through to the user lookup and answered "User not found
        // or access denied" — versus "Job not found" for an id that exists nowhere.
        // Two distinguishable states is the oracle. Seeding the foreign row is what
        // makes this bite: with nothing seeded, both calls miss for the same reason
        // and the assertion holds even with the guard removed.
        h.rows.set('hr_job_postings', { id: 'other-orgs-posting', title: 'Pilot', position_id: 1, organization_id: 'org2' });
        h.rows.set('users', { id: 5, organization_id: 'org2', name: 'A', discord_id: null, rsi_handle: null });

        const grab = async (jobId: string) => {
            try { await applyForJob({ jobId, userId: 5, statement: 's', organizationId: 'org1' }); return { message: '<resolved>', denial: false }; }
            catch (e) { return { message: (e as Error).message, denial: e instanceof SecurityDenial }; }
        };
        const foreign = await grab('other-orgs-posting');
        const missing = await grab('does-not-exist');

        expect(foreign).toEqual(missing);
        expect(foreign.denial).toBe(true);
        expect(foreign.message).not.toMatch(/user/i);
        // ...and neither attempt wrote anything into the other tenant.
        expect(h.writes).toHaveLength(0);
    });

    it('refuses a missing org rather than trusting the posting row', async () => {
        await expect(applyForJob({ jobId: 'j1', userId: 5, statement: 's' })).rejects.toThrow(/organizationId is required/);
        expect(h.writes).toHaveLength(0);
    });
});

// ---------------------------------------------------------------------------
// importWikiPages — the home-config write is the LAST step, after the commits
// ---------------------------------------------------------------------------
describe('importWikiPages: a rejected home config does not fail a committed import', () => {
    it('logs and still returns a result when updateWikiHomeConfig throws', async () => {
        // updateWikiHomeConfig runs after every page insert/update has committed, and
        // it can legitimately throw. Propagating that reports the whole import as
        // failed when the pages are already in — and a retry then collides with them.
        const heavy = {
            type: 'doc',
            content: Array.from({ length: 60 }, (_, i) => ({ type: 'image', attrs: { src: `https://cdn.example.com/${i}.png` } })),
        };

        await expect(importWikiPages(
            { version: 1, pages: [], wikiHomeConfig: { welcomeContent: heavy } } as never,
            'skip', true, 1, 'org1',
        )).resolves.toEqual({ inserted: 0, updated: 0, skipped: 0, homeConfigApplied: false });

        expect(h.logs.some((l) => l.level === 'error' && l.msg === 'wiki import: failed to apply home config')).toBe(true);
    });

    it('reports homeConfigApplied so the admin is not told an unqualified success', async () => {
        // Swallowing the failure without reporting it is its own defect: the UI said
        // "Import complete" while the layout the admin explicitly asked for was gone.
        await expect(importWikiPages(
            { version: 1, pages: [], wikiHomeConfig: { hideRecentlyUpdated: true } } as never,
            'skip', true, 1, 'org1',
        )).resolves.toEqual({ inserted: 0, updated: 0, skipped: 0, homeConfigApplied: true });
    });

    it('omits the flag entirely when the home config was not requested', async () => {
        await expect(importWikiPages(
            { version: 1, pages: [], wikiHomeConfig: { hideRecentlyUpdated: true } } as never,
            'skip', false, 1, 'org1',
        )).resolves.toEqual({ inserted: 0, updated: 0, skipped: 0 });
    });
});

// ---------------------------------------------------------------------------
// rsi_verification_code — a stored per-user secret, so it comes from a CSPRNG
// ---------------------------------------------------------------------------
describe('initiateRsiHandleUpdate: the verification code comes from a CSPRNG', () => {
    beforeEach(() => {
        h.lists.set('settings', [{ key: 'brandingConfig', value: { name: 'Testorg' } }]);
        h.rows.set('users', { id: 5, organization_id: 'org1' });
    });

    it('never calls Math.random', async () => {
        // The assertion that bites. Everything else about the code (length, charset)
        // is reproducible with Math.random, so a revert would ship green without this.
        const spy = vi.spyOn(Math, 'random');
        try {
            await initiateRsiHandleUpdate(5, 'SomeHandle', 'org1');
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    it('writes a hex code with the org prefix, and a fresh one each time', async () => {
        const first = await initiateRsiHandleUpdate(5, 'SomeHandle', 'org1');
        const second = await initiateRsiHandleUpdate(5, 'SomeHandle', 'org1');

        // randomBytes(4) → exactly 8 uppercase hex chars. Math.random().toString(36)
        // yields 6 chars over a wider alphabet, so this shape check fails on a revert.
        expect(first.code).toMatch(/^TESTOR-[0-9A-F]{8}$/);
        expect(second.code).not.toBe(first.code);
        // ...and it is the value actually persisted, not just the value returned.
        expect(lastWrite('users')?.payload).toMatchObject({ rsi_handle_pending: 'SomeHandle', rsi_verification_code: second.code });
    });
});
