import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useWarehouse } from '../../../../contexts/WarehouseContext';
import type { WarehouseCatalogCategory } from '../../../../types';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, Select, TextArea, TextInput, refusalWords } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { CATALOGUE_CATEGORIES } from '../catalogue/catalogueCategories';

interface Props {
    isOpen: boolean;
    /** 'new' opens it; a commodity that exists is edited in its row. */
    target: 'new' | null;
    onClose: () => void;
    onSubmitted: () => void;
}

/** Add a commodity to the catalogue (warehouse:admin): a create, its fields needed before it exists, so a dialog. */
export default function WhCatalogEditDialog({ isOpen, target, onClose, onSubmitted }: Props) {
    const { rpcAction } = useData();
    const { warehouseCatalog } = useWarehouse();
    const { addToast } = useNotification();

    const [name, setName] = useState('');
    const [category, setCategory] = useState<WarehouseCatalogCategory>('ore');
    const [qualityLabel, setQualityLabel] = useState('');
    const [unit, setUnit] = useState('SCU');
    const [description, setDescription] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const confirmDiscard = useDiscardQuestion();

    // Start clean each time it opens (during render: no extra paint, never on an unrelated catalogue update mid-edit).
    const [prevOpen, setPrevOpen] = useState(isOpen && target !== null);
    const open = isOpen && target !== null;
    if (prevOpen !== open) {
        setPrevOpen(open);
        if (open) {
            setName('');
            setCategory('ore');
            setQualityLabel('');
            setUnit('SCU');
            setDescription('');
            setSubmitting(false);
            setRefusal(null);
        }
    }

    if (!open) return null;

    const trimmedName = name.trim();
    const validationError = !trimmedName ? 'Name is required.' : null;

    const handleSubmit = async () => {
        if (validationError) return;
        setSubmitting(true);
        setRefusal(null);
        try {
            await rpcAction('warehouse:create_catalog_item', {
                name: trimmedName, category,
                qualityLabel: qualityLabel.trim() || null, unit: unit.trim() || 'units',
                description: description.trim() || null,
            });
            addToast('Commodity added', <i className="fa-solid fa-check" />, 'bg-ok/10 text-ok border-ok/50');
            onSubmitted();
            onClose();
        } catch (err: unknown) {
            setRefusal(refusalWords(err, 'Could not save the commodity. Try again.'));
        } finally {
            setSubmitting(false);
        }
    };

    const qualitySuggestions = Array.from(new Set(
        warehouseCatalog
            .filter((c) => c.name === trimmedName && c.qualityLabel)
            .map((c) => c.qualityLabel as string),
    ));

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = name !== '' || qualityLabel !== '' || description !== '';

    return (
        <Modal
            open
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            eyebrow="Catalogue"
            title="Add a commodity to the catalogue"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void handleSubmit(); }} loading={submitting} disabled={submitting || !!validationError}>Create</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <Field label="Name" required>
                    <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Iron Ore" />
                </Field>

                <div className="grid grid-cols-2 gap-3">
                    <Field label="Category">
                        <Select value={category} onChange={(e) => setCategory(e.target.value as WarehouseCatalogCategory)}>
                            {CATALOGUE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                        </Select>
                    </Field>
                    <Field label="Unit">
                        <TextInput value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="SCU, L, rounds" />
                    </Field>
                </div>

                <Field label="Quality label" hint="Free text. Use the banding your org uses.">
                    <TextInput list="wh-quality-suggestions" value={qualityLabel} onChange={(e) => setQualityLabel(e.target.value)} placeholder="500-600" />
                </Field>
                {qualitySuggestions.length > 0 && (
                    <datalist id="wh-quality-suggestions">
                        {qualitySuggestions.map((q) => <option key={q} value={q} />)}
                    </datalist>
                )}

                <Field label="Description">
                    <TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="resize-none" />
                </Field>
            </div>
        </Modal>
    );
}
