import React, { useId, useState } from 'react';
import { ActionButton } from '../../shared/ui';
import { TextArea } from '../../shared/ui/surface/Field';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { ACCESS_ASK_WORDS, ASK_TEXT_MAX, type AskTarget } from '../../../lib/accessAsks';
import { requestInboxRefresh } from '../../../lib/inboxRefresh';
import { askAccess, askRefusal, isAskRefusal, withdrawAsk } from './accessAskClient';
import { HELD_WORDS, dayMonthWords, type HeldHolders, type HeldRowModel } from './heldRowModel';

/**
 * Who holds it and the member's ask, as one held row draws them (the tray's row, the followed link's card). The holders are
 * MemberChips, at most five, then "and others"; the ask opens in place (no pop-up): a required reason and Send. Every
 * target is 44 px. A refusal is the server's own words under the row.
 */

const TARGET = 'min-h-11';

export function HeldHoldersLine({ holders }: { holders: HeldHolders }) {
    if (holders.kind === 'loading') return <span aria-busy="true" className="inline-block h-[18px] w-24 rounded bg-well" data-held-holders="loading" />;
    if (holders.kind === 'unavailable') return <span className="text-[12px] leading-[1.35] text-mute" data-held-holders="unavailable">{HELD_WORDS.holdersUnavailable}</span>;
    if (holders.kind === 'nobody') return <span className="text-[12px] leading-[1.35] text-mute" data-held-holders="nobody">{HELD_WORDS.nobody}</span>;
    return (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-[1.35] text-mute" data-held-holders="named">
            <span>{HELD_WORDS.heldBy}</span>
            {holders.people.map((p) => <MemberChip key={p.id} person={p} density="inline" />)}
            {holders.more && <span>{HELD_WORDS.andOthers}</span>}
        </span>
    );
}

interface HeldAskProps {
    target: AskTarget;
    model: HeldRowModel;
    /** Read again after an act (the row moves on the server's answer, never a guess). */
    onMoved: () => void;
    timeZone?: string | null;
}

export default function HeldAsk({ target, model, onMoved, timeZone }: HeldAskProps) {
    const [asking, setAsking] = useState(false);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const reasonId = useId();
    const day = (iso: string) => dayMonthWords(iso, timeZone);
    const { ask } = model;

    const send = async () => {
        if (busy) return;
        const text = reason.trim();
        if (text === '') { setError(ACCESS_ASK_WORDS.reasonMissing); return; }
        setBusy(true);
        setError(null);
        try {
            await askAccess(target.key, text);
            requestInboxRefresh();
            setAsking(false);
            setReason('');
            onMoved();
        } catch (e) {
            setError(askRefusal(e));
            if (isAskRefusal(e)) onMoved();
        } finally {
            setBusy(false);
        }
    };
    const withdraw = async (id: string) => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            await withdrawAsk(id);
            requestInboxRefresh();
            onMoved();
        } catch (e) {
            setError(askRefusal(e));
            if (isAskRefusal(e)) onMoved();
        } finally {
            setBusy(false);
        }
    };

    let state: React.ReactNode = null;
    if (ask.kind === 'unavailable') state = <span className="text-[12px] leading-[1.35] text-mute">{HELD_WORDS.asksUnavailable}</span>;
    else if (ask.kind === 'open') {
        state = (
            <>
                <span className="text-[12px] leading-[1.35] text-ink-2">{`Asked ${day(ask.at)}. ${HELD_WORDS.askedTold}`}</span>
                <ActionButton variant="ghost" size="sm" className={TARGET} loading={busy} onClick={() => { void withdraw(ask.id); }}>{HELD_WORDS.withdraw}</ActionButton>
            </>
        );
    } else if (ask.kind === 'declined') {
        state = (
            <>
                {/* The decline's words are the asker's and the giver's alone, so a report's picture leaves them out. */}
                <span className="min-w-0 text-[12px] leading-[1.35] text-ink-2" data-capture="secret">{ask.words ? `Declined ${day(ask.at)}: ${ask.words}` : `Declined ${day(ask.at)}.`}</span>
                {ask.againAt !== null && <span className="text-[12px] leading-[1.35] text-mute">{`You can ask again on ${day(ask.againAt)}.`}</span>}
            </>
        );
    } else if (ask.kind === 'cooling') state = <span className="text-[12px] leading-[1.35] text-mute">{`You can ask again on ${day(ask.againAt)}.`}</span>;

    return (
        <div className="flex min-w-0 flex-col gap-2" data-held-ask={ask.kind}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                <HeldHoldersLine holders={model.holders} />
                {state}
                {model.mayAsk && !asking && (
                    <ActionButton variant="ghost" size="sm" className={TARGET} onClick={() => { setAsking(true); setError(null); }}>
                        {ask.kind === 'declined' ? HELD_WORDS.askAgain : HELD_WORDS.ask}
                    </ActionButton>
                )}
            </div>
            {model.mayAsk && asking && (
                <div className="flex w-full max-w-[520px] flex-col gap-2" data-held-form="" data-capture="secret">
                    {/* The reason being typed goes to whoever can give it, never into a report's picture. */}
                    <label htmlFor={reasonId} className="text-[12px] font-medium leading-[1.35] text-ink-2">{HELD_WORDS.reasonLabel}</label>
                    <TextArea
                        id={reasonId}
                        rows={2}
                        required
                        maxLength={ASK_TEXT_MAX}
                        value={reason}
                        aria-invalid={error !== null && reason.trim() === '' ? true : undefined}
                        onChange={(e) => setReason(e.target.value)}
                    />
                    <span className="flex flex-wrap gap-2">
                        <ActionButton size="sm" className={TARGET} loading={busy} onClick={() => { void send(); }}>{HELD_WORDS.send}</ActionButton>
                        <ActionButton variant="ghost" size="sm" className={TARGET} onClick={() => { setAsking(false); setError(null); }}>{HELD_WORDS.cancel}</ActionButton>
                    </span>
                </div>
            )}
            {error && <p role="alert" className="m-0 text-[12px] leading-[1.35] text-risk">{error}</p>}
        </div>
    );
}
