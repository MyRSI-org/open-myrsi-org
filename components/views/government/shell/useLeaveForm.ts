import { useCallback } from 'react';

/**
 * Leaving a Government form page (shell/GovFormPage.tsx). Asks the discard question first while the form holds input
 * (`dirty`), and goes only on Discard; `to` is where a crumb goes (else `onClose`).
 */
export function useLeaveForm(dirty: boolean, confirmDiscard: () => Promise<boolean> | boolean, onClose: () => void) {
    return useCallback(async (to?: () => void) => {
        if (dirty && !(await confirmDiscard())) return;
        (to ?? onClose)();
    }, [dirty, confirmDiscard, onClose]);
}
