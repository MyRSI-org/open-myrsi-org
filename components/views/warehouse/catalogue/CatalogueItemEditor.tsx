import React, { useState } from 'react';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { Select } from '../../../shared/ui/surface/Field';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { refusalWords } from '../../../shared/ui/surface/refusalWords';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import CheckedTextField, { type TextCheck } from '../../../shared/CheckedTextField';
import { useData } from '../../../../contexts/DataContext';
import { useWarehouse } from '../../../../contexts/WarehouseContext';
import type { WarehouseCatalogCategory, WarehouseCatalogItem } from '../../../../types';
import { ROW_EDITOR } from '../../logistics/RowNumberEditor';
import { TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import { CATALOGUE_CATEGORIES } from './catalogueCategories';

const checkName: TextCheck = (t) => ({ value: t.trim(), problem: t.trim() ? null : 'Name the commodity.' });
const loose: TextCheck = (t) => ({ value: t.trim(), problem: null });
// A unit cleared is not sent: the server would write "units" over it and the read would fill the box mid-edit.
const checkUnit: TextCheck = (t) => ({ value: t.trim(), problem: t.trim() ? null : 'Give the unit, like SCU.' });

/**
 * A commodity edited in its opened row (the catalogue's, or a stock line's "Edit commodity"), never a dialog with Save; Add
 * a commodity stays a create. The name, unit, quality label and description save themselves, the category as it is picked;
 * each write sends its own column (`warehouse:update_catalog_item` takes each one alone). Archive and Delete are asked in
 * the row. No toast: the row is the answer.
 */
export default function CatalogueItemEditor({ item: c, onChanged, onClose }: { item: WarehouseCatalogItem; onChanged: () => void; onClose: () => void }) {
    const { rpcAction } = useData();
    const { warehouseCatalog } = useWarehouse();
    const write = async (patch: Record<string, string | null>) => {
        const res = await rpcAction('warehouse:update_catalog_item', { catalogId: c.id, ...patch });
        onChanged();
        return res;
    };
    const [category, setCategory] = useState(c.category);
    const [seenCategory, setSeenCategory] = useState(c.category);
    const categorySave = useFieldSave<WarehouseCatalogCategory>((v) => write({ category: v }), { record: c.id });
    if (c.category !== seenCategory) {
        setSeenCategory(c.category);
        if (!categorySave.held) setCategory(c.category);
    }

    const [asking, setAsking] = useState<'archive' | 'delete' | null>(null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const archived = !!c.archivedAt;
    const act = async () => {
        if (!asking) return;
        setBusy(true);
        setRefusal(null);
        try {
            if (asking === 'delete') await rpcAction('warehouse:delete_catalog_item', { catalogId: c.id });
            else await rpcAction('warehouse:archive_catalog_item', { catalogId: c.id, archive: !archived });
            setAsking(null);
            onChanged();
            if (asking === 'delete') onClose();
        } catch (err) {
            setRefusal(refusalWords(err, asking === 'delete' ? 'Could not delete the commodity. Try again.' : 'Could not change the commodity. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    const ids = { name: `commodity-${c.id}-name`, unit: `commodity-${c.id}-unit`, quality: `commodity-${c.id}-quality`, description: `commodity-${c.id}-description`, category: `commodity-${c.id}-category` };
    const listId = `commodity-${c.id}-qualities`;
    const qualities = Array.from(new Set(warehouseCatalog.filter((x) => x.name === c.name && x.qualityLabel).map((x) => x.qualityLabel as string)));

    return (
        <div className={ROW_EDITOR} role="group" aria-label={`Edit ${c.name}`} data-testid="commodity-editor">
            <div className="grid gap-3 sm:grid-cols-2">
                <CheckedTextField id={ids.name} label="Name" record={c.id} value={c.name} check={checkName} send={(name) => write({ name })} placeholder="Iron Ore" />
                <Field label="Category" id={ids.category}>
                    <Select value={category} onChange={(e) => { const v = e.target.value as WarehouseCatalogCategory; setCategory(v); categorySave.commit(v); }}>
                        {CATALOGUE_CATEGORIES.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                    </Select>
                    <SaveLine state={categorySave.state} onRetry={categorySave.retry} />
                </Field>
                <CheckedTextField id={ids.unit} label="Unit" record={c.id} value={c.unit} check={checkUnit} send={(unit) => write({ unit })} placeholder="SCU, L, rounds" />
                <CheckedTextField
                    id={ids.quality}
                    label="Quality label"
                    record={c.id}
                    value={c.qualityLabel ?? ''}
                    check={loose}
                    send={(q) => write({ qualityLabel: q || null })}
                    hint={() => 'Free text. Use the banding your org uses.'}
                    placeholder="500-600"
                    list={qualities.length > 0 ? listId : undefined}
                />
            </div>
            {qualities.length > 0 && <datalist id={listId}>{qualities.map((q) => <option key={q} value={q} />)}</datalist>}
            <CheckedTextField id={ids.description} label="Description" record={c.id} value={c.description ?? ''} check={loose} send={(d) => write({ description: d || null })} area />
            {asking ? (
                <InlineAsk
                    question={asking === 'delete' ? 'Delete it?' : archived ? 'Restore it?' : 'Archive it?'}
                    consequence={asking === 'delete'
                        ? `Removes "${c.name}" from the catalogue.`
                        : archived ? 'It comes back to the active catalogue.' : 'It leaves the catalogue and the stock pickers. Its stock and history stay.'}
                    confirmLabel={asking === 'delete' ? 'Delete it' : archived ? 'Restore' : 'Archive'}
                    tone={asking === 'delete' ? 'danger' : 'warn'}
                    busy={busy}
                    refusal={refusal}
                    onConfirm={() => { void act(); }}
                    onKeep={() => { setAsking(null); setRefusal(null); }}
                />
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={() => setAsking('archive')} className={TOOL_BUTTON} icon={<i className={`fa-solid ${archived ? 'fa-arrow-rotate-left' : 'fa-box-archive'}`} aria-hidden="true" />}>
                        {archived ? 'Restore' : 'Archive'}
                    </ActionButton>
                    <ActionButton variant="ghost" size="sm" onClick={() => setAsking('delete')} className={`${TOOL_BUTTON} text-risk!`} icon={<i className="fa-solid fa-trash" aria-hidden="true" />}>Delete</ActionButton>
                    <ActionButton variant="ghost" size="sm" onClick={onClose} className={`${TOOL_BUTTON} ml-auto`}>Close</ActionButton>
                </div>
            )}
        </div>
    );
}
