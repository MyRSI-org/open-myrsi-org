// Admin's page of keys and a partner's key: it is no line there, and that page does not revoke it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); h.fake = fake;
    return { supabase: fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
import { listApiKeys, revokeConsoleApiKey } from '../lib/db/system';
import { THE_ORG_ID } from '../lib/installation';

const fake = () => h.fake as FakePostgrest;
const FEED = 'a0000000-0000-4000-8000-0000000000a1', PARTNER = 'b0000000-0000-4000-8000-0000000000b1';
const key = (id: string, label: string, scopes: string[]) => ({ id, organization_id: THE_ORG_ID, label, scopes, key_hash: 'ab'.repeat(32), created_at: '2949-01-01T00:00:00Z', last_used_at: null, alliance_id: null, revoked_at: null });
const revoked = (id: string) => fake().tables.api_keys.find((k) => k.id === id)?.revoked_at;

beforeEach(() => { fake().reset(); fake().tables = { api_keys: [key(FEED, 'Our bot', ['feed']), key(PARTNER, 'alliance:p', ['alliance'])], org_alliances: [] }; });

describe('a partner\'s key', () => {
    it('is no line on the page of keys', async () => {
        expect((await listApiKeys(THE_ORG_ID)).map((k) => k.label)).toEqual(['Our bot']);
    });
    it('is not revoked there, in words; one made by hand is', async () => {
        await expect(revokeConsoleApiKey(PARTNER, THE_ORG_ID, 1)).rejects.toThrow('End the partnership in Alliances');
        expect(revoked(PARTNER)).toBeNull();
        await revokeConsoleApiKey(FEED, THE_ORG_ID, 1);
        expect(revoked(FEED)).toBeTruthy();
    });
});
