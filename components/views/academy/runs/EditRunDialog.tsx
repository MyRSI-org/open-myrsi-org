import React, { useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import type { AcademyRunRecord } from '../../../../lib/academyReads';
import { ActionButton, Modal } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { academyErrWords } from '../academyRefusal';
import { RunFields } from '../workspace/NewRunDialog';
import type { NewRunForm } from '../workspace/workspaceModel';
import { editRunProblems, runChanges, runForm } from './runModel';

/**
 * Edit run: a scheduled or running run's name, start, end, place and seats, in New run's fields and under its checks (a run
 * made by Run it again has no date until it is given one here). Only what was changed is sent (`academy:update_session`; a
 * moved start arms the reminder again), a refusal is said in the dialog, and the run is read again once it went. The caller
 * mounts it open, for whoever may work the run.
 */
export default function EditRunDialog({ run, onClose, onSaved }: { run: AcademyRunRecord; onClose: () => void; onSaved: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { prefs } = useFormatDate();
    // As the run stood when the form opened: a read landing meanwhile never turns an untouched field into a change.
    const [was] = useState<NewRunForm>(() => runForm(run, prefs));
    const [form, setForm] = useState(was);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const problems = tried ? editRunProblems(form, was, prefs) : {};
    const changes = runChanges(form, was, prefs);
    const set = (k: keyof NewRunForm) => (ev: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: ev.target.value }));
    const close = () => { if (!busy) onClose(); };
    const save = async () => {
        setTried(true);
        if (busy || Object.keys(editRunProblems(form, was, prefs)).length > 0) return;
        if (changes === null) { onClose(); return; }
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('academy:update_session', { sessionId: run.id, ...changes });
            // No success toast: the run on the page says it once it is read again.
            onClose();
            onSaved();
        } catch (err) {
            setRefusal(academyErrWords(err) ?? "That didn't go through. Try again.");
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={close}
            size="standard"
            title="Edit run"
            dirty={changes !== null}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="edit-run-save">Save</ActionButton>
                </>
            )}
        >
            <RunFields form={form} problems={problems} set={set} data-testid="edit-run-form" />
        </Modal>
    );
}
