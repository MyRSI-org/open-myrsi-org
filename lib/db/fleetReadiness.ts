/**
 * The officer's three working reads (fleet:manage): readiness, the bookings calendar and maintenance. Readiness
 * tests 1–3, test 4 for an operation's window.
 *
 * Worked out when read, never on a timer; each block `ok` or `unavailable`. Every hull through projectHull for this
 * viewer: a private hull is never a row here (readiness counts it apart, "not assessed"); a departed member's or a
 * Client's hull is in nothing. Operations are named through the viewer's own gate.
 */
import { supabase, moduleSwitchOf } from './common.js';
import { readOrgHulls, readLiveHullsByIds, projectHull, fleetManages, requireClientRoleId, ownerExcluded, operationRefsFor, readHullsByIds, hullFactsOf, type HullRow, type FleetOpViewer } from './fleetFilters.js';
import { readExactly, chunksOf } from './exactReads.js';
import { readSeatHoldings } from './certCurrency.js';
import { readBookings, readWindowBookings, readEndedLoanHolds, bookingViews, readWeekWindowBookings, weekBookingsAmong, type WeekBooking } from './fleetReads.js';
import { assessCrew, assessHull, crewNotAssessed, worstFirst, type CrewHolder, type CrewHoldings, type CrewSeat, type CrewVerdict, type ReadinessWindow } from '../fleet/readiness.js';
import { CONDITION_WORDS, conditionOf, coverStateOn, daysUntil, lentOf, storedOf } from '../fleet/condition.js';
import { mayReportOrMove } from '../fleet/claim.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { markFlyableCan } from './fleetRepairs.js';
import { readNewestLiveEra } from './eras.js';
import { isOperationStub } from '../operations/projection.js';
import { isGuestKey, isPersonId } from '../operations/guestProjection.js';
import { GUEST_HANDLE_FALLBACK } from '../guestLabel.js';
import type { FleetCalendarView, FleetConditionMark, FleetHull, FleetMaintenanceView, FleetReadinessRow, FleetReadinessView, OperationShipSlot, User } from '../../types.js';

/** The calendar's span and how far it may look. */
export const CALENDAR_DAYS = 7;
export const CALENDAR_MAX_AHEAD_DAYS = 365;
/** Maintenance: cover lapsing within this many days is listed. */
export const COVER_SOON_DAYS = 30;

const isShared = (r: HullRow) => r.org_owned || r.claim_level !== 'private';

/** At most this many hulls have their condition line looked up per read, from at most this many history lines. */
export const CONDITION_MARK_HULLS_MAX = 200;
export const CONDITION_MARK_READ_MAX = 1000;

/**
 * when, and by whom, each not-flyable hull was marked so: the newest 'condition' line of its signed history, kept only
 * when it names the condition the hull has now (a condition carried from v15 has no line). Readiness says "Marked
 * needs work by … on …" and Maintenance ages the row from it. A history that could not be read gives no marks: the
 * date is left out, never invented, and the block it rides in still answers.
 *
 * `unread` names the hulls whose line was NOT looked at: the read failed, the hull was past the 200 looked up, or the
 * 1,000 lines ran out before reaching it. Only a hull outside `unread` with no mark truly has no dated line.
 */
export async function conditionMarks(organizationId: string, rows: readonly HullRow[]): Promise<{ marks: Map<number, FleetConditionMark>; unread: Set<number> }> {
    if (!organizationId) throw new Error('conditionMarks: organizationId is required');
    const out = new Map<number, FleetConditionMark>();
    const broken = rows.filter((r) => conditionOf(r) !== 'flyable');
    const unread = new Set(broken.slice(CONDITION_MARK_HULLS_MAX).map((r) => r.id));
    const want = new Map(broken.slice(0, CONDITION_MARK_HULLS_MAX).map((r) => [r.id, CONDITION_WORDS[conditionOf(r)]] as const));
    if (want.size === 0) return { marks: out, unread };
    const allUnread = () => { for (const id of want.keys()) unread.add(id); return { marks: new Map<number, FleetConditionMark>(), unread }; };
    try {
        const { data, error } = await supabase.from('fleet_hull_events')
            .select('user_ship_id, to_label, actor_id, created_at')
            .eq('organization_id', organizationId)
            .eq('kind', 'condition')
            .in('user_ship_id', [...want.keys()])
            .order('created_at', { ascending: false })
            .limit(CONDITION_MARK_READ_MAX);
        if (error) return allUnread();
        const lines = (data ?? []) as Array<{ user_ship_id: number; to_label: string | null; actor_id: number | null; created_at: string }>;
        const seen = new Set<number>();
        for (const e of lines) {
            if (seen.has(e.user_ship_id)) continue;
            seen.add(e.user_ship_id);
            if (e.to_label === want.get(e.user_ship_id)) out.set(e.user_ship_id, { at: e.created_at, actorId: e.actor_id ?? null });
        }
        // Capped: a hull the lines never reached was not read, which is not the same as having no line.
        if (lines.length >= CONDITION_MARK_READ_MAX) for (const id of want.keys()) if (!seen.has(id)) unread.add(id);
    } catch {
        return allUnread();
    }
    return { marks: out, unread };
}

async function sharedHulls(organizationId: string, viewer: FleetOpViewer): Promise<{ rows: HullRow[]; privateCount: number; clientRoleId: number; project: (r: HullRow) => FleetHull | null }> {
    const [rows, clientRoleId] = await Promise.all([readOrgHulls(organizationId), requireClientRoleId(organizationId)]);
    const counted = rows.filter((r) => !ownerExcluded(r, clientRoleId));
    const manage = fleetManages(viewer);
    return {
        rows: counted.filter(isShared),
        privateCount: counted.filter((r) => !isShared(r)).length,
        clientRoleId,
        project: (r) => projectHull(r, viewer, { manage, clientRoleId }),
    };
}

/**
 * Test 4 for one operation: each of its hulls' verdict, the one every other hull takes, and whether this viewer reads the
 * operation in full (the seats read's verdict, decided whatever the Academy's switch and whether or not a seat was read).
 */
interface OperationCrew { byHull: Map<number, CrewVerdict>; otherwise: CrewVerdict; readInFull?: true }

const everyHull = (v: CrewVerdict): OperationCrew => ({ byHull: new Map(), otherwise: v });
const inFull = (v: CrewVerdict): OperationCrew => ({ ...everyHull(v), readInFull: true });
const bySort = (a: OperationShipSlot, b: OperationShipSlot) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id;

/**
 * Readiness test 4 for the operation the window is tied to. The operation is read through Operations' own seats read for this viewer (getOperationSeatsForReader, in this org: the
 * detail read's verdict, the held seats, each element's hull and the guest projection without the guests' certificates), so a draft, a PIN operation or one over the viewer's
 * clearance or markers is withheld exactly as Operations withholds it, and names nobody. Names go to `fleet:manage` (the subset's gate, held here too) who read operations
 * (`operation:get_details`'s operations:view). A hull is on the operation when an element holds it (its booking held) or a held booking for the operation names it; its seats are
 * the element's named seats, else the element itself. A seated member of another org is their guest label (allied crew, never assessed: no certificate of theirs is read); a member
 * whose role is the Client role, or cannot be placed, holds the seat unnamed. A seat may name a certificate; a holdings read that fails leaves `holdings` null and assessCrew calls
 * a seat with a member on it that asks for one unavailable, never met. With the Academy off the seats are read and their open places counted, no seat asks for a certificate and
 * each assessed verdict carries `certificatesUnchecked`. The Academy's switch unread: unavailable, and no seat is read, only the operation's head for its verdict
 * (readsOperationInFull), which still decides Free's rule for the operation's own bookings. A switch, the operation or its seats that could not be read is unavailable, as is a hull
 * an element's unread hull may hide. A seat's certificate is judged at `atMs`, the window's start (or now, when the window has begun): one whose refresh lapses before the operation
 * needs review for it.
 */
async function readOperationCrew(organizationId: string, viewer: FleetOpViewer, operationId: string | null, clientRoleId: number, bookedHullIds: ReadonlySet<number>, atMs: number): Promise<OperationCrew> {
    if (!operationId) return everyHull(crewNotAssessed('no_operation'));
    const perms = viewer.permissions ?? [];
    const readsOps = permissionSatisfied(perms, 'operations:view') || permissionSatisfied(perms, 'operations:manage');
    if (!fleetManages(viewer) || !readsOps) return everyHull(crewNotAssessed('op_withheld'));
    try {
        const [opsOn, academyOn] = await Promise.all([moduleSwitchOf(organizationId, 'operations'), moduleSwitchOf(organizationId, 'academy')]);
        if (opsOn === null) return everyHull({ state: 'unavailable' });
        // Switched off is said as it is, never as a withholding (an ally's operation stays op_withheld: its stub is one).
        if (!opsOn) return everyHull(crewNotAssessed('operations_off'));
        // Loaded when asked for: Operations' module graph stays out of every readiness read without an operation.
        const { getOperationSeatsForReader, readsOperationInFull, OP_CHILD_LIMIT } = await import('./ops.js');
        // The dispatcher's gate user is the viewer: the seats read projects for exactly that member.
        const reader = viewer as unknown as User;
        if (academyOn === null) {
            // No seat is read; the head's verdict alone says whether this viewer reads the operation. A failed head read
            // reads it not (its own bookings stay Booked), and the crew is still what the switch says.
            const verdict: CrewVerdict = { state: 'unavailable' };
            return (await readsOperationInFull(operationId, organizationId, reader).catch(() => false)) ? inFull(verdict) : everyHull(verdict);
        }
        // With the Academy off, open seats are still counted (an Operations fact); no seat asks for a certificate, so none
        // is read, and each verdict says certificates were not checked.
        const certsChecked = academyOn;
        const unchecked = (v: CrewVerdict): CrewVerdict => (certsChecked || v.state !== 'assessed' ? v : { ...v, certificatesUnchecked: true });
        const op = await getOperationSeatsForReader(operationId, organizationId, reader);
        if (!op || isOperationStub(op)) return everyHull(crewNotAssessed('op_withheld'));
        // From here the viewer reads the operation in full, whether or not its seats could be read.
        if (op.seatsUnavailable) return inFull({ state: 'unavailable' });
        const slots = op.shipSlots ?? [];
        const heldCount = slots.reduce((n, s) => n + (s.assignments ?? []).filter((a) => a.status === 'assigned').length, 0);
        // The detail read stops at its child cap: a cut list is unknown, never a seat called open.
        if (slots.length >= OP_CHILD_LIMIT || heldCount >= OP_CHILD_LIMIT) return inFull({ state: 'unavailable' });
        const roster = new Map((op.participants ?? []).map((p) => [p.userId, p]));
        const holderOf = (userId: number, applicantRoleId: number | undefined): CrewHolder => {
            if (isGuestKey(userId)) {
                const g = roster.get(userId)?.guest;
                return { kind: 'guest', handle: g?.handle || GUEST_HANDLE_FALLBACK, orgCode: g?.orgCode ?? '' };
            }
            const roleId = roster.get(userId)?.user?.roleId ?? applicantRoleId;
            if (!isPersonId(userId) || typeof roleId !== 'number' || roleId <= 0 || roleId === clientRoleId) return { kind: 'unnamed' };
            return { kind: 'member', userId };
        };
        const seatOf = (s: OperationShipSlot, element: OperationShipSlot, own: boolean): CrewSeat => ({
            slotId: s.id,
            label: own ? element.label : (s.seatRole ? `${s.label} · ${s.seatRole}` : s.label),
            capacity: s.capacity,
            wants: certsChecked && s.requiredCertification ? [{ id: s.requiredCertification.id, name: s.requiredCertification.name }] : [],
            holders: (s.assignments ?? []).filter((a) => a.status === 'assigned').map((a) => holderOf(a.userId, a.applicant?.roleId)),
        });
        const seats = new Map<number, CrewSeat[]>();
        let unread = false;
        for (const element of slots.filter((s) => !s.parentSlotId).sort(bySort)) {
            if (element.hull === undefined) continue;
            if (element.hull === null) { unread = true; continue; }
            if (!element.hull.held) continue;
            const named = slots.filter((s) => s.parentSlotId === element.id).sort(bySort);
            const add = named.length > 0 ? named.map((s) => seatOf(s, element, false)) : [seatOf(element, element, true)];
            seats.set(element.hull.userShipId, [...(seats.get(element.hull.userShipId) ?? []), ...add]);
        }
        const holdings = await seatHoldingsOf(organizationId, [...seats.values()].flat(), atMs);
        const byHull = new Map<number, CrewVerdict>();
        for (const [hullId, list] of seats) byHull.set(hullId, unchecked(assessCrew(list, holdings)));
        for (const hullId of bookedHullIds) if (!byHull.has(hullId)) byHull.set(hullId, unread ? { state: 'unavailable' } : unchecked(assessCrew([], null)));
        return { ...inFull(unread ? { state: 'unavailable' } : crewNotAssessed('not_on_operation')), byHull };
    } catch {
        return everyHull({ state: 'unavailable' });
    }
}

/**
 * What the seated members hold of the certificates their own seats ask for. Null: nobody seated is asked about (no read), or
 * the read failed (assessCrew then calls such a seat unavailable, never met). An ally's member and an unnamed holder are not
 * asked about: nothing of theirs is read. Held and stale as at `atMs`.
 */
async function seatHoldingsOf(organizationId: string, seats: readonly CrewSeat[], atMs: number): Promise<CrewHoldings | null> {
    const asked = seats.filter((s) => s.wants.length > 0);
    const members = asked.flatMap((s) => s.holders.flatMap((h) => (h.kind === 'member' ? [h.userId] : [])));
    if (members.length === 0) return null;
    try {
        return await readSeatHoldings(organizationId, asked.flatMap((s) => s.wants.map((c) => c.id)), members, atMs);
    } catch {
        return null;
    }
}

/**
 * The loan holds, among this org's held bookings over the window, that an element of the chosen operation rides. Asked only once
 * the viewer reads that operation of this org (ownOp); the slots carry no org of their own, and a hold counts only when it is
 * one of `held` (this org's). A read that fails throws: the block is then unavailable, never a lent hull called free or a clash
 * called none.
 */
async function loanHoldsRiddenBy(operationId: string, held: ReadonlyArray<{ id: string; holder_kind: string }>): Promise<Set<string>> {
    const out = new Set<string>();
    const loanHolds = held.filter((b) => b.holder_kind === 'loan').map((b) => b.id);
    for (const chunk of chunksOf(loanHolds)) {
        const { data, error } = await supabase.from('operation_ship_slots').select('fleet_booking_id')
            .eq('operation_id', operationId).in('fleet_booking_id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const r of (data ?? []) as Array<{ fleet_booking_id: string | null }>) if (r.fleet_booking_id) out.add(r.fleet_booking_id);
    }
    return out;
}

export async function readReadiness(organizationId: string, viewer: FleetOpViewer, window: ReadinessWindow, nowMs = Date.now(), operationIdAsSent: string | null = null): Promise<FleetReadinessView> {
    if (!organizationId) throw new Error('readReadiness: organizationId is required');
    // An operation's id is stored lower case and the door takes either case (isOperationIdParam): `op=ABC…` is the same operation.
    const operationId = operationIdAsSent === null ? null : operationIdAsSent.toLowerCase();
    const out: FleetReadinessView = {
        window: { startsAt: new Date(window.startMs).toISOString(), endsAt: new Date(window.endMs).toISOString() },
        rows: { status: 'unavailable' },
    };
    try {
        const { rows, privateCount, clientRoleId, project } = await sharedHulls(organizationId, viewer);
        const held = await readBookings(organizationId, { hullIds: null, states: ['held'], endsAfter: out.window.startsAt, startsBefore: out.window.endsAt });
        const refs = await operationRefsFor(organizationId, held.filter((b) => b.holder_kind === 'operation').map((b) => b.holder_id), viewer);
        const booked = new Set(held.filter((b) => b.holder_kind === 'operation' && operationId !== null && b.holder_id === operationId && b.user_ship_id !== null).map((b) => b.user_ship_id as number));
        const crew = await readOperationCrew(organizationId, viewer, operationId, clientRoleId, booked, Math.max(nowMs, window.startMs));
        // A hull's held booking FOR the chosen operation is its commitment to this window, not a clash: Free leaves it out,
        // so a hull on the operation reads by its other tests and its crew. Only when this viewer reads that operation (the
        // seats read's verdict, whatever the Academy's switch, or the clash would name it anyway): otherwise a booking's
        // holder stays unsaid (no oracle).
        const ownOp = operationId !== null && (crew.readInFull === true || refs.get(operationId)?.visible === true);
        // A loan's hold an element of the operation rides is that hull's commitment to it too: neither a clash nor Lent here,
        // and both for any other window.
        const ridden = ownOp ? await loanHoldsRiddenBy(operationId, held) : new Set<string>();
        const riddenHulls = new Set(held.filter((b) => ridden.has(b.id) && b.user_ship_id !== null).map((b) => b.user_ship_id as number));
        const blocks = (b: (typeof held)[number]) => !(ownOp && ((b.holder_kind === 'operation' && b.holder_id === operationId) || ridden.has(b.id)));
        const { marks } = await conditionMarks(organizationId, rows);
        const byHull = new Map<number, typeof held>();
        for (const b of held) if (b.user_ship_id !== null && blocks(b)) byHull.set(b.user_ship_id, [...(byHull.get(b.user_ship_id) ?? []), b]);
        const result: FleetReadinessRow[] = [];
        for (const r of rows) {
            const hull = project(r);
            if (!hull) continue;
            const mine = byHull.get(r.id) ?? [];
            const verdict = assessHull({
                claimLevel: hull.claimLevel, orgOwned: hull.orgOwned, condition: conditionOf(r), coverUntil: r.cover_until, coverLti: !!r.cover_lti,
                lentOut: lentOf(r) && !riddenHulls.has(r.id), inStorage: storedOf(r), held: mine.map((b) => ({ startsAt: b.starts_at, endsAt: b.ends_at })),
                crew: crew.byHull.get(r.id) ?? crew.otherwise,
            }, window, nowMs);
            if (!verdict) continue;
            const clashRow = verdict.clash ? mine.find((b) => b.starts_at === verdict.clash?.startsAt && b.ends_at === verdict.clash?.endsAt) : undefined;
            result.push({
                hull, failures: verdict.failures, clear: verdict.clear, crew: verdict.crew, coverNote: verdict.coverNote, ownerGated: verdict.ownerGated,
                marked: marks.get(r.id) ?? null,
                clash: verdict.clash ? {
                    ...verdict.clash,
                    operation: clashRow && clashRow.holder_kind === 'operation' ? (refs.get(clashRow.holder_id) ?? { visible: false }) : null,
                } : null,
            });
        }
        result.sort((a, b) => worstFirst(a, b) || (a.hull.name ?? a.hull.ship?.name ?? '').localeCompare(b.hull.name ?? b.hull.ship?.name ?? '') || a.hull.id - b.hull.id);
        out.rows = { status: 'ok', rows: result, assessed: result.length, clear: result.filter((x) => x.clear).length, privateCount };
    } catch { /* unavailable */ }
    return out;
}

/** The calendar's window off the wire: `from` a YYYY-MM-DD (absent = today, UTC), seven days. Null when malformed. */
export function calendarWindow(fromRaw: unknown, nowMs: number): { startMs: number; endMs: number } | null {
    let startMs: number;
    if (fromRaw === undefined || fromRaw === null || fromRaw === '') {
        startMs = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`);
    } else {
        if (typeof fromRaw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fromRaw)) return null;
        startMs = Date.parse(`${fromRaw}T00:00:00Z`);
        if (!Number.isFinite(startMs) || new Date(startMs).toISOString().slice(0, 10) !== fromRaw) return null;
    }
    if (Math.abs(startMs - nowMs) > CALENDAR_MAX_AHEAD_DAYS * 86_400_000) return null;
    return { startMs, endMs: startMs + CALENDAR_DAYS * 86_400_000 };
}

export async function readCalendar(organizationId: string, viewer: FleetOpViewer, window: { startMs: number; endMs: number }): Promise<FleetCalendarView> {
    if (!organizationId) throw new Error('readCalendar: organizationId is required');
    const out: FleetCalendarView = {
        window: { startsAt: new Date(window.startMs).toISOString(), endsAt: new Date(window.endMs).toISOString() },
        hulls: { status: 'unavailable' },
        bookings: { status: 'unavailable' },
    };
    try {
        const { rows, project } = await sharedHulls(organizationId, viewer);
        const hulls = rows.map(project).filter((h): h is FleetHull => h !== null);
        out.hulls = { status: 'ok', rows: hulls };
        // The window's bookings once, kept on the hulls projected above (never a statement per hundred hulls).
        const bookings = await readWindowBookings(organizationId, hulls.map((h) => h.id), out.window);
        // A lent hull whose loan hold ended before the window (still out, so overdue) sends that hold too: the week then
        // draws it Overdue (bookingsModel.weekBlocks), never On loan as if the loan were current.
        const lent = hulls.filter((h) => h.lentOut).map((h) => h.id);
        const overdue = lent.length === 0 ? [] : await readEndedLoanHolds(organizationId, lent, out.window.startsAt);
        const own = new Set(hulls.filter((h) => h.mine).map((h) => h.id));
        out.bookings = { status: 'ok', rows: await bookingViews(organizationId, [...bookings, ...overdue], viewer, own) };
    } catch { /* what could not be read stays unavailable */ }
    return out;
}

/**
 * The week's The org for a booking, one statement at a time: the week's held and requested bookings first
 * (readWeekWindowBookings: in SQL, never a loan's hold, exact), then only the hulls they name, live as the calendar reads them
 * (readLiveHullsByIds), each kept by the calendar's rule (sharedHulls': not a departed owner's or a Client's by the role id the
 * caller placed, never a private hull) and through projectHull for this viewer. A booking on a hull the viewer may not see
 * takes no place and is never counted (weekBookingsAmong). The whole register is never read. A loan's hold is the loan's kind,
 * never a booking, so the calendar's overdue loan holds are not read here.
 */
export async function readWeekCalendarBookings(organizationId: string, viewer: FleetOpViewer, ask: { from: string; to: string; clientRoleId: number }): Promise<WeekBooking[]> {
    if (!organizationId) throw new Error('readWeekCalendarBookings: organizationId is required');
    const rows = await readWeekWindowBookings(organizationId, ask);
    if (rows.length === 0) return [];
    const manage = fleetManages(viewer);
    const hulls = (await readLiveHullsByIds(organizationId, rows.flatMap((b) => (b.user_ship_id === null ? [] : [b.user_ship_id]))))
        .filter((r) => !ownerExcluded(r, ask.clientRoleId) && isShared(r))
        .map((r) => projectHull(r, viewer, { manage, clientRoleId: ask.clientRoleId }))
        .filter((h): h is FleetHull => h !== null);
    return weekBookingsAmong(organizationId, viewer, hulls, rows);
}

export async function readMaintenance(organizationId: string, viewer: FleetOpViewer, nowMs = Date.now()): Promise<FleetMaintenanceView> {
    if (!organizationId) throw new Error('readMaintenance: organizationId is required');
    const out: FleetMaintenanceView = { conditions: { status: 'unavailable' }, needsWork: { status: 'unavailable' }, cover: { status: 'unavailable' } };
    try {
        const { rows, project } = await sharedHulls(organizationId, viewer);
        const today = new Date(nowMs).toISOString().slice(0, 10);
        const visible = rows.map((r) => ({ r, h: project(r) })).filter((x): x is { r: HullRow; h: FleetHull } => x.h !== null);
        const cond = (c: string) => visible.filter((x) => conditionOf(x.r) === c).length;
        out.conditions = { status: 'ok', flyable: cond('flyable'), needsWork: cond('needs_work'), inRepair: cond('in_repair'), destroyed: cond('destroyed') };
        const broken = visible.filter((x) => conditionOf(x.r) === 'needs_work' || conditionOf(x.r) === 'in_repair');
        const { marks, unread } = await conditionMarks(organizationId, broken.map((x) => x.r));
        // Oldest first: the hull marked longest ago leads (the AGE stain); one with no mark (carried from v15) by its last change.
        const since = (x: { r: HullRow }) => marks.get(x.r.id)?.at ?? String(x.r.updated_at ?? '');
        const sorted = broken.sort((a, b) => since(a).localeCompare(since(b)) || a.r.id - b.r.id);
        out.needsWork = {
            status: 'ok',
            rows: sorted.map((x) => x.h),
            marks: sorted.flatMap((x) => { const m = marks.get(x.r.id); return m ? [{ userShipId: x.r.id, ...m }] : []; }),
            marksUnread: sorted.filter((x) => unread.has(x.r.id)).map((x) => x.r.id),
            // Mark flyable per row by setCondition's rule (never over a live repair; unread: hidden).
            can: await markFlyableCan(organizationId, viewer, sorted.map((x) => x.r)),
        };
        const state = (x: { r: HullRow }) => coverStateOn({ coverUntil: x.r.cover_until, coverLti: !!x.r.cover_lti }, today);
        out.cover = {
            status: 'ok',
            lti: visible.filter((x) => state(x) === 'lti').length,
            lapsingSoon: visible.filter((x) => state(x) === 'covered' && daysUntil(x.r.cover_until as string, today) <= COVER_SOON_DAYS)
                .sort((a, b) => String(a.r.cover_until).localeCompare(String(b.r.cover_until)))
                .map((x) => ({ hull: x.h, told: Math.max(0, Math.min(2, Number(x.r.cover_told ?? 0))) })),
            lapsed: visible.filter((x) => state(x) === 'lapsed').map((x) => x.h),
            notRecorded: visible.filter((x) => state(x) === 'not_recorded').length,
        };
    } catch { /* unavailable */ }
    out.claims = await readOpenClaims(organizationId, viewer, nowMs);
    return out;
}

/** Open claims one read holds (past it: unavailable, never a part). */
export const CLAIMS_READ_MAX = 1000;
const DAY_MS = 86_400_000;

/**
 * Maintenance gains `claims`, every live destroyed hull with its insurance claim open, oldest first, each through
 * projectHull for this viewer (a claim on a hull they may not see is counted in `withheld`, never named). Strict: a read
 * that fails is `unavailable`, never "no claims". Each row says whether this viewer may Settle now, by settleClaim's own
 * rule (the dispatcher's fleet:manage_own AND mayReportOrMove on a live hull), so a drawn control is never refused.
 */
async function readOpenClaims(organizationId: string, viewer: FleetOpViewer, nowMs: number): Promise<NonNullable<FleetMaintenanceView['claims']>> {
    try {
        const open = await readExactly<{ id: number; insurance_opened_at: string; insurance_due_at: string | null }>('the open claims', CLAIMS_READ_MAX,
            () => supabase.from('user_ships').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .not('insurance_opened_at', 'is', null).is('archived_at', null),
            (from, to) => supabase.from('user_ships').select('id, insurance_opened_at, insurance_due_at').eq('organization_id', organizationId)
                .not('insurance_opened_at', 'is', null).is('archived_at', null)
                .order('insurance_opened_at', { ascending: true }).order('id', { ascending: true }).range(from, to));
        if (open.length === 0) return { status: 'ok', rows: [], withheld: 0 };
        const [hulls, clientRoleId] = await Promise.all([readHullsByIds(organizationId, open.map((c) => c.id)), requireClientRoleId(organizationId)]);
        const manage = fleetManages(viewer);
        const ownGate = permissionSatisfied(viewer.permissions ?? [], 'fleet:manage_own');
        const rows: Extract<NonNullable<FleetMaintenanceView['claims']>, { status: 'ok' }>['rows'] = [];
        let withheld = 0;
        for (const c of open) {
            const row = hulls.get(c.id);
            const hull = row ? projectHull(row, viewer, { manage, clientRoleId }) : null;
            if (!hull) { withheld++; continue; }
            const daysLeft = c.insurance_due_at === null ? null : Math.max(0, Math.ceil((Date.parse(c.insurance_due_at) - nowMs) / DAY_MS));
            const facts = hullFactsOf(row as HullRow);
            rows.push({ hull, openedAt: c.insurance_opened_at, dueAt: c.insurance_due_at, daysLeft, can: { settle: ownGate && !facts.archived && mayReportOrMove(facts, viewer, manage) } });
        }
        return { status: 'ok', rows, withheld, ...(rows.length > 0 ? await claimsEra(organizationId) : {}) };
    } catch { return { status: 'unavailable' }; }
}

/**
 * Beside open claims, the org's newest live era, so a claim opened before it says so. Only with Logistics on (the era is its read,
 * `logistics_era`); a switch or an era that could not be read leaves the key out and no line is drawn (never a guess). Display only:
 * nothing is settled or written.
 */
async function claimsEra(organizationId: string): Promise<{ era?: { number: number; name: string; startedAt: string } | null }> {
    try {
        if ((await moduleSwitchOf(organizationId, 'logistics')) !== true) return {};
        return { era: await readNewestLiveEra(organizationId) };
    } catch { return {}; }
}
