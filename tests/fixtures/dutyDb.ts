// The duty world on the fleet fake's constraint-true spine (tests/fixtures/fleetDb.ts), for the crew, board, mode-flip
// and element-hull tests. It replaces `lib/supabaseServer.js`, so the REAL lib/db/duty.ts, dutyCrews.ts and
// fleetBookings.ts run against it.
//
// Migration 031, written out HERE independently of lib/ (a witness, not a copy):
//   - the uniques: one live callsign per org whatever its case, one open membership per shift, one open lead and one
//     open pilot per element (23505);
//   - duty_shift_opened (a live shift inserted gets its solo and its lead pilot membership), duty_shift_closed (the open
//     membership leaves at the shift's end, then duty_after_leave), duty_element_stood_down (whoever is still in it
//     leaves, each live shift gets a solo of its own, its held bookings are released `stood_down`);
//   - duty_after_leave: the leaver's own hull released (`released`), then an element with nobody on a live shift stands
//     down `empty`, else the lead passes to the earliest remaining member;
//   - duty_move_to_crew and duty_leave_crew with their plain codes (P0001 NOT_IN_ORG, NOT_LIVE, SEAT_TAKEN, CALLSIGN_TAKEN);
//     a refused call writes nothing (one transaction);
//   - duty_watches' window CHECK (30 minutes to 12 hours, 23514) and its EXCLUDE (one holder, one place at a time:
//     two held slots of one holder whose half-open windows overlap, 23P01), on insert AND update.
// The service_requests `responders:request_responders!inner(col)` reads (who and which crew is Tasked) are answered here.
import { makeFleetDb, type DbError, type FakeFleetDb, type Row } from './fleetDb';

export const ORG = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4, otherClient: 11, otherMember: 12 } as const;
export const M = { lead: 7, mate: 8, third: 9, officer: 10, client: 12, outsider: 21 } as const;
export const HULL = { leads: 1, mates: 2, orgShip: 3, foreign: 9 } as const;
export const HOUR = 3_600_000;
export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

const MEMBER_PERMS = ['user:toggle_duty', 'fleet:view', 'fleet:manage_own'];
export const PERMS = {
    member: MEMBER_PERMS,
    dispatcher: [...MEMBER_PERMS, 'request:dispatch'],
    fleetOfficer: [...MEMBER_PERMS, 'fleet:manage'],
    deskOnly: ['request:dispatch'],
};

let uuidN = 0;
const uuid = (prefix: string) => `${prefix}-0000-4000-8000-${(++uuidN).toString(16).padStart(12, '0')}`;
const nil = (v: unknown) => v === null || v === undefined;
const ms = (v: unknown) => Date.parse(String(v));
const later = (a: unknown, b: unknown) => (ms(a) >= ms(b) ? String(a) : String(b));
const p0001 = (message: string) => ({ data: null, error: { code: 'P0001', message } as DbError });

export interface FakeDutyDb extends FakeFleetDb {
    /** A live shift for the member, as duty:start would leave it (its solo by the trigger). */
    startShift(userId: number, over?: Row): Row;
    openMembership(shiftId: string): Row | undefined;
    elementOf(shiftId: string): Row | undefined;
    crewOf(userId: number): Row | undefined;
    liveShift(userId: number): Row | undefined;
    /** A published slot (no holder unless given), as duty:add_watches would leave it. */
    addWatch(over?: Row): Row;
}

export function makeDutyDb(): FakeDutyDb {
    const self = {} as { db: FakeDutyDb };
    const t = (name: string): Row[] => (self.db.tables[name] ||= []);
    const nowIso = () => new Date().toISOString();

    const openSolo = (org: string, shiftId: string, at: string): string | null => {
        const shift = t('duty_shifts').find((s) => s.id === shiftId && s.organization_id === org && nil(s.ended_at));
        if (!shift) return null;
        const open = t('duty_element_members').find((m) => m.shift_id === shiftId && m.organization_id === org && nil(m.left_at));
        if (open) return open.element_id as string;
        const el: Row = { id: uuid('e0e0e0e0'), organization_id: org, kind: 'solo', callsign: null, capability: null, net: null, formed_by: shift.user_id, formed_at: at, stood_down_at: null, stood_down_reason: null, stood_down_by: null };
        t('duty_elements').push(el);
        t('duty_element_members').push({ id: uuid('a0a0a0a0'), organization_id: org, element_id: el.id, shift_id: shiftId, seat: 'pilot', is_lead: true, joined_at: at, left_at: null });
        return el.id as string;
    };

    const standDown = (el: Row, at: string, reason: string, by: number | null) => {
        el.stood_down_at = later(at, el.formed_at);
        el.stood_down_reason = reason;
        el.stood_down_by = by;
        elementStoodDown(el);
    };

    const elementStoodDown = (el: Row) => {
        const closed: string[] = [];
        for (const m of t('duty_element_members')) {
            if (m.element_id === el.id && m.organization_id === el.organization_id && nil(m.left_at)) {
                m.left_at = later(el.stood_down_at, m.joined_at);
                closed.push(m.shift_id as string);
            }
        }
        for (const s of closed) openSolo(el.organization_id as string, s, el.stood_down_at as string);
        const now = Date.now();
        for (const b of t('fleet_bookings')) {
            if (b.organization_id === el.organization_id && b.holder_kind === 'element' && b.holder_id === el.id && b.state === 'held' && ms(b.ends_at) > now) {
                Object.assign(b, { state: 'released', ended_at: nowIso(), ended_reason: 'stood_down' });
            }
        }
    };

    const liveShiftRow = (shiftId: unknown) => t('duty_shifts').find((s) => s.id === shiftId && nil(s.ended_at));

    const afterLeave = (org: string, elementId: string, userId: number, at: string) => {
        const el = t('duty_elements').find((e) => e.id === elementId && e.organization_id === org && nil(e.stood_down_at));
        if (!el) return;
        const now = Date.now();
        for (const b of t('fleet_bookings')) {
            if (b.organization_id !== org || b.holder_kind !== 'element' || b.holder_id !== elementId || b.state !== 'held' || ms(b.ends_at) <= now) continue;
            const hull = t('user_ships').find((u) => u.id === b.user_ship_id);
            if (hull && hull.user_id === userId && hull.org_owned !== true) Object.assign(b, { state: 'released', ended_at: nowIso(), ended_reason: 'released' });
        }
        const remaining = t('duty_element_members')
            .filter((m) => m.element_id === elementId && m.organization_id === org && nil(m.left_at) && liveShiftRow(m.shift_id))
            .sort((a, b) => ms(a.joined_at) - ms(b.joined_at) || String(a.id).localeCompare(String(b.id)));
        if (remaining.length === 0) { standDown(el, at, 'empty', null); return; }
        if (!remaining.some((m) => m.is_lead === true)) {
            for (const m of t('duty_element_members')) if (m.element_id === elementId && nil(m.left_at)) m.is_lead = false;
            remaining[0].is_lead = true;
        }
    };

    const closeMembership = (org: string, shiftId: string, at: string): Row | undefined => {
        const m = t('duty_element_members').find((x) => x.shift_id === shiftId && x.organization_id === org && nil(x.left_at));
        if (m) m.left_at = later(at, m.joined_at);
        return m;
    };

    const crewLive = (org: string, elementId: string, now: number) => {
        const el = t('duty_elements').find((e) => e.id === elementId && e.organization_id === org);
        if (!el || el.kind !== 'crew' || !nil(el.stood_down_at)) return false;
        return t('duty_element_members').some((m) => m.element_id === elementId && nil(m.left_at)
            && t('duty_shifts').some((s) => s.id === m.shift_id && nil(s.ended_at) && ms(s.ends_at) > now));
    };

    const db = makeFleetDb({
        columns: {
            users: ['is_duty', 'unit_id', 'departed_at', 'former_member_no'],
            // What the request writers read and write on a tasking, and the bring-on's away and ban reads.
            status_history: ['request_id', 'status', 'updated_by', 'note', 'client_visible'],
            member_absences: ['id', 'organization_id', 'user_id', 'starts_on', 'ends_on', 'ended_at', 'ended_by', 'notified_at', 'updated_at', 'created_by'],
            organization_bans: ['id', 'organization_id', 'user_id', 'discord_id', 'reason', 'expires_at', 'banned_at', 'lifted_at'],
            settings: ['id', 'organization_id', 'key', 'value'],
            user_presence: ['user_id', 'organization_id', 'last_active_at'],
            service_types: ['id', 'organization_id', 'name', 'icon', 'color', 'description', 'is_active', 'created_at', 'discord_channel_id'],
            specialization_tags: ['id', 'organization_id', 'name'],
            service_requests: ['id', 'organization_id', 'status', 'client_id', 'created_at', 'service_type', 'lead_responder_id', 'updated_at', 'queued_reason', 'accepted_at', 'triaged_at', 'closed_at', 'urgency'],
            request_responders: ['request_id', 'user_id', 'element_id', 'crew_callsign'],
            duty_shifts: ['id', 'organization_id', 'user_id', 'capability', 'channel', 'location', 'started_at', 'ends_at', 'topped_up_at', 'ended_at', 'ended_reason', 'cleared_by', 'created_at'],
            duty_elements: ['id', 'organization_id', 'kind', 'callsign', 'capability', 'net', 'formed_by', 'formed_at', 'stood_down_at', 'stood_down_reason', 'stood_down_by'],
            duty_element_members: ['id', 'organization_id', 'element_id', 'shift_id', 'seat', 'is_lead', 'joined_at', 'left_at'],
            duty_watches: ['id', 'organization_id', 'capability', 'starts_at', 'ends_at', 'holder_id', 'claimed_at', 'reminded_at', 'gap_told_at', 'created_by', 'created_at'],
            // The bring-on asks whether its target's role can end a shift (userHoldsPermission's role half).
            role_permissions: ['role_id', 'permission_id'],
            permissions: ['id', 'name'],
        },
        rels: {
            'role_permissions.permissions': 'permission_id',
            'duty_element_members.duty_elements!duty_element_members_element_fkey': 'element_id',
            'duty_element_members.duty_shifts!duty_element_members_shift_fkey': 'shift_id',
        },
        timeCols: ['started_at', 'topped_up_at', 'formed_at', 'stood_down_at', 'joined_at', 'left_at', 'claimed_at', 'last_active_at', 'reminded_at', 'gap_told_at'],
        newId: (table) => (table.startsWith('duty_') ? uuid(table === 'duty_shifts' ? 'f0f0f0f0' : 'e1e1e1e1') : undefined),
        defaults: {
            duty_element_members: { is_lead: false },
        },
        violation: (table, row, others) => {
            const dup = (name: string) => ({ code: '23505', message: `duplicate key value violates unique constraint "${name}"` });
            // 002's one open row per member (a second desk's bring-on races into it).
            if (table === 'duty_shifts' && nil(row.ended_at)
                && others.some((o) => o.organization_id === row.organization_id && o.user_id === row.user_id && nil(o.ended_at))) return dup('uq_duty_shifts_one_live_per_member');
            if (table === 'duty_elements' && row.kind === 'crew' && nil(row.stood_down_at)) {
                const key = String(row.callsign).toLowerCase();
                if (others.some((o) => o.organization_id === row.organization_id && o.kind === 'crew' && nil(o.stood_down_at) && String(o.callsign).toLowerCase() === key)) return dup('duty_elements_one_live_callsign');
            }
            if (table === 'duty_watches') {
                const len = ms(row.ends_at) - ms(row.starts_at);
                if (!(len >= 30 * 60_000 && len <= 12 * HOUR)) return { code: '23514', message: 'new row violates check constraint "duty_watches_window_check"' };
                if (!nil(row.holder_id) && nil(row.claimed_at)) return { code: '23514', message: 'new row violates check constraint "duty_watches_claimed_check"' };
                if (!nil(row.holder_id) && others.some((o) => o.id !== row.id && o.holder_id === row.holder_id
                    && ms(o.starts_at) < ms(row.ends_at) && ms(row.starts_at) < ms(o.ends_at))) {
                    return { code: '23P01', message: 'conflicting key value violates exclusion constraint "duty_watches_one_place"' };
                }
            }
            if (table === 'duty_element_members' && nil(row.left_at)) {
                const open = others.filter((o) => nil(o.left_at));
                if (open.some((o) => o.shift_id === row.shift_id)) return dup('duty_element_members_one_open_per_shift');
                if (row.is_lead === true && open.some((o) => o.element_id === row.element_id && o.is_lead === true)) return dup('duty_element_members_one_lead');
                if (row.seat === 'pilot' && open.some((o) => o.element_id === row.element_id && o.seat === 'pilot')) return dup('duty_element_members_one_pilot');
            }
            return null;
        },
        after: (table, verb, rows) => {
            for (const { before, after } of rows) {
                if (table === 'duty_shifts' && verb === 'insert' && nil(after.ended_at)) openSolo(after.organization_id as string, after.id as string, after.started_at as string);
                if (table === 'duty_shifts' && verb === 'update' && before && nil(before.ended_at) && !nil(after.ended_at)) {
                    const m = closeMembership(after.organization_id as string, after.id as string, after.ended_at as string);
                    if (m) afterLeave(after.organization_id as string, m.element_id as string, after.user_id as number, after.ended_at as string);
                }
                if (table === 'duty_elements' && verb === 'update' && before && nil(before.stood_down_at) && !nil(after.stood_down_at)) elementStoodDown(after);
            }
        },
        rpc: {
            // duty_take_watch (045, 054), modelled: one synchronous step, the claim on the holder, on the holding 15 minutes old (054)
            // AND on that holder having no live shift; an overlap with the taker's other watch raises 23P01 from the UPDATE.
            duty_take_watch: (a) => {
                const org = a.p_org as string; const now = Date.now();
                const slot = t('duty_watches').find((w) => w.id === a.p_watch && w.organization_id === org && w.holder_id === a.p_holder && ms(w.ends_at) > now);
                const live = t('duty_shifts').some((s) => s.organization_id === org && s.user_id === a.p_holder && nil(s.ended_at) && ms(s.ends_at) > now);
                if (!slot) return { data: 'gone', error: null };
                if (live) return { data: 'on_duty', error: null };
                if (ms(slot.claimed_at) > now - 15 * 60_000) return { data: 'gone', error: null };
                const clash = t('duty_watches').some((w) => w.id !== slot.id && w.holder_id === a.p_taker && ms(w.starts_at) < ms(slot.ends_at) && ms(slot.starts_at) < ms(w.ends_at));
                if (clash) return { data: null, error: { code: '23P01', message: 'conflicting key value violates exclusion constraint "duty_watches_one_place"' } };
                Object.assign(slot, { holder_id: a.p_taker, claimed_at: new Date(now).toISOString(), reminded_at: null });
                return { data: 'taken', error: null };
            },
            duty_move_to_crew: (a) => {
                const org = a.p_org as string; const now = Date.now(); const at = new Date(now).toISOString();
                const shift = t('duty_shifts').find((s) => s.id === a.p_shift && s.organization_id === org);
                if (!shift) return p0001('NOT_IN_ORG');
                if (!nil(shift.ended_at) || ms(shift.ends_at) <= now) return p0001('NOT_LIVE');
                const target = a.p_element as string | null;
                if (target && !t('duty_elements').some((e) => e.id === target && e.organization_id === org)) return p0001('NOT_IN_ORG');
                const old = t('duty_element_members').find((m) => m.shift_id === shift.id && nil(m.left_at));
                if (target && old?.element_id === target) return { data: null, error: { code: '22023', message: 'already in this crew' } };
                if (target) {
                    if (!crewLive(org, target, now)) return p0001('NOT_LIVE');
                    if (a.p_seat === 'pilot' && t('duty_element_members').some((m) => m.element_id === target && nil(m.left_at) && m.seat === 'pilot')) return p0001('SEAT_TAKEN');
                } else {
                    const key = String(a.p_callsign).toLowerCase();
                    if (t('duty_elements').some((e) => e.organization_id === org && e.kind === 'crew' && nil(e.stood_down_at) && String(e.callsign).toLowerCase() === key)) return p0001('CALLSIGN_TAKEN');
                }
                if (old) { closeMembership(org, shift.id as string, at); afterLeave(org, old.element_id as string, shift.user_id as number, at); }
                let elementId = target;
                if (!target) {
                    const el: Row = { id: uuid('c0c0c0c0'), organization_id: org, kind: 'crew', callsign: a.p_callsign, capability: a.p_capability ?? null, net: a.p_net ?? null, formed_by: shift.user_id, formed_at: at, stood_down_at: null, stood_down_reason: null, stood_down_by: null };
                    t('duty_elements').push(el);
                    elementId = el.id as string;
                }
                const lead = !target || !t('duty_element_members').some((m) => m.element_id === target && nil(m.left_at) && m.is_lead === true);
                const mem: Row = { id: uuid('a1a1a1a1'), organization_id: org, element_id: elementId, shift_id: shift.id, seat: a.p_seat, is_lead: lead, joined_at: at, left_at: null };
                t('duty_element_members').push(mem);
                return { data: { elementId, membershipId: mem.id, leftElementId: old?.element_id ?? null }, error: null };
            },
            duty_leave_crew: (a) => {
                const org = a.p_org as string; const now = Date.now(); const at = new Date(now).toISOString();
                const shift = t('duty_shifts').find((s) => s.id === a.p_shift && s.organization_id === org);
                if (!shift) return p0001('NOT_IN_ORG');
                if (!nil(shift.ended_at) || ms(shift.ends_at) <= now) return p0001('NOT_LIVE');
                const old = t('duty_element_members').find((m) => m.shift_id === shift.id && nil(m.left_at));
                const kind = old ? t('duty_elements').find((e) => e.id === old.element_id)?.kind : null;
                if (old && kind === 'solo') return { data: { elementId: old.element_id, leftElementId: null }, error: null };
                if (old) { closeMembership(org, shift.id as string, at); afterLeave(org, old.element_id as string, shift.user_id as number, at); }
                return { data: { elementId: openSolo(org, shift.id as string, at), leftElementId: old?.element_id ?? null }, error: null };
            },
            // 031's duty_task_element: the request, the actor and the element this org's (NOT_IN_ORG), the element live
            // with somebody on a live shift (NOT_LIVE); then one row per open member in ONE statement (a member already
            // responding keeps their row, gaining the element and callsign only where NULL). The new member ids, ascending.
            duty_task_element: (a) => {
                const org = a.p_org as string; const now = Date.now();
                if (!t('service_requests').some((r) => r.id === a.p_request && r.organization_id === org)) return p0001('NOT_IN_ORG');
                if (!t('users').some((u) => u.id === a.p_by && u.organization_id === org)) return p0001('NOT_IN_ORG');
                const el = t('duty_elements').find((e) => e.id === a.p_element && e.organization_id === org);
                if (!el) return p0001('NOT_IN_ORG');
                const open = t('duty_element_members')
                    .filter((m) => m.element_id === el.id && nil(m.left_at))
                    .map((m) => t('duty_shifts').find((s) => s.id === m.shift_id && s.organization_id === m.organization_id && nil(s.ended_at) && ms(s.ends_at) > now))
                    .filter((s): s is Row => !!s);
                if (!nil(el.stood_down_at) || open.length === 0) return p0001('NOT_LIVE');
                const added: number[] = [];
                for (const s of open) {
                    const have = t('request_responders').find((r) => r.request_id === a.p_request && r.user_id === s.user_id);
                    if (have) { have.element_id ??= el.id; have.crew_callsign ??= el.callsign; continue; }
                    t('request_responders').push({ request_id: a.p_request, user_id: s.user_id, element_id: el.id, crew_callsign: el.callsign });
                    added.push(s.user_id as number);
                }
                self.db.calls.push({ table: 'request_responders', verb: 'insert', columns: null, filters: [['rpc', 'duty_task_element', a.p_request]], patch: null, head: false });
                return { data: added.sort((x, y) => x - y), error: null };
            },
        },
        intercept: ({ table, columns, filters }) => {
            const inner = table === 'service_requests' && columns ? /responders:request_responders!inner\((\w+)\)/.exec(columns) : null;
            if (!inner) return null;
            const col = inner[1];
            const org = filters.find((f) => f[1] === 'organization_id')?.[2];
            const statuses = (filters.find((f) => f[1] === 'status')?.[2] ?? []) as unknown[];
            const wanted = ((filters.find((f) => f[1] === `responders.${col}`)?.[2] ?? []) as unknown[]).map(String);
            // The tasked read is keyset-paged on the request id.
            const after = filters.find((f) => f[0] === 'gt' && f[1] === 'id')?.[2];
            const data = t('service_requests')
                .filter((r) => r.organization_id === org && statuses.includes(r.status))
                .filter((r) => after === undefined || String(r.id) > String(after))
                .map((r) => ({ id: r.id, responders: t('request_responders').filter((x) => x.request_id === r.id && wanted.includes(String(x[col]))).map((x) => ({ [col]: x[col] })) }))
                .filter((r) => r.responders.length > 0);
            return { data, error: null };
        },
    }) as FakeDutyDb;
    self.db = db;

    db.startShift = (userId, over = {}) => {
        const org = (t('users').find((u) => u.id === userId)?.organization_id as string) ?? ORG;
        const row: Row = { id: uuid('f1f1f1f1'), organization_id: org, user_id: userId, capability: null, channel: null, location: null, started_at: isoIn(-HOUR), ends_at: isoIn(2 * HOUR), topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null, created_at: isoIn(-HOUR), ...over };
        t('duty_shifts').push(row);
        if (nil(row.ended_at)) openSolo(org, row.id as string, row.started_at as string);
        return row;
    };
    db.openMembership = (shiftId) => t('duty_element_members').find((m) => m.shift_id === shiftId && nil(m.left_at));
    db.elementOf = (shiftId) => { const m = db.openMembership(shiftId); return m ? t('duty_elements').find((e) => e.id === m.element_id) : undefined; };
    db.liveShift = (userId) => t('duty_shifts').find((s) => s.user_id === userId && nil(s.ended_at));
    db.addWatch = (over = {}) => {
        const row: Row = { id: uuid('e2e2e2e2'), organization_id: ORG, capability: null, starts_at: isoIn(HOUR), ends_at: isoIn(4 * HOUR), holder_id: null, claimed_at: null, reminded_at: null, gap_told_at: null, created_by: M.officer, created_at: isoIn(-HOUR), ...over };
        if (!nil(row.holder_id) && nil(row.claimed_at)) row.claimed_at = isoIn(-HOUR);
        t('duty_watches').push(row);
        return row;
    };
    db.crewOf = (userId) => { const s = db.liveShift(userId); const el = s ? db.elementOf(s.id as string) : undefined; return el?.kind === 'crew' ? el : undefined; };
    return db;
}

/** Two orgs, their system roles, members, the duty mode, a service type, three hulls and a foreign one. */
export function seedDutyWorld(db: FakeDutyDb, opts: { mode?: string; features?: Row } = {}): void {
    db.reset();
    db.tables.organizations = [
        { id: ORG, features: opts.features ?? {}, suspended_at: null, subscription_status: 'active', member_count: 6, over_cap_grace_until: null, pricing_tier: 'free' },
        { id: OTHER, features: {}, suspended_at: null, subscription_status: 'active', member_count: 1, over_cap_grace_until: null, pricing_tier: 'free' },
    ];
    db.tables.roles = [
        { id: ROLE.client, organization_id: ORG, name: 'Client', is_system: true },
        { id: ROLE.member, organization_id: ORG, name: 'Member', is_system: true },
        { id: ROLE.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: ROLE.admin, organization_id: ORG, name: 'Admin', is_system: true },
        { id: ROLE.otherClient, organization_id: OTHER, name: 'Client', is_system: true },
        { id: ROLE.otherMember, organization_id: OTHER, name: 'Member', is_system: true },
    ];
    const u = (id: number, role: number, org = ORG): Row => ({ id, organization_id: org, name: `M${id}`, avatar_url: null, role_id: role, deleted_at: null, rsi_handle: `m${id}`, is_duty: false, unit_id: null, departed_at: null });
    db.tables.users = [u(M.lead, ROLE.member), u(M.mate, ROLE.member), u(M.third, ROLE.member), u(M.officer, ROLE.dispatcher), u(M.client, ROLE.client), u(M.outsider, ROLE.otherMember, OTHER)];
    // The system roles' grants as the holder read resolves them (the Client role grants none of these).
    const catalogue = [...new Set([...PERMS.dispatcher, ...PERMS.fleetOfficer])];
    db.tables.permissions = catalogue.map((name, i) => ({ id: i + 1, name }));
    const grant = (roleId: number, names: readonly string[]) => names.map((name) => ({ role_id: roleId, permission_id: catalogue.indexOf(name) + 1 }));
    db.tables.role_permissions = [...grant(ROLE.member, PERMS.member), ...grant(ROLE.dispatcher, PERMS.dispatcher), ...grant(ROLE.otherMember, PERMS.member)];
    db.tables.settings = [{ id: 1, organization_id: ORG, key: 'brandingConfig', value: { name: 'ORG', dutyMode: opts.mode ?? 'elements' } }];
    db.tables.service_types = [{ id: 1, organization_id: ORG, name: 'Medical', icon: null, color: null, description: null, is_active: true, created_at: isoIn(-HOUR), discord_channel_id: null }];
    db.tables.specialization_tags = [];
    db.tables.user_presence = [];
    db.tables.service_requests = [];
    db.tables.request_responders = [];
    db.tables.duty_shifts = [];
    db.tables.duty_elements = [];
    db.tables.duty_element_members = [];
    db.tables.duty_watches = [];
    db.tables.notifications = [];
    db.tables.status_history = [];
    db.tables.member_absences = [];
    db.tables.organization_bans = [];
    db.tables.fleet_bookings = [];
    db.tables.fleet_hull_events = [];
    db.tables.platform_ships = [{ id: 100, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: 'Support', size: 'small', crew_min: 1, crew_max: 2, cargo_capacity: 0, image_url: null }];
    const hull = (id: number, userId: number, org = ORG, extra: Row = {}): Row => ({
        id, organization_id: org, user_id: userId, ship_id: 100, custom_name: null, loadout_notes: null, status: 'Active', is_primary: false,
        created_at: isoIn(-HOUR), updated_at: isoIn(-HOUR), claim_level: 'visible', condition: 'flyable', berth_id: null, cover_until: null,
        cover_lti: false, cover_told: 0, org_owned: false, lent_out: false, in_storage: false, archived_at: null, archived_by: null, archive_reason: null, ...extra,
    });
    db.tables.user_ships = [hull(HULL.leads, M.lead), hull(HULL.mates, M.mate), hull(HULL.orgShip, M.officer, ORG, { org_owned: true, claim_level: 'loanable' }), hull(HULL.foreign, M.outsider, OTHER)];
}

/** The viewer the dispatcher injects, as the board and the crew writers read it. */
export const viewer = (id: number, permissions: string[], roleId: number = ROLE.member) => ({ id, permissions, roleId, unit: null, clearanceLevel: { level: 0 }, limitingMarkers: [] });

/**
 * The notification spine as the watch tests need it, over the fake's `notifications` table: notify() records the call
 * and, for an action, writes ONE open row per recipient as lib/db/notifications.ts step 4 does (a permission audience
 * resolves to the org's live members whose role grants it, through the fake's role_permissions; `to.users` as given;
 * `excludeUserIds` dropped), so a read of the keepers' gaps sees real cardinality. resolveNotifications() closes the
 * open action rows of the subject (source, source id, types), every copy, returning how many. Mocked in as
 * `./lib/db/notifications.js`'s notify / resolveNotifications.
 */
export function spineModel(db: () => FakeDutyDb) {
    const notified: Array<Record<string, unknown>> = [];
    const resolved: Array<Record<string, unknown>> = [];
    let serial = 0;
    const recipients = (input: Record<string, unknown>): number[] => {
        const to = (input.to ?? {}) as { users?: number[]; permission?: string };
        let ids: number[] = [];
        if (Array.isArray(to.users)) ids = [...to.users];
        else if (typeof to.permission === 'string') {
            const perm = (db().tables.permissions ?? []).find((p) => p.name === to.permission)?.id;
            const roles = new Set((db().tables.role_permissions ?? []).filter((rp) => rp.permission_id === perm).map((rp) => rp.role_id));
            ids = (db().tables.users ?? [])
                .filter((u) => u.organization_id === input.organizationId && nil(u.deleted_at) && roles.has(u.role_id))
                .map((u) => u.id as number);
        }
        const excluded = new Set((input.excludeUserIds as number[] | undefined) ?? []);
        return [...new Set(ids)].filter((id) => !excluded.has(id));
    };
    const notify = async (input: Record<string, unknown>) => {
        notified.push(input);
        const to = recipients(input);
        const ids: number[] = [];
        if (input.kind === 'action') {
            for (const userId of to) {
                ids.push(++serial);
                (db().tables.notifications ||= []).push({
                    id: serial, organization_id: input.organizationId, user_id: userId, type: input.type, title: input.title, body: input.body ?? null,
                    link: input.link ?? null, metadata: null, kind: 'action', category: input.category, source: input.source, source_id: input.sourceId,
                    voice: null, resolved_at: null, resolved_by: null, created_at: new Date().toISOString(), read: false,
                });
            }
        }
        return { recipientIds: to, notificationIds: ids };
    };
    const resolveNotifications = async (input: { organizationId: string; source: string; sourceId?: string; types?: readonly string[]; resolvedBy: { by: string; userId?: number; reason?: string } }) => {
        resolved.push(input as unknown as Record<string, unknown>);
        let n = 0;
        for (const r of db().tables.notifications ?? []) {
            if (r.organization_id !== input.organizationId || r.source !== input.source || r.kind !== 'action' || !nil(r.resolved_at)) continue;
            if (input.sourceId !== undefined && r.source_id !== input.sourceId) continue;
            if (input.types && !input.types.includes(String(r.type))) continue;
            r.resolved_at = new Date().toISOString();
            r.resolved_by = input.resolvedBy.by === 'user' ? `user:${input.resolvedBy.userId}` : `system:${input.resolvedBy.reason}`;
            n += 1;
        }
        return n;
    };
    const openGaps = (slotId?: string) => (db().tables.notifications ?? [])
        .filter((r) => r.type === 'duty_watch_gap' && r.kind === 'action' && nil(r.resolved_at) && (slotId === undefined || r.source_id === slotId));
    const reset = () => { notified.length = 0; resolved.length = 0; };
    return { notified, resolved, notify, resolveNotifications, openGaps, reset };
}
