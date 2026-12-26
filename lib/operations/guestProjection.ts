// =============================================================================
// The guest projection and the ally mirror
// =============================================================================
// Pure. Every operation read path hands the operation the viewer may read in full (lib/operations/projection.ts first)
// through lib/db/opGuests.ts projectOperationsForReader, which reads the facts and calls these two:
//
//   projectOperationGuests  every person the operation names who is of ANOTHER org than the viewer's (an ally's member
//                           To the host, the host's and a third org's members to an ally) becomes their guest. Never
//                           a name, avatar, rank, unit, user id or Discord id. mirrorOperationForAlly a viewer whose
//                           org is an accepted ally, not the host, reads the mirror: name, timing and phase, the
//                           seats, their own people in full, guests by label, the briefing, and their own log and
//                           debrief lines, with every act they have today kept. The host's money, comms plan, staff
//                           notes, unit, Discord, other log lines and other debrief lines stay with the host.
//
// The mirror reads the guest-projected operation: the viewer's own people are the ids in `own`, everyone else a key.

import { UserRole, type HydratedOperation, type OperationGuest, type User } from '../../types.js';
import { guestLabelText, type GuestLabel } from '../guestLabel.js';

/** One person of another org on one operation, as the viewer reads them. */
export interface GuestPerson {
    /** The guest key (guestKeyOf): negative, stable for this person on this operation. */
    readonly key: number;
    readonly label: GuestLabel;
    /** Only for someone on the roster; null when the certificates could not be read. */
    readonly certifications: OperationGuest['certifications'];
}

/** A real member id (a guest key, 0 and the unknown placeholder are not). */
export const isPersonId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A guest key as the projection writes it (a negative safe integer). */
export const isGuestKey = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v < 0;

const authorIdOf = (l: { author?: { id?: number } | null }): unknown => (l as { authorId?: unknown }).authorId ?? l.author?.id;

/** Every member id the operation names, ascending: the people the projection must place in an org. */
export function personIdsOf(op: HydratedOperation): number[] {
    const ids = new Set<number>();
    const add = (v: unknown): void => { if (isPersonId(v)) ids.add(v); };
    add(op.ownerId); add(op.owner?.id); add(op.aarSubmittedBy); add(op.settledBy);
    for (const p of op.participants ?? []) { add(p.userId); add(p.payoutPaidBy); }
    for (const l of op.log ?? []) add(authorIdOf(l));
    for (const e of op.aarEntries ?? []) { add(e.authorId); add(e.author?.id); add(e.assigneeId); add(e.assignee?.id); add(e.doneBy); }
    for (const s of op.shipSlots ?? []) {
        add(s.hull?.ownerId);
        for (const a of s.assignments ?? []) { add(a.userId); add(a.assignedBy); add(a.applicant?.id); }
    }
    for (const t of op.tasks ?? []) { add(t.assignedUserId); add(t.assignedUser?.id); }
    for (const n of op.commandNodes ?? []) { add(n.assignedUserId); add(n.assignedUser?.id); }
    for (const d of op.runDeputies ?? []) add(d.userId);
    for (const i of op.intents?.people ?? []) add(i.userId);
    for (const w of op.debrief?.whoFlew ?? []) add(w.userId);
    for (const w of op.debrief?.neverSeated ?? []) add(w.userId);
    for (const l of op.logistics ?? []) add(l.fulfilledByUserId);
    const basis = op.splitBasis && 'basis' in op.splitBasis ? op.splitBasis.basis : null;
    for (const w of basis?.weights ?? []) add(w.user_id);
    for (const h of basis?.hulls ?? []) add(h.user_id);
    return [...ids].sort((a, b) => a - b);
}

/** The member a guest is drawn as: the label for a name, the key for an id, nothing of theirs. */
export function guestUserOf(g: GuestPerson): User {
    return {
        id: g.key,
        discordId: '',
        name: guestLabelText(g.label),
        avatarUrl: '',
        rsiHandle: '',
        role: UserRole.Member,
        roleId: 0,
        isDuty: false,
        permissions: [],
        createdAt: '',
    };
}

/**
 * The lines the server writes into an operation's log itself (lib/db/ops.ts), each its actor's name first: what each says,
 * without anybody's name, for a line whose stored words a reader of another org may not read. People's own words (a note,
 * an order, an alert, an EAM) are not here: they are the writer's, read under the writer's label.
 */
const SYSTEM_LINE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    UPDATE: 'updated operation details',
    STATUS_CHANGE: 'changed a status',
    JOIN: 'joined the operation',
    LEAVE: 'left the operation',
    ADD_MEMBER: 'added a member to the roster',
    PHASE: 'opened a phase',
    CHANGE: 'changed the order',
    UEC_DEPOSIT: 'deposited aUEC',
    UEC_COST: 'recorded a cost',
    ALLY_INVITE: 'invited an allied organization',
    ALLY_REMOVE: 'removed an allied organization',
});

/**
 * An ADD_MEMBER line that names nobody: the writer's words when the member added is of another org than the one adding
 * them (lib/db/ops.ts addOperationParticipant), and what a reader gets for a stored line naming someone not their own.
 */
export const ADD_MEMBER_NEUTRAL = 'A member was added to the roster.';

/**
 * A log line's words as this reader may read them (a name never crosses between orgs, not even inside the text). A line
 * the server wrote under a guest's name: the label for the name (the rest of the words kept only when they follow the
 * author's own name, which the read holds; otherwise the line's kind in words). An ADD_MEMBER line on an operation with
 * another org on it names a second person: kept only when that person is the reader's own (a roster member's name, as
 * the read holds it), otherwise ADD_MEMBER_NEUTRAL. Anything else is as stored.
 */
function guestSafeLogText(
    l: { entryType?: string; logEntry?: string; author?: { name?: string } | null },
    author: GuestPerson | null,
    ownNames: ReadonlySet<string>,
    joint: boolean,
): string | undefined {
    const text = l.logEntry;
    const type = l.entryType ?? '';
    if (typeof text !== 'string' || !(type in SYSTEM_LINE_WORDS)) return text;
    if (type === 'ADD_MEMBER') {
        if (author) return ADD_MEMBER_NEUTRAL;
        if (!joint) return text;
        return [...ownNames].some((n) => text.startsWith(`${n} added by `)) ? text : ADD_MEMBER_NEUTRAL;
    }
    if (!author) return text;
    const real = l.author?.name;
    const rest = real && text.startsWith(`${real} `) ? text.slice(real.length + 1) : SYSTEM_LINE_WORDS[type];
    return `${guestLabelText(author.label)} ${rest}`;
}

const guestOf = (g: GuestPerson): OperationGuest => ({
    handle: g.label.handle,
    orgCode: g.label.orgCode,
    certifications: g.certifications === null ? null : g.certifications.map((c) => ({ id: c.id, name: c.name })),
});

/**
 * The operation with every person of another org than the viewer's as their guest. `own` holds the viewer's org's
 * members among the operation's people; `guests` every other one of them (lib/db/opGuests.ts reads both). A person in
 * neither was never placed: the read throws (fail closed), never a name sent on a guess. Never mutates `op`.
 */
export function projectOperationGuests<T extends HydratedOperation>(op: T, own: ReadonlySet<number>, guests: ReadonlyMap<number, GuestPerson>): T {
    const guest = (id: unknown): GuestPerson | null => {
        if (!isPersonId(id) || own.has(id)) return null;
        const g = guests.get(id);
        if (!g) throw new Error('guest projection: a person of another org was not read');
        return g;
    };
    const idOf = <V>(v: V): V | number => { const g = guest(v); return g ? g.key : v; };
    const userOf = (u: User | undefined): User | undefined => {
        const g = u ? guest(u.id) : null;
        return g ? guestUserOf(g) : u;
    };
    const nameOf = (g: GuestPerson): string => guestLabelText(g.label);

    const out: T = { ...op };
    out.ownerId = idOf(op.ownerId) as number;
    out.owner = userOf(op.owner) as User;
    if (op.aarSubmittedBy !== undefined) out.aarSubmittedBy = idOf(op.aarSubmittedBy) as number;
    if (op.settledBy !== undefined && op.settledBy !== null) out.settledBy = idOf(op.settledBy) as number;
    out.participants = (op.participants ?? []).map((p) => {
        const g = guest(p.userId);
        if (!g) return p.payoutPaidBy === undefined ? p : { ...p, payoutPaidBy: idOf(p.payoutPaidBy) as number };
        // Their seat, hull, answer and the certificates both halves allow; their own fleet record never. The share and the
        // paid stamp are the host's own payout record (jointOpPayoutsHostOnly): kept for the host, and the mirror takes
        // the money off every row for anyone else.
        const { user: _user, userShipId: _hullRecord, ...kept } = p;
        const paid = p.payoutPaidBy === undefined ? {} : { payoutPaidBy: idOf(p.payoutPaidBy) as number };
        return { ...kept, ...paid, userId: g.key, user: guestUserOf(g), guest: guestOf(g) };
    });
    // The names the reader may read in a log line's words: their own org's people on the roster, as the read holds them.
    const ownNames = new Set<string>();
    for (const p of op.participants ?? []) if (isPersonId(p.userId) && own.has(p.userId) && p.user?.name) ownNames.add(p.user.name);
    const joint = guests.size > 0;
    out.log = (op.log ?? []).map((l) => {
        const g = guest(authorIdOf(l));
        const logEntry = guestSafeLogText(l, g, ownNames, joint);
        const words = logEntry === l.logEntry ? {} : { logEntry: logEntry as string };
        return g ? { ...l, ...words, authorId: g.key, author: { id: g.key, name: nameOf(g) } } : { ...l, ...words };
    });
    if (op.aarEntries) {
        out.aarEntries = op.aarEntries.map((e) => {
            const next = { ...e, authorId: idOf(e.authorId) as number };
            if (e.author) next.author = userOf(e.author);
            if (e.assigneeId !== undefined) next.assigneeId = idOf(e.assigneeId) as number;
            if (e.assignee) next.assignee = userOf(e.assignee);
            if (e.doneBy !== undefined) next.doneBy = idOf(e.doneBy) as number;
            return next;
        });
    }
    if (op.shipSlots) {
        out.shipSlots = op.shipSlots.map((s) => ({
            ...s,
            ...(s.hull ? { hull: { ...s.hull, ownerId: idOf(s.hull.ownerId) as number } } : {}),
            assignments: (s.assignments ?? []).map((a) => {
                const g = guest(a.userId);
                const next = { ...a, userId: idOf(a.userId) as number };
                if (a.assignedBy !== undefined) next.assignedBy = idOf(a.assignedBy) as number;
                if (a.applicant) next.applicant = userOf(a.applicant);
                if (g) delete next.userShipId;
                return next;
            }),
        }));
    }
    if (op.tasks) {
        out.tasks = op.tasks.map((t) => (guest(t.assignedUserId ?? t.assignedUser?.id)
            ? { ...t, assignedUserId: idOf(t.assignedUserId) as number, assignedUser: userOf(t.assignedUser) }
            : t));
    }
    if (op.commandNodes) {
        out.commandNodes = op.commandNodes.map((n) => (guest(n.assignedUserId ?? n.assignedUser?.id)
            ? { ...n, assignedUserId: idOf(n.assignedUserId) as number, assignedUser: userOf(n.assignedUser) }
            : n));
    }
    if (op.runDeputies) {
        out.runDeputies = op.runDeputies.map((d) => { const g = guest(d.userId); return g ? { userId: g.key, name: nameOf(g) } : d; });
    }
    if (op.intents?.people) {
        out.intents = {
            ...op.intents,
            people: op.intents.people.map((i) => { const g = guest(i.userId); return g ? { userId: g.key, intent: i.intent, name: nameOf(g), avatarUrl: null } : i; }),
        };
    }
    if (op.debrief) {
        out.debrief = {
            ...op.debrief,
            whoFlew: op.debrief.whoFlew.map((w) => ({ ...w, userId: idOf(w.userId) as number })),
            neverSeated: op.debrief.neverSeated.map((w) => ({ ...w, userId: idOf(w.userId) as number })),
        };
    }
    if (op.logistics) {
        out.logistics = op.logistics.map((l) => (l.fulfilledByUserId === undefined ? l : { ...l, fulfilledByUserId: idOf(l.fulfilledByUserId) as number }));
    }
    // 041: the split's basis is the host's payout record. A person of another org in it is their key, as on the
    // roster; the mirror then drops it whole.
    if (op.splitBasis && 'basis' in op.splitBasis) {
        const b = op.splitBasis.basis;
        out.splitBasis = {
            state: op.splitBasis.state,
            basis: {
                ...b,
                weights: b.weights.map((w) => ({ ...w, user_id: idOf(w.user_id) as number })),
                hulls: b.hulls.map((h) => ({ ...h, user_id: idOf(h.user_id) as number })),
            },
        };
    }
    return out;
}

/**
 * What the mirror never carries: the host's money (its split's basis included, 041), its staff notes and code, its unit,
 * its Discord, its template and its series.
 */
const MIRROR_WITHHELD = [
    'totalUec', 'totalCosts', 'payoutMode', 'splitBasis', 'settleReadyAt', 'settledAt', 'settledBy',
    'joinCode', 'commanderNotes', 'unit', 'unitId',
    'discordEventId', 'discordAnnouncementChannelId', 'discordAnnouncementMessageId', 'discordStartNotice', 'templateId',
    // A series is the host's own schedule; an ally invited to one instance reads that one operation.
    'series', 'seriesSeq', 'seriesDetachedAt',
] as const;

/**
 * A logged order (operation:issue_order): part of the briefing the ally reads. Only an ORDER line: a CHANGE line carries a
 * heading too ('admin' or 'command', lib/db/ops.ts logLiveChange) but is the host's own log, its words the host member's
 * name first.
 */
const isLoggedOrder = (l: { entryType?: string }): boolean => l.entryType === 'ORDER';

/**
 * The mirror of a GUEST-PROJECTED operation for a viewer whose org is not its host (an accepted ally; the read paths
 * admit no one else). Kept: name, timing and phase, the seats and their holders, the roster, the briefing (the mission
 * line, situation, ROE, places, phases, schedule, tasks, the command list, the board and the logged orders), logistics
 * (an ally fulfils), the debrief's facts and summary, and the ally's own log and debrief lines (authored by their org, or
 * an action that lands on one of them). Withheld: the money (`tracksUec` false), the comms plan but the operation net,
 * the staff notes and code, the host's unit and Discord, the host's other log lines and other debrief lines, every org's
 * link but the viewer's own, and the host unit and fleet group on a task or a command role. The host's own viewer gets
 * the operation back unchanged. Never mutates `op`.
 */
export function mirrorOperationForAlly<T extends HydratedOperation>(op: T, viewerOrgId: string, own: ReadonlySet<number>): T {
    if (!op.organizationId || op.organizationId === viewerOrgId) return op;
    const out = { ...op, mirror: true as const, tracksUec: false } as T;
    // A seat's certificate is the host's own structure, and an ally's member is never assessed against it.
    if (op.shipSlots) out.shipSlots = op.shipSlots.map(({ requiredCertification: _hostOnly, ...slot }) => slot);
    const bag = out as unknown as Record<string, unknown>;
    for (const k of MIRROR_WITHHELD) delete bag[k];
    out.commsPlan = (op.commsPlan ?? []).some((e) => e?.provider === 'op_radio') ? [{ provider: 'op_radio' }] : [];
    out.participants = (op.participants ?? []).map((p) => {
        const { payoutSharePercent: _share, payoutPaidAt: _paidAt, payoutPaidBy: _paidBy, ...kept } = p;
        return kept;
    });
    out.alliedOrgs = (op.alliedOrgs ?? []).filter((a) => a.organizationId === viewerOrgId).map(({ profile: _profile, ...a }) => a);
    const ours = (id: unknown): boolean => isPersonId(id) && own.has(id);
    out.log = (op.log ?? []).filter((l) => isLoggedOrder(l) || ours(authorIdOf(l)));
    if (op.aarEntries) out.aarEntries = op.aarEntries.filter((e) => ours(e.authorId) || ours(e.assigneeId));
    if (op.tasks) out.tasks = op.tasks.map(({ assignedUnit: _unit, assignedUnitId: _unitId, ...t }) => t);
    if (op.commandNodes) {
        out.commandNodes = op.commandNodes.map(({ assignedUnit: _unit, assignedUnitId: _unitId, fleetGroup: _group, fleetGroupId: _groupId, ...n }) => n);
    }
    if (op.intents?.people) {
        const { people: _people, ...counts } = op.intents;
        out.intents = counts;
    }
    return out;
}
