import { createHash, scryptSync } from 'node:crypto';

// The salt of every public id (the public page's openings and testimonials): PUBLIC_SALT, else a key drawn from JWT_SECRET that says
// nothing about it. An id is public, so with JWT_SECRET itself as the salt anybody could try guesses at it on their own machine, at
// millions a second. Drawing it is slow on purpose, so it is done once, at start (lib/setup/startUp.ts).
let salt: string | null = null;

export function publicSalt(): string {
    if (salt !== null) return salt;
    const own = process.env.PUBLIC_SALT ?? '';
    const secret = process.env.JWT_SECRET ?? '';
    // The old guide had PUBLIC_SALT set to the session secret: the one still in use is no salt.
    salt = own !== '' && own !== secret ? own
        // The constant is for tests and development alone: production does not start without JWT_SECRET (lib/envGuard.ts).
        : scryptSync(secret || 'my-rsi-org-default-public-salt', 'myrsi public ids v1', 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 2 ** 26 }).toString('hex');
    return salt;
}

export function opaqueId(internalId: string | number): string {
    return createHash('sha256').update(`${internalId}::${publicSalt()}`).digest('hex').slice(0, 12);
}
