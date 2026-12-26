import React, { useMemo } from 'react';
import { NotificationProvider, useNotification, useToasts, useConfirmState } from './NotificationContext';
import { NavigationProvider, useNavigation } from './NavigationContext';
import { ModalRegistryProvider, useModalRegistry } from './ModalRegistryContext';
import { useNavActions } from './useNavActions';
import { useModalActions } from './useModalActions';
import { useShellFlags } from './useShellFlags';
import { useSoundVolume } from './soundVolume';
import type { ConfirmOptions } from './NotificationContext';

export type { ConfirmOptions };

export const UIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <NotificationProvider>
        <NavigationProvider>
            <ModalRegistryProvider>{children}</ModalRegistryProvider>
        </NavigationProvider>
    </NotificationProvider>
);

/**
 * The whole UI surface as one value: the notification movers, the navigation, the shell's flags and the modal registry. It
 * changes with any of them, so the shell never reads it: a toast, the question and the sound volume are not in it at all
 * (`useToasts`, `useConfirmState`, `useSoundVolume`), and the shell reads the narrow hooks below.
 */
export const useUI = () => {
    const notif = useNotification();
    const nav = useNavigation();
    const flags = useShellFlags();
    const modal = useModalRegistry();
    return useMemo(() => ({ ...notif, ...nav, ...flags, ...modal }), [notif, nav, flags, modal]);
};

/** Every mover of the UI (notifications, navigation, the modal registry), one value for the tree's life. */
export const useUIActions = () => {
    const notif = useNotification();
    const nav = useNavActions();
    const modal = useModalActions();
    return useMemo(() => ({ ...notif, ...nav, ...modal }), [notif, nav, modal]);
};

// The shell's narrow readers, from here so it reads its whole UI surface through this one module: where the viewer is (the
// navigation, which changes with the place alone), which dialog is open (the modal registry), the shell's flags, the toast
// stack, the question and the sound volume.
export { useNavigation as useUIPlace, useModalRegistry as useModalState, useShellFlags, useToasts, useConfirmState, useSoundVolume };
