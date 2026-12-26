// What lib/supabaseServer.ts says at boot: the server key's format, never the key; and, while SUPABASE_ANON_KEY is still
// set, one warning that nothing uses it (the keyless browser C), never its value.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const h = vi.hoisted(() => {
    const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
    const mk = (): Record<string, unknown> => ({
        debug: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'debug', msg, fields }),
        info: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'info', msg, fields }),
        warn: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'warn', msg, fields }),
        error: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'error', msg, fields }),
        child: () => mk(),
    });
    return { logs, logger: mk() };
});
vi.mock('../lib/log.js', () => ({ log: h.logger, refreshLogLevel: () => undefined }));

const SERVER_KEY = 'sb_secret_boot_line_key_never_logged';
const OLD_KEY = 'sb_publishable_boot_line_key_never_logged';
const prior = { server: process.env.SUPABASE_SERVICE_ROLE_KEY, anon: process.env.SUPABASE_ANON_KEY };

async function boot(anonKey: string | undefined) {
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVER_KEY;
    if (anonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = anonKey;
    vi.resetModules();
    return vi.importActual<typeof import('../lib/supabaseServer')>('../lib/supabaseServer.js');
}

beforeEach(() => { h.logs.length = 0; });
afterAll(() => {
    if (prior.server === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prior.server;
    if (prior.anon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prior.anon;
});

describe('the boot lines', () => {
    it('prints the server key format, never the key', async () => {
        const real = await boot(undefined);
        const line = h.logs.find((l) => l.msg === 'supabase server key format');
        expect(line?.level).toBe('info');
        expect(line?.fields).toEqual({ format: 'secret' });
        expect(JSON.stringify(h.logs)).not.toContain(SERVER_KEY);
        expect(real.serverKeyFormat('sb_secret_abc')).toBe('secret');
        expect(real.serverKeyFormat('eyJhbGciOiJIUzI1NiJ9.x.y')).toBe('legacy');
        expect(real.serverKeyFormat('test-service-role-key')).toBe('unknown');
    });

    it('warns once while SUPABASE_ANON_KEY is still set, never with its value', async () => {
        await boot(OLD_KEY);
        expect(h.logs.filter((l) => l.level === 'warn')).toEqual([
            { level: 'warn', msg: 'SUPABASE_ANON_KEY is set but nothing uses it: delete it from the environment', fields: undefined },
        ]);
        expect(JSON.stringify(h.logs)).not.toContain(OLD_KEY);
    });

    it.each([['unset', undefined], ['blank', '']])('says nothing when it is %s', async (_label, value) => {
        await boot(value);
        expect(h.logs.filter((l) => l.level === 'warn')).toEqual([]);
    });
});
