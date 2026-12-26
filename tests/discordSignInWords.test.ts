import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A plain Error whose words start with an identifier and a colon (or carry none) is a fault report and answers the generic
// words; plain words still reach the caller. Two halves were left.
//   - the sign-in's two refusals for the org's own Discord app were written `DISCORD_OAUTH_...: words`, so the narrowed rule held
//     them back and the door said "Authentication failed" (lib/discordSignInWords.ts: plain words, the door knows them);
//   - a caught error's words handed to a caller outside the dispatcher's catch (a result field, a 400 built from a check) now ask
//     the same question first (lib/errors.ts callerWordsOf).
// The callback runs as the real handler, its error asked by the real isOpaqueServerError (the dispatcher's question).
// =============================================================================

const h = vi.hoisted(() => ({ exchange: null as null | Error }));

vi.mock('../lib/db', () => ({
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
    isDiscordIdBanned: async () => false,
    findActiveBan: async () => null,
    findUserByDiscordId: async () => null,
    createUser: async () => ({ id: 77, name: 'New' }),
    refreshUserAvatar: async () => undefined,
    resolveActingUser: async (u: unknown) => u,
}));
vi.mock('../lib/db/staffNoteLinks', () => ({ projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/discord', () => ({
    exchangeCodeForToken: async () => { if (h.exchange) throw h.exchange; return { access_token: 'at' }; },
    getDiscordUser: async () => ({ id: '123456789012345', username: 'nova', global_name: 'Nova' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/radio', () => ({}));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', slug: 'acme' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));

import { authActions } from '../api/actions/auth';
import { callerWordsOf, isOpaqueServerError } from '../lib/errors';
import { DISCORD_SIGN_IN_CREDENTIALS_WORDS, DISCORD_SIGN_IN_REDIRECT_LEAD, discordSignInRedirectWords, isDiscordSignInSetupWords } from '../lib/discordSignInWords';

const REDIRECT = 'https://acme.myrsi.org';
const callback = () => (authActions['auth:discord_callback'] as (p: unknown) => Promise<unknown>)({ code: 'c', redirectUri: REDIRECT, organizationId: 'org-1' });
const refusalOf = async (): Promise<Error> => {
    try { await callback(); } catch (e) { return e as Error; }
    throw new Error('the callback did not refuse');
};

beforeEach(() => { h.exchange = null; });

describe("the sign-in's refusals for the org's own Discord app reach the door in words", () => {
    it('invalid_client: the credentials words, which the dispatcher forwards', async () => {
        h.exchange = new Error('Discord OAuth failed: invalid_client');
        const e = await refusalOf();
        expect(e.message).toBe(DISCORD_SIGN_IN_CREDENTIALS_WORDS);
        expect(isOpaqueServerError(e)).toBe(false);
        expect(isDiscordSignInSetupWords(e.message)).toBe(true);
    });

    it('invalid_grant: the redirect words naming the exact address, forwarded', async () => {
        h.exchange = new Error('Discord OAuth failed: invalid_grant');
        const e = await refusalOf();
        expect(e.message).toBe(discordSignInRedirectWords(REDIRECT));
        expect(e.message.startsWith(DISCORD_SIGN_IN_REDIRECT_LEAD)).toBe(true);
        expect(isOpaqueServerError(e)).toBe(false);
        expect(isDiscordSignInSetupWords(e.message)).toBe(true);
    });

    it('an unmapped failure keeps its fixed words, which the door does not mistake for setup words', async () => {
        h.exchange = new Error('Discord OAuth failed: unknown');
        const e = await refusalOf();
        expect(isOpaqueServerError(e)).toBe(false);
        expect(isDiscordSignInSetupWords(e.message)).toBe(false);
    });

    it('the words are British and carry no em dash', () => {
        for (const w of [DISCORD_SIGN_IN_CREDENTIALS_WORDS, discordSignInRedirectWords(REDIRECT)]) {
            expect(w).not.toMatch(/organization|authorized|—/);
        }
    });
});

describe('a caught error handed to a caller asks the opacity question first (callerWordsOf)', () => {
    const FALLBACK = 'That could not be saved.';
    it('plain words reach the caller', () => {
        expect(callerWordsOf(new Error('Choose a due date after now.'), FALLBACK)).toBe('Choose a due date after now.');
        expect(callerWordsOf(new Error('warrant:view is no longer used.'), FALLBACK)).toBe('warrant:view is no longer used.');
    });
    it('our own identifier, no words, an engine fault, a wire error and a thrown value are the fallback', () => {
        expect(callerWordsOf(new Error('buildAnnouncementEmbedInput: 57014 canceled'), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf(new Error('DISCORD_OAUTH_INVALID_CLIENT: rejected'), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf(new Error(''), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf(new TypeError("Cannot read properties of undefined (reading 'id')"), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf(Object.assign(new Error('relation "x" does not exist'), { code: '42P01' }), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf(Object.assign(new Error('upstream body'), { status: 403 }), FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf({ message: '<html>522</html>' }, FALLBACK)).toBe(FALLBACK);
        expect(callerWordsOf('a string', FALLBACK)).toBe(FALLBACK);
    });
});
