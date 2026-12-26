import React, { useState } from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import Field, { Select } from '../../shared/ui/surface/Field';
import ImageField from '../../shared/ui/surface/ImageField';
import SaveLine from '../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../shared/ui/surface/useFieldSave';
import CheckedTextField, { type TextCheck } from '../../shared/CheckedTextField';
import { useData } from '../../../contexts/DataContext';
import { isSafeImageUrl } from '../../../lib/imageUrl';
import type { QmCatalogCategory, QmCatalogItem } from '../../../types';
import { ROW_EDITOR } from '../logistics/RowNumberEditor';
import { TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { CATEGORY_LABEL } from './qmModel';

/** A kit item's name at most: the Add form's, and the server's (lib/db/quartermaster.ts updateCatalogItem). */
export const KIT_ITEM_NAME_MAX = 100;
/** The Add form's Type at most. */
const KIT_TYPE_MAX = 80;
/** The Add form's categories, in its order. */
const KIT_CATEGORIES: readonly QmCatalogCategory[] = ['weapon', 'armor', 'component', 'consumable', 'misc'];

const checkName: TextCheck = (t) => {
    const v = t.trim();
    return { value: v, problem: !v ? 'Name the item.' : v.length > KIT_ITEM_NAME_MAX ? `${KIT_ITEM_NAME_MAX} characters at most.` : null };
};
const loose: TextCheck = (t) => ({ value: t.trim(), problem: null });

/**
 * One of the org's own kit items edited in its opened row (the Warehouse catalogue's pattern,
 * `warehouse/catalogue/CatalogueItemEditor.tsx`); the name and Type save themselves, the category as it is picked, the
 * picture as it lands. Each change writes only its own column through `qm:update_catalog_item` (qm:admin), then the list is
 * read again; a refusal is said on that field's SaveLine, never a toast. Never a platform row's (the server refuses one).
 */
export default function KitItemEditor({ item: c, onChanged, onClose }: { item: QmCatalogItem; onChanged: () => void; onClose: () => void }) {
    const { rpcAction } = useData();
    const write = async (patch: Record<string, string | null>) => {
        const res = await rpcAction('qm:update_catalog_item', { catalogId: c.id, ...patch });
        onChanged();
        return res;
    };

    const [category, setCategory] = useState<QmCatalogCategory>(c.category);
    const [seenCategory, setSeenCategory] = useState(c.category);
    const categorySave = useFieldSave<QmCatalogCategory>((v) => write({ category: v }), { record: c.id });
    if (c.category !== seenCategory) {
        setSeenCategory(c.category);
        if (!categorySave.held) setCategory(c.category);
    }

    const picture = c.thumbnailUrl ?? null;
    const [pic, setPic] = useState<string | null>(picture);
    const [seenPic, setSeenPic] = useState<string | null>(picture);
    const picSave = useFieldSave<string | null>((v) => write({ thumbnailUrl: v }), { record: c.id });
    if (picture !== seenPic) {
        setSeenPic(picture);
        if (!picSave.held) setPic(picture);
    }

    const ids = { name: `kit-item-${c.id}-name`, category: `kit-item-${c.id}-category`, type: `kit-item-${c.id}-type`, picture: `kit-item-${c.id}-picture` };
    return (
        <div className={ROW_EDITOR} role="group" aria-label={`Edit ${c.name}`} data-testid="kit-item-editor">
            <div className="grid gap-3 sm:grid-cols-2">
                <CheckedTextField id={ids.name} label="Name" required record={c.id} value={c.name} check={checkName} maxLength={KIT_ITEM_NAME_MAX} send={(name) => write({ name })} placeholder="P4-AR rifle" />
                <Field label="Category" id={ids.category}>
                    <Select value={category} onChange={(e) => { const v = e.target.value as QmCatalogCategory; setCategory(v); categorySave.commit(v); }}>
                        {KIT_CATEGORIES.map((k) => <option key={k} value={k}>{CATEGORY_LABEL[k]}</option>)}
                    </Select>
                    <SaveLine state={categorySave.state} onRetry={categorySave.retry} />
                </Field>
                <CheckedTextField id={ids.type} label="Type" record={c.id} value={c.subcategory ?? ''} check={loose} maxLength={KIT_TYPE_MAX} send={(t) => write({ subcategory: t || null })} placeholder="Rifle, Heavy armour" />
            </div>
            <div>
                {/* An upload or Remove saves at once; a pasted address after the pause, and only once it is an image address
                    the server keeps (sanitizeImageUrl), so a half-typed one never clears the picture. */}
                <ImageField
                    id={ids.picture}
                    label="Picture"
                    feature="quartermaster"
                    preview="square"
                    value={pic}
                    onChange={(next) => { setPic(next); picSave.commit(next); }}
                    onTextChange={(typed) => {
                        setPic(typed || null);
                        const v = typed.trim();
                        if (!v) picSave.change(null);
                        else if (isSafeImageUrl(v)) picSave.change(v);
                        else picSave.drop();
                    }}
                />
                <SaveLine state={picSave.state} onRetry={picSave.retry} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="ghost" size="sm" onClick={onClose} className={`${TOOL_BUTTON} ml-auto`}>Close</ActionButton>
            </div>
        </div>
    );
}
