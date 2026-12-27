// Who may do what with partners, and what a partner's key opens.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); h.fake = fake;
    return { supabase: fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
import { CLIENT_DENIED_NAMESPACES, PROTECTED_PREFIXES, RETIRED_ACTION_WORDS, fullPermissionMap } from '../api/services';
import { allianceActions } from '../api/actions/alliances';
import { RETIRED_SUBSETS, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } from '../api/query';
import { GONE_ACTIONS, GONE_SUBSETS, GONE_WORDS } from '../lib/link/gone';
import { keyMark } from '../lib/link/crypto';
import { partnerOfKey } from '../lib/link/partners';
import { pushed, takenBack } from '../lib/link/guest';
import { THE_ORG_ID } from '../lib/installation';

const fake = () => h.fake as FakePostgrest;
const A = 'a0000000-0000-4000-8000-0000000000a1', B = 'b0000000-0000-4000-8000-0000000000b1', OP = 'c0000000-0000-4000-8000-0000000000c1';

describe('our side', () => {
    it('what opens, changes or ends a line to another server is a signer\'s; nothing is a client\'s', () => {
        const need: Record<string, string> = {
            new_code: 'alliance:sign', add_partner: 'alliance:sign', connect_partner: 'alliance:sign', change_partner: 'alliance:sign', end_partner: 'alliance:sign', forget_partner: 'alliance:sign',
            save_card: 'alliance:manage', sync_partner: 'alliance:manage', accept_operation: 'operations:view', decline_operation: 'operations:view', answer_operation: 'operations:view', withdraw_answer: 'operations:view',
            find_orgs: 'alliance:sign', ask_org: 'alliance:sign', answer_org: 'alliance:sign', resume_org: 'alliance:sign', resume_orgs: 'alliance:sign',
            say_to_org: 'alliance:manage', read_messages: 'alliance:manage', add_ally_note: 'alliance:manage', drop_ally_note: 'alliance:manage',
        };
        expect(Object.keys(allianceActions).sort()).toEqual(Object.keys(need).map((k) => `alliance:${k}`).sort());
        for (const [k, p] of Object.entries(need)) expect(fullPermissionMap[`alliance:${k}`], k).toBe(p);
        expect(PROTECTED_PREFIXES).toContain('alliance:');
        expect([...CLIENT_DENIED_NAMESPACES]).toContain('alliance:');
    });
    it('the reads ask for a permission and the module, and none is a client\'s', () => {
        const need = { link_partners: 'alliance:view', link_partner_shares: 'alliance:view', link_partner_talk: 'alliance:manage', link_operations: 'operations:view', link_operation: 'operations:view' } as const;
        for (const [k, p] of Object.entries(need)) {
            expect(SUBSET_REQUIRED_PERMISSION[k], k).toBe(p);
            expect(SUBSET_REQUIRED_FEATURE[k], k).toBe(p === 'operations:view' ? 'operations' : 'alliances');
            expect([...SUBSET_DENIED_TO_CLIENTS], k).toContain(k);
        }
    });
    it('what needs two orgs in one database is refused in words, and has no door left', () => {
        for (const a of Object.keys(GONE_ACTIONS)) { expect(RETIRED_ACTION_WORDS[a], a).toBe(GONE_WORDS); expect(fullPermissionMap[a], a).toBeUndefined(); }
        for (const k of Object.keys(GONE_SUBSETS)) expect(JSON.stringify((RETIRED_SUBSETS as Record<string, unknown>)[k]), k).toContain(GONE_WORDS);
    });
});

describe('a partner\'s key', () => {
    const key = 'ak_the-key-of-partner-a';
    const row = (more = {}) => ({ id: 'k1', organization_id: THE_ORG_ID, key_hash: keyMark(key), scopes: ['alliance'], revoked_at: null, expires_at: null, ...more });
    const partner = (more = {}) => ({ id: A, organization_id: THE_ORG_ID, inbound_key_id: 'k1', status: 'Active', channels: { operations: true }, outbound_max_clearance: 1, sync_health: 'healthy', ...more });
    beforeEach(() => { fake().reset(); fake().tables = { api_keys: [row()], alliance_peers: [partner()] }; });
    it('says which partner is calling', async () => { expect(await partnerOfKey(key)).toMatchObject({ id: A, outboundMaxClearance: 1 }); });
    it.each([
        ['another key', () => {}, 'ak_another'], ['none', () => {}, undefined], ['a list', () => {}, [key]], ['one far too long', () => {}, 'x'.repeat(201)],
        ['one revoked', () => { fake().tables.api_keys = [row({ revoked_at: '2949-01-01' })]; }, key],
        ['one run out', () => { fake().tables.api_keys = [row({ expires_at: '2020-01-01' })]; }, key],
        ['one for the outside feed', () => { fake().tables.api_keys = [row({ scopes: ['feed'] })]; }, key],
        ['one with no scope', () => { fake().tables.api_keys = [row({ scopes: null })]; }, key],
        ['one of a partner we parted with', () => { fake().tables.alliance_peers = [partner({ status: 'Dissolved' })]; }, key],
    ])('%s opens nothing', async (_what, change, asked) => { change(); expect(await partnerOfKey(asked)).toBeNull(); });
    it('a read that fails is an error, never a stranger and never a partner', async () => {
        fake().failOn('api_keys', 1);
        await expect(partnerOfKey(key)).rejects.toThrow();
    });
});

describe('a partner speaks for its own operations', () => {
    beforeEach(() => {
        fake().reset();
        fake().tables = {
            alliance_peers: [A, B].map((id) => ({ id, organization_id: THE_ORG_ID, status: 'Active', channels: { operations: true } })),
            mirrored_operations: [{ id: OP, organization_id: THE_ORG_ID, host_peer_id: A, version: 3, accepted: true, revoked_at: null, snapshot: { name: 'Old' } }],
        };
    });
    const copy = () => fake().tables.mirrored_operations[0];
    const say = (version: number, name: string, event = 'full') => ({ v: 1, op_id: OP, version, event, snapshot: { name } });
    it('its own news is taken when it is newer, and only then', async () => {
        await pushed(A, say(3, 'Same')); expect(copy()).toMatchObject({ version: 3, snapshot: { name: 'Old' } });
        await pushed(A, say(4, 'New')); expect(copy()).toMatchObject({ version: 4, snapshot: { name: 'New' } });
    });
    it('another partner\'s is not, whatever it says', async () => {
        await pushed(B, say(99, 'Mine now')); await pushed(B, say(99, 'x', 'cancel')); await takenBack(B, { op_id: OP });
        expect(copy()).toMatchObject({ host_peer_id: A, version: 3, revoked_at: null, snapshot: { name: 'Old' } });
    });
    it('nobody\'s news is while joint operations are off with them; what is taken back still goes', async () => {
        fake().tables.alliance_peers[0].channels = { operations: false };
        await pushed(A, say(4, 'New'));
        expect(copy()).toMatchObject({ version: 3, revoked_at: null });
        await takenBack(A, { op_id: OP });
        expect(copy()).toMatchObject({ version: 3, revoked_at: expect.any(String), snapshot: null });
    });
    it('what is taken back keeps nothing, and later news does not fill it again', async () => {
        await pushed(A, say(4, 'x', 'cancel'));
        await pushed(A, say(5, 'Back'));
        expect(copy()).toMatchObject({ revoked_at: expect.any(String), snapshot: null });
    });
});
