// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// lib/rsi — the FOUR honest states of reading a citizen's public profile
// =============================================================================
// Before this, verifyRsiHandle collapsed the world onto one boolean plus untyped
// Errors: `true` = found, `false` = code absent, and 404 / 5xx / DNS / timeout were
// all thrown as plain messages the dispatcher forwarded as HTTP 500. Nothing on the
// wire distinguished "RSI is not answering" from "there is no such handle" — and
// the difference is the whole point of the fourth state: one says keep waiting, the
// other says you got something wrong.
//
// checkRsiHandle is the ONE reader of the page. verifyRsiHandle is layered over it
// with its old contract untouched, so the committing callers (finalize_setup,
// verify_rsi_update) and the tests that pin their messages do not move.

import { checkRsiHandle, verifyRsiHandle, citizenBioText, isCitizenPageOf } from '../lib/rsi';
import { citizenPage } from './fixtures/rsiCitizenPage';

const HANDLE = 'Mira_Vaunt';
const CODE = 'RSI-7K4QBX2N9F1A';

type FakeResponse = { ok: boolean; status: number; url?: string; text: () => Promise<string> };

const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

/** A response as fetch gives it: `url` is where the request ended up (the asked address unless `landed` says otherwise). */
function respondWith(status: number, body = '', landed?: string): void {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit): Promise<FakeResponse> => {
        calls.push({ url, init });
        return { ok: status >= 200 && status < 300, status, url: landed ?? url, text: async () => body };
    });
}

function failWith(error: unknown): void {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit): Promise<FakeResponse> => {
        calls.push({ url, init });
        throw error;
    });
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('checkRsiHandle — the four states', () => {
    it('found: a 200 whose body carries the code', async () => {
        respondWith(200, `<html><div class="bio">hello ${CODE} world</div></html>`);
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'found' });
    });

    it('code_absent: a 200 whose body does NOT carry the code', async () => {
        respondWith(200, '<html><div class="bio">nothing here yet</div></html>');
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'code_absent' });
    });

    it('handle_not_found: a 404 — and ONLY a 404 — is the handle not existing', async () => {
        respondWith(404, 'not found');
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'handle_not_found' });
    });

    it('rsi_unreachable (http): any other non-OK status carries the status code', async () => {
        respondWith(503, 'service unavailable');
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'rsi_unreachable', reason: 'http', httpStatus: 503 });
        // A 403 from the edge (bot-blocking the fixed UA) is RSI not answering for
        // everyone at once, never the member's failure.
        respondWith(403, 'forbidden');
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toMatchObject({ status: 'rsi_unreachable', reason: 'http', httpStatus: 403 });
    });

    it('rsi_unreachable (timeout): the 10 s AbortSignal firing is a timeout, not a rejection', async () => {
        failWith(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'rsi_unreachable', reason: 'timeout' });
    });

    it('rsi_unreachable (network): a socket/DNS failure', async () => {
        failWith(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'rsi_unreachable', reason: 'network' });
    });

    it('rsi_unreachable (network): a body that cannot be read after a 200', async () => {
        vi.stubGlobal('fetch', async (): Promise<FakeResponse> => ({
            ok: true, status: 200, text: async () => { throw new Error('aborted mid-body'); },
        }));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'rsi_unreachable', reason: 'network' });
    });

    it('never throws for the four — only a malformed handle or code is an exception', async () => {
        respondWith(200, '');
        await expect(checkRsiHandle('has space', CODE)).rejects.toThrow(/not a valid handle/i);
        await expect(checkRsiHandle('%', CODE)).rejects.toThrow(/not a valid handle/i);
        await expect(checkRsiHandle(HANDLE, 'abc')).rejects.toThrow(/too short/i);
        // Neither shape refusal reached the network.
        expect(calls).toHaveLength(0);
    });

    it('reads the fixed host with the ENCODED handle, bounded and identified', async () => {
        respondWith(200, citizenPage({ bio: CODE }));
        await checkRsiHandle('  Mira_Vaunt ', CODE);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://robertsspaceindustries.com/citizens/Mira_Vaunt');
        expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
        expect((calls[0].init?.headers as Record<string, string>)['User-Agent']).toMatch(/^MyRSI-Dashboard-Verification\//);
    });
});

describe('verifyRsiHandle — the committing callers’ contract is UNCHANGED', () => {
    it('true when found', async () => {
        respondWith(200, citizenPage({ bio: CODE }));
        await expect(verifyRsiHandle(HANDLE, CODE)).resolves.toBe(true);
    });

    it('false when the profile loads without the code', async () => {
        respondWith(200, 'no code');
        await expect(verifyRsiHandle(HANDLE, CODE)).resolves.toBe(false);
    });

    it('throws the existing "not found" message on a 404', async () => {
        respondWith(404);
        await expect(verifyRsiHandle(HANDLE, CODE)).rejects.toThrow(`RSI Handle "${HANDLE}" not found. Please check for typos.`);
    });

    it('throws the existing "Could not connect" message when RSI is unreachable', async () => {
        respondWith(502);
        await expect(verifyRsiHandle(HANDLE, CODE)).rejects.toThrow(/Could not connect to RobertsSpaceIndustries\.com/);
        failWith(new DOMException('timeout', 'TimeoutError'));
        await expect(verifyRsiHandle(HANDLE, CODE)).rejects.toThrow(/Could not connect to RobertsSpaceIndustries\.com/);
    });

    it('rejects a malformed handle before any network call', async () => {
        respondWith(200, citizenPage({ bio: CODE }));
        await expect(verifyRsiHandle('%', CODE)).rejects.toThrow(/not a valid handle/i);
        expect(calls).toHaveLength(0);
    });
});

// 16.0.6: the code proves the handle only where the citizen alone writes: their own bio. A citizen page also carries text
// other people write (the main organisation's name, the rank title its leaders set, the page's own chrome), and a code found
// there proves nothing about who holds the handle. The answer must also be RSI's citizen page for THIS handle.
// Mutation-proved: html.includes(code) put back; the first bio found ignored for a later one; the final address unchecked.
describe('the code counts only in the citizen\'s own bio, on their own page', () => {
    it('found in the bio of a real-shaped page, on several lines and among other words', async () => {
        respondWith(200, citizenPage({ bio: `Hauler out of Area18.\nVerification: ${CODE}\nFly safe.` }));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'found' });
    });

    it.each([
        ["in the main organisation's name", { orgName: `Haulers ${CODE}` }],
        ['in the org rank title its leaders set', { orgRank: `Rank ${CODE}` }],
        ['in another entry of the profile', { location: CODE }],
        ["in the page's head", { head: `<meta name="description" content="${CODE}">` }],
        ['outside a page with no bio at all', { bio: null, orgName: CODE }],
    ])('absent when the code is only %s', async (_where, parts) => {
        respondWith(200, citizenPage({ bio: 'Nothing here.', ...parts }));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'code_absent' });
        await expect(verifyRsiHandle(HANDLE, CODE)).resolves.toBe(false);
    });

    it('text that dresses itself as a bio block (escaped on the page) opens nothing', async () => {
        respondWith(200, citizenPage({ bio: 'Mine.', orgName: `<div class="entry bio">${CODE}</div>` }));
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'code_absent' });
    });

    it('a redirect that left RSI, or landed on another citizen or page, proves nothing: RSI not answering as asked', async () => {
        for (const landed of [
            'https://attacker.example/citizens/Mira_Vaunt',
            'http://robertsspaceindustries.com/citizens/Mira_Vaunt',
            'https://robertsspaceindustries.com/citizens/Someone_Else',
            'https://robertsspaceindustries.com/orgs/TESTORG',
            'https://robertsspaceindustries.com.attacker.example/citizens/Mira_Vaunt',
        ]) {
            respondWith(200, citizenPage({ bio: CODE }), landed);
            await expect(checkRsiHandle(HANDLE, CODE), landed).resolves.toMatchObject({ status: 'rsi_unreachable', reason: 'http' });
        }
        // The same page under its other spellings is the page.
        for (const landed of ['https://robertsspaceindustries.com/citizens/mira_vaunt', 'https://www.robertsspaceindustries.com/en/citizens/Mira_Vaunt/']) {
            respondWith(200, citizenPage({ bio: CODE }), landed);
            await expect(checkRsiHandle(HANDLE, CODE), landed).resolves.toEqual({ status: 'found' });
        }
    });

    it('citizenBioText reads the first bio block to its own close, nested blocks included', () => {
        expect(citizenBioText('<div class="entry bio"><span class="label">Bio</span><div class="value"><p>a <b>b</b></p><div>c</div></div></div><div>after</div>'))
            ?.toMatch(/^\s*Bio\s+a\s+b\s+c\s*$/);
        expect(citizenBioText('<div class=bio>x</div>')?.trim()).toBe('x');
        expect(citizenBioText("<section class='entry  bio extra'>y</section>")?.trim()).toBe('y');
        expect(citizenBioText('<div class="biography">z</div>')).toBeNull();
        expect(citizenBioText('<div class="entry bio">never closed')).toBeNull();
        expect(citizenBioText('no blocks')).toBeNull();
    });

    it('a `class=bio` another person wrote is never the bio: inside an attribute value, a script, a comment or a title', () => {
        const real = '<div class="entry bio"><span class="label">Bio</span><div class="value">my own words</div></div>';
        for (const planted of [
            // An org's name in a title attribute, quotes escaped, the rest literal.
            `<a href="/orgs/X" title="EVIL class=bio">EVIL ${CODE}</a>`,
            // A whole tag inside an attribute value: the `>` in the quotes is the value's text.
            `<a href="/orgs/X" title="<div class=bio>${CODE}</div>">EVIL</a>`,
            `<img alt='<div class="bio">${CODE}</div>' src="/x.png">`,
            // A repeated class attribute: the browser keeps the first.
            `<span class="rank" class="bio">${CODE}</span>`,
            // A stray quote in an attribute name opens no value.
            `<span x"class=bio>${CODE}</span>`,
            `<script>var org = "<div class=bio>${CODE}</div>";</script>`,
            `<!-- <div class="bio">${CODE}</div> -->`,
            `<title><div class="bio">${CODE}</div></title>`,
            `<textarea><div class=bio>${CODE}</div></textarea>`,
        ]) {
            const bio = citizenBioText(`<html><body>${planted}${real}</body></html>`);
            expect(bio, planted).not.toBeNull();
            expect(bio!, planted).not.toContain(CODE);
            expect(bio!, planted).toMatch(/my own words/);
        }
        // The real bio's own nested markup still reads to its own close, a quoted `>` and a script inside it included.
        expect(citizenBioText(`<div class="entry bio"><div class="value" title="a > b"><script>"</div>"</script>${CODE}</div></div><p>x</p>`))
            ?.toContain(CODE);
        // Markup that breaks off before the bio closes is no bio.
        expect(citizenBioText(`<a title="unclosed <div class=bio>${CODE}</div>`)).toBeNull();
        expect(citizenBioText(`<!-- <div class=bio>${CODE}</div>`)).toBeNull();
        expect(citizenBioText(`<script><div class=bio>${CODE}</div>`)).toBeNull();
    });

    it('a planted code outside the bio is `code_absent` end to end', async () => {
        const page = `<html><body><div class="main-org"><a href="/orgs/X" title="EVIL class=bio">EVIL ${CODE}</a></div>`
            + '<div class="entry bio"><span class="label">Bio</span><div class="value">nothing here</div></div></body></html>';
        respondWith(200, page);
        await expect(checkRsiHandle(HANDLE, CODE)).resolves.toEqual({ status: 'code_absent' });
    });

    it('isCitizenPageOf: RSI over https, this handle, any case', () => {
        expect(isCitizenPageOf('https://robertsspaceindustries.com/citizens/Mira_Vaunt', HANDLE)).toBe(true);
        expect(isCitizenPageOf('https://robertsspaceindustries.com:8443/citizens/Mira_Vaunt', HANDLE)).toBe(false);
        expect(isCitizenPageOf('https://robertsspaceindustries.com/citizens/Mira_Vaunt/organizations', HANDLE)).toBe(false);
        expect(isCitizenPageOf('not a url', HANDLE)).toBe(false);
    });
});
