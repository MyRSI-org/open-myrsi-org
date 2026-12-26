import apiService from '../../../services/apiService';
import { pickListMeta } from '../../../lib/listMeta';
import { CASE_KINDS, CASE_TIERS, type CaseKind, type CaseTier } from '../../../lib/peopleOps';
import type {
    CaseListRow, CaseRegisterEntry, ClearanceGrantFacts, NeedsYouOwedRow, PeopleInterviewRow, SponsorAskView, TransferLeadStage,
    TransferStageFacts, WithheldCaseRow, WithheldInterviewRow,
} from '../../../lib/peopleOpsReads';
import { TRANSFER_LEAD_STAGES, isCaseHandle } from '../../../lib/peopleOpsReads';
import type { ListMeta } from '../../../types';
import { landInterviewRecusal, landWithheldRecusal } from './withheldRecusal';

/**
 * `people_needs_you` landed: what the shell reads for the rail, the People Ops widget and the bell (hooks/useActionRequired.ts,
 * hooks/usePeopleNeeds.ts) and the Needs you page, in a module of its own so the shell's first load does not carry the People
 * Ops client (./peopleOpsClient.ts, which re-exports all of this). Every row is landed through an allowlist (never a spread), a
 * withheld row with its place and age only. A read that fails throws.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const id = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/**
 * The sponsor view, landed through an allowlist (only its own keys, each checked); null for anything that is not one. The case
 * file lands it too (caseFile/caseFileModel.ts re-exports it).
 */
export function landSponsorAskView(raw: unknown): SponsorAskView | null {
    if (!isObj(raw) || typeof raw.caseId !== 'string' || raw.caseId === '' || !isObj(raw.applicant) || typeof raw.applicant.name !== 'string') return null;
    const opening = isObj(raw.opening) && typeof raw.opening.title === 'string'
        ? { title: raw.opening.title, department: str(raw.opening.department) } : null;
    return {
        caseId: raw.caseId,
        applicant: { name: raw.applicant.name, handle: str(raw.applicant.handle), memberId: id(raw.applicant.memberId) },
        opening,
        internal: raw.internal === true,
    };
}

/** One case entry as a list row, or its withheld place (its handle, tier and age: never an id); null for anything else. */
export function landCaseEntry(raw: unknown): CaseRegisterEntry | null {
    if (!isObj(raw) || typeof raw.createdAt !== 'string') return null;
    if (raw.withheld === true) {
        if (!isCaseHandle(raw.handle)) return null;
        const w: WithheldCaseRow = { handle: raw.handle, withheld: true, sensitivity: str(raw.sensitivity) ?? 'restricted', createdAt: raw.createdAt };
        // Who hidden, why shown: only for the viewer the override would lift, and only its allowlisted facts; absent, the
        // key is absent too (the plain row is exactly its four keys).
        const recusal = landWithheldRecusal(raw.recusal);
        if (recusal) w.recusal = recusal;
        return w;
    }
    if (raw.withheld !== false || typeof raw.id !== 'string') return null;
    const kind = (CASE_KINDS as readonly unknown[]).includes(raw.kind) ? raw.kind as CaseKind : null;
    const tier = (CASE_TIERS as readonly unknown[]).includes(raw.tier) ? raw.tier as CaseTier : null;
    if (!kind || !tier) return null;
    const subject = isObj(raw.subject) ? raw.subject : {};
    const row: CaseListRow = {
        id: raw.id,
        withheld: false,
        level: raw.level === 'full' ? 'full' : 'row',
        canWrite: raw.canWrite === true,
        kind,
        tier,
        subject: { userId: id(subject.userId), name: str(subject.name) ?? '', handle: str(subject.handle) },
        ladderStage: str(raw.ladderStage),
        stageId: str(raw.stageId),
        ownerId: id(raw.ownerId),
        outcome: str(raw.outcome),
        createdAt: raw.createdAt,
        stageDueAt: str(raw.stageDueAt),
        overdue: raw.overdue === true,
    };
    return row;
}

/** A transfer stage's facts on a lead's own row (allowlisted), or null for anything that is not one. */
export function landTransferFacts(raw: unknown): TransferStageFacts | null {
    if (!isObj(raw) || !(TRANSFER_LEAD_STAGES as readonly unknown[]).includes(raw.stage) || !isObj(raw.member)) return null;
    const userId = id(raw.member.userId);
    if (userId === null) return null;
    return {
        stage: raw.stage as TransferLeadStage,
        member: { userId, name: str(raw.member.name) ?? '', handle: str(raw.member.handle) },
        fromUnit: str(raw.fromUnit),
        toUnit: str(raw.toUnit),
        why: str(raw.why),
        // The losing unit's lead's comments ride the gaining stage's facts only (the server sends them nowhere else).
        losingComments: raw.stage === 'gaining' ? str(raw.losingComments) : null,
        dueAt: str(raw.dueAt),
    };
}

/** An owed clearance grant's facts (allowlisted): the member and the level to set, or null for anything else. */
export function landClearanceGrantFacts(raw: unknown): ClearanceGrantFacts | null {
    if (!isObj(raw) || !isObj(raw.member)) return null;
    const userId = id(raw.member.userId);
    if (userId === null) return null;
    const levelId = isObj(raw.level) ? id(raw.level.id) : null;
    const level = isObj(raw.level) && levelId !== null && typeof raw.level.name === 'string' ? { id: levelId, name: raw.level.name } : null;
    return { member: { userId, name: str(raw.member.name) ?? '' }, level, held: level !== null && raw.held === true, mayGrant: level !== null && raw.mayGrant === true };
}

function landOwed(raw: unknown): NeedsYouOwedRow | null {
    if (!isObj(raw) || id(raw.id) === null || typeof raw.createdAt !== 'string') return null;
    const transfer = raw.source === 'hr_transfer_stage' ? landTransferFacts(raw.transfer) : null;
    // A sponsor's own open ask, for the application the row names; an owed clearance grant's member and level.
    const sponsorView = raw.source === 'hr_sponsor' ? landSponsorAskView(raw.sponsor) : null;
    const sponsor = sponsorView !== null && sponsorView.caseId === raw.sourceId ? sponsorView : null;
    const clearanceGrant = raw.source === 'clearance_grant' ? landClearanceGrantFacts(raw.clearanceGrant) : null;
    const mark = raw.opensCase === true ? { opensCase: true as const } : {};
    return {
        id: raw.id as number, type: str(raw.type) ?? '', source: str(raw.source) ?? '', sourceId: str(raw.sourceId),
        title: str(raw.title) ?? '', link: str(raw.link), createdAt: raw.createdAt,
        // The server's mark that the viewer reads the case (only ever beside a transfer's or a sponsor's facts): exactly true, or nothing.
        ...(transfer ? { transfer, ...mark } : {}),
        ...(sponsor ? { sponsor, ...mark } : {}),
        ...(clearanceGrant ? { clearanceGrant } : {}),
        ...landOwedRecusal(raw.recused),
    };
}

/** A row the viewer is recused from now: the Override's handle (a sealed handle, or nothing), or null when it would not lift it. */
function landOwedRecusal(raw: unknown): { recused?: { override: string | null } } {
    if (!isObj(raw)) return {};
    return { recused: { override: isCaseHandle(raw.override) ? raw.override : null } };
}

export function landInterview(raw: unknown): PeopleInterviewRow | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || raw.withheld !== false) return null;
    return {
        id: raw.id, withheld: false, applicationId: str(raw.applicationId) ?? '', candidateName: str(raw.candidateName) ?? '',
        scheduledAt: str(raw.scheduledAt), completedAt: str(raw.completedAt), status: str(raw.status),
        templateId: id(raw.templateId), interviewerId: id(raw.interviewerId),
        panelIds: Array.isArray(raw.panelIds) ? raw.panelIds.filter((x): x is number => id(x) !== null) : [],
        mayWrite: raw.mayWrite === true,
        mayView: raw.mayView === true,
        ...(Array.isArray(raw.recusedSeats) ? landRecusedSeats(raw.recusedSeats) : {}),
    };
}

/** The case file's seats recusal now refuses: member ids, or nothing. */
function landRecusedSeats(raw: unknown[]): { recusedSeats?: number[] } {
    const ids = raw.filter((x): x is number => id(x) !== null);
    return ids.length > 0 ? { recusedSeats: ids } : {};
}

/** `unsure`: the band's scan ran out before it could tell whether more rows follow, so its count is a floor. */
export interface NeedsYouBandView<T> { rows: T[]; meta: ListMeta | null; more: boolean; unsure?: boolean }
export interface NeedsYouRead {
    owed: NeedsYouBandView<NeedsYouOwedRow>;
    /** A seat recusal now refuses is its withheld row (`seatRecused`): its slot and handle only. */
    interviews: NeedsYouBandView<InterviewEntry>;
    /** Null: not the viewer's to read (not a caseworker or an appeals reader). */
    owned: NeedsYouBandView<CaseRegisterEntry> | null;
    unclaimed: NeedsYouBandView<CaseRegisterEntry> | null;
    month: { opened: number | null; decided: number | null } | null;
}

function landBand<T>(raw: unknown, land: (r: unknown) => T | null): NeedsYouBandView<T> {
    if (!isObj(raw) || !Array.isArray(raw.rows)) throw new Error('people_needs_you: a band is unreadable');
    return { rows: raw.rows.map(land).filter((r): r is T => r !== null), meta: pickListMeta(raw.meta), more: raw.more === true, unsure: raw.unsure === true };
}
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** `people_needs_you`, landed. Throws when the answer is not one. */
export function landNeedsYou(data: unknown): NeedsYouRead {
    const n = isObj(data) ? data.peopleNeedsYou : null;
    if (!isObj(n)) throw new Error('people_needs_you unreadable');
    return {
        owed: landBand(n.owed, landOwed),
        interviews: landBand(n.interviews, landInterviewEntry),
        owned: n.owned === null || n.owned === undefined ? null : landBand(n.owned, landCaseEntry),
        unclaimed: n.unclaimed === null || n.unclaimed === undefined ? null : landBand(n.unclaimed, landCaseEntry),
        month: isObj(n.month) ? { opened: count(n.month.opened), decided: count(n.month.decided) } : null,
    };
}

/** Home's ask (the rail, the People Ops widget, the bell): the same bands, the transfers' Open mark not read (never drawn there). */
export const NEEDS_YOU_HOME_SUBSET = 'people_needs_you&view=home';

/** `people_needs_you`: the Needs you page's read ('page', with Open), or Home's ('home', the mark not read). */
export async function readNeedsYou(read: 'page' | 'home' = 'page'): Promise<NeedsYouRead> {
    return landNeedsYou(await apiService.getStateSubset(read === 'home' ? NEEDS_YOU_HOME_SUBSET : 'people_needs_you'));
}

export type InterviewEntry = PeopleInterviewRow | WithheldInterviewRow;
export function landInterviewEntry(raw: unknown): InterviewEntry | null {
    if (isObj(raw) && raw.withheld === true) {
        if (!isCaseHandle(raw.handle)) return null;
        const w: WithheldInterviewRow = { handle: raw.handle, withheld: true, scheduledAt: str(raw.scheduledAt) };
        const recusal = landInterviewRecusal(raw.recusal);
        if (recusal) w.recusal = recusal;
        if (raw.seatRecused === true) w.seatRecused = true;
        return w;
    }
    return landInterview(raw);
}
