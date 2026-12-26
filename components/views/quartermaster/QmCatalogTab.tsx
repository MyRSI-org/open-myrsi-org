import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, FilterBar, ImageField, Pager, usePagedRows, usePageSize } from '../../shared/ui';
import Field, { Select, TextInput } from '../../shared/ui/surface/Field';
import { cx } from '../../shared/ui/surface/cx';
import { useData } from '../../../contexts/DataContext';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { withViewTransition } from '../../../lib/motion';
import { safeExternalHref } from '../../../lib/linkUrl';
import type { QmCatalogItem, QmCatalogCategory } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import type { QmCatalogStatus } from '../../../contexts/QuartermasterContext';
import { PanelLoading, PanelUnavailable } from '../logistics/HubPanel';
import { TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { platformFacet } from '../logistics/platformFacet';
import { CATEGORY_LABEL } from './qmModel';
import KitItemEditor, { KIT_ITEM_NAME_MAX } from './KitItemEditor';

const CATEGORY_OPTIONS: QmCatalogCategory[] = ['weapon', 'armor', 'component', 'consumable', 'misc'];
// The acts track holds Edit and Delete (qm:admin) side by side.
const ROW_GRID = '@min-[48rem]:grid-cols-[minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,1fr)_6rem_4.75rem]';

interface Props {
    /** The org's own items (listCatalog returns no platform rows); the platform's are reached by the search. */
    catalog: QmCatalogItem[];
    /** Whether that list has landed: an empty one is "none yet", and nothing matches, only then. */
    status: QmCatalogStatus;
    canAdmin: boolean;
    onRefresh: () => void;
    /** Read the list again after a read that failed. */
    onRetry: () => void;
    /** The add form is open (the header's Add an item, qm:admin). */
    adding: boolean;
    onAdding: (open: boolean) => void;
}

const categoryWord = (c: string) => CATEGORY_LABEL[c as QmCatalogCategory] ?? c;

/**
 * Quartermaster › Catalogue: the org's own kit items on the kit FilterBar (the search, the Platform facet that both
 * catalogues wear), one divided panel of rows, and the platform's matches under it when the search reaches there. qm:admin
 * adds (the header's Add an item), edits in the row and deletes the org's items; platform rows are read-only here.
 */
export default function QmCatalogTab({ catalog, status, canAdmin, onRefresh, onRetry, adding, onAdding }: Props) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();

    const [newName, setNewName] = useState('');
    const [newCategory, setNewCategory] = useState<QmCatalogCategory>('weapon');
    const [newSubcategory, setNewSubcategory] = useState('');
    const [newThumbnailUrl, setNewThumbnailUrl] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    // The org row open in its editor (one at a time).
    const [editingId, setEditingId] = useState<number | null>(null);

    const [search, setSearch] = useState('');
    const [includePlatform, setIncludePlatform] = useState(false);
    const debouncedSearch = useDebouncedValue(search.trim(), 300);

    // The platform's matches, read only while the facet is set AND something is typed.
    const [platformResults, setPlatformResults] = useState<QmCatalogItem[]>([]);
    const [searchLoading, setSearchLoading] = useState(false);
    const [searchError, setSearchError] = useState<string | null>(null);
    const requestSeqRef = useRef(0);

    // A new scope or query moves the request state during render, so the effect below never sets state in its body.
    const searchKey = `${String(includePlatform)}|${debouncedSearch}`;
    const [prevSearchKey, setPrevSearchKey] = useState(searchKey);
    if (searchKey !== prevSearchKey) {
        setPrevSearchKey(searchKey);
        if (!includePlatform || !debouncedSearch) {
            setPlatformResults([]);
            setSearchLoading(false);
            setSearchError(null);
        } else {
            setSearchLoading(true);
            setSearchError(null);
        }
    }

    useEffect(() => {
        if (!includePlatform || !debouncedSearch) return;
        const seq = ++requestSeqRef.current;
        rpcAction('qm:search_catalog', { query: debouncedSearch, source: 'platform', limit: 100 })
            .then((rows: unknown) => {
                if (seq !== requestSeqRef.current) return;
                setPlatformResults(Array.isArray(rows) ? rows as QmCatalogItem[] : []);
            })
            .catch((err: unknown) => {
                if (seq !== requestSeqRef.current) return;
                setSearchError(err instanceof Error ? err.message : "The search didn't run.");
                setPlatformResults([]);
            })
            .finally(() => {
                if (seq === requestSeqRef.current) setSearchLoading(false);
            });
    }, [debouncedSearch, includePlatform, rpcAction]);

    const shown = useMemo(() => {
        const q = debouncedSearch.toLowerCase();
        const rows = q
            ? catalog.filter((c) => c.name.toLowerCase().includes(q) || (c.subcategory || '').toLowerCase().includes(q))
            : catalog;
        return [...rows].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    }, [catalog, debouncedSearch]);

    const createItem = async () => {
        const name = newName.trim();
        if (!name || submitting) return;
        setSubmitting(true);
        try {
            await rpcAction('qm:create_catalog_item', {
                name,
                category: newCategory,
                subcategory: newSubcategory.trim() || undefined,
                thumbnailUrl: newThumbnailUrl || undefined,
            });
            addToast('Item added', null, '', { variant: 'success', description: name });
            setNewName('');
            setNewSubcategory('');
            setNewThumbnailUrl(null);
            onAdding(false);
            onRefresh();
        } catch (err) {
            addToast("Couldn't add the item", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setSubmitting(false);
        }
    };

    const removeItem = async (item: QmCatalogItem) => {
        const ok = await confirm({
            title: `Delete ${item.name}?`,
            message: 'Kit lines that use this item lose the link but keep their own name and history.',
            confirmText: 'Delete',
            variant: 'warning',
        });
        if (!ok) return;
        try {
            await rpcAction('qm:delete_catalog_item', { catalogId: item.id });
            addToast('Item deleted', null, '', { variant: 'success', description: item.name });
            onRefresh();
        } catch (err) {
            addToast("Couldn't delete the item", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        }
    };

    const [per, setPer] = usePageSize('quartermaster.catalogue');
    const paged = usePagedRows(shown, per, debouncedSearch);
    const listRef = useRef<HTMLHeadingElement>(null);
    const searching = includePlatform && debouncedSearch !== '';
    const clearAll = () => withViewTransition(() => { setSearch(''); setIncludePlatform(false); });

    return (
        <>
            {adding && canAdmin && (
                <section aria-label="Add an item" className="lg-panel lg-rise flex flex-col gap-4 rounded-[13px] border border-accent-line bg-panel px-5 py-5" data-testid="qm-catalogue-add">
                    <div className="grid grid-cols-1 gap-4 @min-[36rem]:grid-cols-3">
                        <Field label="Name" required className="@min-[36rem]:col-span-2">
                            <TextInput value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="P4-AR rifle" maxLength={KIT_ITEM_NAME_MAX} />
                        </Field>
                        <Field label="Category">
                            <Select value={newCategory} onChange={(e) => setNewCategory(e.target.value as QmCatalogCategory)}>
                                {CATEGORY_OPTIONS.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
                            </Select>
                        </Field>
                    </div>
                    <Field label="Type" hint="Optional: Rifle, Heavy armour">
                        <TextInput value={newSubcategory} onChange={(e) => setNewSubcategory(e.target.value)} maxLength={80} />
                    </Field>
                    <ImageField label="Picture" hint="Optional" feature="quartermaster" preview="square" value={newThumbnailUrl} onChange={setNewThumbnailUrl} />
                    <div className="flex flex-wrap justify-end gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => onAdding(false)} className={TOOL_BUTTON}>Cancel</ActionButton>
                        <ActionButton variant="primary" size="sm" loading={submitting} disabled={!newName.trim()} onClick={() => { void createItem(); }} className={TOOL_BUTTON}>Add the item</ActionButton>
                    </div>
                </section>
            )}
            <FilterBar
                label="Filter the catalogue"
                search={{ value: search, onChange: setSearch, placeholder: 'Search by name or type', label: 'Search the catalogue' }}
                facets={[platformFacet(includePlatform, setIncludePlatform)]}
                count={status === 'ready' && debouncedSearch && (paged.pages > 1 || shown.length !== catalog.length) ? { shown: shown.length, total: catalog.length, noun: 'items', nounOne: 'item' } : undefined}
                onClearAll={clearAll}
            />
            <div className="flex min-w-0 flex-col">
            <section aria-label="The org's items" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" data-testid="qm-catalogue-table">
                <h2 ref={listRef} tabIndex={-1} className="sr-only">The org&apos;s items</h2>
                <div aria-hidden="true" className={cx('hidden @min-[48rem]:grid gap-4 px-5 py-2.5 border-b border-line-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint', ROW_GRID)}>
                    <span>Item</span><span>Category</span><span>Type</span><span>Source</span><span />
                </div>
                {status === 'loading' ? (
                    <PanelLoading label="Reading the org's items" />
                ) : status === 'error' ? (
                    <PanelUnavailable what="the org's items" onRetry={onRetry} />
                ) : catalog.length === 0 && !debouncedSearch ? (
                    <div className="flex flex-wrap items-center gap-3 px-5 py-5">
                        <p className="text-[13px] text-mute">No items of the org&apos;s own yet.</p>
                        {canAdmin && <ActionButton variant="link" size="sm" onClick={() => onAdding(true)}>Add an item</ActionButton>}
                    </div>
                ) : shown.length === 0 ? (
                    <div className="flex flex-wrap items-center gap-3 px-5 py-5">
                        <p className="text-[13px] text-mute">None of the org&apos;s items match.</p>
                        {!includePlatform && <ActionButton variant="link" size="sm" onClick={() => withViewTransition(() => setIncludePlatform(true))}>Search the game catalogue too</ActionButton>}
                    </div>
                ) : (
                    <ul className="divide-y divide-line-2">
                        {paged.rows.map((item, i) => (
                            <ItemRow key={`org-${item.id}`} item={item} index={i} source="org" onDelete={canAdmin ? () => { void removeItem(item); } : undefined}
                                editing={canAdmin && editingId === item.id}
                                onEdit={canAdmin ? () => withViewTransition(() => setEditingId((id) => (id === item.id ? null : item.id))) : undefined}
                                editor={<KitItemEditor item={item} onChanged={onRefresh} onClose={() => withViewTransition(() => setEditingId(null))} />} />
                        ))}
                    </ul>
                )}
            </section>
            {status === 'ready' && shown.length > 0 && (
                <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="items" nounOne="item" order="by category" focusRef={listRef}
                    size={per} onSize={setPer} label="Catalogue pages" onPage={(n) => withViewTransition(() => paged.setPage(n))} />
            )}
            </div>
            {searching && (
                <section aria-label="From the game catalogue" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" data-testid="qm-catalogue-platform">
                    <p className="flex items-center gap-2 border-b border-line-2 px-5 py-2.5 text-[12.5px] font-medium text-ink-2">
                        <i aria-hidden="true" className="fa-solid fa-globe text-[11px] text-dim" />
                        From the game catalogue
                        {searchLoading && <i aria-hidden="true" className="fa-solid fa-spinner animate-spin text-[11px] text-dim" />}
                    </p>
                    {searchError && <p role="alert" className="px-5 py-4 text-[13px] text-risk">{searchError}</p>}
                    {!searchLoading && !searchError && platformResults.length === 0 && <p className="px-5 py-4 text-[13px] text-mute">Nothing in the game catalogue matches.</p>}
                    {platformResults.length > 0 && (
                        <ul className="divide-y divide-line-2">
                            {platformResults.map((item, i) => <ItemRow key={`platform-${item.id}`} item={item} index={i} source="platform" />)}
                        </ul>
                    )}
                </section>
            )}
        </>
    );
}

function ItemRow({ item, index, source, onDelete, onEdit, editing = false, editor }: {
    item: QmCatalogItem;
    index: number;
    source: 'org' | 'platform';
    onDelete?: () => void;
    /** Opens the row's editor (an org row, qm:admin); a platform row has none. */
    onEdit?: () => void;
    editing?: boolean;
    editor?: React.ReactNode;
}) {
    const maker = [item.companyName, item.sizeLabel].filter(Boolean).join(' · ');
    const wiki = safeExternalHref(item.wikiUrl);
    const narrow = [categoryWord(item.category), item.subcategory].filter(Boolean).join(' · ');
    return (
        <li className={cx('lg-rise grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-5 py-3 items-center transition-colors hover:bg-well/40', ROW_GRID)}
            style={{ '--i': Math.min(index, 12) } as React.CSSProperties}>
            <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-ink break-words">{item.name}</p>
                {(narrow || maker) && (
                    <p className="text-[11.5px] text-dim break-words">
                        <span className="@min-[48rem]:hidden">{narrow}{narrow && maker ? ' · ' : ''}</span>
                        {maker}
                    </p>
                )}
                {wiki && <ActionButton variant="link" size="sm" href={wiki} target="_blank" aria-label={`Open the wiki for ${item.name}`}>Open the wiki</ActionButton>}
            </div>
            <span className="hidden @min-[48rem]:block text-[12.5px] text-ink-2">{categoryWord(item.category)}</span>
            <span className="hidden @min-[48rem]:block min-w-0 text-[12.5px] text-dim break-words">{item.subcategory || 'No type'}</span>
            <span className="hidden @min-[48rem]:block"><Chip tone="neutral" size="sm">{source === 'org' ? 'Org' : 'Game'}</Chip></span>
            <span className="flex justify-end gap-1">
                {onEdit && (
                    <button type="button" onClick={onEdit} aria-label={`Edit ${item.name}`} aria-expanded={editing}
                        className={cx('inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg transition-colors duration-150 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line', editing ? 'text-accent' : 'text-dim')}>
                        <i aria-hidden="true" className="fa-solid fa-pen text-[12px]" />
                    </button>
                )}
                {onDelete && (
                    <button type="button" onClick={onDelete} aria-label={`Delete ${item.name}`}
                        className="inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg text-dim transition-colors duration-150 hover:bg-risk/10 hover:text-risk outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                        <i aria-hidden="true" className="fa-solid fa-trash text-[12px]" />
                    </button>
                )}
            </span>
            {editing && editor && <div className="col-span-full">{editor}</div>}
        </li>
    );
}
