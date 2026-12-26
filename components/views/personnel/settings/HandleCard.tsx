import React, { useEffect, useRef, useState } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { ActionButton, Banner, Field, MonoLabel, TextInput } from '../../../shared/ui';
import { clearHandleChangeDismissal } from '../../../../lib/handleChangeDismiss';
import SettingsCard from './SettingsCard';
import { serverSentence } from './settingsModel';
import { hasNoHandle } from '../../onboarding/onboardingCopy';

/**
 * "RSI handle" — the one identity the platform can prove (pass [#1m]). Today's change flow, kept:
 * a new handle is sent with `user:initiate_rsi_update`, the session refresh lands
 * `rsiHandlePending`, and DashboardApp's gate mounts the HandleChangeJourney (the verify step and
 * its Cancel change). A member who chose "Keep working as @old for now" finds the way back here:
 * the pending banner's Finish verifying clears that tab flag and the journey returns. Nothing is
 * written by it.
 *
 * A member with no handle reads "No handle yet" and adds one through the same flow: Add, "Your RSI
 * handle", and a pending banner that says verifying adds it.
 */
export default function HandleCard() {
    const { currentUser, initiateRsiHandleUpdate } = useSession();
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [sending, setSending] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const changeRef = useRef<HTMLElement>(null);
    // Focus returns to Change when the editor closes on Cancel (a one-shot, read after the render
    // that put the button back).
    const returnFocusRef = useRef(false);
    useEffect(() => {
        if (editing || !returnFocusRef.current) return;
        returnFocusRef.current = false;
        changeRef.current?.focus();
    }, [editing]);

    if (!currentUser) return null;

    const current = currentUser.rsiHandle || '';
    const hasHandle = !hasNoHandle(current);
    const pending = currentUser.rsiHandlePending;
    const next = draft.trim();
    const ready = next.length > 0 && next !== current && !sending;

    const open = () => {
        setDraft('');
        setRefusal(null);
        setEditing(true);
    };
    const cancel = () => {
        returnFocusRef.current = true;
        setEditing(false);
        setRefusal(null);
    };
    const submit = async () => {
        if (!ready) return;
        setSending(true);
        setRefusal(null);
        try {
            await initiateRsiHandleUpdate(next);
            // The refresh has landed `rsiHandlePending`, so DashboardApp's gate mounts the journey.
            // A "Keep working as @old for now" left over from an earlier change must not hide this one.
            clearHandleChangeDismissal();
            setEditing(false);
        } catch (e) {
            setRefusal(serverSentence(e, 'Your handle wasn’t changed. Try again.'));
        } finally {
            setSending(false);
        }
    };

    return (
        <SettingsCard title="RSI handle" data-testid="settings-handle">
            <div className="flex flex-col gap-4">
                {pending && (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        icon={<i className="fa-solid fa-id-card-clip text-[15px]" />}
                        title="Handle change pending"
                        action={(
                            <ActionButton
                                variant="link"
                                onClick={clearHandleChangeDismissal}
                                trailing={<i className="fa-solid fa-arrow-right text-[10px]" />}
                                data-testid="profile-finish-verifying"
                            >
                                Finish verifying
                            </ActionButton>
                        )}
                        data-testid="profile-handle-change-pending"
                    >
                        {hasHandle
                            ? <>@{current} stays until you verify @{pending}.</>
                            : <>Verify @{pending} to add it.</>}
                    </Banner>
                )}

                <div className="flex items-center justify-between gap-3 min-h-11">
                    <div className="min-w-0">
                        <MonoLabel as="div" size="xs" tone="faint">Current</MonoLabel>
                        {hasHandle
                            ? <p className="mt-1 font-mono text-[14px] text-ink truncate">@{current}</p>
                            : <p className="mt-1 text-[14px] text-mute" data-testid="settings-handle-none">No handle yet</p>}
                    </div>
                    {!editing && (
                        <ActionButton variant="ghost" size="sm" onClick={open} ref={changeRef}>
                            {hasHandle ? 'Change' : 'Add'}
                        </ActionButton>
                    )}
                </div>

                {editing && (
                    <form
                        className="flex flex-col gap-3 border-t border-line-2 pt-4"
                        onSubmit={(e) => { e.preventDefault(); void submit(); }}
                    >
                        <Field label={hasHandle ? 'New handle' : 'Your RSI handle'} error={refusal}>
                            <TextInput
                                value={draft}
                                onChange={(e) => { setDraft(e.target.value); setRefusal(null); }}
                                autoFocus
                                autoComplete="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                className="font-mono"
                                disabled={sending}
                            />
                        </Field>
                        <div className="flex flex-col gap-1 text-[12.5px] leading-[1.5] text-mute">
                            {hasHandle && <p>Until you verify, your current handle stays.</p>}
                            <p>Once verified, the new handle shows everywhere, past records included.</p>
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            <ActionButton variant="ghost" size="sm" onClick={cancel} disabled={sending}>Cancel</ActionButton>
                            <ActionButton variant="primary" size="sm" type="submit" disabled={!ready} loading={sending}>
                                Continue
                            </ActionButton>
                        </div>
                    </form>
                )}
            </div>
        </SettingsCard>
    );
}
