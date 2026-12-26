import React from 'react';
import { ActionButton, Modal } from '../../../shared/ui';
import { WITHDRAW_WORDS } from './playerModel';

/**
 * The withdraw dialog: what withdrawing keeps and what it drops, in those words, BEFORE the click. Rejoining this run, or a
 * self-paced course, keeps the lesson ticks and the record (069's academy_claim_seat_keep). Nothing is sent until Withdraw.
 */
export default function WithdrawDialog({ open, courseTitle, busy, onCancel, onConfirm }: {
    open: boolean;
    courseTitle: string;
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}) {
    return (
        <Modal
            open={open}
            onClose={onCancel}
            size="confirm"
            tone="warn"
            title={`Withdraw from ${courseTitle}?`}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onCancel}>Stay on it</ActionButton>
                    <ActionButton variant="danger" size="md" className="max-md:min-h-11" loading={busy} onClick={onConfirm} data-testid="withdraw-confirm">Withdraw</ActionButton>
                </>
            )}
        >
            <p className="text-[13px] leading-relaxed text-ink-2" data-testid="withdraw-words">{WITHDRAW_WORDS}</p>
        </Modal>
    );
}
