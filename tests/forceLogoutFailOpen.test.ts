import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Both of its legs used to fail silently.
 *
 *  - READ: getPlatformSettings returned PLATFORM_SETTINGS_DEFAULTS on ANY error, and the
 *    defaults have no force_logout_timestamp. So a transient read failure made
 *    evaluateSessionRevocation see `undefined` and honour every session the operator had
 *    just revoked — with nothing logged. The `catch { /* fail open *␟/ }` blocks at the
 *    seven auth call sites documented the behaviour but were DEAD CODE, because
 *    getPlatformSettings does not throw; the real fail-open was a layer below them.
 *  - WRITE: platform:force_logout_all discarded updatePlatformSetting's return value —
 *    which, at the time, was a `{ success: false }` NOBODY READ rather than a thrown
 *    error — so a failed write still reported success AND wrote an admin-action row
 *    claiming every session was revoked. updatePlatformSetting now THROWS on failure
 *    (item 6), so that leg cannot silently return; the handler keeps its `!success`
 *    check as belt-and-braces against a revert, and the harness below exercises both
 *    shapes so neither branch rots.
 *
 * These tests pin both legs. The read leg stays an instrumented FAIL-OPEN by design —
 * see the getSessionRevocationWatermark doc comment — so what is asserted is that it
 * serves the LAST KNOWN watermark instead of dropping it, and that the degradation is
 * audited exactly once per episode rather than per request.
 */

const h = vi.hoisted(() => {
    let selectImpl: () => Promise<{ data: unknown; error: unknown }> = async () => ({ data: [], error: null });
    let upsertImpl: () => Promise<{ error: unknown }> = async () => ({ error: null });
    const securityAudit = vi.fn();
    const cacheStore = new Map<string, unknown>();

    const supabase = {
        from: (_t: string) => ({
            select: () => selectImpl(),
            upsert: () => upsertImpl(),
        }),
    };
    return {
        securityAudit,
        supabase,
        cacheStore,
        setSelect: (fn: typeof selectImpl) => { selectImpl = fn; },
        setUpsert: (fn: typeof upsertImpl) => { upsertImpl = fn; },
    };
});

vi.mock('../lib/db/common.js', () => ({ supabase: h.supabase }));
vi.mock('../lib/audit.js', () => ({ securityAudit: h.securityAudit }));
// Cache is a no-op store we control, so "fresh vs degraded" is decided by the stubbed
// read alone and a leftover TTL entry can't mask a degraded path.
vi.mock('../lib/cache.js', () => ({
    cache: {
        get: (k: string) => h.cacheStore.get(k),
        set: (k: string, v: unknown) => { h.cacheStore.set(k, v); },
        invalidate: (k: string) => { h.cacheStore.delete(k); },
    },
    TTL: { PLATFORM_SETTINGS: 60 },
}));

import { getSessionRevocationWatermark, updatePlatformSetting } from '../lib/db/platform';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const WATERMARK = '2026-08-20T00:00:00.000Z';
const goodRead = async () => ({ data: [{ key: 'force_logout_timestamp', value: WATERMARK }], error: null });

// The watermark memory and the "have we ever seen this table" flag are MODULE state, so
// several of these tests need a process that has genuinely never read it. A fresh import
// is the only honest way to express that — reusing the shared instance would let an
// earlier test's leftovers decide the outcome.
const freshPlatform = async () => {
    vi.resetModules();
    return await import('../lib/db/platform');
};

beforeEach(() => {
    h.securityAudit.mockClear();
    h.cacheStore.clear();
    h.setSelect(goodRead);
    h.setUpsert(async () => ({ error: null }));
});

describe('force-logout READ leg: a failed settings read must not un-revoke sessions', () => {
    it('serves the LAST KNOWN watermark when the read fails, not the defaults', async () => {
        // One good read establishes the watermark...
        expect((await getSessionRevocationWatermark()).timestamp).toBe(WATERMARK);

        // ...then the table goes away mid-incident.
        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('connection reset'); });

        const wm = await getSessionRevocationWatermark();
        expect(wm.timestamp).toBe(WATERMARK);
        expect(wm.degraded).toBe(true);
    });

    it('audits the degradation ONCE per episode, not once per request', async () => {
        await getSessionRevocationWatermark();
        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('connection reset'); });

        for (let i = 0; i < 25; i += 1) {
            h.cacheStore.clear();
            await getSessionRevocationWatermark();
        }

        expect(h.securityAudit).toHaveBeenCalledTimes(1);
        expect(h.securityAudit.mock.calls[0][0]).toMatchObject({
            event: 'platform.settings.read_degraded',
            outcome: 'degraded',
            revocationWatermarkServed: true,
        });
    });

    it('re-arms the audit after a recovery, so a second episode is recorded', async () => {
        await getSessionRevocationWatermark();
        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('down'); });
        await getSessionRevocationWatermark();
        expect(h.securityAudit).toHaveBeenCalledTimes(1);

        // Recover...
        h.cacheStore.clear();
        h.setSelect(goodRead);
        await getSessionRevocationWatermark();

        // ...and fail again. A latched flag would silently swallow this one.
        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('down again'); });
        await getSessionRevocationWatermark();
        expect(h.securityAudit).toHaveBeenCalledTimes(2);
    });

    it('reports revocationWatermarkServed:false when nothing was ever read', async () => {
        // Worst case — the process has never seen the table. The watermark really is
        // unknown, so the audit must say the check is enforcing nothing.
        // A FRESH module instance: last-known-good is module state that the tests above
        // have already populated, and "never read" is precisely the absence of it.
        vi.resetModules();
        h.setSelect(async () => { throw new Error('down since boot'); });
        const freshModule = await import('../lib/db/platform');

        const wm = await freshModule.getSessionRevocationWatermark();
        expect(wm.timestamp).toBeNull();
        expect(wm.degraded).toBe(true);
        expect(h.securityAudit.mock.calls[0][0]).toMatchObject({ revocationWatermarkServed: false });
    });

    it('treats an ABSENT table as benign on a process that has never seen it', async () => {
        // A pre-migration deployment genuinely has no watermark. Auditing it as a
        // security degradation would cry wolf on every fresh install, and failing
        // closed on it would brick one.
        for (const code of ['42P01', 'PGRST205']) {
            h.securityAudit.mockClear();
            h.cacheStore.clear();
            h.setSelect(async () => ({ data: null, error: { code } }));
            const platform = await freshPlatform();

            const wm = await platform.getSessionRevocationWatermark();
            expect(wm.timestamp).toBeNull();
            expect(wm.degraded).toBe(false);
            expect(h.securityAudit).not.toHaveBeenCalled();
        }
    });

    it('treats the SAME codes as a degradation once the table has been seen', async () => {
        // The trap in the benign branch: PGRST205 is PostgREST's stale-schema-cache 404,
        // and it fires on a LIVE system during a migration, a grant change or a cache
        // reload. Believing it there would discard a kill switch that provably exists —
        // re-creating the exact fail-open this file is about, inside the fix for it.
        for (const code of ['42P01', 'PGRST205']) {
            h.securityAudit.mockClear();
            h.cacheStore.clear();
            h.setSelect(goodRead);
            const platform = await freshPlatform();
            expect((await platform.getSessionRevocationWatermark()).timestamp).toBe(WATERMARK);

            h.cacheStore.clear();
            h.setSelect(async () => ({ data: null, error: { code } }));
            const wm = await platform.getSessionRevocationWatermark();

            expect(wm.timestamp).toBe(WATERMARK);
            expect(wm.degraded).toBe(true);
            expect(h.securityAudit).toHaveBeenCalledWith(expect.objectContaining({
                event: 'platform.settings.read_degraded',
                revocationWatermarkServed: true,
            }));
        }
    });

    it('stops replaying a watermark the operator has CLEARED', async () => {
        h.setSelect(goodRead);
        const platform = await freshPlatform();
        expect((await platform.getSessionRevocationWatermark()).timestamp).toBe(WATERMARK);

        h.cacheStore.clear();
        h.setSelect(async () => ({ data: [], error: null }));
        expect((await platform.getSessionRevocationWatermark()).timestamp).toBeNull();

        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('down'); });
        // A latched memory would resurrect the old watermark here and log everyone out on
        // the strength of a revocation that has been withdrawn.
        expect((await platform.getSessionRevocationWatermark()).timestamp).toBeNull();
    });

    it('replays the KEPT SESSION with the watermark through a failed read, so the operator who pressed it is never refused', async () => {
        const KEEP = 'k'.repeat(32);
        h.setSelect(async () => ({ data: [
            { key: 'force_logout_timestamp', value: WATERMARK },
            { key: 'force_logout_keep_session', value: KEEP },
        ], error: null }));
        const platform = await freshPlatform();
        expect(await platform.getSessionRevocationWatermark()).toEqual({ timestamp: WATERMARK, keepSession: KEEP, degraded: false });

        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('connection reset'); });
        expect(await platform.getSessionRevocationWatermark()).toEqual({ timestamp: WATERMARK, keepSession: KEEP, degraded: true });
    });

    it('still returns the live watermark on a healthy read', async () => {
        const wm = await getSessionRevocationWatermark();
        expect(wm).toEqual({ timestamp: WATERMARK, keepSession: null, degraded: false });
        expect(h.securityAudit).not.toHaveBeenCalled();
    });

    it('replays the watermark and the maintenance close, keeping every documented fail-CLOSED default', async () => {
        // signups_enabled / news_enabled / roadmap_enabled default to false with an
        // explicit "a transient read error must not silently re-enable this" rationale.
        // Replaying the whole last-known blob would invert three documented postures in
        // order to fix one, so the memory is the watermark and the maintenance window
        // and every other key behaves exactly as it did before the fallback existed.
        h.setSelect(async () => ({ data: [
            { key: 'force_logout_timestamp', value: WATERMARK },
            { key: 'signups_enabled', value: true },
            { key: 'maintenance_mode', value: true },
        ], error: null }));
        const platform = await freshPlatform();
        const live = await platform.getPlatformSettings();
        expect(live.signups_enabled).toBe(true);
        expect(live.maintenance_mode).toBe(true);

        h.cacheStore.clear();
        h.setSelect(async () => { throw new Error('down'); });
        const degraded = await platform.getPlatformSettings();

        expect(degraded.force_logout_timestamp).toBe(WATERMARK);
        expect(degraded.signups_enabled).toBe(false);
        expect(degraded.maintenance_mode).toBe(true);
    });
});

describe('force-logout WRITE leg: a failed watermark write must not report success', () => {
    it('THROWS when the upsert errors', async () => {
        h.setUpsert(async () => ({ error: { code: '08006', message: 'connection failure' } }));
        // The other one toasted "Settings saved successfully" over a kill-switch write that
        // never landed, so the failure had to become unignorable.
        await expect(updatePlatformSetting('force_logout_timestamp', 'x')).rejects.toThrow(/was not saved/i);
    });

    it('THROWS when the table is missing', async () => {
        h.setUpsert(async () => ({ error: { code: '42P01', message: 'no such table' } }));
        await expect(updatePlatformSetting('force_logout_timestamp', 'x')).rejects.toThrow(/was not saved/i);
    });

    it('names the key and does not leak the raw Postgrest text', async () => {
        // The dispatcher would replace a Postgrest error with an opaque 500 anyway
        // (isOpaqueServerError), so a bare rethrow would cost the admin the one detail that
        // matters when nine writes go out at once: WHICH key did not save.
        h.setUpsert(async () => ({ error: { code: '42501', message: 'permission denied for table platform_settings' } }));
        await expect(updatePlatformSetting('signups_enabled', false))
            .rejects.toThrow('Setting "signups_enabled" was not saved.');
    });

    it('reports success and invalidates the cache when the write lands', async () => {
        h.cacheStore.set('platform_settings', { force_logout_timestamp: 'stale' });
        const res = await updatePlatformSetting('force_logout_timestamp', WATERMARK);
        expect(res.success).toBe(true);
        // Without the invalidation the kill switch would not take effect until the TTL
        // expired — every session stays alive for the length of the cache window.
        expect(h.cacheStore.has('platform_settings')).toBe(false);
    });

    it('WRITES THROUGH, so a read that fails right after the switch is pulled still honours it', async () => {
        // The window the fallback exists for, and the one it missed: the operator pulls the
        // switch, and the very next read is the one that fails. Remembering only what was
        // last READ leaves "last known" predating the switch, so the fail-open reopens at
        // precisely the moment the switch was pulled for.
        const NEWER = '2026-08-21T09:00:00.000Z';
        h.setSelect(goodRead);
        const platform = await freshPlatform();
        await platform.getSessionRevocationWatermark();

        expect((await platform.updatePlatformSetting('force_logout_timestamp', NEWER)).success).toBe(true);
        h.setSelect(async () => { throw new Error('down'); });

        expect((await platform.getSessionRevocationWatermark()).timestamp).toBe(NEWER);
    });

    it('a successful write also proves the table exists, so a later 404 is a degradation', async () => {
        const NEWER = '2026-08-21T09:00:00.000Z';
        const platform = await freshPlatform();          // has never read the table
        await platform.updatePlatformSetting('force_logout_timestamp', NEWER);

        h.cacheStore.clear();
        h.setSelect(async () => ({ data: null, error: { code: 'PGRST205' } }));
        const wm = await platform.getSessionRevocationWatermark();

        expect(wm.timestamp).toBe(NEWER);
        expect(wm.degraded).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Drift guard: the auth paths must keep reading through the hardened helper
// ---------------------------------------------------------------------------
describe('every session-revocation read goes through getSessionRevocationWatermark', () => {
    // Pinning the LOGIC is not enough here. Each call site could be reverted to the shape this branch removed — `(await
    // db.getPlatformSettings())?.force_logout_timestamp` — and every behavioural test above would stay green, because the suite's
    // db mocks stub both functions from the same fixture. So this is a source-level pin. Tenant sessions are read through the
    // admission the dispatcher, the org upload and the live door share (lib/live/admit.ts identifySession); the boot
    // (api/query.ts handleInitialState) reads the settings once and judges both its revocation checks from that blob, which
    // carries the last known watermark on a degraded read (readPlatformSettings, the helper's own read), as api/services.ts does;
    // tests/bootConfigShape holds the one read and the revocation from it. It keeps the no-inline pin.
    const CALL_SITES = ['lib/live/admit.ts',];
    const NO_INLINE_SITES = [...CALL_SITES, 'api/query.ts', 'api/tenantAuth.ts', 'api/services.ts',];
    const read = (f: string) => readFileSync(path.join(repoRoot, f), 'utf8');

    it.each(CALL_SITES)('%s reads the watermark through the helper', (f) => {
        expect(read(f)).toMatch(/getSessionRevocationWatermark\(/);
    });

    it.each(NO_INLINE_SITES)('%s does not reach into getPlatformSettings for the watermark', (f) => {
        // Only the INLINE shape is forbidden. api/services.ts and api/query.ts legitimately
        // read force_logout_timestamp off a settings blob they already fetched for
        // maintenance_mode; that blob carries the last known watermark on a degraded read,
        // so those two are covered by the same instrumentation without a second fetch.
        expect(read(f)).not.toMatch(/getPlatformSettings\(\)\)?\??\.\s*force_logout_timestamp/);
    });

    it('the heartbeat the client polls uses it too', () => {
        // contexts/ActivityContext.tsx logs the user out on this value.
        expect(read('lib/db/users.ts')).toMatch(/getSessionRevocationWatermark\(/);
    });
});
