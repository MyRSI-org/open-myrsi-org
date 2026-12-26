import React, { useState } from 'react';
import { ActionButton, Field, Modal, Select, refusalWords } from '../../../shared/ui';
import { expiryWords as endsWords } from '../shared/marketWords';
import { EXPIRY_CHOICES, expiresAtOf, expiryWords, type ExpiryChoice } from './listSomethingModel';

/**
 * A listing taken off sale, or put back on sale with when it ends, for its owner (`update_listing`) or the org
 * (`update_org_listing`); the caller's `send` names the writer. Putting it back asks when it ends: an expired listing takes a
 * fresh end date in the same write, or the clock expires it again; a listing whose end date is still ahead may keep it, judged
 * when the dialog opens (each caller mounts it on the press) and again after a refusal (the server refuses an end date already
 * past, LISTING_ENDED). A refusal (a moderator's close, the owner gone, a suspension, the stock level, the org not trading as
 * itself) is said here in the server's words while the dialog stays open.
 */

type EndsChoice = ExpiryChoice | 'keep';

/** The Ends choices for putting a listing back on sale, and the one picked first. */
function endsChoicesOf(expiresAt: string | null, now: number): { choices: EndsChoice[]; first: EndsChoice } {
    const ahead = expiresAt !== null && Date.parse(expiresAt) > now;
    if (ahead) return { choices: ['keep', ...EXPIRY_CHOICES], first: 'keep' };
    return { choices: [...EXPIRY_CHOICES], first: expiresAt === null ? 'never' : '14' };
}

/** What a put back on sale sends: on sale, and the end date picked (none sent to keep the one it has). */
function putBackPatch(choice: EndsChoice, now: number): { status: 'active'; expiresAt?: string | null } {
    return choice === 'keep' ? { status: 'active' } : { status: 'active', expiresAt: expiresAtOf(choice, now) };
}

export default function ListingSaleDialog({ mode, title, expiresAt, open, onClose, send, onDone }: {
    mode: 'off' | 'on';
    title: string;
    expiresAt: string | null;
    open: boolean;
    onClose: () => void;
    /** The write: `{ status: 'closed' }` to take it off, `putBackPatch` to put it back. */
    send: (patch: { status: 'active' | 'closed'; expiresAt?: string | null }) => Promise<unknown>;
    onDone: () => void;
}) {
    const [now, setNow] = useState(() => Date.now());
    const ends = endsChoicesOf(expiresAt, now);
    const [choice, setChoice] = useState<EndsChoice | null>(null);
    const picked = choice !== null && ends.choices.includes(choice) ? choice : ends.first;
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const close = () => { if (!busy) { setRefusal(null); setChoice(null); onClose(); } };
    const go = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await send(mode === 'off' ? { status: 'closed' } : putBackPatch(picked, Date.now()));
            setChoice(null);
            onDone();
        } catch (err) {
            setRefusal(refusalWords(err, "That didn't go through. Try again."));
            setNow(Date.now());
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={close}
            size="confirm"
            title={mode === 'off' ? 'Take this listing off sale?' : 'Put this listing back on sale?'}
            consequence={mode === 'off'
                ? `${title} comes off the Marketplace and takes no more offers. You can put it back on sale.`
                : `${title} goes back on the Marketplace and takes offers again.`}
            onSubmit={(e) => { void go(e); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={busy} onClick={close}>{mode === 'off' ? 'Keep it on sale' : 'Keep it off sale'}</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="listing-sale-confirm">
                        {mode === 'off' ? 'Take off sale' : 'Put back on sale'}
                    </ActionButton>
                </>
            )}
        >
            {mode === 'on' ? (
                <Field label="Ends">
                    <Select value={picked} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setChoice(ev.target.value as EndsChoice)} data-testid="listing-sale-ends">
                        {ends.choices.map((c) => (
                            <option key={c} value={c}>{c === 'keep' ? `As it is (${endsWords(expiresAt, now).toLowerCase()})` : expiryWords(c)}</option>
                        ))}
                    </Select>
                </Field>
            ) : <span />}
        </Modal>
    );
}
