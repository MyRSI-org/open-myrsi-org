import React from 'react';
import Modal, { type ModalTone } from '../shared/ui/surface/Modal';
import ActionButton from '../shared/ui/surface/ActionButton';

export interface ConfirmDialogOptions {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'danger' | 'info' | 'warning';
    /** The confirm action's glyph, a Font Awesome class ("fa-solid fa-trash"). The header's is the tone's own. */
    icon?: string;
}

interface ConfirmDialogProps {
    isOpen: boolean;
    options: ConfirmDialogOptions;
    onConfirm: () => void;
    onCancel: () => void;
}

const TONE: Record<NonNullable<ConfirmDialogOptions['variant']>, ModalTone> = {
    danger: 'danger',
    warning: 'warn',
    info: 'info',
};

/**
 * The app's one yes-or-no question (NotificationContext `confirm()`), on the kit Modal: a native
 * `<dialog>` in the top layer, so it sits above any other open dialog. Esc, the backdrop and the X
 * are Cancel; focus starts on the dialog itself (never the confirm, so Enter cannot answer blind)
 * and goes back to whatever had it when the question was asked.
 */
const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ isOpen, options, onConfirm, onCancel }) => {
    const {
        title,
        message,
        confirmText = 'Confirm',
        cancelText = 'Cancel',
        variant = 'info',
        icon,
    } = options;

    const glyph = icon ?? (variant === 'danger' ? 'fa-solid fa-check' : undefined);

    return (
        <Modal
            open={isOpen}
            onClose={onCancel}
            title={title}
            size="confirm"
            tone={TONE[variant] ?? 'info'}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onCancel}>{cancelText}</ActionButton>
                    <ActionButton
                        variant={variant === 'danger' ? 'danger' : 'primary'}
                        onClick={onConfirm}
                        icon={glyph ? <i className={glyph} aria-hidden="true" /> : undefined}
                    >
                        {confirmText}
                    </ActionButton>
                </>
            )}
        >
            <p className="text-[13px] leading-[1.55] text-ink-2 wrap-break-word">{message}</p>
        </Modal>
    );
};

export default ConfirmDialog;
