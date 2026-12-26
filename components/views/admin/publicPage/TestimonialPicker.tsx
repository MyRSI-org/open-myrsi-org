import React, { useCallback, useEffect, useState } from 'react';
import { useConfig } from '../../../../contexts/ConfigContext';
import type { TestimonialCandidate } from '../../../../types';
import { ActionButton, Modal, MonoLabel, SkeletonRows, TextInput } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { MAX_TESTIMONIALS, truncate } from './publicPageForm';

// The tab's own pieces, out of the tab file so react-refresh sees one component per module.

export const Stars: React.FC<{ n: number }> = ({ n }) => (
    <span className="text-accent text-xs" aria-label={`${n} out of 5 stars`}>
        {Array.from({ length: 5 }, (_, i) => (
            <i key={i} className={`fa-solid fa-star ${i < n ? '' : 'opacity-25'} mr-0.5`} aria-hidden="true" />
        ))}
    </span>
);

const PAGE = 20;

/**
 * WHAT CLIENTS SAY — the picker. The candidates are the org's rated requests with written
 * feedback (`admin:list_testimonial_candidates`); every preview here is already what a visitor
 * would read — no client names, ever. At most six featured.
 */
const TestimonialPicker: React.FC<{
    currentIds: string[];
    onAdd: (picked: TestimonialCandidate) => void;
    onClose: () => void;
}> = ({ currentIds, onAdd, onClose }) => {
    const { listTestimonialCandidates } = useConfig();
    const [items, setItems] = useState<TestimonialCandidate[]>([]);
    const [total, setTotal] = useState(0);
    const [search, setSearch] = useState('');
    const [offset, setOffset] = useState(0);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);

    const load = useCallback(async (nextOffset: number, searchTerm: string) => {
        // A page turn or a search takes the last page's cards off, so the wait stands in their place.
        setItems([]);
        setLoading(true);
        setLoadError(null);
        try {
            const res = await listTestimonialCandidates({ search: searchTerm, limit: PAGE, offset: nextOffset });
            setItems(res.items || []);
            setTotal(res.total || 0);
        } catch (e) {
            setItems([]);
            setTotal(0);
            setLoadError(e instanceof Error && e.message ? e.message : 'Failed to load testimonials.');
        } finally {
            setLoading(false);
        }
    }, [listTestimonialCandidates]);

    useEffect(() => {
        // IIFE so load's setState isn't synchronous in the effect body.
        void (async () => { await load(0, ''); })();
    }, [load]);

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault();
        setOffset(0);
        void load(0, search);
    };

    const current = new Set(currentIds);
    const remaining = MAX_TESTIMONIALS - currentIds.length;

    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            eyebrow="What clients say"
            title="Pick testimonials"
            consequence={`${remaining} of ${MAX_TESTIMONIALS} slots remaining · previews are what visitors will see, with no client names.`}
            footer={(
                <>
                    <span className="text-[12px] text-mute mr-auto">{total} candidates</span>
                    <ActionButton variant="ghost" disabled={offset === 0 || loading} onClick={() => { const n = Math.max(0, offset - PAGE); setOffset(n); void load(n, search); }}>Prev</ActionButton>
                    <ActionButton variant="ghost" disabled={offset + PAGE >= total || loading} onClick={() => { const n = offset + PAGE; setOffset(n); void load(n, search); }}>Next</ActionButton>
                    <ActionButton variant="ghost" onClick={onClose}>Done</ActionButton>
                </>
            )}
        >
            <form onSubmit={handleSearch} className="flex gap-2 mb-4">
                <TextInput
                    type="search"
                    inputMode="search"
                    autoComplete="off"
                    aria-label="Search feedback text"
                    placeholder="Search feedback text…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                />
                <ActionButton type="submit" variant="ghost">Search</ActionButton>
            </form>
            <div className="max-h-[50vh] overflow-y-auto flex flex-col gap-2">
                {loading && items.length === 0 && <SkeletonRows rows={3} bar="h-20 rounded-lg" label="Loading testimonials" delay={SKELETON_DELAY_MS} className="py-6" />}
                {!loading && loadError && <p role="alert" className="text-risk text-[13px] text-center py-6">{loadError}</p>}
                {!loading && !loadError && items.length === 0 && (
                    <p className="text-mute text-[13px] text-center py-6">No rated service requests with written feedback yet.</p>
                )}
                {items.map((t) => {
                    const isSelected = current.has(t.id);
                    const isFull = remaining <= 0;
                    const disabled = isSelected || isFull;
                    return (
                        <div key={t.id} className={`p-3 rounded-lg border ${isSelected ? 'border-accent-line bg-accent-soft' : 'border-line bg-well'}`}>
                            <div className="flex items-start justify-between gap-3">
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 mb-1">
                                        <Stars n={t.rating} />
                                        <MonoLabel size="xs" tone="mute">{t.serviceType}</MonoLabel>
                                        <MonoLabel size="xs" tone="faint">{t.ratedAt}</MonoLabel>
                                    </div>
                                    <p className="text-[13px] text-ink-2 leading-relaxed wrap-break-word">{truncate(t.quote, 240)}</p>
                                </div>
                                <ActionButton variant="ghost" size="sm" disabled={disabled} onClick={() => onAdd(t)}>
                                    {isSelected ? 'Added' : isFull ? 'Full' : 'Add'}
                                </ActionButton>
                            </div>
                        </div>
                    );
                })}
            </div>
        </Modal>
    );
};

export default TestimonialPicker;
