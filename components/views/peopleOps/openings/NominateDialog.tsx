import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, TextArea } from '../../../shared/ui';
import { MemberPick, type ChipMember } from '../../../shared/MemberPick';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useRosterWindow } from '../../../shared/useRosterWindow';
import { wordsOf } from '../peopleOpsClient';

/**
 * Nominate a member for an opening (`hr:nominate`, hr:recruiter): the member and an optional statement. An opening taken by
 * nomination only is filled this way; an open one takes a nomination too. `members` leaves out whom the writer refuses (the
 * viewer, Clients, anyone who left); every other refusal is the server's words, in the dialog. Mounted only while it is open.
 */

/** The statement, as the writer bounds it (ENTRY_MESSAGE_MAX). */
const STATEMENT_MAX = 4000;

export interface NominateDialogProps {
    opening: { id: string; title: string };
    members: readonly ChipMember[];
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    onDone: () => void;
    onClose: () => void;
}

export default function NominateDialog({ opening, members, act, onDone, onClose }: NominateDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const roster = useRosterWindow(members.length);
    const sorted = useMemo(() => [...members].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')), [members]);
    const [memberId, setMemberId] = useState<number | null>(null);
    const [statement, setStatement] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const submit = async () => {
        if (memberId === null || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('hr:nominate', { vacancyId: opening.id, memberId, statement: statement.trim() || undefined });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "They weren't nominated. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open onClose={onClose} size="standard" title={`Nominate a member for ${opening.title}`}
            consequence="It opens an application for them in Recruitment, for a recruiter to take."
            dirty={(memberId !== null || statement !== '') && !busy} confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }} data-testid="nominate-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={memberId === null} data-testid="nominate-submit">Nominate</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <MemberPick
                    label="Member" required name="nominate-member" testId="nominate-member"
                    members={sorted} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={[]} value={memberId} onPick={setMemberId}
                />
                <Field label="Statement" hint="Optional. Recruiters read it." aside={`${statement.length.toLocaleString('en-GB')} / ${STATEMENT_MAX.toLocaleString('en-GB')}`}>
                    <TextArea rows={3} value={statement} maxLength={STATEMENT_MAX} onChange={(e) => setStatement(e.target.value)} data-testid="nominate-statement" />
                </Field>
                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="nominate-refusal">{refusal}</p>}
            </div>
        </Modal>
    );
}
