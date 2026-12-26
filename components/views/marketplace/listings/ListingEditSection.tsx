import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useWarehouse } from '../../../../contexts/WarehouseContext';
import { moduleOn } from '../../../../lib/modules';
import { BUILD_CAPACITY_MAX, BUILD_CAPACITY_MIN, BUYER_SUPPLIES_NOTE_MAX, LEAD_TIME_DAYS_MAX, LEAD_TIME_DAYS_MIN } from '../../../../lib/marketplace';
import type { MarketplaceCategory, MarketplaceConsiderationInput, PlatformLocation, PriceType } from '../../../../types';
import type { ListingFormRow } from './listingModel';
import { DESCRIPTION_MAX, EXPIRY_CHOICES, LOCATION_MAX, TITLE_MAX, expiresAtOf, expiryWords, type ExpiryChoice } from './listSomethingModel';
import { expiryWords as endsWords } from '../shared/marketWords';
import CatalogueSearch from '../../logistics/places/CatalogueSearch';
import ConsiderationBuilder from '../ConsiderationBuilder';
import { type ConsiderationDraft, considerationsToDrafts, draftsToInput } from '../considerationDrafts';
import { ActionButton, Field, Select } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave, type FieldSend } from '../../../shared/ui/surface/useFieldSave';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * The owner's edit of their own member listing, in the listing's page: every field saves itself and sends its own column alone
 * through `marketplace:update_listing`, then the listing is read again. The title, the words and the place on a pause or on
 * leaving; the quantity and the price on Enter or leaving, once they parse; the category, the price type, the visibility and a
 * v15 stock link as picked; the part-trade goods on a pause. Each field says Saving, Saved, or Not saved in the server's words
 * with Try again; no toast. Kind and direction are fixed once posted (the server's update allow-list has neither): said, not
 * offered. Platform is offered only while the org takes part across orgs or the listing already has it; a stock link is never
 * made here (`LINK_NEEDS_ORG`), only kept or dropped. Ends renews it: no end date, or 7, 14 or 30 days from now, sent as it is
 * picked. The org's own listing is the same section on `update_org_listing`: the title, the words, the category, the catalogue
 * place, the quantity, the price and its type, Ends, the visibility (with what a narrower one does to open offers,
 * `REACH_HINT`) and a build's terms (its lead time, how many at once, what the buyer supplies); no stock link or part-trade,
 * which the org's listing form sets. A negotiable listing's price may be emptied (no guide price); any other price kind names
 * one.
 */

/** One column of the listing, as `marketplace:update_listing` takes it. */
export type ListingPatch =
    | { categoryId: number }
    | { title: string }
    | { description: string | null }
    | { location: string | null }
    | { quantity: number }
    | { priceUec: number | null }
    | { priceType: PriceType }
    | { warehouseStockId: number | null }
    | { considerations: MarketplaceConsiderationInput[] }
    | { expiresAt: string | null }
    | { placeId: number | null }
    | { leadTimeDays: number }
    | { buildCapacity: number }
    | { buyerSuppliesNote: string | null };

export const TITLE_TOO_SHORT = 'A title needs at least 3 characters.';

/**
 * A choice that saves as it is chosen, read the way AutoField reads a typed value: the pick shows at once and stays while its
 * save is out or refused (Not saved, Try again); a new read shows once nothing waits. A save whose read again failed keeps
 * the pick, never the read from before it: the server holds the pick.
 */
function usePick<T>(record: string, read: T, send: FieldSend<T>, clock?: () => number) {
    const save = useFieldSave<T>(send, { record, clock });
    const [shown, setShown] = useState<T>(read);
    const [seen, setSeen] = useState<{ record: string; read: T }>({ record, read });
    if (seen.record !== record) {
        setSeen({ record, read });
        setShown(read);
    } else if (!Object.is(seen.read, read)) {
        setSeen({ record, read });
        if (!save.held) setShown(read);
    }
    return {
        value: shown,
        pick: (v: T) => { setShown(v); save.commit(v); },
        save,
    };
}

export default function ListingEditSection({ row, categories, send, clock, endsHint = null }: {
    row: ListingFormRow;
    categories: MarketplaceCategory[];
    /** Said under Ends (an expired listing goes back on sale with a new end date; `listingModel.ts endsHintOf`). */
    endsHint?: string | null;
    /** One column's write, resolved once the listing has been read again. */
    send: (patch: ListingPatch) => Promise<unknown>;
    clock?: () => number;
}) {
    const { orgMeta } = useData();
    const { warehouseStock } = useWarehouse();
    const record = row.id;
    const isItem = row.kind === 'item';
    const barterEnabled = orgMeta?.features?.marketplace?.barter_enabled === true;

    const category = usePick<string>(record, row.categoryId == null ? '' : String(row.categoryId), (v) => send({ categoryId: Number(v) }), clock);
    const priceType = usePick<PriceType>(record, row.priceType, (v) => send({ priceType: v }), clock);
    const stockLink = usePick<string>(record, row.warehouseStockId == null ? '' : String(row.warehouseStockId), (v) => send({ warehouseStockId: v ? Number(v) : null }), clock);
    // Ends: the end date as it stands until a choice is picked; a choice sends a fresh one, counted from the moment it is sent.
    const [now] = useState(() => Date.now());
    const ends = usePick<string>(record, row.expiresAt === null ? 'never' : '', (v) => send({ expiresAt: expiresAtOf(v as ExpiryChoice, Date.now()) }), clock);

    // The part-trade goods are typed: they send on a pause, the list as it stands (empty rows left out).
    const [drafts, setDrafts] = useState<ConsiderationDraft[]>(() => considerationsToDrafts(row.considerations));
    const legs = useFieldSave<ConsiderationDraft[]>((next) => send({ considerations: draftsToInput(next) }), { record, clock });

    const categoryOptions = categories.filter((c) => c.parentId != null && (c.listingKind === row.kind || c.listingKind === 'both'));
    // A guide price may be taken off while the listing is negotiable, as saved and as shown; any other price kind names one.
    const priceOptional = row.priceType === 'negotiable' && priceType.value === 'negotiable';
    const directionWord = isItem
        ? (row.listingType === 'buy' ? 'Buying' : 'Selling')
        : (row.listingType === 'request' ? 'Requesting' : 'Offering');

    // A member listing never gains a stock link; one it already carries is kept or dropped.
    const linkedStockId = row.warehouseStockId;
    const showStockLink = isItem && moduleOn(orgMeta?.features, 'warehouse') && linkedStockId != null;
    const linkedStock = (warehouseStock || []).filter((s) => s.id === linkedStockId);
    // The Marketplace reads no warehouse stock: a line not among the rows held is still the one this listing is linked to.
    const linkedUnread = linkedStockId != null && linkedStock.length === 0;

    return (
        <section className="flex flex-col gap-4 rounded-[11px] border border-line bg-panel px-4 py-4" aria-labelledby="listing-edit-head" data-testid="listing-edit">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="listing-edit-head" className="text-[13px] font-semibold text-accent">Edit listing</h2>
                <p className="ml-auto flex items-center gap-2 text-[12px] text-mute" data-testid="listing-fixed-kind">
                    <i className={cx('fa-solid', isItem ? 'fa-box' : 'fa-wrench', 'text-dim')} aria-hidden="true" />
                    {isItem ? 'Item' : 'Service'} · {directionWord}
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">Fixed once posted</span>
                </p>
            </div>

            <AutoField label="Title" record={record} value={row.title} maxLength={TITLE_MAX} required clock={clock}
                send={(v) => (v.trim().length < 3 ? Promise.reject(new Error(TITLE_TOO_SHORT)) : send({ title: v.trim() }))} />

            <AutoField kind="area" label="Description" record={record} value={row.description ?? ''} rows={3} maxLength={DESCRIPTION_MAX} clock={clock}
                placeholder="Condition, delivery terms, compatible ships" send={(v) => send({ description: v.trim() || null })} />

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {isItem && (
                    <AutoField kind="number" label="Quantity" record={record} value={row.quantity} min={1} integer clock={clock}
                        send={(v) => send({ quantity: v })} />
                )}
                <AutoField kind="number" label="Price (aUEC)" record={record} value={row.priceUec} min={0} clock={clock}
                    sendNone={priceOptional ? () => send({ priceUec: null }) : undefined} required={!priceOptional} hint={priceOptional ? 'Leave it empty for no guide price.' : undefined}
                    send={(v) => send({ priceUec: v })} />
                <Field label="Price type" className={isItem ? '' : 'md:col-span-2'}>
                    <Select value={priceType.value} onChange={(e) => priceType.pick(e.target.value as PriceType)}>
                        <option value="fixed">Fixed</option>
                        <option value="negotiable">Negotiable</option>
                        {isItem && <option value="per_unit">Per unit</option>}
                        {!isItem && <option value="hourly">Hourly</option>}
                    </Select>
                    <SaveLine state={priceType.save.state} onRetry={priceType.save.retry} clock={clock} />
                </Field>
            </div>

            {row.org && row.build && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="listing-edit-build">
                    <AutoField kind="number" label="Lead time, days" record={record} value={row.build.leadTimeDays} min={LEAD_TIME_DAYS_MIN} max={LEAD_TIME_DAYS_MAX} integer required clock={clock}
                        send={(v) => send({ leadTimeDays: v })} />
                    <AutoField kind="number" label="Open builds at a time" record={record} value={row.build.buildCapacity} min={BUILD_CAPACITY_MIN} max={BUILD_CAPACITY_MAX} integer required clock={clock}
                        send={(v) => send({ buildCapacity: v })} />
                    <div className="md:col-span-2" data-capture="classified">
                        <AutoField kind="area" label="The buyer supplies" record={record} value={row.build.buyerSuppliesNote ?? ''} rows={2} maxLength={BUYER_SUPPLIES_NOTE_MAX} placeholder="Nothing" clock={clock}
                            send={(v) => send({ buyerSuppliesNote: v.trim() || null })} />
                    </div>
                </div>
            )}

            <Field label="Category">
                <Select value={category.value} onChange={(e) => { if (e.target.value) category.pick(e.target.value); }}>
                    {category.value === '' && <option value="">Select a category…</option>}
                    {categoryOptions.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                </Select>
                <SaveLine state={category.save.state} onRetry={category.save.retry} clock={clock} />
            </Field>

            {row.org
                ? <OrgPlaceField record={record} placeName={row.placeId !== null ? row.location : null} send={(id) => send({ placeId: id })} clock={clock} />
                : (
                    <AutoField label="Location" record={record} value={row.location ?? ''} maxLength={LOCATION_MAX} placeholder="Stanton · Hurston · Lorville" clock={clock}
                        send={(v) => send({ location: v.trim() || null })} />
                )}

            <Field label="Ends" hint={endsHint ?? undefined}>
                <Select value={ends.value} onChange={(e) => { if (e.target.value) ends.pick(e.target.value); }} data-testid="listing-edit-ends">
                    {ends.value === '' && <option value="" disabled>{endsWords(row.expiresAt, now)}</option>}
                    {EXPIRY_CHOICES.map((c) => <option key={c} value={c}>{expiryWords(c)}</option>)}
                </Select>
                <SaveLine state={ends.save.state} onRetry={ends.save.retry} clock={clock} />
            </Field>

            {barterEnabled && !row.org && (
                <div className="flex flex-col gap-1.5" data-testid="listing-edit-legs">
                    <ConsiderationBuilder drafts={drafts} onChange={(next) => { setDrafts(next); legs.change(next); }} tone="ask" />
                    <SaveLine state={legs.state} onRetry={legs.retry} clock={clock} />
                </div>
            )}

            {showStockLink && !row.org && (
                <Field
                    label={row.listingType === 'sell' ? 'Source from Warehouse' : 'Deliver to Warehouse'}
                    hint={row.listingType === 'sell'
                        ? 'Reserved when a contract is accepted, taken off the warehouse ledger on delivery.'
                        : 'Added to the warehouse ledger on delivery.'}
                >
                    <Select value={stockLink.value} onChange={(e) => stockLink.pick(e.target.value)}>
                        <option value="">Manual (no warehouse link)</option>
                        {linkedUnread && <option value={String(linkedStockId)}>Linked warehouse line</option>}
                        {linkedStock.map((s) => (
                            <option key={s.id} value={String(s.id)}>
                                {s.catalog?.name}
                                {s.catalog?.qualityLabel ? ` · ${s.catalog.qualityLabel}` : ''}
                                {' @ '}{s.location?.name || '·'}
                                {' · '}{s.quantityOnHand} {s.catalog?.unit || 'units'} on hand
                            </option>
                        ))}
                    </Select>
                    <SaveLine state={stockLink.save.state} onRetry={stockLink.save.retry} clock={clock} />
                </Field>
            )}

        </section>
    );
}

/** The org listing's catalogue place: the one it names, Change to search the catalogue, saved as it is picked. */
function OrgPlaceField({ record, placeName, send, clock }: {
    record: string;
    placeName: string | null;
    send: (placeId: number | null) => Promise<unknown>;
    clock?: () => number;
}) {
    const save = useFieldSave<number | null>(send, { record, clock });
    const [picked, setPicked] = useState<PlatformLocation | null>(null);
    const [choosing, setChoosing] = useState(false);
    const shown = picked?.name ?? placeName;
    return (
        <Field label="Place" control={false} data-testid="listing-edit-place">
            {shown && !choosing ? (
                <span className="flex items-center gap-3">
                    <span className="inline-flex min-w-0 items-center gap-2 text-[13px] text-ink"><i aria-hidden="true" className="fa-solid fa-location-dot text-[11px] text-accent" /><span className="truncate">{shown}</span></span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setChoosing(true)}>Change</ActionButton>
                </span>
            ) : (
                <CatalogueSearch label="Place" onPick={(loc) => { setPicked(loc); setChoosing(false); save.commit(loc.id); }} />
            )}
            <SaveLine state={save.state} onRetry={save.retry} clock={clock} />
        </Field>
    );
}
