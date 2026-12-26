// `academy_records`: Records' three bands, each its own `unavailable`, every count over the org's live members OFF the
// Client role by its ROLE ID (a Client role that cannot be placed is a band that could not be read, never "no Clients").
// Band 1: per certificate, its live non-Client holders of the live non-Client members (exact); with `cert`, a keyset
//     page of who lacks it, the lack a PostgREST anti-join (an aliased, filtered embed on the holder's key, since
//     user_certifications points at users three times, and `alias=is.null`, so the page's cut and cursor never rest on a
//     row dropped after it), a Unit facet in SQL, each member's meets for the course that awards it and whether they hold
//     a position that asks for it; with `cert` and `side=holds`, a keyset page of who holds it instead (the same embed
//     `!inner`, so the page is exactly the members the band's count counts), each with when it was awarded and by whom
//     (v15's Certification Holders report). Band 2: `academy_cert_currency` (each certificate with an interval) and, with
//     `cert` and `due`, `academy_cert_due_page`. Band 3: `academy_records_working`. With no `cert`, per certificate the
//     published course that awards it and its next open intake (`readRemedies`, the Openings remedy): the bands' verbs
//     (Add to intake, Open refresher), its own block so it never costs a band. No per-member rate column anywhere.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { listMetaOf } from '../../../listMeta.js';
import { meetsPosition } from '../../../structure/requirements.js';
import { readOpenHoldings } from '../../positionHoldings.js';
import { awardIdsOf, clientRoleIdOf, notClientFilter, readMemberFacts, readRankLadder, memberLabel } from '../../structureMeets.js';
import { ACADEMY_PAGE_MAX, type AcademyDueState, type AcademyRecords, type AcademyRecordsSide, type AcademyRemedy } from '../../../academyReads.js';
import {
    barOf, block, certRef, encodeCursor, fanOut, isId, keysetAfter, personOf, readCertRefs, readCourseRequirements, readPeople,
    readRemedies, requireOrg, rowsOf, type FanOutQuery,
} from './common.js';

/** The org's certificates read for a band; more is a band refused, never a part. */
const CERTS_CAP = 1_000;
/** The org's live members read for band 1's denominator (lib/db/structureMeets.ts STRUCTURE_MEMBER_CAP). */
const MEMBERS_CAP = 10_000;

export interface RecordsQuery {
    cert: number | null;
    unitId: number | null;
    /** Band 1's lacking page: the last row's name and id. */
    lackingAfter: [string, number] | null;
    due: AcademyDueState | null;
    /** Band 2's due page: the last row's due date and member id. */
    dueAfter: [string, number] | null;
    /** Band 1's page for `cert`: who lacks it (absent: lacks) or who holds it. */
    side?: AcademyRecordsSide;
    /** Band 1's holders page: the last row's name and id. */
    holdersAfter?: [string, number] | null;
}

async function readOrgCerts(organizationId: string): Promise<Array<{ id: number; name: string }>> {
    return readExactly<{ id: number; name: string }>('the certificates', CERTS_CAP,
        () => supabase.from('certifications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => supabase.from('certifications').select('id, name').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
}

async function readHolders(organizationId: string): Promise<NonNullable<Extract<AcademyRecords['holders'], { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const [certs, members] = await Promise.all([
        readOrgCerts(organizationId),
        readExactly<{ id: number }>('the live members', MEMBERS_CAP,
            () => supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).is('deleted_at', null).or(notClientFilter(clientRoleId)),
            (from, to) => supabase.from('users').select('id')
                .eq('organization_id', organizationId).is('deleted_at', null).or(notClientFilter(clientRoleId))
                .order('id', { ascending: true }).range(from, to)),
    ]);
    const live = new Set(members.map((m) => m.id));
    const holdings = await fanOut<{ user_id: number; certification_id: number }>('the holdings', certs.map((c) => c.id), 'user_id, certification_id',
        (chunk, cols, head) => supabase.from('user_certifications').select(head ? 'user_id' : cols, head ? { count: 'exact', head: true } : undefined)
            .in('certification_id', chunk) as unknown as FanOutQuery, ['user_id', 'certification_id'], MEMBERS_CAP * 4);
    return {
        of: live.size,
        rows: certs.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id).map((c) => ({
            certificate: { id: c.id, name: c.name },
            holders: holdings.filter((h) => h.certification_id === c.id && live.has(h.user_id)).length,
        })),
    };
}

interface LackingRow { id: number; name: string | null; display_name: string | null; avatar_url: string | null; unit_id: number | null }

async function readLacking(organizationId: string, certificationId: number, q: RecordsQuery, nowMs: number): Promise<NonNullable<Extract<NonNullable<AcademyRecords['lacking']>, { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    let page = supabase.from('users')
        .select('id, name, display_name, avatar_url, unit_id, held:user_certifications!user_certifications_user_id_fkey(certification_id)')
        .eq('organization_id', organizationId).is('deleted_at', null).or(notClientFilter(clientRoleId))
        .eq('held.certification_id', certificationId).is('held', null);
    if (q.unitId !== null) page = page.eq('unit_id', q.unitId);
    if (q.lackingAfter) page = page.or(keysetAfter([{ col: 'name', asc: true, value: q.lackingAfter[0] }, { col: 'id', asc: true, value: q.lackingAfter[1] }]));
    const rows = rowsOf<LackingRow>(await page.order('name', { ascending: true }).order('id', { ascending: true }).limit(ACADEMY_PAGE_MAX + 1), 'who lacks it');
    const cut = rows.slice(0, ACADEMY_PAGE_MAX);

    // Each member's meets for the published course that awards it (the first by title), and the positions that ask for it.
    const awarding = rowsOf<{ id: string; unit_id: number | null; min_rank_id: number | null }>(await supabase.from('academy_courses')
        .select('id, unit_id, min_rank_id')
        .eq('organization_id', organizationId).eq('status', 'published').eq('certification_id', certificationId)
        .order('title', { ascending: true }).order('id', { ascending: true }).limit(1), 'the course that awards it')[0];
    const bar = awarding ? barOf(awarding, (await readCourseRequirements(organizationId, [awarding.id])).get(awarding.id)) : null;
    const asks = rowsOf<{ position_id: number }>(await supabase.from('position_requirements').select('position_id')
        .eq('organization_id', organizationId).eq('kind', 'certification').eq('certification_id', certificationId)
        .order('position_id', { ascending: true }).limit(1_000), 'the positions that ask for it');
    if (asks.length >= 1_000) throw new Error('the positions that ask for it: more than one page');
    const asking = new Set(asks.map((a) => a.position_id));
    const [holdings, facts, ladder] = await Promise.all([
        asking.size > 0 && cut.length > 0 ? readOpenHoldings(organizationId) : Promise.resolve(new Map<number, number[]>()),
        bar && cut.length > 0 ? readMemberFacts(organizationId, awardIdsOf([bar]).certificationIds, awardIdsOf([bar]).specialisationIds, nowMs) : Promise.resolve([]),
        bar?.minRankId != null && cut.length > 0 ? readRankLadder(organizationId) : Promise.resolve(new Map<number, number>()),
    ]);
    const factsOf = new Map(facts.map((f) => [f.userId, f]));
    const last = cut[cut.length - 1];
    return {
        certificationId,
        rows: cut.map((m) => {
            const row: { member: { id: number; name: string; avatarUrl: string | null }; unitId: number | null; meets?: { met: number; of: number }; asksPosition: boolean } = {
                member: { id: m.id, name: memberLabel(m), avatarUrl: m.avatar_url ?? null },
                unitId: m.unit_id ?? null,
                asksPosition: (holdings.get(m.id) ?? []).some((p) => asking.has(p)),
            };
            const f = factsOf.get(m.id);
            if (bar && f) {
                const r = meetsPosition(f, bar, ladder, nowMs);
                row.meets = { met: r.met, of: r.of };
            }
            return row;
        }),
        meta: listMetaOf(cut, ACADEMY_PAGE_MAX),
        next: rows.length > ACADEMY_PAGE_MAX && last ? encodeCursor([last.name ?? '', last.id]) : null,
    };
}

interface HoldingRow extends LackingRow { held: Array<{ awarded_at: string | null; awarded_by: number | null }> | { awarded_at: string | null; awarded_by: number | null } | null }

/** Band 1's page of who holds the certificate: the live non-Client members band 1 counts, by name, with the award. */
async function readHolding(organizationId: string, certificationId: number, q: RecordsQuery): Promise<NonNullable<Extract<NonNullable<AcademyRecords['holding']>, { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    // `!inner` on the holder's key, filtered to this certificate: a member is on the page only while they hold it, so
    // the cut and the cursor rest on exactly the rows band 1 counts.
    let page = supabase.from('users')
        .select('id, name, display_name, avatar_url, unit_id, held:user_certifications!user_certifications_user_id_fkey!inner(awarded_at, awarded_by)')
        .eq('organization_id', organizationId).is('deleted_at', null).or(notClientFilter(clientRoleId))
        .eq('held.certification_id', certificationId);
    if (q.unitId !== null) page = page.eq('unit_id', q.unitId);
    const after = q.holdersAfter ?? null;
    if (after) page = page.or(keysetAfter([{ col: 'name', asc: true, value: after[0] }, { col: 'id', asc: true, value: after[1] }]));
    const rows = rowsOf<HoldingRow>(await page.order('name', { ascending: true }).order('id', { ascending: true }).limit(ACADEMY_PAGE_MAX + 1), 'who holds it');
    const cut = rows.slice(0, ACADEMY_PAGE_MAX);
    const awardOf = (m: HoldingRow) => (Array.isArray(m.held) ? m.held[0] : m.held) ?? null;
    const people = await readPeople(organizationId, cut.map((m) => awardOf(m)?.awarded_by));
    const last = cut[cut.length - 1];
    return {
        certificationId,
        rows: cut.map((m) => {
            const award = awardOf(m);
            return {
                member: { id: m.id, name: memberLabel(m), avatarUrl: m.avatar_url ?? null },
                unitId: m.unit_id ?? null,
                awardedAt: award?.awarded_at ?? null,
                awardedBy: personOf(people, award?.awarded_by),
            };
        }),
        meta: listMetaOf(cut, ACADEMY_PAGE_MAX),
        next: rows.length > ACADEMY_PAGE_MAX && last ? encodeCursor([last.name ?? '', last.id]) : null,
    };
}

/** Per certificate of the org, the published course that awards it and its next open intake (the Openings remedy). */
async function readRecordRemedies(organizationId: string): Promise<Record<string, AcademyRemedy>> {
    const certs = await readOrgCerts(organizationId);
    const out: Record<string, AcademyRemedy> = {};
    for (const [id, remedy] of await readRemedies(organizationId, certs.map((c) => c.id))) out[String(id)] = remedy;
    return out;
}

interface CurrencyRow { certification_id: number; refresh_months: number; holders: number; due_soon: number; lapsed: number; earliest_due: string | null }

async function readCurrency(organizationId: string): Promise<NonNullable<Extract<AcademyRecords['currency'], { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const rows = rowsOf<CurrencyRow>(await supabase.rpc('academy_cert_currency', { p_org: organizationId, p_client_role: clientRoleId }), 'the certificates\' currency');
    const certs = await readCertRefs(organizationId, rows.map((r) => r.certification_id));
    return rows.flatMap((r) => {
        const certificate = certRef(certs.get(r.certification_id));
        if (!certificate) return [];
        return [{ certificate, refreshMonths: r.refresh_months, holders: r.holders, dueSoon: r.due_soon, lapsed: r.lapsed, earliestDue: r.earliest_due ?? null }];
    });
}

interface DueRow { member_id: number; awarded_at: string; reviewed_at: string | null; due_at: string; lapsed: boolean }

async function readDue(organizationId: string, certificationId: number, state: AcademyDueState, after: [string, number] | null): Promise<NonNullable<Extract<NonNullable<AcademyRecords['due']>, { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const rows = rowsOf<DueRow>(await supabase.rpc('academy_cert_due_page', {
        p_org: organizationId, p_cert: certificationId, p_client_role: clientRoleId, p_state: state,
        p_after_due: after ? after[0] : null, p_after_user: after ? after[1] : null, p_limit: ACADEMY_PAGE_MAX,
    }), 'the holders by due date');
    const people = await readPeople(organizationId, rows.map((r) => r.member_id));
    const last = rows[rows.length - 1];
    return {
        certificationId, state,
        rows: rows.flatMap((r) => {
            const member = personOf(people, r.member_id);
            return member ? [{ member, awardedAt: r.awarded_at, reviewedAt: r.reviewed_at ?? null, dueAt: r.due_at, lapsed: r.lapsed === true }] : [];
        }),
        // The function answers at most a page; a full page may have more behind it.
        next: rows.length >= ACADEMY_PAGE_MAX && last ? encodeCursor([last.due_at, last.member_id]) : null,
    };
}

async function readWorking(organizationId: string): Promise<NonNullable<Extract<AcademyRecords['working'], { state: 'ok' }>['data']>> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const { data, error } = await supabase.rpc('academy_records_working', { p_org: organizationId, p_client_role: clientRoleId });
    if (error) throw new Error('could not read whether the Academy is working', { cause: error });
    const w = (data ?? {}) as Record<string, unknown>;
    const n = (k: string): number => {
        const v = w[k];
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error(`academy_records_working: ${k} is not a count`);
        return v;
    };
    return {
        completedLast90: n('completedLast90'), completedPrior90: n('completedPrior90'),
        finishedNotSignedOff: n('finishedNotSignedOff'), finishedOldestAt: typeof w.finishedOldestAt === 'string' ? w.finishedOldestAt : null,
        showMarked: n('showMarked'), showPresentOrLate: n('showPresentOrLate'), quietCourses: n('quietCourses'),
    };
}

/** The three bands; null when `cert` names no certificate of this org (the ONE 404). */
export async function readAcademyRecords(organizationId: string, q: RecordsQuery, nowMs: number = Date.now()): Promise<AcademyRecords | null> {
    requireOrg('readAcademyRecords', organizationId);
    if (q.cert !== null) {
        if (!isId(q.cert)) return null;
        const cert = (await readCertRefs(organizationId, [q.cert])).get(q.cert);
        if (!cert) return null;
    }
    const cert = q.cert;
    const holds = q.side === 'holds';
    const [holders, lacking, holding, remedies, currency, due, working] = await Promise.all([
        block(organizationId, 'band 1: who holds what', () => readHolders(organizationId)),
        cert !== null && !holds ? block(organizationId, 'band 1: who lacks it', () => readLacking(organizationId, cert, q, nowMs)) : Promise.resolve(undefined),
        cert !== null && holds ? block(organizationId, 'band 1: who holds it', () => readHolding(organizationId, cert, q)) : Promise.resolve(undefined),
        cert === null ? block(organizationId, 'the bands\' remedies', () => readRecordRemedies(organizationId)) : Promise.resolve(undefined),
        block(organizationId, 'band 2: currency', () => readCurrency(organizationId)),
        cert !== null && q.due ? block(organizationId, 'band 2: falling due', () => readDue(organizationId, cert, q.due as AcademyDueState, q.dueAfter)) : Promise.resolve(undefined),
        block(organizationId, 'band 3: is it working', () => readWorking(organizationId)),
    ]);
    const out: AcademyRecords = { holders, currency, working };
    if (lacking) out.lacking = lacking;
    if (holding) out.holding = holding;
    if (remedies) out.remedies = remedies;
    if (due) out.due = due;
    return out;
}
