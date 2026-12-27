import React from 'react';
import { ActionButton } from '../../../../shared/ui';

/**
 * A new row's buttons: make it and close, or make it and keep the form for the next one. Enter does what the form is being
 * used for: the first button until "Create and add another" has been used once, that one from then on.
 */
export default function AddAnother({ one, repeating, busy = false, onClose, onCreate, closeWord = 'Cancel' }: {
    /** "Create rank". */
    one: string;
    repeating: boolean;
    busy?: boolean;
    onClose: () => void;
    onCreate: (another: boolean) => void;
    closeWord?: string;
}) {
    // The button that is not the form's submit acts on its own click, and stops there: it may become the submit as it acts.
    const own = (another: boolean) => (e: React.MouseEvent) => { e.preventDefault(); onCreate(another); };
    const more = (
        <ActionButton key="more" variant={repeating ? 'primary' : 'ghost'} type={repeating ? 'submit' : 'button'} disabled={busy} onClick={repeating ? undefined : own(true)} className="max-md:min-h-11">
            Create and add another
        </ActionButton>
    );
    const last = (
        <ActionButton key="one" variant={repeating ? 'ghost' : 'primary'} type={repeating ? 'button' : 'submit'} disabled={busy} onClick={repeating ? own(false) : undefined} className="max-md:min-h-11">
            {one}
        </ActionButton>
    );
    return (
        <>
            <ActionButton variant="ghost" onClick={onClose} className="max-md:min-h-11">{repeating ? 'Done' : closeWord}</ActionButton>
            {repeating ? <>{last}{more}</> : <>{more}{last}</>}
        </>
    );
}
