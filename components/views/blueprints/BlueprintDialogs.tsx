import React, { useState } from 'react';
import { ActionButton, Banner, Modal, Money } from '../../shared/ui';
import Field, { TextArea, TextInput } from '../../shared/ui/surface/Field';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { CraftableItem } from '../../../types';
import { offerInput } from './blueprintsModel';
import CatalogueItemSearch, { useItemCatalogueOpen } from './CatalogueItemSearch';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

/**
 * Register a blueprint (blueprint:register): a create, so a dialog. The catalogue picker rides the Quartermaster catalogue
 * only while that module is on and the member reads it; otherwise the typed name is the whole story (it is stored on the
 * row). Offering to craft is a separate choice, and the offer never names its owner.
 */
export function RegisterBlueprintDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [itemName, setItemName] = useState('');
    const [notes, setNotes] = useState('');
    const [offers, setOffers] = useState(false);
    const [catalogId, setCatalogId] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [tried, setTried] = useState(false);
    const catalogue = useItemCatalogueOpen();

    const name = itemName.trim();
    const submit = async () => {
        setTried(true);
        if (!name) return;
        setBusy(true);
        setError(null);
        try {
            const payload = { itemName: name, notes: notes.trim() || null, offersCrafting: offers, qmCatalogId: catalogId };
            await rpcAction('blueprint:register', payload);
            addToast('Blueprint registered', null, '', { variant: 'success', description: name });
            onSaved();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The blueprint was not saved.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title="Register a blueprint"
            dirty={itemName !== '' || notes !== '' || offers || catalogId !== null}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            data-testid="register-blueprint"
            footer={(
                <div className="flex w-full justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Register</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not saved" role="alert">{error}</Banner>}
                {catalogue && <CatalogueItemSearch hint="Optional." onPick={(row) => { setCatalogId(row.id); setItemName(row.name); }} />}
                <Field label="Item" required error={tried && !name ? 'Name the item.' : undefined} hint={catalogId != null ? 'Linked to the item catalogue.' : undefined}>
                    <TextInput autoComplete="off" value={itemName} onChange={(e) => setItemName(e.target.value)} maxLength={160} placeholder="Ballista Dunestalker" />
                </Field>
                {catalogId != null && <div className="-mt-2"><ActionButton variant="link" size="sm" onClick={() => setCatalogId(null)}>Unlink from the catalogue</ActionButton></div>}
                <Field label="Notes" hint={`${notes.length} / 2,000`}>
                    <TextArea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} placeholder="Materials you need supplied, turnaround" />
                </Field>
                <label className="flex cursor-pointer items-center gap-3 rounded-[10px] border border-line bg-well/50 px-4 py-3 max-md:min-h-11">
                    <input type="checkbox" checked={offers} onChange={(e) => setOffers(e.target.checked)} className="size-4 accent-accent" />
                    <span>
                        <span className="block text-[13.5px] font-semibold text-ink">Offer to craft it for others</span>
                    </span>
                </label>
            </div>
        </Modal>
    );
}

/** Ask for a craft (blueprint:request): how many, what you offer, and anything the crafter should know. */
export function RequestCraftDialog({ item, onClose, onSaved }: { item: CraftableItem; onClose: () => void; onSaved: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [quantity, setQuantity] = useState('1');
    const [offer, setOffer] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const qty = Number(quantity);
    const qtyOk = /^\d+$/.test(quantity) && qty >= 1 && qty <= 10_000;
    const offered = offerInput(offer);
    const submit = async () => {
        if (!qtyOk) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('blueprint:create_request', {
                itemName: item.itemName,
                qmCatalogId: item.qmCatalogId,
                quantity: qty,
                materialsNote: note.trim() || null,
                offerPriceUec: offered,
            });
            addToast('Craft requested', null, '', { variant: 'success', description: `${qty}× ${item.itemName}` });
            onSaved();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request was not raised.');
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={onClose}
            title="Request a craft"
            eyebrow={item.itemName}
            dirty={quantity !== '1' || offer !== '' || note !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            data-testid="request-craft"
            footer={(
                <div className="flex w-full justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Request it</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not requested" role="alert">{error}</Banner>}
                <p className="text-[13px] text-ink-2">It goes on the open board until a crafter claims it.</p>
                <div className="grid grid-cols-2 gap-4">
                    <Field label="How many" required error={!qtyOk ? 'From 1 to 10,000.' : undefined}>
                        <TextInput inputMode="numeric" autoComplete="off" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/[^0-9]/g, ''))} />
                    </Field>
                    <Field label="You offer (aUEC)" hint={offered !== null ? <Money amount={offered} size="inline" unit tone="ink" /> : 'Optional.'}>
                        <TextInput inputMode="numeric" autoComplete="off" value={offer} onChange={(e) => setOffer(e.target.value.replace(/[^0-9]/g, ''))} placeholder="0" />
                    </Field>
                </div>
                <Field label="Materials or notes" hint={`${note.length} / 2,000`}>
                    <TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="What you supply, where to hand over, when you need it" />
                </Field>
            </div>
        </Modal>
    );
}
