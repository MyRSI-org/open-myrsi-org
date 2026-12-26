// The row-store fake of the service client (./upliftRowStore) seeded with TWO orgs, so every notice's tenant and every
// resolve's scope can be told apart, plus the pieces each test file's vi.mock factories hand out.
//   - `fakeNotify`: one `notifications` row per recipient (the `{ users }` audience less `excludeUserIds`), every input kept;
//   - `fakeResolve`: closes the matching OPEN action rows (org, source, sourceId, `types` when named, the member's own on
//     scope self), every input kept;
//   - `holdersOf` / `holdsPermission`: the permission-holder lookups, per org, read off each member's grants through the
//     ladder (alliance:view <- alliance:manage, alliance:sign), the org's system Client role never holding anything;
//     every lookup's org lands in `holderCalls`;
//   - `membersOnRoles`: liveMembersOnRoles, off the users table.
// Seeded: ORG_A (the requester, "us") and ORG_B (the target, "them"), each with its own system Client role, members, a
// listed directory profile under a display name the generic test hunts for, and an organizations row.
import { makeRowStore, type RowStore, type Row } from './upliftRowStore';
import type { NotifyInput, NotifyResult, ResolveInput } from '../../lib/db/notifications';

export const ORG_A = '11111111-1111-4111-8111-111111111111';
export const ORG_B = '22222222-2222-4222-8222-222222222222';
export const ORG_NAMES = { [ORG_A]: 'Crimson Wing Collective', [ORG_B]: 'Azure Lantern Syndicate' } as const;
export const ROLE = { clientA: 1, clientB: 2, memberA: 7, memberB: 8, diplomacyB: 30 } as const;
export const U = {
    aSender: 101, aSigner: 102, aClient: 103,
    bSigner: 201, bSigner2: 202, bManager: 203, bViewer: 204, bClaimer: 205, bClient: 206, bRoleNoView: 207,
} as const;

type Grant = 'alliance:view' | 'alliance:manage' | 'alliance:sign';

export const world = {
    store: null as unknown as RowStore,
    notifies: [] as NotifyInput[],
    resolves: [] as ResolveInput[],
    broadcasts: [] as Array<{ org: string; event: string; payload: Record<string, unknown> }>,
    /** Each member's own grants (the ladder applied at lookup). */
    grants: {} as Record<number, Grant[]>,
    /** The org every holder lookup was asked about, in order. */
    holderCalls: [] as Array<{ org: string; permission: string }>,
    /** The spine down: every notify and every resolve throws. */
    spineDown: false,
};

let nextNotification = 1;

const member = (id: number, org: string, roleId: number, name: string): Row => ({
    id, organization_id: org, role_id: roleId, name, deleted_at: null,
});

const profile = (org: string): Row => ({
    organization_id: org, display_name: ORG_NAMES[org as keyof typeof ORG_NAMES], is_listed: true, accepts_diplomatic_messages: true,
});

/** A fresh world. */
export function resetAllianceWorld(): RowStore {
    const store = makeRowStore({
        users: [
            member(U.aSender, ORG_A, ROLE.memberA, 'Cmdr Halvorsen'), member(U.aSigner, ORG_A, ROLE.memberA, 'Envoy Okafor'),
            member(U.aClient, ORG_A, ROLE.clientA, 'Client Ruiz'),
            member(U.bSigner, ORG_B, ROLE.memberB, 'Marshal Petrov'), member(U.bSigner2, ORG_B, ROLE.memberB, 'Warden Asante'),
            member(U.bManager, ORG_B, ROLE.memberB, 'Liaison Moreau'), member(U.bViewer, ORG_B, ROLE.diplomacyB, 'Attache Lindqvist'),
            member(U.bClaimer, ORG_B, ROLE.memberB, 'Courier Tanaka'), member(U.bClient, ORG_B, ROLE.clientB, 'Client Novak'),
            member(U.bRoleNoView, ORG_B, ROLE.diplomacyB, 'Cadet Ibsen'),
        ],
        roles: [
            { id: ROLE.clientA, organization_id: ORG_A, name: 'Client' }, { id: ROLE.memberA, organization_id: ORG_A, name: 'Member' },
            { id: ROLE.clientB, organization_id: ORG_B, name: 'Client' }, { id: ROLE.memberB, organization_id: ORG_B, name: 'Member' },
            { id: ROLE.diplomacyB, organization_id: ORG_B, name: 'Diplomats' },
        ],
        organizations: [{ id: ORG_A, slug: 'crimson' }, { id: ORG_B, slug: 'azure' }],
        org_directory_profiles: [profile(ORG_A), profile(ORG_B)],
        org_alliances: [],
        diplomatic_events: [],
        diplomatic_messages: [],
        diplomatic_conversation_claims: [],
        diplomatic_reads: [],
        organization_bans: [],
        settings: [],
        api_keys: [],
        trusted_intel_feeds: [],
        notifications: [],
        diplomatic_health_ratings: [],
        alliance_sharing: [],
    });
    world.store = store;
    world.notifies = [];
    world.resolves = [];
    world.broadcasts = [];
    world.holderCalls = [];
    world.spineDown = false;
    world.grants = {
        [U.aSender]: ['alliance:manage'],
        [U.aSigner]: ['alliance:manage', 'alliance:sign'],
        [U.aClient]: ['alliance:manage', 'alliance:sign'],
        [U.bSigner]: ['alliance:manage', 'alliance:sign'],
        [U.bSigner2]: ['alliance:manage', 'alliance:sign'],
        [U.bManager]: ['alliance:manage'],
        [U.bViewer]: ['alliance:view'],
        [U.bClaimer]: ['alliance:view'],
        [U.bClient]: ['alliance:manage', 'alliance:sign'],
        [U.bRoleNoView]: [],
    };
    return store;
}

const clientRoleOf = (org: string): number => (org === ORG_A ? ROLE.clientA : ROLE.clientB);

/** Who holds `permission` in `org` by the ladder: live, in the org, never on its system Client role. */
const holding = (org: string, permission: string): number[] => world.store.tables.users
    .filter((u) => u.organization_id === org && u.deleted_at === null && u.role_id !== clientRoleOf(org))
    .filter((u) => {
        const g = world.grants[u.id as number] ?? [];
        return permission === 'alliance:view' ? g.length > 0 : g.includes(permission as Grant);
    })
    .map((u) => u.id as number)
    .sort((a, b) => a - b);

/** Members of `org` with an active ban (un-lifted, no expiry or one still ahead): the excludeBanned rule. */
const activelyBanned = (org: string): Set<number> => new Set((world.store.tables.organization_bans ?? [])
    .filter((b) => b.organization_id === org && b.lifted_at == null && (b.expires_at == null || Date.parse(b.expires_at as string) > Date.now()))
    .map((b) => b.user_id as number));
/** A permanent ban on one member (organization_bans), as lib/db/bans.ts createBan leaves it: they stay live and on their role. */
export const banPermanently = (org: string, userId: number) => {
    (world.store.tables.organization_bans ||= []).push({ id: `ban-${userId}`, organization_id: org, user_id: userId, lifted_at: null, expires_at: null });
};

/** The usersHoldingPermission mock (honouring excludeBanned, as the real one does). */
export const holdersOf = async (org: string, permission: string, opts: { excludeBanned?: boolean } = {}) => {
    world.holderCalls.push({ org, permission });
    const banned = opts.excludeBanned === true ? activelyBanned(org) : new Set<number>();
    return { ids: holding(org, permission).filter((id) => !banned.has(id)), saturated: false };
};
/** The userHoldsPermission mock (honouring excludeBanned). */
export const holdsPermission = async (org: string, userId: number, permission: string, opts: { excludeBanned?: boolean } = {}) =>
    holding(org, permission).includes(userId) && !(opts.excludeBanned === true && activelyBanned(org).has(userId));
/** The liveMembersOnRoles mock. */
export const membersOnRoles = async (org: string, roleIds: readonly number[]) => ({
    ids: world.store.tables.users
        .filter((u) => u.organization_id === org && u.deleted_at === null && roleIds.includes(u.role_id as number))
        .map((u) => u.id as number).sort((a, b) => a - b),
    saturated: false,
});

export async function fakeNotify(input: NotifyInput): Promise<NotifyResult> {
    if (world.spineDown) throw new Error("the spine is down");
    world.notifies.push(input);
    const to = input.to as { users?: number[] };
    const exclude = new Set(input.excludeUserIds ?? []);
    const recipientIds = (to.users ?? []).filter((id) => !exclude.has(id));
    const notificationIds: number[] = [];
    for (const userId of recipientIds) {
        const id = nextNotification++;
        world.store.tables.notifications.push({
            id, organization_id: input.organizationId, user_id: userId, type: input.type, kind: input.kind,
            category: input.category, source: input.source ?? null, source_id: input.sourceId ?? null,
            title: input.title, body: input.body ?? null, resolved_at: null, resolved_by: null,
        });
        notificationIds.push(id);
    }
    return { recipientIds, notificationIds };
}

export async function fakeResolve(input: ResolveInput): Promise<number> {
    if (world.spineDown) throw new Error("the spine is down");
    world.resolves.push(input);
    const by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
    let n = 0;
    for (const r of world.store.tables.notifications) {
        if (r.organization_id === input.organizationId && r.source === input.source && r.source_id === input.sourceId
            && r.kind === 'action' && r.resolved_at === null
            && (!input.types || input.types.includes(r.type as string))
            && (input.scope !== 'self' || r.user_id === input.userId)) {
            r.resolved_at = '2026-10-22T00:00:00.000Z';
            r.resolved_by = by;
            n++;
        }
    }
    return n;
}

/** Rows of one type (optionally one subject, optionally one org). */
export const rowsOf = (type: string, sourceId?: string, org?: string) => world.store.tables.notifications
    .filter((r) => r.type === type && (sourceId === undefined || r.source_id === sourceId) && (org === undefined || r.organization_id === org));
/** The open action rows of one type and subject. */
export const openOwed = (type: string, sourceId: string) => rowsOf(type, sourceId).filter((r) => r.kind === 'action' && r.resolved_at === null);
/** Who an open owed row is with, as `org:user` (the tenant and the member). */
export const owedTo = (type: string, sourceId: string, org?: string) => openOwed(type, sourceId).filter((r) => org === undefined || r.organization_id === org).map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${r.user_id}`);

export const supabaseServerMock = () => ({
    supabase: {
        from: (t: string) => (world.store.client as unknown as { from: (t: string) => unknown }).from(t),
        rpc: async (fn: string) => ({ data: null, error: { code: '42883', message: `no fake for ${fn}` } }),
        channel: () => ({ subscribe: () => undefined, send: () => undefined }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
});

/** The common.ts overrides: each org's system Client role placed, every broadcast captured with its org. */
export const commonOverrides = () => ({
    getSystemRoles: async (org: string) => ({ client: { id: clientRoleOf(org) }, member: { id: org === ORG_A ? ROLE.memberA : ROLE.memberB } }),
    broadcastToOrg: (org: string, event: string, payload: Record<string, unknown>) => { world.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
});

/** A live pair becomes an Alliance as it does in the app: `asker` asks, the other org's signer agrees. */
export async function becomeAllies(allianceId: string, asker: string): Promise<void> {
    const alliances = await import('../../lib/db/alliances');
    const [other, askedBy, agreedBy] = asker === ORG_A ? [ORG_B, U.aSigner, U.bSigner] : [ORG_A, U.bSigner, U.aSigner];
    await alliances.updateAllianceType(allianceId, asker, 'Alliance', askedBy);
    await alliances.agreeToBecomeAllies(allianceId, other, agreedBy);
}
