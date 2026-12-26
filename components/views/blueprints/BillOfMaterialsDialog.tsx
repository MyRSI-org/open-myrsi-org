import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Banner, Chip, Modal, SkeletonRows, StatusChip, TextInput } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { BILL_LINES_MAX, type BillLineView } from '../../../lib/blueprintMaterials';
import type { Blueprint } from '../../../types';
import { billPayload, draftChanged, draftOf, hitsOf, quantityProblem, searchableCatalogues, withHit, type CatalogueHit, type DraftLine } from './billEditorModel';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

type Load = { state: 'loading' } | { state: 'ready'; stored: DraftLine[] } | { state: 'failed' };

const errWords = (err: unknown): string | null => (err instanceof Error && err.message ? err.message : null);

/** The stored bill's answer checked before it is drawn. */
function landBill(raw: unknown): BillLineView[] | null {
    const r = raw as { lines?: unknown } | null;
    return r && Array.isArray(r.lines) ? r.lines as BillLineView[] : null;
}

/**
 * A blueprint's bill of materials, edited by its owner or a blueprint:manage holder (`blueprint:set_materials`, the
 * writer's own gate; the Registry offers it to them alone). Catalogue lines only: an armoury item (the org's or the
 * platform's) or a platform commodity in SCU, each once, 1 to 1,000,000 of it, at most 30; the draft is checked by the
 * writer's own rule before it is sent, and the server's words are said when it refuses. The stored bill is read for the
 * editor (`blueprint:get_materials`, no stock figures); a line is found through the catalogue the viewer may search (items
 * on qm:view with Quartermaster on, commodities on warehouse:view with Warehouse on).
 */
export default function BillOfMaterialsDialog({ blueprint, onClose }: { blueprint: Blueprint; onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction, orgMeta } = useData();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const [nonce, setNonce] = useState(0);
    // Each answer is held under the ask it answers, so a stale one is never drawn after Try again.
    const key = `${blueprint.id}|${nonce}`;
    const [got, setGot] = useState<{ key: string; load: Load } | null>(null);
    useEffect(() => {
        let gone = false;
        rpcAction('blueprint:get_materials', { blueprintId: blueprint.id }).then(
            (raw: unknown) => { if (!gone) { const lines = landBill(raw); setGot({ key, load: lines ? { state: 'ready', stored: draftOf(lines) } : { state: 'failed' } }); } },
            () => { if (!gone) setGot({ key, load: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, blueprint.id, key]);
    const load: Load = got?.key === key ? got.load : { state: 'loading' };

    const [draft, setDraft] = useState<DraftLine[] | null>(null);
    const stored = load.state === 'ready' ? load.stored : null;
    const lines = draft ?? stored ?? [];
    const changed = stored !== null && draftChanged(lines, stored);

    const can = searchableCatalogues(hasPermission, orgMeta?.features as Parameters<typeof searchableCatalogues>[1]);
    const [query, setQuery] = useState('');
    const q = useDebouncedValue(query.trim(), 250);
    const [hits, setHits] = useState<{ q: string; hits: CatalogueHit[]; failed: boolean } | null>(null);
    useEffect(() => {
        if (q.length < 2 || (!can.items && !can.commodities)) return undefined;
        let gone = false;
        const reads: Promise<CatalogueHit[]>[] = [];
        if (can.items) reads.push(rpcAction('qm:search_catalog', { query: q, source: 'both', limit: 8 }).then((raw: unknown) => hitsOf('item', raw)));
        if (can.commodities) reads.push(rpcAction('warehouse:search_catalog', { query: q, source: 'platform', limit: 8 }).then((raw: unknown) => hitsOf('commodity', raw)));
        Promise.all(reads).then(
            (found) => { if (!gone) setHits({ q, hits: found.flat(), failed: false }); },
            () => { if (!gone) setHits({ q, hits: [], failed: true }); },
        );
        return () => { gone = true; };
    }, [q, can.items, can.commodities, rpcAction]);
    const shownHits = hits && hits.q === q && q.length >= 2 ? hits : null;
    const onBill = new Set(lines.map((l) => l.key));

    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const sendingRef = useRef(false);
    const checked = billPayload(lines);

    const edit = (next: DraftLine[]) => { setDraft(next); setRefusal(null); };
    const save = async () => {
        setTried(true);
        if (!checked.ok || sendingRef.current || stored === null) return;
        sendingRef.current = true;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('blueprint:set_materials', { blueprintId: blueprint.id, lines: checked.lines });
            addToast('Bill of materials saved', null, '', { variant: 'success', description: blueprint.itemName });
            onClose();
        } catch (err) {
            setRefusal(errWords(err) ?? 'The bill was not saved.');
        } finally {
            sendingRef.current = false;
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            eyebrow={blueprint.itemName}
            title="Bill of materials"
            size="standard"
            dirty={changed}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            data-testid="bill-of-materials"
            footer={load.state === 'ready' ? (
                <div className="flex w-full justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={busy} disabled={!changed}>Save the bill</ActionButton>
                </div>
            ) : undefined}
        >
            {load.state === 'loading' && <SkeletonRows rows={3} bar="h-11 rounded-[8px]" label="Reading the bill" delay={SKELETON_DELAY_MS} />}
            {load.state === 'failed' && (
                <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="bill-unavailable">
                    <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                    <span className="text-[13px] text-mute">{"Couldn't read the bill."}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setNonce((v) => v + 1)}>Try again</ActionButton>
                </div>
            )}
            {load.state === 'ready' && (
                <div className="flex flex-col gap-4">
                    <p className="text-[13px] text-ink-2">What one build uses. Each craft is checked against the warehouse and armoury before it starts.</p>
                    {refusal && <Banner tone="risk" variant="boxed" title="Not saved" role="alert">{refusal}</Banner>}
                    {tried && !checked.ok && <p role="alert" className="text-[12.5px] text-risk" data-testid="bill-problem">{checked.words}</p>}

                    {lines.length === 0 ? (
                        <p className="rounded-[11px] border border-dashed border-line-strong px-3.5 py-3 text-[13px] text-mute" data-testid="bill-empty">No materials yet.</p>
                    ) : (
                        <ul className="flex flex-col divide-y divide-line-2 rounded-[11px] border border-line" data-testid="bill-lines">
                            {lines.map((l, i) => {
                                const problem = quantityProblem(l.quantity);
                                return (
                                    <li key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5" data-testid="bill-line">
                                        <span className="min-w-0 flex-1 basis-40 text-[13px] font-semibold text-ink">{l.name}</span>
                                        <Chip tone="neutral" size="sm">{l.platformCommodityId != null ? 'Commodity' : 'Item'}</Chip>
                                        <label className="flex items-center gap-2 text-[12px] text-mute">
                                            <span className="sr-only">{`Quantity of ${l.name}`}</span>
                                            <span className="w-24">
                                                <TextInput
                                                    inputMode="numeric"
                                                    autoComplete="off"
                                                    value={l.quantity}
                                                    aria-invalid={problem !== null || undefined}
                                                    onChange={(e) => edit(lines.map((d, j) => (j === i ? { ...d, quantity: e.target.value } : d)))}
                                                    className="tabular-nums"
                                                />
                                            </span>
                                            <span aria-hidden="true">{l.unit ?? 'each'}</span>
                                        </label>
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" aria-label={`Remove ${l.name}`} onClick={() => edit(lines.filter((_, j) => j !== i))}>Remove</ActionButton>
                                        {problem && <p className="basis-full text-[12px] text-risk">{problem}</p>}
                                    </li>
                                );
                            })}
                        </ul>
                    )}

                    {can.items || can.commodities ? (
                        lines.length >= BILL_LINES_MAX ? (
                            <p className="text-[12px] text-mute">{`A bill has at most ${BILL_LINES_MAX} lines.`}</p>
                        ) : (
                            <div className="flex flex-col gap-2">
                                <label className="flex flex-col gap-1.5">
                                    <span className="text-[12px] font-semibold text-ink-2">Add a material</span>
                                    <TextInput type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={can.items && can.commodities ? 'Search items and commodities' : can.items ? 'Search the armoury catalogue' : 'Search commodities'} data-testid="bill-search" />
                                </label>
                                {shownHits?.failed && <p role="status" className="text-[12px] text-mute">{"Couldn't search the catalogue."}</p>}
                                {shownHits && !shownHits.failed && shownHits.hits.length === 0 && <p className="text-[12px] text-mute">Nothing in the catalogue matches.</p>}
                                {shownHits && shownHits.hits.length > 0 && (
                                    <ul className="flex flex-col rounded-[11px] border border-line" data-testid="bill-hits">
                                        {shownHits.hits.map((h) => {
                                            const there = onBill.has(`${h.kind}:${h.id}`);
                                            return (
                                                <li key={`${h.kind}:${h.id}`} className="border-b border-line-2 last:border-b-0">
                                                    {there ? (
                                                        <p className="flex items-center gap-2 px-3.5 py-2 text-[13px] text-mute">{h.name}<span className="text-[11px]">On the bill</span></p>
                                                    ) : (
                                                        <button type="button" className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[13px] text-ink hover:bg-ghost max-md:min-h-11 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" onClick={() => { edit(withHit(lines, h)); setQuery(''); }}>
                                                            <i className="fa-solid fa-plus text-[10px] text-accent" aria-hidden="true" />
                                                            <span className="min-w-0 flex-1">{h.name}</span>
                                                            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">{h.kind === 'commodity' ? 'Commodity' : 'Item'}</span>
                                                        </button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </div>
                        )
                    ) : (
                        <p className="text-[12px] text-mute" data-testid="bill-no-catalogue">A material is added from the armoury or warehouse catalogue, which your role does not read here.</p>
                    )}
                </div>
            )}
        </Modal>
    );
}
