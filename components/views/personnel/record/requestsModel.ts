import apiService from '../../../../services/apiService';
import { pickListMeta } from '../../../../lib/listMeta';
import { moduleOn } from '../../../../lib/modules';
import { CASE_LADDERS } from '../../../../lib/peopleOps';
import type { ListMeta } from '../../../../types';
import type { StepRailStep } from '../../../shared/ui';

/**
 * The member's own requests (HR Redesign 1c: "one list of everything you've asked for"), pure. The server takes no
 * subject); an application, a transfer, a clearance request or a ban appeal the member filed, open, or decided in the
 * last year. Each says what was asked, where it is (the org's stages for an application, the kind's ladder otherwise),
 * who has it, and what happened; never the word "case", a tier, a staff reason or the log. Withdraw is offered where
 * the server takes it from here (`hr:withdraw_request`: an application or a transfer, open or on hold); an appeal is
 * never withdrawn from this list.
 */

/**
 * The Requests tab is drawn only while People Ops is on, and never for a Client (the server refuses them
 * `people_my_requests` by the Client ROLE ID).
 */
export function requestsTabShown(features: Parameters<typeof moduleOn>[0], client: boolean): boolean {
    return !client && moduleOn(features, 'hr');
}

export type RequestKind = 'application' | 'transfer' | 'vetting' | 'ban_appeal';
export interface MyRequestRow {
    id: string;
    kind: RequestKind;
    ladderStage: string | null;
    stageId: string | null;
    outcome: string | null;
    outcomeShown: string | null;
    holderId: number | null;
    reapplyAfter: string | null;
    createdAt: string;
    decidedAt: string | null;
    /** What was asked (1c): a transfer's units, the level asked, the opening; null when the server could not name it. */
    title: string | null;
    /** An open application's next interview, or null. */
    interviewAt: string | null;
}
export interface PipelineStage { id: string; name: string; position: number }
export interface MyRequestsRead {
    open: MyRequestRow[];
    openMeta: ListMeta | null;
    closed: MyRequestRow[];
    closedMeta: ListMeta | null;
    stages: PipelineStage[];
}

const KINDS: readonly RequestKind[] = ['application', 'transfer', 'vetting', 'ban_appeal'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function landRow(raw: unknown): MyRequestRow | null {
    if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.createdAt !== 'string') return null;
    if (!(KINDS as readonly unknown[]).includes(raw.kind)) return null;
    return {
        id: raw.id,
        kind: raw.kind as RequestKind,
        ladderStage: str(raw.ladderStage),
        stageId: str(raw.stageId),
        outcome: str(raw.outcome),
        outcomeShown: str(raw.outcomeShown),
        holderId: typeof raw.holderId === 'number' && Number.isInteger(raw.holderId) && raw.holderId > 0 ? raw.holderId : null,
        reapplyAfter: str(raw.reapplyAfter),
        createdAt: raw.createdAt,
        decidedAt: str(raw.decidedAt),
        title: str(raw.title),
        interviewAt: str(raw.interviewAt),
    };
}

/** `people_my_requests`, landed. Throws when the answer is not one (the tab says it could not read, never "nothing asked"). */
export function landMyRequests(data: unknown): MyRequestsRead {
    const m = isObj(data) ? data.peopleMyRequests : null;
    if (!isObj(m) || !Array.isArray(m.open) || !Array.isArray(m.closed)) throw new Error('people_my_requests unreadable');
    const stages = Array.isArray(m.stages) ? m.stages : [];
    return {
        open: m.open.map(landRow).filter((r): r is MyRequestRow => r !== null),
        openMeta: pickListMeta(m.openMeta),
        closed: m.closed.map(landRow).filter((r): r is MyRequestRow => r !== null),
        closedMeta: pickListMeta(m.closedMeta),
        stages: stages
            .filter((s): s is Record<string, unknown> => isObj(s) && typeof s.id === 'string' && typeof s.name === 'string')
            .map((s) => ({ id: String(s.id), name: String(s.name), position: typeof s.position === 'number' ? s.position : 0 }))
            .sort((a, b) => a.position - b.position),
    };
}

export async function readMyRequests(): Promise<MyRequestsRead> {
    return landMyRequests(await apiService.getStateSubset('people_my_requests'));
}

/** What was asked, as the member says it. */
export const REQUEST_KIND_WORDS: Readonly<Record<RequestKind, string>> = Object.freeze({
    application: 'Application', transfer: 'Transfer', vetting: 'Clearance', ban_appeal: 'Ban appeal',
});

const RUNG_WORDS: Readonly<Record<string, string>> = Object.freeze({
    requested: 'Submitted', losing_unit: 'Your unit lead', gaining_unit: 'Gaining unit lead', posted: 'Posted',
    references_out: 'References', panel: 'Panel', sign_off: 'Sign-off',
    submitted: 'Submitted', in_review: 'In review',
});

/** The request's rail: the org's stages for an application, the kind's ladder otherwise (a transfer ends Posted). */
export function railOf(row: MyRequestRow, stages: readonly PipelineStage[]): { steps: StepRailStep[]; current: string } | null {
    if (row.kind === 'application') {
        if (stages.length === 0) return null;
        const current = stages.some((s) => s.id === row.stageId) ? row.stageId as string : stages[0].id;
        return { steps: stages.map((s) => ({ key: s.id, label: s.name })), current };
    }
    const rungs = row.kind === 'transfer' ? [...CASE_LADDERS.transfer, 'posted'] : [...CASE_LADDERS[row.kind]];
    const current = row.ladderStage && rungs.includes(row.ladderStage) ? row.ladderStage : rungs[0];
    return { steps: rungs.map((r) => ({ key: r, label: RUNG_WORDS[r] ?? r })), current };
}

/** Who holds it now, in words, when no named holder is sent. */
export function holderWords(row: MyRequestRow): string {
    if (row.outcome === 'referred_command') return 'With command';
    if (row.outcome === 'on_hold') return 'On hold';
    if (row.kind === 'transfer' && row.ladderStage === 'losing_unit') return 'With your unit lead';
    if (row.kind === 'transfer' && row.ladderStage === 'gaining_unit') return "With the gaining unit's lead";
    return 'Waiting to be picked up';
}

/**
 * Withdraw is offered on an open application or transfer, and on a clearance request still open (no outcome: one with
 * command is not), as the server's `hr:withdraw_request` takes them; never on an appeal.
 */
export const withdrawOffered = (row: MyRequestRow): boolean =>
    ((row.kind === 'application' || row.kind === 'transfer') && (row.outcome === null || row.outcome === 'on_hold'))
    || (row.kind === 'vetting' && row.outcome === null);

const OUTCOME_WORDS: Readonly<Record<string, string>> = Object.freeze({
    accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn', closed: 'Closed', granted: 'Granted', refused: 'Refused',
    deferred: 'Deferred', posted: 'Posted', appeal_upheld: 'Upheld', appeal_declined: 'Declined',
});

/** A decided request's word. */
export const outcomeWords = (outcome: string | null): string => (outcome ? OUTCOME_WORDS[outcome] ?? 'Decided' : 'Decided');

/** A list's count, a floor when the server's window was full ("100+"). */
export function countWords(rows: readonly unknown[], meta: ListMeta | null): string {
    return meta?.saturated ? `${rows.length}+` : String(rows.length);
}
