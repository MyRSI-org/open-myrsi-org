import React from 'react';
import { ActionButton, Field, TextArea } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { TRANSFER_REASON_MAX } from '../../../../lib/peopleOps';
import { TRANSFER_COMMENTS_HINT, TRANSFER_DECLINE_HINT } from './needsYouModel';

/**
 * A unit lead's written answer to a transfer stage, in place: Needs you's transfer row and the case file's lead view draw the
 * same form. `endorse` is the losing stage's Comments (required; the lead of the unit they're joining and People Ops read
 * them, never the member), `decline` the Reason (required; People Ops reads it, the member and the other unit's lead are told
 * it was declined, not why). It sends only with words in it; Cancel, or Escape, closes it while nothing is being sent. The
 * words live with the caller, so a refusal leaves them in the box.
 */
export default function TransferAnswerForm({ which, value, onChange, busy, onSend, onCancel }: {
    which: 'endorse' | 'decline';
    value: string;
    onChange: (value: string) => void;
    /** This answer is being sent: it neither sends again nor closes. */
    busy: boolean;
    onSend: () => void;
    onCancel: () => void;
}) {
    const endorse = which === 'endorse';
    const said = value.trim() !== '';
    const closeOnEscape = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onCancel(); }
    };
    return (
        <form
            className={cx('mt-3 flex flex-col gap-2 rounded-lg border bg-well px-3 py-2.5', endorse ? 'border-accent-line' : 'border-risk/40')}
            data-transfer-endorse={endorse ? '' : undefined}
            data-transfer-decline={endorse ? undefined : ''}
            onSubmit={(e) => { e.preventDefault(); if (said && !busy) onSend(); }}
            onKeyDown={closeOnEscape}
        >
            <Field label={endorse ? 'Comments' : 'Reason'} required hint={endorse ? TRANSFER_COMMENTS_HINT : TRANSFER_DECLINE_HINT}>
                <TextArea rows={2} maxLength={TRANSFER_REASON_MAX} value={value} onChange={(e) => onChange(e.target.value)} autoFocus data-capture="classified" />
            </Field>
            <span className="flex gap-2">
                <ActionButton type="submit" size="sm" variant={endorse ? 'primary' : 'danger'} className="max-md:min-h-11" loading={busy} disabled={!said || busy}
                    data-transfer-act={endorse ? 'endorse-send' : 'decline-send'}>
                    {endorse ? 'Endorse transfer' : 'Decline'}
                </ActionButton>
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={onCancel}>Cancel</ActionButton>
            </span>
        </form>
    );
}
