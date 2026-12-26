import React, { useEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { BUYER_SUPPLIES_NOTE_MAX, LEAD_TIME_DAYS_MAX, LEAD_TIME_DAYS_MIN, BUILD_CAPACITY_MAX, BUILD_CAPACITY_MIN } from '../../../../lib/marketplace';
import type { Blueprint, PlatformLocation, QmInventoryItem, TreasuryAccount, WarehouseStock } from '../../../../types';
import { ActionButton, Field, Select, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import CatalogueSearch from '../../logistics/places/CatalogueSearch';
import { fetchRegistry } from '../../logistics/logisticsReads';
import { MarketSkeleton, MarketUnavailable } from '../shared/marketParts';
import { count } from '../shared/marketWords';
import { PICK_LINES_MAX, armouryLineOf, warehouseLineOf, type PickLine } from './listSomethingModel';

/**
 * The org's side of List something (Marketplace 1d, 1e): the stock picked with on hand, held and free (a line with nothing
 * free drawn Blocked with why, the level named where it stops it; no control on it, so nothing is offered that the writer
 * would refuse), what we build with its terms, the account it pays into (the org's default pre-filled), and the catalogue
 * place. Each read is the store's own (`warehouse:list_stock`, `qm:list_inventory`, `blueprint:list_registry`,
 * `finance:list_accounts`), asked only once its choice is open; a read that fails says so in words.
 */

type Read<T> = { state: 'loading' } | { state: 'ok'; rows: T[]; cut: boolean } | { state: 'unavailable' };

function useRead<T>(read: () => Promise<{ rows: T[]; cut: boolean }>, key: string): [Read<T>, () => void] {
    const [nonce, setNonce] = useState(0);
    const asked = `${key}|${nonce}`;
    // The answer is held with the read it answers; any other read is still loading (no state set in the effect's body).
    const [held, setHeld] = useState<{ asked: string; read: Read<T> } | null>(null);
    const readRef = useRef(read);
    useEffect(() => { readRef.current = read; });
    useEffect(() => {
        let gone = false;
        readRef.current().then(
            (r) => { if (!gone) setHeld({ asked, read: { state: 'ok', ...r } }); },
            () => { if (!gone) setHeld({ asked, read: { state: 'unavailable' } }); },
        );
        return () => { gone = true; };
    }, [asked]);
    return [held !== null && held.asked === asked ? held.read : { state: 'loading' }, () => setNonce((n) => n + 1)];
}

/** Pick the stock: the warehouse's lines or the armoury's, each with on hand, held and free; a blocked line says why. */
export function StockPicker({ source, value, onPick }: { source: 'stock' | 'armoury'; value: number | null; onPick: (line: PickLine) => void }) {
    const { rpcAction } = useData();
    const [lines, retry] = useRead<PickLine>(async () => {
        const raw = source === 'stock'
            ? await rpcAction('warehouse:list_stock', { limit: PICK_LINES_MAX })
            : await rpcAction('qm:list_inventory', { limit: PICK_LINES_MAX });
        if (!Array.isArray(raw)) throw new Error('not the read');
        const rows = source === 'stock' ? (raw as WarehouseStock[]).map(warehouseLineOf) : (raw as QmInventoryItem[]).map(armouryLineOf);
        return { rows, cut: raw.length >= PICK_LINES_MAX };
    }, source);
    const where = source === 'stock' ? 'the warehouse' : 'the armoury';
    return (
        <fieldset className="flex min-w-0 flex-col gap-2" data-testid="org-stock-picker" data-source={source}>
            <legend className="mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Pick the stock</legend>
            {lines.state === 'loading' && <div className="rounded-[11px] border border-line"><MarketSkeleton rows={3} label={`Reading ${where}`} /></div>}
            {lines.state === 'unavailable' && <div className="rounded-[11px] border border-line"><MarketUnavailable what={where} onRetry={retry} data-testid="org-stock-unavailable" /></div>}
            {lines.state === 'ok' && lines.rows.length === 0 && <p className="text-[12.5px] text-mute" data-testid="org-stock-empty">{source === 'stock' ? 'The warehouse holds no stock.' : 'The armoury holds nothing.'}</p>}
            {lines.state === 'ok' && lines.rows.length > 0 && (
                <ul className="flex flex-col divide-y divide-line-2 overflow-hidden rounded-[11px] border border-line">
                    {lines.rows.map((l) => {
                        const picked = value === l.id;
                        const figures = (
                            <span className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10.5px] uppercase tabular-nums tracking-[0.04em]">
                                <span className="text-mute">{`${count(l.onHand)} on hand`}</span>
                                <span className="text-mute">{`${count(l.held)} held`}</span>
                                {l.blocked === null && <span className="font-semibold text-ok">{`${count(l.free)} free`}</span>}
                            </span>
                        );
                        const name = (
                            <span className="flex min-w-0 flex-col gap-0.5">
                                <span className="truncate text-[13px] font-semibold text-ink">{l.name}</span>
                                {l.place && <span className="truncate font-mono text-[10px] uppercase tracking-[0.06em] text-dim">{l.place}</span>}
                            </span>
                        );
                        // A blocked line is drawn for what it says, with no control: nothing the writer would refuse is offered.
                        if (l.blocked !== null) {
                            return (
                                <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3.5 py-2.5" data-testid="org-stock-line" data-blocked="yes">
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                        {name}
                                        <span className="text-[11.5px] text-warn" data-testid="org-stock-blocked">{l.blocked}</span>
                                    </span>
                                    <span className="flex items-center gap-3">
                                        {figures}
                                        <span className="rounded-[6px] border border-warn/45 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-warn">Blocked</span>
                                    </span>
                                </li>
                            );
                        }
                        return (
                            <li key={l.id} data-testid="org-stock-line" data-blocked="no">
                                <label className={cx('flex cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3.5 py-2.5 max-md:min-h-11', picked && 'bg-accent-soft')}>
                                    <span className="flex min-w-0 items-center gap-3">
                                        <input type="radio" name={`org-stock-${source}`} className="accent-[var(--color-accent)]" checked={picked} onChange={() => onPick(l)} aria-label={`${l.name}${l.place ? `, ${l.place}` : ''}, ${count(l.free)} free`} />
                                        {name}
                                    </span>
                                    {figures}
                                </label>
                            </li>
                        );
                    })}
                </ul>
            )}
            {/* Each store's own order: the warehouse's list_stock by its last change, the armoury's list_inventory newest first. */}
            {lines.state === 'ok' && lines.cut && <p className="text-[11.5px] text-dim" data-testid="org-stock-cut">{`The first ${count(PICK_LINES_MAX)} lines, ${source === 'stock' ? 'most recently changed' : 'newest'} first.`}</p>}
        </fieldset>
    );
}

/** What we build: a blueprint the org offers for crafting, its lead time, how many builds at once, what the buyer supplies. */
export function BuildFields({ blueprintId, onBlueprint, leadTimeDays, onLead, capacity, onCapacity, note, onNote }: {
    blueprintId: number | null;
    onBlueprint: (b: Blueprint | null) => void;
    leadTimeDays: string;
    onLead: (v: string) => void;
    capacity: string;
    onCapacity: (v: string) => void;
    note: string;
    onNote: (v: string) => void;
}) {
    const { rpcAction } = useData();
    const [prints, retry] = useRead<Blueprint>(() => fetchRegistry(rpcAction).then((r) => ({ rows: r.rows.filter((b) => b.offersCrafting), cut: r.capped })), 'registry');
    return (
        <div className="flex flex-col gap-3" data-testid="org-build-fields">
            {prints.state === 'loading' && <MarketSkeleton rows={2} label="Reading the blueprints" className="px-0" />}
            {prints.state === 'unavailable' && <MarketUnavailable what="the blueprints" onRetry={retry} className="px-0" />}
            {prints.state === 'ok' && (prints.rows.length === 0
                ? <p className="text-[12.5px] text-mute" data-testid="org-build-empty">Nobody offers a blueprint for crafting yet.</p>
                : (
                    <Field label="What we build" required>
                        <Select value={blueprintId === null ? '' : String(blueprintId)} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onBlueprint(prints.rows.find((b) => String(b.id) === e.target.value) ?? null)} data-testid="org-build-blueprint">
                            <option value="">Choose one</option>
                            {prints.rows.map((b) => <option key={b.id} value={b.id}>{b.itemName}</option>)}
                        </Select>
                    </Field>
                ))}
            <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Lead time, days" required hint={`${LEAD_TIME_DAYS_MIN} to ${LEAD_TIME_DAYS_MAX}`}>
                    <TextInput type="number" inputMode="numeric" min={LEAD_TIME_DAYS_MIN} max={LEAD_TIME_DAYS_MAX} className="font-mono tabular-nums" value={leadTimeDays} onChange={(e: React.ChangeEvent<HTMLInputElement>) => onLead(e.target.value)} data-testid="org-build-lead" />
                </Field>
                <Field label="Open builds at a time" required hint={`${BUILD_CAPACITY_MIN} to ${BUILD_CAPACITY_MAX}`}>
                    <TextInput type="number" inputMode="numeric" min={BUILD_CAPACITY_MIN} max={BUILD_CAPACITY_MAX} className="font-mono tabular-nums" value={capacity} onChange={(e: React.ChangeEvent<HTMLInputElement>) => onCapacity(e.target.value)} data-testid="org-build-capacity" />
                </Field>
                <Field label="The buyer supplies" aside={`${note.length} of ${BUYER_SUPPLIES_NOTE_MAX}`}>
                    <TextInput value={note} maxLength={BUYER_SUPPLIES_NOTE_MAX} placeholder="Nothing" onChange={(e: React.ChangeEvent<HTMLInputElement>) => onNote(e.target.value)} data-capture="classified" />
                </Field>
            </div>
        </div>
    );
}

/**
 * The account the listing pays into: the org's default, pre-filled. A member who may read the treasury's accounts
 * (finance:view) may pick another active one; anyone else lists on the default, which the writer takes when none is named.
 */
export function AccountField({ mayReadAccounts, defaultId, value, onChange, way = 'into' }: { mayReadAccounts: boolean; defaultId: number | null; value: number | null; onChange: (id: number | null) => void; way?: 'into' | 'from' }) {
    const label = way === 'from' ? 'Paid from' : 'Paid into';
    const { rpcAction } = useData();
    const [accounts, retry] = useRead<TreasuryAccount>(async () => {
        if (!mayReadAccounts) return { rows: [], cut: false };
        const raw = await rpcAction('finance:list_accounts', {});
        if (!Array.isArray(raw)) throw new Error('not the read');
        return { rows: (raw as TreasuryAccount[]).filter((a) => a.isActive), cut: false };
    }, mayReadAccounts ? 'accounts' : 'none');
    if (!mayReadAccounts || (accounts.state === 'ok' && accounts.rows.length === 0)) {
        return <p className="text-[12.5px] text-mute" data-testid="org-account-default"><span className="text-dim">{`${label} `}</span>{"the org's default account"}</p>;
    }
    if (accounts.state === 'loading') return <MarketSkeleton rows={1} label="Reading the accounts" className="px-0" />;
    if (accounts.state === 'unavailable') return <MarketUnavailable what="the accounts" onRetry={retry} className="px-0" />;
    // A default that is no longer active is no default: the field asks for an account rather than seem to show the first one.
    const defaultLive = defaultId !== null && accounts.rows.some((a) => a.id === defaultId);
    const shown = value ?? (defaultLive ? defaultId : null);
    return (
        <Field label={label}>
            <Select value={shown === null ? '' : String(shown)} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { const id = Number(e.target.value); onChange(!id || id === defaultId ? null : id); }} data-testid="org-account">
                {shown === null && <option value="">Choose an account</option>}
                {accounts.rows.map((a) => <option key={a.id} value={a.id}>{a.id === defaultId ? `${a.name} (the default)` : a.name}</option>)}
            </Select>
        </Field>
    );
}

const PLACE_LABEL = 'font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint';

/** The catalogue place the listing names, or none. */
export function PlaceField({ place, onPlace }: { place: PlatformLocation | null; onPlace: (p: PlatformLocation | null) => void }) {
    if (place) {
        return (
            <div className="flex flex-col gap-1.5" data-testid="org-place">
                <span className={PLACE_LABEL}>The place</span>
                <span className="flex items-center gap-3">
                    <span className="inline-flex min-w-0 items-center gap-2 text-[13px] text-ink"><i aria-hidden="true" className="fa-solid fa-location-dot text-[11px] text-accent" /><span className="truncate">{place.name}</span></span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => onPlace(null)}>Change</ActionButton>
                </span>
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-1.5">
            <span aria-hidden="true" className={PLACE_LABEL}>The place</span>
            <CatalogueSearch label="The place" onPick={(loc) => onPlace(loc)} />
        </div>
    );
}
