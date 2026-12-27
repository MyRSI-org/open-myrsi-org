// Who of ours the plan of an operation of ours names to an org on myrsi.org (lib/link/host.ts, lib/myrsiAlly/people.ts).
import { beforeEach, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const w = vi.hoisted(() => ({ fake: null as unknown, op: {} as Record<string, unknown> }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); w.fake = fake;
    return { supabase: fake.supabase, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/common.js', async (real) => ({ ...(await real<object>()), getSystemRoles: async () => ({ client: { id: 9 } }) }));
vi.mock('../lib/db/platformBanList.js', () => ({ platformBanned: async () => false, forgetPlatformBans: () => undefined }));
vi.mock('../lib/db/ops.js', async (real) => ({ ...(await real<object>()), getFullOperationDetails: async () => w.op }));
vi.mock('../lib/db/opTextLinks.js', async (real) => ({ ...(await real<object>()), projectOperationTexts: async () => {} }));
vi.mock('../lib/link/share.js', async (real) => ({ ...(await real<object>()), ourCeiling: async () => 5 }));
import { operationFor, planForAlly } from '../lib/link/host';
import { ORG } from '../lib/link/store';

const A = 'a0000000-0000-4000-8000-0000000000a1', OP = 'e0000000-0000-4000-8000-0000000000e1';
const fake = () => w.fake as FakePostgrest;
const role = (...names: string[]) => ({ id: 5, role_permissions: names.map((name) => ({ permission: { name } })) });
const member = (id: number, level: number, more = {}) => ({
    id, organization_id: ORG, name: `Name ${id}`, rsi_handle: `Pilot_${id}`, discord_id: `10000000${id}`, role_id: 5, deleted_at: null, departed_at: null, clearance_reviewed_at: null,
    role: role('operations:view'), clearance_level: { id: 1, level, name: 'x', description: null }, limiting_markers: [{ marker: { id: 7 } }], ...more,
});
const partner = { id: A, channels: { operations: true }, outbound_max_clearance: 5 };
const namesIn = (snapshot: unknown) => [...new Set(JSON.stringify(snapshot).match(/Pilot_\d/g) ?? [])].sort();

beforeEach(() => {
    fake().reset();
    w.op = {
        id: OP, organizationId: ORG, name: 'Run', type: 'Mixed', status: 'Scheduled', isSpecial: false, clearanceLevel: 2, limitingMarkers: [{ id: 7, name: 'Own', code: 'OWN' }], ownerId: 1,
        participants: [2, 3, 4, 5, 6].map((userId) => ({ userId, isReady: false, rsvpStatus: 'Accepted' })),
    };
    fake().tables = {
        operations: [{ id: OP, organization_id: ORG, joint_version: 3 }], operation_federated_orgs: [{ organization_id: ORG, operation_id: OP, peer_id: A, accepted: true, invited_at: 'x', accepted_at: 'x' }],
        operation_limiting_markers: [], operation_allied_participants: [], member_profiles: [], organization_bans: [], government_positions: [],
        // 1 leads it, 2 may read it, 3 lost the level, 4 the marker, 5 operations; 6 runs all of them
        users: [member(1, 2), member(2, 2), member(3, 1), member(4, 2, { limiting_markers: [] }), member(5, 2, { role: role() }), member(6, 0, { role: role('operations:view', 'operations:manage'), limiting_markers: [] })],
    };
});

it('whoever leads it or is on its roster and may still read it here, and nobody else', async () => {
    const plan = await planForAlly(OP, partner);
    expect(namesIn(plan?.snapshot)).toEqual(['Pilot_1', 'Pilot_2', 'Pilot_6']);
    expect(plan?.names.sort()).toEqual([1, 2, 6]);
});
it('one who leads it reads it at any level, but not without operations', async () => {
    fake().tables.users = [member(1, 0)];
    expect((await planForAlly(OP, partner))?.snapshot.owner).toEqual({ id: 0, name: 'Pilot_1' });
    fake().tables.users = [member(1, 2, { role: role() })];
    expect((await planForAlly(OP, partner))?.snapshot.owner).toEqual({ id: 0, name: 'Command' });
});
it('while somebody cannot be judged it waits, and does not go without them', async () => {
    fake().failOn('office_grant_policy', 1);
    await expect(planForAlly(OP, partner)).rejects.toThrow();
    expect(namesIn((await planForAlly(OP, partner))?.snapshot)).toEqual(['Pilot_1', 'Pilot_2', 'Pilot_6']);
});
it('a partner with a server of its own is told as before', async () => {
    const { snapshot } = await operationFor(OP, { id: A, channels: { operations: true }, outboundMaxClearance: 5 } as never);
    expect(namesIn(snapshot)).toEqual(['Pilot_1', 'Pilot_2', 'Pilot_3', 'Pilot_4', 'Pilot_5', 'Pilot_6']);
});
