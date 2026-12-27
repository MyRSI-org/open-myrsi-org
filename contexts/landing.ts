// What an admin's save lands in a slice once the server has accepted it (contexts/MembersContext.tsx, ConfigContext.tsx).
//
// Every function here is pure, takes the accepted fields key by key and never spreads a payload into a slice: a console
// form sends more than a member's bundle may carry (a commendation's value, a certificate's reviewer), and the slice is
// what every reader on this tab draws. `main` follows each landing and corrects whatever the server cleaned.

import type {
    Certification, Commendation, OrganizationalUnit, Rank, Role, ServiceTypeConfig, SpecializationTag, User,
} from '../types';

/** The Structure area's writes, as its queue sends them (MembersContext `sendStructure`). */
export type StructureSend = (action: StructureAction, payload: Record<string, unknown>) => Promise<unknown>;
export type StructureAction =
    | 'admin:add_rank' | 'admin:update_rank' | 'admin:delete_rank' | 'admin:reorder_ranks'
    | 'admin:add_unit' | 'admin:update_unit' | 'admin:delete_unit' | 'admin:reorder_units'
    | 'admin:create_position' | 'admin:update_position' | 'admin:delete_position'
    | 'admin:bulk_assign_unit'
    | 'admin:update_clearance' | 'admin:add_marker' | 'admin:update_marker' | 'admin:delete_marker';

/** The id an add returned (`{ id }`), or null: nothing lands without one. */
export function newIdOf(answer: unknown): number | null {
    const id = answer && typeof answer === 'object' ? (answer as { id?: unknown }).id : undefined;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The fields actually sent: an absent one is left as the slice holds it, as the server leaves its column. */
export function sentOnly<T extends object>(fields: T): Partial<T> {
    return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The row with this id, its sent fields over it; every other row as it was. */
export function withPatch<T extends { id: number }>(list: T[], id: number, patch: object): T[] {
    return list.map((row) => (row.id === id ? { ...row, ...patch, id: row.id } : row));
}

export function withoutId<T extends { id: number }>(list: T[], id: number): T[] {
    return list.filter((row) => row.id !== id);
}

/** The bundle's order: the sort order where the list has one (ranks, units), then the name, then the id. */
function comesBefore(a: { id: number; name: string; sortOrder?: number }, b: { id: number; name: string; sortOrder?: number }): boolean {
    const order = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    if (order !== 0) return order < 0;
    const name = a.name.localeCompare(b.name);
    return name !== 0 ? name < 0 : a.id < b.id;
}

/** The bundle's order, after a place moved. */
export const inOrder = <T extends { id: number; name: string; sortOrder?: number }>(list: T[]): T[] =>
    [...list].sort((a, b) => (comesBefore(a, b) ? -1 : 1));

/** An accepted order: steps of ten for the ids it names, as the server writes them, and the list in its new order. */
export function reordered<T extends { id: number; name: string; sortOrder?: number }>(list: T[], ids: readonly number[]): T[] {
    const at = new Map(ids.map((id, i) => [id, (i + 1) * 10]));
    return inOrder(list.map((row) => (at.has(row.id) ? { ...row, sortOrder: at.get(row.id) } : row)));
}

/** A new row in its place. One already there (a `main` that landed it first) keeps the row the server sent. */
export function insertInOrder<T extends { id: number; name: string; sortOrder?: number }>(list: T[], row: T): T[] {
    if (list.some((r) => r.id === row.id)) return list;
    const at = list.findIndex((r) => comesBefore(row, r));
    return at === -1 ? [...list, row] : [...list.slice(0, at), row, ...list.slice(at)];
}

/**
 * The roster with this member's fresh row: replaced by id unless the held row is strictly newer, first in the list when it
 * was not there (DataContext's `lwwUpsert` rule; an award never moves `updatedAt`, so an equal one lands).
 */
export function landMember(list: User[], row: User): User[] {
    const at = list.findIndex((u) => u.id === row.id);
    if (at === -1) return [row, ...list];
    const stamp = (u: User): number => {
        const raw = (u as { updatedAt?: string | null }).updatedAt;
        return raw ? new Date(raw).getTime() : 0;
    };
    const held = stamp(list[at]);
    const fresh = stamp(row);
    if (held && fresh && held > fresh) return list;
    const next = list.slice();
    next[at] = row;
    return next;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const given = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** A column that holds nothing, as `main` carries it: null, whatever the client type calls it. */
const NOTHING = null as unknown as undefined;

/** A unit as its insert returned it (the row's own columns, lib/db/system.ts addUnit); `isRestricted` is the one field it leaves out. */
export function landedUnit(row: unknown, sent: { isRestricted?: unknown }): OrganizationalUnit | null {
    const id = newIdOf(row);
    if (id === null) return null;
    const r = row as Record<string, unknown>;
    // As `main` will bring it (lib/db/mappers.ts toUnit): a column that holds nothing is null, so the follow moves no slice.
    return {
        id,
        name: given(r.name) ?? 'Unknown',
        parentUnitId: (r.parent_unit_id ?? NOTHING) as number | undefined,
        sortOrder: typeof r.sort_order === 'number' ? r.sort_order : 0,
        leaderId: (r.leader_id ?? NOTHING) as number | undefined,
        logoUrl: given(r.logo_url) ?? NOTHING,
        bannerUrl: given(r.banner_url) ?? NOTHING,
        motto: given(r.motto) ?? NOTHING,
        description: given(r.description) ?? NOTHING,
        hasRadioChannel: r.has_radio_channel !== false,
        ...(given(r.linked_channel_id) ? { linkedChannelId: given(r.linked_channel_id) } : {}),
        ...(sent.isRestricted === true ? { isRestricted: true } : {}),
    };
}

/** The fields of a unit an update may have sent; nothing else of the payload reaches the slice. */
export function unitPatch(sent: Record<string, unknown>): Partial<OrganizationalUnit> {
    return sentOnly({
        name: sent.name, parentUnitId: sent.parentUnitId, sortOrder: sent.sortOrder, leaderId: sent.leaderId, logoUrl: sent.logoUrl,
        motto: sent.motto, description: sent.description, hasRadioChannel: sent.hasRadioChannel, linkedChannelId: sent.linkedChannelId,
        isRestricted: sent.isRestricted,
    }) as Partial<OrganizationalUnit>;
}

/** A rank with no place given goes below the lowest, as the server puts it (lib/db/structure.ts addRankChecked). */
export function landedRank(id: number, sent: { name?: unknown; iconUrl?: unknown; sortOrder?: unknown }, held: readonly Rank[]): Rank {
    const lowest = held.reduce((n, r) => Math.max(n, r.sortOrder ?? 0), 0);
    return {
        id,
        name: text(sent.name),
        iconUrl: given(sent.iconUrl) ?? '',
        sortOrder: typeof sent.sortOrder === 'number' ? sent.sortOrder : lowest + 10,
    };
}

/** A set the console makes is never a built-in one. */
export function landedRole(id: number, sent: { name?: unknown; description?: unknown }): Role {
    return { id, name: text(sent.name), description: given(sent.description), is_system: false };
}

interface SentCredential { name?: unknown; description?: unknown; icon?: unknown; imageUrl?: unknown }

/** The four fields a credential's row carries. An update leaves a field that was not sent; the image is always written. */
function credentialFields(id: number, sent: SentCredential, held?: SpecializationTag): SpecializationTag {
    return {
        id,
        name: sent.name === undefined && held ? held.name : text(sent.name),
        description: sent.description === undefined ? held?.description : given(sent.description),
        icon: sent.icon === undefined ? held?.icon : given(sent.icon),
        imageUrl: given(sent.imageUrl),
    };
}

export function landedSpecialization(id: number, sent: SentCredential, held?: SpecializationTag): SpecializationTag {
    return credentialFields(id, sent, held);
}

/** A certificate's refresh interval is the update's alone (the add takes none); null is none set. */
export function landedCertification(id: number, sent: SentCredential & { refreshMonths?: unknown }, held?: Certification): Certification {
    const months = !held ? null : sent.refreshMonths === undefined ? held.refreshMonths ?? null : sent.refreshMonths;
    return { ...credentialFields(id, sent, held), refreshMonths: typeof months === 'number' ? months : null };
}

/** Never the value or the ribbon: the catalogue a member reads carries neither. */
export function landedCommendation(id: number, sent: SentCredential, held?: Commendation): Commendation {
    return { ...credentialFields(id, sent, held), ...(typeof held?.catalogued === 'boolean' ? { catalogued: held.catalogued } : {}) };
}

/** A service type: an update leaves a field that was not sent, and writes the channel either way. */
export function landedServiceType(id: number, sent: Partial<ServiceTypeConfig>, held?: ServiceTypeConfig): ServiceTypeConfig {
    return {
        id,
        name: sent.name ?? held?.name ?? '',
        icon: sent.icon ?? held?.icon ?? '',
        color: sent.color ?? held?.color ?? '',
        description: sent.description === undefined ? held?.description : sent.description ?? undefined,
        isActive: sent.isActive ?? held?.isActive ?? true,
        discordChannelId: sent.discordChannelId || undefined,
    };
}
