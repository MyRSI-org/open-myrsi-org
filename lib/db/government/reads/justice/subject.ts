// What a challenge or a removal is about. The order challenged (its number and title), the election (its title) or the
// office a removal would end, read back ONLY for cases the caller's reader has already let through (the record's
// mayReadCase, the list's 030 SQL): nothing here decides who may read a case, and no case id outside those is ever
// asked. The targets' own rules hold: another member's draft order is never named (orders.ts readOrderBase's ONE rule),
// and a target that is gone names nothing.
//
// STRICT: every read org-scoped, exactly the columns shown; a failed read throws (the subset's 500), never a case
// drawn without its subject.
import { supabase } from '../../../common.js';
import { chunksOf } from '../../../exactReads.js';
import { isJusticeUuid, type GovCaseSubject } from '../../../../justiceReads.js';
import { readOfficeRefs, rowsOf, toOfficeRef } from '../common.js';

/** The case columns a subject is read from (government_cases: exactly one is set, by kind; 029's CHECK). */
export interface SubjectSource { id: string; order_id: string | null; election_id: number | null; holder_id: number | null }
export const SUBJECT_COLS = 'id, order_id, election_id, holder_id';

interface OrderRow { id: string; number: string | null; title: string; status: string; issuer_user_id: number }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Each case's subject, keyed by case id (a case with none is absent). */
export async function readCaseSubjects(organizationId: string, viewerId: number, cases: readonly SubjectSource[]): Promise<Map<string, GovCaseSubject>> {
    if (!organizationId) throw new Error('readCaseSubjects: organizationId is required');
    const out = new Map<string, GovCaseSubject>();
    const orderIds = [...new Set(cases.map((c) => c.order_id).filter(isJusticeUuid).map((id) => id.toLowerCase()))];
    const electionIds = [...new Set(cases.map((c) => c.election_id).filter(isId))];
    const holderIds = [...new Set(cases.map((c) => c.holder_id).filter(isId))];
    if (orderIds.length + electionIds.length + holderIds.length === 0) return out;

    const orders: OrderRow[] = [];
    const elections: Array<{ id: number; title: string }> = [];
    const holders: Array<{ id: number; position_id: number }> = [];
    for (const chunk of chunksOf(orderIds)) {
        orders.push(...rowsOf<OrderRow>(await supabase.from('government_orders')
            .select('id, number, title, status, issuer_user_id')
            .eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), 'the challenged orders'));
    }
    for (const chunk of chunksOf(electionIds)) {
        elections.push(...rowsOf<{ id: number; title: string }>(await supabase.from('government_elections')
            .select('id, title')
            .eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), 'the challenged elections'));
    }
    for (const chunk of chunksOf(holderIds)) {
        holders.push(...rowsOf<{ id: number; position_id: number }>(await supabase.from('government_position_holders')
            .select('id, position_id')
            .eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), 'the seats a removal would end'));
    }
    const offices = await readOfficeRefs(organizationId, holders.map((h) => h.position_id));

    // Another member's draft is theirs alone (the orders reader's rule), so it is never named here.
    const orderOf = new Map(orders
        .filter((o) => !(o.status === 'draft' && o.issuer_user_id !== viewerId))
        .map((o) => [String(o.id).toLowerCase(), o]));
    const electionOf = new Map(elections.map((e) => [e.id, e]));
    const officeOf = new Map(holders.map((h) => [h.id, toOfficeRef(offices.get(h.position_id))]));

    for (const c of cases) {
        const order = isJusticeUuid(c.order_id) ? orderOf.get(c.order_id.toLowerCase()) : undefined;
        const election = isId(c.election_id) ? electionOf.get(c.election_id) : undefined;
        const office = isId(c.holder_id) ? officeOf.get(c.holder_id) ?? null : null;
        if (order) out.set(c.id, { kind: 'order', id: String(order.id).toLowerCase(), number: order.number ?? null, title: order.title });
        else if (election) out.set(c.id, { kind: 'election', id: election.id, title: election.title });
        else if (office) out.set(c.id, { kind: 'office', office });
    }
    return out;
}

/**
 * The subjects of a list page's cases, by id. The ids are ONLY those 030 already answered for this viewer (the caller passes
 * its own page's rows), so this re-reads no case it was not shown.
 */
export async function readSubjectsOfCases(organizationId: string, viewerId: number, caseIds: readonly string[]): Promise<Map<string, GovCaseSubject>> {
    if (!organizationId) throw new Error('readSubjectsOfCases: organizationId is required');
    const ids = [...new Set(caseIds.filter(isJusticeUuid).map((id) => id.toLowerCase()))];
    if (ids.length === 0) return new Map();
    const rows: SubjectSource[] = [];
    for (const chunk of chunksOf(ids)) {
        rows.push(...rowsOf<SubjectSource>(await supabase.from('government_cases')
            .select(SUBJECT_COLS)
            .eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length), 'what the cases are about'));
    }
    return readCaseSubjects(organizationId, viewerId, rows.map((r) => ({ ...r, id: String(r.id).toLowerCase() })));
}
