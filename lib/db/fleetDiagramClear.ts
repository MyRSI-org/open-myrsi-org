/**
 * Reading 23: retiring a ship takes it off every diagram, each slot keeping its want (an honest empty slot of its size and role); a member's Private ship, withheld on every diagram, takes its slots
 * with it. Its own module, importing only the db core, so the register (fleetRegister.ts retireHull) does not drag the diagram writers' graph (operations, bookings, permission holders) into
 * everything that imports the register. Re-exported by fleetDiagrams.ts.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { claimOf } from '../fleet/claim.js';

/**
 * The hull off every slot of this org's diagrams, each keeping its want; a member's Private hull's slots are taken away
 * (its want is its own size and role, and it is withheld on a diagram for every reader). A failed read or write throws,
 * so the retire fails closed. Each diagram touched is told by id (`fleet_update { diagramId }`). Returns the diagrams touched.
 */
export async function clearHullFromDiagrams(organizationId: string, userShipId: number): Promise<number> {
    if (!organizationId) throw new Error('clearHullFromDiagrams: organizationId is required');
    const { data: hull, error: hullErr } = await supabase.from('user_ships').select('org_owned, claim_level')
        .eq('id', userShipId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: hullErr, message: 'Failed to take the ship off its diagrams' });
    const h = hull as { org_owned: boolean | null; claim_level: string | null } | null;
    const withheld = !!h && !h.org_owned && claimOf(h.claim_level) === 'private';
    const slots = supabase.from('fleet_diagram_nodes');
    const { data, error } = withheld
        ? await slots.delete().eq('organization_id', organizationId).eq('user_ship_id', userShipId).select('diagram_id')
        : await slots.update({ user_ship_id: null }).eq('organization_id', organizationId).eq('user_ship_id', userShipId).select('diagram_id');
    handleSupabaseError({ error, message: 'Failed to take the ship off its diagrams' });
    const diagrams = [...new Set(((data ?? []) as Array<{ diagram_id: string }>).map((r) => r.diagram_id))];
    for (const d of diagrams) void broadcastToOrg(organizationId, 'fleet_update', { diagramId: d });
    return diagrams.length;
}
