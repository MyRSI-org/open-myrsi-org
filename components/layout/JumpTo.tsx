import React, { useEffect } from 'react';
import { useJumpTo } from '../../hooks/useJumpTo';
import { JumpToDialogCode } from './jumpToCode';

/**
 * "Jump to…", the shell's ⌘K (components/layout/JumpToDialog.tsx). The palette is code of its own (./jumpToCode.ts): this part, in
 * the shell, holds the shortcut and the `app:jump-to` event (`useJumpTo`) from the first paint, so a press is never lost. The open
 * is kept while the code is on its way and the palette draws the moment it lands (lib/preloadable.tsx, no Suspense); Esc before
 * then lets it go. Mount once, inside the authed tree: it renders nothing until ⌘K / Ctrl+K or the event opens it.
 */
export default function JumpTo({ onNavigate }: { onNavigate?: () => void } = {}) {
    const { isOpen, close } = useJumpTo();
    // Opened before its code is here: Esc lets the open go, as it would close the palette.
    useEffect(() => {
        if (!isOpen || JumpToDialogCode.isLoaded()) return undefined;
        const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape' && !JumpToDialogCode.isLoaded()) close(); };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, close]);
    return isOpen ? <JumpToDialogCode onClose={close} onNavigate={onNavigate} /> : null;
}
