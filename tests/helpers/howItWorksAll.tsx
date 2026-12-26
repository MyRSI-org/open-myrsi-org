import React from 'react';
import HowItWorks from '../../components/help/HowItWorks';
import { HOW_IT_WORKS_NOTES } from '../../lib/help/howItWorksNotes';

/**
 * Every module's How it works note (the v15 field manual's cards, words as they stood, now drawn in the help panel under
 * each screen's answers), on one page, so the module tests that pinned those words keep pinning them. Each note keeps its
 * card's gate, so a module off still draws nothing.
 */
export default function HowItWorksNotes() {
    return <>{HOW_IT_WORKS_NOTES.map((n) => <HowItWorks key={n} note={n} />)}</>;
}
