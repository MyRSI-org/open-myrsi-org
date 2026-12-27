// The import of an org's file: what is let through before the database sees any of it. The whole of it, really running: proof/import/server-half.mjs.
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as seal from '../lib/exportSeal';

const pair = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock('../lib/orgImport/keys', () => ({ SEAL_KEYS: pair.keys }));
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
pair.keys.push(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));

const { knowsAKey, placeText, readPart, readPlace, tooDeep } = await import('../lib/orgImport/seal');
const { CLEAN, cleanHeader, cleanRows } = await import('../lib/orgImport/clean');
const { TABLES, LISTS } = await import('../lib/orgImport/rulings');
const { countLines, lossLines, noteLines, oldWords, STAYS, usedWords, WORDS } = await import('../lib/orgImport/words');
const { refusalOf } = await import('../lib/orgImport/database');
const { ORG_IMPORT_ACTION_NAMES } = await import('../api/actions/orgImport');
const { BOT_ACTIONS, CLIENT_DENIED_ACTIONS, fullPermissionMap } = await import('../api/services');
const { IMPORT_ACTIONS } = await import('../lib/importActions');

const EXPORT = randomUUID();
function file(...parts: { t: string; lines: unknown[] }[]) {
    let after = seal.CHAIN_START;
    return parts.map((p, n) => {
        const place = { exportId: EXPORT, n, table: p.t, after, last: p.t === 'end' }, text = p.lines.map((l) => `${JSON.stringify(l)}\n`).join('');
        const line = seal.sealPart(privateKey, place, text).slice(text.length, -1);
        after = seal.chainAfter(place, text);
        return { text, seal: line };
    });
}
const HEADER = { t: 'header', lines: [{ kind: 'header', version: 2, sealed: true, exportId: EXPORT }] };
const PICTURE = 'rank/00000001-1111-4111-8111-111111111111.webp';
const row = (t: string, r: unknown) => ({ kind: 'row', t, r });

describe('who may', () => {
    it('six acts, each behind the permission that sets permissions, and refused to a client by name', () => {
        expect(ORG_IMPORT_ACTION_NAMES).toHaveLength(6);
        for (const a of ORG_IMPORT_ACTION_NAMES) { expect(fullPermissionMap[a], a).toBe('admin:config:roles'); expect([...CLIENT_DENIED_ACTIONS], a).toContain(a); }
    });
    it('only the parts are read as a large body', () => { expect(IMPORT_ACTIONS.filter((a) => a.startsWith('admin:import_'))).toEqual(['admin:import_part']); });
    it('none of them is one of the bot\'s', () => { expect(ORG_IMPORT_ACTION_NAMES.filter((a) => BOT_ACTIONS.includes(a))).toEqual([]); });
});

describe('a part', () => {
    const parts = file(HEADER, { t: 'ranks', lines: [row('ranks', { id: 1 })] }, { t: 'pictures', lines: [{ kind: 'picture', name: PICTURE, type: 'image/webp', data: 'AAAA' }] }, { t: 'end', lines: [{ kind: 'end', leftOut: {} }] });
    const readAll = () => { let at: seal.SealProgress | null = null; const out = []; for (const p of parts) { const r = readPart(at, p); if (!r.ok) throw new Error(r.why); at = readPlace(placeText(r.part.at)); out.push(r.part); } return out; };
    it('is taken in its order, with its rows, and a picture\'s bytes never go to the database', () => {
        expect(knowsAKey()).toBe(true);
        const read = readAll();
        expect(read.map((p) => p.table)).toEqual(['header', 'ranks', 'pictures', 'end']);
        expect(read[1].rows).toEqual([{ id: 1 }]);
        expect([read[2].rows, read[2].pictures]).toEqual([[{ name: PICTURE }], [{ name: PICTURE, data: 'AAAA' }]]);
        expect(read[3].at.ended).toBe(true);
    });
    it('is refused out of order, changed, or with something in it that no export has', () => {
        const first = readPart(null, parts[0]);
        if (!first.ok) throw new Error(first.why);
        expect(readPart(null, parts[1])).toMatchObject({ ok: false });
        expect(readPart(first.part.at, parts[2])).toEqual({ ok: false, why: 'order' });
        expect(readPart(first.part.at, { ...parts[1], text: parts[1].text.replace('1', '2') })).toEqual({ ok: false, why: 'changed' });
        const second = (lines: unknown[], t = 'ranks') => { const f = file(HEADER, { t, lines }), h = readPart(null, f[0]); return h.ok ? readPart(h.part.at, f[1]) : h; };
        const bad = { ok: false, why: 'lines' };
        expect(second([row('users', { id: 1 })])).toEqual(bad);
        expect(second([{ kind: 'row', t: 'ranks', r: [1] }])).toEqual(bad);
        expect(second([5])).toEqual(bad);
        for (const p of [{ name: 'support/00000001-1111-4111-8111-111111111111.png', type: 'image/png' }, { name: '../x.webp', type: 'image/webp' }, { name: PICTURE, type: 'image/svg+xml' }]) expect(second([{ kind: 'picture', data: 'AAAA', ...p }], 'pictures')).toEqual(bad);
        let deep: unknown = 1;
        for (let i = 0; i < 300; i += 1) deep = [deep];
        expect(second([row('ranks', { id: deep })])).toEqual(bad);
        expect([tooDeep(deep), tooDeep({ a: [1, { b: null }] })]).toEqual([true, false]);
    });
    it('goes on only at a place this server gave out', () => {
        const at = { exportId: EXPORT, n: 3, after: 'a'.repeat(64), ended: false };
        const place = placeText(at);
        expect(readPlace(place)).toEqual(at);
        const [text, sig] = place.split('.');
        const other = Buffer.from(JSON.stringify([EXPORT, 9, at.after, false])).toString('base64url');
        for (const no of [null, 5, '', text, `${other}.${sig}`, `${text}.${sig}.x`, `${text}.${sig.slice(1)}`, 'x'.repeat(2_000)]) expect(readPlace(no)).toBeNull();
    });
});

describe('the cleaners', () => {
    it('have a line for every column of a file that holds JSON, a list, an address or an icon', () => {
        const schema = readFileSync(join(process.cwd(), 'schema.sql'), 'utf8').replace(/\r\n/g, '\n');
        const missing: string[] = [];
        let seen = 0;
        for (const [table, { cols }] of Object.entries(TABLES) as [string, { cols: string }][]) {
            const body = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?(?:public\\.)?"?${table}"? \\(\\n([\\s\\S]*?)\\);\\n`).exec(schema)?.[1];
            if (body === undefined) { missing.push(`${table}: not in schema.sql`); continue; }
            const own = new Set(cols.split(' '));
            for (const line of body.split('\n')) {
                const m = /^\s*"?([a-z_0-9]+)"?\s+(\S+)/.exec(line);
                if (!m || !own.has(m[1])) continue;
                if (!/^jsonb?/.test(m[2]) && !/\[\]/.test(line.split(/DEFAULT|CHECK/)[0]) && !/(?:^|_)(?:url|link|icon)$/.test(m[1])) continue;
                seen += 1;
                if (!Object.hasOwn(CLEAN[table] ?? {}, m[1])) missing.push(`${table}.${m[1]}`);
            }
        }
        expect(missing).toEqual([]);
        expect(seen).toBeGreaterThan(50);
    });
    it('name no column that is not there', () => {
        for (const [table, columns] of Object.entries(CLEAN)) for (const c of Object.keys(columns)) expect((TABLES as Record<string, { cols: string }>)[table].cols.split(' '), table).toContain(c);
    });
    const one = (table: string, r: Record<string, unknown>) => cleanRows(table, [r]).rows[0];
    const EVIL = 'javascript:alert(1)', REF = `myrsi-picture:${PICTURE}`;
    it('keep the name of a picture and no other address of that kind', () => {
        expect(one('ranks', { id: 1, icon_url: REF }).icon_url).toBe(REF);
        for (const no of [EVIL, 'myrsi-picture:../../x', 'myrsi-picture:support/00000001-1111-4111-8111-111111111111.png', 'data:text/html,x']) expect(one('ranks', { id: 1, icon_url: no }).icon_url).toBeNull();
        expect(one('users', { id: 4, name: 'A\u202eB', display_name: '\u200b', avatar_url: 'https://evil.example/x.png' })).toEqual({ id: 4, name: expect.not.stringContaining('\u202e'), display_name: null, avatar_url: null });
        expect(one('users', { id: 4, name: '\u200b' }).name).toBe('Member 4');
    });
    it('take a document apart as the editor would, and keep its words where they cannot', () => {
        const content = { type: 'doc', content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'one', marks: [{ type: 'link', attrs: { href: EVIL } }] }] },
            { type: 'image', attrs: { src: REF } }, { type: 'image', attrs: { src: 'https://picture.invalid/support/x' } }, { type: 'image', attrs: { src: EVIL } }] };
        const said = JSON.stringify(one('wiki_pages', { content }).content);
        expect(said).toContain(REF);
        expect(said).toContain('one');
        expect(said).not.toMatch(/javascript|picture\.invalid/);
        let nested: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'deep words' }] };
        for (let i = 0; i < 90; i += 1) nested = { type: 'blockquote', content: [nested] };
        expect(JSON.stringify(one('wiki_pages', { content: { type: 'doc', content: [nested] } }).content)).toContain('deep words');
        expect(one('government_motions', { description: 'plain words' }).description).toBe('plain words');
        expect(JSON.parse(String(one('academy_lessons', { content: JSON.stringify(content) }).content)).type).toBe('doc');
    });
    it('empty what cannot be a link, but never a column that must have something', () => {
        expect(one('external_tools', { url: EVIL, icon: 'fa" onclick="x' })).toEqual({ url: '', icon: '' });
        expect(one('external_tools', { url: 'http://old.example/a', icon: 'fa-solid fa-wrench' })).toEqual({ url: 'https://old.example/a', icon: 'fa-solid fa-wrench' });
        expect(one('intel_reports', { evidence_urls: [EVIL, 'https://a.example/'] }).evidence_urls).toEqual(['https://a.example/']);
        expect(one('government_cases', { links: [{ label: 'x', url: EVIL }] }).links).toEqual([{ label: 'x', url: '' }]);
        expect(one('ranks', { id: 1 })).toEqual({ id: 1 });
    });
    it('rebuild the settings: addresses, colours, documents, and never a key', () => {
        const value = { name: 'The \u202eOrg', iconUrl: EVIL, termsOfService: '<p onclick="x">Hi</p><script>1</script>', themeColor: 'url(x)', botToken: 'secret', nested: { apiKey: 'x', websiteUrl: EVIL, note: 'kept' } };
        const out = one('settings', { key: 'brandingConfig', value }).value as Record<string, unknown>;
        expect(JSON.stringify(out)).not.toMatch(/javascript|onclick|script|secret|apiKey|url\(x\)/);
        expect(out).toMatchObject({ iconUrl: '', termsOfService: expect.stringContaining('Hi'), nested: { note: 'kept' } });
    });
    it('take a header only with an address that is one', () => {
        expect(cleanHeader({ sourceOrg: { address: 'long-range.myrsi.org', name: '\u200b' } })).toMatchObject({ sourceOrg: { name: 'long-range' } });
        for (const address of ['', 'x', 'a b.c', "x'); drop table users; --", 5]) expect(cleanHeader({ sourceOrg: { address, name: 'x' } })).toBeNull();
    });
});

describe('the words', () => {
    it('name everything the database can count, and never an id or a column', () => {
        const codes: Record<string, number> = { 'repair:election_reason': 1, 'repair:same_level': 2, retired_right: 3, picture: 4, 'table:sweep_actions': 5, 'leave:blueprint_materials.item_id': 1, 'empty:users.rank_id': 2, 'circle:units.parent_unit_id': 1, 'something:new': 1, 'there:operation_participants': 3, 'there:warehouse_requests': 1 };
        for (const c of Object.keys(LISTS)) codes[`list:${c}`] = 1;
        for (const l of lossLines(codes)) expect(`${l.what} ${l.why}`).not.toMatch(/_|undefined|:/);
        expect(lossLines({ 'leave:users.x': 2, 'leave:users.y': 3 })).toEqual([{ n: 5, what: 'members', why: 'linked record missing', out: true }]);
        expect(countLines({ users: 3, ranks: 0, nothing: 4 })).toEqual([{ table: 'users', what: 'members', n: 3 }]);
    });
    it('say the same of what stays for every file', () => { expect(STAYS[0]).toBe('Sealed cases, statements of closed hearings and classified advisories never leave myrsi.org.'); });
    it('say what an old file does only when it is old', () => {
        const none = { days: 30, early: 0, banned: false, suspended: false, memberLoses: 0, clientChanges: false, settingsLeft: 0, clearances: 0, offices: 0 };
        expect(noteLines(none)).toEqual([]);
        expect(noteLines({ ...none, days: 31 })).toEqual(['This file is 31 days old. People who left or were removed since then will be back.']);
    });
    it('say what makes a server a used one, and how old a file is, as the database does', () => {
        expect(usedWords(3, ['announcements'])).toBe('This server is already in use: 3 members, announcements. An org can only be imported into a new server.');
        expect(usedWords(1, ['announcements', 'units', 'wiki_pages', 'roles', 'ranks', 'users', 'warrants'])).toMatch(/: [^,]+(, [^,]+){5}, other records\. /);
        const text = readFileSync(join(process.cwd(), 'import.sql'), 'utf8');
        const requests = usedWords(1, ['service_requests', 'status_history']);
        expect(requests).toBe('This server has requests. Answer and delete them, then import the org.');
        expect(text).toContain(requests);
        expect(usedWords(2, ['service_requests'])).toContain('already in use: 2 members');
        expect(usedWords(1, ['service_requests', 'announcements'])).toContain('already in use');
        const [before, after] = usedWords(1, ['announcements']).split('announcements');
        for (const words of [before.trim(), after.trim(), oldWords(91).split('91')[1]]) expect(text, words).toContain(words);
    });
    it('hold no em dash', () => { expect(JSON.stringify([WORDS, STAYS])).not.toContain('\u2014'); });
    it('give Postgres\'s own errors words of ours', () => {
        const theirs = 'insert or update on table "users" violates';
        expect(refusalOf('run', { code: 'P0001', message: 'A vote is open.', details: 'vote' })).toEqual({ words: 'A vote is open.', code: 'IMPORT_VOTE' });
        expect(refusalOf('check', { code: 'P0001', message: 'In use.', details: 'in_use:users' }).code).toBe('IMPORT_IN_USE');
        expect(refusalOf('put', { code: 'P0001', message: 'x', details: 'file:order' })).toEqual({ words: WORDS.parts, code: 'IMPORT_PARTS' });
        for (const [code, words] of [['55P03', WORDS.writing], ['40P01', WORDS.writing], ['57014', WORDS.tooLong], ['22P05', WORDS.text], ['25006', WORDS.full], ['23505', WORDS.unexpected]]) expect(refusalOf('run', { code, message: theirs }).words).toBe(words);
    });
});
