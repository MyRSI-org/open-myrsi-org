// =============================================================================
// What backs an org listing beyond the warehouse
// =============================================================================
// The armoury. A kit line (quartermaster_inventory) is sold only by the org, so this is reached only from ./orgListings.ts,
// behind marketplace:sell_as_org there. Here, in this order, before anything is written.
//   1. the line is in the CALLER's org (another org's line, or none, is a cross-org SecurityDenial: the permission is never
//      consulted for a key that is not ours to name);
//   2. the caller resolves qm:manage (the dispatcher's resolved set; the store's own gate, as warehouse:manage is the
//      warehouse's, 1e rule 04);
//   3. it is a sell listing (036 moves armoury stock only on a sale: a wanted listing never restocks the armoury), on a
//      line that is not archived;
//   4. Quartermaster is on, and the listing offers at most what the armoury can spare (../stockLevels.ts: on hand less
//      held less the item's level at its place).
// The sale's movement per stage, its hold and its reversal are 036's (marketplace_deliver_stage, v_qm_inventory_with_qty
// quantity_held, marketplace_reverse_stage); the money is ./money.ts's, as for any goods sale.

import { supabase, handleSupabaseError, isModuleOn } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { assertArmouryListableAboveLevel, assertArmouryOnForListing } from '../stockLevels.js';
import { raiseContractBuilds, takeBackContractBuilds, ensureContractBuilds, type ContractBuildInput } from '../blueprints.js';
import { marketplaceRefusal } from './sides.js';
import {
    LEAD_TIME_DAYS_MIN, LEAD_TIME_DAYS_MAX, BUILD_CAPACITY_MIN, BUILD_CAPACITY_MAX, BUYER_SUPPLIES_NOTE_MAX, BUILD_QUANTITY_MAX,
} from '../../marketplace.js';

/** Who links the line: the acting member, as the dispatcher forces and injects them. */
export interface SourceActor {
    organizationId: string;
    userId: number;
    permissions?: readonly string[] | null;
}

/** The refusals in words for an armoury link that is not a sale from a live line. */
export const ARMOURY_LINK_WORDS = {
    NOT_A_SALE: 'The armoury sells its kit. A listing that buys cannot name an armoury line.',
    ARCHIVED: 'That armoury line is archived. Restore it to sell from it.',
} as const;

/**
 * The armoury line behind a new link on an org listing. Throws, before anything is written: a cross-org SecurityDenial
 * for a line not in the caller's org, a SecurityDenial without qm:manage, words for a buy listing or an archived line,
 * and ../stockLevels.ts's refusals (Quartermaster off, below level).
 */
export async function assertArmouryLinkable(actor: SourceActor, inventoryId: number, listingType: string, quantity: number | null): Promise<void> {
    const organizationId = actor?.organizationId;
    if (!organizationId) throw new Error('assertArmouryLinkable: organizationId is required');
    const { data, error } = await supabase.from('quartermaster_inventory')
        .select('id, is_archived')
        .eq('id', inventoryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate the armoury line' });
    const line = data as { id: number; is_archived: boolean | null } | null;
    if (!line) {
        throw new SecurityDenial('That armoury line does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, inventoryId },
        });
    }
    if (!permissionSatisfied(actor.permissions ?? [], 'qm:manage')) {
        throw new SecurityDenial('Selling from the armoury requires the qm:manage permission.', {
            auditEvent: 'authz.denied',
            fields: { organizationId, inventoryId, userId: actor.userId },
        });
    }
    if (listingType !== 'sell') throw new Error(ARMOURY_LINK_WORDS.NOT_A_SALE);
    if (line.is_archived === true) throw new Error(ARMOURY_LINK_WORDS.ARCHIVED);
    if (quantity != null) await assertArmouryListableAboveLevel(organizationId, inventoryId, quantity);
    else await assertArmouryOnForListing(organizationId);
}

// ── The workshop ─────────────────────────────────────────────────────────────
// A blueprint is sold to order: only by the org (036 marketplace_listings_org_only), behind blueprint:manage (the registry's
// own gate, as warehouse:manage and qm:manage are the stores'), the blueprint in the CALLER's org first, a sell item listing
// only, while Blueprints is on and the blueprint is offered for crafting, with its lead time and capacity stated (036
// marketplace_listings_build_terms: the terms only beside a blueprint). Accepting an offer on it raises one build per stage
// under the capacity (./blueprints.ts raiseContractBuilds) and holds no crate; a build's delivery delivers its stage
// (./blueprints.ts markBlueprintRequestDelivered, 036 writing no movement for it), and the money follows the stage through
// ./money.ts as for any goods sale.

/** The refusals in words for a blueprint link that is not a build the org can sell. */
export const WORKSHOP_LINK_WORDS = {
    NOT_A_SALE: 'A build is made to order and sold. A listing that buys cannot name a blueprint.',
    NOT_AN_ITEM: 'A build is an item listing.',
    NOT_OFFERED: 'That blueprint is not offered for crafting. Its owner offers it in Blueprints.',
    LEAD_TIME: `A build states its lead time: ${LEAD_TIME_DAYS_MIN} to ${LEAD_TIME_DAYS_MAX} days.`,
    CAPACITY: `A build states how many it can make at once: ${BUILD_CAPACITY_MIN} to ${BUILD_CAPACITY_MAX}.`,
    SUPPLIES_NOTE: `What the buyer supplies is at most ${BUYER_SUPPLIES_NOTE_MAX} characters.`,
    TERMS_NEED_A_BUILD: 'Lead time, capacity and what the buyer supplies belong to a build. Choose its blueprint.',
    TOO_MANY: `A build is listed at most ${BUILD_QUANTITY_MAX} at a time.`,
} as const;

/** A build's terms as the listing carries them. */
export interface BuildTerms {
    leadTimeDays: number;
    buildCapacity: number;
    buyerSuppliesNote: string | null;
}

/** What a payload may say of a build's terms. */
export interface BuildTermsInput {
    leadTimeDays?: unknown;
    buildCapacity?: unknown;
    buyerSuppliesNote?: unknown;
}

const wholeWithin = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

/** Does the payload name any of a build's terms (null included: a term is said even when cleared)? */
export const namesBuildTerms = (input: BuildTermsInput): boolean =>
    input.leadTimeDays !== undefined || input.buildCapacity !== undefined || input.buyerSuppliesNote !== undefined;

/**
 * A build's terms: what the payload says over what the listing has (`current`, on an edit), each checked; refused in words
 * when the lead time or the capacity is missing or out of its bounds, or the note is past its bound (never cut).
 */
export function buildTermsOf(input: BuildTermsInput, current: Partial<BuildTerms> | null): BuildTerms {
    const lead = input.leadTimeDays !== undefined ? input.leadTimeDays : current?.leadTimeDays;
    if (!wholeWithin(lead, LEAD_TIME_DAYS_MIN, LEAD_TIME_DAYS_MAX)) throw new Error(WORKSHOP_LINK_WORDS.LEAD_TIME);
    const capacity = input.buildCapacity !== undefined ? input.buildCapacity : current?.buildCapacity;
    if (!wholeWithin(capacity, BUILD_CAPACITY_MIN, BUILD_CAPACITY_MAX)) throw new Error(WORKSHOP_LINK_WORDS.CAPACITY);
    let note: string | null = current?.buyerSuppliesNote ?? null;
    if (input.buyerSuppliesNote !== undefined) {
        if (input.buyerSuppliesNote === null) note = null;
        else if (typeof input.buyerSuppliesNote !== 'string') throw new Error(WORKSHOP_LINK_WORDS.SUPPLIES_NOTE);
        else {
            const trimmed = input.buyerSuppliesNote.trim();
            if (trimmed.length > BUYER_SUPPLIES_NOTE_MAX) throw new Error(WORKSHOP_LINK_WORDS.SUPPLIES_NOTE);
            note = trimmed.length > 0 ? trimmed : null;
        }
    }
    return { leadTimeDays: lead, buildCapacity: capacity, buyerSuppliesNote: note };
}

interface WorkshopBlueprint {
    id: number;
    qm_catalog_id: number | null;
    item_name: string;
    offers_crafting: boolean | null;
}

async function blueprintInOrg(organizationId: string, blueprintId: number): Promise<WorkshopBlueprint | null> {
    const { data, error } = await supabase.from('blueprints')
        .select('id, qm_catalog_id, item_name, offers_crafting')
        .eq('id', blueprintId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate the blueprint' });
    return data as WorkshopBlueprint | null;
}

/** Blueprints on for the org (the module's own switch, as the dispatcher reads it); refused in words otherwise. */
async function assertBlueprintsOn(organizationId: string): Promise<void> {
    if (!(await isModuleOn(organizationId, 'blueprints'))) {
        throw new RenderableDenial('Blueprints is switched off, so the org can\'t sell a build.', {
            auditEvent: 'feature.disabled',
            clientCode: 'BLUEPRINTS_OFF',
            httpStatus: 409,
            fields: { organizationId },
        });
    }
}

/**
 * The blueprint behind a new link on an org listing. Throws, before anything is written: a cross-org SecurityDenial for a
 * blueprint not in the caller's org, a SecurityDenial without blueprint:manage, words for a listing that is not a sale of
 * an item or offers more than one build makes, Blueprints off, and a blueprint not offered for crafting.
 */
export async function assertBlueprintLinkable(actor: SourceActor, blueprintId: number, listingType: string, kind: string, quantity: number | null): Promise<void> {
    const organizationId = actor?.organizationId;
    if (!organizationId) throw new Error('assertBlueprintLinkable: organizationId is required');
    const blueprint = await blueprintInOrg(organizationId, blueprintId);
    if (!blueprint) {
        throw new SecurityDenial('That blueprint does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, blueprintId },
        });
    }
    if (!permissionSatisfied(actor.permissions ?? [], 'blueprint:manage')) {
        throw new SecurityDenial('Selling a build requires the blueprint:manage permission.', {
            auditEvent: 'authz.denied',
            fields: { organizationId, blueprintId, userId: actor.userId },
        });
    }
    if (listingType !== 'sell') throw new Error(WORKSHOP_LINK_WORDS.NOT_A_SALE);
    if (kind !== 'item') throw new Error(WORKSHOP_LINK_WORDS.NOT_AN_ITEM);
    if (quantity != null && quantity > BUILD_QUANTITY_MAX) throw new Error(WORKSHOP_LINK_WORDS.TOO_MANY);
    await assertBlueprintsOn(organizationId);
    if (blueprint.offers_crafting !== true) throw new Error(WORKSHOP_LINK_WORDS.NOT_OFFERED);
}

/** A build listing going back on sale: Blueprints on and its blueprint still offered, as when it was linked. */
export async function assertBuildListable(organizationId: string, blueprintId: number): Promise<void> {
    if (!organizationId) throw new Error('assertBuildListable: organizationId is required');
    await assertBlueprintsOn(organizationId);
    const blueprint = await blueprintInOrg(organizationId, blueprintId);
    if (blueprint?.offers_crafting !== true) throw new Error(WORKSHOP_LINK_WORDS.NOT_OFFERED);
}

/** What accept knows of a workshop listing's contract. */
export interface WorkshopAccept {
    contractId: string;
    listingId: string;
    blueprintId: number;
    capacity: number | null;
    requesterId: number;
    stages: ReadonlyArray<{ id: number; quantity: number | null }>;
}

/**
 * Accept on a workshop listing: in the listing's org, Blueprints on and the blueprint still offered for crafting, every
 * stage carrying part of the order, then one build per stage, at most the listing's capacity open at once (`AT_CAPACITY` in
 * words past it, nothing kept). Answers the builds this accept raised and what it raised them for: the accept takes them
 * back (`takeBackContractBuilds`) if it does not go through, and gives a stage left without one its build
 * (`ensureContractBuilds`) once it does. No crate is held.
 */
export async function raiseWorkshopBuilds(organizationId: string, accept: WorkshopAccept): Promise<{ raised: number[]; input: ContractBuildInput }> {
    if (!organizationId) throw new Error('raiseWorkshopBuilds: organizationId is required');
    const fields = { contractId: accept.contractId, listingId: accept.listingId };
    await assertBlueprintsOn(organizationId);
    const blueprint = await blueprintInOrg(organizationId, accept.blueprintId);
    if (blueprint?.offers_crafting !== true) throw marketplaceRefusal(organizationId, 'BUILD_NOT_OFFERED', fields);
    const stages: Array<{ id: number; quantity: number }> = [];
    for (const s of accept.stages) {
        if (s.quantity == null || s.quantity < 1) throw marketplaceRefusal(organizationId, 'BUILD_STAGE_NEEDS_LOAD', fields);
        stages.push({ id: s.id, quantity: s.quantity });
    }
    const input: ContractBuildInput = {
        contractId: accept.contractId,
        listingId: accept.listingId,
        capacity: accept.capacity ?? BUILD_CAPACITY_MIN,
        requesterId: accept.requesterId,
        item: { qmCatalogId: blueprint.qm_catalog_id, itemName: blueprint.item_name },
        stages,
    };
    const raised = await raiseContractBuilds(organizationId, input);
    if (!raised.ok) throw marketplaceRefusal(organizationId, 'AT_CAPACITY', fields);
    return { raised: raised.raised, input };
}

export { takeBackContractBuilds, ensureContractBuilds };
