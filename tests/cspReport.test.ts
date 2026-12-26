import { describe, it, expect } from 'vitest';
import { cspReportLine } from '../lib/cspReport';

// What a content policy report may put in the log: an origin, a path, the directive. Anybody can post one.

const SECRET = 'code=0a1b2c&state=login:nonce';
const legacy = (over: Record<string, unknown>) => ({ 'csp-report': { 'effective-directive': 'script-src-elem', 'document-uri': 'https://org.myrsi.org/', ...over } });

describe('a content policy report', () => {
    it('keeps the origin of what was blocked and of the script, the page\'s path, and no query or fragment, in either shape', () => {
        const want = { directive: 'script-src-elem', blocked: 'https://elsewhere.example:8443', page: 'https://org.myrsi.org/auth/callback', source: 'https://org.myrsi.org' };
        expect(cspReportLine(legacy({
            'blocked-uri': `https://user:pw@elsewhere.example:8443/a/b?${SECRET}#x`, 'document-uri': `https://org.myrsi.org/auth/callback?${SECRET}#frag`, 'source-file': `https://org.myrsi.org/assets/a.js?${SECRET}`,
        }))).toEqual(want);
        expect(cspReportLine([{ type: 'csp-violation', body: {
            effectiveDirective: 'script-src-elem', blockedURL: `https://elsewhere.example:8443/?${SECRET}`, documentURL: `https://org.myrsi.org/auth/callback?${SECRET}`, sourceFile: `https://org.myrsi.org/?${SECRET}`,
        } }])).toEqual(want);
    });

    it('a word the browser writes is kept as it is; an address with no host is its scheme', () => {
        for (const word of ['inline', 'eval', 'data', 'blob', 'self']) expect(cspReportLine(legacy({ 'blocked-uri': word }))?.blocked).toBe(word);
        expect(cspReportLine(legacy({ 'blocked-uri': `data:text/html,${SECRET}` }))?.blocked).toBe('data:');
        expect(cspReportLine(legacy({ 'blocked-uri': `blob:https://org.myrsi.org/${SECRET}`, 'source-file': 'chrome-extension' }))).toMatchObject({ blocked: 'blob:', source: null });
        expect(cspReportLine(legacy({ 'blocked-uri': 'wss://live.example/x?y' }))?.blocked).toBe('wss://live.example');
    });

    it('the directive is a directive\'s name or nothing', () => {
        expect(cspReportLine({ 'csp-report': { 'violated-directive': "img-src 'self' https://a.example" } })?.directive).toBe('img-src');
        for (const bad of ['<b>', 'Script-Src', 'x'.repeat(41), 7, {}]) expect(cspReportLine({ 'csp-report': { 'effective-directive': bad } })?.directive).toBeNull();
    });

    it('anything else is no line, or a line with nothing in it; every part is bounded', () => {
        for (const body of [null, undefined, '', 7, [], [null], [{}], [{ body: 'x' }], {}, { 'csp-report': 'x' }, { 'csp-report': [] }]) expect(cspReportLine(body)).toBeNull();
        expect(cspReportLine({ 'csp-report': { 'blocked-uri': { a: SECRET }, 'document-uri': ['x'], 'source-file': 'not an address' } })).toEqual({ directive: null, blocked: null, page: null, source: null });
        const line = cspReportLine(legacy({ 'document-uri': `https://org.myrsi.org/${'p'.repeat(9000)}`, 'blocked-uri': `https://${'h'.repeat(9000)}.example/` }));
        expect(line?.page?.length).toBe(120);
        expect((line?.blocked ?? '').length).toBeLessThanOrEqual(120);
        expect(cspReportLine(legacy({ 'document-uri': 'https://org.myrsi.org/a\nb' }))?.page).not.toContain('\n');
    });
});
