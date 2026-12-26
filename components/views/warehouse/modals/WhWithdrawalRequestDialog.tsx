import React, { useMemo, useState } from 'react';
import { ActionButton, Banner, ChoiceCard, Modal } from '../../../shared/ui';
import Field, { TextArea, TextInput } from '../../../shared/ui/surface/Field';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { WarehouseStock, WarehouseReasonCategory } from '../../../../types';
import LinePicker from '../../logistics/LinePicker';
import { WITHDRAWAL_NOTES_MAX } from '../../../../lib/logistics/rules';
import { available, grouped, STOCK_READ_CAP } from '../warehouseModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

const REASONS: { value: WarehouseReasonCategory; title: string; sentence: string }[] = [
    { value: 'sale', title: 'Sale', sentence: 'Selling the stock for aUEC.' },
    { value: 'craft', title: 'Crafting', sentence: 'Material used up in crafting or making something.' },
    { value: 'transport', title: 'Transport', sentence: 'Hauling between warehouses or to a partner.' },
    { value: 'other', title: 'Other', sentence: 'Anything else. Say what in the notes.' },
];

interface Props {
    isOpen: boolean;
    /** The line asked against; null with `pickFrom` opens on a picker first. */
    stock: WarehouseStock | null;
    onClose: () => void;
    onSubmitted: () => void;
    /**
     * The lines a member may pick from when opened without one (the Overview's Warehouse door); the Warehouse store's
     * own read (its bundle, warehouse:view on the server), never a wider one. Null while it is out or failed.
     */
    pickFrom?: readonly WarehouseStock[] | null;
    /** The read behind `pickFrom`. */
    pickState?: 'loading' | 'ok' | 'unavailable';
    /** That read stopped at its size (STOCK_READ_CAP lines): the list is a floor, never "nothing". */
    pickCut?: boolean;
    onRetryPick?: () => void;
}

const nameOf = (s: WarehouseStock) => s.catalog?.name || 'Commodity';
const unitOf = (s: WarehouseStock) => s.catalog?.unit || 'units';

/**
 * Withdraw commodities (`warehouse:request_withdrawal`, warehouse:request): how much, why, and a note. An officer
 * approves and hands it over; on the kit Modal, and, opened from the Overview's Warehouse door with no line, it
 * starts with a picker over the stock lines that have some free (the Stock page's own rule for its Withdraw button),
 * so a member asks in two steps.
 */
export default function WhWithdrawalRequestDialog({ isOpen, stock, onClose, onSubmitted, pickFrom = null, pickState = 'ok', pickCut = false, onRetryPick }: Props) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const picks = stock === null;
    const [picked, setPicked] = useState<WarehouseStock | null>(stock);
    const [search, setSearch] = useState('');
    const [quantity, setQuantity] = useState('');
    const [reason, setReason] = useState<WarehouseReasonCategory>('sale');
    const [notes, setNotes] = useState('');
    const [tried, setTried] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Reset the form whenever the dialog opens or targets a different stock (the during-render sync pattern).
    const [prevOpen, setPrevOpen] = useState(isOpen);
    const [prevStockId, setPrevStockId] = useState(stock?.id);
    if (isOpen !== prevOpen || stock?.id !== prevStockId) {
        setPrevOpen(isOpen);
        setPrevStockId(stock?.id);
        if (isOpen) {
            setPicked(stock);
            setSearch('');
            setQuantity('');
            setReason('sale');
            setNotes('');
            setTried(false);
            setSubmitting(false);
            setError(null);
        }
    }

    const choices = useMemo(() => {
        const q = search.trim().toLowerCase();
        return (pickFrom ?? [])
            .filter((s) => available(s) > 0)
            .filter((s) => !q || [nameOf(s), s.catalog?.qualityLabel ?? '', s.location?.name ?? ''].join(' ').toLowerCase().includes(q))
            .sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || (a.location?.name ?? '').localeCompare(b.location?.name ?? ''));
    }, [pickFrom, search]);

    if (!isOpen) return null;
    if (!picked && !picks) return null;

    if (!picked) {
        return (
            <Modal
                open
                onClose={onClose}
                size="standard"
                title="Withdraw commodities"
                // Back at the pick, what was typed for the last one is still held.
                dirty={quantity !== '' || notes.trim() !== '' || reason !== 'sale'}
                confirmDiscard={discardQuestion}
                data-testid="withdraw-dialog"
                footer={<div className="flex w-full justify-end"><ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton></div>}
            >
                <LinePicker
                    label="Stock you can draw from"
                    searchLabel="Find a commodity"
                    searchPlaceholder="Commodity, quality or place"
                    search={search}
                    onSearch={setSearch}
                    status={pickState === 'ok' && pickFrom === null ? 'loading' : pickState}
                    options={choices.map((s) => ({
                        key: String(s.id),
                        title: nameOf(s),
                        sub: [s.location?.name ?? 'No place', s.catalog?.qualityLabel ?? null].filter(Boolean).join(' · '),
                        aside: `${grouped(available(s))} ${unitOf(s)} free`,
                    }))}
                    cut={pickCut}
                    cutEmptyWords={`None of the ${grouped(STOCK_READ_CAP)} lines read ${search.trim() ? 'matches with some free' : 'has any free'}.`}
                    onRetry={() => onRetryPick?.()}
                    onPick={(key) => setPicked(choices.find((s) => String(s.id) === key) ?? null)}
                    emptyWords={search.trim() ? 'No stock matches.' : 'Nothing held to draw from.'}
                    testId="withdraw-picker"
                />
            </Modal>
        );
    }

    const s = picked;
    const unit = unitOf(s);
    const qtyNum = /^\d{1,9}$/.test(quantity.trim()) ? Number(quantity.trim()) : NaN;
    let problem: string | null = null;
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) problem = 'A whole number, 1 or more.';
    // The free figure is what an approval can meet (on hand less what other open asks hold, the server's own rule).
    else if (qtyNum > available(s)) {
        problem = available(s) < s.quantityOnHand
            ? `Only ${grouped(available(s))} ${unit} free. The rest of the ${grouped(s.quantityOnHand)} on hand is held for other asks.`
            : `Only ${grouped(available(s))} ${unit} free.`;
    }
    const notesProblem = reason === 'other' && !notes.trim() ? 'Say what it is for.' : null;

    const submit = async () => {
        setSubmitting(true);
        setError(null);
        try {
            await rpcAction('warehouse:request_withdrawal', {
                stockId: s.id,
                requestedQuantity: qtyNum,
                reasonCategory: reason,
                reasonNotes: notes.trim() || undefined,
            });
            addToast('Request sent', null, '', { variant: 'success', description: 'A warehouse manager approves and hands it over.' });
            onSubmitted();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request was not sent.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="standard"
            title={`Withdraw ${nameOf(s)}${s.catalog?.qualityLabel ? ` · ${s.catalog.qualityLabel}` : ''}`}
            eyebrow={`${s.location?.name || 'No place'} · ${grouped(s.quantityOnHand)} ${unit} on hand`}
            dirty={quantity !== '' || notes.trim() !== '' || reason !== 'sale' || picked.id !== stock?.id}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (!problem && !notesProblem) void submit();
            }}
            data-testid="withdraw-dialog"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    {picks && (
                        <ActionButton
                            variant="link"
                            size="sm"
                            className="mr-auto"
                            icon={<i className="fa-solid fa-arrow-left text-[10px]" aria-hidden="true" />}
                            onClick={() => { setPicked(null); setTried(false); setError(null); }}
                            data-testid="withdraw-repick"
                        >
                            Pick another
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={submitting}>Send request</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not sent" role="alert">{error}</Banner>}
                <Field label={`How much (${unit})`} error={tried && problem ? problem : undefined} hint={`${grouped(available(s))} ${unit} free`}>
                    <TextInput inputMode="numeric" autoComplete="off" value={quantity} onChange={(e) => setQuantity(e.target.value)} data-testid="withdraw-qty" autoFocus />
                </Field>
                <ChoiceCard name="wh-withdraw-reason" legend="What it is for" legendStyle="label" options={REASONS} value={reason} onChange={setReason} columns={2} />
                <Field label="Notes" error={tried && notesProblem ? notesProblem : undefined}>
                    <TextArea rows={2} maxLength={WITHDRAWAL_NOTES_MAX} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={reason === 'other' ? 'What it is for' : 'Anything the officer should know'} data-testid="withdraw-notes" />
                </Field>
            </div>
        </Modal>
    );
}
