import type { OrganizationalUnit, StructureUnitRow } from '../../../../../types';

/**
 * The unit form's values and the patch a save sends (2b's "Edit details" / "New unit"). An edit sends only what
 * changed — admin:update_unit writes only the fields it is given, so nothing the form did not touch is overwritten
 * (the radio link, the logo) — and a radio net switched off takes its linked channel with it.
 */
export interface UnitFormValues {
    name: string;
    description: string;
    leaderId: number | null;
    isRestricted: boolean;
    hasRadioChannel: boolean;
    linkedChannelId: string;
    motto: string;
    logoUrl: string | null;
}

/** lib/db/system.ts UNIT_NAME_MAX / UNIT_DESCRIPTION_MAX / UNIT_MOTTO_MAX. */
export const UNIT_NAME_MAX = 80;
export const UNIT_DESCRIPTION_MAX = 2000;
export const UNIT_MOTTO_MAX = 120;

/** The form's start: the server's row for the fields Structure reads, the boot bundle's unit for the rest. */
export function unitFormValues(unit: OrganizationalUnit | null, row: StructureUnitRow | null): UnitFormValues {
    return {
        name: row?.name ?? unit?.name ?? '',
        description: row?.description ?? unit?.description ?? '',
        leaderId: row ? row.leaderId : unit?.leaderId ?? null,
        isRestricted: row ? row.isRestricted : !!unit?.isRestricted,
        hasRadioChannel: unit ? unit.hasRadioChannel !== false : true,
        linkedChannelId: unit?.linkedChannelId ?? '',
        motto: unit?.motto ?? '',
        logoUrl: unit?.logoUrl || null,
    };
}

/** What changed between two states of the form, as admin:update_unit's fields. */
export function unitPatch(before: UnitFormValues, after: UnitFormValues): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const name = after.name.trim();
    if (name !== before.name.trim()) out.name = name;
    if (after.description.trim() !== before.description.trim()) out.description = after.description.trim() || null;
    if (after.leaderId !== before.leaderId) out.leaderId = after.leaderId;
    if (after.isRestricted !== before.isRestricted) out.isRestricted = after.isRestricted;
    if (after.hasRadioChannel !== before.hasRadioChannel) out.hasRadioChannel = after.hasRadioChannel;
    const linked = after.hasRadioChannel ? after.linkedChannelId : '';
    if (linked !== (before.hasRadioChannel ? before.linkedChannelId : '')) out.linkedChannelId = linked || null;
    if (after.motto.trim() !== before.motto.trim()) out.motto = after.motto.trim() || null;
    if ((after.logoUrl ?? null) !== (before.logoUrl ?? null)) out.logoUrl = after.logoUrl;
    return out;
}

/** A new unit's fields, all of them. */
export function unitCreatePayload(v: UnitFormValues, parentId: number | null, sortOrder: number): Record<string, unknown> {
    return {
        name: v.name.trim(),
        parentUnitId: parentId,
        sortOrder,
        description: v.description.trim() || null,
        leaderId: v.leaderId,
        isRestricted: v.isRestricted,
        hasRadioChannel: v.hasRadioChannel,
        linkedChannelId: v.hasRadioChannel && v.linkedChannelId ? v.linkedChannelId : null,
        motto: v.motto.trim() || null,
        logoUrl: v.logoUrl,
    };
}
