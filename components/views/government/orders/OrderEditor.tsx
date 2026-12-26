import React, { useMemo, useState } from 'react';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, CheckCards, ChoiceCard, Field, Modal, Select, TextArea, TextInput, type PageCrumb } from '../../../shared/ui';
import GovFormPage from '../shell/GovFormPage';
import { useLeaveForm } from '../shell/useLeaveForm';
import { ACTS_CUT_WORDS, useActsInForce } from '../legislation/useActsInForce';
import type { GovOrderRecord } from '../../../../lib/governmentReads';
import type { GovernmentPosition } from '../../../../types';
import { andList, unitsUnderChosen, type UnitRef } from './orderModel';

/**
 * Issue a standing order, or edit your own draft (from a live seat in its office that can issue orders). "Applies to" is
 * an explicit choice: everyone, or 1 to 50 named units; an edit that does not touch it leaves it as it is. Save keeps a
 * draft (only you see it); Issue puts it in force, and the people it applies to are told. A refusal is said in the dialog,
 * in the server's words. With named units, "And the units under it" (offered only while a chosen unit has one) sends
 * `includeSubUnits`; the server walks the tree on that call and writes each unit under them to the order by name (the form
 * names them first from the org's units; the server's walk decides). A draft saved with it stores them; the order's record
 * offers it again at Issue for any unit under them it does not name.
 *
 * Editing a draft is the order's own page in edit mode (`form=edit` on its address, `page` given;
 * shell/GovFormPage.tsx), its explicit Save draft kept and the discard question on Cancel and the crumbs. Issuing a new
 * order stays the dialog.
 */
type Office = Pick<GovernmentPosition, 'id' | 'name'>;
const UNIT_MAX = 50;

export default function OrderEditor({ offices, editing, onClose, onSaved, page }: {
    offices: readonly Office[];
    editing?: GovOrderRecord['order'];
    onClose: () => void;
    onSaved: (id: string | null) => void;
    /** Given: a page of its own under these crumbs (the order's record in edit mode), never the dialog. */
    page?: { icon: string; crumbs: readonly PageCrumb[]; bodyClassName?: string };
}) {
    const { rpcAction, units } = useData() as { rpcAction: (a: string, p: Record<string, unknown>) => Promise<unknown>; units?: UnitRef[] };
    const [office, setOffice] = useState<number>(editing?.issuerOffice?.id ?? offices[0]?.id ?? 0);
    const [number, setNumber] = useState(editing?.number ?? '');
    const [title, setTitle] = useState(editing?.title ?? '');
    const [preamble, setPreamble] = useState(editing?.preamble ?? '');
    const [body, setBody] = useState(editing?.body ?? '');
    const [rationale, setRationale] = useState(editing?.rationale ?? '');
    const [expires, setExpires] = useState(editing?.expiresAt ? editing.expiresAt.slice(0, 10) : '');
    const [who, setWho] = useState<'everyone' | 'units' | null>(editing ? (editing.appliesToAll ? 'everyone' : 'units') : null);
    const [unitIds, setUnitIds] = useState<string[]>(editing ? editing.appliesTo.flatMap((u) => (u.unitId !== null ? [String(u.unitId)] : [])) : []);
    const [withUnder, setWithUnder] = useState(false);
    // The units under the chosen ones, from the org's units; the choice is offered only while there are any.
    const under = useMemo(() => (who === 'units' ? unitsUnderChosen(units ?? [], unitIds.map(Number)) : []), [who, units, unitIds]);
    const sendUnder = withUnder && under.length > 0;
    const [related, setRelated] = useState(editing?.relatedBill ? String(editing.relatedBill.id) : '');
    // What the editor opened with: a field moved from it, a unit picked or the units-under tick is held.
    const [opened] = useState(() => ({ office, number, title, preamble, body, rationale, expires, who, units: unitIds.join(','), related }));
    const discardQuestion = useDiscardQuestion();
    // The acts in force an order may name, landed in the list's own shape: a failed read is unavailable, and a list
    // with more behind it says only the newest are listed.
    const read = useActsInForce();
    const acts = read.state === 'loading' ? null : read.state === 'unavailable' ? 'unavailable' as const : read.rows;
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const scopeTouched = !editing || sendUnder || who !== (editing.appliesToAll ? 'everyone' : 'units')
        || unitIds.join(',') !== editing.appliesTo.flatMap((u) => (u.unitId !== null ? [String(u.unitId)] : [])).join(',');

    const problem = (): string | null => {
        if (!office) return 'Choose the office it is issued from.';
        if (title.trim().length < 3) return 'Give the order a title.';
        if (body.trim().length < 10) return 'Write what the order says.';
        if (who === null) return 'Choose who it applies to.';
        if (who === 'units' && unitIds.length === 0) return 'Choose at least one unit.';
        if (who === 'units' && unitIds.length > UNIT_MAX) return `Choose at most ${UNIT_MAX} units.`;
        if (sendUnder && unitIds.length + under.length > UNIT_MAX) return `With the units under them, that is more than ${UNIT_MAX} units. Name fewer.`;
        return null;
    };

    const submit = async (status: 'draft' | 'active') => {
        const p = problem();
        if (p) { setError(p); return; }
        setBusy(true);
        setError(null);
        const fields = {
            issuerPositionId: office,
            number: number.trim() || null,
            title: title.trim(),
            preamble: preamble.trim() || null,
            body: body.trim(),
            rationale: rationale.trim() || null,
            expiresAt: expires ? new Date(`${expires}T23:59:59Z`).toISOString() : null,
            relatedBillId: related ? Number(related) : null,
            status,
        };
        const scope = who === 'everyone' ? { appliesToAll: true } : { appliesToAll: false, unitIds: unitIds.map(Number), ...(sendUnder ? { includeSubUnits: true } : {}) };
        try {
            let id: string | null = editing?.id ?? null;
            if (editing) {
                await rpcAction('gov:update_order', { orderId: editing.id, patch: { ...fields, ...(scopeTouched ? scope : {}) } });
            } else {
                const r = await rpcAction('gov:create_order', { input: { ...fields, ...scope } }) as { id?: unknown } | null;
                id = typeof r?.id === 'string' ? r.id : null;
            }
            onSaved(id);
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'The order was not saved. Try again.');
        } finally {
            setBusy(false);
        }
    };

    const unitOptions = (units ?? []).map((u) => ({ value: String(u.id), title: u.name }));
    const dirty = !busy && (office !== opened.office || number !== opened.number || title !== opened.title || preamble !== opened.preamble || body !== opened.body
        || rationale !== opened.rationale || expires !== opened.expires || who !== opened.who || unitIds.join(',') !== opened.units || withUnder || related !== opened.related);
    const leave = useLeaveForm(dirty, discardQuestion, onClose);
    const formTitle = editing ? 'Edit your draft order' : 'Issue an order';
    const consequence = 'An order binds from the moment it is in force, until it expires or is revoked. Everyone can see who signed it.';
    const footer = (
        <>
            <ActionButton variant="ghost" onClick={page ? () => { void leave(); } : onClose} disabled={busy}>Cancel</ActionButton>
            <ActionButton variant="ghost" loading={busy} onClick={() => { void submit('draft'); }} data-testid="order-editor-draft">Save draft</ActionButton>
            <ActionButton loading={busy} onClick={() => { void submit('active'); }} data-testid="order-editor-issue">Put it in force</ActionButton>
        </>
    );
    const fields = (
            <div className="flex flex-col gap-4" data-testid="order-editor">
                {error && <p role="alert" className="rounded-lg border border-risk/35 bg-risk/8 px-3 py-2 text-[13px] text-ink" data-testid="order-editor-error">{error}</p>}
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
                    <Field label="Issued from" required>
                        <Select value={String(office)} onChange={(e) => setOffice(Number(e.target.value))} disabled={busy || !!editing}>
                            {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </Select>
                    </Field>
                    <Field label="Number (optional)">
                        <TextInput value={number} maxLength={40} onChange={(e) => setNumber(e.target.value)} disabled={busy} placeholder="EO-2026-04" />
                    </Field>
                </div>
                <Field label="Title" required>
                    <TextInput value={title} maxLength={180} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
                </Field>
                <Field label="Preamble (optional)" hint="One line, shown in the list.">
                    <TextArea value={preamble} maxLength={600} onChange={(e) => setPreamble(e.target.value)} disabled={busy} />
                </Field>
                <Field label="What it orders" required aside={`${body.length} / 10000`}>
                    <TextArea value={body} maxLength={10000} rows={6} onChange={(e) => setBody(e.target.value)} disabled={busy} />
                </Field>
                <Field label="Why (optional)" hint="The authority it rests on: a section of the constitution, an act.">
                    <TextArea value={rationale} maxLength={2000} onChange={(e) => setRationale(e.target.value)} disabled={busy} />
                </Field>
                <ChoiceCard
                    name="order-applies"
                    legend="Applies to"
                    legendStyle="label"
                    required
                    options={[
                        { value: 'everyone', title: 'Everyone', sentence: 'Every member must follow it.' },
                        ...(unitOptions.length > 0 ? [{ value: 'units' as const, title: 'Named units', sentence: 'Only the members of the units you choose.' }] : []),
                    ]}
                    value={who}
                    onChange={(v) => setWho(v)}
                />
                {who === 'units' && (
                    <CheckCards
                        name="order-units"
                        legend={`The units (up to ${UNIT_MAX})`}
                        legendStyle="label"
                        options={unitOptions}
                        value={unitIds}
                        onToggle={(v) => setUnitIds((ids) => (ids.includes(v) ? ids.filter((x) => x !== v) : [...ids, v]))}
                        columns={3}
                    />
                )}
                {under.length > 0 && (
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel-2 px-4 py-3 max-md:min-h-11" data-testid="order-editor-under">
                        <input type="checkbox" checked={withUnder} onChange={(e) => setWithUnder(e.target.checked)} disabled={busy} className="mt-1 accent-accent" data-testid="order-editor-under-check" />
                        <span className="min-w-0">
                            <span className="block text-[13px] font-semibold text-ink">{unitIds.length === 1 ? 'And the units under it' : 'And the units under them'}</span>
                            <span className="mt-0.5 block text-[12.5px] leading-[1.5] text-mute" data-testid="order-editor-under-names">
                                {`It also binds ${andList(under.map((u) => u.name))}, each named on the order as you save or issue it.`}
                            </span>
                        </span>
                    </label>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Expires (optional)" hint="Blank: until it is revoked.">
                        <TextInput type="date" value={expires} onChange={(e) => setExpires(e.target.value)} disabled={busy} />
                    </Field>
                    <Field label="Carries out an act (optional)" hint={acts === 'unavailable' ? "The acts in force couldn't be read, so only the one it names now can stay." : read.state === 'ok' && read.cut ? ACTS_CUT_WORDS : undefined}>
                        <Select value={related} onChange={(e) => setRelated(e.target.value)} disabled={busy || acts === null}>
                            <option value="">{acts === null ? 'Reading the acts in force' : 'None'}</option>
                            {editing?.relatedBill && !(Array.isArray(acts) ? acts : []).some((a) => a.id === editing.relatedBill?.id) && <option value={editing.relatedBill.id}>{editing.relatedBill.title}</option>}
                            {(Array.isArray(acts) ? acts : []).map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                        </Select>
                    </Field>
                </div>
            </div>
    );

    if (page) {
        return (
            <GovFormPage icon={page.icon} crumbs={page.crumbs} bodyClassName={page.bodyClassName} title={formTitle} consequence={consequence} leave={leave} footer={footer} data-testid="order-editor-page">
                {fields}
            </GovFormPage>
        );
    }
    return (
        <Modal
            open
            size="wide"
            onClose={() => { if (!busy) onClose(); }}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            title={formTitle}
            consequence={consequence}
            footer={footer}
        >
            {fields}
        </Modal>
    );
}
