import { useCallback } from 'react';
import apiService from '../../../services/apiService';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';

/**
 * Open an operation named on a booking (Fleet's "Open op"): read it through the gated by-id read, then open its detail.
 * A read that answers nothing (gone, or outside what the viewer can see) says so; it never opens a half-loaded screen.
 */
export function useOpenOperation(): (operationId: string) => void {
    const { viewOperationDetails } = useNavActions();
    const { addToast } = useNotification();
    return useCallback((operationId: string) => {
        void (async () => {
            try {
                const row = await apiService.getOperation(operationId);
                if (row && typeof row === 'object' && (row as { id?: unknown }).id === operationId) {
                    viewOperationDetails(row as Parameters<typeof viewOperationDetails>[0]);
                    return;
                }
            } catch {
                // Said below.
            }
            addToast('That operation could not be opened', null, '', { variant: 'warning' });
        })();
    }, [viewOperationDetails, addToast]);
}
