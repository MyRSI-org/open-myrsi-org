import React, { useRef, useState } from 'react';
import Modal from '../../shared/ui/surface/Modal';
import Field, { TextArea } from '../../shared/ui/surface/Field';
import Switch from '../../shared/ui/surface/Switch';
import ActionButton from '../../shared/ui/surface/ActionButton';
import type { SupportEnvelopeLine } from '../../../lib/support/envelope';
import { SUPPORT_WORDS_MAX } from '../../../lib/support/vocabulary';
import type { EnvelopeDraft } from '../../../lib/capture/envelope';
import EnvelopeLines from './EnvelopeLines';
import { envelopeToSend } from './envelopeParts';
import { fileReport, filingRefusal, type FilingPayload, type FilingResult } from './supportClient';
import FramePanel from './FramePanel';
import RedactionReview from './RedactionReview';
import { FrameRefused, uploadFrame } from './frameUpload';
import type { ReportFrame } from './useReportFrame';
import type { FrameDrawn } from '../../../lib/support/screenReach';

/**
 * One required field, "What went wrong?", one urgency bit, "This is stopping me working" (severity is triage's, never the
 * reporter's), and the nine envelope lines shown in full, each struck with a tap. The changelog credit is asked, never
 * assumed: unticked until the reporter ticks it.
 *
 * The picture drawn when the sheet opened, the rules already applied, and its review. For a member's first three pictures
 * the review comes before anything is sent (`reviewFirst`). Send without the picture is always offered, and a picture that
 * did not go says so and keeps the words.
 *
 * Nothing leaves the org until its admins escalate it, and the sheet says where it goes in those words. A refusal the server
 * words (the hourly limit, a blank field) is shown as said; anything else keeps the words and says it did not send.
 */
export interface ReportSheetProps {
    open: boolean;
    onClose: () => void;
    /** The nine lines as collected when the sheet opened. */
    draft: EnvelopeDraft;
    screenLabel: (view: string) => string;
    orgName: string;
    onSent: (result: FilingResult) => void;
    /** Opens the feature ask in place of this sheet. */
    onAsk?: () => void;
    confirmDiscard?: () => Promise<boolean> | boolean;
    /** The filing call; the real one unless a caller stands in for it. */
    send?: (p: FilingPayload) => Promise<FilingResult>;
    /** The picture, when the sheet drew one. */
    frame?: ReportFrame | null;
    /** The review is not skippable (a member's first three pictures). */
    reviewFirst?: boolean;
    /** Sends the picture; resolves to its key. */
    uploadPicture?: (blob: Blob) => Promise<string>;
    /** A report went with its picture. */
    onPictureSent?: () => void;
    /** The id of the one record on a relation screen, sent only with the picture. */
    frameRecord?: string | null;
    /** The relation that record's page was drawn with (lib/support/drawnRelation.ts), sent only with frameRecord. */
    frameDrawn?: FrameDrawn | null;
}

export default function ReportSheet({ open, onClose, draft, screenLabel, orgName, onSent, onAsk, confirmDiscard, send = fileReport, frame = null, reviewFirst = true, uploadPicture = uploadFrame, onPictureSent, frameRecord = null, frameDrawn = null }: ReportSheetProps) {
    const [words, setWords] = useState('');
    const [blocking, setBlocking] = useState(false);
    const [struck, setStruck] = useState<ReadonlySet<SupportEnvelopeLine>>(() => new Set());
    const [missing, setMissing] = useState(false);
    const [sending, setSending] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const wordsRef = useRef<HTMLTextAreaElement>(null);
    const [step, setStep] = useState<'report' | 'review'>('report');
    const [reviewed, setReviewed] = useState(false);
    const [without, setWithout] = useState(false);
    // A picture still being drawn is not waited for: the report goes without it.
    const carries = frame !== null && !without && frame.status === 'ready';

    const toggle = (line: SupportEnvelopeLine) => setStruck((s) => {
        const next = new Set(s);
        if (next.has(line)) next.delete(line); else next.add(line);
        return next;
    });

    const submit = async (fromReview = false) => {
        if (sending) return;
        if (words.trim() === '') {
            setStep('report');
            setMissing(true);
            wordsRef.current?.focus();
            return;
        }
        const looked = reviewed || fromReview;
        if (fromReview) setReviewed(true);
        if (carries && reviewFirst && !looked) {
            setStep('review');
            return;
        }
        setSending(true);
        setFailed(null);
        let frameKey: string | undefined;
        let refusedWords: string | null = null;
        if (carries && frame) {
            try {
                frameKey = await uploadPicture(await frame.picture());
            } catch (e) {
                // A refusal sending again cannot mend (a full space, the hourly limit) sends the report without the picture and
                // says why; anything else keeps the words and offers to send without it.
                if (e instanceof FrameRefused) refusedWords = e.message;
            }
            if (frameKey === undefined && refusedWords === null) {
                setStep('report');
                setFailed("Couldn't send the picture. Send without it, or try again.");
                setSending(false);
                return;
            }
        }
        try {
            const result = await send({ words, blocking, creditOk: false, envelope: envelopeToSend(draft, struck), ...(frameKey ? { frameKey, ...(frameRecord ? { frameRecord, ...(frameDrawn ? { frameDrawn } : {}) } : {}) } : {}) });
            if (frameKey && result.frameWords === undefined) onPictureSent?.();
            onSent(refusedWords !== null && result.frameWords === undefined ? { ...result, frameWords: refusedWords } : result);
        } catch (e) {
            setFailed(filingRefusal(e));
        } finally {
            setSending(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            eyebrow={step === 'review' ? 'Report' : 'Alt+B'}
            title={step === 'review' ? "Check what's blurred" : 'Report a problem'}
            size={frame ? 'split' : 'standard'}
            dirty={words.trim() !== ''}
            confirmDiscard={confirmDiscard}
            initialFocusRef={wordsRef}
            onSubmit={() => { void submit(step === 'review'); }}
            data-report-sheet="bug"
            footer={step === 'review' ? (
                <>
                    <span className="mr-auto font-mono text-[10px] text-mute">Pictures are deleted 90 days after the report closes.</span>
                    <ActionButton variant="ghost" onClick={() => setStep('report')}>Back</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={sending} icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />}>Looks right, send it</ActionButton>
                </>
            ) : (
                <>
                    {onAsk && <ActionButton variant="link" size="sm" className="mr-auto" onClick={onAsk}>Ask for a feature instead</ActionButton>}
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={sending} icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />}>Send it</ActionButton>
                </>
            )}
        >
            {step === 'review' && frame && frame.size && frame.counts ? (
                <div className="flex flex-col gap-3">
                    <RedactionReview
                        url={frame.url}
                        size={frame.size}
                        counts={frame.counts}
                        regions={frame.regions}
                        revealable={frame.revealable}
                        reveal={frame.reveal}
                        redrawing={frame.redrawing}
                        onReveal={frame.setReveal}
                        brush={frame.brush}
                        onStroke={frame.stroke}
                    />
                    {failed && <p role="alert" className="m-0 text-[12.5px] text-risk" data-report-failed="">{failed}</p>}
                </div>
            ) : (
            <div className={frame ? 'grid gap-5 lg:grid-cols-2' : 'contents'}>
                {frame && <FramePanel frame={frame} without={without} onReview={() => { setFailed(null); setStep('review'); }} onWithout={setWithout} />}
            <div className="flex flex-col gap-5">
                <Field label="What went wrong?" required hint="In your own words. One sentence is plenty." error={missing ? 'Say what went wrong.' : undefined}>
                    <TextArea
                        ref={wordsRef}
                        rows={3}
                        maxLength={SUPPORT_WORDS_MAX}
                        value={words}
                        onChange={(e) => { setWords(e.target.value); if (missing) setMissing(false); }}
                    />
                </Field>
                <Switch label="This is stopping me working" checked={blocking} onChange={setBlocking} />
                <EnvelopeLines draft={draft} struck={struck} onToggle={toggle} screenLabel={screenLabel} />
                <section aria-label="Where this goes" className="flex flex-col gap-2">
                    <span className="font-mono text-[9px] font-medium uppercase tracking-[0.16em] text-accent">Where this goes</span>
                    <p className="m-0 flex items-baseline gap-2 text-[12px] text-ink-2">
                        <i className="fa-solid fa-user-shield w-3.5 flex-none text-[11px] text-accent" aria-hidden="true" />
                        <span><span className="font-semibold text-ink">{`${orgName} admins`}</span><span className="text-mute"> · nobody else in the org sees it</span></span>
                    </p>
                </section>
                {failed && <p role="alert" className="m-0 text-[12.5px] text-risk" data-report-failed="">{failed}</p>}
            </div>
            </div>
            )}
        </Modal>
    );
}
