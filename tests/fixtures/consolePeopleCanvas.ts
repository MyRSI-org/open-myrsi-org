/**
 * The admin console canvas's PEOPLE, as the People area's reads would answer for them — Jim's Rescue in Admin Console
 * Redesign 1d / 1e / 1f / 1h / 1i: 412 members across seven units (three with no unit), 38 clients (Vex Grady, Lira
 * Tenn, Hale Prosper, Soren Ilk), the six permission sets with the Deputy set being edited, and the bans (Kestrel_77
 * and V. Marek appealing, grix_9 nearly out). Every number is the drawing's where the drawing has one; the rest are
 * filled deterministically so the counts add up. Kept apart from consoleCanvasOrg.ts so the console lanes extend the
 * canvas without touching each other's file.
 */
import type {
    BanAppeal, DutyShiftWire, HydratedServiceRequest, OrgBan, OrganizationalUnit, Rank, Role, RoleChangeTest, RoleDetails,
    RoleEditorPermission, RolePermissionsPreview, RolesOverview, User,
} from '../../types';
import { ServiceRequestStatus, UserRole } from '../../types';
import { CANVAS_NOW } from './consoleCanvasOrg';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

/** The system sets by id as getSystemRoles places them (the first four is_system rows), then the two custom ones. */
export const SET = { client: 1, member: 2, dispatcher: 3, admin: 4, deputy: 5, comms: 6 } as const;

export const PEOPLE_ROLES: Role[] = [
    { id: SET.client, name: 'Client', is_system: true },
    { id: SET.member, name: 'Member', is_system: true, description: 'The baseline every member starts with' },
    { id: SET.dispatcher, name: 'Dispatcher', is_system: true, description: 'Triage and assign service requests' },
    { id: SET.admin, name: 'Admin', is_system: true, description: 'Everything, including the data tools' },
    { id: SET.deputy, name: 'Deputy', is_system: false, description: 'Near-full access. No database tools.' },
    { id: SET.comms, name: 'Comms Officer', is_system: false, description: 'Announcements, EAM, Discord' },
];

export const PEOPLE_RANKS: Rank[] = [
    { id: 21, name: 'Commander', iconUrl: '', sortOrder: 10 },
    { id: 22, name: 'Captain', iconUrl: '', sortOrder: 20 },
    { id: 23, name: 'Lieutenant', iconUrl: '', sortOrder: 30 },
    { id: 24, name: 'Corpsman', iconUrl: '', sortOrder: 40 },
    { id: 25, name: 'Responder', iconUrl: '', sortOrder: 50 },
    { id: 26, name: 'Recruit', iconUrl: '', sortOrder: 60 },
];
const rank = (id: number) => PEOPLE_RANKS.find((r) => r.id === id) as Rank;

export const PEOPLE_UNITS: OrganizationalUnit[] = [
    { id: 11, name: 'Rescue 3 · Medical', sortOrder: 10 },
    { id: 12, name: 'Flight Ops', sortOrder: 20 },
    { id: 13, name: 'Salvage', sortOrder: 30 },
    { id: 14, name: 'Command', sortOrder: 40 },
    { id: 15, name: 'Dispatch', sortOrder: 50 },
    { id: 16, name: 'Logistics', sortOrder: 60 },
    { id: 17, name: 'Reserve', sortOrder: 70 },
];
const unit = (id: number) => PEOPLE_UNITS.find((u) => u.id === id) as OrganizationalUnit;

const FIRST = ['Ash', 'Bryn', 'Cato', 'Dara', 'Ezra', 'Fenn', 'Gale', 'Hollis', 'Iris', 'Jory', 'Kael', 'Lena', 'Milo', 'Nell', 'Oren', 'Pia', 'Quin', 'Rhea', 'Sol', 'Tova'];
const LAST = ['Varn', 'Holt', 'Brisk', 'Calder', 'Dane', 'Ember', 'Frost', 'Grieve', 'Hale', 'Ives', 'Kade', 'Lark', 'Moss', 'North', 'Orrin', 'Pike', 'Reyes', 'Stone', 'Thorne', 'Wren'];

const person = (over: Partial<User> & Pick<User, 'id' | 'name'>): User => ({
    discordId: '', avatarUrl: '', rsiHandle: over.name.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, ''),
    role: UserRole.Member, roleId: SET.member, isDuty: false, permissions: [], createdAt: iso(CANVAS_NOW - 400 * DAY),
    ...over,
} as User);

/** Members per unit (Reserve empty), three with none: 412 in all. */
const UNIT_COUNTS: Array<[number, number, number]> = [[11, 28, 9], [12, 61, 12], [13, 34, 3], [14, 4, 1], [15, 19, 4], [16, 263, 12], [17, 0, 0]];

/** The canvas's named people (1d, 1e, 1h, 1i). */
export const MIRA = 101;
export const DELE = 102;
export const TAM = 103;
export const OKONKWO = 104;
export const ALUKO = 105;
export const ANA = 106;
export const JIM = 107;
export const KESTREL = 108;
export const MAREK = 109;
export const GRIX = 110;

function buildMembers(): { members: User[]; onDuty: number[] } {
    const members: User[] = [
        person({ id: MIRA, name: 'Mira Kovač', rsiHandle: 'mira_kv', rank: rank(23), unit: unit(11), position: { id: 31, name: 'Flight Medic' }, createdAt: iso(CANVAS_NOW - 570 * DAY), roleId: SET.dispatcher }),
        person({ id: DELE, name: 'Dele Okafor', rsiHandle: 'd_okafor', rank: rank(24), unit: unit(11), position: { id: 32, name: 'Stretcher lead' } }),
        person({ id: TAM, name: 'Tam Boyle', rsiHandle: 'tamb', rank: rank(24), unit: unit(11) }),
        person({ id: OKONKWO, name: 'R. Okonkwo', rsiHandle: 'okonkwo', rank: rank(22), unit: unit(14), roleId: SET.deputy, position: { id: 33, name: 'Watch officer' } }),
        person({ id: ALUKO, name: 'T. Aluko', rsiHandle: 't_aluko', rank: rank(22), unit: unit(14), roleId: SET.deputy, position: { id: 33, name: 'Watch officer' } }),
        person({ id: ANA, name: 'Ana Okonkwo', rsiHandle: 'ana_o', rank: rank(23), unit: unit(15), roleId: SET.comms, position: { id: 34, name: 'Comms lead' } }),
        person({ id: JIM, name: 'Jim Halloran', rsiHandle: 'jimh', rank: rank(21), unit: unit(14), roleId: SET.admin, position: { id: 35, name: 'Commanding officer' } }),
        person({ id: KESTREL, name: 'Kestrel_77', rsiHandle: 'kestrel_77', rank: rank(25), unit: unit(13) }),
        person({ id: MAREK, name: 'V. Marek', rsiHandle: 'vmarek', rank: rank(25), unit: unit(16) }),
        person({ id: GRIX, name: 'grix_9', rsiHandle: 'grix_9', rank: rank(26), unit: unit(16) }),
    ];
    const onDuty = [MIRA, DELE];
    const placed = new Map<number, number>();
    for (const m of members) if (m.unit) placed.set(m.unit.id, (placed.get(m.unit.id) ?? 0) + 1);
    const duty = new Map<number, number>([[11, 2]]);
    let n = 0;
    for (const [unitId, count, onDutyHere] of UNIT_COUNTS) {
        for (let i = placed.get(unitId) ?? 0; i < count; i++, n++) {
            const id = 1000 + n;
            // Rescue 3's others sit below Corpsman, so Mira, Dele and Tam head it as 1d draws them.
            const r = unitId === 11 ? (i % 2 === 0 ? 25 : 26) : 22 + (n % 5);
            members.push(person({
                id, name: `${FIRST[n % FIRST.length]} ${LAST[Math.floor(n / FIRST.length) % LAST.length]}`, rsiHandle: `m${id}`, rank: rank(r), unit: unit(unitId),
                position: n % 7 === 0 ? undefined : { id: 40 + (n % 9), name: ['Pilot', 'Medic', 'Gunner', 'Engineer', 'Dispatcher', 'Hauler', 'Scout', 'Loader', 'Quartermaster'][n % 9] },
            }));
            if ((duty.get(unitId) ?? 0) < onDutyHere) {
                onDuty.push(id);
                duty.set(unitId, (duty.get(unitId) ?? 0) + 1);
            }
        }
    }
    // Three with no unit (1d's strip).
    for (let i = 0; i < 3; i++, n++) members.push(person({ id: 1000 + n, name: `${FIRST[(n + 3) % FIRST.length]} Unposted`, rsiHandle: `u${n}`, rank: rank(26) }));
    return { members, onDuty };
}

const CLIENT_NAMES = ['Ivo', 'Jessa', 'Korin', 'Laszlo', 'Maren', 'Nils', 'Odile', 'Petr', 'Ruth', 'Saul', 'Tirza', 'Ulla', 'Vida', 'Wim', 'Yusuf', 'Zora', 'Arlo'];

function buildClients(): User[] {
    const client = (over: Partial<User> & Pick<User, 'id' | 'name'>) => person({ role: UserRole.Client, roleId: SET.client, ...over });
    const clients: User[] = [
        client({ id: 201, name: 'Vex Grady', rsiHandle: 'vexg', reputation: 6, createdAt: iso(CANVAS_NOW - 275 * DAY), adminNotes: 'Third refusal in nine months. One more and I’d stop accepting his requests.' }),
        client({ id: 202, name: 'Lira Tenn', rsiHandle: 'lira_t', reputation: 31, createdAt: iso(CANVAS_NOW - 95 * DAY) }),
        client({ id: 203, name: 'Hale Prosper', rsiHandle: 'hale_p', reputation: 88, isAffiliate: true, createdAt: iso(CANVAS_NOW - 760 * DAY) }),
        client({ id: 204, name: 'Soren Ilk', rsiHandle: 's_ilk', reputation: 96, createdAt: iso(CANVAS_NOW - 740 * DAY) }),
    ];
    for (let i = 0; i < 34; i++) {
        clients.push(client({
            id: 210 + i,
            name: `${CLIENT_NAMES[i % CLIENT_NAMES.length]} ${LAST[(i + 5) % LAST.length]}`,
            rsiHandle: `c${210 + i}`,
            // Two more in POOR (1f: "Poor standing 3"), three more affiliates (4 in all); the rest spread over the bands.
            reputation: i < 2 ? 12 + i * 5 : 40 + ((i * 7) % 55),
            isAffiliate: i >= 2 && i < 5,
            createdAt: iso(CANVAS_NOW - (30 + i * 17) * DAY),
        }));
    }
    return clients;
}

const built = buildMembers();
export const PEOPLE_MEMBERS: User[] = built.members;
export const PEOPLE_CLIENTS: User[] = buildClients();
export const PEOPLE_USERS: User[] = [...PEOPLE_MEMBERS, ...PEOPLE_CLIENTS];

/** Live shifts for the on-duty members (9 in Rescue 3, 12 in Flight Ops, 3 in Salvage …). */
export const PEOPLE_SHIFTS: DutyShiftWire[] = built.onDuty.map((userId, i) => ({
    id: `s-${userId}`, userId, capability: null,
    startedAt: iso(CANVAS_NOW - 2 * HOUR), endsAt: iso(CANVAS_NOW + 2 * HOUR + i * 60_000), toppedUpAt: null, endedAt: null,
    endedReason: null, clearedBy: null, state: 'available',
}));

/** The clients' requests the board holds: Vex Grady's 14 (9 completed, 3 refused), and nine clients who never filed. */
export function peopleRequests(): HydratedServiceRequest[] {
    const out: HydratedServiceRequest[] = [];
    const add = (clientId: number, n: number, statusOf: (i: number) => ServiceRequestStatus) => {
        for (let i = 0; i < n; i++) {
            out.push({
                id: `SR-${clientId}${i}`, clientId, serviceType: ['Medical evac', 'Cargo recovery', 'Ship recovery'][i % 3], status: statusOf(i),
                createdAt: iso(CANVAS_NOW - (6 + i * 9) * DAY), stoodDownReason: statusOf(i) === ServiceRequestStatus.Refused && i === 0 ? 'Location did not match the report.' : null,
                statusHistory: [],
            } as unknown as HydratedServiceRequest);
        }
    };
    add(201, 14, (i) => (i === 0 || i === 4 || i === 8 ? ServiceRequestStatus.Refused : i < 11 ? ServiceRequestStatus.Success : ServiceRequestStatus.Aborted));
    add(202, 2, () => ServiceRequestStatus.Success);
    add(203, 41, () => ServiceRequestStatus.Success);
    add(204, 63, () => ServiceRequestStatus.Success);
    PEOPLE_CLIENTS.slice(4, 29).forEach((c, i) => add(c.id, 1 + (i % 4), () => ServiceRequestStatus.Success));
    return out;
}

// ── Permission sets (1h) ──────────────────────────────────────────────────────────────────────────────────────────

/** 1h's editor grid: the drawing's three categories, with the catalogue's own names. */
export const DEPUTY_CATALOGUE: RoleEditorPermission[] = [
    { id: 1, name: 'admin:view:roster', description: 'Read the member roster', category: 'People' },
    { id: 2, name: 'admin:view:clients', description: 'Read the client registry', category: 'People' },
    { id: 3, name: 'admin:user:update', description: 'Edit member records', category: 'People' },
    { id: 4, name: 'admin:user:ban', description: 'Ban members', category: 'People' },
    { id: 5, name: 'admin:user:update_role', description: 'Change a member’s permission set', category: 'People' },
    { id: 6, name: 'admin:config:notices', description: 'Post announcements', category: 'Broadcast' },
    { id: 7, name: 'admin:broadcast:eam', description: 'Send an emergency message', category: 'Broadcast' },
    { id: 8, name: 'admin:data:purge', description: 'Delete old records', category: 'Maintenance' },
    { id: 9, name: 'wiki:import_pages', description: 'Export and import the wiki', category: 'Maintenance' },
];

export const DEPUTY_GRANTS = ['admin:view:roster', 'admin:view:clients', 'admin:user:update', 'admin:config:notices', 'admin:broadcast:eam'];

export function canvasRolesOverview(): RolesOverview {
    return {
        catalogueSize: 47,
        roles: [
            { id: SET.client, name: 'Client', description: null, isSystem: true, lock: 'client', grantCount: 6, holderCount: 38 },
            { id: SET.member, name: 'Member', description: 'The baseline every member starts with', isSystem: true, lock: null, grantCount: 8, holderCount: 389 },
            { id: SET.dispatcher, name: 'Dispatcher', description: 'Triage and assign service requests', isSystem: true, lock: null, grantCount: 11, holderCount: 19 },
            { id: SET.admin, name: 'Admin', description: 'Everything, including the data tools', isSystem: true, lock: null, grantCount: 47, holderCount: 1 },
            { id: SET.deputy, name: 'Deputy', description: 'Near-full access. No database tools.', isSystem: false, lock: null, grantCount: 39, holderCount: 2 },
            { id: SET.comms, name: 'Comms Officer', description: 'Announcements, EAM, Discord', isSystem: false, lock: null, grantCount: 3, holderCount: 1 },
        ],
        unheld: [],
        soleHeld: [],
    };
}

export function canvasRoleDetails(roleId: number = SET.deputy): RoleDetails {
    if (roleId === SET.client) {
        return {
            role: { id: SET.client, organization_id: 'org-canvas', name: 'Client', description: null, is_system: true, permissions: ['admin:view:roster'] },
            allPermissions: DEPUTY_CATALOGUE, clientRoleId: SET.client, holderCount: 38, holders: [], moreHolders: 0, baseVersion: 'v-client', lock: 'client',
        };
    }
    return {
        role: { id: SET.deputy, organization_id: 'org-canvas', name: 'Deputy', description: 'Near-full access. No database tools.', is_system: false, permissions: [...DEPUTY_GRANTS] },
        allPermissions: DEPUTY_CATALOGUE,
        clientRoleId: SET.client,
        holderCount: 2,
        holders: [{ id: OKONKWO, label: 'R. Okonkwo' }, { id: ALUKO, label: 'T. Aluko' }],
        moreHolders: 0,
        baseVersion: 'v-deputy-1',
        lock: null,
    };
}

/** 1h's diff: Ban members added, the emergency message removed (Ana keeps it through Comms Officer). */
export function canvasRolePreview(over: Partial<RolePermissionsPreview> = {}): RolePermissionsPreview {
    return {
        roleId: SET.deputy,
        baseVersion: 'v-deputy-1',
        grants: { added: [DEPUTY_CATALOGUE[3]], removed: [DEPUTY_CATALOGUE[6]] },
        effects: [
            { permission: 'admin:user:ban', description: 'Ban members', direction: 'gain', affectedCount: 2 },
            {
                permission: 'admin:broadcast:eam', description: 'Send an emergency message', direction: 'lose', affectedCount: 2,
                remainingAfter: { count: 1, sample: [{ id: ANA, label: 'Ana Okonkwo', via: { kind: 'role', roleName: 'Comms Officer' } }] },
            },
        ],
        impliedNoChange: [],
        affected: { count: 2, members: [{ id: OKONKWO, label: 'R. Okonkwo' }, { id: ALUKO, label: 'T. Aluko' }], more: 0 },
        zeroHolder: { refused: false, permissions: [] },
        escalation: { refused: false, reason: null, permissions: [] },
        tierChange: null,
        ...over,
    };
}

export function canvasRoleTest(): RoleChangeTest {
    return {
        target: { id: OKONKWO, label: 'R. Okonkwo', roleName: 'Deputy', onRole: true },
        results: [
            { permission: 'admin:user:ban', description: 'Ban members', before: false, after: true, source: 'role', impliedBy: null },
            { permission: 'admin:broadcast:eam', description: 'Send an emergency message', before: true, after: false, source: null, impliedBy: null },
            { permission: 'admin:data:purge', description: 'Delete old records', before: false, after: false, source: null, impliedBy: null },
        ],
        more: 0,
        // Offices grant nothing in the canvas org, so no office line.
        officeLine: 'off',
    };
}

// ── Bans (1i) ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function canvasBans(): OrgBan[] {
    const ban = (over: Partial<OrgBan> & Pick<OrgBan, 'id' | 'userId' | 'reason' | 'bannedAt'>): OrgBan => ({
        expiresAt: null, bannedById: OKONKWO, liftedAt: null, liftedById: null, liftReason: null, ...over,
    });
    const active = [
        ban({ id: 1, userId: KESTREL, reason: 'Abusive in dispatch comms during a live callout, second incident.', bannedAt: iso(CANVAS_NOW - 5 * DAY), expiresAt: iso(CANVAS_NOW + 25 * DAY) }),
        ban({ id: 2, userId: MAREK, reason: 'Sold org intel to a rival.', bannedAt: iso(CANVAS_NOW - 61 * DAY), bannedById: JIM }),
        ban({ id: 3, userId: GRIX, reason: 'Griefing the hangar during an evac.', bannedAt: iso(CANVAS_NOW - 18 * HOUR), expiresAt: iso(CANVAS_NOW + 6 * HOUR) }),
        ban({ id: 4, userId: 1150, reason: 'Repeated no-shows on booked seats.', bannedAt: iso(CANVAS_NOW - 3 * DAY), expiresAt: iso(CANVAS_NOW + 4 * DAY) }),
        ban({ id: 5, userId: 1151, reason: 'Harassment in the public channel.', bannedAt: iso(CANVAS_NOW - 20 * DAY), expiresAt: iso(CANVAS_NOW + 70 * DAY) }),
    ];
    const past = Array.from({ length: 23 }, (_, i) => ban({
        id: 100 + i, userId: 1200 + i, reason: 'Ran out the clock on a short ban.', bannedAt: iso(CANVAS_NOW - (40 + i * 6) * DAY),
        expiresAt: iso(CANVAS_NOW - (39 + i * 6) * DAY), liftedAt: i % 3 === 0 ? iso(CANVAS_NOW - (39.5 + i * 6) * DAY) : null, liftedById: i % 3 === 0 ? JIM : null,
    }));
    return [...active, ...past];
}

export function canvasAppeals(): BanAppeal[] {
    return [
        {
            id: 51, banId: 1, status: 'pending', createdAt: iso(CANVAS_NOW - 3 * DAY), reviewedById: null, reviewedAt: null, reviewNote: null,
            statement: 'I was the one being screamed at and I answered back. Check the ops log for Hollow Tide, 21:40. I’d take a warning and a channel restriction.',
        },
        {
            id: 52, banId: 2, status: 'pending', createdAt: iso(CANVAS_NOW - 1 * DAY), reviewedById: null, reviewedAt: null, reviewNote: null,
            statement: 'I shared a route map I thought was public. I would like to explain what happened.',
        },
    ];
}

/** The owner's permissions for the People renders: the console pages, the board, the caution reads and the rail's acts. */
export const PEOPLE_OWNER_EXTRA: readonly string[] = [
    'request:dispatch', 'warrant:view', 'intel:view', 'admin:user:update', 'admin:user:update_role', 'admin:award:certification',
    'admin:award:commendation', 'admin:user:view_history', 'user:manage:conduct_record',
];
