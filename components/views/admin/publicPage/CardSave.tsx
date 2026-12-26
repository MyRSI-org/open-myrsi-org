import React from 'react';
import { ActionButton } from '../../../shared/ui';

export type CardSaveState = 'idle' | 'saving' | 'saved';

interface CardSaveProps {
    /** The card's own unsaved fields — never the page's. */
    unsaved: number;
    state: CardSaveState;
    onSave: () => void;
}

/**
 * A multi-field card's own footer. One card is one concern: the footer counts what THIS card holds
 * unsaved and saves exactly that — the server's config with the card's fields on top. Nothing here
 * knows about another card, and the switches take effect on their own.
 */
export default function CardSave({ unsaved, state, onSave }: CardSaveProps) {
    // "Saved" lasts only while nothing new is pending: an edit made in those two seconds
    // brings Save back at once, rather than holding the card behind a word about the last save.
    const shown: CardSaveState = state === 'saved' && unsaved > 0 ? 'idle' : state;
    return (
        <>
            <span role="status" className="text-[12px] text-mute">
                {unsaved === 0 ? 'Nothing unsaved.' : `${unsaved} unsaved ${unsaved === 1 ? 'change' : 'changes'}.`}
            </span>
            <div className="flex-1 min-w-[10px]" />
            <ActionButton
                variant={shown === 'saved' ? 'ok' : 'primary'}
                size="sm"
                onClick={onSave}
                disabled={shown !== 'idle' || unsaved === 0}
                loading={shown === 'saving'}
                icon={shown === 'saved' ? <i className="fa-solid fa-check" aria-hidden="true" /> : undefined}
            >
                {shown === 'saving' ? 'Saving' : shown === 'saved' ? 'Saved' : 'Save'}
            </ActionButton>
        </>
    );
}
