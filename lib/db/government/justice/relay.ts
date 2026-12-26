// The court's realtime relay. Every write to a hearing says WHAT changed on the STAFF channel's `government_update`,
// id-only: `{ kind: 'case', id }` for an open hearing, `{ kind: 'case' }` with NO id for a closed one, so the channel
// never carries the id of a case a gov:view holder outside it may not know of; `{ kind: 'judgment', id }` on entry,
// appeal and every action answered, and again no id when its case's hearing was closed. The clock's writes ride the
// runner's one id-free broadcast. Never throws.

import { supabase } from '../../common.js';
import { broadcastGovernmentUpdate, log } from '../internal.js';
import { isCaseUuid } from './caseRow.js';

/** A write to a case: its id only while its hearing is open. */
export function relayCase(organizationId: string, c: { id: string; hearing_closed: boolean | null | undefined }): void {
    if (!organizationId) return;
    broadcastGovernmentUpdate(organizationId, 'case', c.hearing_closed === false && isCaseUuid(c.id) ? c.id : null);
}

/** A judgment changed (entered, appealed, an action answered): its id only when its case's hearing is open. */
export function relayJudgment(organizationId: string, judgmentId: string, hearingClosed: boolean | null | undefined): void {
    if (!organizationId) return;
    broadcastGovernmentUpdate(organizationId, 'judgment', hearingClosed === false && isCaseUuid(judgmentId) ? judgmentId : null);
}

/**
 * A judgment changed and the caller does not hold its case (an action answered at a desk): the case's switch is read; an
 * unread one relays no id (the page re-reads what it shows), never a guess that it was open.
 */
export async function relayJudgmentOf(organizationId: string, judgmentId: string | null | undefined): Promise<void> {
    if (!organizationId || !isCaseUuid(judgmentId)) return;
    let closed: boolean | null = null;
    try {
        const { data: j, error } = await supabase.from('government_judgments').select('case_id')
            .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
        const caseId = (j as { case_id: string } | null)?.case_id;
        if (!error && isCaseUuid(caseId)) {
            const { data: c, error: caseError } = await supabase.from('government_cases').select('hearing_closed')
                .eq('organization_id', organizationId).eq('id', caseId).maybeSingle();
            const flag = (c as { hearing_closed: boolean | null } | null)?.hearing_closed;
            if (!caseError && typeof flag === 'boolean') closed = flag;
        }
    } catch (err) {
        log.warn('justice: a judgment relay could not read its case; it relays no id', { organizationId, err: (err as Error)?.message });
    }
    relayJudgment(organizationId, judgmentId, closed === null ? true : closed);
}
