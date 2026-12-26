import React from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useTabModule } from '../../../hooks/useTabModule';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { TabModuleHeader } from '../../shared/nav/TabModuleNav';
import PageBody from '../../shared/ui/surface/PageBody';
import OperationsCentre from '../operations/centre/OperationsCentre';
import EventsTab from './EventsTab';
import PatchDayCard from './PatchDayCard';
import type { OpsTab } from '../../../lib/addressable';

/**
 * v16 Events EB: Operations' two tabs, the board and Events (`?view=operations&tab=events`, lib/moduleNav.ts OPERATIONS_NAV).
 * The board is OperationsCentre as it was; Events is its own page under the same header, and mounts (and reads) only while it
 * is the tab. New event is offered only to a holder of operations:create.
 */
export default function OperationsModule({ tab: forced }: { tab?: OpsTab }) {
    const { opsTab } = useNavigation();
    const tab = forced ?? opsTab ?? 'board';
    return tab === 'events' ? <EventsScreen /> : <OperationsCentre />;
}

function EventsScreen() {
    const { hasPermission } = useAuth();
    const { openOperations, setActiveView } = useNavActions();
    const { sections, here } = useTabModule('operations', 'events', 'board');
    return (
        <div className="h-full flex flex-col min-h-0 bg-ground" data-testid="operations-events">
            <TabModuleHeader
                module="operations"
                sections={sections}
                here={here}
                onTab={(k) => openOperations(k === 'events' ? 'events' : null)}
                actions={hasPermission('operations:create') ? (
                    <ActionButton size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setActiveView('event-new')} data-testid="event-new">
                        New event
                    </ActionButton>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <PageBody className="flex flex-col gap-5 py-5">
                    <PatchDayCard />
                    <EventsTab />
                </PageBody>
            </div>
        </div>
    );
}
