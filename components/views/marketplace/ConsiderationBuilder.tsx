
import React from 'react';
import { ActionButton, Segmented, TextInput } from '../../shared/ui';
import {
    type ConsiderationDraft,
    MAX_CONSIDERATIONS, MAX_LABEL_LEN, MAX_NOTES_LEN, MAX_LEG_QTY,
    emptyConsideration,
} from './considerationDrafts';

/**
 * Repeatable add/remove-row editor for barter legs (items/commodities offered in
 * trade alongside aUEC). The backend also accepts a platform-catalog pin
 * (qmCatalogId/commodityId), which a future picker can set.
 */
const ConsiderationBuilder: React.FC<{
    drafts: ConsiderationDraft[];
    onChange: (next: ConsiderationDraft[]) => void;
    /** "asking" (listing) vs "offer" (proposal) — copy only. */
    tone?: 'ask' | 'offer';
    max?: number;
}> = ({ drafts, onChange, tone = 'offer', max = MAX_CONSIDERATIONS }) => {
    const add = () => onChange([...drafts, emptyConsideration()]);
    const update = (i: number, patch: Partial<ConsiderationDraft>) =>
        onChange(drafts.map((d, idx) => idx === i ? { ...d, ...patch } : d));
    const remove = (i: number) => onChange(drafts.filter((_, idx) => idx !== i));

    return (
        <div>
            <div className="flex items-center justify-between mb-2">
                <span className="text-[12.5px] font-medium text-ink-2">
                    {tone === 'ask' ? 'Items or commodities wanted (optional)' : 'Items or commodities offered (optional)'}
                </span>
                <span className="font-mono text-[10.5px] text-dim">{drafts.length}/{max}</span>
            </div>
            <p className="m-0 mb-3 text-[12px] leading-relaxed text-mute">
                Trade in-game goods alongside (or instead of) aUEC. These are documented terms. The goods
                are handed over in-game, not moved through the warehouse.
            </p>
            <div className="space-y-2">
                {drafts.map((d, i) => (
                    <div key={d._key} className="space-y-2 rounded-lg border border-line bg-panel-2 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <Segmented
                                size="sm"
                                label="What it is"
                                options={[{ value: 'item', label: 'Item' }, { value: 'commodity', label: 'Commodity' }]}
                                value={d.componentType}
                                onChange={(v) => update(i, { componentType: v === 'commodity' ? 'commodity' : 'item' })}
                            />
                            <div className="min-w-0 flex-1 basis-40">
                                <TextInput type="text" value={d.label} onChange={e => update(i, { label: e.target.value.slice(0, MAX_LABEL_LEN) })}
                                    placeholder={d.componentType === 'item' ? 'e.g. Ares Ion Cannon' : 'e.g. Titanium'}
                                    aria-label={d.componentType === 'item' ? 'Item' : 'Commodity'} />
                            </div>
                            <div className="w-20 shrink-0"><TextInput type="number" min={1} max={MAX_LEG_QTY} value={d.quantity}
                                onChange={e => update(i, { quantity: Math.max(1, Math.min(MAX_LEG_QTY, Number(e.target.value) || 1)) })}
                                aria-label="Quantity"
                                className="font-mono" /></div>
                            <button type="button" onClick={() => remove(i)} className="px-1.5 text-dim transition-colors hover:text-risk" aria-label="Remove item">
                                <i className="fa-solid fa-xmark"></i>
                            </button>
                        </div>
                        <TextInput type="text" value={d.notes} onChange={e => update(i, { notes: e.target.value.slice(0, MAX_NOTES_LEN) })}
                            placeholder="Optional notes (e.g. quality, condition)"
                            aria-label="Notes" />
                    </div>
                ))}
                {drafts.length < max && (
                    <ActionButton variant="ghost" size="sm" className="w-full border-dashed" icon={<i className="fa-solid fa-plus" />} onClick={add}>Add an item or commodity</ActionButton>
                )}
            </div>
        </div>
    );
};

export default ConsiderationBuilder;
