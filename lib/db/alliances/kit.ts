// =============================================================================
// Kit on request
// =============================================================================
// An ally that GRANTS kit on request (an alliance_terms row of kind kit_on_request, in force, organization_id the grantor,
// partner_org_id the asker, naming its own stockrooms in alliance_term_stockrooms) lets the ASKING org's alliance:manage
// holders ask for its stock in those stockrooms. The ask is a withdrawal request in the GRANTOR's own Warehouse queue
// (warehouse_requests in the grantor's tenant: no member requester, requester_org_id the asker, requester_label its name,
// alliance_term_id the term), decided there by the grantor's warehouse:manage holders as any withdrawal is, so only the
// grantor's own stock ever moves, and only when the grantor decides. Nothing is written in the asker's tenant but the
// decision's notice (notices.ts tellKitDecided, from api/actions/warehouse.ts).
//   - readPartnerStock (alliance_partner_stock?org=, alliance:manage): the grantor's stock in the term's stockrooms only,
//     each line its item's name and the quantity on offer; nothing else of theirs.
//   - requestKit (alliance:request_kit { partnerOrgId, stockId, quantity, reason }, alliance:manage): only under that term
//     in force; the stock asserted in the GRANTOR's org (a SecurityDenial otherwise) and in one of the term's stockrooms
//     (NOT_IN_SCOPE) before anything is written; at most what the read shows; never a Client (by the system Client ROLE
//     ID, failing closed). The grantor's deciders are owed it from the one writer (lib/db/warehouseOwed.ts oweWithdrawal);
//     the ask's own row and the term are read again after its owed rows are written, so a drop, an end, the asking org
//     gone or a decision that landed first leaves nothing open.
//   - cancelKitRequest (alliance:cancel_kit_request { requestId }, alliance:manage): our own org's ask, still open,
//     withdrawn from the grantor's queue; its owed rows there close (`system:withdrawn`).
//   - readKitAsks (alliance_kit_asks?org=, alliance:manage): our own open asks on that partner's queue, gated on the term in
//     force and the withheld check (not on Warehouse being on there: the grantor switching it off closes no ask, and the
//     ask stays ours to withdraw), so the asker's Withdraw survives a reload.
// The term dropped or ended and the asking org gone close the open asks (warehouseOwed.ts closeOrgAsks).

import { supabase, handleSupabaseError } from '../common.js';
import { REQUESTER_LABEL_MAX } from '../../alliances.js';

/** The label the grantor's queue names us by: our directory name, else our org's name, else its address (at most 80). */
export async function labelOf(orgId: string): Promise<string> {
    const [{ data: face, error: faceErr }, { data: org, error: orgErr }] = await Promise.all([
        supabase.from('org_directory_profiles').select('display_name').eq('organization_id', orgId).maybeSingle(),
        supabase.from('organizations').select('name, slug').eq('id', orgId).maybeSingle(),
    ]);
    handleSupabaseError({ error: faceErr, message: 'Failed to read the org' });
    handleSupabaseError({ error: orgErr, message: 'Failed to read the org' });
    const name = String((face as { display_name?: string | null } | null)?.display_name ?? '').trim()
        || String((org as { name?: string | null } | null)?.name ?? '').trim()
        || String((org as { slug?: string | null } | null)?.slug ?? '').trim()
        || 'A partner org';
    return [...name].slice(0, REQUESTER_LABEL_MAX).join('');
}
