import React, { useMemo, useState } from 'react';
import { ActionButton, Banner, Modal, Segmented } from '../../../shared/ui';
import Field, { Select, TextArea, TextInput } from '../../../shared/ui/surface/Field';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { QM_ISSUANCE_NOTES_MAX, UNIT_ASK_LINES_MAX, UNIT_ASK_REASON_MAX } from '../../../../lib/logistics/rules';
import type { QmInventoryItem } from '../../../../types';
import { grouped, quantityItem } from '../../logistics/logisticsModel';
import { LogisticsReadError } from '../../logistics/logisticsReads';
import { useRead } from '../../logistics/useRead';
import LinePicker from '../../logistics/LinePicker';
import { ARMOURY_CAP } from '../qmReads';
import { askQuantityProblem, conditionTitle, kitChoices, unitReasonProblem, unitsLedBy, type KitChoice } from '../qmModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/** The server's bound on a kit ask's notes (lib/logistics/rules.ts). */
const NOTE_MAX = QM_ISSUANCE_NOTES_MAX;
const ME = 'me';

interface AskLine { line: QmInventoryItem; name: string; qty: string }

/**
 * Request kit: how many, and what it is for. The quartermasters see the ask with the asker's record beside it; the member
 * follows it on their Q-Record and the Overview. Replaces v15's two `window.prompt`s. The server checks the quantity and
 * that the line is this org's.
 *
 * Opened from the Overview's Quartermaster door with no line, it starts with a picker; find an item and pick it, then
 * this form. The picker reads the armoury's own read at the armoury's own size (`qm:list_inventory`, ARMOURY_CAP lines,
 * newest first, searched on the server; qm:view, never a Client) and keeps what is on the shelf, so a member asks in two
 * steps: pick, then Ask. A read that filled its size is never said to hold nothing: the lines past it were not seen, so
 * it asks for a narrower search. From the armoury the line is given and the form opens at once.
 *
 * An ask holds up to 20 lines, the picker adding each (never one already on the ask). For me, each line is its own
 * `qm:request_issuance`, sent in order: its own record line and its own decision, and a refusal stops there and says how far
 * it got. A unit's leader also gets "Ask for: Me | Rescue 3" (21g; the server checks the leader again): one
 * `qm:ask_unit_kit`, each line what EACH member gets, and the reason required, since a quartermaster decides on it alone.
 */
export default function AskKitDialog({ line, name, onClose, onDone }: {
    line?: QmInventoryItem | null;
    name?: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { currentUser } = useAuth();
    const { units } = useMembers();
    const led = useMemo(() => unitsLedBy(units, currentUser?.id), [units, currentUser?.id]);
    const picks = !line;
    const [lines, setLines] = useState<AskLine[]>(line ? [{ line, name: name ?? line.catalog?.name ?? line.customName ?? 'this item', qty: '1' }] : []);
    const [adding, setAdding] = useState(false);
    const picking = lines.length === 0 || adding;
    const [search, setSearch] = useState('');
    const q = useDebouncedValue(search.trim(), 250);
    const list = useRead<QmInventoryItem[]>(async () => {
        const raw = await rpcAction('qm:list_inventory', { search: q || undefined, includeArchived: false, limit: ARMOURY_CAP });
        if (!Array.isArray(raw)) throw new LogisticsReadError('the armoury');
        return raw as QmInventoryItem[];
    }, picking, q);
    const choices = useMemo<KitChoice[]>(() => {
        if (list.state.status !== 'ok') return [];
        const taken = new Set(lines.map((l) => l.line.id));
        return kitChoices(list.state.data).filter((c) => !taken.has(c.line.id));
    }, [list.state, lines]);

    const [target, setTarget] = useState(ME);
    const unit = led.find((u) => String(u.id) === target) ?? null;
    const [note, setNote] = useState('');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const qtyProblem = (l: AskLine) => askQuantityProblem(l.qty, unit !== null);
    const reasonProblem = unit ? unitReasonProblem(note) : null;
    const setQty = (id: number, qty: string) => setLines((ls) => ls.map((l) => (l.line.id === id ? { ...l, qty } : l)));
    const backToPicker = () => { setLines([]); setError(null); setTried(false); };
    const pickedAdd = (c: KitChoice) => {
        setLines((ls) => [...ls, { line: c.line, name: c.name, qty: '1' }]);
        setAdding(false);
        setSearch('');
    };

    const sendForMe = async () => {
        let sent = 0;
        for (const l of lines) {
            try {
                await rpcAction('qm:request_issuance', { inventoryId: l.line.id, quantity: Number(l.qty.trim()), notes: note.trim() || undefined });
                sent += 1;
            } catch (err) {
                const words = err instanceof Error ? err.message : 'Request not sent.';
                if (sent > 0) {
                    // What went stays gone, so a second press can't ask for it twice.
                    setLines((ls) => ls.slice(sent));
                    onDone();
                }
                setError(sent > 0 ? `${grouped(sent)} of ${grouped(lines.length)} sent. ${words}` : words);
                return;
            }
        }
        const only = lines.length === 1 ? lines[0] : null;
        addToast('Kit requested', null, '', { variant: 'success', description: only ? quantityItem(Number(only.qty.trim()), only.name) : `${grouped(lines.length)} items` });
        onDone();
        onClose();
    };
    const sendForUnit = async (forUnit: { id: number; name: string }) => {
        try {
            await rpcAction('qm:ask_unit_kit', {
                unitId: forUnit.id,
                lines: lines.map((l) => ({ inventoryId: l.line.id, quantityEach: Number(l.qty.trim()) })),
                reason: note.trim(),
            });
            addToast('Kit requested', null, '', { variant: 'success', description: `For ${forUnit.name}` });
            onDone();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Request not sent.');
        }
    };
    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            await (unit ? sendForUnit(unit) : sendForMe());
        } finally {
            setBusy(false);
        }
    };

    if (picking) {
        return (
            <Modal
                open
                onClose={onClose}
                // The lines already asked for are held while another is picked.
                dirty={lines.length > 0 && !busy}
                confirmDiscard={discardQuestion}
                size="standard"
                title={adding ? 'Add an item' : 'Request kit'}
                data-testid="ask-dialog"
                footer={(
                    <div className="flex w-full justify-end gap-2">
                        {adding && <ActionButton variant="link" size="sm" className="mr-auto" onClick={() => { setAdding(false); setSearch(''); }} data-testid="ask-back">Back to request</ActionButton>}
                        <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    </div>
                )}
            >
                <LinePicker
                    label="Available kit"
                    searchLabel="Find item"
                    searchPlaceholder="Item name"
                    search={search}
                    onSearch={setSearch}
                    status={list.state.status}
                    options={choices.map((c) => ({
                        key: c.key,
                        title: c.name,
                        sub: [c.placeName ?? 'No place', conditionTitle(c.line.condition)].join(' · '),
                        aside: `${grouped(c.onShelf)} in stock`,
                    }))}
                    cut={list.state.status === 'ok' && list.state.data.length >= ARMOURY_CAP}
                    cutEmptyWords={q
                        ? `No stock in the newest ${grouped(ARMOURY_CAP)} matches. Refine the search.`
                        : `No stock in the newest ${grouped(ARMOURY_CAP)} lines. Search by item name.`}
                    onRetry={list.reload}
                    onPick={(key) => {
                        const c = choices.find((x) => x.key === key);
                        if (c) pickedAdd(c);
                    }}
                    emptyWords={q ? 'No results' : 'No kit available'}
                    testId="ask-picker"
                />
            </Modal>
        );
    }

    const only = lines.length === 1 ? lines[0] : null;
    const eachWords = unit ? 'Quantity each' : 'Quantity';
    const noteLong = !unit && note.trim().length > NOTE_MAX;
    return (
        <Modal
            open
            onClose={onClose}
            size={picks || !only || led.length > 0 ? 'standard' : 'confirm'}
            title={only ? `Request ${only.name}` : 'Request kit'}
            eyebrow={only ? only.line.location?.name ?? undefined : undefined}
            consequence={unit ? `Issued to the members of ${unit.name} at the time of issue.` : undefined}
            dirty={!only || only.line.id !== (line?.id ?? null) || only.qty !== '1' || note.trim() !== '' || unit !== null}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (lines.every((l) => !qtyProblem(l)) && !reasonProblem && !noteLong) void submit();
            }}
            data-testid="ask-dialog"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    {picks && only && (
                        <ActionButton
                            variant="link"
                            size="sm"
                            className="mr-auto"
                            icon={<i className="fa-solid fa-arrow-left text-[10px]" aria-hidden="true" />}
                            onClick={backToPicker}
                            data-testid="ask-repick"
                        >
                            Change
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Request</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                {error && <Banner tone="risk" variant="boxed" title="Not sent" role="alert">{error}</Banner>}
                {led.length > 0 && (
                    <Field label="Request for" control={led.length > 2} data-testid="ask-for">
                        {led.length <= 2 ? (
                            <Segmented
                                label="Request for"
                                size="sm"
                                className="self-start"
                                value={target}
                                onChange={setTarget}
                                options={led.length === 1
                                    ? [{ value: ME, label: 'Me' }, { value: String(led[0].id), label: led[0].name }]
                                    : [{ value: ME, label: 'Me' }, { value: String(led[0].id), label: led[0].name }, { value: String(led[1].id), label: led[1].name }]}
                            />
                        ) : (
                            <Select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="ask-for-select">
                                <option value={ME}>Me</option>
                                {led.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
                            </Select>
                        )}
                    </Field>
                )}
                {only ? (
                    <Field label={eachWords} error={tried && qtyProblem(only) ? qtyProblem(only) ?? undefined : undefined} hint={`${grouped(Math.max(0, only.line.quantityOnHand))} in stock`}>
                        <TextInput inputMode="numeric" autoComplete="off" value={only.qty} onChange={(e) => setQty(only.line.id, e.target.value)} data-testid="ask-qty" autoFocus />
                    </Field>
                ) : (
                    <Field label={eachWords} control={false}>
                        <ul className="divide-y divide-line-2 rounded-[10px] border border-line" data-testid="ask-lines">
                            {lines.map((l) => {
                                const problem = tried ? qtyProblem(l) : null;
                                return (
                                    <li key={l.line.id} className="px-3 py-2.5">
                                        <div className="flex items-center gap-3">
                                            <div className="min-w-0 flex-1">
                                                <p className="truncate text-[13px] font-medium text-ink">{l.name}</p>
                                                <p className="truncate text-[11.5px] text-dim">{[l.line.location?.name ?? 'No place', `${grouped(Math.max(0, l.line.quantityOnHand))} in stock`].join(' · ')}</p>
                                            </div>
                                            <div className="w-20 shrink-0">
                                                <TextInput inputMode="numeric" autoComplete="off" value={l.qty} onChange={(e) => setQty(l.line.id, e.target.value)} aria-label={`${eachWords}: ${l.name}`}
                                                    aria-invalid={problem ? true : undefined} className="text-right tabular-nums" data-testid={`ask-qty-${l.line.id}`} />
                                            </div>
                                            <ActionButton variant="ghost" size="sm" aria-label={`Remove ${l.name}`} icon={<i className="fa-solid fa-xmark" aria-hidden="true" />}
                                                className="max-md:min-h-11 max-md:min-w-11" onClick={() => setLines((ls) => ls.filter((x) => x.line.id !== l.line.id))} />
                                        </div>
                                        {problem && <p className="mt-1 text-[12px] text-risk">{problem}</p>}
                                    </li>
                                );
                            })}
                        </ul>
                    </Field>
                )}
                {lines.length < UNIT_ASK_LINES_MAX ? (
                    <div>
                        <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => { setAdding(true); setError(null); }} data-testid="ask-add">Add item</ActionButton>
                    </div>
                ) : <p className="text-[12px] text-dim" data-testid="ask-full">{`${UNIT_ASK_LINES_MAX} items max.`}</p>}
                <Field
                    label="Purpose"
                    required={unit !== null}
                    error={tried && (reasonProblem || noteLong) ? reasonProblem ?? `${NOTE_MAX} characters max.` : undefined}
                    hint={unit ? `${note.trim().length} of ${UNIT_ASK_REASON_MAX}` : undefined}
                >
                    <TextArea rows={2} maxLength={NOTE_MAX + 50} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Operation or role" data-testid="ask-note" />
                </Field>
            </div>
        </Modal>
    );
}
