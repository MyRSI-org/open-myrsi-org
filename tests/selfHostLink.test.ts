import { describe, it, expect } from 'vitest';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
    LINK_CODES, LINK_EMPTY_BODY, LINK_LIMITS, LINK_PATHS, LINK_PICTURE_CHARS, LINK_PROTOCOL, LINK_SPKI_PREFIX_HEX, cleanLinkListing, cleanLinkText,
    isLinkCode, isLinkHex, isLinkSignature, linkAccountName, linkOrigin, linkSignedText, linkTimeOf, readLinkAnswer, readLinkConnect, readLinkState,
} from '../lib/selfHostLink';
import { linkServerId, linkSha256, linkSignatureHolds } from '../lib/selfHostLinkCheck';

// The one file both editions hold of the self-hosted link. The values under "fixed" are the agreement: a change to any of them is a
// message the other edition would refuse, and needs a new version, never a new value here.

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'; // RFC 8032, test 1
const PUBLIC_KEY = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(SEED, 'hex')]), format: 'der', type: 'pkcs8' });
const TIME = 1_798_300_800_000;

describe('fixed: what both editions must compute', () => {
    const body = '{"v":1,"members":42,"orgs":true,"directory":false,"listing":null}';
    const id = '21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9';

    it('the id is the SHA-256 of the 32-byte key, and the key wears the RFC 8410 header', () => {
        expect(createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('hex')).toBe(LINK_SPKI_PREFIX_HEX + PUBLIC_KEY);
        expect(linkServerId(PUBLIC_KEY)).toBe(id);
        expect(linkSha256('')).toBe(LINK_EMPTY_BODY);
    });

    it('the signed text and its signature', () => {
        const text = linkSignedText({ act: 'state', baseDomain: 'myrsi.org', id, time: TIME, bodySha256: linkSha256(body) });
        expect(text).toBe(`myrsi-link-list-v1\nPOST\n/api/link\nmyrsi.org\n${id}\n1798300800000\n${linkSha256(body)}`);
        const signature = sign(null, Buffer.from(text), privateKey).toString('hex');
        expect(signature).toBe('e3193b5a1f0e1635589324d845e4d605400ff0d052f494db2eb385ab6154446486d632b96c89ea13ad10e1f77a5bcba415b04d661f6515713e5e02d50f7a550a');
        expect(linkSignatureHolds(PUBLIC_KEY, signature, { act: 'state', baseDomain: 'myrsi.org', id, time: TIME, bodySha256: linkSha256(body) })).toBe(true);
    });

    it('one changed part and the signature no longer holds', () => {
        const parts = { act: 'state', baseDomain: 'myrsi.org', id, time: TIME, bodySha256: linkSha256(body) } as const;
        const signature = sign(null, Buffer.from(linkSignedText(parts)), privateKey).toString('hex');
        for (const changed of [{ act: 'leave' }, { act: 'connect' }, { baseDomain: 'other.org' }, { id: linkSha256('x') }, { time: TIME + 1 }, { bodySha256: linkSha256(`${body} `) }] as const) {
            expect(linkSignatureHolds(PUBLIC_KEY, signature, { ...parts, ...changed })).toBe(false);
        }
        expect(linkSignatureHolds('00'.repeat(32), signature, parts)).toBe(false);
        for (const bad of ['', 'zz', signature.toUpperCase(), `${signature}00`]) expect(linkSignatureHolds(PUBLIC_KEY, bad, parts)).toBe(false);
    });

    it('the names on the wire', () => {
        expect(LINK_PATHS).toEqual({ state: '/api/link', connect: '/api/link/connect', leave: '/api/link/leave' });
        expect(LINK_LIMITS).toMatchObject({ clockMs: 300_000, gapMs: 60_000, stateBytes: 32_768, connectBytes: 1_024, answerBytes: 4_096, pictureBytes: 16_384, members: 2_000 });
        expect(Object.entries(LINK_CODES).filter(([, status]) => status === 403).map(([code]) => code)).toEqual(['unknown']);
    });
});

describe('the file imports nothing', () => {
    it('so the other edition carries it unchanged', () => {
        const src = readFileSync('lib/selfHostLink.ts', 'utf8').replace(/\r\n/g, '\n');
        expect(src).not.toMatch(/^\s*import\b|\brequire\(|\bimport\(|\bprocess\.|\bBuffer\b/m);
    });
});

describe('linkOrigin', () => {
    const at = (raw: unknown) => linkOrigin(raw, 'myrsi.org');
    it('takes a host and nothing else', () => {
        expect(at('https://org.example.com')).toBe('https://org.example.com');
        expect(at('https://Org.Example.COM/')).toBe('https://org.example.com');
        expect(at('https://xn--80ak6aa92e.com')).toBe('https://xn--80ak6aa92e.com');
    });
    it.each([
        'http://org.example.com', 'https://org.example.com:443', 'https://org.example.com:8443', 'https://org.example.com/path', 'https://org.example.com//',
        'https://org.example.com?x', 'https://org.example.com#x', 'https://user@org.example.com', 'https://user:pw@org.example.com', 'https://org.example.com.',
        'https://203.0.113.9', 'https://[2001:db8::1]', 'https://0x7f.0.0.1', 'https://2130706433', 'https://localhost', 'https://-org.example.com',
        'https://org_x.example.com', 'https://örg.example.com', 'https://org.example.com\\@evil.example', ' https://org.example.com', 'https://org.example.com\n',
        'https://org.example.com\u0000', 'https://\u212Aelvin.example.com', `https://${'a'.repeat(64)}.com`, `https://${'a.'.repeat(130)}com`,
        'https://myrsi.org', 'https://www.myrsi.org', 'https://lyra.myrsi.org', 'https://MYRSI.org/', '', null, 5, undefined, {},
    ])('refuses %j', (raw) => { expect(at(raw)).toBeNull(); });
    it('a name that only ends in the platform\'s letters is somebody else\'s', () => { expect(at('https://notmyrsi.org')).toBe('https://notmyrsi.org'); });
});

describe('cleaning', () => {
    it('drops what a reader does not see, and keeps a joiner that does its work', () => {
        expect(cleanLinkText('  A\u202Elice\u200B \u0007 \n Fleet\u00AD ', 80)).toBe('Alice Fleet');
        expect(cleanLinkText('\u200B\u2800\u3164', 80)).toBe('');
        expect(cleanLinkText('👩\u200D🚀 crew', 80)).toBe('👩\u200D🚀 crew');
        expect(cleanLinkText('a\u200Db', 80)).toBe('ab');
        expect(cleanLinkText('می\u200Cخواهم', 80)).toBe('می\u200Cخواهم');
        expect(cleanLinkText(`Z${'\u0301'.repeat(40)}`, 80).length).toBeLessThanOrEqual(6);
        expect(cleanLinkText('x'.repeat(200), 80)).toHaveLength(80);
        expect(cleanLinkText('😀'.repeat(50), 81)).toBe('😀'.repeat(40));
        expect(cleanLinkText('\uD800abc', 80)).toBe('abc');
    });
    it('what was cleaned once is not changed by cleaning it again: a preview is what is read', () => {
        for (const raw of ['  a  b ', 'e\u0301\u0301x', '👩\u200D🚀\u200D', 'می\u200C', 'ab \u200D', 'x'.repeat(79) + ' y', '❤\uFE0F\uFE0F', `${'x'.repeat(79)}👩\u200D🚀`, 'क्\u200Dष', '\uFB01\u200D\u0301 a']) {
            const once = cleanLinkText(raw, 80);
            expect(cleanLinkText(once, 80)).toBe(once);
        }
    });
    it('a field that does not pass is left out; no name is no card', () => {
        expect(cleanLinkListing({
            name: 'Test <b>Org</b>', description: 7, focusAreas: ['Mining', 'Mining', 'a,b', '{x}', 'Cargo', 'Salvage', 'Racing'], recruitment: 'open',
            rsiOrgId: 'https://evil.example', discordInvite: 'abc/../x', picture: 'not base64!',
        })).toEqual({ name: 'Test <b>Org</b>', description: null, focusAreas: ['Mining', 'Cargo', 'Salvage'], recruitment: null, rsiOrgId: null, discordInvite: null, picture: null });
        expect(cleanLinkListing({ name: '\u200B' })).toBeNull();
        expect(cleanLinkListing({ name: 'x', picture: 'A'.repeat(LINK_PICTURE_CHARS + 4) })?.picture).toBeNull();
        expect(cleanLinkListing({ name: 'x', picture: 'AAAA' })?.picture).toBe('AAAA');
        for (const bad of [null, 'x', [], 5]) expect(cleanLinkListing(bad)).toBeNull();
    });
});

describe('the bodies', () => {
    const ok = { v: 1, members: 42, orgs: true, directory: false, listing: { name: 'Test Org' } };
    it('takes the whole state', () => {
        expect(readLinkState(ok)).toMatchObject({ members: 42, orgs: true, directory: false, listing: { name: 'Test Org', picture: null } });
        expect(readLinkState({ ...ok, members: null, listing: null })).toMatchObject({ members: null, listing: null });
        expect(readLinkState({ ...ok, members: 9_000_000 })).toMatchObject({ members: 2_000 });
    });
    it('shown nowhere, nothing of the card is kept', () => { expect(readLinkState({ ...ok, orgs: false })).toMatchObject({ listing: null }); });
    it.each([
        [{ ...ok, extra: 1 }], [{ ...ok, listing: { name: 'x', website: 'https://evil.example' } }], [{ ...ok, orgs: 'true' }], [{ ...ok, members: 1.5 }], [{ ...ok, members: -1 }],
        [{ ...ok, members: '5' }], [{ ...ok, listing: [] }], [{ ...ok, listing: 'x' }], [{ v: 1 }], [[]], [null], ['x'], [{ ...ok, v: '1' }],
        [JSON.parse('{"v":1,"members":1,"orgs":true,"directory":true,"listing":null,"__proto__":{"x":1}}')],
    ])('refuses %j', (body) => { expect(readLinkState(body)).toBe('shape'); });
    it('another version is told to update, before its shape is judged', () => {
        expect(readLinkState({ v: 2, anything: true })).toBe('update');
        expect(readLinkConnect({ v: 2 })).toBe('update');
    });
    it('a connect is a code, a key and an address', () => {
        const c = { v: 1, code: 'c'.repeat(43), publicKey: PUBLIC_KEY, address: 'https://a.example' };
        expect(readLinkConnect(c)).toEqual(c);
        expect(readLinkConnect({ ...c, publicKey: PUBLIC_KEY.toUpperCase() })).toBe('shape');
        expect(readLinkConnect({ ...c, host: 'x' })).toBe('shape');
        expect(isLinkCode(c.code)).toBe(true);
        expect(isLinkCode(`${c.code}=`)).toBe(false);
    });
    it('the largest state there can be fits its limit', () => {
        const wide = '\u4E00';
        const body = JSON.stringify({ v: 1, members: 2000, orgs: true, directory: true, listing: { name: wide.repeat(80), description: wide.repeat(300), focusAreas: [0, 1, 2].map((n) => `${n}${wide.repeat(39)}`), recruitment: 'Selective', rsiOrgId: 'A'.repeat(10), discordInvite: 'a'.repeat(32), picture: 'A'.repeat(LINK_PICTURE_CHARS) } });
        expect(Buffer.byteLength(body)).toBeLessThan(LINK_LIMITS.stateBytes);
        expect(readLinkState(JSON.parse(body))).toMatchObject({ listing: { description: wide.repeat(300) } });
    });
});

describe('the answers', () => {
    it('reads ours alone', () => {
        expect(readLinkAnswer({ link: LINK_PROTOCOL, ok: true, card: 'refused', reason: 'link', later: 1 })).toEqual({ link: LINK_PROTOCOL, ok: true, card: 'refused', reason: 'link' });
        expect(readLinkAnswer({ link: LINK_PROTOCOL, ok: false, code: 'closed' })).toEqual({ link: LINK_PROTOCOL, ok: false, code: 'closed' });
        expect(readLinkAnswer({ link: LINK_PROTOCOL, ok: true, account: 'jo<script>' })).toEqual({ link: LINK_PROTOCOL, ok: true, account: null });
        for (const other of [{ ok: true }, { success: false, message: 'closed' }, { link: LINK_PROTOCOL, ok: false, code: 'toString' }, { link: LINK_PROTOCOL }, null, 'x', []]) expect(readLinkAnswer(other)).toBeNull();
    });
    it('an account name is Discord\'s unique one', () => {
        expect(linkAccountName('jo.doe_1')).toBe('jo.doe_1');
        expect(linkAccountName('jo.doe#0')).toBe('jo.doe');
        for (const bad of ['Jo Doe', 'x', 'jö', '\u202Ejo', 'jo#1234', null, 5]) expect(linkAccountName(bad)).toBeNull();
    });
    it('hex and time are exact', () => {
        expect(isLinkHex('A'.repeat(64))).toBe(false);
        expect(isLinkSignature('a'.repeat(128))).toBe(true);
        expect(linkTimeOf('1798300800000')).toBe(TIME);
        for (const bad of ['01798300800000', '1798300800', '1e12', ' 1798300800000', '-798300800000', undefined]) expect(linkTimeOf(bad)).toBeNull();
    });
});
