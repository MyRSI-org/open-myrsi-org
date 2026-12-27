import React from 'react';
import { ActionButton, BackedBadge, Segmented, TextInput } from '../../../shared/ui';
import {
    MAX_CONSIDERATIONS, MAX_LABEL_LEN, MAX_LEG_QTY, MAX_NOTES_LEN, emptyConsideration, type ConsiderationDraft,
} from '../considerationDrafts';

/**
 * The part-trade goods of a listing or an offer (Marketplace 1h): each leg a kind (an item or a commodity), what it is,
 * how many, and a note. The legs are documentation and the form says so with the one badge: On trust, handed over in
 * game, nothing in the app moves. Drafts are v15's (considerationDrafts.ts), sent through `draftsToInput`, which drops a
 * leg with no name.
 */
export default function BarterLegsField({ legend, drafts, onChange }: { legend: string; drafts: ConsiderationDraft[]; onChange: (next: ConsiderationDraft[]) => void }) {
    const update = (i: number, patch: Partial<ConsiderationDraft>) => onChange(drafts.map((d, idx) => (idx === i ? { ...d, ...patch } : d)));
    return (
        <fieldset className="flex flex-col gap-2.5" data-testid="barter-legs">
            <legend className="mb-2.5 flex w-full items-center gap-3">
                <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-mute">{legend}</span>
                <BackedBadge kind="trust" boxed />
                <span className="ml-auto font-mono text-[10.5px] tabular-nums text-faint">{`${drafts.length} of ${MAX_CONSIDERATIONS}`}</span>
            </legend>
            {drafts.map((d, i) => (
                <div key={d._key} className="flex flex-col gap-2 rounded-[9px] border border-line bg-ground-2/60 p-3" data-testid="barter-leg">
                    <div className="flex flex-wrap items-center gap-2">
                        <Segmented
                            label={`Goods ${i + 1}: type`}
                            size="sm"
                            options={[{ value: 'item', label: 'Item' }, { value: 'commodity', label: 'Commodity' }]}
                            value={d.componentType}
                            onChange={(v) => update(i, { componentType: v === 'commodity' ? 'commodity' : 'item' })}
                        />
                        <TextInput
                            aria-label={`Goods ${i + 1}: name`}
                            className="min-w-[140px] flex-1"
                            value={d.label}
                            maxLength={MAX_LABEL_LEN}
                            placeholder={d.componentType === 'item' ? 'Medical supplies' : 'Titanium'}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => update(i, { label: e.target.value })}
                        />
                        <TextInput
                            aria-label={`Goods ${i + 1}: quantity`}
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_LEG_QTY}
                            className="w-24 font-mono tabular-nums"
                            value={String(d.quantity)}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => update(i, { quantity: Math.max(1, Math.min(MAX_LEG_QTY, Math.floor(Number(e.target.value)) || 1)) })}
                        />
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Remove goods ${i + 1}`} icon={<i className="fa-solid fa-xmark" aria-hidden="true" />} onClick={() => onChange(drafts.filter((_, idx) => idx !== i))} />
                    </div>
                    <TextInput
                        aria-label={`Goods ${i + 1}: note`}
                        value={d.notes}
                        maxLength={MAX_NOTES_LEN}
                        placeholder="Quality, condition"
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => update(i, { notes: e.target.value })}
                    />
                </div>
            ))}
            {drafts.length < MAX_CONSIDERATIONS && (
                <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => onChange([...drafts, emptyConsideration()])}>
                    Add goods
                </ActionButton>
            )}
        </fieldset>
    );
}
