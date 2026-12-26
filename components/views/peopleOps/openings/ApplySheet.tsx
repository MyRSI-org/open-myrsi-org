import React, { useState } from 'react';
import { ActionButton, Field, Modal, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { wordsOf } from '../peopleOpsClient';
import { ADD_HANDLE_FIRST } from '../../onboarding/onboardingCopy';
import type { ApplyPolicyView } from './openingsModel';

/**
 * The one apply form (hr:apply), for a member's internal move (Openings) and a Client joining (their account card).
 * The shortfall is said before the click and refuses nothing: the first button is never disabled, it reads "Send it
 * anyway" when short. A sponsor is asked for by exact handle where the org's mode asks; every refusal comes back in
 * the server's words (the cooldown with its date, one open per opening, the sponsor's one answer for not found).
 */

const STATEMENT_MAX = 4000;
type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface ApplySheetProps {
    open: boolean;
    /** The opening applied to; null is the general path (a Client joining, where the model allows). */
    opening: { id: string; title: string } | null;
    /** The viewer against the bar (the server's count) and the parts they are short of, by name; null when nothing is checked. */
    shortfall: { met: number; of: number; short: readonly string[] } | null;
    policy: ApplyPolicyView | null;
    /** The applicant has no RSI handle: an application carries it, so they add it in Settings first (the line stands in the submit's place). */
    noHandle?: boolean;
    act: Act;
    onDone: () => void;
    onClose: () => void;
}

export function ApplySheet({ open, opening, shortfall, policy, noHandle = false, act, onDone, onClose }: ApplySheetProps) {
    const discardQuestion = useDiscardQuestion();
    const [statement, setStatement] = useState('');
    const [sponsor, setSponsor] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const reset = () => { setStatement(''); setSponsor(''); setRefusal(null); };
    const close = () => { reset(); onClose(); };
    const asks = policy !== null && policy.sponsorship !== 'not_required';
    const short = shortfall !== null && shortfall.met < shortfall.of;
    const submit = async () => {
        if (busy || noHandle) return;
        setBusy(true);
        setRefusal(null);
        try {
            await act('hr:apply', {
                vacancyId: opening?.id ?? null,
                statement: statement.trim() || undefined,
                ...(asks && sponsor.trim() ? { sponsorHandle: sponsor.trim() } : {}),
            });
            reset();
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "That application wasn't sent. Try again."));
        } finally {
            setBusy(false);
        }
    };
    const consequence = short && shortfall
        ? `You meet ${shortfall.met} of ${shortfall.of}. ${shortfall.short.join(', ')} ${shortfall.short.length === 1 ? 'is' : 'are'} flagged on your application, not hidden, and the recruiter sees the same.`
        : opening ? 'It goes to the recruiters, who see what you see here.' : 'A general application: say what you would rather do.';
    return (
        <Modal
            open={open} onClose={close} size="standard" title={opening ? `Apply: ${opening.title}` : 'Apply without an opening'}
            consequence={consequence}
            dirty={(statement !== '' || sponsor !== '') && !busy} confirmDiscard={discardQuestion} onSubmit={() => { void submit(); }} data-testid="apply-sheet"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={close}>Not now</ActionButton>
                    {noHandle
                        ? <p className="self-center text-xs text-mute" data-testid="add-handle-first">{ADD_HANDLE_FIRST}</p>
                        : <ActionButton variant="primary" type="submit" loading={busy} data-testid="apply-submit">{short ? 'Send it anyway' : 'Send application'}</ActionButton>}
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <Field label={opening ? 'Why you' : 'What you would like to do'} aside={`${statement.length.toLocaleString('en-GB')} / ${STATEMENT_MAX.toLocaleString('en-GB')}`}>
                    <TextArea rows={4} value={statement} maxLength={STATEMENT_MAX} onChange={(e) => setStatement(e.target.value)} data-testid="apply-statement" />
                </Field>
                {asks && (
                    <Field
                        label="Referred by"
                        required={policy?.sponsorship === 'required'}
                        hint={policy?.sponsorship === 'required' ? 'The member who sponsors you, by their exact RSI handle.' : 'Optional: the member who sent you, by their exact RSI handle.'}
                    >
                        <TextInput value={sponsor} maxLength={60} onChange={(e) => setSponsor(e.target.value)} data-testid="apply-sponsor" />
                    </Field>
                )}
                {refusal && (
                    <p role="alert" className="text-[12.5px] leading-[1.5] text-risk" data-testid="apply-refusal">{refusal}</p>
                )}
            </div>
        </Modal>
    );
}
