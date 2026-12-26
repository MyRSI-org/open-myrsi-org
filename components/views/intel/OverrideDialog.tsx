import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, Select, TextArea } from '../../shared/ui';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { IntelAssessment } from '../../../lib/intelAssessment';
import { INTEL_REASON_MAX, INTEL_WORDS, type IntelWord } from '../../../lib/intelVocab';
import { WORD_LABEL, refusalOf } from './intelScreensModel';

/**
 * Override with a reason (1a's working, 1c), an officer's act (intel:verify, `intel:override_standing`): the word, the
 * level the override and its reason sit at, and the reason, which every reader at that level sees with the officer's
 * name. The levels offered are the officer's own and below (intel:manage: every level), so no level is offered that the
 * server would refuse; anything it refuses all the same is said in its words. An override that stands can be cleared
 * here too (`intel:clear_override`). The score keeps running underneath either way.
 */
export interface OverrideAccess {
    /** The highest level this officer may set an override at (their own clearance; intel:manage every level). */
    maxLevel: number;
}

export interface OverrideDialogProps {
    subjectId: string;
    handle: string;
    assessment: IntelAssessment;
    access: OverrideAccess;
    onClose: () => void;
    /** The file reads again after a write. */
    onDone: () => void;
}

export default function OverrideDialog({ subjectId, handle, assessment, access, onClose, onDone }: OverrideDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { securityClearances } = useMembers();
    const { addToast } = useNotification();
    const levels = useMemo(
        () => securityClearances.filter((c) => c.level <= access.maxLevel).map((c) => ({ level: c.level, name: c.name })).sort((a, b) => a.level - b.level),
        [securityClearances, access.maxLevel],
    );
    const standing = assessment.state === 'checked' ? assessment : null;
    const [word, setWord] = useState<IntelWord>(standing?.word ?? 'watch');
    const [level, setLevel] = useState<number>(levels[0]?.level ?? 0);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    const write = async (action: 'intel:override_standing' | 'intel:clear_override', payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        setRefused(null);
        try {
            await rpcAction(action, { subjectId, ...payload });
            addToast(done, <i className="fa-solid fa-check" />, '', { variant: 'success' });
            onDone();
            onClose();
        } catch (e) {
            setRefused(refusalOf(e, 'Nothing was changed. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    const save = () => {
        if (reason.trim() === '') return;
        void write('intel:override_standing', { word, level, reason: reason.trim() }, `${handle} set at ${WORD_LABEL[word]}`);
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`Override the threat assessment on ${handle}`}
            consequence="The word stands until an officer clears it. The score keeps running underneath."
            size="standard"
            dirty={reason.trim() !== '' || word !== (standing?.word ?? 'watch') || level !== (levels[0]?.level ?? 0)}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); save(); }}
            footer={(
                <>
                    {standing?.override && (
                        <ActionButton variant="ghost" className="mr-auto" loading={busy} onClick={() => void write('intel:clear_override', {}, 'Override cleared')} data-testid="override-clear">
                            Clear the override
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy} disabled={reason.trim() === ''} data-testid="override-save">Set the word</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="override-dialog">
                <Field label="The word">
                    <Select value={word} onChange={(e) => setWord(e.target.value as IntelWord)}>
                        {INTEL_WORDS.map((w) => <option key={w} value={w}>{WORD_LABEL[w]}</option>)}
                    </Select>
                </Field>
                {levels.length > 0 && (
                    <Field label="Its level" hint="Readers below it see the word, not the reason.">
                        <Select value={String(level)} onChange={(e) => setLevel(Number(e.target.value))}>
                            {levels.map((l) => <option key={l.level} value={l.level}>{l.name}</option>)}
                        </Select>
                    </Field>
                )}
                <Field label="Why" hint="Every reader at this level sees it, with your name." required>
                    <TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={INTEL_REASON_MAX} required />
                </Field>
                {refused !== null && <p role="alert" className="text-[12.5px] text-risk" data-testid="override-refused">{refused}</p>}
            </div>
        </Modal>
    );
}
