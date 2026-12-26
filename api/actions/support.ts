// Help and feedback: a report's writes. `organizationId` and `user` are the dispatcher's, never the payload's; each handler reads
// its fields by name. Filing a bug or an ask (lib/db/support/file.ts), user:manage:self. Only the five filing fields
//       Its relation is read on the server, never taken) with frameDrawn (the relation its page was drawn with, used only to
//       narrow). The org's answer (lib/db/support/triage.ts), each on support:triage and in CLIENT_DENIED_ACTIONS: the system
//       Client ROLE ID is refused whatever its role holds.
import { fileSupportReport, type FilingKind, type SupportFiler, type SupportFilingResult } from '../../lib/db/support/file.js';
import {
    reportIdOf, triageAnswer, triageDecline, triageMerge, triageMove, type TriageResult,
} from '../../lib/db/support/triage.js';

interface FilePayload {
    organizationId?: string;
    user?: SupportFiler;
    words?: unknown;
    whatInstead?: unknown;
    blocking?: unknown;
    envelope?: unknown;
    frameKey?: unknown;
    frameRecord?: unknown;
    frameDrawn?: unknown;
}

interface ReportPayload {
    organizationId?: string;
    user?: { id: number; permissions?: string[] };
    reportId?: unknown;
    intoId?: unknown;
    lane?: unknown;
    words?: unknown;
}

const file = (kind: FilingKind) => async (p: FilePayload): Promise<SupportFilingResult & { success: true }> => {
    const user = p.user as SupportFiler;
    const result = await fileSupportReport(p.organizationId as string, { id: user?.id, roleId: user?.roleId, permissions: user?.permissions }, kind, {
        words: p.words,
        whatInstead: p.whatInstead,
        blocking: p.blocking,
        envelope: p.envelope,
        ...(kind === 'bug' ? { frameKey: p.frameKey, frameRecord: p.frameRecord, frameDrawn: p.frameDrawn } : {}),
    });
    return { success: true, ...result };
};

const actorOf = (p: ReportPayload) => ({ id: Number(p.user?.id) });

export const supportActions = {
    'support:file_report': file('bug'),
    'support:file_ask': file('ask'),
    'support:triage_move': (p: ReportPayload): Promise<TriageResult> => triageMove(p.organizationId as string, actorOf(p), reportIdOf(p.reportId), p.lane),
    'support:triage_answer': (p: ReportPayload): Promise<TriageResult> => triageAnswer(p.organizationId as string, actorOf(p), reportIdOf(p.reportId), p.words),
    'support:triage_decline': (p: ReportPayload): Promise<TriageResult> => triageDecline(p.organizationId as string, actorOf(p), reportIdOf(p.reportId), p.words),
    'support:triage_merge': (p: ReportPayload): Promise<TriageResult> =>
        triageMerge(p.organizationId as string, actorOf(p), reportIdOf(p.reportId), reportIdOf(p.intoId)),
};
