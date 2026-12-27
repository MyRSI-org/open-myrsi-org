import React, { ReactNode } from 'react';
import { ActionButton } from '../../shared/ui';
import { useNavActions } from '../../../contexts/useNavActions';
import PageBody from '../../shared/ui/surface/PageBody';

/** The module's own glyph: the module header's tile and a record page's crumbs (each store has its own, STORE_ICON). */
export const LOGISTICS_ICON = 'fa-truck-ramp-box';

/**
 * A Logistics page's scrolling body under its header: the page owns its scroll (a full-screen view), one width, one
 * gutter. `tabs` (a store's page tabs, `StorePageTabs`) open the body, above the page's own content.
 */
export function LogisticsBody({ children, tabs }: { children: ReactNode; tabs?: ReactNode }) {
    return (
        <div className="flex-1 min-h-0 overflow-y-auto">
            <PageBody className="@container flex flex-col gap-5 py-5 md:py-6">
                {tabs}
                {children}
            </PageBody>
        </div>
    );
}

/** The page frame: the header, then the body; the viewport column the full-screen view hands over. */
export function LogisticsFrame({ children, testId }: { children: ReactNode; testId?: string }) {
    return <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid={testId}>{children}</div>;
}

/**
 * A Logistics page this viewer cannot open (its module off, a Client at a member page, a stale link): one line and the
 * way home, never a bare dead end and never a greyed bar.
 */
export function PageNotAvailable() {
    const { setActiveView } = useNavActions();
    return (
        <div className="h-full grid place-items-center bg-ground px-4 py-10" data-testid="page-not-available">
            <div className="lg-panel flex max-w-sm flex-col items-center gap-4 rounded-[13px] border border-line bg-panel px-8 py-8 text-center">
                <i aria-hidden="true" className="fa-solid fa-door-closed text-[22px] text-faint" />
                <h1 className="text-[15px] font-semibold text-ink">This page isn&apos;t available.</h1>
                <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-house" />} onClick={() => setActiveView('dashboard')}>Back to Dashboard</ActionButton>
            </div>
        </div>
    );
}

/**
 * A Logistics toolbar's controls stand one height: 34px from md up beside the pills and the small buttons, 44px touch
 * targets on a phone. `TOOL_FIELD` goes on a Select or TextInput, `TOOL_BUTTON` on an ActionButton.
 */
export const TOOL_FIELD = 'md:py-[6px] text-[12.5px]';
export const TOOL_BUTTON = 'max-md:min-h-11';
