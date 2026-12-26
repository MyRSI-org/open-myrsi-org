// The vacancy's server half beside the v15 writers in lib/db/hr.ts.
//
//   - assertVacancyInOrg: a client-supplied vacancy id is this org's before anything reads or writes by it.
//   - assertNoApplicationNames: hr:delete_job is kept for a vacancy no application names; otherwise 409 in words;
//   - withInheritedRequirements: every vacancy read carries its position's bar, read live (the vacancy inherits it);
//   - storedMatchAtApply: the score an application stores when it is filed.
//
// Every read is org-scoped and fails CLOSED on a missing org; a count that did not come back is never read as none.

import { supabase } from './common.js';
import { countExactly } from './exactReads.js';
import { readPositionBars } from './structure.js';
import { readRankLadder } from './structureMeets.js';
import { currencyByMember, readCertIntervals, type HoldingRow } from './certCurrency.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { meetsPosition, POSITION_REQUIREMENTS_MAX, type MemberFacts, type PositionBar } from '../structure/requirements.js';
import type { RefreshInterval } from '../certCurrency.js';
import { storedMatchOf, VACANCY_NAMED_WORDS, VACANCY_UNAVAILABLE, type StoredMatch } from '../vacancies.js';
import type { ConsoleBlock, JobPosting } from '../../types.js';

const log = baseLog.child({ module: 'db.vacancies' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
export const VACANCY_UNREADABLE = "This couldn't be checked. Try again.";

/** A vacancy id this org holds, or a SecurityDenial (one answer for malformed, missing and another org's). */
export async function assertVacancyInOrg(organizationId: string, id: unknown): Promise<string> {
    if (!organizationId) throw new Error('assertVacancyInOrg: organizationId is required');
    const deny = () => new SecurityDenial(VACANCY_UNAVAILABLE, {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, vacancyId: typeof id === 'string' ? id.slice(0, 64) : null },
    });
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw deny();
    const { data, error } = await supabase.from('hr_job_postings').select('id')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(VACANCY_UNREADABLE, { cause: error });
    if (!data) throw deny();
    return id;
}

/**
 * hr:delete_job: refused 409 in words while any application names the vacancy (a case's vacancy_id, or a v15 job
 * application's job_id), so a filed application never loses what it applied to. The way out is to close it.
 */
export async function assertNoApplicationNames(organizationId: string, vacancyId: string): Promise<void> {
    if (!organizationId) throw new Error('assertNoApplicationNames: organizationId is required');
    let cases: number;
    let twins: number;
    try {
        [cases, twins] = await Promise.all([
            countExactly('the cases naming the vacancy', () => supabase.from('hr_applications').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('vacancy_id', vacancyId)),
            // hr_job_applications has no organization_id: the vacancy was asserted this org's, so its rows are too.
            countExactly('the job applications naming the vacancy', () => supabase.from('hr_job_applications').select('id', { count: 'exact', head: true })
                .eq('job_id', vacancyId)),
        ]);
    } catch (err) {
        log.warn('vacancies: a delete check failed', { organizationId, vacancyId, err });
        throw new Error(VACANCY_UNREADABLE, { cause: err });
    }
    const applications = cases + twins;
    if (applications > 0) {
        throw new RenderableDenial(VACANCY_NAMED_WORDS, {
            auditEvent: 'hr.vacancy.delete_refused',
            outcome: 'refused',
            clientCode: 'VACANCY_NAMED',
            httpStatus: 409,
            fields: { organizationId, vacancyId, applications },
            data: { applications },
        });
    }
}

/**
 * The vacancies with the bar each inherits from its position, read live from the position (never a copy). A vacancy
 * naming no position carries none; when the bars cannot be read, each one that names a position says so
 * (`unavailable`), never an empty bar.
 */
export async function withInheritedRequirements(organizationId: string, vacancies: JobPosting[]): Promise<JobPosting[]> {
    if (!organizationId) throw new Error('withInheritedRequirements: organizationId is required');
    const ids = [...new Set(vacancies.map((v) => v.positionId).filter(isId))];
    if (ids.length === 0) return vacancies;
    let bars: Map<number, { name: string; bar: PositionBar }> | null = null;
    try {
        bars = await readPositionBars(organizationId, ids);
    } catch (err) {
        log.warn("vacancies: the positions' requirements could not be read", { organizationId, err });
    }
    return vacancies.map((v) => {
        if (!isId(v.positionId)) return v;
        const found = bars?.get(v.positionId);
        const inherited: ConsoleBlock<PositionBar> = found ? { state: 'ok', data: found.bar } : { state: 'unavailable' };
        return { ...v, inheritedRequirements: inherited };
    });
}

/**
 * What an application to a vacancy naming `positionId` stores when `userId` files it: the applicant measured against
 * the position's bar. A vacancy naming no position, or a position no longer in the org, checks nothing. Strict: a
 * read that fails throws, never a smaller score. The applicant may be a Client.
 */
export async function storedMatchAtApply(organizationId: string, positionId: number | null, userId: number, nowMs: number = Date.now()): Promise<StoredMatch> {
    if (!organizationId) throw new Error('storedMatchAtApply: organizationId is required');
    if (!isId(positionId)) return storedMatchOf(null);
    const found = (await readPositionBars(organizationId, [positionId])).get(positionId);
    if (!found) return storedMatchOf(null);
    const { facts, ladder } = await readMemberFacts(organizationId, userId, [found.bar], nowMs);
    return storedMatchOf(meetsPosition(facts, found.bar, ladder, nowMs));
}

/**
 * What the checker knows about `userId` for the `bars` given: their unit, rank and service start, which of the bars'
 * certifications and specialisations they hold, and the rank ladder when a bar sets a minimum rank. One read each, never
 * per bar. Strict: a read that fails throws; a member not in the org is the cross-org denial. The Academy's reads
 * measure the viewer against a course's bar with it.
 */
export async function readMemberFacts(organizationId: string, userId: number, bars: readonly PositionBar[], nowMs: number): Promise<{ facts: MemberFacts; ladder: ReadonlyMap<number, number> }> {
    const { data: member, error } = await supabase.from('users').select('id, unit_id, rank_id, tenure_start_date, created_at')
        .eq('id', userId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    if (error) throw new Error(VACANCY_UNREADABLE, { cause: error });
    if (!member) {
        throw new SecurityDenial('You do not have access to that resource.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: userId },
        });
    }
    const certIds = [...new Set(bars.flatMap((b) => b.requirements.flatMap((r) => (r.kind === 'certification' ? [r.certificationId] : []))))];
    const specIds = [...new Set(bars.flatMap((b) => b.requirements.flatMap((r) => (r.kind === 'specialisation' ? [r.specialisationId] : []))))];
    // One bar names at most POSITION_REQUIREMENTS_MAX; the union of a page of bars is bounded by the ids asked for.
    const [certs, intervals, specs, ladder] = await Promise.all([
        certIds.length === 0 ? Promise.resolve([] as HoldingRow[]) : supabase.from('user_certifications').select('user_id, certification_id, awarded_at, reviewed_at')
            .eq('user_id', userId).in('certification_id', certIds).order('certification_id', { ascending: true }).limit(Math.max(certIds.length, POSITION_REQUIREMENTS_MAX))
            .then(({ data, error: e }): HoldingRow[] => {
                if (e) throw new Error(VACANCY_UNREADABLE, { cause: e });
                return ((data ?? []) as HoldingRow[]).filter((r) => isId(r.certification_id));
            }),
        certIds.length === 0 ? Promise.resolve(new Map<number, RefreshInterval>()) : readCertIntervals(organizationId, certIds)
            .catch((e: unknown) => { throw new Error(VACANCY_UNREADABLE, { cause: e }); }),
        specIds.length === 0 ? Promise.resolve([] as number[]) : supabase.from('user_specializations').select('specialization_id')
            .eq('user_id', userId).in('specialization_id', specIds).order('specialization_id', { ascending: true }).limit(Math.max(specIds.length, POSITION_REQUIREMENTS_MAX))
            .then(({ data, error: e }) => {
                if (e) throw new Error(VACANCY_UNREADABLE, { cause: e });
                return (data ?? []).map((r) => r.specialization_id).filter(isId);
            }),
        bars.every((b) => b.minRankId === null) ? Promise.resolve(new Map<number, number>()) : readRankLadder(organizationId),
    ]);
    const currency = currencyByMember(certs, intervals, nowMs);
    const facts: MemberFacts = {
        userId: member.id,
        unitId: member.unit_id ?? null,
        rankId: member.rank_id ?? null,
        certificationIds: currency.held.get(member.id) ?? new Set<number>(),
        staleCertificationIds: currency.stale.get(member.id) ?? new Set<number>(),
        specialisationIds: new Set(specs),
        serviceStart: member.tenure_start_date ?? member.created_at ?? null,
    };
    return { facts, ladder };
}

/**
 * Each listed vacancy with the VIEWER measured against the bar it inherits, by the same check and the same facts the
 * stored score is taken from at apply, so "You meet 3 of 4" is the number the recruiter later reads. Advice only. A
 * vacancy naming no position, whose bar could not be read, or whose bar has no parts carries none (the card says "Not
 * checked", never "0 of 0"). Strict: the viewer's facts read once, and a failure throws.
 */
export async function withViewerMatch(organizationId: string, userId: number, vacancies: JobPosting[], nowMs: number = Date.now()): Promise<JobPosting[]> {
    if (!organizationId) throw new Error('withViewerMatch: organizationId is required');
    const barOf = (v: JobPosting): PositionBar | null => (v.inheritedRequirements?.state === 'ok' ? v.inheritedRequirements.data : null);
    const bars = vacancies.map(barOf).filter((b): b is PositionBar => b !== null && (b.unitId !== null || b.minRankId !== null || b.requirements.length > 0));
    if (bars.length === 0) return vacancies;
    const { facts, ladder } = await readMemberFacts(organizationId, userId, bars, nowMs);
    return vacancies.map((v) => {
        const bar = barOf(v);
        if (!bar) return v;
        const r = meetsPosition(facts, bar, ladder, nowMs);
        return r.of === 0 ? v : { ...v, viewerMatch: { met: r.met, of: r.of, gaps: r.gaps } };
    });
}
