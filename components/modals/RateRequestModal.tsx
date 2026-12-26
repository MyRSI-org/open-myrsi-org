import React, { useCallback, useState } from 'react';
import { HydratedServiceRequest } from '../../types';
import { useRequests } from '../../contexts/RequestsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { Modal, ActionButton, Field, TextArea, refusalWords } from '../shared/ui';
import { useDiscardQuestion } from '../shared/useDiscardQuestion';

interface RateRequestModalProps {
    isOpen: boolean;
    onClose: () => void;
    request: HydratedServiceRequest;
}

const EYEBROW = 'Service request';

const RATING_WORDS: Record<number, string> = { 1: 'Poor', 2: 'Poor', 3: 'Average', 4: 'Good', 5: 'Excellent' };

const StarRatingInput: React.FC<{ rating: number; onRate: (rating: number) => void; disabled: boolean }> = ({ rating, onRate, disabled }) => {
    const [hoverRating, setHoverRating] = useState(0);
    const lit = hoverRating || rating;

    return (
        <div role="radiogroup" aria-label="Rating" className="flex items-center justify-center gap-3 py-5">
            {[1, 2, 3, 4, 5].map((star) => (
                <button
                    key={star}
                    type="button"
                    role="radio"
                    aria-checked={rating === star}
                    aria-label={`${star} star${star === 1 ? '' : 's'}`}
                    onClick={() => onRate(star)}
                    onMouseEnter={() => setHoverRating(star)}
                    onMouseLeave={() => setHoverRating(0)}
                    disabled={disabled}
                    className="transition-transform duration-150 ease-in-out hover:scale-110 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line disabled:opacity-50"
                >
                    <i aria-hidden="true" className={`fa-solid fa-star text-4xl ${lit >= star ? 'text-warn' : 'text-trace'}`} />
                </button>
            ))}
        </div>
    );
};

/**
 * The one rating ask: asked once at completion, dismissible, and gone for good on this
 * request once dismissed. "Not now" only closes — the ask returns next visit. "Don't ask
 * again for this job" writes the server flag (`rating_dismissed_at`, a self-only action)
 * so the ask never comes back on this request, on any device.
 */
const RateRequestModal: React.FC<RateRequestModalProps> = ({ isOpen, onClose, request }) => {
    const discardQuestion = useDiscardQuestion();
    const { rateRequest, dismissRatingAsk } = useRequests();
    const { brandingConfig } = useConfig();
    const [rating, setRating] = useState(0);
    const [feedback, setFeedback] = useState('');
    const [busy, setBusy] = useState<'rate' | 'dismiss' | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    const handleSubmit = useCallback(async () => {
        // Re-checked here, not only on the button: Enter in the textarea's form submits.
        if (rating === 0 || busy) return;
        setBusy('rate');
        setRefusal(null);
        try {
            await rateRequest(request.id, rating, feedback.trim());
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'Your rating was not sent. Try again.'));
        } finally {
            setBusy(null);
        }
    }, [request.id, rating, feedback, busy, rateRequest, onClose]);

    const handleDismiss = useCallback(async () => {
        if (busy) return;
        setBusy('dismiss');
        setRefusal(null);
        try {
            await dismissRatingAsk(request.id);
            onClose();
        } catch (err) {
            setRefusal(refusalWords(err, 'The ask was not dismissed. Try again.'));
        } finally {
            setBusy(null);
        }
    }, [request.id, busy, dismissRatingAsk, onClose]);

    const shortId = request.id.split('-')[1] ?? request.id;

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            eyebrow={EYEBROW}
            title="How was your experience?"
            consequence={`REF-${shortId} · ${request.serviceType}`}
            dirty={rating !== 0 || feedback !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void handleSubmit(); }}
            busy={busy !== null}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy !== null}>Not now</ActionButton>
                    <ActionButton variant="ghost" onClick={() => { void handleDismiss(); }} loading={busy === 'dismiss'} disabled={busy === 'rate'}>Don't ask again for this job</ActionButton>
                    <ActionButton type="submit" loading={busy === 'rate'} disabled={rating === 0 || busy === 'dismiss'}>Submit rating</ActionButton>
                </>
            )}
        >
            <div className="space-y-4">
                <StarRatingInput rating={rating} onRate={setRating} disabled={busy !== null} />

                <p className="text-center font-mono text-[10.5px] tracking-[0.14em] uppercase text-warn" aria-live="polite">
                    {rating === 0 ? 'Select a rating' : RATING_WORDS[rating]}
                </p>
                <p className="text-center text-[12px] text-mute">
                    Asked once. Dismiss it and it will not come back for this job.
                </p>

                <Field label="Additional feedback" hint={<>Your feedback helps <strong className="text-ink-2">{brandingConfig.name}</strong> improve their service. If they have a public landing page enabled, admins may select anonymous excerpts of feedback to display. Your name and identity will never be shown.</>}>
                    <TextArea
                        value={feedback}
                        onChange={(e) => setFeedback(e.target.value)}
                        placeholder="Optional comments for command review…"
                        disabled={busy !== null}
                    />
                </Field>
            </div>
        </Modal>
    );
};

export default RateRequestModal;
