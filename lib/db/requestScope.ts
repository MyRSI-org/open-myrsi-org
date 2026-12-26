// Read-scope predicates for the service-request board.
//
// These live in their own module — NOT in lib/db.ts — because both lib/db.ts (the
// canonical request readers) and lib/db/intel.ts (the dossier's request slice) need
// them, and lib/db.ts already imports lib/db/intel.js. Importing back the other way
// would be a cycle, and duplicating the perm list is exactly the drift that let the
// dossier become a second route around the board scope.

/**
 * The viewer shape these predicates need (db.getUserById → toUser). `permissions` allows
 * null as well as undefined so the intel module's own viewer context satisfies it without
 * a cast — every predicate here guards with Array.isArray, so a null reads as "no perms".
 */
export type RequestViewer = { id?: number; roleId?: number | null; permissions?: string[] | null } | null | undefined;

/**
 * Perms that mean "this member works the dispatch board". Holding ANY of them implies
 * a need to read every request in the org — you cannot triage, accept, respond to or
 * close a request you cannot see. A viewer holding NONE of them is row-scoped to their
 * own requests plus any request they are a responder on; a Client to their own requests
 * alone (readsAsResponder).
 *
 * PERM-derived, never role-name-derived. MEMBER_DEFAULT_PERMS holds
 * accept/start/complete, so an ordinary member's board is unchanged; only a role
 * stripped of every board perm narrows.
 */
export const REQUEST_BOARD_PERMS: readonly string[] = [
    'request:triage', 'request:dispatch', 'request:accept', 'request:start',
    'request:complete', 'request:update', 'request:delete',
    'request:manage_responders', 'request:set_lead', 'request:create_adhoc',
    'request:view:feedback',
];

/** The browser's display only (never a boundary): does this set hold a board perm. The server asks canReadRequestBoard. */
export function holdsRequestBoardPerm(viewer: RequestViewer): boolean {
    const perms = viewer?.permissions;
    return Array.isArray(perms) && REQUEST_BOARD_PERMS.some(p => perms.includes(p));
}

/**
 * Not a Client, by the system Client ROLE ID: a viewer on the Client role, a viewer with no role id, or any viewer of an
 * org whose Client role cannot be placed (`clientRoleId` null) is a Client here, whatever their set holds.
 */
function notOnClientRole(viewer: RequestViewer, clientRoleId: number | null): boolean {
    if (typeof clientRoleId !== 'number') return false;
    const roleId = viewer?.roleId;
    return typeof roleId === 'number' && roleId !== clientRoleId;
}

/**
 * Whether a crew seat opens a request to this viewer: a Client reads only the requests they asked for, never one they
 * once crewed (a member moved to the Client role keeps crew rows on closed requests, and those stay their record, not
 * their read). Fail closed: a Client role that cannot be placed opens none by crew.
 */
export function readsAsResponder(viewer: RequestViewer, clientRoleId: number | null): boolean {
    return notOnClientRole(viewer, clientRoleId);
}

/**
 * The server's board rule. The Client role id decides first: a member on the system Client ROLE ID reads only their own
 * requests (readsAsResponder: never one they crew), whatever their role holds (a grant left on a Client role is never the board), and a
 * Client role that cannot be placed reads no board (fail closed). Then the board perms.
 */
export function canReadRequestBoard(viewer: RequestViewer, clientRoleId: number | null): boolean {
    return notOnClientRole(viewer, clientRoleId) && holdsRequestBoardPerm(viewer);
}

/**
 * `request:view:feedback` is a SEPARATE read boundary from board access. It appears in
 * REQUEST_BOARD_PERMS above because holding it implies working the board, but holding a
 * board perm does NOT imply entitlement to the free-text feedback a client writes about
 * a mission and the members who ran it — MEMBER_DEFAULT_PERMS carries accept/start/
 * complete and NOT this, which is Dispatcher-and-above.
 *
 * Fail-closed: no viewer, a viewer on the Client role, or a Client role that cannot be placed => no feedback.
 */
export function canViewRequestFeedback(viewer: RequestViewer, clientRoleId: number | null): boolean {
    const perms = viewer?.permissions;
    return notOnClientRole(viewer, clientRoleId) && Array.isArray(perms) && perms.includes('request:view:feedback');
}

/**
 * The facts of one request its readers are decided by, beyond the board: who asked for it (`client_id`) and who crews it
 * (`request_responders`). Read on the server from the request's own rows, never from a payload.
 */
export interface RequestReadFacts {
    requesterId: number | null;
    responderIds: readonly number[];
}

/**
 * A reader's standing towards the requests of one org, judged once from the reader alone: `board`, canReadRequestBoard;
 * `crew`, readsAsResponder (a crew seat opens a request to them: never a Client, never while the Client role cannot be placed).
 * The by-id read judges it per call (lib/db.ts), a live stream at its admission and at every re-judging (lib/live/admit.ts).
 */
export interface RequestReaderStanding {
    viewerId: number | null | undefined;
    board: boolean;
    crew: boolean;
}

/** A viewer's standing, from the viewer and their org's Client role id (null: it cannot be placed): the by-id read and the scope. */
export function requestReaderStanding(viewer: RequestViewer, clientRoleId: number | null): RequestReaderStanding {
    return { viewerId: viewer?.id, board: canReadRequestBoard(viewer, clientRoleId), crew: readsAsResponder(viewer, clientRoleId) };
}

/** Whether the standing alone settles that the reader reads every request of the org (no request's facts are needed). */
export function readsEveryRequest(standing: Pick<RequestReaderStanding, 'board'>): boolean {
    return standing.board === true;
}

/**
 * Whether the standing alone settles that the reader reads only the requests they asked for: not the board, and no crew
 * seat opens one to them (a Client, or a Client role that cannot be placed). readsRequest asks it, and so do the readers
 * that put the requester rule in SQL, so the statement can never leave out a request the rule would open
 * (tests/requestOwnOnlyParity.test.ts).
 */
export function readsOnlyOwnRequests(standing: Pick<RequestReaderStanding, 'board' | 'crew'>): boolean {
    return !readsEveryRequest(standing) && standing.crew !== true;
}

/**
 * The ONE rule for whether a reader reads one request: the board reads all; else the requester reads their own; else a crew
 * seat opens it to a reader whose standing allows one (never a Client: readsOnlyOwnRequests). A reader with no id reads
 * nothing past the board.
 */
export function readsRequest(standing: RequestReaderStanding, facts: RequestReadFacts): boolean {
    if (readsEveryRequest(standing)) return true;
    const viewerId = standing.viewerId;
    if (typeof viewerId !== 'number') return false;
    if (facts.requesterId === viewerId) return true;
    return !readsOnlyOwnRequests(standing) && facts.responderIds.includes(viewerId);
}
