import { useCallback } from 'react';
import { useNotification } from '../../contexts/NotificationContext';

/**
 * A form dialog's `confirmDiscard`: the confirm() question, asked when Esc, the backdrop or the X would
 * drop what was typed (`dirty`). Cancel and a send close without it.
 */
export function useDiscardQuestion(): () => Promise<boolean> {
    const { confirm } = useNotification();
    return useCallback(() => confirm({ title: 'Discard your changes?', message: 'What you wrote is not kept.', confirmText: 'Discard' }), [confirm]);
}
