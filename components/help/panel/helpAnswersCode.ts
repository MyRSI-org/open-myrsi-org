import { preloadable } from '../../../lib/preloadable';

/** What Help here says, its code on its own (components/help/HelpPanel.tsx): started in an idle moment after the boot, drawn in the panel's frame. */
export const HelpAnswers = preloadable(() => import('./HelpAnswers'));
