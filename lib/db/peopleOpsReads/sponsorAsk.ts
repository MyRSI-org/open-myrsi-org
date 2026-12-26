// What a named sponsor answers on (a case or act that waits on a person is never hidden from them by recusal or case access; a
// purpose-built view of exactly what they need to act). A required sponsorship asks the member the applicant named;
// hr:answer_sponsorship (lib/db/hrRecruitment.ts answerSponsorship) takes their answer from that member alone. This is the
// read beside it, on the answer's own rule (sponsorAskOpen): the application names the viewer as its sponsor, the ask is still
// `asked`, the application is undecided or on hold, and the viewer is a live member who is not a Client by role id. Anyone
// else, a decided or gone application, another org's: nothing (the callers answer as they would have). Recusal never enters:
// this is the sponsor's own ask, not a case reader's. Two callers: `people_case` by the application's id answers `sponsor`
// (readSponsorView) to the sponsor whom caseAccess reads short of full (a reader in full keeps the file, which offers their
// answer: `sponsorAsk`); `people_needs_you`'s owed band carries the same facts on the sponsor's own open `hr_sponsor` rows
// (readSponsorAsks), so the row answers in place. What it carries is SponsorAskView's and nothing else: the applicant as the
// application names them, their member id only when they are a live member (MemberChip), the opening's title and department.
// Strict; explicit columns; ids only from the viewer's own rows or the case they named.

import { supabase } from '../common.js';
import { isCaseId, readMembersStanding, readMemberStanding } from '../caseAccess.js';
import type { SponsorAskView } from '../../peopleOpsReads.js';
import { isId, requireOrg, rowsOf } from './common.js';

const SPONSOR_CASE_SELECT = 'id, kind, outcome, sponsor_user_id, sponsorship, applicant_name, rsi_handle, linked_user_id, vacancy_id, internal';
const OPENING_SELECT = 'id, title, department';

interface SponsorCaseRow {
    id: string; kind: string; outcome: string | null; sponsor_user_id: number | null; sponsorship: string | null;
    applicant_name: string | null; rsi_handle: string | null; linked_user_id: number | null; vacancy_id: string | null; internal: boolean | null;
}
interface OpeningRow { id: string; title: string | null; department: string | null }
type Standing = { departed: boolean; isClient: boolean };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * The one rule for "this ask waits on this viewer now", answerSponsorship's own: an application naming them as its sponsor,
 * the sponsorship still asked, undecided or on hold, and the viewer a live member who is not a Client.
 */
export function sponsorAskOpen(
    c: Partial<Record<'kind' | 'outcome' | 'sponsor_user_id' | 'sponsorship', unknown>>,
    viewerId: number,
    standing: Standing,
): boolean {
    return c.kind === 'application' && c.sponsor_user_id === viewerId && c.sponsorship === 'asked'
        && (c.outcome === null || c.outcome === 'on_hold') && !standing.isClient && !standing.departed;
}

/**
 * The asks among `caseIds` (the source ids of the viewer's own open `hr_sponsor` rows, or the one case they opened) that wait
 * on the viewer now (sponsorAskOpen), by case id; anything else is left out. `standing`: the viewer's, as the caller already
 * read it or is reading it (else read here, once, only when an ask names them). The applicants' standing in one read. Strict.
 */
export async function readSponsorAsks(
    organizationId: string, viewerId: number, caseIds: readonly string[], standing?: Standing | PromiseLike<Standing>,
): Promise<Map<string, SponsorAskView>> {
    requireOrg('readSponsorAsks', organizationId);
    const out = new Map<string, SponsorAskView>();
    const ids = [...new Set(caseIds.filter(isCaseId))];
    if (!isId(viewerId) || ids.length === 0) return out;

    // The viewer's own asks among them, filtered in SQL; the outcome and their standing below.
    const named = rowsOf<SponsorCaseRow>(await supabase.from('hr_applications')
        .select(SPONSOR_CASE_SELECT)
        .eq('organization_id', organizationId)
        .eq('kind', 'application')
        .eq('sponsor_user_id', viewerId)
        .eq('sponsorship', 'asked')
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(ids.length), 'the sponsorships asked of you');
    if (named.length === 0) return out;
    const me = standing !== undefined ? await standing : await readMemberStanding(organizationId, viewerId);
    const open = named.filter((c) => sponsorAskOpen(c, viewerId, me));
    if (open.length === 0) return out;

    const openingIds = [...new Set(open.map((c) => c.vacancy_id).filter((v): v is string => typeof v === 'string' && v !== ''))];
    const applicantIds = [...new Set(open.map((c) => c.linked_user_id).filter(isId))];
    const [openings, applicants] = await Promise.all([
        openingIds.length === 0 ? Promise.resolve([] as OpeningRow[]) : supabase.from('hr_job_postings')
            .select(OPENING_SELECT)
            .eq('organization_id', organizationId)
            .in('id', openingIds)
            .order('id', { ascending: true })
            .limit(openingIds.length)
            .then((res) => rowsOf<OpeningRow>(res, 'the openings applied to')),
        // An applicant is shown as a member (MemberChip) only when they are one now: live, never a Client by role id.
        readMembersStanding(organizationId, applicantIds),
    ]);
    const openingOf = new Map(openings.map((o) => [String(o.id), o]));
    const memberOf = new Set([...applicants].filter(([, s]) => !s.isClient && !s.departed).map(([id]) => id));

    for (const c of open) {
        const opening = c.vacancy_id ? openingOf.get(String(c.vacancy_id)) : undefined;
        out.set(String(c.id), {
            caseId: String(c.id),
            applicant: {
                name: text(c.applicant_name) ?? text(c.rsi_handle) ?? 'An applicant',
                handle: text(c.rsi_handle),
                memberId: isId(c.linked_user_id) && memberOf.has(c.linked_user_id) ? c.linked_user_id : null,
            },
            opening: opening ? { title: text(opening.title) ?? 'An opening', department: text(opening.department) } : null,
            internal: c.internal === true,
        });
    }
    return out;
}

/** One application as its named sponsor reads it while their ask is open (`people_case`, view `sponsor`), else null. Strict. */
export async function readSponsorView(
    organizationId: string, viewerId: number, caseId: string, standing?: Standing,
): Promise<SponsorAskView | null> {
    requireOrg('readSponsorView', organizationId);
    return (await readSponsorAsks(organizationId, viewerId, [caseId], standing)).get(caseId) ?? null;
}
