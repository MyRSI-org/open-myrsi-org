import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../contexts/DataContext';
import { useNotification } from '../../contexts/NotificationContext';
import { ActionButton, Field, Modal, refusalWords, Select, Switch, TextArea, TextInput } from '../shared/ui';

type Value = string | number | boolean | null;
interface EntryField { key: string; label: string; kind: 'text' | 'long' | 'number' | 'flag' | 'link' | 'picture' | 'choice'; required?: boolean; options?: Array<{ value: string; label: string }> }
interface Entry { id: number; name: string; note: string | null; values: Record<string, Value> }
interface Page { fields: EntryField[]; rows: Entry[]; more: boolean; canAdd: boolean; canMerge: boolean }
type Call = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

const LISTS = [
    ['ships', 'Ships'], ['items', 'Items'], ['commodities', 'Commodities'], ['places', 'Places'], ['item_groups', 'Item groups'],
    ['commodity_groups', 'Commodity groups'], ['market', 'Marketplace categories'],
] as const;
const SEARCH_MS = 300;
/** What goes with an entry that is deleted. */
const deleteWords = (list: string, entry: Entry): string => {
    if (list === 'market') return entry.values.parent_id === null ? 'Its subcategories are deleted too. Affected listings lose their category.' : 'Its listings lose their category.';
    return `It can no longer be selected.${list === 'places' ? ' Deleting a star system deletes every place in it.' : ''} The next update may restore it.`;
};
/** What names the one that goes and is moved, and what is not. */
const JOIN_WORDS: Readonly<Record<string, string>> = {
    ships: 'Hulls, operations and operation templates move to the kept entry. Wiki links to it stop working.',
    items: 'Stock, blueprints and trades move to the kept entry. Open requests for it are closed. Wiki links to it stop working.',
    commodities: 'Stock, blueprints and trades move to the kept entry.',
};

/** The entries of the lists of the game, one list at a time: search, change, delete, and join two that are the same. */
export default function ListEntries() {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const callRef = useRef(rpcAction);
    useEffect(() => { callRef.current = rpcAction; }, [rpcAction]);
    const call = useCallback<Call>((action, payload) => callRef.current(action, payload) as Promise<unknown>, []);
    const [list, setList] = useState('');
    const [search, setSearch] = useState('');
    const [from, setFrom] = useState(0);
    const [readNo, setReadNo] = useState(0);
    const [read, setRead] = useState<{ list: string; page: Page } | null>(null);
    const [failed, setFailed] = useState(false);
    const [open, setOpen] = useState<Entry | 'new' | null>(null);
    const [repairing, setRepairing] = useState(false);
    const [restoring, setRestoring] = useState(false);
    useEffect(() => {
        if (list === '') return undefined;
        let live = true;
        const timer = setTimeout(() => {
            void call('admin:list_entries', { list, search, from }).then(
                (p) => { if (live) { setRead({ list, page: p as Page }); setFailed(false); } },
                () => { if (live) setFailed(true); },
            );
        }, search === '' ? 0 : SEARCH_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [call, list, search, from, readNo]);
    const page = read !== null && read.list === list ? read.page : null;
    const again = () => setReadNo((n) => n + 1);
    const repair = async () => {
        if (!(await confirm({ title: 'Merge duplicate ships?', message: 'Keeps the one in use and moves every hull and seat to it.', confirmText: 'Merge' }))) return;
        setRepairing(true);
        try {
            const r = await call('admin:repair_ships', {}) as { merged: number; failed: number };
            addToast(r.failed > 0 ? `${r.merged} merged, ${r.failed} failed` : r.merged === 0 ? 'No duplicates found' : `${r.merged} merged`, null, '', { variant: r.failed > 0 ? 'error' : 'success' });
            again();
        } catch (e) {
            addToast(refusalWords(e, 'Ships not merged. Try again.'), null, '', { variant: 'error' });
        } finally { setRepairing(false); }
    };
    const restore = async () => {
        if (!(await confirm({ title: 'Restore default categories?', message: 'Adds back missing default categories. Nothing else changes.', confirmText: 'Restore' }))) return;
        setRestoring(true);
        try {
            const { added } = await call('admin:restore_market_categories', {}) as { added: number };
            addToast(added === 0 ? 'No categories missing' : `${added} restored`, null, '', { variant: 'success' });
            again();
        } catch (e) {
            addToast(refusalWords(e, 'Categories not restored. Try again.'), null, '', { variant: 'error' });
        } finally { setRestoring(false); }
    };
    return (
        <div className="flex flex-col gap-3 border-t border-line-2 pt-3" data-testid="list-entries">
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Edit entries">
                    <Select value={list} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setList(e.target.value); setSearch(''); setFrom(0); }}>
                        <option value="">Choose a list</option>
                        {LISTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </Select>
                </Field>
                {list !== '' && (
                    <Field label="Search">
                        <TextInput value={search} maxLength={80} onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setSearch(e.target.value); setFrom(0); }} />
                    </Field>
                )}
            </div>
            {list !== '' && failed && <p role="alert" className="flex items-center gap-3 text-[12.5px] text-risk">Couldn&apos;t load the entries. <ActionButton variant="link" size="sm" onClick={again}>Try again</ActionButton></p>}
            {list !== '' && page === null && !failed && <p className="text-[12.5px] text-mute">Loading</p>}
            {page !== null && (
                <>
                    {page.rows.length === 0 ? <p className="text-[12.5px] text-mute">{search.trim() === '' ? 'No entries' : 'No results'}</p> : (
                        <ul className="flex flex-col">
                            {page.rows.map((row) => (
                                <li key={row.id} className="flex items-center gap-3 border-b border-line-2 py-1.5 last:border-b-0">
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-[13px] font-semibold text-ink">{row.name}</span>
                                        {row.note !== null && <span className="block truncate text-[12px] text-mute">{row.note}</span>}
                                    </span>
                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" aria-label={`Edit ${row.name}`} onClick={() => setOpen(row)}>Edit</ActionButton>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="flex flex-wrap gap-2.5">
                        {from > 0 && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setFrom(Math.max(0, from - 25))}>Previous</ActionButton>}
                        {page.more && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setFrom(from + 25)}>Next</ActionButton>}
                        {page.canAdd && <ActionButton size="sm" className="max-md:min-h-11" onClick={() => setOpen('new')}>Add category</ActionButton>}
                        {list === 'ships' && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={repairing} onClick={() => { void repair(); }}>Merge duplicate ships</ActionButton>}
                        {list === 'market' && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={restoring} onClick={() => { void restore(); }}>Restore default categories</ActionButton>}
                    </div>
                </>
            )}
            {open !== null && page !== null && (
                <EntryDialog key={open === 'new' ? 'new' : open.id} list={list} page={page} entry={open === 'new' ? null : open} call={call} onClose={() => setOpen(null)} onDone={(words) => { setOpen(null); addToast(words, null, '', { variant: 'success' }); again(); }} />
            )}
        </div>
    );
}

const start = (fields: EntryField[], entry: Entry | null): Record<string, Value> => Object.fromEntries(fields.map((f) => {
    const v = entry?.values[f.key] ?? null;
    if (f.kind === 'flag') return [f.key, entry === null ? f.key === 'active' : v === true];
    return [f.key, v === null ? (entry === null && f.required && f.options ? f.options[0]?.value ?? '' : '') : String(v)];
}));

function EntryDialog({ list, page, entry, call, onClose, onDone }: { list: string; page: Page; entry: Entry | null; call: Call; onClose: () => void; onDone: (words: string) => void }) {
    const { confirm } = useNotification();
    const [first] = useState(() => start(page.fields, entry));
    const [values, setValues] = useState(first);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [other, setOther] = useState('');
    const [found, setFound] = useState<Entry[]>([]);
    const changed = page.fields.filter((f) => values[f.key] !== first[f.key]);
    const set = (key: string, v: Value) => { setValues((now) => ({ ...now, [key]: v })); setRefusal(null); };
    const act = async (action: string, payload: Record<string, unknown>, done: string, failed: string) => {
        setBusy(true);
        setRefusal(null);
        try { await call(action, { list, ...payload }); onDone(done); } catch (e) { setRefusal(refusalWords(e, failed)); setBusy(false); }
    };
    const save = () => {
        const sent: Record<string, Value> = {};
        for (const f of entry === null ? page.fields : changed) {
            const v = values[f.key];
            sent[f.key] = f.kind === 'flag' ? v : v === '' ? null : f.kind === 'number' ? Number(v) : v;
        }
        void act('admin:save_list_entry', { ...(entry === null ? {} : { id: entry.id }), values: sent }, 'Saved', 'Not saved. Try again.');
    };
    const remove = async () => {
        if (entry !== null && await confirm({ title: `Delete ${entry.name}?`, message: deleteWords(list, entry), confirmText: 'Delete', variant: 'danger' })) await act('admin:delete_list_entry', { id: entry.id }, 'Deleted', 'Not deleted. Try again.');
    };
    const look = async () => {
        try { setFound(((await call('admin:list_entries', { list, search: other })) as Page).rows.filter((r) => r.id !== entry?.id)); setRefusal(null); } catch (e) { setRefusal(refusalWords(e, 'Search failed. Try again.')); }
    };
    const join = async (keep: Entry) => {
        if (entry !== null && await confirm({ title: `Merge into ${keep.name}?`, message: `${entry.name} is deleted. ${JOIN_WORDS[list] ?? ''}`, confirmText: 'Merge', variant: 'danger' })) await act('admin:merge_list_entries', { id: entry.id, keepId: keep.id }, 'Merged', 'Not merged. Try again.');
    };
    return (
        <Modal
            open onClose={onClose} busy={busy} dirty={changed.length > 0} refusal={refusal} title={entry?.name ?? 'Add category'}
            confirmDiscard={() => confirm({ title: 'Discard changes?', message: 'Your changes will be lost.', confirmText: 'Discard', variant: 'danger' })}
            onSubmit={save}
            footer={(
                <>
                    {entry !== null && <ActionButton variant="danger" className="mr-auto" disabled={busy} onClick={() => { void remove(); }}>Delete</ActionButton>}
                    <ActionButton variant="ghost" disabled={busy} onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy} disabled={entry !== null && changed.length === 0}>Save</ActionButton>
                </>
            )}
        >
            <div className="grid gap-4 sm:grid-cols-2">
                {page.fields.map((f) => {
                    const v = values[f.key];
                    if (f.kind === 'flag') return <Switch key={f.key} label={f.label} checked={v === true} onChange={(next) => set(f.key, next)} />;
                    const text = String(v ?? '');
                    return (
                        <Field key={f.key} label={f.label} required={f.required} className={f.kind === 'long' || f.kind === 'link' || f.kind === 'picture' ? 'sm:col-span-2' : undefined}>
                            {f.kind === 'long' ? <TextArea rows={4} maxLength={4000} value={text} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => set(f.key, e.target.value)} />
                                : f.kind === 'choice' ? (
                                    <Select value={text} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => set(f.key, e.target.value)}>
                                        {!f.required && <option value="">None</option>}
                                        {(f.options ?? []).filter((o) => f.key !== 'parent_id' || o.value !== String(entry?.id)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                    </Select>
                                ) : <TextInput type={f.kind === 'number' ? 'number' : 'text'} step="any" value={text} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(f.key, e.target.value)} />}
                        </Field>
                    );
                })}
            </div>
            {entry !== null && page.canMerge && (
                <div className="mt-5 flex flex-col gap-2.5 border-t border-line-2 pt-4">
                    <Field label="Merge into another entry" hint="Search for the entry to keep.">
                        <div className="flex gap-2.5">
                            <TextInput value={other} maxLength={80} aria-label="Entry to keep" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setOther(e.target.value)} />
                            <ActionButton variant="ghost" disabled={busy || other.trim() === ''} onClick={() => { void look(); }}>Search</ActionButton>
                        </div>
                    </Field>
                    {found.slice(0, 8).map((r) => (
                        <div key={r.id} className="flex items-center gap-3">
                            <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{r.name}{r.note === null ? '' : ` · ${r.note}`}</span>
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void join(r); }}>{`Merge into ${r.name}`}</ActionButton>
                        </div>
                    ))}
                </div>
            )}
        </Modal>
    );
}
