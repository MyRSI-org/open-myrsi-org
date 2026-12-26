import React, { useCallback, useMemo, useState } from 'react';
import { HydratedServiceRequest } from '../../types';
import { useRequests } from '../../contexts/RequestsContext';
import MemberPicker from '../shared/MemberPicker';
import { ActionButton, Modal, MonoLabel, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface DispatchModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';

/**
 * Dispatch a crew (on the kit Modal). Staged: the selection lives here and commits ONCE on
 * Dispatch — `dispatchMembers` replaces the crew with it, and a crew placed on a filed
 * request is the acceptance (the server moves it; the context paints the same word). The
 * picker offers who can go NOW: on-duty rows only, no off-duty expander. Pre-seeded with the
 * current crew so a re-dispatch adjusts it rather than starting over. No form: Enter in the
 * picker's search must never confirm a dispatch blind, so the footer's Dispatch is a plain
 * button and Esc/backdrop ask before discarding a changed selection.
 */
const DispatchModal: React.FC<DispatchModalProps> = ({ isOpen, onClose, request }) => {
    const discardQuestion = useDiscardQuestion();
    const { dispatchMembers } = useRequests();
    const [refusal, setRefusal] = useState<string | null>(null);
    const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set(request.assignedMembers.map(m => m.id)));
    const [sending, setSending] = useState(false);

    // The crew as the row has it now — what Dispatch would replace. Dirty is a selection that
    // differs from it, so a stray Esc cannot throw away a change without asking.
    const currentCrew = useMemo(() => new Set(request.assignedMembers.map(m => m.id)), [request.assignedMembers]);
    const dirty = selectedIds.size !== currentCrew.size || Array.from(selectedIds).some(id => !currentCrew.has(id));

    const handleToggle = useCallback(async (memberId: number, currentlyAssigned: boolean) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (currentlyAssigned) next.delete(memberId);
            else next.add(memberId);
            return next;
        });
    }, []);

    const handleDispatch = async () => {
        if (sending) return;
        setSending(true);
        setRefusal(null);
        try {
            await dispatchMembers(request.id, Array.from(selectedIds));
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'The crew was not dispatched. Try again.'));
        } finally {
            setSending(false);
        }
    };

    const shortId = request.id.split('-')[1] ?? request.id;
    const count = selectedIds.size;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="Dispatch a crew"
            consequence="Confirm replaces the crew with your selection. A crew on a filed request accepts it."
            size="standard"
            dirty={dirty && !sending}
            confirmDiscard={discardQuestion}
            busy={sending}
            refusal={refusal}
            footer={(
                <>
                    <MonoLabel size="sm" tone="mute" className="mr-auto self-center" data-testid="selected-count">{count} selected</MonoLabel>
                    <ActionButton variant="ghost" onClick={onClose} disabled={sending}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleDispatch(); }} loading={sending}>Dispatch</ActionButton>
                </>
            )}
        >
            {/* The picker owns the body edge to edge (its rows and dividers run the dialog's width)
                and a bounded height, so its on-duty list scrolls inside it rather than the body. */}
            <div className="-mx-5 -my-[18px] flex h-[min(60vh,560px)] flex-col">
                <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
                    <MonoLabel size="sm" tone="dim" data-testid="dispatch-ref">REF-{shortId} · {request.serviceType}</MonoLabel>
                    <span className="min-w-0 truncate text-[12px] text-mute">{request.location}</span>
                </div>
                <div className="min-h-0 flex-1">
                    <MemberPicker
                        assignedIds={selectedIds}
                        onToggle={handleToggle}
                        matchKeyword={request.serviceType}
                        offDutyMode="hidden"
                    />
                </div>
            </div>
        </Modal>
    );
};

export default DispatchModal;
