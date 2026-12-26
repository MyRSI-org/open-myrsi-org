import React, { useState } from 'react';
import type { FleetHull } from '../../../../types';
import { RETIRE_SEVERAL_MAX } from '../../../../lib/fleet/condition';
import { ActionButton, CheckCards, ChoiceCard, Modal, TypedPhraseField, useTypedPhrase } from '../../../shared/ui';
import { hullTitle, modelLine } from '../fleetModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * Retire several: My hangar's select-and-retire of many hulls, the v15 bulk delete brought back as an archive. The member
 * picks the hulls the read lets them retire (its per-row `can.retire`; a hull without it is not offered, hidden, never
 * greyed), gives ONE reason, and types the number picked (the kit's TypedPhraseField, the space around it ignored). The
 * server takes each hull through retireHull's own rules (`fleet:retire_hulls`) and answers per hull; the dialog then says
 * what happened to each, in the server's words.
 */
export interface RetireSeveralResultRow { userShipId: number; retired: boolean; words: string | null }
export interface RetireSeveralAnswer { results: RetireSeveralResultRow[]; retired: number }

export function RetireSeveralDialog({ hulls, busy, onClose, send, refusal }: {
    /** The live hulls the read lets the viewer retire. */
    hulls: readonly FleetHull[];
    busy: boolean;
    onClose: () => void;
    /** Sends fleet:retire_hulls; null when it did not go through (`refusal` says why). */
    send: (payload: { userShipIds: number[]; reason: string; typedCount: string }) => Promise<RetireSeveralAnswer | null>;
    /** Why the send did not go through, in the server's words. */
    refusal?: string | null;
}) {
    const discardQuestion = useDiscardQuestion();
    const [picked, setPicked] = useState<string[]>([]);
    const [reason, setReason] = useState<string | null>(null);
    // The answer, with each offered hull's name as it stood when sent: the hangar's re-read after the send moves every hull it
    // retired out of `hulls`, so the names are kept from before it.
    const [answer, setAnswer] = useState<{ res: RetireSeveralAnswer; titles: ReadonlyMap<number, string> } | null>(null);
    // Only what is still offered counts: a picked hull the hangar's re-read takes out of `hulls` (retired or given away in
    // another tab) is neither counted nor sent.
    const offered = new Set(hulls.map((h) => String(h.id)));
    const live = picked.filter((id) => offered.has(id));
    const count = live.length;
    const phrase = useTypedPhrase(String(count), { match: 'trim' });
    const full = count >= RETIRE_SEVERAL_MAX;
    const toggle = (id: string) => setPicked((p) => {
        const kept = p.filter((x) => offered.has(x));
        return kept.includes(id) ? kept.filter((x) => x !== id) : kept.length >= RETIRE_SEVERAL_MAX ? kept : [...kept, id];
    });
    const ready = count > 0 && reason !== null && phrase.armed;

    if (answer) {
        const { res, titles } = answer;
        return (
            <Modal open onClose={onClose} title={res.retired === 1 ? '1 ship retired' : `${res.retired} ships retired`} size="standard"
                footer={<ActionButton type="button" variant="primary" onClick={onClose} data-testid="retire-several-done">Done</ActionButton>}>
                <ul className="flex flex-col gap-1.5" data-testid="retire-several-results">
                    {res.results.map((r) => {
                        const title = titles.get(r.userShipId);
                        return (
                            <li key={r.userShipId} data-result={r.retired ? 'retired' : 'refused'} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg border border-line bg-panel-2 px-3 py-2 text-[13px]">
                                <span className="font-semibold text-ink">{title ?? 'A ship'}</span>
                                <span className={r.retired ? 'text-ok' : 'text-risk'}>{r.retired ? 'Retired' : r.words ?? 'Not retired.'}</span>
                            </li>
                        );
                    })}
                </ul>
            </Modal>
        );
    }

    return (
        <Modal open onClose={onClose} refusal={refusal} title="Retire several" eyebrow="Irreversible" tone="danger" persistent size="wide" dirty={count > 0 || reason !== null} confirmDiscard={discardQuestion}
            consequence="Each leaves every count and keeps its history. Loans end, repairs are withdrawn and bookings are cancelled, their bookers told."
            onSubmit={() => {
                if (!ready || !reason) return;
                const titles = new Map(hulls.map((h) => [h.id, hullTitle(h)] as const));
                void phrase.act(async () => {
                    const res = await send({ userShipIds: live.map(Number), reason, typedCount: phrase.value });
                    if (res) setAnswer({ res, titles });
                });
            }}
            footer={(
                <>
                    <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="danger" loading={busy} disabled={!ready} data-testid="retire-several-save">
                        {count === 1 ? 'Retire 1 ship' : `Retire ${count} ships`}
                    </ActionButton>
                </>
            )}>
            <div className="flex flex-col gap-4">
                <CheckCards name="retire-several-hulls" legend="Which ships" legendStyle="label" density="row" value={live} onToggle={toggle}
                    options={hulls.map((h) => ({ value: String(h.id), title: hullTitle(h), sentence: modelLine(h.ship) }))} />
                {full && <p className="text-[12.5px] text-mute" data-testid="retire-several-full">{`At most ${RETIRE_SEVERAL_MAX} at a time.`}</p>}
                <ChoiceCard name="retire-several-reason" legend="Why" legendStyle="label" variant="chip" value={reason} onChange={setReason} required
                    options={[{ value: 'sold', title: 'Sold' }, { value: 'destroyed', title: 'Destroyed' }]} />
                {count > 0 && (
                    <TypedPhraseField state={phrase} label={`Type ${count} to confirm`} required inputTestId="retire-several-confirm" />
                )}
            </div>
        </Modal>
    );
}
