// What another org's server says, as it is kept and drawn, and which partner this server calls itself.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown, asked: [] as string[] }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); h.fake = fake;
    return { supabase: fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/ssrfGuard.js', async (real) => ({ ...(await real<object>()), safeShardFetch: async (url: string) => { h.asked.push(url); throw new Error('no line'); } }));
import { foundFrom } from '../lib/myrsiAlly/desk';
import { skippedWords } from '../lib/myrsiAlly/intel';
import { personRef } from '../lib/myrsiAlly/ops';
import { inviteCodeOf, linksFrom, wordsFrom } from '../lib/myrsiAlly/pairs';
import { rollOf } from '../lib/myrsiAlly/roll';
import { isMyrsi } from '../lib/myrsiAlly/store';
import { linkRound, syncNow } from '../lib/link/engine';
import { listPartners, ourCard } from '../lib/link/partners';
import { ORG } from '../lib/link/store';

const fake = () => h.fake as FakePostgrest;
const A = 'a0000000-0000-4000-8000-0000000000a1';
beforeEach(() => { fake().reset(); h.asked.length = 0; });

describe('links', () => {
    it('an address is built from an id, and a page of theirs passes as any other', () => {
        expect(linksFrom({ rsi: 'LYRA', discord: 'AbC123', web: 'https://lyra.example.org/x', focus: ['Cargo', '<b>Mining</b>', 7, 'More'] })).toEqual({ rsi: 'LYRA', discord: 'AbC123', web: 'https://lyra.example.org/x', focus: ['Cargo', 'Mining'] });
    });
    it.each([['javascript:alert(1)'], ['http://lyra.example.org'], ['https://user:pw@lyra.example.org@x'], ['//x'], [7]])('no link: %s', (web) => { expect(linksFrom({ web }).web).toBeUndefined(); });
    it.each([['../../x'], ['a b'], ['x"onclick'], ['https://discord.gg/x'], [{}]])('no id: %s', (id) => { expect(linksFrom({ rsi: id, discord: id })).toEqual({ focus: [] }); });
    it.each([[null], [undefined], ['x'], [[]]])('nothing from %s', (raw) => { expect(linksFrom(raw)).toEqual({ focus: [] }); });
});

describe('a search', () => {
    const org = { id: A, name: 'Lyra', description: '<img src=x>Hauling', focus: ['Cargo'], recruitment: 'Open', members: 12, rsi: 'LYRA', discord: null, web: null };
    it('an org as it is shown', () => { expect(foundFrom(org)).toEqual({ ...org, description: 'Hauling' }); });
    it.each([['no id', { ...org, id: 'x' }], ['no name', { ...org, name: ' \u202e ' }], ['a list', []], ['nothing', null]])('left out: %s', (_what, raw) => { expect(foundFrom(raw)).toBeNull(); });
    it('a number of members that is none is not shown', () => { for (const members of [-1, 1.5, '12', Infinity]) expect(foundFrom({ ...org, members })?.members).toBeNull(); });
});

it('a message keeps its lines and pictures, and nothing turns a line round, hides or is cut in half', () => {
    expect(wordsFrom('<script>x</script> **a** \u{1F680}\r\n  b \u202Ec\u200B\n\n\n\nd\0', 4_000)).toBe('x **a** \u{1F680}\nb c\n\nd');
    expect(wordsFrom(`${'z'.repeat(9)}\u{1F680}`, 10)).toBe('z'.repeat(9));
    for (const raw of ['', ' \n ', '\u202e', 7, null, undefined]) expect(wordsFrom(raw, 10)).toBe('');
});
it('an invitation: a whole code, alone or at the end of an address', () => {
    const code = 'Ab-_'.repeat(10) + 'xyz';
    for (const raw of [code, ` ${code}\n`, `https://myrsi.org/ally/${code}`, `https://x.example.org/#${code}`]) expect(inviteCodeOf(raw), raw).toBe(code);
    for (const raw of ['', code.slice(1), `${code}1`, `${code}/x`, 7, null, undefined, { code }]) expect(inviteCodeOf(raw), String(raw)).toBeNull();
});
it('what is kept out is said in one line, however many codes there are', () => {
    expect(skippedWords(new Map())).toBeNull();
    expect(skippedWords(new Map([['a', 'NOFORN'], ['b', 'NOFORN'], ['c', '']]))).toBe('2 held back: unknown caveat NOFORN. 1 held back: above the level accepted');
    expect(skippedWords(new Map(Array.from({ length: 9 }, (_, i) => [String(i), `C${i}`])))).toBe('9 held back: unknown caveat C0, C1, C2, C3, C4');
});
it('a member on an operation is a word that is another for every partner and every operation', () => {
    const refs = [personRef(A, 'op1', 1), personRef(A, 'op1', 2), personRef(A, 'op2', 1), personRef('b', 'op1', 1)];
    expect(new Set(refs).size).toBe(4);
    for (const r of refs) expect(r).toMatch(/^[0-9a-f]{64}$/);
    expect(personRef(A, 'op1', 1)).toBe(refs[0]);
});
it('our own yes stands apart in the list until it is confirmed', () => {
    const row = { id: A, status: 'Active' as const, asked_by_us: false, share_version: 2, share_hash: '1'.repeat(64), their_version: 0, their_hash: null, revoked_at: null };
    expect([rollOf([row] as never, new Set([A]))[0][1], rollOf([row] as never, new Set())[0][1]]).toEqual(['answering', 'active']);
});

describe('a partner on myrsi.org', () => {
    const row = (more = {}) => ({ id: A, organization_id: ORG, label: 'Lyra', base_url: `myrsi:${A}`, via: 'myrsi', status: 'Active', channels: { reports: true, operations: true }, outbound_max_clearance: 0, inbound_max_clearance: 0, pairing_state: 'active', outbound_key_enc: 'x', sync_next_attempt_at: null, ...more });
    it('is told apart by its address alone', () => { expect([isMyrsi(row()), isMyrsi({ base_url: 'https://myrsi.example.org' }), isMyrsi({}), isMyrsi({ base_url: null })]).toEqual([true, false, false, false]); });
    it('is never called by the line between two servers, whatever its row holds', async () => {
        fake().tables = { alliance_peers: [row()], organizations: [{ id: ORG, features: {} }], settings: [], mirrored_operations: [], operation_federated_orgs: [] };
        await linkRound();
        await expect(syncNow(A)).rejects.toThrow();
        expect(h.asked).toEqual([]);
    });
    it('is in the list with the rest', async () => {
        fake().tables = { alliance_peers: [row()], settings: [] };
        expect((await listPartners(await ourCard())).map((p) => p.id)).toEqual([A]);
    });
});
