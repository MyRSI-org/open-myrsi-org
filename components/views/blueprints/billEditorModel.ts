// The bill of materials editor (Logistics 1j), the pure parts: the bill as a draft, a catalogue result added as a line,
// the draft checked by the same rule the writer runs (lib/blueprintMaterials.ts normaliseBill), and which catalogues the
// viewer may search. No React, no I/O: tests/blueprintMaterialsUi.test.tsx drives them through the dialog.

import { BILL_LINES_MAX, BILL_WORDS, normaliseBill, type BillLineView, type MaterialLineInput } from '../../../lib/blueprintMaterials';
import { moduleOn } from '../../../lib/modules';

/** One line being edited: a catalogue item or a platform commodity, its name as the catalogue gives it, the typed quantity. */
export interface DraftLine {
    key: string;
    qmCatalogId: number | null;
    platformCommodityId: number | null;
    name: string;
    unit: 'SCU' | null;
    quantity: string;
}

/** A catalogue row the search found: an armoury item (the org's or the platform's) or a platform commodity. */
export interface CatalogueHit { kind: 'item' | 'commodity'; id: number; name: string }

const keyOf = (l: { qmCatalogId: number | null; platformCommodityId: number | null }): string =>
    (l.qmCatalogId != null ? `item:${l.qmCatalogId}` : `commodity:${l.platformCommodityId}`);

/** The stored bill as the editor's draft, in its order. */
export function draftOf(lines: readonly BillLineView[]): DraftLine[] {
    return lines.map((l) => ({
        key: keyOf(l), qmCatalogId: l.qmCatalogId, platformCommodityId: l.platformCommodityId, name: l.name, unit: l.unit, quantity: String(l.quantity),
    }));
}

/** A hit added as a line (quantity 1); a material already on the bill, or a full bill, leaves the draft as it is. */
export function withHit(draft: readonly DraftLine[], hit: CatalogueHit): DraftLine[] {
    const line: DraftLine = hit.kind === 'item'
        ? { key: `item:${hit.id}`, qmCatalogId: hit.id, platformCommodityId: null, name: hit.name, unit: null, quantity: '1' }
        : { key: `commodity:${hit.id}`, qmCatalogId: null, platformCommodityId: hit.id, name: hit.name, unit: 'SCU', quantity: '1' };
    if (draft.length >= BILL_LINES_MAX || draft.some((d) => d.key === line.key)) return [...draft];
    return [...draft, line];
}

/** The draft as the writer takes it, checked by the writer's own rule first; the rule's words when it fails. */
export function billPayload(draft: readonly DraftLine[]): { ok: true; lines: MaterialLineInput[] } | { ok: false; words: string } {
    const lines: MaterialLineInput[] = draft.map((d) => {
        const t = d.quantity.replace(/[\s,]/g, '');
        return { qmCatalogId: d.qmCatalogId, platformCommodityId: d.platformCommodityId, quantity: /^\d{1,7}$/.test(t) ? Number(t) : Number.NaN };
    });
    const checked = normaliseBill(lines);
    if (!checked.ok) return { ok: false, words: checked.words };
    return { ok: true, lines: checked.lines.map((l) => ({ qmCatalogId: l.qmCatalogId, platformCommodityId: l.platformCommodityId, quantity: l.quantity })) };
}

/** A quantity the writer would refuse, said under its line. */
export const quantityProblem = (raw: string): string | null => (billPayload([{ key: 'q', qmCatalogId: 1, platformCommodityId: null, name: '', unit: null, quantity: raw }]).ok ? null : BILL_WORDS.QUANTITY);

/** The draft differs from the stored bill. */
export const draftChanged = (draft: readonly DraftLine[], stored: readonly DraftLine[]): boolean =>
    draft.length !== stored.length || draft.some((d, i) => d.key !== stored[i].key || d.quantity.trim() !== stored[i].quantity);

/**
 * The catalogues this viewer may search for a line, each on its own read's gate: the armoury's items
 * (`qm:search_catalog`, qm:view, Quartermaster on) and the platform's commodities (`warehouse:search_catalog`,
 * warehouse:view, Warehouse on). Neither: the bill is edited as it stands and a line cannot be added.
 */
export function searchableCatalogues(has: (perm: string) => boolean, features: Parameters<typeof moduleOn>[0]): { items: boolean; commodities: boolean } {
    return {
        items: has('qm:view') && moduleOn(features, 'quartermaster'),
        commodities: has('warehouse:view') && moduleOn(features, 'warehouse'),
    };
}

/** The search answers, landed: items from the armoury catalogue, commodities from the platform's; anything else is dropped. */
export function hitsOf(kind: CatalogueHit['kind'], raw: unknown): CatalogueHit[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((r: unknown) => {
        const o = r as { id?: unknown; name?: unknown; source?: unknown } | null;
        if (!o || typeof o.id !== 'number' || typeof o.name !== 'string') return [];
        // The warehouse search answers the org's own catalogue rows too; a bill line is a platform commodity only.
        if (kind === 'commodity' && o.source !== 'platform') return [];
        return [{ kind, id: o.id, name: o.name }];
    });
}
