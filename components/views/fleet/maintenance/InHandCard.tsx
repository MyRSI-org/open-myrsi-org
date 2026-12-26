import React, { useEffect, useRef, useState } from 'react';
import type { FleetRepairJobRow, FleetRepairsView } from '../../../../types';
import { ActionButton, Money, RepairCard, Select, TextInput, type RepairCardAct, type RepairCardFact } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { REPAIR_FAULT_MAX } from '../../../../lib/fleet/repairs';
import { FLEET_REFUSALS } from '../../../../lib/fleet/refusals';
import { useFleetTime } from '../fleetTime';
import { hullTitle } from '../fleetModel';
import type { FleetShellApi } from '../shell/FleetShell';
import { usePersonName } from '../loans/loanModel';
import { AccountOptions, type RepairDialogKind, type RepairWrite } from './RepairDialogs';
import { hasItWords, moneyFieldOf, partsAskable, partsWords, repairModelLine } from './repairModel';

/** What the in-hand card needs of the page it stands on: Maintenance › Repairs, or the ship's page for the job's holder. */
export interface InHandCtx {
    shell: FleetShellApi;
    busy: string | null;
    write: RepairWrite;
    warehouseOn: boolean;
    asksParts: boolean;
    /** fleet:manage_own: take, work and withdraw are mapped to it (the both-permissions rule, as Loans). */
    own: boolean;
    accounts: FleetRepairsView['accounts'];
    onDialog: (kind: RepairDialogKind, row: FleetRepairJobRow) => void;
    onWithdraw: (row: FleetRepairJobRow) => void;
}

/**
 * The job in hand (Fleet 1k), the one card both pages draw: Maintenance › Repairs, and the ship's page to the member who
 * holds the job (`onRecord`: the report is drawn, and the ship's name opens nothing). `foot`: a line under the facts (the
 * server's refusal, where the page says it on the card).
 */
export default function InHandCard({ row, ctx, onRecord = false, foot }: { row: FleetRepairJobRow; ctx: InHandCtx; onRecord?: boolean; foot?: React.ReactNode }) {
    const time = useFleetTime();
    const assignee = usePersonName(row.assigneeId);
    const work = ctx.own && row.can.work;
    const save = (field: 'fault' | 'estimate' | 'cost' | 'readyBy') => (value: string | number | null) =>
        ctx.write(row, `save-${row.id}-${field}`, 'fleet:update_repair', (version) => ({ repairId: row.id, [field]: value, expectedVersion: version }), 'Saved.').then((r) => r !== null);
    const facts: RepairCardFact[] = [];
    if (work) facts.push({ key: 'fault', label: 'What is wrong', value: <SavedField kind="text" label="What is wrong" value={row.fault} onSave={save('fault')} testId={`repair-fault-${row.id}`} /> });
    else if (row.fault) facts.push({ key: 'fault', label: 'What is wrong', value: row.fault });
    const parts = ctx.warehouseOn ? partsWords(row.parts) : null;
    const ask = ctx.asksParts && work && partsAskable(row.parts);
    if (parts || ask) {
        facts.push({
            key: 'parts', label: 'Parts', tone: parts ? TONE[parts.tone] : undefined,
            value: (
                <span className="inline-flex flex-wrap items-baseline gap-x-2">
                    {parts && <span data-repair-parts={row.parts?.status ?? 'unread'}>{parts.text}</span>}
                    {ask && <ActionButton variant="link" size="sm" onClick={() => ctx.onDialog('parts', row)} data-repair-act="parts">Ask Logistics for parts</ActionButton>}
                </span>
            ),
        });
    }
    for (const [key, label] of [['estimate', 'Estimate'], ['cost', 'Cost']] as const) {
        const v = row[key];
        if (work) facts.push({ key, label, value: <SavedField kind="money" label={label} value={v} onSave={save(key)} testId={`repair-${key}-${row.id}`} /> });
        else if (v !== null) facts.push({ key, label, value: <Money amount={v} size="inline" unit /> });
    }
    const account = <AccountFact row={row} ctx={ctx} />;
    if (row.can.setAccount || row.account) facts.push({ key: 'account', label: 'Paid from', value: account, tone: 'text-warn' });
    if (work) facts.push({ key: 'readyBy', label: 'Ready by', value: <SavedField kind="date" label="Ready by" value={row.readyBy} onSave={save('readyBy')} testId={`repair-ready-${row.id}`} /> });
    else if (row.readyBy) facts.push({ key: 'readyBy', label: 'Ready by', value: time.date(`${row.readyBy}T00:00:00Z`) });
    const acts: RepairCardAct[] = [];
    if (work) acts.push({ key: 'close', label: 'Close the repair', primary: true, onClick: () => ctx.onDialog('close', row) });
    if (row.can.assign) acts.push({ key: 'assign', label: 'Assign someone', onClick: () => ctx.onDialog('assign', row) });
    if (ctx.own && row.can.withdraw) acts.push({ key: 'withdraw', label: 'Withdraw', loading: ctx.busy === `withdraw-${row.id}`, onClick: () => ctx.onWithdraw(row) });
    return (
        <RepairCard data-testid={`repair-${row.id}`} hull={hullTitle(row.hull)} className={onRecord ? 'mt-3' : ''}
            {...(onRecord ? { report: { lead: 'Reported:', text: row.report } } : { model: repairModelLine(row.hull), onOpen: () => ctx.shell.open(null, row.hull.id) })}
            mark={{ text: hasItWords(row.assigneeId, ctx.shell.meId, assignee), tone: 'neutral' }} facts={facts} foot={foot} acts={acts} />
    );
}

const TONE: Readonly<Record<'ok' | 'warn' | 'risk' | 'mute', string>> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-mute' };

/**
 * Paid from: a picker saved on change only on `can.setAccount` with the active accounts read (a named account archived
 * since is its own disabled option, never "No account"); else the account's name as the read says it (a name not read:
 * Unavailable, never blank). The change moves the version, so it goes through the page's ordered writes.
 */
export function AccountFact({ row, ctx }: { row: FleetRepairJobRow; ctx: Pick<InHandCtx, 'accounts' | 'write'> }) {
    const names = row.can.setAccount && ctx.accounts?.status === 'ok' ? ctx.accounts.rows : null;
    if (names) {
        const current = row.account?.id ?? null;
        return (
            <Select aria-label="Paid from" value={current === null ? '' : String(current)} className="min-w-44" data-testid={`repair-account-${row.id}`}
                onChange={(e) => {
                    const next = e.target.value === '' ? null : Number(e.target.value);
                    void ctx.write(row, `account-${row.id}`, 'fleet:set_repair_account', () => ({ repairId: row.id, accountId: next }), 'Saved.');
                }}>
                <AccountOptions account={row.account} names={names} />
            </Select>
        );
    }
    if (row.can.setAccount && ctx.accounts?.status === 'unavailable') return <span className="text-mute">Unavailable</span>;
    if (!row.account) return <span className="text-mute">No account</span>;
    return <span>{row.account.name ?? 'Unavailable'}</span>;
}

/**
 * One field of the job saved on change (blur, or Enter) through the page's ordered writes, on the latest version the page
 * holds, so another field's save (or Paid from) moving the version never refuses this one. A change made meanwhile by
 * someone else answers STALE in the server's words and the re-read shows the latest. A re-read never wipes what is being
 * typed: it rebases on the job's other fields. The field takes the latest only where nothing is typed in it past the value
 * it was read at, or what is typed is what landed; while the member's own save of it is out, or they typed past it, the
 * draft stays; where someone else changed THIS field under a draft, the latest is shown and said, never silently.
 */
function SavedField({ kind, label, value, onSave, testId }: {
    kind: 'text' | 'money' | 'date'; label: string; value: string | number | null;
    onSave: (v: string | number | null) => Promise<boolean>; testId: string;
}) {
    const draftOf = (v: string | number | null) => (v === null ? '' : kind === 'money' ? (v as number).toLocaleString('en-GB') : String(v));
    const parse = (raw: string): string | number | null | undefined => (kind === 'money' ? moneyFieldOf(raw) : raw.trim() === '' ? null : raw.trim());
    const [draft, setDraft] = useState(() => draftOf(value));
    const [base, setBase] = useState(value);
    // The value this field's own save sent, until the re-read carries it (or the save failed).
    const [sent, setSent] = useState<{ v: string | number | null } | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const latestRef = useRef(value);
    useEffect(() => { latestRef.current = value; });
    if (!Object.is(base, value)) {
        const typed = parse(draft);
        const ours = sent !== null && Object.is(sent.v, value);
        setBase(value);
        if (ours) setSent(null);
        if (Object.is(typed, value)) {
            // What is typed is what landed (the member's own save, or the same change): drawn as the job reads it.
            setDraft(draftOf(value));
            setProblem(null);
        } else if (ours) {
            // Their own save landed and they typed past it: the draft stays, saved on leaving the field.
        } else if (Object.is(typed, base)) {
            // Nothing typed: the latest, silently.
            setDraft(draftOf(value));
        } else {
            setDraft(draftOf(value));
            setProblem(FLEET_REFUSALS.STALE.words);
        }
    }
    const commit = async () => {
        const next = parse(draft);
        if (next === undefined) { setProblem('A whole number of aUEC.'); return; }
        setProblem(null);
        if (Object.is(next, base) || (sent !== null && Object.is(sent.v, next))) return;
        setSent({ v: next });
        if (!(await onSave(next))) {
            setSent(null);
            setDraft(draftOf(latestRef.current));
        }
    };
    return (
        <span className="flex flex-col gap-1">
            <TextInput aria-label={label} value={draft} data-testid={testId}
                type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'money' ? 'numeric' : undefined} maxLength={kind === 'text' ? REPAIR_FAULT_MAX : undefined}
                placeholder={kind === 'text' ? 'Not known yet' : kind === 'money' ? 'aUEC' : undefined} autoComplete="off"
                className={cx(kind === 'money' ? 'w-36 tabular-nums' : kind === 'date' ? 'w-44' : 'w-56')}
                onChange={(e) => setDraft(e.target.value)} onBlur={() => { void commit(); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(); } }} />
            {problem && <span className="text-[11.5px] text-risk" role="alert">{problem}</span>}
        </span>
    );
}
