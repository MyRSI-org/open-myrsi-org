import React, { useMemo, useState } from 'react';
import type { FleetRepairJobRow, FleetRepairsView, WarehouseStock } from '../../../../types';
import { useMembers } from '../../../../contexts/MembersContext';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, Field, Modal, Money, Select, TextInput } from '../../../shared/ui';
import { MemberPick } from '../../government/justice/justicePickers';
import LinePicker from '../../logistics/LinePicker';
import { available, grouped, STOCK_READ_CAP } from '../../warehouse/warehouseModel';
import { useFleetRead } from '../useFleetRead';
import { hullTitle } from '../fleetModel';
import { Unavailable } from '../shell/states';
import { archivedAccount, archivedWords, closeSentence } from './repairModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * A repair's dialogs, each a kit Modal with the writes it makes, the server's refusal in its own words (useFleetAct).
 * None is offered to a viewer the server would refuse: the row's `can` decides (hidden, never greyed), and every id they
 * send is checked again on the server.
 *
 *   AssignDialog   who does the job: the org's current members, never a Client by the Client ROLE ID; whether they keep
 *                  a hangar is the server's answer, in its words fleet:assign_repair CloseDialog the cost, Paid from and
 *                  the charge's sentence ("Closing proposes 240,000 aUEC from Hangar fund. Finance approves it.")
 *                                                       fleet:set_repair_account (when changed), then
 *                                                       fleet:close_repair PartsDialog a Warehouse line and how
 *                                                       much, through Logistics' own request
 *                                                       fleet:ask_repair_parts
 */
export type RepairRun = <T = unknown>(key: string, action: string, payload: Record<string, unknown>, done?: string | ((res: T) => string | null)) => Promise<T | null>;

/**
 * A write that moves the repair's version (a field, the account, the close): one at a time per repair in the order made,
 * each on the latest version the page holds (the re-read's, or its own last write's answer, whichever is newer), so a
 * member's own earlier save is never refused as someone else's change.
 */
export type RepairWrite = <T = unknown>(row: FleetRepairJobRow, key: string, action: string, payload: (version: number) => Record<string, unknown>, done?: string | ((res: T) => string | null)) => Promise<T | null>;

/** Paid from's options: No account, the named account when it is archived since (its own disabled option), the active ones. */
export function AccountOptions({ account, names }: { account: FleetRepairJobRow['account']; names: ReadonlyArray<{ id: number; name: string }> }) {
    const archived = archivedAccount(account, names);
    return (
        <>
            <option value="">No account</option>
            {archived && <option value={String(archived.id)} disabled data-account-archived>{archivedWords(archived)}</option>}
            {names.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
        </>
    );
}

/** The dialogs a live job opens. */
export type RepairDialogKind = 'assign' | 'close' | 'parts';

/** `refusal`: the server's words said in the dialog, where the page takes them (a toast otherwise). */
interface Base { row: FleetRepairJobRow; busy: boolean; onClose: () => void; run: RepairRun; refusal?: string | null }

const footer = (busy: boolean, onClose: () => void, primary: string, testId: string, ready: boolean) => (
    <>
        <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
        <ActionButton type="submit" variant="primary" loading={busy} disabled={!ready} data-testid={testId}>{primary}</ActionButton>
    </>
);

// ── Assign someone ───────────────────────────────────────────────────────────────────────────────────────────

export function AssignDialog({ row, busy, onClose, run, refusal }: Base) {
    const discardQuestion = useDiscardQuestion();
    const { members, usersMeta } = useMembers();
    const { orgMeta } = useData();
    const clientRoleId = orgMeta?.clientRoleId;
    // The Client role unplaced: nobody is offered (a Client is never one), said in words, never a list with Clients in it.
    const placed = typeof clientRoleId === 'number';
    const pool = useMemo(() => (placed ? members.filter((u) => !u.departedAt && u.roleId !== clientRoleId) : []), [members, clientRoleId, placed]);
    const [who, setWho] = useState<number | null>(null);
    const exclude = useMemo(() => (row.assigneeId === null ? [] : [row.assigneeId]), [row.assigneeId]);
    const name = hullTitle(row.hull);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Assign the repair on ${name}`} size="standard" dirty={who !== null} confirmDiscard={discardQuestion}
            onSubmit={() => {
                if (who === null) return;
                void run(`assign-${row.id}`, 'fleet:assign_repair', { repairId: row.id, assigneeId: who }, 'The job is assigned.').then((res) => { if (res !== null) onClose(); });
            }}
            footer={footer(busy, onClose, 'Assign', 'assign-save', who !== null)}>
            {placed
                ? <MemberPick members={pool} mayBeCut={!usersMeta || usersMeta.saturated} exclude={exclude} value={who} onPick={setWho} label="Who does the job" name="repair-assignee" testId="repair-assignee" />
                : <Unavailable what="who can do the job" />}
        </Modal>
    );
}

// ── Close the repair ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The close: the cost as recorded on the job, the account it is paid from, and the sentence for what the close proposes.
 * The account is a picker only on `can.setAccount` with the active accounts read; otherwise the named one is said; a named
 * account archived since is said archived (its own option), never "No account". A changed account is saved first, then the
 * close on the version that save returned (both through the page's ordered writes, after any field save).
 */
export function CloseDialog({ row, accounts, financesOn: switchOn, busy, onClose, write, onClosed, refusal }: Omit<Base, 'run'> & { write: RepairWrite; accounts: FleetRepairsView['accounts']; financesOn: FleetRepairsView['financesOn']; onClosed: (res: { charge?: { state: string | null; reason?: string | null } } | null) => string }) {
    const discardQuestion = useDiscardQuestion();
    const names = row.can.setAccount && accounts?.status === 'ok' ? accounts.rows : null;
    const current = row.account?.id ?? null;
    const [picked, setPicked] = useState<string>(current === null ? '' : String(current));
    const pickedId = picked === '' ? null : Number(picked);
    const archived = names ? archivedAccount(row.account, names) : null;
    const pickedArchived = archived !== null && pickedId === archived.id;
    const accountName = pickedArchived ? archived.name : names ? (names.find((a) => a.id === pickedId)?.name ?? null) : (row.account?.name ?? null);
    const name = hullTitle(row.hull);
    // The switch as the read found it. On, with no picker and the account not known to this closer (not sent to them, or its
    // name unread): not known, never "No account is named" as fact. Unread: never "switched off" or "Finance approves it".
    const accountUnknown = !names && (row.account === undefined || (row.account !== null && row.account.name === null));
    const financesOn = switchOn === true && accountUnknown ? null : switchOn;
    // A closer with no picker (finance:view, not fleet staff) whose named account was read archived: told so, and who can
    // name another, never "Closing proposes" a charge the server refuses.
    const namedArchived = !names && row.account?.archived === true;
    const sentence = closeSentence({ cost: row.cost, accountName, financesOn, archived: pickedArchived || namedArchived, askStaff: namedArchived });
    const submit = async () => {
        if (names && pickedId !== current) {
            const set = await write<{ version: number }>(row, `close-${row.id}`, 'fleet:set_repair_account', () => ({ repairId: row.id, accountId: pickedId }));
            if (set === null) return;
        }
        const res = await write<{ charge?: { state: string | null; reason?: string | null } }>(row, `close-${row.id}`, 'fleet:close_repair', (version) => ({ repairId: row.id, expectedVersion: version }), (r) => onClosed(r));
        if (res !== null) onClose();
    };
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Close the repair on ${name}`} size="standard" onSubmit={() => { void submit(); }} dirty={picked !== (current === null ? '' : String(current))} confirmDiscard={discardQuestion}
            footer={footer(busy, onClose, 'Close the repair', 'close-save', !((pickedArchived || namedArchived) && row.cost !== null && row.cost > 0))} data-testid="repair-close">
            <div className="flex flex-col gap-4">
                <dl className="flex flex-wrap gap-x-6 gap-y-3">
                    <div data-close-fact="cost">
                        <dt className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-dim">Cost</dt>
                        <dd className="mt-1.5 text-[13px] font-medium text-ink">{row.cost === null ? <span className="text-mute">Not recorded</span> : <Money amount={row.cost} size="inline" unit />}</dd>
                    </div>
                    {!names && row.account?.name && (
                        <div data-close-fact="account">
                            <dt className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-dim">Paid from</dt>
                            <dd className="mt-1.5 text-[13px] font-medium text-ink">{row.account.name}</dd>
                        </div>
                    )}
                </dl>
                {names && (
                    <Field label="Paid from">
                        <Select value={picked} onChange={(e) => setPicked(e.target.value)} data-testid="close-account">
                            <AccountOptions account={row.account} names={names} />
                        </Select>
                    </Field>
                )}
                {row.can.setAccount && accounts?.status === 'unavailable' && <Unavailable what="the accounts" />}
                <p className="text-[13px] leading-[1.55] text-ink-2" data-testid="close-sentence">{sentence}</p>
            </div>
        </Modal>
    );
}

// ── Ask Logistics for parts ──────────────────────────────────────────────────────────────────────────────────

const landStock = (raw: unknown): WarehouseStock[] | null => {
    const rows = raw && typeof raw === 'object' ? (raw as { warehouseStock?: unknown }).warehouseStock : null;
    return Array.isArray(rows) ? (rows as WarehouseStock[]) : null;
};
const stockName = (s: WarehouseStock) => s.catalog?.name || 'Commodity';
const stockUnit = (s: WarehouseStock) => s.catalog?.unit || 'units';

/** The Warehouse's own stock read (warehouse:view, Warehouse on, on the server), made only while this dialog is open. */
export function PartsDialog({ row, busy, onClose, run, refusal }: Base) {
    const discardQuestion = useDiscardQuestion();
    const stock = useFleetRead('warehouse_stock', landStock);
    const [search, setSearch] = useState('');
    const [picked, setPicked] = useState<WarehouseStock | null>(null);
    const [qty, setQty] = useState('');
    const rows = stock.state.status === 'ok' ? stock.state.data : null;
    const choices = useMemo(() => {
        const q = search.trim().toLowerCase();
        return (rows ?? []).filter((s) => available(s) > 0)
            .filter((s) => !q || [stockName(s), s.catalog?.qualityLabel ?? '', s.location?.name ?? ''].join(' ').toLowerCase().includes(q))
            .sort((a, b) => stockName(a).localeCompare(stockName(b)) || (a.location?.name ?? '').localeCompare(b.location?.name ?? ''));
    }, [rows, search]);
    const quantity = /^\d{1,9}$/.test(qty.trim()) ? Number(qty.trim()) : NaN;
    const ready = picked !== null && Number.isFinite(quantity) && quantity >= 1 && quantity <= available(picked);
    const name = hullTitle(row.hull);
    return (
        <Modal open onClose={onClose} refusal={refusal} title={`Ask Logistics for parts for ${name}`} size="standard" dirty={picked !== null || qty !== ''} confirmDiscard={discardQuestion}
            onSubmit={() => {
                if (!ready || picked === null) return;
                void run(`parts-${row.id}`, 'fleet:ask_repair_parts', { repairId: row.id, stockId: picked.id, quantity }, 'Parts asked of Logistics.').then((res) => { if (res !== null) onClose(); });
            }}
            footer={footer(busy, onClose, 'Ask Logistics', 'parts-save', ready)} data-testid="repair-parts">
            {picked === null ? (
                <LinePicker
                    label="Stock you can draw from"
                    searchLabel="Find a commodity"
                    searchPlaceholder="Commodity, quality or place"
                    search={search}
                    onSearch={setSearch}
                    status={stock.state.status === 'ok' ? 'ok' : stock.state.status === 'loading' ? 'loading' : 'unavailable'}
                    options={choices.map((s) => ({
                        key: String(s.id),
                        title: stockName(s),
                        sub: [s.location?.name ?? 'No place', s.catalog?.qualityLabel ?? null].filter(Boolean).join(' · '),
                        aside: `${grouped(available(s))} ${stockUnit(s)} free`,
                    }))}
                    cut={(rows?.length ?? 0) >= STOCK_READ_CAP}
                    cutEmptyWords={`None of the ${grouped(STOCK_READ_CAP)} lines read ${search.trim() ? 'matches with some free' : 'has any free'}.`}
                    onRetry={stock.reload}
                    onPick={(key) => setPicked(choices.find((s) => String(s.id) === key) ?? null)}
                    emptyWords={search.trim() ? 'No stock matches.' : 'Nothing held to draw from.'}
                    testId="parts-picker"
                />
            ) : (
                <div className="flex flex-col gap-4">
                    <p className="text-[13px] text-ink-2">
                        {stockName(picked)}{picked.catalog?.qualityLabel ? ` · ${picked.catalog.qualityLabel}` : ''} at {picked.location?.name || 'no place'}
                        {' '}<ActionButton variant="link" size="sm" onClick={() => setPicked(null)} data-testid="parts-repick">Pick another</ActionButton>
                    </p>
                    <Field label={`How much (${stockUnit(picked)})`} hint={`${grouped(available(picked))} ${stockUnit(picked)} free`}>
                        <TextInput inputMode="numeric" autoComplete="off" value={qty} onChange={(e) => setQty(e.target.value)} data-testid="parts-qty" autoFocus />
                    </Field>
                </div>
            )}
        </Modal>
    );
}
