// A fixture org for the roles-editor tests (tests/rolesEditor*.test.ts), seeded into the
// row-store fake (tests/fixtures/upliftRowStore.ts), which the tests install as the service
// client. Built so every holder rule has a case that turns on it:
//
//   roles           grants                                              live members
//   10 Client (sys) request:create, blueprint:craft (DRIFT)              101, 102
//   11 Member (sys) request:accept, user:toggle_duty, academy:view,      111   (112 deleted)
//                   intel:view:clearance
//   12 Dispatcher   request:accept, request:dispatch, request:triage,    121
//      (sys)        admin:access, admin:config:roles, academy:view, intel:view
//   13 Admin (sys)  the whole catalogue                                  131 BANNED (132 deleted)
//   20 Recruiters   hr:recruiter, academy:instruct, blueprint:craft      201, 202 BANNED (203 deleted)
//   21 HR Lead      hr:admin, gov:manage, academy:manage, academy:instruct  211
//   22 Empty        —                                                    —
//
// So the org's last Admin is banned: the Admin role's grants hold nothing for anybody, and a
// permission held only by Recruiters' 201 has exactly one holder — the Client drift, the
// banned Admin and the deleted members must never keep it "alive". A second org (ORG_B) owns
// role 90 and member 901.
import type { RowStore, Row } from './upliftRowStore';

export const P = {
    adminAccess: 1, configRoles: 2, hrRecruiter: 3, hrManager: 4, hrAdmin: 5,
    academyView: 6, academyInstruct: 7, academyManage: 8, requestAccept: 9, requestDispatch: 10,
    userBan: 11, govManage: 12, blueprintCraft: 13, intelView: 14, intelViewClearance: 15,
    requestCreate: 16, broadcastEam: 17, fleetView: 18, toggleDuty: 19, requestTriage: 20,
} as const;

export const CATALOGUE: Row[] = [
    { id: 1, name: 'admin:access', description: 'Access the Admin Dashboard', category: 'System' },
    { id: 2, name: 'admin:config:roles', description: 'Manage Roles & Permissions', category: 'System' },
    { id: 3, name: 'hr:recruiter', description: 'Manage Recruitment Cases', category: 'HR' },
    { id: 4, name: 'hr:manager', description: 'Manage HR Department', category: 'HR' },
    { id: 5, name: 'hr:admin', description: 'Full HR Administration', category: 'HR' },
    { id: 6, name: 'academy:view', description: 'Use the Academy', category: 'Academy' },
    { id: 7, name: 'academy:instruct', description: 'Teach in the Academy', category: 'Academy' },
    { id: 8, name: 'academy:manage', description: 'Run the Academy', category: 'Academy' },
    { id: 9, name: 'request:accept', description: 'Accept Requests', category: 'Requests' },
    { id: 10, name: 'request:dispatch', description: 'Dispatch Requests', category: 'Requests' },
    { id: 11, name: 'admin:user:ban', description: 'Ban and Unban Members', category: 'User Management' },
    { id: 12, name: 'gov:manage', description: 'Manage Governance', category: 'Government' },
    { id: 13, name: 'blueprint:craft', description: 'Craft Blueprints', category: 'Blueprints' },
    { id: 14, name: 'intel:view', description: 'View Intel', category: 'Intel' },
    { id: 15, name: 'intel:view:clearance', description: 'View Intel by Clearance', category: 'Intel' },
    { id: 16, name: 'request:create', description: 'Create Requests', category: 'Requests' },
    { id: 17, name: 'admin:broadcast:eam', description: 'Broadcast EAM', category: 'System' },
    { id: 18, name: 'fleet:view', description: 'View Fleet', category: 'Fleet' },
    { id: 19, name: 'user:toggle_duty', description: 'Toggle Duty', category: 'Duty' },
    { id: 20, name: 'request:triage', description: 'Triage Requests', category: 'Requests' },
];

export const ROLE = { client: 10, member: 11, dispatcher: 12, admin: 13, recruiters: 20, hrLead: 21, empty: 22, foreign: 90 } as const;

export const GRANTS: Record<number, number[]> = {
    10: [P.requestCreate, P.blueprintCraft],
    11: [P.requestAccept, P.toggleDuty, P.academyView, P.intelViewClearance],
    12: [P.requestAccept, P.requestDispatch, P.requestTriage, P.adminAccess, P.configRoles, P.academyView, P.intelView],
    13: CATALOGUE.map((p) => p.id as number),
    20: [P.hrRecruiter, P.academyInstruct, P.blueprintCraft],
    21: [P.hrAdmin, P.govManage, P.academyManage, P.academyInstruct],
    22: [],
    90: [P.adminAccess],
};

const DELETED = '2026-09-01T00:00:00.000Z';

/** Seed the fixture org into `store` under `org` (and ORG_B's role + member under `orgB`). */
export function seedRolesOrg(store: RowStore, org: string, orgB = `${org}-b`): void {
    store.tables.permissions = CATALOGUE.map((r) => ({ ...r }));
    store.tables.roles = [
        { id: 10, organization_id: org, name: 'Client', description: 'Customers', is_system: true },
        { id: 11, organization_id: org, name: 'Member', description: null, is_system: true },
        { id: 12, organization_id: org, name: 'Dispatcher', description: null, is_system: true },
        { id: 13, organization_id: org, name: 'Admin', description: null, is_system: true },
        { id: 20, organization_id: org, name: 'Recruiters', description: 'Hiring', is_system: false },
        { id: 21, organization_id: org, name: 'HR Lead', description: null, is_system: false },
        { id: 22, organization_id: org, name: 'Empty', description: null, is_system: false },
        { id: 90, organization_id: orgB, name: 'Theirs', description: null, is_system: false },
    ];
    store.tables.role_permissions = Object.entries(GRANTS).flatMap(([roleId, ids]) =>
        ids.map((permission_id) => ({ role_id: Number(roleId), permission_id })));
    const user = (id: number, role_id: number | null, extra: Row = {}): Row => ({
        id, organization_id: org, role_id, name: `Discord ${id}`, display_name: null,
        discord_id: `99887766${id}`, deleted_at: null, ...extra,
    });
    store.tables.users = [
        user(101, 10), user(102, 10),
        user(111, 11, { display_name: '  Kell Varo  ' }), user(112, 11, { deleted_at: DELETED }),
        user(121, 12, { display_name: 'Renna Ostwald' }),
        user(131, 13), user(132, 13, { deleted_at: DELETED }),
        user(201, 20, { display_name: 'Ana' }), user(202, 20), user(203, 20, { deleted_at: DELETED }),
        user(211, 21, { display_name: 'T. Aluko' }),
        { ...user(901, 90), organization_id: orgB },
    ];
    store.tables.organization_bans = [
        { id: 1, organization_id: org, user_id: 131, expires_at: null, lifted_at: null },
        { id: 2, organization_id: org, user_id: 202, expires_at: '2999-01-01T00:00:00.000Z', lifted_at: null },
        // A lifted ban and an expired one: neither makes 121 or 211 banned.
        { id: 3, organization_id: org, user_id: 121, expires_at: null, lifted_at: '2026-01-01T00:00:00.000Z' },
        { id: 4, organization_id: org, user_id: 211, expires_at: '2020-01-01T00:00:00.000Z', lifted_at: null },
    ];
}

/** A role's grant names as the store holds them now. */
export function grantNames(store: RowStore, roleId: number): string[] {
    const byId = new Map((store.tables.permissions ?? []).map((p) => [p.id, p.name as string]));
    return (store.tables.role_permissions ?? [])
        .filter((r) => r.role_id === roleId)
        .map((r) => byId.get(r.permission_id) ?? String(r.permission_id))
        .sort();
}

export const names = (...ids: number[]): string[] =>
    ids.map((id) => CATALOGUE.find((p) => p.id === id)?.name as string);
