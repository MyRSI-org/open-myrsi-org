import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useDataField } from '../contexts/useDataField';
import { useGovernment } from '../contexts/GovernmentContext';
import { useMarketplaceLiveWork } from '../contexts/MarketplaceLiveWorkContext';
import { isClientTier } from '../lib/clientTier';
import type { ViewGateContext } from '../lib/navManifest';
import { governmentTabsOf } from '../lib/moduleNav';

/**
 * The shell's ⌘K. This hook owns when the palette is open.
 *
 *  - `⌘K` / `Ctrl+K` on the window, ignored while the viewer is typing (an input, a
 *    textarea, a select, or a contenteditable has focus) and while any dialog is already
 *    open — never a dialog from a dialog;
 *  - the `app:jump-to` window event, which the sidebar's "Jump to…" button dispatches
 *    (`window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT))`), under the same dialog rule.
 *
 * Listeners are registered once (mount-only) and only ever flip state, so nothing they
 * close over can go stale.
 */

/** The window event the sidebar's "Jump to…" button dispatches. */
export const JUMP_TO_EVENT = 'app:jump-to';

/** True when a keydown landed in something the viewer types into. */
export function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    // jsdom does not implement isContentEditable; the attribute walk is the fallback.
    return target.isContentEditable === true || target.closest('[contenteditable=""], [contenteditable="true"]') !== null;
}

/** ⌘K on a Mac, Ctrl+K elsewhere — exactly that chord, no Shift/Alt variants. */
export function isJumpToShortcut(e: KeyboardEvent): boolean {
    return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K');
}

/**
 * A kit Modal (native `<dialog open>`) or a legacy modal (`role="dialog"` + `aria-modal`) is showing. One under
 * `aria-hidden="true"` is not: a closed BottomSheet (the Wiki's page tree, the dock's phone sheet) stays mounted with
 * its role and only its wrapper hidden, and it must not hold Jump to shut on every screen that mounts one.
 */
export function isDialogOpen(): boolean {
    return Array.from(document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]'))
        .some((el) => el.closest('[aria-hidden="true"]') === null);
}

export function useJumpTo(): { isOpen: boolean; open: () => void; close: () => void } {
    const [isOpen, setIsOpen] = useState(false);
    const open = useCallback(() => setIsOpen(true), []);
    const close = useCallback(() => setIsOpen(false), []);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (!isJumpToShortcut(e)) return;
            if (isEditableTarget(e.target) || isDialogOpen()) return;
            // The browser's own Ctrl+K (address-bar search) must not fire alongside.
            e.preventDefault();
            setIsOpen(true);
        };
        const onJumpTo = () => {
            if (isDialogOpen()) return;
            setIsOpen(true);
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener(JUMP_TO_EVENT, onJumpTo);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener(JUMP_TO_EVENT, onJumpTo);
        };
    }, []);

    return { isOpen, open, close };
}

/**
 * The viewer as the navigation manifest's gates describe them — the same four facts
 * AddressableRecords hands `canOpenView`, so the palette lists exactly what the sidebar
 * shows and the deep-link gate opens.
 */
export function useViewGateContext(): ViewGateContext {
    const { currentUser, hasPermission } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const { governmentsFeatureConfig, governmentConfig, governmentJustice } = useGovernment();
    const isClient = isClientTier(currentUser, orgMeta);
    const features = orgMeta?.features as ViewGateContext['features'];
    const governmentsEnabled = governmentsFeatureConfig?.enabled === true;
    // The government's stored section set hides the sections it leaves out, in ⌘K as in the header. Read only when
    // the config carries it (the column arrives with the server slice); absent is all six.
    const tabs = governmentTabsOf((governmentConfig as { tabs?: unknown } | null | undefined)?.tabs);
    const tabsKey = tabs ? tabs.join(',') : '';
    // The Justice section's facts (the mode, whether the viewer is in a case still open) and Refer a case's mayRefer, each
    // only as the bundle said it (null: not known, so no section and no verb).
    const rawMode = (governmentConfig as { justiceMode?: unknown } | null | undefined)?.justiceMode;
    const mode: 'off' | 'tribunal' | 'court' | null = rawMode === 'off' || rawMode === 'tribunal' || rawMode === 'court' ? rawMode : null;
    const involvedOpen = typeof governmentJustice?.involvedOpen === 'boolean' ? governmentJustice.involvedOpen : null;
    const mayRefer = typeof governmentJustice?.mayRefer === 'boolean' ? governmentJustice.mayRefer : null;
    // The Marketplace's live work while it is off for the viewer, read only then (null: not known).
    const liveWork = useMarketplaceLiveWork();
    const liveContracts = liveWork?.liveContracts ?? null;
    const waitingReports = liveWork?.waitingReports ?? null;
    const myReports = liveWork?.myReports ?? null;
    const reading = liveWork?.reading === true;
    const failed = liveWork?.failed === true;
    return useMemo(
        () => {
            const justice = mode !== null || involvedOpen !== null || mayRefer !== null ? { justice: { mode, involvedOpen, mayRefer } } : {};
            const government = { ...(tabsKey ? { tabs: tabsKey.split(',') } : {}), ...justice };
            const marketplace = liveContracts !== null || waitingReports !== null || myReports !== null || reading || failed
                ? { marketplace: { liveContracts, waitingReports, myReports, ...(reading ? { reading } : {}), ...(failed ? { failed } : {}) } } : {};
            return { hasPermission, isClient, features, governmentsEnabled, ...(Object.keys(government).length > 0 ? { government } : {}), ...marketplace };
        },
        [hasPermission, isClient, features, governmentsEnabled, tabsKey, mode, involvedOpen, mayRefer, liveContracts, waitingReports, myReports, reading, failed],
    );
}
