// 039's three loan functions (fleet_lend, fleet_extend_loan, fleet_end_loan), written out HERE against the fleet fake's
// tables as a witness of the SQL, never a copy of lib/fleet/*.ts: each refuses with its word (P0001) or its constraint
// (23P01 the EXCLUDE, 23514 the insurance shape) BEFORE writing, so a refusal leaves nothing behind, as the one
// transaction does. The PGlite proof (a separate proof: 039-proof) holds the SQL itself; these let the TypeScript callers
// be exercised end to end.
import { fakeUuid, type FakeFleetDb, type Row, type DbError } from './fleetDb';

type Fn = (args: Record<string, unknown>) => { data: unknown; error: DbError | null };
const fail = (code: string, message: string) => ({ data: null, error: { code, message } });
const nil = (v: unknown) => v === null || v === undefined;
const ms = (v: unknown) => Date.parse(String(v));
const lower = (v: unknown) => String(v).toLowerCase();

const statusOf = (archived: boolean, lent: boolean, condition: string, stored: boolean): string =>
    (archived ? 'Sold' : lent ? 'Lent' : condition !== 'flyable' ? 'Damaged' : stored ? 'Stored' : 'Active');
const conditionNow = (h: Row): string =>
    (['flyable', 'needs_work', 'in_repair', 'destroyed'].includes(String(h.condition)) ? String(h.condition) : h.status === 'Damaged' ? 'needs_work' : 'flyable');

export function loanFnsFor(getDb: () => FakeFleetDb): Record<string, Fn> {
    const t = (name: string): Row[] => (getDb().tables[name] ||= []);
    const now = () => new Date().toISOString();
    const inOrg = (org: unknown, actor: unknown) => nil(actor) || t('users').some((u) => u.id === actor && lower(u.organization_id) === lower(org));
    const hullOf = (org: unknown, id: unknown) => t('user_ships').find((s) => lower(s.organization_id) === lower(org) && s.id === id);
    const loanOf = (org: unknown, id: unknown) => t('fleet_loans').find((l) => lower(l.organization_id) === lower(org) && lower(l.id) === lower(id));
    const clashes = (ship: unknown, startsAt: string, endsAt: string, except?: Row) => t('fleet_bookings').some((b) => b !== except
        && b.state === 'held' && b.user_ship_id === ship && ms(b.starts_at) < ms(endsAt) && ms(startsAt) < ms(b.ends_at));
    const line = (org: unknown, ship: unknown, from: string, to: string, actor: unknown) => t('fleet_hull_events').push({
        id: t('fleet_hull_events').length + 70_000, organization_id: org, user_ship_id: ship, kind: 'loan', from_label: from, to_label: to,
        actor_id: actor ?? null, operation_id: null, created_at: now(),
    });

    const fleet_lend: Fn = (a) => {
        const nowIso = now();
        if (nil(a.p_org) || nil(a.p_ship) || nil(a.p_source)) return fail('22004', 'fleet_lend: p_org, p_ship and p_source are required');
        if (!['issued', 'unrecorded'].includes(String(a.p_source))) return fail('22023', 'not_a_loan_source');
        const issued = a.p_source === 'issued';
        if (issued && (nil(a.p_due_at) || ms(a.p_due_at) <= Date.now() || (nil(a.p_borrower) && nil(a.p_partner_org)))) return fail('P0001', 'loan_terms');
        if (!issued && [a.p_borrower, a.p_partner_org, a.p_partner_label, a.p_term, a.p_due_at, a.p_note].some((v) => !nil(v))) return fail('P0001', 'loan_terms');
        if (!inOrg(a.p_org, a.p_actor)) return fail('P0001', 'not_in_org');
        const h = hullOf(a.p_org, a.p_ship);
        if (!h) return fail('P0001', 'hull_not_found');
        if (!nil(h.archived_at) || h.status === 'Sold') return fail('P0001', 'hull_archived');
        const lent = h.lent_out === true || (nil(h.condition) && h.status === 'Lent');
        const stored = h.in_storage === true || (nil(h.condition) && h.status === 'Stored');
        if (lent || t('fleet_loans').some((l) => l.user_ship_id === h.id && nil(l.returned_at))) return fail('P0001', 'already_lent');
        const condition = conditionNow(h);
        if (issued && !['flyable', 'needs_work'].includes(condition)) return fail('P0001', 'hull_not_lendable');
        if (issued && clashes(h.id, nowIso, String(a.p_due_at))) return fail('23P01', 'conflicting key value violates exclusion constraint "fleet_bookings_no_overlap"');
        const id = fakeUuid('10a0');
        const note = typeof a.p_note === 'string' && a.p_note.trim() !== '' ? a.p_note.trim() : null;
        t('fleet_loans').push({
            id, organization_id: a.p_org, user_ship_id: h.id, source: a.p_source, borrower_user_id: a.p_borrower ?? null,
            borrower_org_id: a.p_partner_org ?? null, borrower_guest_user_id: null, borrower_label: a.p_partner_label ?? null, alliance_term_id: a.p_term ?? null,
            issued_by: issued ? a.p_actor ?? null : null, issued_at: issued ? nowIso : null, due_at: a.p_due_at ?? null,
            condition_out: issued ? condition : null, handover_note: note, extended_count: 0, nudged_at: null, nudge_count: 0, overdue_told: 0,
            returned_at: null, returned_by: null, return_outcome: null, condition_back: null, created_at: nowIso,
        });
        if (issued) {
            t('fleet_bookings').push({
                id: fakeUuid(), organization_id: a.p_org, user_ship_id: h.id, holder_kind: 'loan', holder_id: id, starts_at: nowIso, ends_at: a.p_due_at,
                state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: a.p_actor ?? null, created_at: nowIso,
                requested_until: null, approved_at: null, approved_by: null,
            });
        }
        Object.assign(h, { lent_out: true, in_storage: stored, condition, status: statusOf(false, true, condition, stored), updated_at: now() });
        line(a.p_org, h.id, 'Here', issued ? 'Lent' : 'Lent out', a.p_actor);
        return { data: id, error: null };
    };

    const fleet_extend_loan: Fn = (a) => {
        const nowIso = now();
        if (nil(a.p_org) || nil(a.p_loan) || nil(a.p_due_at)) return fail('22004', 'fleet_extend_loan: p_org, p_loan and p_due_at are required');
        if (ms(a.p_due_at) <= Date.now()) return fail('P0001', 'loan_terms');
        if (!inOrg(a.p_org, a.p_actor)) return fail('P0001', 'not_in_org');
        const l = loanOf(a.p_org, a.p_loan);
        if (!l) return fail('P0001', 'loan_not_found');
        const h = hullOf(a.p_org, l.user_ship_id) as Row;
        if (!nil(l.returned_at)) return fail('P0001', 'loan_closed');
        if (!nil(h.archived_at) || h.status === 'Sold') return fail('P0001', 'hull_archived');
        const naming = !nil(a.p_borrower);
        if (naming && (l.source !== 'unrecorded' || !nil(l.borrower_user_id) || !nil(l.borrower_org_id))) return fail('P0001', 'loan_terms');
        if (!naming && nil(l.due_at)) return fail('P0001', 'loan_terms');
        if (!naming && Number(l.extended_count) >= 20) return fail('P0001', 'loan_extended_max');
        const hold = t('fleet_bookings').find((b) => lower(b.organization_id) === lower(a.p_org) && b.holder_kind === 'loan' && lower(b.holder_id) === lower(l.id) && b.state === 'held');
        const startsAt = hold ? String(hold.starts_at) : nowIso;
        if (clashes(h.id, startsAt, String(a.p_due_at), hold)) return fail('23P01', 'conflicting key value violates exclusion constraint "fleet_bookings_no_overlap"');
        if (naming) Object.assign(l, { borrower_user_id: a.p_borrower, due_at: a.p_due_at, overdue_told: 0 });
        else Object.assign(l, { due_at: a.p_due_at, extended_count: Number(l.extended_count) + 1, overdue_told: 0 });
        if (hold) hold.ends_at = a.p_due_at;
        else {
            t('fleet_bookings').push({
                id: fakeUuid(), organization_id: a.p_org, user_ship_id: h.id, holder_kind: 'loan', holder_id: l.id, starts_at: nowIso, ends_at: a.p_due_at,
                state: 'held', ended_at: null, ended_reason: null, ended_by: null, created_by: a.p_actor ?? null, created_at: nowIso,
                requested_until: null, approved_at: null, approved_by: null,
            });
        }
        line(a.p_org, h.id, 'Lent', naming ? 'Borrower recorded' : 'Extended', a.p_actor);
        return { data: null, error: null };
    };

    const fleet_end_loan: Fn = (a) => {
        const nowIso = now();
        if (nil(a.p_org) || nil(a.p_loan) || nil(a.p_outcome)) return fail('22004', 'fleet_end_loan: p_org, p_loan and p_outcome are required');
        if (!['as_left', 'needs_work', 'did_not', 'retired'].includes(String(a.p_outcome))) return fail('22023', 'not_a_return_outcome');
        if (!inOrg(a.p_org, a.p_actor)) return fail('P0001', 'not_in_org');
        const l = loanOf(a.p_org, a.p_loan);
        if (!l) return fail('P0001', 'loan_not_found');
        const h = hullOf(a.p_org, l.user_ship_id) as Row;
        if (!nil(l.returned_at)) return fail('P0001', 'loan_closed');
        const archived = !nil(h.archived_at) || h.status === 'Sold';
        const stored = h.in_storage === true || (nil(h.condition) && h.status === 'Stored');
        const condition = conditionNow(h);
        const back = ({ as_left: condition, needs_work: 'needs_work', did_not: 'destroyed', retired: null } as Record<string, string | null>)[String(a.p_outcome)];
        const after = back ?? condition;
        // user_ships_insurance_shape: an open claim only on a destroyed hull.
        if (!nil(h.insurance_opened_at) && after !== 'destroyed') return fail('23514', 'new row for relation "user_ships" violates check constraint "user_ships_insurance_shape"');
        Object.assign(l, { returned_at: nowIso, returned_by: a.p_actor ?? null, return_outcome: a.p_outcome, condition_back: back });
        for (const b of t('fleet_bookings')) {
            if (lower(b.organization_id) === lower(a.p_org) && b.holder_kind === 'loan' && lower(b.holder_id) === lower(l.id) && b.state === 'held') {
                Object.assign(b, {
                    state: a.p_outcome === 'retired' ? 'cancelled' : 'released', ended_at: nowIso, ended_by: a.p_actor ?? null,
                    ended_reason: a.p_outcome === 'retired' ? 'hull_retired' : 'released',
                });
            }
        }
        Object.assign(h, { lent_out: false, in_storage: stored, condition: after, status: statusOf(archived, false, after, stored), updated_at: now() });
        const to = ({ as_left: 'Returned', needs_work: 'Returned · needs work', did_not: 'Not returned', retired: 'Retired' } as Record<string, string>)[String(a.p_outcome)];
        line(a.p_org, h.id, 'Lent', to, a.p_actor);
        return { data: null, error: null };
    };

    return { fleet_lend, fleet_extend_loan, fleet_end_loan };
}
