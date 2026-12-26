import React, { useCallback, useEffect, useRef, useState } from 'react';
import MemberPicker from '../../../shared/MemberPicker';
import { ActionButton, Field, Modal, Select } from '../../../shared/ui';

/** Nobody is assigned from this dialog: the picker's selection is unused. */
const NONE_ASSIGNED: Set<number> = new Set();

/**
 * The console's Bring on, a kit dialog holding the kit MemberPicker (search, Unit and Rank filters, virtualised rows). The
 * Capability sits at the top ("Just on" first) where the org names any, and applies to each press. The off-duty members are
 * listed as it opens (they are the dialog's job, never a blank behind a search), and the search reads the shown name and the
 * RSI handle only, as the app's other member searches do (a letter in a rank never answers). Every off-duty row carries its
 * own Bring on: one press is one `duty:bring_on` (a normal shift of the default length, the member told, one audit record
 * each), its refusal is said on that row in the server's words, and the dialog stays open so a dispatcher brings on as many
 * as the job needs; a member brought on moves to the on-duty list as the board lands. While duty could not be read the picker
 * says so with Try again and offers nobody. `excludeIds` holds who is never offered: the viewer, a Client by role id, a
 * departed member. Rendered only for a viewer who may use it (request:dispatch, off the Client ROLE ID, the mode on): hidden,
 * never greyed. The button shows while somebody may be brought on (`offer`) and while its dialog is open, so bringing on the
 * last member left never takes the dialog away mid-visit. A refusal that lands after its dialog has closed (Done, Esc, or
 * closed and opened again) has no row to be said on: `onRefusalAfterClose` says it on the page. A dialog closed with nobody
 * left takes the button, the focus's way back, with it: `onGone` gives the focus its place on the page.
 */
const BringOnControl: React.FC<{
    excludeIds: Set<number>;
    capabilities: readonly string[];
    /** Somebody is left to bring on: the button shows (it also stays while its dialog is open). */
    offer: boolean;
    /** Resolves null when the member is on, else the words to say on their row. */
    onBringOn: (userId: number, capability: string | null) => Promise<string | null>;
    /** A refusal whose row has gone (the dialog closed while the press ran), in the server's words. */
    onRefusalAfterClose: (userId: number, words: string) => void;
    /** The dialog closed with nobody left to bring on (the button went with it) and the focus fell to the page. */
    onGone?: () => void;
}> = ({ excludeIds, capabilities, offer, onBringOn, onRefusalAfterClose, onGone }) => {
    const [open, setOpen] = useState(false);
    const [capability, setCapability] = useState('');
    // The open visit's number (0 while closed): a press belongs to the visit it was made in.
    const visitsRef = useRef(0);
    const openVisitRef = useRef(0);
    useEffect(() => () => { openVisitRef.current = 0; }, []);
    const openDialog = useCallback(() => {
        visitsRef.current += 1;
        openVisitRef.current = visitsRef.current;
        setOpen(true);
    }, []);
    // "Just on" reads as null: no capability named.
    const bringOn = useCallback(async (userId: number) => {
        const visit = openVisitRef.current;
        const words = await onBringOn(userId, capability || null);
        if (words !== null && openVisitRef.current !== visit) onRefusalAfterClose(userId, words);
        return words;
    }, [onBringOn, onRefusalAfterClose, capability]);
    const close = useCallback(() => {
        openVisitRef.current = 0;
        setOpen(false);
        setCapability('');
    }, []);
    // After the close has committed (the dialog's own focus return has run): with the button gone too, the focus had nowhere
    // to go back to, so the parent places it. Only while it is on the page: a viewer who moved on keeps their place.
    const wasOpenRef = useRef(false);
    useEffect(() => {
        if (open) {
            wasOpenRef.current = true;
            return;
        }
        if (!wasOpenRef.current) return;
        wasOpenRef.current = false;
        const active = document.activeElement;
        if (!offer && (active === null || active === document.body)) onGone?.();
    }, [open, offer, onGone]);

    return (
        <>
            {(offer || open) && (
                <ActionButton
                    variant="ghost"
                    size="sm"
                    data-testid="bring-on"
                    // Icon only in a narrow column (Dispatch at 1024): the header keeps its title and count.
                    className="shrink-0 px-2! @min-[17rem]:px-3!"
                    aria-label="Bring on duty"
                    aria-haspopup="dialog"
                    onClick={openDialog}
                    icon={<i className="fa-solid fa-user-plus text-[11px]" aria-hidden="true" />}
                >
                    <span className="hidden @min-[17rem]:inline">Bring on</span>
                </ActionButton>
            )}
            {/* Mounted only while open: the picker's search and its "/" key belong to the dialog, and each visit starts clean. */}
            {open && (
                <Modal
                    open
                    onClose={close}
                    eyebrow="Dispatch"
                    title="Bring on duty"
                    consequence="Each member you bring on is on for 3 hours and is told."
                    size="standard"
                    footer={<ActionButton onClick={close}>Done</ActionButton>}
                    data-testid="bring-on-dialog"
                >
                    <div className="flex flex-col gap-4">
                        {capabilities.length > 0 && (
                            <Field label="Capability">
                                <Select value={capability} onChange={(e) => setCapability(e.target.value)}>
                                    <option value="">Just on</option>
                                    {capabilities.map((name) => <option key={name} value={name}>{name}</option>)}
                                </Select>
                            </Field>
                        )}
                        <div className="-mx-5 -mb-[18px] h-[min(52vh,460px)] border-t border-line-2">
                            <MemberPicker
                                assignedIds={NONE_ASSIGNED}
                                excludeIds={excludeIds}
                                offDutyMode="bring-on"
                                onBringOn={bringOn}
                                showOffDutyDefault
                                listOffDuty
                            />
                        </div>
                    </div>
                </Modal>
            )}
        </>
    );
};

export default BringOnControl;
