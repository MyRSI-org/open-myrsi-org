import React, { useEffect, useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ALLEGATION_MAX, JUDGMENTS_PUBLISHED_WORDS } from '../../../../lib/justice';
import apiService from '../../../../services/apiService';
import { ActionButton, Banner, Field, Modal, TextArea } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { IN_GAME_WORDS, landReferResult } from './referModel';
import {
    disputeClosesAt, disputeLeftWords, landCourtForecast, mayAskToDispute, mayAskToDisputeEntry, mayAskToRefer, type CourtForecast, type CourtGate,
} from './courtSlotsModel';

/**
 *   - Refer to the court (`caseRailActions`): for a caseworker who may write an open conduct case at a stage the court
 *     takes it from. The rail asks `gov:preview_case { basis: 'hr' }` once and offers the verb ONLY on its forecast (a
 *     refusal in a hearing's words, CASE_OPEN or NO_BENCH, is said in place; any thrown refusal hides it). The dialog: the
 *     forecast, what the court hears (written for it: People Ops' file stays here), the attestation, `gov:refer_case`.
 *   - Dispute (`findingActions`, the subject's own view): their upheld finding, inside 14 days of `decided_at`, while
 *     Justice is on, on the same forecast (`basis: 'subject'`, the finding named by its People Ops case). Before the
 *     click the member is told that judgments are published. The court hears the finding as written on the record.
 *   - Dispute from the member's own record (the Conduct card's `conductActions` slot): the same dialog and rules, the
 *     entry named by its id, the window's end the server's (`disputeClosesAt`).
 * Every refusal comes back in the server's words with the dialog left open; the court's case then opens.
 */

type Rpc = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
const rpc: Rpc = async (action, payload) => (await apiService.rpc(action, payload))?.data;
const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);
const H2 = 'font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute';

/** The server's forecast for this referral, asked once per key; null while asking or when it refused by throwing (hidden). */
function useForecast(ask: boolean, basis: 'hr' | 'subject', hrCaseId: string | null, key: string, conductRecordId: number | null = null): CourtForecast | null {
    const [answer, setAnswer] = useState<{ key: string; forecast: CourtForecast | null } | null>(null);
    useEffect(() => {
        if (!ask) return undefined;
        let live = true;
        rpc('gov:preview_case', conductRecordId !== null ? { basis, conductRecordId } : { basis, hrCaseId })
            .then((raw) => { if (live) setAnswer({ key, forecast: landCourtForecast(raw) }); })
            .catch(() => { if (live) setAnswer({ key, forecast: null }); });
        return () => { live = false; };
    }, [ask, basis, hrCaseId, conductRecordId, key]);
    return ask && answer?.key === key ? answer.forecast : null;
}

// ── Refer to the court ────────────────────────────────────────────────────────

export interface ReferToCourtSlotProps {
    file: { id: string; kind: string; outcome: string | null; ladderStage: string | null };
    canWrite: boolean;
    can: (permission: string) => boolean;
    gate: CourtGate;
    /** The court's case opened (the caller opens it). */
    onOpened: (caseId: string) => void;
}

export function ReferToCourtSlot({ file, canWrite, can, gate, onOpened }: ReferToCourtSlotProps) {
    const ask = mayAskToRefer(file, canWrite, can, gate);
    const forecast = useForecast(ask, 'hr', file.id, `${file.id}:${file.ladderStage ?? ''}:${file.outcome ?? ''}`);
    const [open, setOpen] = useState(false);
    if (!forecast) return null;
    return (
        <section aria-labelledby="case-court" className="flex flex-col gap-2 rounded-xl border border-line bg-panel p-3" data-testid="case-refer-court">
            <h2 id="case-court" className={H2}>The court</h2>
            {forecast.status === 'refused'
                ? <p className="text-[12.5px] leading-[1.45] text-mute" data-testid="case-refer-refusal">{forecast.words}</p>
                : (
                    <>
                        <p className="text-[12.5px] leading-[1.45] text-mute" data-testid="case-refer-forecast">{forecast.words}</p>
                        <div>
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-scale-balanced text-[11px]" aria-hidden="true" />} onClick={() => setOpen(true)} data-testid="case-refer-verb">
                                Refer to the court
                            </ActionButton>
                        </div>
                    </>
                )}
            {open && forecast.status === 'forecast' && (
                <ReferDialog hrCaseId={file.id} forecast={forecast.words} onClose={() => setOpen(false)} onOpened={(id) => { setOpen(false); onOpened(id); }} />
            )}
        </section>
    );
}

function ReferDialog({ hrCaseId, forecast, onClose, onOpened }: { hrCaseId: string; forecast: string; onClose: () => void; onOpened: (caseId: string) => void }) {
    const { addToast, confirm } = useNotification();
    const [allegation, setAllegation] = useState('');
    const [inGame, setInGame] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const text = allegation.trim();
    const ready = text !== '' && text.length <= ALLEGATION_MAX && inGame && !busy;
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            const opened = landReferResult(await rpc('gov:refer_case', { basis: 'hr', hrCaseId, allegation: text, inGame: true }));
            if (!opened) throw new Error('The case may not have opened. Check Cases before referring it again.');
            addToast(`Case ${opened.ref} opened`, <i className="fa-solid fa-building-columns" />, '', { variant: 'success', description: 'The bench is drawn and the member is told.' });
            onOpened(opened.caseId);
        } catch (err) {
            setRefusal(messageOf(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title="Refer to the court"
            consequence="The bench is drawn when you refer it, and the case waits with the court until its judgment."
            dirty={text !== ''}
            confirmDiscard={() => confirm({ title: 'Discard this referral?', message: 'What you wrote is not kept.', confirmText: 'Discard' })}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={!ready} data-testid="refer-court-submit">{busy ? 'Referring' : 'Refer to the court'}</ActionButton>
                </>
            )}
            data-testid="refer-court-dialog"
        >
            <div className="flex flex-col gap-4">
                <p className="flex items-center gap-2 text-[13px] text-ink-2" data-testid="refer-court-forecast">
                    <i className="fa-solid fa-shuffle text-[11px] text-faint" aria-hidden="true" />
                    {forecast}
                </p>
                <Field label="What the court hears" required hint={`Written for the court, in up to ${ALLEGATION_MAX} characters. The bench and the member read it as written; this file stays with People Ops.`}>
                    <TextArea value={allegation} onChange={(e) => setAllegation(e.target.value)} rows={5} maxLength={ALLEGATION_MAX} className="font-serif text-[15px] leading-[1.6]" data-capture="classified" data-testid="refer-court-allegation" />
                </Field>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel-2 px-4 py-3 max-md:min-h-11">
                    <input type="checkbox" checked={inGame} onChange={(e) => setInGame(e.target.checked)} className="mt-1 accent-accent" data-testid="refer-court-in-game" />
                    <span className="text-[13px] font-semibold text-ink">{IN_GAME_WORDS}</span>
                </label>
                {refusal && <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-circle-exclamation" />} title="Not referred" data-testid="refer-court-refusal">{refusal}</Banner>}
            </div>
        </Modal>
    );
}

// ── Dispute (the subject's) ───────────────────────────────────────────────────

export interface DisputeSlotProps {
    finding: { id: string; kind: string; outcome: string | null; decidedAt: string | null };
    nowMs: number;
    gate: CourtGate;
    onOpened: (caseId: string) => void;
}

export function DisputeSlot({ finding, nowMs, gate, onOpened }: DisputeSlotProps) {
    const ask = mayAskToDispute(finding, nowMs, gate);
    const forecast = useForecast(ask, 'subject', finding.id, `${finding.id}:${finding.outcome ?? ''}`);
    const [open, setOpen] = useState(false);
    const closes = disputeClosesAt(finding.decidedAt);
    const fmt = useFormatDate();
    if (!forecast || closes === null) return null;
    return (
        <section aria-labelledby="case-dispute" className="flex flex-col gap-2 rounded-xl border border-line bg-panel p-4" data-testid="case-dispute">
            <h2 id="case-dispute" className={H2}>Dispute this finding</h2>
            {forecast.status === 'refused'
                ? <p className="text-[12.5px] leading-[1.45] text-mute" data-testid="case-dispute-refusal">{forecast.words}</p>
                : (
                    <>
                        <p className="text-[13px] leading-[1.5] text-ink-2">
                            {`The court can hear it, outside People Ops. You can dispute it until ${fmt.date(new Date(closes).toISOString())} · ${disputeLeftWords(closes, nowMs)}.`}
                        </p>
                        <div>
                            <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-scale-balanced text-[11px]" aria-hidden="true" />} onClick={() => setOpen(true)} data-testid="case-dispute-verb">
                                Dispute
                            </ActionButton>
                        </div>
                    </>
                )}
            {open && forecast.status === 'forecast' && (
                <DisputeDialog named={{ hrCaseId: finding.id }} forecast={forecast.words} onClose={() => setOpen(false)} onOpened={(id) => { setOpen(false); onOpened(id); }} />
            )}
        </section>
    );
}

// ── Dispute from the member's own record ─────────────────────────────

export interface RecordDisputeSlotProps {
    entry: { id: number; disputeClosesAt?: string; judgment?: unknown; disputed?: { state: string } };
    nowMs: number;
    gate: CourtGate;
    onOpened: (caseId: string) => void;
}

/** Under one of the member's own conduct entries: offered only on the server's forecast, as in the case file. */
export function RecordDisputeSlot({ entry, nowMs, gate, onOpened }: RecordDisputeSlotProps) {
    const ask = mayAskToDisputeEntry(entry, nowMs, gate);
    const forecast = useForecast(ask, 'subject', null, `${entry.id}:${entry.disputed?.state ?? ''}`, entry.id);
    const [open, setOpen] = useState(false);
    const fmt = useFormatDate();
    if (!forecast) return null;
    if (forecast.status === 'refused') {
        return <p className="text-[12px] leading-[1.45] text-mute" data-testid="record-dispute-refusal">{forecast.words}</p>;
    }
    const closes = forecast.closesAt;
    if (closes !== undefined && nowMs > closes) return null;
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="record-dispute">
            <span className="text-[12px] leading-[1.45] text-mute">
                {closes !== undefined
                    ? `The court can hear it, outside People Ops. You can dispute it until ${fmt.date(new Date(closes).toISOString())} · ${disputeLeftWords(closes, nowMs)}.`
                    : 'The court can hear it, outside People Ops.'}
            </span>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-scale-balanced text-[11px]" aria-hidden="true" />} onClick={() => setOpen(true)} data-testid="record-dispute-verb">
                Dispute
            </ActionButton>
            {open && (
                <DisputeDialog named={{ conductRecordId: entry.id }} forecast={forecast.words} onClose={() => setOpen(false)} onOpened={(id) => { setOpen(false); onOpened(id); }} />
            )}
        </div>
    );
}

/** The People Ops finding (the case file) or the conduct entry (the member's record) the Dispute names. */
type DisputeNamed = { hrCaseId: string } | { conductRecordId: number };

export function DisputeDialog({ named, forecast, onClose, onOpened }: { named: DisputeNamed; forecast: string; onClose: () => void; onOpened: (caseId: string) => void }) {
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const [inGame, setInGame] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const ready = inGame && !busy;
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            const opened = landReferResult(await rpc('gov:refer_case', { basis: 'subject', ...named, inGame: true }));
            if (!opened) throw new Error('The dispute may not have opened. Check your cases before disputing it again.');
            addToast(`Case ${opened.ref} opened`, <i className="fa-solid fa-building-columns" />, '', { variant: 'success', description: 'The bench is drawn. The court tells you when it needs you.' });
            onOpened(opened.caseId);
        } catch (err) {
            setRefusal(messageOf(err, "That didn't go through. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title="Dispute this finding"
            dirty={inGame}
            confirmDiscard={discardQuestion}
            consequence="The court hears the finding as it is written on your record, before a bench with no part in it."
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={!ready} data-testid="dispute-submit">{busy ? 'Disputing' : 'Dispute the finding'}</ActionButton>
                </>
            )}
            data-testid="dispute-dialog"
        >
            <div className="flex flex-col gap-4">
                <p className="flex items-center gap-2 text-[13px] text-ink-2" data-testid="dispute-forecast">
                    <i className="fa-solid fa-shuffle text-[11px] text-faint" aria-hidden="true" />
                    {forecast}
                </p>
                <Banner tone="warn" variant="boxed" data-testid="dispute-published" role={undefined}
                    title={JUDGMENTS_PUBLISHED_WORDS} />
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel-2 px-4 py-3 max-md:min-h-11">
                    <input type="checkbox" checked={inGame} onChange={(e) => setInGame(e.target.checked)} className="mt-1 accent-accent" data-testid="dispute-in-game" />
                    <span className="text-[13px] font-semibold text-ink">{IN_GAME_WORDS}</span>
                </label>
                {refusal && <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-circle-exclamation" />} title="Not disputed" data-testid="dispute-refusal">{refusal}</Banner>}
            </div>
        </Modal>
    );
}
