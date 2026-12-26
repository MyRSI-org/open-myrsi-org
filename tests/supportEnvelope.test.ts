import { describe, it, expect } from 'vitest';
import {
    SUPPORT_ENVELOPE_LINES, ENVELOPE_CLICKS_MAX, ENVELOPE_CLICK_MAX, ENVELOPE_CONSOLE_MAX, ENVELOPE_CONSOLE_LINE_MAX, ENVELOPE_SECRET_NAME,
    envelopeStoredBytes, pickEnvelope, scrubEnvelopeText,
} from '../lib/support/envelope';
import { consoleSignature, supportFingerprint } from '../lib/support/fingerprint';
import { SECRET_KEY_NAME_RE } from '../lib/secretKeyNames';
import { SUPPORT_ENVELOPE_MAX_BYTES, SUPPORT_FINGERPRINT_MAX } from '../lib/support/vocabulary';

// =============================================================================
// The envelope's allowlist and scrub (lib/support/envelope.ts) and the fingerprint (lib/support/fingerprint.ts)
// =============================================================================

describe('the scrub', () => {
    it('every name the stripSecrets net knows is a name whose value the envelope drops', () => {
        const alternatives = SECRET_KEY_NAME_RE.source.split('|').map((a) => a.replace('passw(or)?d', 'password').replace(/\[_-\]\?/g, '_'));
        expect(alternatives.length).toBeGreaterThan(10);
        for (const name of [...alternatives, 'passwd', 'apikey', 'session_id', 'authorization']) {
            expect(new RegExp(ENVELOPE_SECRET_NAME, 'i').test(name)).toBe(true);
            expect(scrubEnvelopeText(`failed with ${name}=hunter2value`, 300)).toBe(`failed with ${name}=[removed]`);
        }
    });

    it('takes out what a console prints a credential or a person as', () => {
        const cases: Array<[string, string]> = [
            ['POST https://discord.com/api/webhooks/123/abcDEF failed', 'POST [link] failed'],
            ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.c2lnbmF0dXJl rejected', 'jwt [token] rejected'],
            ['Authorization: Bearer abcdefghijklmnop', 'Authorization: [removed]'],
            ['GET /api/query?target=state&subset=intel 403', 'GET /api/query 403'],
            ['see https://x.test/p#access_token=zzz', 'see https://x.test/p'],
            ['mail pilot@example.com bounced', 'mail [email] bounced'],
            ['record 5a000000-0000-4000-8000-000000000001 gone', 'record [id] gone'],
            ['member 300000000000000003 left', 'member [number] left'],
            ['key 0123456789abcdef0123456789abcdef01 bad', 'key [token] bad'],
            ['line\u0000one two\n\tthree', 'line one two three'],
            ['403 POST /api/services request:triage', '403 POST /api/services request:triage'],
        ];
        for (const [raw, want] of cases) expect(scrubEnvelopeText(raw, 300)).toBe(want);
    });

    it('cuts to its bound by character', () => {
        expect(Array.from(scrubEnvelopeText('é'.repeat(400), 300))).toHaveLength(300);
    });

    // `access_token=[removed]` was stored `[removed]]` and read back `[removed]]]`.
    it('a second run changes nothing: a value already reading [removed] is left alone', () => {
        expect(scrubEnvelopeText('failed with access_token=[removed]', 300)).toBe('failed with access_token=[removed]');
        const lines = [
            'failed with access_token=[removed]',
            'Authorization: Bearer abcdefghijklmnop',
            'token: "abcdefgh12345678" and session=xyz123',
            'see https://x.test/p?code=1#access_token=zzz mail pilot@example.com',
            'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.c2lnbmF0dXJl member 300000000000000003',
        ];
        for (const raw of lines) {
            const once = scrubEnvelopeText(raw, 300);
            expect(scrubEnvelopeText(once, 300)).toBe(once);
            expect(scrubEnvelopeText(scrubEnvelopeText(once, 300), 300)).toBe(once);
        }
    });
});

describe('the allowlist rebuild', () => {
    it('keeps the nine lines and the struck list, drops every other key and any line out of bounds', () => {
        const e = pickEnvelope({
            screen: { view: 'dispatch', record: 'SR-4471', x: 1 },
            build: { version: '16.0.0', deploy: 'd4a91f2' },
            when: { at: '2026-11-08T12:00:00.000Z', timeZone: 'Europe/London' },
            running: { app: 'installed', browser: 'Chrome 141', os: 'Win' },
            viewport: { width: 1512, height: 842, zoom: 125 },
            role: { name: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: true },
            network: { online: true, realtime: 'connected' },
            clicks: ['a', 'b', 'c', 'd'],
            console: ['1', '2', '3', '4', '5', '6'],
            struck: [],
            frame: 'org/x/support/y.webp',
            secret: 's',
        });
        expect(Object.keys(e).sort()).toEqual([...SUPPORT_ENVELOPE_LINES, 'struck'].sort());
        expect(e.screen).toEqual({ view: 'dispatch', record: 'SR-4471' });
        expect(e.clicks).toEqual(['b', 'c', 'd']);
        expect(e.console).toEqual(['2', '3', '4', '5', '6']);
        const bad = pickEnvelope({ screen: { view: 'a b' }, build: { version: '' }, viewport: { width: 0, height: 1, zoom: 100 }, running: { app: 'x' }, network: { online: 'yes' }, role: { name: 'x' }, when: { at: 'yesterday' } });
        for (const line of SUPPORT_ENVELOPE_LINES) expect(bad[line]).toBeNull();
    });

    it('a struck line is null whatever was sent, and the struck list holds known names once', () => {
        const e = pickEnvelope({ console: ['x'], clicks: ['y'], struck: ['console', 'console', 'nope', 'clicks'] });
        expect(e.console).toBeNull();
        expect(e.clicks).toBeNull();
        expect(e.struck).toEqual(['clicks', 'console']);
    });

    it('never throws on what is not an object', () => {
        for (const v of [null, undefined, 'x', 3, [], [1]]) expect(pickEnvelope(v).struck).toEqual([]);
    });

    it('a full envelope at every bound fits 046\'s 8 KB', () => {
        const wide = '漢'.repeat(400);
        const e = pickEnvelope({
            screen: { view: 'a'.repeat(60), record: 'R'.repeat(40) },
            build: { version: '1'.repeat(40), deploy: 'd'.repeat(50) },
            when: { at: '2026-11-08T12:00:00.000Z', timeZone: 'America/Argentina/Buenos_Aires' },
            running: { app: 'installed', browser: 'B'.repeat(40), os: 'O'.repeat(40) },
            viewport: { width: 20000, height: 20000, zoom: 500 },
            role: { name: wide, clearance: { level: 1000, name: wide }, onDuty: true },
            network: { online: true, realtime: 'disconnected' },
            clicks: Array(ENVELOPE_CLICKS_MAX).fill(wide),
            console: Array(ENVELOPE_CONSOLE_MAX).fill(`"${wide}`),
            struck: [],
        });
        expect(e.clicks?.[0]).toHaveLength(ENVELOPE_CLICK_MAX);
        expect(Array.from(e.console?.[0] ?? '')).toHaveLength(ENVELOPE_CONSOLE_LINE_MAX);
        expect(envelopeStoredBytes(e)).toBeLessThanOrEqual(SUPPORT_ENVELOPE_MAX_BYTES);
    });
});

describe('the fingerprint: same screen, same console signature', () => {
    const env = (view: string | null, console: string[] | null) => pickEnvelope({ ...(view ? { screen: { view } } : {}), ...(console ? { console } : {}) });

    it('two members on different records of one fault read the same; another screen, kind or error does not', () => {
        const a = supportFingerprint('bug', env('dispatch', ['GET /api/x 403 on SR-4471']));
        expect(supportFingerprint('bug', env('dispatch', ['old', 'GET /api/x 403 on SR-9'])).length).toBeLessThanOrEqual(SUPPORT_FINGERPRINT_MAX);
        expect(supportFingerprint('bug', env('dispatch', ['old', 'GET /api/x 403 on SR-9']))).toBe(a);
        expect(supportFingerprint('bug', env('requests', ['GET /api/x 403 on SR-4471']))).not.toBe(a);
        expect(supportFingerprint('ask', env('dispatch', ['GET /api/x 403 on SR-4471']))).not.toBe(a);
        expect(supportFingerprint('bug', env('dispatch', ['TypeError']))).not.toBe(a);
        expect(a).toMatch(/^bug:[0-9a-f]{16}$/);
    });

    it('a struck console reads as no console', () => {
        expect(supportFingerprint('bug', pickEnvelope({ screen: { view: 'dispatch' }, console: ['GET /api/x 403'], struck: ['console'] })))
            .toBe(supportFingerprint('bug', env('dispatch', null)));
        expect(consoleSignature(null)).toBe('');
    });
});
