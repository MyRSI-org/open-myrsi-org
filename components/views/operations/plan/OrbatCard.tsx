import React from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import type { DiagramView } from '../../../../lib/fleet/diagrams';
import type { HydratedOperation } from '../../../../types';
import { ActionButton } from '../../../shared/ui';
import DiagramCanvas from '../../fleet/diagrams/DiagramCanvas';
import { landDiagram } from '../../fleet/diagrams/diagramModel';
import { fleetQuery, useFleetRead } from '../../fleet/useFleetRead';
import { PlanSectionCard } from './planParts';

/**
 * The diagram attached to this operation, drawn read-only as its Formation (the kit DiagramGrid's `@container` gives it
 * the card's cell). The read (`fleet_op_orbat`) answers only where the reader's projection admits the operation in FULL
 * and the reader holds fleet:view (Fleet on, never a Client); nothing attached and an operation not read in full are the
 * same 404, so the card is simply not there (hidden, never greyed, and never asked for by a viewer who could not hold it).
 * Open in Fleet is the Diagrams page's own gate (fleet:view), the diagram's record.
 */
const noop = (async () => null) as unknown as React.ComponentProps<typeof DiagramCanvas>['run'];

export function OrbatCard({ operation }: { operation: HydratedOperation }) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    // A viewer who could not hold the card never mounts its body (no read, no Fleet hook).
    const fleetReader = hasPermission('fleet:view') && !isClientTier(currentUser, orgMeta) && moduleOn(orgMeta?.features as Parameters<typeof moduleOn>[0], 'fleet');
    return fleetReader ? <OrbatCardBody operationId={operation.id} meId={currentUser?.id ?? null} hasPermission={hasPermission} /> : null;
}

function OrbatCardBody({ operationId, meId, hasPermission }: { operationId: string; meId: number | null; hasPermission: (perm: string) => boolean }) {
    const { openFleetDiagram } = useNavActions();
    const read = useFleetRead<DiagramView>(fleetQuery('fleet_op_orbat', { op: operationId }), landDiagram);
    if (read.state.status !== 'ok') return null;
    const view = read.state.data;
    const has = (perm: string) => hasPermission(perm);
    return (
        <PlanSectionCard id="orbat" title="ORBAT" data-testid="op-orbat"
            aside={has('fleet:view') ? (
                <ActionButton variant="ghost" size="sm" onClick={() => openFleetDiagram(view.id)} data-testid="op-orbat-open">Open in Fleet</ActionButton>
            ) : undefined}>
            <div className="mt-3 flex flex-col gap-2">
                <p className="m-0 text-[13px] font-semibold text-ink" data-capture="classified">{view.name}</p>
                <DiagramCanvas view={view} manage={false} has={has} meId={meId} run={noop} busy={null} onRetry={read.reload} />
            </div>
        </PlanSectionCard>
    );
}
