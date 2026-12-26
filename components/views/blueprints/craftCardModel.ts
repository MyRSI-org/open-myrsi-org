// The craft card's materials (Logistics 1j), the pure parts: the read checked before it is drawn, each line's words, which
// lines Request asks for, and when Claim the materials is offered. No React, no I/O: tests/craftCard.test.tsx drives them
// through the card. Every control mirrors a server gate (lib/db/blueprintMaterials.ts getCraftMaterials,
// lib/db/blueprints.ts requestCraftMaterials and claimCraftMaterials); hiding one here is never the security.

import type { BlueprintRequest, BlueprintRequestStatus } from '../../../types';
import { MATERIALS_CLAIM_MAX_UEC, type CraftMaterialLine, type CraftMaterials, type StoreRead } from '../../../lib/blueprintMaterials';

/** The statuses a craft carries its card on: while it sits on the crafter's bench (claimed, ready, delivered). */
const CARD_STATUSES: ReadonlySet<BlueprintRequestStatus> = new Set<BlueprintRequestStatus>(['claimed', 'ready', 'delivered']);

/** The card is the claiming crafter's (the read's own gate), on a craft still on their bench, never a Client's. */
export function craftCardShown(r: Pick<BlueprintRequest, 'crafterId' | 'status'>, meId: number | null, mayCraft: boolean): boolean {
    return mayCraft && meId !== null && r.crafterId === meId && CARD_STATUSES.has(r.status);
}

const STATES: ReadonlySet<string> = new Set(['ready', 'blocked', 'unknown', 'no_bill']);
const STORE_READS: ReadonlySet<string> = new Set(['read', 'off', 'unavailable', 'unused']);

/** blueprint:craft_materials' answer checked before it is drawn; anything else is a read that failed. */
export function landCraftMaterials(raw: unknown): CraftMaterials | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const stores = r.stores as Record<string, unknown> | undefined;
    const ok = typeof r.requestId === 'number' && typeof r.state === 'string' && STATES.has(r.state) && Array.isArray(r.lines)
        && !!stores && STORE_READS.has(String(stores.warehouse)) && STORE_READS.has(String(stores.armoury)) && typeof r.orgBuild === 'boolean'
        && typeof r.claimable === 'boolean';
    return ok ? raw as CraftMaterials : null;
}

/** The store a line is checked against: a commodity against the warehouse, an item against the armoury. */
export const storeOf = (l: Pick<CraftMaterialLine, 'platformCommodityId'>): 'warehouse' | 'armoury' => (l.platformCommodityId != null ? 'warehouse' : 'armoury');

const n = (v: number): string => v.toLocaleString('en-GB');

/** "40 SCU Titanium", "2× Power Cell": what the craft needs of a line, for every build. */
export const needWords = (l: Pick<CraftMaterialLine, 'need' | 'unit' | 'name'>): string => (l.unit ? `${n(l.need)} ${l.unit} ${l.name}` : `${n(l.need)}× ${l.name}`);

const STORE_OFF: Readonly<Record<'warehouse' | 'armoury', string>> = { warehouse: 'Warehouse is off', armoury: 'Quartermaster is off' };

/**
 * What the shelves say of a line, from where the viewer stands: the store's free figure only where the read gave it (the
 * viewer may see that store), else the verdict alone. A store that is off or could not be read is said, never a 0.
 */
export function lineFigure(l: CraftMaterialLine, stores: CraftMaterials['stores']): { words: string; tone: 'ok' | 'risk' | 'mute' } {
    if (l.state === 'asked') return { words: 'Asked for', tone: 'mute' };
    const store = storeOf(l);
    const read: StoreRead = stores[store];
    if (l.state === 'unknown') return { words: read === 'off' ? STORE_OFF[store] : 'Unavailable', tone: 'mute' };
    if (l.state === 'enough') return { words: l.free !== null ? `${n(l.free)} free` : 'Enough', tone: 'ok' };
    if (l.free === null) return { words: `${n(l.short)} short`, tone: 'risk' };
    return { words: l.free <= 0 ? 'None free' : `${n(l.free)} free · ${n(l.short)} short`, tone: 'risk' };
}

/** The store's request permission an ask through it needs (warehouse:request, qm:request), as its own ask has it. */
export const STORE_REQUEST_PERMISSION: Readonly<Record<'warehouse' | 'armoury', string>> = { warehouse: 'warehouse:request', armoury: 'qm:request' };

/**
 * The lines Request asks for: while the craft is claimed (the writer's only status), each line the shelves cover that the
 * craft has not wholly asked for, through a store that was read and whose request permission the viewer holds. A short
 * line is never asked for (the writer refuses it in the Blocked words); it is named in the Blocked line instead.
 */
export function askableLines(m: CraftMaterials, status: BlueprintRequestStatus, has: (perm: string) => boolean): CraftMaterialLine[] {
    if (status !== 'claimed') return [];
    return m.lines.filter((l) => l.state === 'enough' && m.stores[storeOf(l)] === 'read' && has(STORE_REQUEST_PERMISSION[storeOf(l)]));
}

/** A craft holds its bill while it is not finished (045's BILL_FROZEN counts open, claimed and ready; this card sits on the last two). */
const BILL_HELD_STATUSES: ReadonlySet<BlueprintRequestStatus> = new Set<BlueprintRequestStatus>(['claimed', 'ready']);

/**
 * Why this bill cannot change right now (decision 6b), from the figures the save refuses on: anything the craft has asked for and
 * not had back, while it is not finished. Null when nothing holds it.
 */
export function billFrozenLine(m: CraftMaterials, status: BlueprintRequestStatus): string | null {
    return BILL_HELD_STATUSES.has(status) && m.lines.some((l) => l.asked > 0) ? 'The bill is frozen while these materials are asked for.' : null;
}

/** "Request the Titanium" for one line (1j), "Request the materials" for several. */
export const requestLabel = (lines: readonly Pick<CraftMaterialLine, 'name'>[]): string => (lines.length === 1 ? `Request the ${lines[0].name}` : 'Request the materials');

/**
 * Claim the materials: only while the claim would be taken, as the read answers it from the claim's own checks: a build
 * the org sells, by its claiming crafter, not yet claimed, with Finances on. Never on orgBuild alone.
 */
export const claimOffered = (m: CraftMaterials): boolean => m.orgBuild && m.claimable;

/** The claim's amount as typed: whole aUEC, 1 to 100,000,000; null when it is not one. */
export function claimAmountOf(raw: string): number | null {
    const t = raw.replace(/[\s,]/g, '');
    if (!/^\d{1,9}$/.test(t)) return null;
    const v = Number(t);
    return v >= 1 && v <= MATERIALS_CLAIM_MAX_UEC ? v : null;
}
