import React from 'react';
import { User } from '../../types';
import { toChipData } from '../../lib/memberChip';
import { ActionButton, MemberChip, Modal } from './ui';

interface Props {
    title: string;
    subtitle?: string;
    selectedUsers: User[];
    onClose: () => void;
    onConfirm: () => void;
    confirmLabel?: string;
    confirmDisabled?: boolean;
    busy?: boolean;
    children: React.ReactNode;
    footerNote?: string;
    /** Hide footer entirely (used while a progress display is showing inside `children`). */
    hideFooter?: boolean;
    /** Why the last send did not go through, said inside the dialog (the kit Modal's refusal line). */
    refusal?: React.ReactNode;
}

// While a run is going the dialog holds: Esc, the backdrop and the X ask this and are told keep.
const keepOpen = () => false;

/**
 * Common chrome for the roster's bulk actions, on the kit Modal: the act as the title, its
 * consequence under it, the body, the selected members (MemberChip) folded under a count, and a
 * footer with Cancel and the act. While `busy` nothing closes it (the run's own Cancel stops it).
 */
const BulkActionShell: React.FC<Props> = ({
    title,
    subtitle,
    selectedUsers,
    onClose,
    onConfirm,
    confirmLabel = 'Apply',
    confirmDisabled,
    busy,
    children,
    footerNote,
    hideFooter,
    refusal,
}) => {
    const count = selectedUsers.length;
    const countLabel = `${count} ${count === 1 ? 'member' : 'members'} selected`;

    return (
        <Modal
            open
            onClose={onClose}
            dirty={!!busy}
            confirmDiscard={keepOpen}
            refusal={refusal}
            size="wide"
            eyebrow={subtitle ? countLabel : 'Bulk action'}
            title={title}
            consequence={subtitle || countLabel}
            footer={hideFooter ? undefined : (
                <>
                    {footerNote && <p className="mr-auto min-w-0 self-center text-[12px] text-mute">{footerNote}</p>}
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton onClick={onConfirm} loading={busy} disabled={confirmDisabled || busy}>{confirmLabel}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {children}

                {count > 0 && (
                    <details className="rounded-lg border border-line">
                        <summary className="cursor-pointer px-3 py-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">
                            Selected members ({count})
                        </summary>
                        <ul className="max-h-48 overflow-y-auto overscroll-contain border-t border-line-2" aria-label="Selected members">
                            {selectedUsers.map((u) => (
                                <li key={u.id} className="border-b border-line-2 px-3 py-1.5 last:border-b-0">
                                    <MemberChip userId={u.id} person={toChipData(u)} density="inline" link="none" />
                                </li>
                            ))}
                        </ul>
                    </details>
                )}
            </div>
        </Modal>
    );
};

export default BulkActionShell;
