import React, { useMemo } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { ActionButton, MemberAvatar, ModuleHeader, MonoLabel, Panel } from '../../shared/ui';
import ReputationCard, { CardHeading } from './ReputationCard';
import MyReports from '../account/MyReports';
import MembershipCard from './MembershipCard';

/**
 * My account — the fourth client destination. Who the client is here, their reputation with
 * THIS org, what the account costs (nothing, in the substrate's words), their membership
 * application if they made one, and the door to the settings that already exist on the
 * profile page (handle verification, notifications, the time format) — those are not
 * rebuilt here.
 *
 * The membership card (MembershipCard: the application, or Apply to join) is the same card the home's rail carries.
 */

const ClientAccountView: React.FC = () => {
    const { currentUser } = useAuth();
    const { hydratedServiceRequests } = useData();
    const { setActiveView } = useNavActions();


    // The client's own rows: the reputation card's history is counted from them.
    const mine = useMemo(() => {
        const id = currentUser?.id;
        if (id == null) return [];
        return hydratedServiceRequests.filter((r) => r.clientId === id);
    }, [hydratedServiceRequests, currentUser?.id]);

    if (!currentUser) return null;

    return (
        <div className="space-y-5 pb-8">
            {/* The page's one h1 is its header (the top bar names no view). */}
            <div className="-mx-4 -mt-4 mb-5 md:-mx-6 md:-mt-6 lg:-mx-8 lg:-mt-8">
                <ModuleHeader icon="fa-user" title="My account" sections={[]} sectionsLabel="My account" />
            </div>
            <Panel as="section" padding="lg" aria-label="Who you are" data-testid="identity-row">
                <div className="flex items-center gap-4">
                    <MemberAvatar person={currentUser} size={56} className="border border-line" />
                    <div className="min-w-0 flex-1">
                        <h2 className="text-[18px] font-semibold leading-[1.25] text-ink truncate">{currentUser.name}</h2>
                        {currentUser.rsiHandle && <p className="font-mono text-[12px] text-accent truncate">@{currentUser.rsiHandle}</p>}
                        <MonoLabel as="p" size="xs" tone="dim" className="mt-1.5">Client</MonoLabel>
                    </div>
                </div>
            </Panel>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-[18px] items-start">
                <div className="xl:col-span-2 min-w-0 flex flex-col gap-[14px]">
                    <ReputationCard reputation={currentUser.reputation} rows={mine} />
                    {/* A Client's own reports, the same list a member reads in Settings. */}
                    <MyReports isClient />
                </div>

                <div className="min-w-0 flex flex-col gap-[14px]">
                    <MembershipCard />

                    <Panel as="section" padding="sm" aria-label="Settings" data-testid="settings-card">
                        <CardHeading icon="fa-sliders">SETTINGS</CardHeading>
                        <p className="mt-2.5 text-[12.5px] leading-[1.6] text-mute text-pretty">Handle verification, notifications and your time format.</p>
                        <ActionButton className="mt-3 w-full" variant="ghost" onClick={() => setActiveView('profile')} trailing={<i className="fa-solid fa-arrow-right text-[11px]" />}>
                            Settings
                        </ActionButton>
                    </Panel>
                </div>
            </div>
        </div>
    );
};

export default ClientAccountView;
