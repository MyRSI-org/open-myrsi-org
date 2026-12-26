/**
 * One LiveKit project per org.
 *
 * Two orgs on one LiveKit project share standing room names: one org's cut could remove the other's people and its voice
 * reboot delete the other's rooms. The org re-saving its own project is not refused; a read of the other orgs that failed
 * refuses. Driven through the real function and the real at-rest encryption, against a settings stub.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
    type Row = { organization_id: string; key: string; value: Record<string, unknown> };
    const rows: Row[] = [];
    const holderReadError = { current: null as null | { code: string; message: string } };
    const writes: Array<{ table: string; payload: any }> = [];
    const holderReads: Array<{ neq: unknown; ilike: unknown }> = [];
    // The short lease's table (lib/db/shortLease.ts): one holder a key; `leaseFails` answers the ask with an error.
    const locks = new Map<string, string>();
    const leaseFails = { current: false };
    const leaseKeys: string[] = [];
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const neqs: Array<[string, unknown]> = [];
        let like: string | null = null;
        let range: [number, number] | null = null;
        const b: Record<string, unknown> = {};
        const matching = () => rows.filter((r) => {
            const rec = r as unknown as Record<string, unknown>;
            if (eqs.some(([c, v]) => rec[c] !== v)) return false;
            if (neqs.some(([c, v]) => rec[c] === v)) return false;
            if (like !== null) {
                const needle = like.replace(/%/g, '').replace(/\\(.)/g, '$1').toLowerCase();
                if (!String(r.value.url ?? '').toLowerCase().includes(needle)) return false;
            }
            return true;
        });
        b.select = () => b;
        b.order = () => b;
        b.eq = (c: string, v: unknown) => { eqs.push([c, v]); return b; };
        b.neq = (c: string, v: unknown) => { neqs.push([c, v]); return b; };
        b.ilike = (c: string, p: string) => { if (c === 'value->>url') like = p; return b; };
        b.range = (from: number, to: number) => { range = [from, to]; return b; };
        b.upsert = (payload: unknown) => {
            writes.push({ table, payload });
            // The write lands in the store, so a save after it reads it.
            const row = payload as Row;
            const at = rows.findIndex((r) => r.organization_id === row.organization_id && r.key === row.key);
            if (at >= 0) rows[at] = row; else rows.push(row);
            return b;
        };
        b.maybeSingle = async () => ({ data: matching()[0] ?? null, error: null });
        b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
            if (range) {
                holderReads.push({ neq: neqs.find(([c]) => c === 'organization_id')?.[1], ilike: like });
                if (holderReadError.current) return Promise.resolve({ data: null, error: holderReadError.current }).then(resolve, reject);
                const [from, to] = range;
                return Promise.resolve({ data: matching().slice(from, to + 1), error: null }).then(resolve, reject);
            }
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        };
        return b;
    };
    const lockTable = () => {
        const eqs: Array<[string, unknown]> = [];
        const b: Record<string, unknown> = {};
        b.delete = () => b;
        b.eq = (c: string, v: unknown) => { eqs.push([c, v]); return b; };
        b.then = (resolve: (v: unknown) => unknown) => {
            const key = eqs.find(([c]) => c === 'job_name')?.[1] as string;
            const holder = eqs.find(([c]) => c === 'worker_id')?.[1];
            if (locks.get(key) === holder) locks.delete(key);
            return Promise.resolve({ data: null, error: null }).then(resolve);
        };
        return b;
    };
    const rpc = async (fn: string, args: { p_job_name: string; p_worker_id: string }) => {
        if (fn !== 'try_acquire_cron_lock') return { data: null, error: { code: 'X', message: 'unknown' } };
        if (leaseFails.current) return { data: null, error: { code: '08006', message: 'down' } };
        leaseKeys.push(args.p_job_name);
        if (locks.has(args.p_job_name)) return { data: false, error: null };
        locks.set(args.p_job_name, args.p_worker_id);
        return { data: true, error: null };
    };
    return {
        rows, holderReadError, writes, holderReads, locks, leaseFails, leaseKeys,
        supabaseStub: { from: (t: string) => (t === 'cron_locks' ? lockTable() : makeBuilder(t)), rpc },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

import { updateRadioConfig, assertLiveKitProjectFree, liveKitHostOf, liveKitProjectHoldKey, LIVEKIT_PROJECT_TAKEN_WORDS, LIVEKIT_PROJECT_UNREAD_WORDS, LIVEKIT_KEY_NOT_TEXT_WORDS } from '../lib/db/system';
import { encryptSecret } from '../lib/crypto';
import { PlatformRefusal } from '../lib/errors';

const ORG = 'org-own';
const OTHER = 'org-other-7f3a';
const KEY = 'APIk3yProj';
const URL_STORED = 'wss://proj.livekit.cloud';

const settingsWrites = () => h.writes.filter((w) => w.table === 'settings');

beforeEach(() => {
    h.rows.length = 0; h.writes.length = 0; h.holderReads.length = 0; h.holderReadError.current = null;
    h.locks.clear(); h.leaseFails.current = false; h.leaseKeys.length = 0;
});

describe('one LiveKit project per org', () => {
    it('refuses a key and host another org holds (trimmed key, any case, a trailing slash), names no org, writes nothing', async () => {
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret(KEY), apiSecret: encryptSecret('their-secret') } });
        const err = await updateRadioConfig({ url: '  WSS://Proj.LiveKit.Cloud/  ', apiKey: `  ${KEY} `, apiSecret: 'mine' }, ORG, { allowCredentials: true })
            .then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(PlatformRefusal);
        expect((err as PlatformRefusal).message).toBe(LIVEKIT_PROJECT_TAKEN_WORDS);
        expect((err as PlatformRefusal).httpStatus).toBe(409);
        expect(JSON.stringify({ m: (err as Error).message, e: err })).not.toContain(OTHER);
        expect(settingsWrites()).toEqual([]);
        // Only this org was left out of the comparison; every other org's settings are read and their hosts normalised here.
        expect(h.holderReads[0]).toEqual({ neq: ORG, ilike: null });
    });

    it('the org re-saving its own project is not refused; another org on another host is not either', async () => {
        h.rows.push({ organization_id: ORG, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret(KEY), apiSecret: encryptSecret('mine') } });
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: 'wss://their-proj.livekit.cloud', apiKey: encryptSecret('APIsomeoneElse'), apiSecret: encryptSecret('x') } });
        await updateRadioConfig({ url: URL_STORED, apiKey: KEY, channelName: 'ops' }, ORG, { allowCredentials: true });
        expect(settingsWrites()).toHaveLength(1);
        expect(settingsWrites()[0].payload).toMatchObject({ organization_id: ORG, key: 'radioConfig' });
    });

    it('the host is the project: another org on it is refused whatever key it holds, by any spelling of the host', async () => {
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret('APIsomeoneElse'), apiSecret: encryptSecret('x') } });
        for (const url of [URL_STORED, 'wss://proj.livekit.cloud.', 'WSS://PROJ.LIVEKIT.CLOUD:443/', 'https://proj.livekit.cloud:7880/rtc']) {
            const err = await updateRadioConfig({ url, apiKey: KEY, apiSecret: 'mine' }, ORG, { allowCredentials: true })
                .then(() => null, (e: unknown) => e);
            expect(err, url).toBeInstanceOf(PlatformRefusal);
            expect((err as PlatformRefusal).message).toBe(LIVEKIT_PROJECT_TAKEN_WORDS);
        }
        expect(settingsWrites()).toEqual([]);
    });

    it('a stored spelling that differs from the one saved still holds its host (trailing dot, port, case, an international name)', async () => {
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: 'wss://Bücher.Example.:443', apiKey: encryptSecret('APIsomeoneElse') } });
        await expect(assertLiveKitProjectFree(ORG, KEY, 'wss://xn--bcher-kva.example')).rejects.toThrow(LIVEKIT_PROJECT_TAKEN_WORDS);
        // An org that saved a URL but no key holds nothing.
        h.rows.length = 0;
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: URL_STORED } });
        await expect(assertLiveKitProjectFree(ORG, KEY, URL_STORED)).resolves.toBeUndefined();
    });

    it('liveKitHostOf normalises case, port, path, trailing dots and IDNA; null for none', () => {
        expect(liveKitHostOf('wss://Proj.LiveKit.Cloud.:443/x')).toBe('proj.livekit.cloud');
        expect(liveKitHostOf('proj.livekit.cloud:7880')).toBe('proj.livekit.cloud');
        expect(liveKitHostOf('wss://bücher.example')).toBe('xn--bcher-kva.example');
        expect(liveKitHostOf('  ')).toBeNull();
        expect(liveKitHostOf(42)).toBeNull();
    });

    it('a read of the other orgs that failed refuses in words and writes nothing', async () => {
        h.holderReadError.current = { code: '57014', message: 'canceling statement due to statement timeout' };
        const err = await updateRadioConfig({ url: URL_STORED, apiKey: KEY, apiSecret: 'mine' }, ORG, { allowCredentials: true })
            .then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(PlatformRefusal);
        expect((err as PlatformRefusal).message).toBe(LIVEKIT_PROJECT_UNREAD_WORDS);
        expect((err as PlatformRefusal).httpStatus).toBe(503);
        expect(settingsWrites()).toEqual([]);
    });

    it('a save that names neither the key nor the URL asks nothing; an org not made yet is compared with every org', async () => {
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret(KEY) } });
        h.rows.push({ organization_id: ORG, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret(KEY) } });
        await updateRadioConfig({ apiSecret: 'rotated' }, ORG, { allowCredentials: true });
        expect(h.holderReads).toEqual([]);
        expect(settingsWrites()).toHaveLength(1);
        await expect(assertLiveKitProjectFree(null, KEY, 'https://proj.livekit.cloud')).rejects.toThrow(LIVEKIT_PROJECT_TAKEN_WORDS);
        expect(h.holderReads.at(-1)?.neq).toBeUndefined();
    });

    it('a key that is not text is refused in words and nothing is written (it would be stored unchecked)', async () => {
        h.rows.push({ organization_id: OTHER, key: 'radioConfig', value: { url: URL_STORED, apiKey: encryptSecret(KEY) } });
        for (const apiKey of [12345, [KEY], { k: KEY }, true]) {
            const err = await updateRadioConfig({ url: URL_STORED, apiKey, apiSecret: 'mine' }, ORG, { allowCredentials: true })
                .then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(PlatformRefusal);
            expect((err as PlatformRefusal).message).toBe(LIVEKIT_KEY_NOT_TEXT_WORDS);
            expect((err as PlatformRefusal).httpStatus).toBe(400);
        }
        expect(settingsWrites()).toEqual([]);
    });
});

describe('two orgs saving one new project at once', () => {
    it('take turns per host: the first lands, the second reads it and is refused, and the hold is let go', async () => {
        const save = (org: string) => updateRadioConfig({ url: URL_STORED, apiKey: KEY, apiSecret: `secret-${org}` }, org, { allowCredentials: true })
            .then(() => 'saved' as const, (e: unknown) => e);
        const [a, b] = await Promise.all([save(ORG), save(OTHER)]);
        const answers = [a, b];
        expect(answers.filter((x) => x === 'saved')).toHaveLength(1);
        const refused = answers.find((x) => x !== 'saved');
        expect(refused).toBeInstanceOf(PlatformRefusal);
        expect((refused as PlatformRefusal).message).toBe(LIVEKIT_PROJECT_TAKEN_WORDS);
        expect(settingsWrites()).toHaveLength(1);
        // Held under the host's hash, never the host or the key, and let go after.
        expect(new Set(h.leaseKeys)).toEqual(new Set([liveKitProjectHoldKey('proj.livekit.cloud')]));
        const hashed = h.leaseKeys[0].split(':')[1];
        expect(hashed).toMatch(/^[0-9a-f]{32}$/);
        expect(h.leaseKeys[0]).not.toContain('livekit.cloud');
        expect(h.leaseKeys[0]).not.toContain(KEY);
        expect(h.locks.size).toBe(0);
    });

    it('a hold that cannot be asked for refuses in words and writes nothing', async () => {
        h.leaseFails.current = true;
        const err = await updateRadioConfig({ url: URL_STORED, apiKey: KEY, apiSecret: 'mine' }, ORG, { allowCredentials: true })
            .then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(PlatformRefusal);
        expect((err as PlatformRefusal).message).toBe(LIVEKIT_PROJECT_UNREAD_WORDS);
        expect(settingsWrites()).toEqual([]);
    });
});
