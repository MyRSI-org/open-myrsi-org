// Made-up Supabase keys in the exact shapes Supabase gives out. None of them opens anything.
const b64url = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
export const fakeJwt = (claims: Record<string, unknown>): string =>
    `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.${Buffer.from('not-a-real-signature-0123456789ab').toString('base64url')}`;
export const LEGACY_CLAIMS = { iss: 'supabase', ref: 'abcdefghijklmnopqrst', iat: 1700000000, exp: 2015576000 };
export const FAKE_ANON_JWT = fakeJwt({ ...LEGACY_CLAIMS, role: 'anon' });
export const FAKE_SERVICE_ROLE_JWT = fakeJwt({ ...LEGACY_CLAIMS, role: 'service_role' });
export const FAKE_PUBLISHABLE = 'sb_publishable_' + 'Xq7PzR2mN8vK4tL1cW9bYdA_3fH6jGs';
export const FAKE_SECRET = 'sb_secret_' + 'Jk2LmN4pQr6StU8vWx0YzA_1bCd3EfGh';
