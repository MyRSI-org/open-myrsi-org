import { describe, it, expect, vi, beforeEach } from 'vitest';

// The settings read is asked by every request in the platform (the gates, the boot, the sweeps' close check). On a miss (the
// 30 s TTL past, or a write's invalidate) the callers that arrive while the read is out share it: one select, not one each.
// What must not change: a caller after a write never joins a read begun before it (a close or a force sign-out lands at its
// next read, as before), a fail-fast scope never shares a read with a retrying one, the uncached read asks the database itself,
// and nothing is held past the answer (the 30 s TTL and the degraded path are as they were).

const h = vi.hoisted(() => {
    const selects: Array<{ resolve: (v: { data: unknown; error: unknown }) => void; reject: (e: unknown) => void }> = [];
    const supabase = {
        from: (_t: string) => ({
            select: () => new Promise((resolve, reject) => { selects.push({ resolve, reject }); }),
            upsert: async () => ({ error: null }),
        }),
    };
    return { selects, supabase, audits: [] as unknown[] };
});

vi.mock('../lib/db/common.js', () => ({ supabase: h.supabase }));
vi.mock('../lib/audit.js', () => ({ securityAudit: (f: unknown) => { h.audits.push(f); } }));

import { cache } from '../lib/cache';
import { withFastFailReads } from '../lib/fastFailReads';
import { getPlatformSettings, getPlatformSettingsWithOrigin, readPlatformSettingsUncached, updatePlatformSetting } from '../lib/db/platform';

const rows = (value: boolean) => ({ data: [{ key: 'maintenance_mode', value }], error: null });
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

beforeEach(() => {
    cache.clear();
    h.selects.length = 0;
    h.audits.length = 0;
});

describe('the settings read in flight is shared', () => {
    it('6 cold concurrent callers make 1 select, and each has its answer', async () => {
        const callers = Array.from({ length: 6 }, () => getPlatformSettings());
        await flush();
        expect(h.selects).toHaveLength(1);
        h.selects[0].resolve(rows(true));
        const answers = await Promise.all(callers);
        expect(answers.every((s) => s.maintenance_mode === true)).toBe(true);
        // Held for the TTL as before: the next caller reads nothing.
        await getPlatformSettings();
        expect(h.selects).toHaveLength(1);
    });

    it('a caller after a write does not join the read begun before it, and that read caches nothing', async () => {
        const before = getPlatformSettingsWithOrigin();
        await flush();
        expect(h.selects).toHaveLength(1);
        await updatePlatformSetting('maintenance_mode', true);
        const after = getPlatformSettingsWithOrigin();
        await flush();
        expect(h.selects).toHaveLength(2);
        // The old read answers what it saw, to its own caller alone.
        h.selects[0].resolve(rows(false));
        expect((await before).settings.maintenance_mode).toBe(false);
        h.selects[1].resolve(rows(true));
        expect((await after).settings.maintenance_mode).toBe(true);
        // What is held is the read begun after the write.
        expect((await getPlatformSettings()).maintenance_mode).toBe(true);
        expect(h.selects).toHaveLength(2);
    });

    it('a fail-fast scope and a retrying caller never share a read; each kind shares its own', async () => {
        const fast = [withFastFailReads(() => getPlatformSettings()), withFastFailReads(() => getPlatformSettings())];
        const retry = [getPlatformSettings(), getPlatformSettings()];
        await flush();
        expect(h.selects).toHaveLength(2);
        h.selects[0].resolve(rows(true));
        h.selects[1].resolve(rows(true));
        await Promise.all([...fast, ...retry]);
    });

    it('the uncached read asks the database itself, whatever is in flight', async () => {
        const shared = getPlatformSettings();
        await flush();
        const uncached = readPlatformSettingsUncached();
        await flush();
        expect(h.selects).toHaveLength(2);
        h.selects[0].resolve(rows(false));
        h.selects[1].resolve(rows(true));
        expect((await uncached).settings.maintenance_mode).toBe(true);
        await shared;
    });

    it('a failed read is shared as one degraded answer and one audit, and the next miss reads again', async () => {
        const callers = Array.from({ length: 6 }, () => getPlatformSettingsWithOrigin());
        await flush();
        expect(h.selects).toHaveLength(1);
        h.selects[0].reject(Object.assign(new Error('down'), { code: 'ECONNRESET' }));
        const answers = await Promise.all(callers);
        expect(answers.every((a) => a.origin === 'degraded')).toBe(true);
        expect(h.audits).toHaveLength(1);
        // Nothing held: the next caller asks again.
        const next = getPlatformSettingsWithOrigin();
        await flush();
        expect(h.selects).toHaveLength(2);
        h.selects[1].resolve(rows(false));
        expect((await next).origin).toBe('fresh');
    });
});
