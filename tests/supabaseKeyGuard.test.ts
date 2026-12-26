// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isSecretSupabaseKeyProblem, supabaseKeyProblem, type SupabaseKeyProblem } from '../lib/supabaseKeyGuard';
import { FAKE_ANON_JWT, FAKE_PUBLISHABLE, FAKE_SECRET, FAKE_SERVICE_ROLE_JWT, fakeJwt, LEGACY_CLAIMS } from './helpers/supabaseKeyFixtures';

// Which kind of key was in the setting that 15.x sent to every visitor.
describe('what a key is, told from its shape', () => {
    it('the two kinds made for browsers are no problem', () => {
        expect(supabaseKeyProblem(FAKE_ANON_JWT, FAKE_SERVICE_ROLE_JWT)).toBeNull();
        expect(supabaseKeyProblem(` ${FAKE_PUBLISHABLE}\n`, FAKE_SECRET)).toBeNull();
    });
    it.each<[string, string | null | undefined, string | undefined, SupabaseKeyProblem, boolean]>([
        ['the server\'s own key, whatever it looks like', FAKE_PUBLISHABLE, `${FAKE_PUBLISHABLE}\n`, 'same as SUPABASE_SERVICE_ROLE_KEY', true],
        ['a new secret key', FAKE_SECRET, undefined, 'is a secret key (sb_secret_)', true],
        ['the older service_role key of another project', FAKE_SERVICE_ROLE_JWT, FAKE_SECRET, 'is a JWT whose role claim is not "anon"', true],
        ['a token for signed-in people', fakeJwt({ ...LEGACY_CLAIMS, role: 'authenticated' }), undefined, 'is a JWT whose role claim is not "anon"', true],
        ['nothing', '  ', FAKE_SECRET, 'missing', false],
        ['nothing at all', undefined, undefined, 'missing', false],
        ['the example file\'s value', 'your-anon-public-key', undefined, 'is not a recognised publishable key format', false],
        ['a token with no role', fakeJwt({ ...LEGACY_CLAIMS }), undefined, 'is not a recognised publishable key format', false],
        ['a role that is not a word', fakeJwt({ ...LEGACY_CLAIMS, role: ['anon'] }), undefined, 'is not a recognised publishable key format', false],
        ['four parts', `${FAKE_ANON_JWT}.extra`, undefined, 'is not a recognised publishable key format', false],
        ['a middle that is no object', 'eyJ.WyJhbm9uIl0.sig', undefined, 'is not a recognised publishable key format', false],
    ])('%s', (_what, key, service, problem, secret) => {
        const found = supabaseKeyProblem(key, service);
        expect(found).toBe(problem);
        expect(isSecretSupabaseKeyProblem(found)).toBe(secret);
        if (key?.trim()) expect(found).not.toContain(key);
    });
    it('no problem, and a word nobody defined, are never a secret key', () => {
        for (const v of [null, undefined, 'toString', '__proto__', 'something new']) expect(isSecretSupabaseKeyProblem(v as SupabaseKeyProblem), String(v)).toBe(false);
    });
});
