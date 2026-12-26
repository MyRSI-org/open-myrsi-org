import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import type { GovOrderRecord } from '../../../../lib/governmentReads';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { ActionButton, Banner, MemberChip, Modal, MonoLabel, PageBar, SignedLine, StatusChip, type PageCrumb } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { cx } from '../../../shared/ui/surface/cx';
import { useGovRecord } from '../shell/useGovRecord';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { liveOfficesOf } from '../shell/govList';
import ReasonDialog from '../shell/ReasonDialog';
import OrderEditor from './OrderEditor';
import { andList, appliesToWords, landOrderRecord, orderNow, orderStatusWord, orderVerbs, unitsUnderChosen, type UnitRef } from './orderModel';

/**
 * A standing order's record page, read from the strict `gov_order` (ONE 404 for missing, another org's, or another member's
 * draft): the crumbs-only PageBar with its status chip, then the order: who it applies to (everyone, or its units by their
 * snapshot labels), the issuing office and signer, when it took force and when it ends, the act it carries out (never
 * someone else's Draft), and once revoked the signed revoke with its required reason. The draft's author edits, puts in
 * force (from a live issuing seat in its office) and deletes it; an order in force is revoked by its author while in the
 * office, the office's current issuing holder, or gov:admin (never gov:manage). Hidden, never greyed.
 */
export interface OrderRecordPageProps {
    orderId: string;
    crumbs: readonly PageCrumb[];
    icon: string;
    bodyClassName: string;
    onGone: () => void;
    /** After a delete: back to the list. */
    onClosed: () => void;
    onOpenBill: (id: number) => void;
    /** The address names Edit (`form=edit`); the author's draft opens in its own page. */
    editing?: boolean;
    /** Opens (true) or leaves (false) the edit page. */
    onEdit?: (open: boolean) => void;
    /** The read says this viewer may not edit it: the form comes off the address (given once the bundle has answered). */
    onEditRefused?: () => void;
}

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

export default function OrderRecordPage({ orderId, crumbs, icon, bodyClassName, onGone, onClosed, onOpenBill, editing = false, onEdit, onEditRefused }: OrderRecordPageProps) {
    const id = orderId.toLowerCase();
    const relayed = useCallback((d: GovernmentUpdateDetail) => d.kind === 'order' && (d.id === undefined || String(d.id).toLowerCase() === id), [id]);
    const { state, reloading, stale, reload } = useGovRecord<GovOrderRecord>('gov_order', id, landOrderRecord, relayed);
    useEffect(() => { if (state.status === 'gone') onGone(); }, [state.status, onGone]);
    const record = state.status === 'ok' ? state.record : null;
    const nowMs = useNow(60_000).getTime();
    const word = record ? orderStatusWord(orderNow(record.order, nowMs).status) : null;
    // Edit (the issuer's own draft from a live issuing seat, orderVerbs): the shell drives it from the address; a record
    // mounted alone holds it here.
    const { currentUser, hasPermission } = useAuth();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const liveOffices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const mayEdit = !!record && orderVerbs(orderNow(record.order, nowMs), { id: currentUser?.id, isAdmin: hasPermission('gov:admin'), liveOffices }).edit;
    const [editingHere, setEditingHere] = useState(false);
    const editOpen = onEdit ? editing : editingHere;
    const edit = onEdit ?? setEditingHere;
    // The gate opens the editor (and takes a refused address off before it first draws). Once drawn it stays until Cancel
    // or Save, whatever a later bundle read or the clock says of the seat: the server's refusal is said in the form, with
    // the text kept.
    const [editorUp, setEditorUp] = useState(false);
    if (!editOpen && editorUp) setEditorUp(false);
    const showEditor = editOpen && !!record && (mayEdit || editorUp);
    if (showEditor && !editorUp) setEditorUp(true);
    if (!onEdit && editingHere && record && !showEditor) setEditingHere(false);
    useEffect(() => {
        if (onEdit && editOpen && record && !showEditor) onEditRefused?.();
    }, [editOpen, record, showEditor, onEdit, onEditRefused]);
    if (showEditor && record) {
        return (
            <OrderEditor
                page={{ icon, crumbs: [...crumbs, { label: record.order.title || 'Order', onClick: () => edit(false) }], bodyClassName }}
                offices={liveOffices.filter((p) => p.canIssueOrders === true)}
                editing={orderNow(record.order, nowMs)}
                onClose={() => edit(false)}
                onSaved={() => { edit(false); void reload(); }}
            />
        );
    }

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page="orders" data-gov-record="order">
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: record?.order.title ?? 'Order' }]}
                meta={(word || (reloading && record)) ? (
                    <span className="flex items-center gap-2">
                        {word && <StatusChip word={word} size="sm" dot data-testid="government-record-status" />}
                        {reloading && record && <span className="text-[12px] text-mute">Syncing</span>}
                    </span>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={6} label="Loading the order" className="py-2" />}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="order-unavailable">
                            <Unavailable words="This order couldn't be read." onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {record && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid="order-stale" icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={"Couldn't refresh this order. What you see may be out of date."}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {record && <OrderRecord record={record} onChanged={reload} onClosed={onClosed} onOpenBill={onOpenBill} onEdit={() => edit(true)} />}
                </div>
            </div>
        </div>
    );
}

function OrderRecord({ record, onChanged, onClosed, onOpenBill, onEdit }: { record: GovOrderRecord; onChanged: () => Promise<void>; onClosed: () => void; onOpenBill: (id: number) => void; onEdit: () => void }) {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction, units } = useData() as { rpcAction: (a: string, p: Record<string, unknown>) => Promise<unknown>; units?: UnitRef[] };
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow().getTime();
    const liveOffices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const o = orderNow(record.order, nowMs);
    const verbs = orderVerbs(o, { id: currentUser?.id, isAdmin: hasPermission('gov:admin'), liveOffices });
    const [dialog, setDialog] = useState<'revoke' | 'issue' | null>(null);
    const [busy, setBusy] = useState(false);
    // The units under the draft's own that it does not name (never chosen, or added since it was saved). Issuing offers
    // them, an explicit tick; the server walks the tree again on that call, so the order names it as it stands.
    const storedUnits = record.order.appliesTo;
    const under = useMemo(() => (record.order.appliesToAll ? [] : unitsUnderChosen(units ?? [], storedUnits.flatMap((u) => (u.unitId !== null ? [u.unitId] : [])))),
        [record.order.appliesToAll, storedUnits, units]);
    const date = (iso: string | null) => (iso ? fmt.date(iso) : '');
    const revoked = o.status === 'revoked';

    // A toast only where the result lands off this page (a draft deleted leaves it).
    const run = async (fn: () => Promise<unknown>, offPage: string | null, fail: string, after: () => void | Promise<void>) => {
        setBusy(true);
        try {
            await fn();
            if (offPage) addToast(offPage, <i className="fa-solid fa-check" />, '', { variant: 'success' });
            await after();
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err, fail) });
        } finally {
            setBusy(false);
        }
    };
    const issueWords = `It binds ${o.appliesToAll ? 'every member' : appliesToWords(o)} from now, and they are told.`;
    const publish = async () => {
        if (under.length > 0) { setDialog('issue'); return; }
        const yes = await confirm({ title: 'Put this order in force?', message: issueWords, confirmText: 'Put it in force', variant: 'info' });
        if (yes) await run(() => rpcAction('gov:update_order', { orderId: o.id, patch: { status: 'active' } }), null, 'The order was not put in force. Try again.', onChanged);
    };
    const remove = async () => {
        const yes = await confirm({ title: 'Delete this draft?', message: 'It is gone for good. Nobody else ever saw it.', confirmText: 'Delete draft', variant: 'danger' });
        if (yes) await run(() => rpcAction('gov:delete_order', { orderId: o.id }), 'Draft deleted', 'The draft was not deleted. Try again.', onClosed);
    };

    const facts: Array<{ k: string; label: string; value: string }> = [
        o.issuedAt ? { k: 'issued', label: 'Issued', value: date(o.issuedAt) } : null,
        o.effectiveAt ? { k: 'effective', label: 'In force from', value: date(o.effectiveAt) } : null,
        // A revoked order no longer runs to any end: its expiry is left out (the revoke says when it stopped).
        revoked ? null : { k: 'expires', label: o.status === 'expired' ? 'Expired' : 'Expires', value: o.expiresAt ? date(o.expiresAt) : 'Until revoked' },
        o.revokedAt ? { k: 'revoked', label: 'Revoked', value: date(o.revokedAt) } : null,
    ].filter((f): f is { k: string; label: string; value: string } => f !== null);

    const hasActs = verbs.edit || verbs.publish || verbs.remove || verbs.revoke;

    return (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start" data-testid="order-record" data-order-status={o.status}>
            <article className="min-w-0 overflow-hidden rounded-xl border border-line bg-panel">
                <div className="flex flex-col gap-4 px-4 py-5 sm:px-6">
                    {o.number && <MonoLabel size="sm" tone="mute">{o.number}</MonoLabel>}
                    <p className={cx('font-serif text-[21px] font-semibold leading-snug sm:text-[23px]', revoked ? 'text-mute line-through decoration-1' : 'text-ink')} data-testid="order-record-title">{o.title}</p>
                    {o.preamble && <p className="border-l-2 border-line-strong pl-3 font-serif text-[15px] italic leading-[1.6] text-ink-2">{o.preamble}</p>}
                    <p className="whitespace-pre-wrap font-serif text-[15.5px] leading-[1.7] text-ink" data-testid="order-body">{o.body}</p>
                    {o.rationale && (
                        <div className="rounded-lg border border-line-2 bg-well px-4 py-3">
                            <MonoLabel as="h3" size="xs" tone="accent" weight="bold">Why</MonoLabel>
                            <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-[1.55] text-ink-2">{o.rationale}</p>
                        </div>
                    )}
                </div>
                {revoked && (
                    <div className="border-t border-line-2 px-4 py-4 sm:px-6" data-testid="order-revoke">
                        <SignedLine variant="framed" verb="Revoked by" name={`${o.revokedBy?.name ?? 'a former member'}${o.revokedByOffice ? `, ${o.revokedByOffice.name}` : ''}`} when={o.revokedAt ? date(o.revokedAt) : null} />
                        <p className={cx('mt-2 text-center font-serif text-[14.5px]', o.revokedReason ? 'italic text-ink-2' : 'text-mute')} data-testid="order-revoke-reason">
                            {o.revokedReason ? `“${o.revokedReason}”` : 'No reason was recorded.'}
                        </p>
                    </div>
                )}
            </article>

            <aside className="flex min-w-0 flex-col gap-4" aria-label="About this order">
                <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="order-facts">
                    <MonoLabel as="h3" size="sm" tone="accent" weight="bold">Applies to</MonoLabel>
                    <p className="mt-1.5 text-[15px] font-semibold text-ink" data-testid="order-applies-to">{appliesToWords(o)}</p>
                    {/* Every unit by name (one sent with the units under it names each of them, as issued). */}
                    {!o.appliesToAll && o.appliesTo.length > 2 && (
                        <ul className="mt-1.5 flex flex-wrap gap-1.5" data-testid="order-applies-units">
                            {o.appliesTo.map((u) => <li key={`${u.unitId ?? 'gone'}:${u.label}`} className="rounded-md border border-line px-2 py-0.5 text-[12px] text-ink-2">{u.label}</li>)}
                        </ul>
                    )}
                    <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="mt-4 block">Issued by</MonoLabel>
                    <p className="mt-1.5 text-[13.5px] font-semibold text-ink">{o.issuerOffice ? `${o.issuerOffice.name}${o.issuerOffice.abolished ? ' (abolished)' : ''}` : 'No office'}</p>
                    <div className="mt-1">{o.issuer ? <MemberChip person={{ id: o.issuer.id, name: o.issuer.name, avatarUrl: o.issuer.avatarUrl ?? undefined }} density="inline" /> : <span className="text-[13px] text-mute">A former member</span>}</div>
                    <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2.5">
                        {facts.map((f) => (
                            <div key={f.k}>
                                <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{f.label}</dt>
                                <dd className="text-[13px] font-medium text-ink">{f.value}</dd>
                            </div>
                        ))}
                    </dl>
                    {o.relatedBill && (
                        <p className="mt-4 text-[13px] text-ink-2" data-testid="order-related-bill">
                            {'Carries out '}
                            <button type="button" className="font-semibold text-accent underline-offset-2 hover:underline" onClick={() => onOpenBill(o.relatedBill?.id ?? 0)}>{o.relatedBill.title}</button>
                        </p>
                    )}
                </section>

                {hasActs && (
                    <section className="rounded-xl border border-line bg-panel px-4 py-4" data-testid="order-actions">
                        <MonoLabel as="h3" size="sm" tone="accent" weight="bold">{o.status === 'draft' ? 'Your draft' : 'This order'}</MonoLabel>
                        <div className="mt-3 flex flex-wrap gap-2">
                            {verbs.publish && <ActionButton size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void publish(); }} data-testid="order-publish">Put it in force</ActionButton>}
                            {verbs.edit && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} onClick={onEdit} data-testid="order-edit">Edit draft</ActionButton>}
                        </div>
                        {(verbs.remove || verbs.revoke) && (
                            <div className={cx('flex flex-wrap gap-2', (verbs.publish || verbs.edit) ? 'mt-3.5 border-t border-line-2 pt-3' : 'mt-3')}>
                                {verbs.remove && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void remove(); }} data-testid="order-delete">Delete draft</ActionButton>}
                                {verbs.revoke && <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => setDialog('revoke')} data-testid="order-revoke-open">Revoke</ActionButton>}
                            </div>
                        )}
                    </section>
                )}
            </aside>

            {dialog === 'revoke' && (
                <ReasonDialog
                    title="Revoke this order"
                    consequence="It stops binding now. It stays on the record, struck through, signed with your name and your reason."
                    act="Revoke"
                    required
                    testId="order-revoke-dialog"
                    onClose={() => setDialog(null)}
                    onSubmit={async (reason) => {
                        await rpcAction('gov:revoke_order', { orderId: o.id, reason });
                        await onChanged();
                    }}
                />
            )}
            {dialog === 'issue' && (
                <IssueDialog
                    consequence={issueWords}
                    under={under}
                    several={storedUnits.length > 1}
                    onClose={() => setDialog(null)}
                    onSubmit={async (withUnder) => {
                        await rpcAction('gov:update_order', { orderId: o.id, patch: { status: 'active', ...(withUnder ? { includeSubUnits: true } : {}) } });
                        await onChanged();
                    }}
                />
            )}
        </div>
    );
}

/**
 * The confirm, with "And the units under it" when a unit the draft names has units under it that it does not name. Unticked,
 * the order goes into force as saved; ticked, the publish carries `includeSubUnits` and the server walks the tree on that
 * call. A refusal is said here, in the server's words, and the dialog stays open.
 */
export function IssueDialog({ consequence, under, several, onClose, onSubmit }: { consequence: string; under: readonly UnitRef[]; several: boolean; onClose: () => void; onSubmit: (withUnder: boolean) => Promise<void> }) {
    const discardQuestion = useDiscardQuestion();
    const [withUnder, setWithUnder] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        setBusy(true);
        setError(null);
        try {
            await onSubmit(withUnder);
            onClose();
        } catch (err) {
            setError(messageOf(err, 'The order was not put in force. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Modal
            open
            onClose={() => { if (!busy) onClose(); }}
            title="Put this order in force?"
            dirty={withUnder}
            confirmDiscard={discardQuestion}
            consequence={consequence}
            onSubmit={() => { void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Not now</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} data-testid="order-issue-submit">Put it in force</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3" data-testid="order-issue-dialog">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel-2 px-4 py-3 max-md:min-h-11" data-testid="order-issue-under">
                    <input type="checkbox" checked={withUnder} onChange={(e) => setWithUnder(e.target.checked)} disabled={busy} className="mt-1 accent-accent" data-testid="order-issue-under-check" />
                    <span className="min-w-0">
                        <span className="block text-[13px] font-semibold text-ink">{several ? 'And the units under them' : 'And the units under it'}</span>
                        <span className="mt-0.5 block text-[12.5px] leading-[1.5] text-mute" data-testid="order-issue-under-names">
                            {`It also binds ${andList(under.map((u) => u.name))}, each named on the order as you issue it.`}
                        </span>
                    </span>
                </label>
                {error && <p role="alert" className="rounded-lg border border-risk/35 bg-risk/8 px-3 py-2 text-[13px] text-ink" data-testid="order-issue-error">{error}</p>}
            </div>
        </Modal>
    );
}
