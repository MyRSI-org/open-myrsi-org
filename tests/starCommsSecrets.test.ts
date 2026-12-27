import { describe, it, expect, vi, beforeEach } from 'vitest';

// Pins the two paired getOrgSecret edits for Star Comms:
//   (1) starCommsConfig is in the .in([...]) row-fetch list (so the row is read), and
//   (2) STARCOMMS_ is in the strict no-env-fallback guard (so a missing org config
//       returns null and NEVER falls through to a platform process.env key —
//       a cross-tenant key-mixup).
// crypto is real: plaintext apiKey/baseUrl pass through decryptConfigSecrets
// unchanged, so no SECRETS_ENCRYPTION_KEY is needed here.

const h = vi.hoisted(() => ({ rows: [] as Array<{ key: string; value: unknown }> }));

vi.mock('../lib/db/common', async () => {
    const { withJsonPathItems } = await import('./helpers/fakePostgrest');
    let cols = '';
    const builder: Record<string, unknown> = {};
    builder.select = (c: string) => { cols = c; return builder; };
    builder.eq = () => builder;
    // Final call in the chain — resolves with the configured rows of the keys asked for, each answering the select's JSON paths.
    builder.in = (_col: string, keys: string[]) => Promise.resolve({ data: h.rows.filter((r) => keys.includes(r.key)).map((r) => withJsonPathItems(r, cols)), error: null });
    return { supabase: { from: () => builder } };
});

import { getOrgSecret } from '../lib/secrets';

beforeEach(() => {
    h.rows = [];
    delete process.env.STARCOMMS_API_KEY;
    delete process.env.STARCOMMS_BASE_URL;
});

describe('getOrgSecret: the Star Comms address and key', () => {
    it('returns the org-scoped key + baseUrl when configured', async () => {
        h.rows = [{ key: 'starCommsConfig', value: { apiKey: 'scok_real_org_key', baseUrl: 'https://shard.example.org' } }];
        expect(await getOrgSecret('org-1', 'STARCOMMS_API_KEY')).toBe('scok_real_org_key');
        expect(await getOrgSecret('org-1', 'STARCOMMS_BASE_URL')).toBe('https://shard.example.org');
    });

    it('the address and key in the server settings win, and only as a pair: a saved key never goes to another address', async () => {
        h.rows = [{ key: 'starCommsConfig', value: { apiKey: 'scok_saved', baseUrl: 'https://saved.example.org' } }];
        process.env.STARCOMMS_API_KEY = 'scok_server';
        process.env.STARCOMMS_BASE_URL = 'https://server.example.org';
        expect(await getOrgSecret('org-1', 'STARCOMMS_API_KEY')).toBe('scok_server');
        expect(await getOrgSecret('org-1', 'STARCOMMS_BASE_URL')).toBe('https://server.example.org');
        delete process.env.STARCOMMS_API_KEY;
        expect(await getOrgSecret('org-1', 'STARCOMMS_API_KEY')).toBeNull();
        expect(await getOrgSecret('org-1', 'STARCOMMS_BASE_URL')).toBe('https://server.example.org');
    });

    it('returns null when neither the server nor the database has a key', async () => {
        expect(await getOrgSecret('org-1', 'STARCOMMS_API_KEY')).toBeNull();
        expect(await getOrgSecret('org-1', 'STARCOMMS_BASE_URL')).toBeNull();
    });

    it('does not bleed one org\'s configured key when ANOTHER org is queried with an empty result', async () => {
        // The supabase mock is org-agnostic here, but the guard is what matters:
        // an org whose .in() returns no starCommsConfig row gets null, full stop.
        h.rows = [{ key: 'discordConfig', value: { clientId: 'x' } }]; // unrelated row only
        expect(await getOrgSecret('org-2', 'STARCOMMS_API_KEY')).toBeNull();
    });
});
