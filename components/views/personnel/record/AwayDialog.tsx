import React, { useEffect, useState } from 'react';
import type { OwnAway } from '../../../../types';
import { useDataCore } from '../../../../contexts/DataCoreContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { profileRefusal } from '../../../../hooks/useProfileActions';
import { awayProblem, isoDay, utcDayOf } from '../../../../lib/memberProfile';
import { awayDayWords } from '../../../../lib/memberChip';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import Modal from '../../../shared/ui/surface/Modal';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * The member's own away spell, set, changed or ended from their record. Two days, UTC as 027 stores them, the last one
 * included; refused in words here and by the server (`awayProblem`, the one rule), never adjusted. Saving over an open
 * spell replaces it. The payload is the two days and nothing else: the dispatcher forces the member, so there is no one
 * else to name.
 *
 * In Watches mode it says, before Save, how many of the member's own held watches the days would open
 * (`personnel:away_watch_count`, the caller's own, from the same two days): on a new spell and on a change, "Couldn't
 * check your watches" when the count fails, nothing at zero or below Watches.
 */
export interface AwayDialogProps {
    /** The member's open spell (running or ahead), null for none. */
    current: OwnAway | null;
    onClose: () => void;
    /** A write the server accepted: the record reads again. */
    onChanged: () => void;
}

/** The watch count waits this long after the last change of a day, so a typed date is asked about once. */
const AWAY_WATCH_COUNT_DELAY_MS = 300;

/** The line before Save. */
const awayWatchWords = (n: number): string =>
    n === 1 ? 'Your watch in that time will be opened.' : `Your ${n.toLocaleString('en-GB')} watches in that time will be opened.`;

export default function AwayDialog({ current, onClose, onChanged }: AwayDialogProps) {
    const { rpcAction } = useDataCore();
    // Only an org that runs Watches has watches to open (below it the slots are hidden, so nothing is said).
    const watches = useMembers().dutyMode === 'watches';
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    // The dialog's clock, read once as it opens: the server judges the days again on its own UTC day.
    const [now] = useState(() => Date.now());
    const today = utcDayOf(now);
    const [startsOn, setStartsOn] = useState(current?.startsOn ?? today);
    const [endsOn, setEndsOn] = useState(current?.endsOn ?? '');
    const [busy, setBusy] = useState<'save' | 'end' | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    const running = current !== null && current.startsOn <= today;
    // A running spell keeps its first day (it is a fact by now): only the last day moves, and the stored start is
    // never refused for being behind today (the server judges the same, against the open spell).
    const problem = awayProblem(startsOn, endsOn, today, current?.startsOn ?? null);
    const unchanged = current !== null && current.startsOn === startsOn && current.endsOn === endsOn;
    // The rule's words only once both days are chosen: an empty last day is a field still to fill, not an error.
    const shownProblem = isoDay(endsOn) !== null ? problem : null;

    // The days a save would send, when they could be saved, are what the count is asked about (the server answers for
    // the caller alone). An answer is drawn only for the days it was asked about.
    const askDays = watches && problem === null && !unchanged && isoDay(endsOn) !== null ? `${startsOn}|${endsOn}` : null;
    const [counted, setCounted] = useState<{ days: string; count: number | null } | null>(null);
    useEffect(() => {
        if (askDays === null) return undefined;
        const [from, to] = askDays.split('|');
        let live = true;
        const timer = setTimeout(() => {
            rpcAction('personnel:away_watch_count', { startsOn: from, endsOn: to }).then(
                (r: { count?: unknown } | null | undefined) => {
                    const n = r?.count;
                    if (live) setCounted({ days: askDays, count: typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null });
                },
                () => { if (live) setCounted({ days: askDays, count: null }); },
            );
        }, AWAY_WATCH_COUNT_DELAY_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [askDays, rpcAction]);
    const watchCount = askDays !== null && counted !== null && counted.days === askDays ? counted.count : undefined;

    // Said in the dialog's refusal line, never under the Last day's rule words (End away is pressed whatever the days say):
    // a toast would sit under the backdrop, unread.
    const fail = (e: unknown) => { setRefusal(profileRefusal(e).message); };

    const save = async () => {
        if (problem !== null || unchanged || busy !== null) return;
        setBusy('save');
        setRefusal(null);
        try {
            await rpcAction('personnel:set_away', { startsOn, endsOn });
            addToast('Away saved', null, '', { variant: 'success' });
            onChanged();
            onClose();
        } catch (e) {
            fail(e);
        } finally {
            setBusy(null);
        }
    };

    const end = async () => {
        if (busy !== null) return;
        setBusy('end');
        setRefusal(null);
        try {
            await rpcAction('personnel:end_away', {});
            addToast(running ? 'Away ended' : 'Away removed', null, '', { variant: 'success' });
            onChanged();
            onClose();
        } catch (e) {
            fail(e);
        } finally {
            setBusy(null);
        }
    };

    const status = current === null
        ? null
        : running
            ? `You are away until ${awayDayWords(current.endsOn, now)}.`
            : `You are away from ${awayDayWords(current.startsOn, now)} until ${awayDayWords(current.endsOn, now)}.`;

    return (
        <Modal
            open
            onClose={onClose}
            title={current ? 'Away' : 'Set away'}
            dirty={startsOn !== (current?.startsOn ?? today) || endsOn !== (current?.endsOn ?? '')}
            confirmDiscard={discardQuestion}
            consequence="Members see your last day on your chip, your record and the roster. Never a reason."
            size="confirm"
            busy={busy !== null}
            refusal={refusal}
            onSubmit={() => { void save(); }}
            footer={(
                <>
                    {current && (
                        <ActionButton variant="ghost" onClick={() => { void end(); }} loading={busy === 'end'} className="mr-auto">
                            {running ? 'End away' : 'Remove'}
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy !== null}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy === 'save'} disabled={problem !== null || unchanged}>Save</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="away-dialog">
                {status && <p className="text-[13px] text-ink-2" data-testid="away-status">{status}</p>}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {running && current ? (
                        <Field label="First day" control={false}>
                            <p className="flex h-9 items-center text-[13px] text-ink" data-testid="away-first-day">{awayDayWords(current.startsOn, now)}</p>
                        </Field>
                    ) : (
                        <Field label="First day">
                            <TextInput type="date" value={startsOn} onChange={(e) => { setStartsOn(e.target.value); setRefusal(null); }} />
                        </Field>
                    )}
                    <Field label="Last day" error={shownProblem ?? undefined}>
                        <TextInput type="date" value={endsOn} min={startsOn || undefined} onChange={(e) => { setEndsOn(e.target.value); setRefusal(null); }} />
                    </Field>
                </div>
                {watchCount === null && (
                    <p className="text-[12.5px] text-warn" role="status" data-testid="away-watches">Couldn’t check your watches</p>
                )}
                {typeof watchCount === 'number' && watchCount > 0 && (
                    <p className="text-[12.5px] text-ink-2" role="status" data-testid="away-watches">{awayWatchWords(watchCount)}</p>
                )}
            </div>
        </Modal>
    );
}
