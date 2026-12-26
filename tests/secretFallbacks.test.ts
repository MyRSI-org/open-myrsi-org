import { describe, it, expect, vi, afterEach } from 'vitest';

// =============================================================================
// Production never salts a public id with a constant anyone can read, and never keys a guest's hash with the service-role
// key. PUBLIC_SALT is optional: without it the salt is drawn from JWT_SECRET, slowly and once, and is never JWT_SECRET itself.
// A guest's key is derived from JWT_SECRET for that purpose (HKDF), never JWT_SECRET itself.
// =============================================================================

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('public ids', () => {

    it('PUBLIC_SALT salts the ids, else a value drawn from JWT_SECRET: never JWT_SECRET itself, not even as PUBLIC_SALT', async () => {
        const { createHash } = await import('node:crypto');
        const idWith = async (env: Record<string, string>) => {
            for (const [k, v] of Object.entries({ PUBLIC_SALT: '', JWT_SECRET: '', NODE_ENV: 'production', ...env })) vi.stubEnv(k, v);
            vi.resetModules();
            return (await import('../lib/publicId')).opaqueId('SR-1');
        };
        const salted = (salt: string) => createHash('sha256').update(`SR-1::${salt}`).digest('hex').slice(0, 12);
        expect(await idWith({ PUBLIC_SALT: 'salt-a', JWT_SECRET: 'jwt-a' })).toBe(salted('salt-a'));
        expect(await idWith({ PUBLIC_SALT: 'salt-a', JWT_SECRET: 'jwt-b' })).toBe(salted('salt-a'));
        const drawn = await idWith({ JWT_SECRET: 'jwt-a' });
        expect(drawn).not.toBe(salted('jwt-a'));
        expect(await idWith({ JWT_SECRET: 'jwt-a' })).toBe(drawn);
        expect(await idWith({ JWT_SECRET: 'jwt-b' })).not.toBe(drawn);
        expect(await idWith({ JWT_SECRET: 'jwt-a', PUBLIC_SALT: 'jwt-a' })).toBe(drawn);
    });
});

describe('a guest\'s key on an operation', () => {
    const OP = '5a000000-0000-4000-8000-000000000001';
    it('production without JWT_SECRET refuses, the service-role key there or not', async () => {
        const { guestKeyOf, opNetIdentityOf } = await import('../lib/db/opGuests');
        const keyed = guestKeyOf(OP, 7);
        vi.stubEnv('NODE_ENV', 'production');
        expect(guestKeyOf(OP, 7)).toBe(keyed);
        vi.stubEnv('JWT_SECRET', '');
        vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
        expect(() => guestKeyOf(OP, 7)).toThrow('no server secret');
        expect(() => opNetIdentityOf(OP, 7)).toThrow('no server secret');
    });

    it('dev without it draws one, and not from the service-role key', async () => {
        const { guestKeyOf } = await import('../lib/db/opGuests');
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('JWT_SECRET', '');
        vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'one');
        const a = guestKeyOf(OP, 7);
        vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'two');
        expect(guestKeyOf(OP, 7)).toBe(a);
        expect(a).toBeLessThan(0);
    });
});

describe('a guest\'s key and a shared net\'s identity are keyed for their purpose, never with JWT_SECRET itself', () => {
    const OP = '5a000000-0000-4000-8000-000000000001';
    it('guestKeyOf is not an HMAC under the raw JWT_SECRET, and is the HKDF-derived one', async () => {
        const { createHmac, hkdfSync } = await import('node:crypto');
        vi.stubEnv('JWT_SECRET', 'k'.repeat(48));
        const { guestKeyOf } = await import('../lib/db/opGuests');
        const keyOf = (key: string | Buffer) => {
            const mac = createHmac('sha256', key).update(`op-guest:${OP}:7`).digest();
            return -((mac.readUIntBE(0, 6) % 2 ** 47) + 1);
        };
        expect(guestKeyOf(OP, 7)).not.toBe(keyOf('k'.repeat(48)));
        expect(guestKeyOf(OP, 7)).toBe(keyOf(Buffer.from(hkdfSync('sha256', 'k'.repeat(48), Buffer.alloc(0), 'myrsi op guest key v1', 32))));
    });

    it('a shared net\'s identity still reads back under the same secret, and not under another', async () => {
        vi.stubEnv('JWT_SECRET', 'k'.repeat(48));
        const { opNetIdentityOf, userIdOfOpNetIdentity } = await import('../lib/db/opGuests');
        const identity = opNetIdentityOf(OP, 42);
        expect(userIdOfOpNetIdentity(OP, identity)).toBe(42);
        vi.stubEnv('JWT_SECRET', 'j'.repeat(48));
        expect(userIdOfOpNetIdentity(OP, identity)).toBeNull();
    });

    // 16.0.6 alone read back an identity minted under JWT_SECRET itself (before 16.0.6); from 16.0.7 it names nobody.
    it('an identity minted under the old key is neither minted nor read back', async () => {
        const { createCipheriv, createHmac } = await import('node:crypto');
        const legacyOf = (secret: string, userId: number): string => {
            const block = Buffer.alloc(16);
            Buffer.from('myrsi-op', 'utf8').copy(block, 0);
            block.writeBigUInt64BE(BigInt(userId), 8);
            const c = createCipheriv('aes-256-ecb', createHmac('sha256', secret).update(`op-net-identity:${OP.toLowerCase()}`).digest(), null);
            c.setAutoPadding(false);
            return 'g-' + Buffer.concat([c.update(block), c.final()]).toString('hex');
        };
        vi.stubEnv('JWT_SECRET', 'k'.repeat(48));
        const { opNetIdentityOf, userIdOfOpNetIdentity } = await import('../lib/db/opGuests');
        const legacy = legacyOf('k'.repeat(48), 42);
        expect(opNetIdentityOf(OP, 42)).not.toBe(legacy);
        expect(userIdOfOpNetIdentity(OP, opNetIdentityOf(OP, 42))).toBe(42);
        expect(userIdOfOpNetIdentity(OP, legacy)).toBeNull();
    });
});
