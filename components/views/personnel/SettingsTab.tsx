import React from 'react';
import { useSession } from '../../../contexts/SessionContext';
import { useData } from '../../../contexts/DataContext';
import { useModalActions } from '../../../contexts/useModalActions';
import { ActionButton } from '../../shared/ui';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import { isClientTier } from '../../../lib/clientTier';
import SettingsCard from './settings/SettingsCard';
import DetailsCard from './settings/DetailsCard';
import HandleCard from './settings/HandleCard';
import AlertsCard from './settings/AlertsCard';
import WhatReachesMeCard from './settings/WhatReachesMeCard';
import GroundCard from './settings/GroundCard';
import MotionCard from './settings/MotionCard';
import DiscordRolesCard from './settings/DiscordRolesCard';
import MyReports from '../account/MyReports';
import PageBody from '../../shared/ui/surface/PageBody';
import { DASHBOARD_LIGHT_LIVE } from '../../../lib/themeGround';

/**
 * Settings, the account re-cut. What was "My Account" was always settings: display name, time
 * preferences, alerts, the handle, sessions and leaving. It is seven cards now, each saving itself, and
 * a member's Things I've reported.
 *
 *   Your details display name, app timezone, date format (one Save, only the changed keys) RSI handle today's change
 *   flow; the verify step is the HandleChangeJourney Alerts this device On / Off, a test, emergency messages when the
 *   member receives them What reaches me per kind: the bell (always), push and Discord, saving on change; quiet hours;
 *   what the org
 *                    controls (its read is its own, made only while this tab is open) Theme Org default · Dark · Light (per
 *                    browser, lib/ground.ts); none while the dashboard's light ground is held (lib/themeGround.ts
 *                    DASHBOARD_LIGHT_LIVE) Motion Match my device · Reduce motion (per browser, lib/motion.ts) Sessions
 *                    sign out everywhere (`user:logout` stamps the watermark: every device) Delete the typed confirm
 *                    (DeleteAccountModal), words that match what `deleteSelf` does
 *
 * What left: the identity card (the record's header), reputation (a Client's object, shown on My
 * account), clearance / unit / position (the record), and the Discord role pull, which a member
 * runs from their record beside the rank it sets. A Client has no record, so their Settings keep
 * a Discord roles card (keyed on the Client ROLE ID, never the derived tier).
 *
 * A tab of the me surface; `standalone` draws its own page frame for the `profile` route, where
 * Clients reach it from My account. That route is a full-screen view, so the frame is the kit
 * ModuleHeader over its own scroll, with the 16 px phone gutter.
 */
export interface SettingsTabProps {
    standalone?: boolean;
}

function SettingsCards({ oneColumn }: { oneColumn: boolean }) {
    const { currentUser, logout } = useSession();
    const { orgMeta } = useData();
    const { openDeleteAccountModal } = useModalActions();
    if (!currentUser) return null;
    const isClient = isClientTier(currentUser, orgMeta);

    return (
        // The cards rise in turn as the tab opens (the record's entrance, .sf-stagger-2: each column's cards). The Settings page is
        // one column at the reading width; My record's tab keeps two from xl.
        <div data-settings-columns={oneColumn ? 1 : 2} className={`sf-stagger-2 grid grid-cols-1 ${oneColumn ? '' : 'xl:grid-cols-2 '}gap-[14px] items-start`}>
            <div className="flex flex-col gap-[14px] min-w-0">
                <DetailsCard />
                <HandleCard />
                {isClient && <DiscordRolesCard />}
                {/* A member's own reports. A Client reads theirs on My account (ClientAccountView), never twice. */}
                {!isClient && <MyReports isClient={false} />}
            </div>
            <div className="flex flex-col gap-[14px] min-w-0">
                <AlertsCard />
                <WhatReachesMeCard />
                {DASHBOARD_LIGHT_LIVE && <GroundCard />}
                <MotionCard />
                <SettingsCard title="Sessions" data-testid="settings-sessions">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                        <p className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-mute">
                            Ends every session on every device, this one included.
                        </p>
                        <ActionButton variant="ghost" size="sm" onClick={logout}>Sign out everywhere</ActionButton>
                    </div>
                </SettingsCard>
                <SettingsCard title="Delete your account" tone="danger" data-testid="settings-delete">
                    <ActionButton variant="danger" size="sm" onClick={openDeleteAccountModal}>Delete my account</ActionButton>
                </SettingsCard>
            </div>
        </div>
    );
}

const SettingsTab: React.FC<SettingsTabProps> = ({ standalone = false }) => {
    if (!standalone) {
        return (
            <div data-settings-tab="tab">
                <SettingsCards oneColumn={false} />
            </div>
        );
    }
    return (
        <div data-settings-tab="standalone" className="flex h-full flex-col overflow-hidden">
            <ModuleHeader icon="fa-gear" title="Settings" sections={[]} sectionsLabel="Settings" />
            <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
                <PageBody width="read" className="py-5 sm:py-6 lg:py-8">
                    <SettingsCards oneColumn />
                </PageBody>
            </div>
        </div>
    );
};

export default SettingsTab;
