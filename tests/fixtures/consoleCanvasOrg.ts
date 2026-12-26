/**
 * The admin console canvas's org, as the console's reads would answer for it; 412 of 500 members, 38 clients, two
 * ban appeals, terms not published, the last export 6 days ago, 84 wiki pages, the 1,847-op purge, the 1o analytics.
 * Every number is the drawing's where the drawing has one.
 *
 * `nowMs` pins the clock the ages are measured from, so a render or a test reads the same "6 days ago" every run.
 */
import type {
    AdminAnalytics, AdminDataSubset, ConsoleHome, ConsoleModules, ConsolePageMeta, PositionRequirementsPreview, PurgePreview, RequestOutcomes,
    SetupSummary, StructureClearanceRow, StructurePositionRow, StructureRankRow, StructureReads, StructureSubset, StructureUnitRow,
} from '../../types';
import { CONSOLE_PAGE_IDS, type ConsolePageId } from '../../lib/adminConsole/pages';

export const CANVAS_NOW = Date.parse('2026-10-03T19:11:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

export const CANVAS_ORG = { name: 'Jim’s Rescue', members: 412, limit: 500, clients: 38 } as const;

/** Every permission the owner (1b) holds that a console page sits on, plus the sender's and the purge. */
export const OWNER_PERMISSIONS: readonly string[] = [
    'admin:access', 'admin:view:roster', 'admin:view:clients', 'admin:user:ban', 'admin:config:roles', 'admin:config:units',
    'admin:config:ranks', 'hr:manage:positions', 'admin:config:clearance', 'admin:config:certifications', 'gov:admin',
    'admin:config:features', 'admin:config:notices', 'admin:config:tools', 'admin:config:discord', 'radio:manage',
    'admin:config:ai', 'intel:manage', 'admin:config:branding', 'admin:config:theme', 'admin:config:settings',
    'admin:config:metadata', 'admin:config:servicetypes', 'admin:data:purge', 'admin:broadcast:eam', 'wiki:edit_page',
    'operations:view', 'hr:view',
];

/** 1c's comms officer: announcements, the emergency message, Discord (Discord is their console). */
export const COMMS_OFFICER_PERMISSIONS: readonly string[] = ['admin:config:notices', 'admin:broadcast:eam', 'admin:config:discord'];

export const CANVAS_SETUP: SetupSummary = {
    release: '16.0',
    answered: 2,
    total: 6,
    rows: [
        { key: 'roles.emergency_senders', answered: false, answeredAt: null, facts: { state: 'ok', data: { senders: 31, outsideAdmin: 29 } } },
        { key: 'discord.alert_routes', answered: true, answeredAt: iso(CANVAS_NOW - 2 * DAY), facts: { state: 'ok', data: { connected: true, routed: 5, routes: 6 } } },
        { key: 'duty.shifts', answered: false, answeredAt: null, facts: { state: 'ok', data: { mode: 'availability', quietAfterMinutes: 30, dutyPeople: 412 } } },
        { key: 'modules.arrived_on', answered: true, answeredAt: iso(CANVAS_NOW - 2 * DAY), facts: { state: 'ok', data: { on: 6, of: 6, members: 412 } } },
        { key: 'comms.net_managers', answered: false, answeredAt: null, facts: { state: 'ok', data: { managers: 6 } } },
        { key: 'console.purge_holders', answered: false, answeredAt: null, facts: { state: 'ok', data: { holders: 3 } } },
    ],
};

/** 1b: the owner's home — four needs-a-human rows the server can say today, and every area. */
export function canvasHome(over: Partial<ConsoleHome> = {}): ConsoleHome {
    return {
        pages: [...CONSOLE_PAGE_IDS] as ConsolePageId[],
        counts: { state: 'ok', data: { members: CANVAS_ORG.members, limit: CANVAS_ORG.limit, clients: CANVAS_ORG.clients } },
        needsHuman: {
            items: [
                { kind: 'ban_appeals', count: 2, oldestAt: iso(CANVAS_NOW - 4 * DAY) },
                { kind: 'terms_unpublished', clients: 38 },
                { kind: 'setup', answered: 2, total: 6 },
            ],
            unavailable: [],
        },
        areas: {
            people: { state: 'ok', data: { appealsWaiting: 2, membersNoUnit: 3, members: CANVAS_ORG.members, limit: CANVAS_ORG.limit } },
            structure: { state: 'ok', data: { emptyUnits: 1, vacantPositions: 1, setsWithOneHolder: 3 } },
            modules: { state: 'ok', data: { on: 11, of: 15 } },
            connections: { state: 'ok', data: { discord: 'set_up', radio: 'not_set_up', ai: 'own_key', intelFeeds: 3 } },
            public: { state: 'ok', data: { pageLive: true, customTheme: true, termsPublished: false } },
            platform: { state: 'ok', data: {} },
        },
        setup: { state: 'ok', data: CANVAS_SETUP },
        ...over,
    };
}

/** 1c: the comms officer's home — one area, no capacity line, no set-up list. */
export function scopedHome(): ConsoleHome {
    return {
        pages: ['home', 'connections', 'connections.discord'],
        needsHuman: { items: [], unavailable: [] },
        areas: {
            connections: { state: 'ok', data: { discord: 'set_up' } },
        },
    };
}

export function pageMeta(page: ConsolePageId, permission: string, others: number | 'many' = 2): ConsolePageMeta {
    return { page, permission, label: null, others: { state: 'ok', data: others } };
}

/** 1m: the modules page's figures for the canvas org. */
export function canvasModules(): ConsoleModules {
    const holders = (n: number) => ({ state: 'ok' as const, data: n });
    return {
        modules: [
            { key: 'operations', on: true, viewPermission: 'operations:view', holders: holders(412), now: { state: 'ok', data: [{ count: 3, words: 'operations live now' }, { count: 2, words: 'operations published, not yet live' }] } },
            { key: 'hr', on: true, viewPermission: 'hr:view', holders: holders(412), now: { state: 'ok', data: [{ count: 9, words: 'open applications' }, { count: 3, words: 'open listings' }] } },
            { key: 'wiki', on: true, viewPermission: 'wiki:view', holders: holders(412), now: { state: 'ok', data: [{ count: 84, words: 'pages' }] } },
            { key: 'alliances', on: true, viewPermission: 'alliance:view', holders: holders(412) },
            { key: 'fleet', on: true, viewPermission: 'fleet:view', holders: holders(412), now: { state: 'ok', data: [{ count: 211, words: 'ships on record' }] } },
            { key: 'academy', on: false, viewPermission: 'academy:view', holders: holders(412) },
            { key: 'finances', on: true, viewPermission: 'finance:view', holders: holders(412), now: { state: 'ok', data: [{ count: 38, words: 'ledger entries in the last 30 days' }] } },
            { key: 'marketplace', on: false, viewPermission: 'marketplace:view', holders: holders(412) },
            { key: 'government', on: false, viewPermission: 'gov:view', holders: holders(412) },
            { key: 'intel', on: true, viewPermission: 'intel:view', holders: holders(412) },
            { key: 'warehouse', on: true, viewPermission: 'warehouse:view', holders: holders(61), now: { state: 'ok', data: [{ count: 214, words: 'stock lines' }, { count: 9, words: 'open draw requests' }] } },
            { key: 'quartermaster', on: false, viewPermission: 'qm:view', holders: holders(412) },
            { key: 'blueprints', on: false, viewPermission: 'blueprint:view', holders: holders(412) },
            { key: 'starcomms', on: false, viewPermission: null, holders: null },
            { key: 'externalTools', on: true, viewPermission: null, holders: null, now: { state: 'ok', data: [{ count: 11, words: 'tools' }] } },
        ],
        // Duty shifts: everyone who can go on duty (the canvas org's 412 members all hold the duty control).
        duty: { permission: 'user:toggle_duty', holders: holders(412) },
    };
}

/** 1n: the last export six days ago and 84 wiki pages. */
export function canvasAdminData(): AdminDataSubset {
    return {
        lastExportedAt: { state: 'ok', data: iso(CANVAS_NOW - 6 * DAY) },
        wiki: { state: 'ok', data: { pages: 84 } },
    };
}

/** 1n: the 1,847 concluded ops older than 12 months. */
export function canvasPurgePreview(over: Partial<PurgePreview> = {}): PurgePreview {
    return {
        target: 'operations',
        olderThanDays: 365,
        cutoff: iso(CANVAS_NOW - 365 * DAY),
        count: 1847,
        cascade: [
            { table: 'operation_participants', words: 'crew places, RSVPs and attendance marks', count: 4102 },
            { table: 'operation_slot_assignments', words: 'seat assignments', count: 3874 },
            { table: 'operation_aar_entries', words: 'debrief entries and action items', count: 1203 },
            { table: 'operation_log_entries', words: 'op log entries, take and cost lines included', count: 9214 },
        ],
        alsoGoes: ['phases', 'schedule entries', 'tasks', 'command roles'],
        survives: ['Treasury entries are kept, unlinked from the operation — payouts settled through the treasury included', 'Commendations are kept — they are separate records'],
        members: 389,
        phrase: 'PURGE 1847 OPS',
        overLimit: false,
        ...over,
    };
}

const outcomes = (success: number, active: number, cancelled: number, aborted: number, failedOrRefused: number): RequestOutcomes => ({ success, active, cancelled, aborted, failedOrRefused });

/** 1o: 1,204 requests, 78% success, the seven days drawn, six service types asked for. */
export function canvasAnalytics(): AdminAnalytics {
    const days = ['2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03'];
    const per = [outcomes(3, 2, 0, 0, 1), outcomes(4, 1, 0, 1, 0), outcomes(2, 3, 1, 0, 0), outcomes(6, 1, 0, 0, 2), outcomes(5, 4, 0, 1, 0), outcomes(7, 4, 1, 0, 0), outcomes(4, 1, 0, 0, 0)];
    return {
        range: '7d',
        from: '2026-09-27T00:00:00.000Z',
        to: iso(CANVAS_NOW),
        requests: {
            state: 'ok',
            data: {
                scope: 'org', filed: 1204, closed: 1108, succeeded: 939, failed: 61, stoodDown: 108,
                outcomes: outcomes(939, 96, 60, 48, 61),
                activity: days.map((bucket, i) => ({ bucket, filed: Object.values(per[i]).reduce((a, b) => a + b, 0), closed: 0, outcomes: per[i] })),
                byType: [
                    { type: 'Medical evac', count: 412 }, { type: 'Ship recovery', count: 287 }, { type: 'Fuel run', count: 203 },
                    { type: 'Cargo recovery', count: 126 }, { type: 'Escort', count: 88 }, { type: 'Repair on site', count: 41 },
                    { type: 'Search and rescue', count: 30 }, { type: 'Mining support', count: 17 },
                ],
                typesNotRequested: ['Salvage escort', 'Courier'],
            },
        },
        operations: { state: 'ok', data: { scope: 'org', active: 3, startingSoon: 2 } },
        clients: { state: 'ok', data: { registered: 38, joinedInRange: 4 } },
        applications: { state: 'ok', data: { open: 9 } },
        memberJoins: { state: 'ok', data: [{ month: '2026-05', joined: 14 }, { month: '2026-06', joined: 22 }, { month: '2026-07', joined: 18 }, { month: '2026-08', joined: 31 }, { month: '2026-09', joined: 26 }, { month: '2026-10', joined: 6 }] },
    };
}

// The canvas org's org chart as the `structure` subset answers for it, and the boot bundle's side of it (the
// MembersContext lists the pages read names from). Every figure is the drawing's where the drawing has one; where the
// server DERIVES a figure (a unit's positions, a rank's "advises") it is computed from the rows below, so the pages
// agree with each other the way the server's answers do.

/** 2b's units: Command over five, Reserve empty at the top; Rescue 3 is the drawn one. */
export const CANVAS_UNITS: StructureUnitRow[] = [
    { id: 1, name: 'Command', parentUnitId: null, sortOrder: 10, leaderId: null, description: null, isRestricted: false, members: 4, positions: 3 },
    { id: 2, name: 'Rescue 3', parentUnitId: 1, sortOrder: 20, leaderId: 101, description: 'Medical response — crews, corpsmen and the flight medics who ride with Flight Ops.', isRestricted: false, members: 28, positions: 3 },
    { id: 3, name: 'Flight Ops', parentUnitId: 1, sortOrder: 30, leaderId: null, description: null, isRestricted: false, members: 61, positions: 3 },
    { id: 4, name: 'Salvage', parentUnitId: 1, sortOrder: 40, leaderId: null, description: null, isRestricted: false, members: 34, positions: 2 },
    { id: 5, name: 'Dispatch', parentUnitId: 1, sortOrder: 50, leaderId: null, description: null, isRestricted: false, members: 19, positions: 2 },
    { id: 6, name: 'Training', parentUnitId: 1, sortOrder: 60, leaderId: null, description: null, isRestricted: true, members: 82, positions: 1 },
    { id: 7, name: 'Reserve', parentUnitId: null, sortOrder: 20, leaderId: null, description: null, isRestricted: false, members: 0, positions: 0 },
];

/** 2c's ladder, Director to Honorary ("two more ranks below"); 412 holders. */
const RANK_ROWS: Array<[number, string, string | null, number, number]> = [
    [1, 'Director', 'DIR', 10, 1], [2, 'Deputy Director', 'DDIR', 20, 2], [3, 'Captain', 'CPT', 30, 6], [4, 'Lieutenant', 'LT', 40, 14],
    [5, 'Corpsman', 'CPM', 50, 96], [6, 'Responder', 'RSP', 60, 211], [7, 'Probationer', 'PROB', 70, 82], [8, 'Recruit', null, 80, 0],
    [9, 'Honorary', null, 90, 0],
];

/** 2d's positions: the six drawn and eight more (14). Min rank and unit are ids from the rows above. */
const POSITION_ROWS: Array<[number, string, number | null, number | null, number[], number, boolean | null, boolean]> = [
    // id, name, unit, min rank, certification ids, holders, filled on record, listed in HR
    [11, 'Flight Medic', 2, 4, [1], 6, true, true],
    [12, 'Stretcher lead', 2, 5, [], 11, true, false],
    [13, 'Pilot', 3, 6, [2], 22, true, true],
    [14, 'Dispatcher', 5, 6, [], 19, true, true],
    [15, 'Quartermaster', 1, 4, [], 0, false, false],
    [16, 'Salvage lead', 4, 4, [], 4, true, false],
    [17, 'Medic', 2, 5, [3], 9, true, false],
    [18, 'Crew chief', 3, 5, [], 7, true, false],
    [19, 'Navigator', 3, 6, [], 5, true, false],
    [20, 'Salvager', 4, 6, [], 18, true, false],
    [21, 'Watch officer', 5, 3, [], 2, true, false],
    [22, 'Instructor', 6, 3, [], 3, true, false],
    [23, 'Recruiter', 1, 3, [], 2, true, false],
    [24, 'Executive officer', 1, 2, [], 1, true, false],
];

export const CANVAS_POSITIONS: StructurePositionRow[] = POSITION_ROWS.map(([id, name, unitId, minRankId, certs, holders, filledOnRecord, listedInHr]) => ({
    id, name, description: id === 11 ? 'Rides with Flight Ops crews as the senior medical authority on scene.' : null, icon: null, unitId, minRankId,
    want: null, advertise: 'none' as const,
    requirements: certs.map((certificationId) => ({ kind: 'certification' as const, certificationId })),
    holders, filledOnRecord, listedInHr,
}));

export const CANVAS_RANKS: StructureRankRow[] = RANK_ROWS.map(([id, name, abbreviation, sortOrder, holders]) => ({
    id, name, abbreviation, iconUrl: null, sortOrder, holders, advises: CANVAS_POSITIONS.filter((p) => p.minRankId === id).length,
}));

export const CANVAS_CLEARANCES: StructureClearanceRow[] = [
    { id: 31, level: 0, name: 'Open', holders: 412, reports: 61 },
    { id: 32, level: 1, name: 'Internal', holders: 389, reports: 140 },
    { id: 33, level: 2, name: 'Restricted', holders: 96, reports: 88 },
    { id: 34, level: 3, name: 'Confidential', holders: 31, reports: 84 },
    { id: 35, level: 4, name: 'Secret', holders: 9, reports: 22 },
    { id: 36, level: 5, name: '', holders: 2, reports: 0 },
];

/** The `structure` subset for an owner (hr:view with HR on: the listings are shown; Classification opens). */
export function canvasStructure(over: Partial<StructureSubset> = {}): StructureSubset {
    return {
        units: { state: 'ok', data: CANVAS_UNITS.map((u) => ({ ...u })) },
        ranks: { state: 'ok', data: CANVAS_RANKS.map((r) => ({ ...r })) },
        positions: { state: 'ok', data: CANVAS_POSITIONS.map((p) => ({ ...p, requirements: [...p.requirements] })) },
        unassigned: { state: 'ok', data: 3 },
        hrListings: 'shown',
        classification: { state: 'ok', data: CANVAS_CLEARANCES.map((c) => ({ ...c })) },
        ...over,
    };
}

/** `structure&reads=unit:2` — what reads Rescue 3 (the readers in lib/structure/readers.ts order). */
export function canvasUnitReads(id = 2): StructureReads {
    const n = (count: number) => (id === 2 ? count : 0);
    const unit = CANVAS_UNITS.find((u) => u.id === id);
    return {
        kind: 'unit',
        id,
        readers: [
            { table: 'users', column: 'unit_id', effect: 'blocks', words: 'member postings', count: unit?.members ?? 0 },
            { table: 'units', column: 'parent_unit_id', effect: 'blocks', words: 'units under it', count: CANVAS_UNITS.filter((u) => u.parentUnitId === id).length },
            { table: 'unit_posts', column: 'unit_id', effect: 'cascade', words: 'unit posts', count: n(34) },
            { table: 'comms_nets', column: 'unit_id', effect: 'cascade', words: 'unit net settings', count: n(1) },
            { table: 'comms_net_access', column: 'unit_id', effect: 'cascade', words: 'hear and speak rules naming it', count: 0 },
            { table: 'operations', column: 'unit_id', effect: 'unlink', words: 'operations', count: n(12) },
            { table: 'operation_tasks', column: 'assigned_unit_id', effect: 'unlink', words: 'operation tasks', count: n(31) },
            { table: 'operation_command_nodes', column: 'assigned_unit_id', effect: 'unlink', words: 'command-node assignments', count: n(3) },
            { table: 'hr_transfer_requests', column: 'current_unit_id', effect: 'unlink', words: 'transfer requests out of it', count: n(5) },
            { table: 'hr_transfer_requests', column: 'target_unit_id', effect: 'unlink', words: 'transfer requests into it', count: n(4) },
            { table: 'personnel_positions', column: 'unit_id', effect: 'unlink', words: 'positions bound to it', count: unit?.positions ?? 0 },
        ],
    };
}

/** `structure&reads=rank:4` — what reads Lieutenant. */
export function canvasRankReads(id = 4): StructureReads {
    const rank = CANVAS_RANKS.find((r) => r.id === id);
    return {
        kind: 'rank',
        id,
        readers: [
            { table: 'users', column: 'rank_id', effect: 'blocks', words: 'members holding it', count: rank?.holders ?? 0 },
            { table: 'personnel_positions', column: 'min_rank_id', effect: 'blocks', words: 'positions whose minimum it is', count: rank?.advises ?? 0 },
            { table: 'rank_mappings', column: 'rank_id', effect: 'blocks', words: 'Discord roles mapped to it', count: id === 4 ? 1 : 0 },
        ],
    };
}

/** admin:preview_position_requirements — Flight Medic, Lieutenant → Captain: 4 of its 6 holders fall below; 20 → 6 meet it. */
export function canvasPositionPreview(over: Partial<PositionRequirementsPreview> = {}): PositionRequirementsPreview {
    return {
        positionId: 11,
        holders: 6,
        belowAfter: { count: 4, named: [{ id: 101, name: 'Mira Kovač' }, { id: 104, name: 'S. Rahal' }, { id: 107, name: 'Ivo Brandt' }, { id: 108, name: 'Lena Moss' }], more: 0 },
        meeting: { before: 20, after: 6 },
        ...over,
    };
}

/** The boot bundle's side: the lists MembersContext carries (names, the roster for chips, the catalogues). */
export const CANVAS_BUNDLE = (() => {
    const rank = (id: number) => {
        const r = RANK_ROWS.find((x) => x[0] === id);
        return r ? { id: r[0], name: r[1], iconUrl: '', sortOrder: r[3] } : undefined;
    };
    const unit = (id: number) => {
        const u = CANVAS_UNITS.find((x) => x.id === id);
        return u ? { id: u.id, name: u.name } : undefined;
    };
    const person = (id: number, name: string, rankId: number, unitId: number | null) => ({
        id, name, displayName: name, roleId: 3, rank: rank(rankId), unit: unitId === null ? undefined : unit(unitId),
    });
    const members = [
        person(101, 'Mira Kovač', 4, 2), person(102, 'Dele Okafor', 5, 2), person(103, 'Tam Boyle', 5, 2), person(104, 'S. Rahal', 4, 2),
        person(105, 'Joss Arden', 6, 2), person(106, 'Kit Ferro', 6, 2), person(107, 'Ivo Brandt', 4, 2), person(108, 'Lena Moss', 4, 2),
        person(109, 'Ana Okonkwo', 3, 1), person(110, 'Rook Vale', 6, null),
    ];
    const named = (prefix: string, n: number, first: string[]) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: first[i] ?? `${prefix} ${i + 1}` }));
    return {
        units: CANVAS_UNITS.map((u) => ({
            id: u.id, name: u.name, parentUnitId: u.parentUnitId ?? undefined, sortOrder: u.sortOrder, leaderId: u.leaderId ?? undefined,
            description: u.description ?? undefined, isRestricted: u.isRestricted, hasRadioChannel: true,
        })),
        ranks: RANK_ROWS.map(([id, name, , sortOrder]) => ({ id, name, iconUrl: '', sortOrder })),
        members,
        certifications: named('Certification', 18, ['Advanced Trauma', 'Atmospheric', 'Field Medicine']),
        commendations: named('Commendation', 12, ['Distinguished Service']),
        specializationTags: named('Specialisation', 11, ['Search and rescue']),
        securityClearances: CANVAS_CLEARANCES.map((c) => ({ id: c.id, level: c.level, name: c.name, description: '' })),
        limitingMarkers: [
            { id: 41, code: 'SEC', name: 'Security channels only', description: 'Readable only by members holding a security position.', syncRestricted: false },
            { id: 42, code: 'CMD', name: 'Command eyes only', description: 'Readable only by the Command unit.', syncRestricted: false },
            { id: 43, code: 'NOFORN', name: 'No foreign release', description: 'Never leaves this org, whatever a sharing agreement says.', syncRestricted: true },
            { id: 44, code: 'ORCON', name: 'Originator controls release', description: 'Forwarding needs the filing officer’s approval.', syncRestricted: true },
        ],
        roles: [{ id: 4, name: 'Admin' }, { id: 10, name: 'Deputy' }, { id: 5, name: 'Comms officer' }, { id: 2, name: 'Dispatcher' }, { id: 3, name: 'Member' }, { id: 1, name: 'Client' }],
    };
})();


/** 2f / 1j: the bot answers from Jim's Rescue; the channel new requests posted to (#dispatch) is gone from its list. */
export const CANVAS_GUILD = 'Jim’s Rescue';
const channel = (id: string, name: string, position: number, type = 0) => ({ id, name, type, parentId: null, position });
export const CANVAS_CHANNELS = {
    dispatch: '101000000000000001', // deleted: saved on the route, absent from the list
    dispatchLive: '101000000000000002',
    opsFeed: '101000000000000003',
    announcements: '101000000000000004',
    hrPrivate: '101000000000000005',
    general: '101000000000000006',
} as const;

export function canvasChannelList() {
    return {
        channels: [
            channel(CANVAS_CHANNELS.general, 'general', 0),
            channel(CANVAS_CHANNELS.dispatchLive, 'dispatch-live', 1),
            channel(CANVAS_CHANNELS.opsFeed, 'ops-feed', 2),
            channel(CANVAS_CHANNELS.announcements, 'announcements', 3, 5),
            channel(CANVAS_CHANNELS.hrPrivate, 'hr-private', 4),
            channel('101000000000000099', 'Ops voice', 5, 2),
        ],
        error: null,
        guildId: '100000000000000000',
        guildName: CANVAS_GUILD,
    };
}

/** The org's routes as 2f draws them: requests to the lost #dispatch, ops to #ops-feed, emergencies to #announcements. */
export const CANVAS_DISCORD_CONFIG = {
    clientId: '100000000000000777',
    newRequestChannelId: CANVAS_CHANNELS.dispatch,
    defaultOperationAnnounceChannelId: CANVAS_CHANNELS.opsFeed,
    eamChannelId: CANVAS_CHANNELS.announcements,
    intelChannelId: '',
    craftingRequestChannelId: '',
} as const;

/** 1j's four Discord roles; Salvage-Crew is not mapped (there is no unit mapping, so Medical maps to a rank). */
export const CANVAS_DISCORD_ROLES = [
    { id: '201000000000000001', name: 'Command', color: '#f0b429' },
    { id: '201000000000000002', name: 'Medical', color: '#38bdf8' },
    { id: '201000000000000003', name: 'Responder', color: '#34d399' },
    { id: '201000000000000004', name: 'Salvage-Crew', color: '#64748b' },
];
/** The ranks 1j maps Discord roles onto (not the Structure ladder above). */
export const CANVAS_MAPPING_RANKS = [
    { id: 31, name: 'Director', iconUrl: '', sortOrder: 10 },
    { id: 32, name: 'Lieutenant', iconUrl: '', sortOrder: 20 },
    { id: 33, name: 'Corpsman', iconUrl: '', sortOrder: 30 },
    { id: 34, name: 'Responder', iconUrl: '', sortOrder: 40 },
];
/** The four system sets in id order (Client first, Admin fourth — getSystemRoles' rule) and two of the org's own. */
export const CANVAS_SETS = [
    { id: 1, name: 'Client', is_system: true },
    { id: 2, name: 'Member', is_system: true },
    { id: 3, name: 'Dispatcher', is_system: true },
    { id: 4, name: 'Admin', is_system: true },
    { id: 5, name: 'Deputy', is_system: false },
    { id: 6, name: 'Comms officer', is_system: false },
];
export const CANVAS_RANK_MAPPINGS: Record<string, string> = { '201000000000000001': '31', '201000000000000002': '33', '201000000000000003': '34' };
export const CANVAS_ROLE_MAPPINGS: Record<string, string> = { '201000000000000001': '5' };

/** 2f: LiveKit was never set up for the canvas org. */
export const CANVAS_RADIO_STATUS = { configured: false } as const;

/** 1k: Jim's Rescue on its own amber, no social preview image yet. */
export const CANVAS_THEME = { enabled: true, accent: '#f0b429', surface: 'dark' } as const;
export const CANVAS_BRANDING = { name: CANVAS_ORG.name, iconUrl: '', dutyTimeoutMinutes: 30 };
export const CANVAS_OPEN_GRAPH = { title: 'Jim’s Rescue', description: 'Search and rescue across Stanton.', imageUrl: '' };
export const CANVAS_HERO = { title: '', subtitle: '', backgroundImageUrl: '', discordUrl: 'https://discord.gg/lyrarescue', organizationUrl: '' };
