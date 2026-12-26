import { useSyncExternalStore } from 'react';

// The setup wizard's HOLD.
//
// DashboardApp mounts the SetupWizard while `setupState.startedAt && !completedAt`. FINISH SETUP
// (the features step) writes `completedAt` and then awaits `refreshMainState()` BEFORE it calls
// `onContinue` (Refresh-after-CRUD), so the very fact that should show the DONE step is the fact
// that would unmount the wizard one render early. The wizard therefore HOLDS itself: it raises this
// flag on mount and lowers it when the person leaves (GO TO THE DASHBOARD, one of the DONE step's
// links, FINISH LATER, or any unmount — a sign-out, for instance). DashboardApp's gate reads
// `setupPending || held`, and the permission half of the gate is NOT bypassed by the hold — a
// held wizard for a viewer who lost `admin:config:branding` mid-way still falls to the dashboard.
//
// In memory only (a module flag + subscribers, read through useSyncExternalStore): a reload on the
// DONE step lands on the dashboard, because setup IS complete; nothing about "I was looking at the
// done card" is worth a storage key.

let held = false;
const listeners = new Set<() => void>();

function notify(): void {
    for (const l of listeners) l();
}

/** True while a SetupWizard is mounted and has not been left. */
export function isSetupWizardHeld(): boolean {
    return held;
}

/** The wizard raises this on mount. Idempotent. */
export function holdSetupWizard(): void {
    if (held) return;
    held = true;
    notify();
}

/** The wizard lowers this when the person leaves it (or it unmounts). Idempotent. */
export function releaseSetupWizard(): void {
    if (!held) return;
    held = false;
    notify();
}

/** useSyncExternalStore's subscribe: returns the unsubscribe. */
export function subscribeSetupWizardHold(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const serverSnapshot = () => false;

/**
 * True while the SetupWizard holds itself mounted (see the header). DashboardApp's gate:
 *   `(setupPending || held) && hasPermission('admin:config:branding') → <SetupWizard />`
 */
export function useSetupWizardHeld(): boolean {
    return useSyncExternalStore(subscribeSetupWizardHold, isSetupWizardHeld, serverSnapshot);
}
