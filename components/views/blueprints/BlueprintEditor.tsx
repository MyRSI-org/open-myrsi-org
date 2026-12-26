import React, { useState } from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import SaveLine from '../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../shared/ui/surface/useFieldSave';
import CheckedTextField, { type TextCheck } from '../../shared/CheckedTextField';
import { useData } from '../../../contexts/DataContext';
import type { Blueprint } from '../../../types';
import { ROW_EDITOR } from '../logistics/RowNumberEditor';
import { TOOL_BUTTON } from '../logistics/LogisticsFrame';
import CatalogueItemSearch, { useItemCatalogueOpen } from './CatalogueItemSearch';

const ITEM_MAX = 160;
const NOTES_MAX = 2000;
const checkItem: TextCheck = (t) => ({
    value: t.trim(),
    problem: !t.trim() ? 'Name the item.' : t.trim().length > ITEM_MAX ? `Keep it to ${ITEM_MAX} characters.` : null,
});
const checkNotes: TextCheck = (t) => ({ value: t.trim(), problem: t.trim().length > NOTES_MAX ? `Keep it to ${NOTES_MAX.toLocaleString('en-GB')} characters.` : null });

/**
 * A blueprint edited in its opened row (its owner, or blueprint:manage), never a dialog with Save. The item and the notes
 * save themselves, each its own column (`blueprint:update` takes each one alone); the catalogue link comes off as it is
 * pressed, and an unlinked blueprint is linked by picking its item from Register's own catalogue search (the item stays as
 * typed), offered only where that search is. The offer to craft stays the row's own switch, the owner's alone (the server
 * refuses it to anyone else). No toast.
 */
export default function BlueprintEditor({ blueprint: bp, onChanged, onClose }: { blueprint: Blueprint; onChanged: () => void; onClose: () => void }) {
    const { rpcAction } = useData();
    const write = async (patch: Record<string, string | number | null>) => {
        const res = await rpcAction('blueprint:update', { blueprintId: bp.id, ...patch });
        onChanged();
        return res;
    };
    const link = useFieldSave<number | null>((qmCatalogId) => write({ qmCatalogId }), { record: bp.id });
    const catalogue = useItemCatalogueOpen();
    const [finding, setFinding] = useState(false);
    const linked = bp.qmCatalogId != null;
    return (
        <div className={ROW_EDITOR} role="group" aria-label={`Edit ${bp.itemName}`} data-testid="blueprint-editor">
            <CheckedTextField
                id={`blueprint-${bp.id}-item`}
                label="Item"
                record={bp.id}
                value={bp.itemName}
                check={checkItem}
                send={(itemName) => write({ itemName })}
                hint={() => (linked ? 'Linked to the item catalogue.' : undefined)}
                placeholder="Ballista Dunestalker"
            />
            {(linked || catalogue) && (
                <div className="-mt-1 flex flex-wrap items-center gap-2">
                    {linked
                        ? <ActionButton variant="link" size="sm" onClick={() => { setFinding(false); link.commit(null); }}>Unlink from the catalogue</ActionButton>
                        : <ActionButton variant="link" size="sm" aria-expanded={finding} onClick={() => setFinding((f) => !f)}>Link to the catalogue</ActionButton>}
                    <SaveLine state={link.state} onRetry={link.retry} />
                </div>
            )}
            {!linked && catalogue && finding && <CatalogueItemSearch autoFocus onPick={(item) => { setFinding(false); link.commit(item.id); }} />}
            <CheckedTextField
                id={`blueprint-${bp.id}-notes`}
                label="Notes"
                record={bp.id}
                value={bp.notes ?? ''}
                check={checkNotes}
                send={(notes) => write({ notes: notes || null })}
                hint={(t) => `${t.length.toLocaleString('en-GB')} / ${NOTES_MAX.toLocaleString('en-GB')}`}
                placeholder="Materials you need supplied, turnaround"
                area
            />
            <div className="flex justify-end">
                <ActionButton variant="ghost" size="sm" onClick={onClose} className={TOOL_BUTTON}>Close</ActionButton>
            </div>
        </div>
    );
}
