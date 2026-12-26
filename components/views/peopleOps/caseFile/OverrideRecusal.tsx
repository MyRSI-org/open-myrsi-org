import React, { useRef } from 'react';
import { OUTCOME_REASON_MAX } from '../../../../lib/peopleOps';
import { ReasonDialog } from './CaseDialogs';
import { OVERRIDE_RECUSAL_LABEL, answeredCaseId } from './caseFileModel';

/**
 * Override your recusal (hr:override_recusal, sent by the handle a withheld read carried): ONE dialog for the withheld
 * file's Override and the register row's. It says what it does before the click, needs a reason, and hands back the
 * case id the server answered (null when it named none), so the caller opens the case by it; a refusal stays in the
 * dialog in the server's words.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export function OverrideRecusalDialog({ caseId, act, onDone, onClose }: {
    /** The handle the withheld read carried (or, on a file already read by its id, the id). */
    caseId: string;
    act: Act;
    /** After the server answered: the case id it named, or null. */
    onDone: (answered: string | null) => void;
    onClose: () => void;
}) {
    const answeredRef = useRef<string | null>(null);
    return (
        <ReasonDialog open title={OVERRIDE_RECUSAL_LABEL} tone="warn" testId="case-override-dialog"
            consequence="Lets you work the case despite the recusal. The reason is on the case's log and audited."
            label="Reason" required max={OUTCOME_REASON_MAX} submitLabel="Override"
            run={async (r) => { answeredRef.current = answeredCaseId(await act('hr:override_recusal', { caseId, reason: r })); }}
            onDone={() => { const id = answeredRef.current; answeredRef.current = null; onDone(id); }}
            onClose={onClose} />
    );
}
