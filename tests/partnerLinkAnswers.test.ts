// Our members' answers on a partner's operation reach it in the end: what it did not take is said again, and only that.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown, calls: [] as Array<{ path: string; body?: Record<string, unknown> }>, answer: (_path: string): { ok: boolean; status: number; body: unknown } | null => ({ ok: true, status: 200, body: { ok: true } }) }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); h.fake = fake;
    // The shared fake knows no upsert
    const from = (table: string) => Object.assign(fake.supabase.from(table) as object, { upsert: async (row: Record<string, unknown>, o: { onConflict: string }) => {
        const all = fake.tables[table] ??= [];
        const same = all.find((r) => o.onConflict.split(',').every((c) => r[c] === row[c]));
        if (same) Object.assign(same, row); else all.push({ ...row });
        return { error: null };
    } });
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/link/store.js', async (original) => ({
    ...await original<typeof import('../lib/link/store')>(),
    callPartner: async (_partner: string, path: string, init?: { body?: Record<string, unknown> }) => { h.calls.push({ path, body: init?.body }); return h.answer(path); },
}));
vi.mock('../lib/link/people.js', () => ({ shownPeople: async (ids: number[]) => new Map(ids.map((id) => [id, { label: `Pilot ${id}`, handle: `pilot_${id}` }])) }));

import { acceptOperation, answerOperation, declineOperation, forgetRounds, owesAnswers, sendAnswersAgain, unsentTo, withdrawAnswer } from '../lib/link/guest';
import { REFUSED_WORDS, forgetRuns, linkRound, syncNow } from '../lib/link/engine';
import { KEY_LOST_WORDS } from '../lib/link/store';
import { cardForPartners } from '../lib/link/partners';
import { forgetPace } from '../lib/link/state';
import { readLink } from '../lib/link/reads';
import { THE_ORG_ID } from '../lib/installation';
import { cache } from '../lib/cache';

const fake = () => h.fake as FakePostgrest;
const OTHER = 'b0000000-0000-4000-8000-0000000000b1';
const HOST = 'a0000000-0000-4000-8000-0000000000a1', OP = 'c0000000-0000-4000-8000-0000000000c1';
const me = { id: 7, permissions: ['operations:view'] };
const peer = { label: 'Host', peer_org_name: null, status: 'Active', pairing_state: 'active' };
const yes = { ok: true, status: 200, body: { ok: true } };
const rsvps = () => h.calls.filter((c) => c.path.endsWith('/rsvp')).map((c) => c.body);
const answers = () => fake().tables.mirrored_operation_participation;

beforeEach(() => {
    fake().reset(); cache.clear(); forgetRounds(); forgetRuns(); h.calls = []; h.answer = () => yes;
    fake().tables = {
        app_settings: [], organizations: [{ id: THE_ORG_ID, features: {} }],
        alliance_peers: [{ id: HOST, organization_id: THE_ORG_ID, status: 'Active', channels: { operations: true }, sync_health: 'healthy', sync_alert: null, sync_next_attempt_at: null }],
        mirrored_operations: [{ id: OP, organization_id: THE_ORG_ID, host_peer_id: HOST, version: 1, accepted: true, revoked_at: null, invited_at: '2949-01-01T00:00:00Z', snapshot_updated_at: null, snapshot: { name: 'Run', status: 'Scheduled', alliedParticipants: [] }, peer }],
        mirrored_operation_participation: [],
    };
});

describe('our answers on a partner\'s operation', () => {
    it.each([['too many calls', () => ({ ok: false, status: 429, body: null })], ['trouble of its own', () => ({ ok: false, status: 503, body: null })], ['no line at all', () => { throw new Error('reset'); }]])('one lost to %s is said again, once', async (_what, trouble) => {
        h.answer = trouble;
        expect(await answerOperation(OP, me, { answer: 'Accepted' })).toEqual({ told: false });
        expect(answers()).toHaveLength(1);
        expect(unsentTo(HOST)).toBe(true);
        h.answer = () => yes; h.calls = [];
        await sendAnswersAgain(HOST, false);
        expect(rsvps()).toMatchObject([{ remoteUserHandle: 'pilot_7', displayName: 'Pilot 7', rsvpStatus: 'Accepted' }]);
        expect(owesAnswers(HOST)).toBe(false);
        await sendAnswersAgain(HOST, false);
        expect(rsvps()).toHaveLength(1);
    });
    it('a lost withdrawal too, though nothing of it is kept here', async () => {
        await answerOperation(OP, me, { answer: 'Accepted' });
        h.answer = () => ({ ok: false, status: 429, body: null });
        expect(await withdrawAnswer(OP, me)).toEqual({ told: false });
        expect(answers()).toHaveLength(0);
        h.answer = () => yes; h.calls = [];
        await sendAnswersAgain(HOST, false);
        expect(rsvps()).toEqual([{ v: 1, op_id: OP, remoteUserHandle: 'pilot_7', removed: true }]);
    });
    it('a plain no is an answer, and is not asked again and again', async () => {
        h.answer = () => ({ ok: false, status: 403, body: null });
        await answerOperation(OP, me, { answer: 'Accepted' });
        expect(unsentTo(HOST)).toBe(false);
    });
    it('after a restart, what the host already lists is not sent, and what it lists without us is taken off', async () => {
        fake().tables.mirrored_operations[0].snapshot = { name: 'Run', status: 'Scheduled', alliedParticipants: [
            { remoteUserHandle: 'pilot_7', displayName: 'Pilot 7', shipText: null, rsvpStatus: 'Accepted', isReady: false }, { remoteUserHandle: 'pilot_9', displayName: 'Pilot 9', rsvpStatus: 'Accepted' }] };
        fake().tables.mirrored_operation_participation = [{ organization_id: THE_ORG_ID, mirror_op_id: OP, user_id: 7, rsvp_status: 'Accepted', ship_text: null, is_ready: false }];
        await sendAnswersAgain(HOST, false);
        expect(rsvps()).toEqual([{ v: 1, op_id: OP, remoteUserHandle: 'pilot_9', removed: true }]);
    });
});

describe('a partner whose server refuses us', () => {
    it('is said to, when even its card is shut', async () => {
        h.answer = () => ({ ok: false, status: 403, body: { error: 'forbidden' } });
        await syncNow(HOST);
        expect(fake().tables.alliance_peers[0].sync_alert).toBe(REFUSED_WORDS);
    });
    it('is not when only a channel is', async () => {
        h.answer = (path) => (path.endsWith('/profile') ? { ok: true, status: 200, body: { v: 1, name: 'Host' } } : { ok: false, status: 403, body: null });
        await syncNow(HOST);
        expect(fake().tables.alliance_peers[0].sync_alert).not.toBe(REFUSED_WORDS);
    });
});

describe('who answers an invitation for the org', () => {
    const asked = (...more: string[]) => ({ id: 7, permissions: ['operations:view', ...more] });
    beforeEach(() => { fake().tables.mirrored_operations[0].accepted = false; h.answer = () => ({ ok: true, status: 200, body: JSON.stringify({ v: 1, op_id: OP, version: 2, snapshot: { name: 'Run', status: 'Scheduled' } }) }); });
    const list = async (v: ReturnType<typeof asked>) => ((await readLink('link_operations', v, () => undefined)).linkOperations as unknown[]).length;
    it.each(['operations:manage', 'alliance:manage'])('%s sees it and says yes', async (perm) => {
        expect(await list(asked(perm))).toBe(1);
        await acceptOperation(OP, asked(perm));
        expect(fake().tables.mirrored_operations[0].accepted).toBe(true);
    });
    it('anybody else neither sees it nor answers, and cannot take the org off one it is on', async () => {
        expect(await list(asked())).toBe(0);
        await expect(acceptOperation(OP, asked())).rejects.toMatchObject({ httpStatus: 403 });
        fake().tables.mirrored_operations[0].accepted = true;
        await expect(declineOperation(OP, asked('alliance:view'))).rejects.toMatchObject({ httpStatus: 403 });
        expect(h.calls).toEqual([]);
        expect(fake().tables.mirrored_operations).toHaveLength(1);
    });
    it('with an org on myrsi.org it goes by our switch for joint operations: off, neither the list nor the page has one', async () => {
        const p: Record<string, unknown> = { status: 'Active', pairing_state: 'paired', label: 'Lyra', base_url: 'myrsi:x', channels: { operations: true } };
        fake().tables.mirrored_operations[0].peer = p;
        expect(await list(asked('operations:manage'))).toBe(1);
        p.channels = { operations: false };
        expect(await list(asked('operations:manage'))).toBe(0);
        await expect(acceptOperation(OP, asked('operations:manage'))).rejects.toMatchObject({ httpStatus: 404 });
    });
    it('looking after partners opens no operation above one\'s level', async () => {
        fake().tables.mirrored_operations[0].snapshot = { name: 'Run', status: 'Scheduled', clearanceLevel: 3 };
        expect(await list(asked('alliance:manage'))).toBe(0);
        await expect(acceptOperation(OP, asked('alliance:manage'))).rejects.toMatchObject({ httpStatus: 404 });
    });
});

describe('a saved key that cannot be opened', () => {
    const lost = 'enc:v1:nothing-this-server-can-open';
    beforeEach(() => { fake().tables.alliance_peers[0].outbound_key_enc = lost; });
    it('is said to whoever presses Sync now, and on the partner', async () => {
        await expect(syncNow(HOST)).rejects.toMatchObject({ message: KEY_LOST_WORDS });
        expect(fake().tables.alliance_peers[0].sync_alert).toBe(KEY_LOST_WORDS);
        expect(h.calls).toEqual([]);
    });
    it('by the round too, which goes on with the other partners', async () => {
        fake().tables.alliance_peers.push({ ...fake().tables.alliance_peers[0], id: OTHER, outbound_key_enc: 'a key kept as it is' });
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        try { await linkRound(); vi.setSystemTime(Date.now() + 10 * 60_000); await linkRound(); } finally { vi.useRealTimers(); }
        expect(fake().tables.alliance_peers.map((p) => p.sync_alert ?? null)).toEqual([KEY_LOST_WORDS, null]);
        expect(h.calls.length).toBeGreaterThan(0);
    });
});

describe('what a partner shows us', () => {
    const shares = async () => (await readLink('link_partner_shares', me, () => HOST)).linkShares;
    beforeEach(() => { forgetPace(); fake().tables.alliance_peer_directory_cache = []; });
    it.each([['no line', () => { throw new Error('reset'); }], ['trouble of its own', () => ({ ok: false, status: 503, body: null })]])('with %s and nothing held, nobody can say', async (_what, trouble) => {
        h.answer = trouble;
        expect(await shares()).toEqual({ roster: null, fleet: null, unread: ['roster', 'fleet'] });
    });
    it.each([['no id', undefined, 400], ['an id of no shape', 'nobody', 400], ['a partner that is not here', OTHER, 404]])('%s is refused in words, and nobody is asked', async (_what, id, httpStatus) => {
        await expect(readLink('link_partner_shares', me, () => id)).rejects.toMatchObject({ httpStatus, message: expect.any(String) });
        await expect(readLink('link_partner_talk', { ...me, permissions: ['alliance:manage'] }, () => id)).rejects.toMatchObject({ httpStatus, message: expect.any(String) });
        expect(h.calls).toEqual([]);
    });
    it('a plain no is a no', async () => {
        h.answer = () => ({ ok: false, status: 403, body: null });
        expect(await shares()).toEqual({ roster: null, fleet: null, unread: [] });
    });
    it('and what we held stays while it does not answer', async () => {
        fake().tables.alliance_peer_directory_cache = [{ organization_id: THE_ORG_ID, peer_id: HOST, roster: { memberCount: 1, members: [{ name: 'Ada' }] }, fleet: null, synced_at: '2020-01-01T00:00:00Z' }];
        h.answer = () => { throw new Error('reset'); };
        expect(await shares()).toMatchObject({ roster: { members: [{ name: 'Ada' }] }, fleet: null, unread: ['fleet'] });
    });
});

it('our card goes out without the Discord contact an older version saved', async () => {
    fake().tables.settings = [{ organization_id: THE_ORG_ID, key: 'allianceSelfProfile', value: { orgName: 'Us', contactDiscord: 'somebody', directoryVisible: true } }];
    expect(JSON.parse(JSON.stringify(await cardForPartners()))).toEqual({ orgName: 'Us', directoryVisible: true });
});

describe('an operation of a partner needs both modules', () => {
    const lead = { id: 7, permissions: ['operations:view', 'operations:manage', 'alliance:view'] };
    const off = (key: string) => { fake().tables.organizations[0].features = { [key]: { enabled: false } }; };
    it.each([['accept', () => acceptOperation(OP, lead)], ['decline', () => declineOperation(OP, lead)], ['answer', () => answerOperation(OP, lead, { answer: 'Accepted' })], ['withdraw', () => withdrawAnswer(OP, lead)]])('with Operations off, no %s, and nothing is sent', async (_what, act) => {
        off('operations');
        await expect(act()).rejects.toMatchObject({ message: 'Operations is switched off.' });
        expect(h.calls).toEqual([]);
        expect(answers()).toEqual([]);
    });
    it.each(['link_operations', 'link_operation'] as const)('with Alliances off, %s is refused', async (subset) => {
        off('alliances');
        await expect(readLink(subset, lead, () => OP)).rejects.toMatchObject({ message: 'This module is not enabled for this organization.' });
    });
});
