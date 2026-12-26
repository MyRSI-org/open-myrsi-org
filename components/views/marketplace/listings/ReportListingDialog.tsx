import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, Select, TextArea, refusalWords } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { REPORT_REASONS } from '../shared/marketWords';
import { MARKETPLACE_WORDS } from '../../../../lib/marketplace';

/**
 * Report, `marketplace:report_listing`: why (the server's seven reasons) and what happened. Where it goes is the server's;
 * the reporter is never named there, and reads the outcome in the decider's words. The same dialog reports a contract the
 * viewer is a party to (`marketplace:report_contract`, the same reasons and words), its refusal said in the dialog; the
 * one-waiting-report rule is a listing's only.
 */
export type ReportTarget = { kind: 'listing'; id: string } | { kind: 'contract'; id: string };
const REPORT_DETAILS_MAX = 1000;
const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);
/** 056: the server's answer to a second waiting report by the same member, said in the dialog, which then offers no Report. */
const ALREADY = MARKETPLACE_WORDS.ALREADY_REPORTED.words;

export default function ReportListingDialog({ target, title, open, onClose }: { target: ReportTarget; title: string; open: boolean; onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [reason, setReason] = useState('');
    const [details, setDetails] = useState('');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [already, setAlready] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const reasonProblem = tried && reason === '' ? 'Choose why.' : null;

    const reset = () => { setReason(''); setDetails(''); setTried(false); setAlready(false); setRefusal(null); };
    const close = () => { if (!busy) { reset(); onClose(); } };
    const send = async (e?: React.FormEvent) => {
        e?.preventDefault();
        setTried(true);
        if (busy || already || reason === '') return;
        setBusy(true);
        setRefusal(null);
        try {
            const words = { reasonCategory: reason, details: details.trim() || null };
            if (target.kind === 'contract') await rpcAction('marketplace:report_contract', { contractId: target.id, ...words });
            else await rpcAction('marketplace:report_listing', { listingId: target.id, ...words });
            addToast('Reported', null, '', { variant: 'success' });
            reset();
            onClose();
        } catch (err) {
            if (target.kind === 'listing' && errWords(err) === ALREADY) setAlready(true);
            else setRefusal(refusalWords(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={close}
            size="standard"
            title={target.kind === 'contract' ? 'Report this contract' : 'Report this listing'}
            consequence={`${title}. A moderator reads it; you see what they decide.`}
            dirty={!already && (reason !== '' || details !== '')}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { void send(e); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>{already ? 'Close' : 'Cancel'}</ActionButton>
                    {!already && <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="report-send">Report</ActionButton>}
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="report-listing">
                {already && <p role="status" className="text-[13px] leading-snug text-ink" data-testid="report-already">{ALREADY}</p>}
                {!already && <>
                <Field label="Why" required error={reasonProblem}>
                    <Select value={reason} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setReason(ev.target.value)} data-testid="report-reason">
                        <option value="" disabled>Choose one</option>
                        {REPORT_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </Select>
                </Field>
                <Field label="What happened" aside={`${details.length} of ${REPORT_DETAILS_MAX.toLocaleString('en-GB')}`}>
                    <TextArea value={details} rows={4} maxLength={REPORT_DETAILS_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setDetails(ev.target.value)} data-capture="classified" />
                </Field>
                </>}
            </div>
        </Modal>
    );
}
