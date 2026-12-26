// `people_needs_you`: what People Ops owes the viewer, and nothing of anyone else's. Any member may read it
// (Client-denied, behind the People Ops switch); every band is scoped to the viewer in SQL: owed their own open
// owed-work rows from the notification spine (user_id = them, kind action, unresolved.
//               a People Ops source): a lead's transfer stage, a sponsor's ask, the subject's response, an owed sanction
//               from either source (Justice contract item 13), a departure or a review owed to a desk; a transfer stage
//               the viewer is the live lead of NOW carries what they answer it on (./transferAnswer.ts), and that its case
//               opens (the lead view answers every such lead, or their full read does: markOpenable; Home's read never
//               marks it); interviews the interviews they lead or sit on that are not complete; owned (a caseworker or an
//               admin:user:ban holder) the open cases they own that they can READ, through caseAccess; unclaimed (a
//               caseworker) the open cases nobody owns that they can read, through caseAccess; month (a caseworker) the
//               org's cases opened and decided this month, exact head counts (null: not counted). Owned and unclaimed list
//               ONLY cases the viewer can read. A withheld row is left out and nothing counts it (readReadableOnly: no
//               meta, `more` only when a further readable case exists), so a recused caseworker cannot learn that a hidden
//               case exists or is unowned. The Casework register keeps its withheld rows in place. Every band is read
//               strictly (a failure throws); the owed and interview bands carry meta (their filter runs wholly in SQL).

import { supabase } from '../common.js';
import { listMetaOf } from '../../listMeta.js';
import type { ListMeta } from '../../../types.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { BAN_APPEAL_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION } from '../../peopleOps.js';
import {
    PEOPLE_OPS_OWED_SOURCES, type CaseRegisterEntry, type ClearanceGrantFacts, type CreatedCursor, type NeedsYouOwedRow, type PeopleInterviewRow,
    type SponsorAskView, type TransferStageFacts, type WithheldInterviewRow,
} from '../../peopleOpsReads.js';
import {
    CASE_LIST_SELECT, countOf, plainUuid, projectCasesAligned, quotedInstant, readReadableOnly, requireOrg, rowsOf, scoped,
    type CaseActor, type CaseListSource, type CaseScope,
} from './common.js';
import { readCaseAccessJudged, readCaseScope } from './access.js';
import { readMyInterviewRows } from './interviews.js';
import { readTransferStageFacts } from './transferAnswer.js';
import { readSponsorAsks } from './sponsorAsk.js';
import { readClearanceGrantFacts } from './clearanceGrant.js';
import { TRANSFER_STAGE_SOURCE } from '../transfers.js';
import { CASE_REFERRAL_SOURCE, SPONSOR_ASK_SOURCE } from '../hrCases.js';
import { BAN_APPEAL_SOURCE } from '../banAppealCases.js';
import { isCaseId, readCaseAuthRows, readMemberStanding } from '../caseAccess.js';
import { sealCaseHandle } from '../../caseHandle.js';
import { CLEARANCE_GRANT_SOURCE } from '../clearanceNotices.js';

/** Each band's ceiling (the screen pages within it; a band that reaches it says so through its meta). */
export const NEEDS_YOU_BAND_MAX = 100;

const OWED_SELECT = 'id, type, source, source_id, title, link, created_at';

/** A band. `more` (the case bands only): a further READABLE case exists past the ceiling; a withheld one never sets it. */
export interface NeedsYouBand<T> { rows: T[]; meta: ListMeta | null; more?: boolean; /** Could not tell if there are more. */ unsure?: true }

export interface NeedsYou {
    owed: NeedsYouBand<NeedsYouOwedRow>;
    /** A seat recusal now refuses rides as its withheld row (`seatRecused`: its slot and a sealed handle). */
    interviews: NeedsYouBand<PeopleInterviewRow | WithheldInterviewRow>;
    owned: NeedsYouBand<CaseRegisterEntry> | null;
    unclaimed: NeedsYouBand<CaseRegisterEntry> | null;
    month: { opened: number | null; decided: number | null } | null;
}

/** Whether the viewer is a Client (by ROLE ID) and whether they departed (lib/db/caseAccess.ts readMemberStanding). */
type Standing = { isClient: boolean; departed: boolean };

/**
 * The owed band. After the rows, the transfer facts, the sponsor asks and the clearance grants are read side by side, and so
 * is the recusal judgement (judgeOwedCases) of every row it may judge; a People Ops transfer row that its facts then claim
 * for the lead view keeps no judgement (it is never judged). `standing`: the viewer's, read once by readNeedsYou and
 * awaited only where a read needs it.
 */
async function readOwed(organizationId: string, actor: CaseActor, marks: boolean, standing: Promise<Standing>): Promise<NeedsYouBand<NeedsYouOwedRow>> {
    const userId = actor.userId;
    const rows = rowsOf<Record<string, unknown>>(await supabase.from('notifications')
        .select(OWED_SELECT)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .in('source', [...PEOPLE_OPS_OWED_SOURCES])
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(NEEDS_YOU_BAND_MAX), 'your owed work');
    const out: NeedsYouOwedRow[] = rows.map((r) => ({
        id: Number(r.id),
        type: String(r.type ?? ''),
        source: String(r.source ?? ''),
        sourceId: typeof r.source_id === 'string' ? r.source_id : null,
        title: typeof r.title === 'string' ? r.title : '',
        link: typeof r.link === 'string' ? r.link : null,
        createdAt: String(r.created_at),
    }));
    // Judged on Home's read too: Home's count leaves out what recusal stops them acting on, and the bell opens such a row on
    // Needs you, never its case (needsYouModel owedRowLink). Started now, beside the facts; settled once they land.
    const judgeable = out.filter(isJudgeable);
    const judging = judgeOwedCases(organizationId, actor, judgeable, standing);
    judging.catch(() => undefined);
    const transferIds = idsOf(out, TRANSFER_STAGE_SOURCE);
    const sponsorIds = idsOf(out, SPONSOR_ASK_SOURCE);
    const grantIds = idsOf(out, CLEARANCE_GRANT_SOURCE);
    const [facts, asks, grants] = await Promise.all([
        // A transfer stage the viewer answers now carries what they answer it on (re-checked as the stage's live lead).
        transferIds.length > 0 ? readTransferStageFacts(organizationId, userId, transferIds, standing) : Promise.resolve(new Map<string, TransferStageFacts>()),
        // A sponsor's ask still theirs to answer carries what they answer it on (re-checked now, answerSponsorship's own rule).
        sponsorIds.length > 0 ? readSponsorAsks(organizationId, userId, sponsorIds, standing) : Promise.resolve(new Map<string, SponsorAskView>()),
        // An owed clearance grant, for a viewer who sets clearances now: the member and the level to set (never the vetting's reasons).
        grantIds.length > 0 ? readClearanceGrantFacts(organizationId, actor, grantIds) : Promise.resolve(new Map<string, ClearanceGrantFacts>()),
    ]);
    for (const r of out) {
        const f = r.source === TRANSFER_STAGE_SOURCE && r.sourceId !== null ? facts.get(r.sourceId) : undefined;
        if (f) r.transfer = f;
    }
    for (const r of out) {
        const a = r.source === SPONSOR_ASK_SOURCE && r.sourceId !== null ? asks.get(r.sourceId) : undefined;
        if (a) r.sponsor = a;
    }
    for (const r of out) {
        const g = r.source === CLEARANCE_GRANT_SOURCE && r.sourceId !== null ? grants.get(r.sourceId) : undefined;
        if (g) r.clearanceGrant = g;
    }
    if (marks) markOpenable(out);
    // A lead's transfer row (it carries its facts) is the lead view's and is never judged.
    const judged = judgeable.filter((r) => r.transfer === undefined);
    if (judged.length > 0) {
        let recused: Map<NeedsYouOwedRow, NonNullable<NeedsYouOwedRow['recused']>>;
        try {
            recused = await judging;
        } catch (e) {
            // A read that failed over a row the facts took for the lead view refuses nothing it would not have: judge again
            // exactly the rows left to judge (a failure then refuses the band, as it always did).
            if (judged.length === judgeable.length) throw e;
            recused = await judgeOwedCases(organizationId, actor, judged, standing);
        }
        for (const r of judged) {
            const mark = recused.get(r);
            if (mark) r.recused = mark;
        }
    }
    return { rows: out, meta: listMetaOf(out, NEEDS_YOU_BAND_MAX) };
}

/** The owed sources a case decides, judged when read: the source id is the case's (an appeal's: its appeal's). */
const CASE_OWED_SOURCES: ReadonlySet<string> = new Set([CASE_REFERRAL_SOURCE, TRANSFER_STAGE_SOURCE, BAN_APPEAL_SOURCE]);

/**
 * A row judgeOwedCases may judge: owed on a case. A lead's stage row links Needs you (the lead view answers it) and is never
 * judged; People Ops' links its case, and is judged unless its facts claim it for the lead view.
 */
const isJudgeable = (r: NeedsYouOwedRow): boolean => CASE_OWED_SOURCES.has(r.source) && r.sourceId !== null
    && (r.source !== TRANSFER_STAGE_SOURCE || (r.link ?? '').includes('case='));

/** The cases of these appeals (org-scoped). Strict. */
async function appealCases(organizationId: string, appealIds: readonly string[]): Promise<Map<string, string>> {
    const ids = appealIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    if (ids.length === 0) return new Map();
    const rows = rowsOf<{ id: number; case_id: string | null }>(await supabase.from('organization_ban_appeals')
        .select('id, case_id')
        .eq('organization_id', organizationId)
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(ids.length), 'the appeals');
    return new Map(rows.filter((r) => typeof r.case_id === 'string').map((r) => [String(r.id), r.case_id as string]));
}

/**
 * A row owed on a case is judged when it is READ, not only when it was written (a holder free at the referral may be
 * recused since). A row whose case reads to the viewer withheld for recusal carries `recused`: the handle the Override
 * takes when it would lift it for them (overrideWouldLift, as the withheld file offers it), else null. Never the recusal's
 * source; a row whose case reads at row or more, or is gone, carries nothing. The page's read and Home's (Home's count
 * leaves out a row with no Override to offer, and the bell opens a judged row on Needs you, never its case). In bulk, as
 * caseAccess decides one case (lib/db/caseAccess.ts readCaseAccess): the cases' rows in one read (an appeal's beside its
 * appeal), then each input once for them all (readCaseAccessJudged: every case's recusal read, as readCaseAccess reads it,
 * so what refused one case refuses the band), so the reads stay a handful however many rows are owed
 * (tests/needsYouJudgeParity.test.ts holds the two equal). The marks by row, for the rows recused. Strict.
 */
async function judgeOwedCases(
    organizationId: string, actor: CaseActor, rows: readonly NeedsYouOwedRow[], standing: Promise<Standing>,
): Promise<Map<NeedsYouOwedRow, NonNullable<NeedsYouOwedRow['recused']>>> {
    const out = new Map<NeedsYouOwedRow, NonNullable<NeedsYouOwedRow['recused']>>();
    if (rows.length === 0) return out;
    const [appeals, direct] = await Promise.all([
        appealCases(organizationId, idsOf(rows, BAN_APPEAL_SOURCE)),
        readCaseAuthRows(organizationId, rows.filter((r) => r.source !== BAN_APPEAL_SOURCE).map((r) => r.sourceId as string)),
    ]);
    const caseOf = (r: NeedsYouOwedRow): string | undefined => (r.source === BAN_APPEAL_SOURCE ? appeals.get(r.sourceId as string) : r.sourceId as string);
    const have = new Set(direct.map((c) => c.id));
    const more = [...appeals.values()].filter((id) => !have.has(id));
    const cases = more.length > 0 ? [...direct, ...await readCaseAuthRows(organizationId, more)] : direct;
    if (cases.length === 0) return out;
    const { access, recusedWhy } = await readCaseAccessJudged(organizationId, actor, cases, standing);
    const viewer = { organizationId, userId: actor.userId };
    for (const r of rows) {
        const caseId = caseOf(r);
        if (!caseId || !isCaseId(caseId)) continue;
        const a = access.get(caseId);
        if (!a || a.level !== 'withheld' || a.why !== 'recused') continue;
        out.set(r, { override: recusedWhy.has(caseId) ? sealCaseHandle(viewer, 'case', caseId) : null });
    }
    return out;
}

/**
 * A transfer the viewer answers on its row also opens. A row carries its facts only while the viewer is, read now, the LIVE
 * lead of the unit its open transfer waits on, so the case page answers them by its id: their full read where caseAccess gives
 * it, else the lead view (readPeopleCase's `lead`, the same live-lead rule, never capped by recusal). So every such row is
 * marked `opensCase`, with no read of its own; a row with no facts (a lead replaced, a stage moved on, a Client, a departed
 * member, a case gone) never is. The answering lead already knows the case exists, so the mark says nothing of it beyond what
 * pressing Open would. A sponsor's ask carrying its facts opens the same way: their ask is open now, so the case answers them
 * the sponsor view (readPeopleCase's `sponsor`), or their full read.
 */
function markOpenable(rows: NeedsYouOwedRow[]): void {
    for (const r of rows) if ((r.transfer !== undefined || r.sponsor !== undefined) && r.sourceId !== null) r.opensCase = true;
}

/** The source ids of the rows of one source. */
const idsOf = (rows: readonly NeedsYouOwedRow[], source: string): string[] =>
    rows.filter((r) => r.source === source && r.sourceId !== null).map((r) => r.sourceId as string);

/** Open cases matching `own` (the viewer's, or nobody's) the viewer can read, oldest first; a withheld one left out, uncounted. */
async function readCaseBand(
    organizationId: string,
    actor: CaseActor,
    scoping: NonNullable<Awaited<ReturnType<typeof readCaseScope>>>,
    own: 'mine' | 'nobody',
    nowMs: number,
): Promise<NeedsYouBand<CaseRegisterEntry>> {
    const page = await readReadableOnly<CaseListSource, CaseRegisterEntry, CreatedCursor>({
        limit: NEEDS_YOU_BAND_MAX,
        after: null,
        read: async (after, take) => {
            let q = supabase.from('hr_applications').select(CASE_LIST_SELECT).eq('organization_id', organizationId);
            q = scoped(q, scoping.scope).or('outcome.is.null,outcome.eq.referred_command');
            q = own === 'mine' ? q.eq('assigned_recruiter_id', actor.userId) : q.is('assigned_recruiter_id', null);
            if (after) {
                const t = quotedInstant(after.at);
                const id = plainUuid(after.id);
                q = q.or(`created_at.gt.${t},and(created_at.eq.${t},id.gt.${id})`);
            }
            return rowsOf<CaseListSource>(await q.order('created_at', { ascending: true }).order('id', { ascending: true })
                .limit(take), own === 'mine' ? 'the cases you own' : 'the unclaimed cases');
        },
        project: async (rows) => (await projectCasesAligned(organizationId, actor, rows, nowMs, scoping.standing))
            .map((r) => (r && !r.withheld ? r : null)),
        cursorOf: (r) => ({ at: r.created_at, id: r.id }),
    });
    return { rows: page.rows, meta: null, more: page.next !== null, ...(page.unsure ? { unsure: true as const } : {}) };
}

/** The org's cases opened, and decided, since the first of this month (UTC): exact head counts, null when not counted. */
async function readMonth(organizationId: string, scope: CaseScope, nowMs: number): Promise<{ opened: number | null; decided: number | null }> {
    const now = new Date(nowMs);
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const [opened, decided] = await Promise.all([
        // Over the same scope as the bands (never a case about the viewer): a count, not a list, so it names nothing.
        scoped(supabase.from('hr_applications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId), scope)
            .gte('created_at', since),
        scoped(supabase.from('hr_applications').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId), scope)
            .gte('decided_at', since),
    ]);
    return { opened: countOf(opened), decided: countOf(decided) };
}

/**
 * `opts.marks` false (Home's read, `view=home`: the rail, the People Ops widget and the bell count the bands and never draw
 * Open): the transfers' rows carry no Open mark. It can only turn the mark off; every band reads as it does for the page.
 */
export async function readNeedsYou(
    organizationId: string, actor: CaseActor, nowMs: number = Date.now(), opts: { marks?: boolean } = {},
): Promise<NeedsYou> {
    requireOrg('readNeedsYou', organizationId);
    const caseworker = permissionSatisfied(actor.permissions, PEOPLE_OPS_CASEWORK_PERMISSION);
    const banReader = permissionSatisfied(actor.permissions, BAN_APPEAL_PERMISSION);
    // The viewer's standing, read once from the first wave and awaited only where a read needs it (a failure throws there).
    const standing = readMemberStanding(organizationId, actor.userId);
    standing.catch(() => undefined);
    // The case bands need only the scope, so they start as soon as it lands, beside the owed band and the interviews.
    const scoping = caseworker || banReader ? standing.then((known) => readCaseScope(organizationId, actor, undefined, known)) : Promise.resolve(null);
    const [owed, interviews, owned, unclaimed, month] = await Promise.all([
        readOwed(organizationId, actor, opts.marks !== false, standing),
        readMyInterviewRows(organizationId, actor, { openOnly: true, recusedSeats: true, standing }),
        scoping.then((s) => (s ? readCaseBand(organizationId, actor, s, 'mine', nowMs) : null)),
        scoping.then((s) => (s && caseworker ? readCaseBand(organizationId, actor, s, 'nobody', nowMs) : null)),
        scoping.then((s) => (s && caseworker ? readMonth(organizationId, s.scope, nowMs) : null)),
    ]);
    // The newest page of open interviews, soonest slot first (the read's order reversed).
    return { owed, interviews: { rows: [...interviews.rows].reverse(), meta: interviews.meta }, owned, unclaimed, month };
}
