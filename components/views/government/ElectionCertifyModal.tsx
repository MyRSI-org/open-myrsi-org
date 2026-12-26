import React, { useState } from 'react';
import { ActionButton, Modal, MonoLabel } from '../../shared/ui';
import { joinNames } from './electionView';

interface ElectionCertifyModalProps {
    /** The count's winners, by name, in the order the count ranked them. */
    winners: readonly string[];
    /** The officer signing. */
    signer: string;
    /** A legacy result: its winners were seated when it closed, so certifying seats nobody. */
    stampOnly?: boolean;
    onClose: () => void;
    /** Certifies. Throws with the server's words on a refusal (a stale count, a departed winner). */
    onSubmit: () => Promise<void>;
}

/**
 * Certifying is a named human act and the only thing between a count and a seat changing
 * hands. The dialog says who is seated and that the result is final, and the officer's
 * name sits under the statement they are putting it to.
 */
const ElectionCertifyModal: React.FC<ElectionCertifyModalProps> = ({ winners, signer, stampOnly = false, onClose, onSubmit }) => {
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            await onSubmit();
            onClose();
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'The result was not certified. Try again.');
        } finally {
            setBusy(false);
        }
    };

    const seats = winners.length > 0 ? `Seats ${joinNames(winners)}. ` : '';
    const consequence = stampOnly ? 'Seats nobody. They were seated when it closed.' : `${seats}The result is final.`;

    return (
        <Modal
            open
            onClose={onClose}
            tone="warn"
            size="confirm"
            title="Certify this result"
            consequence={consequence}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Not yet</ActionButton>
                    <ActionButton onClick={() => { void submit(); }} loading={busy}>Certify</ActionButton>
                </>
            )}
        >
            <figure className="space-y-2">
                <blockquote className="border-l-2 border-line-strong pl-3 text-[13.5px] leading-[1.55] text-ink">
                    “I certify this count as accurate and the election as properly conducted.”
                </blockquote>
                <figcaption><MonoLabel size="sm" tone="mute">{signer}</MonoLabel></figcaption>
            </figure>
            {error && (
                <p role="alert" className="mt-3 flex items-start gap-1.5 text-[12px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                    <span>{error}</span>
                </p>
            )}
        </Modal>
    );
};

export default ElectionCertifyModal;
