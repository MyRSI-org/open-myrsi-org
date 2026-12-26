import React, { useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { IntelRecordRow, IntelSubjectRef } from '../../../../lib/intelReads';
import { ActionButton, Modal } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { intelAct, wordsOf } from '../intelClient';
import SubjectPicker from './SubjectPicker';
import { NO_SUBJECT, subjectChosen, subjectPayload, type SubjectPick } from './subjectPick';

interface Props {
    record: IntelRecordRow;
    /** The file it is on as this screen shows it: a report moved meanwhile is refused, never moved twice. Null: on none. */
    from: IntelSubjectRef | null;
    /** intel:view: the picker finds subjects on file. */
    readsIndex: boolean;
    onClose: () => void;
    onMoved: () => void;
}

/**
 * Move one report to the right subject (`intel:move_report`): a file on record, or a handle typed as a filing takes it. It
 * opens on the kind the report is filed under, asks once more before it moves, and says the server's words when it refuses.
 * Mounted only while it is open.
 */
export default function MoveReportModal({ record: r, from, readsIndex, onClose, onMoved }: Props) {
    const { addToast, confirm } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const [start] = useState<SubjectPick>(() => ({ ...NO_SUBJECT, kind: from?.kind ?? 'person' }));
    const [to, setTo] = useState<SubjectPick>(start);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const noun = r.kind === 'encounter' ? 'encounter' : 'report';
    const accepted = r.state === 'accepted';
    const ready = subjectChosen(to);

    const submit = async () => {
        if (!ready || busy) return;
        const name = to.picked?.handle ?? to.handle.trim();
        const ok = await confirm({
            title: `Move this ${noun} to ${name}?`,
            message: accepted
                ? 'Both threat assessments are worked out again. An ally who already received it keeps their copy. This is logged.'
                : `It keeps waiting for review, on ${name}'s file. This is logged.`,
            confirmText: 'Move it',
        });
        if (!ok) return;
        setBusy(true);
        setProblem(null);
        try {
            await intelAct('intel:move_report', { reportId: r.id, fromSubjectId: r.subjectId, ...subjectPayload(to) });
            addToast(`The ${noun} is on ${name}'s file`, <i className="fa-solid fa-check" />, '', { variant: 'success' });
            onMoved();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, `The ${noun} wasn't moved. Try again.`));
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`Move this ${noun}`}
            consequence={from ? `It is filed under ${from.handle}. Choose who it is really about.` : 'Choose who it is really about.'}
            dirty={to.picked !== null || to.handle !== '' || to.kind !== start.kind}
            confirmDiscard={discardQuestion}
            size="standard"
            busy={busy}
            refusal={problem}
            onSubmit={() => { void submit(); }}
            data-testid="intel-move-modal"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="intel-move-submit">Move</ActionButton>
                </>
            )}
        >
            <SubjectPicker value={to} onChange={setTo} readsIndex={readsIndex} testId="intel-move" showFileLine={false} />
        </Modal>
    );
}
