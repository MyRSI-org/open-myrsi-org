import { preloadable } from '../../lib/preloadable';
import { onIntent, type IntentProps } from '../../lib/screenPreload';

/**
 * The Jump to palette's code (components/layout/JumpToDialog.tsx), its own. Started by the first ⌘K or "Jump to…" press
 * (the open is kept until it lands, components/layout/JumpTo.tsx) and earlier by the intent of a "Jump to…" control.
 */
export const JumpToDialogCode = preloadable(() => import('./JumpToDialog'), { reload: true });

/** The handlers a "Jump to…" control takes (a resting pointer, the focus, a press): they start the palette's code. */
export const jumpToIntent = (): IntentProps => onIntent(() => { void JumpToDialogCode.preload(); });

/** The palette's code, here: what a first ⌘K or an intent leaves behind (the screen suites start from it). */
export const preloadJumpToCode = (): Promise<void> => JumpToDialogCode.preload();
