import React, { useState } from 'react';
import type { HydratedOperation, OperationLogEntry, OperationOrderSection } from '../../../../types';
import { ActionButton, Fact, Field, MemberChip, MonoLabel, TextArea } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useOperations } from '../../../../contexts/OperationsContext';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { clock24, dayMonth, startMsOf } from '../../../../lib/operations/lanes';
import { announceDetailChanged } from '../debrief/debriefClient';
import { typeIconOf } from '../centre/centreModel';
import { spanWords, type OpAbilities } from '../shell/shellModel';
import { EditButton, OrderText, PlanSectionCard, PlanSubCard } from './planParts';
import { useOrderWrite } from './orderWrite';
import { OrderTextEditor } from './inPlace';
import { inServerWords, useClosedTextPaint } from './inPlaceWrite';
import { PAYOUT_WORDS, placesOf, visibilityWords } from './planModel';
import { PARTNER_WITHHELD_LABEL } from '../../../../lib/guestLabel';
import { StoresCard } from './StoresCard';

/** Logged orders under a heading: "20:41 · Rhea Voss: Hold at the belt edge." Oldest first. */
export function LoggedOrders({ orders, timeZone }: { orders: readonly OperationLogEntry[]; timeZone?: string | null }) {
    if (orders.length === 0) return null;
    return (
        <div className="mt-4 border-t border-line-2 pt-3.5" data-testid="logged-orders">
            <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">
                Logged order{orders.length === 1 ? '' : 's'} since go-live
            </MonoLabel>
            <ol className="mt-2.5 flex flex-col gap-2">
                {orders.map((o) => {
                    const at = Date.parse(o.createdAt);
                    return (
                        <li key={o.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-relaxed">
                            <span className="font-mono text-[11px] tabular-nums text-dim">{Number.isFinite(at) ? clock24(at, timeZone) : '--:--'}</span>
                            <span className="text-faint" aria-hidden="true">·</span>
                            {o.author
                                ? <MemberChip userId={o.author.id} person={{ id: o.author.id, name: o.author.name, avatarUrl: o.author.avatarUrl }} density="inline" />
                                : <span className="text-ink-2">Command</span>}
                            <span className="min-w-0 basis-full sm:basis-auto sm:flex-1 whitespace-pre-wrap break-words text-ink">{o.logEntry}</span>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}

/**
 * The top of an order tab once the operation went live: the order is frozen, this tab's logged orders are counted,
 * and the staff and the deputies issue one under this tab's heading while it runs (RUN_SCOPE). On A and C
 * (`editable`: they stay editable while live) it is only the way to issue one, for those who may.
 */
export function OrderFrozenBar({ operation, abilities, section, orders, editable = false }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    section: OperationOrderSection;
    orders: readonly OperationLogEntry[];
    editable?: boolean;
}) {
    const { issueOrder } = useOperations();
    const [open, setOpen] = useState(false);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState(false);
    const canIssue = abilities.live && abilities.runStaff;
    if (abilities.prelive || (editable && !canIssue)) return null;
    const n = orders.length;
    const issue = async () => {
        const body = text.trim();
        if (!body) { setError('Write the order.'); return; }
        setBusy(true);
        setError(null);
        try {
            await issueOrder(operation.id, section, body);
            setText('');
            setOpen(false);
            setSent(true);
            announceDetailChanged(operation.id);
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="rounded-[13px] border border-line bg-panel px-[18px] py-3.5" data-testid="order-frozen" data-section={section} data-editable={editable ? '' : undefined}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <i className={cx('fa-solid text-[12px] text-dim', editable ? 'fa-bullhorn' : 'fa-lock')} aria-hidden="true" />
                <p className="min-w-0 flex-1 text-[13px] text-ink-2">
                    {!editable && <><span className="font-semibold text-ink">Frozen at go-live</span><span className="text-faint" aria-hidden="true"> · </span></>}
                    <span data-testid="order-frozen-count">{n === 0 ? 'No logged orders' : `${n} logged order${n === 1 ? '' : 's'}`}</span>
                </p>
                {canIssue && !open && (
                    <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-bullhorn" />} onClick={() => { setOpen(true); setSent(false); }}>Issue an order</ActionButton>
                )}
            </div>
            {canIssue && open && (
                <form className="mt-3 flex flex-col gap-3 motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0"
                    onSubmit={(e) => { e.preventDefault(); void issue(); }} data-testid="issue-order">
                    <Field label="The order" error={error} hint={`${text.length} of ${OPERATION_TEXT_LIMITS.order}`}>
                        <TextArea value={text} onChange={(e) => { setText(e.target.value); setError(null); }} maxLength={OPERATION_TEXT_LIMITS.order} rows={3} className="min-h-[72px]" />
                    </Field>
                    <div className="flex items-center gap-2">
                        <ActionButton type="submit" size="sm" icon={<i className="fa-solid fa-bullhorn" />} loading={busy}>Log the order</ActionButton>
                        <ActionButton size="sm" variant="link" onClick={() => { setOpen(false); setError(null); }}>Cancel</ActionButton>
                    </div>
                </form>
            )}
            {sent && <p role="status" className="mt-2 text-[12px] text-ok">Order logged.</p>}
        </div>
    );
}

type TextKey = 'description' | 'roe' | 'commanderNotes' | 'situation';

const LIMITS: Record<TextKey, number> = { description: 4000, roe: 4000, commanderNotes: 4000, situation: OPERATION_TEXT_LIMITS.situation };

/**
 * One text field of the order, saved in its section through the order's one write (this operation, or the series while the
 * switch says so), then the shell reads the detail again. Refused in the server's words.
 */
/** A fact of the Situation's card in its grid: a hairline between facts, none above the first of each column. */
const SITUATION_FACT = 'border-t border-line-2 py-2.5 first:border-t-0 first:pt-0 @min-[40rem]:@max-[64rem]:nth-2:border-t-0 @min-[40rem]:@max-[64rem]:nth-2:pt-0';

function useTextSave(operationId: string) {
    const { write, note } = useOrderWrite(operationId);
    const save = (key: TextKey, text: string) => inServerWords(async () => {
        const out = await write({ [key]: text });
        announceDetailChanged(operationId);
        return out;
    })();
    return { save, note, reload: () => announceDetailChanged(operationId) };
}

/**
 * M · Mission: the mission line large, the kind of operation, the rules of engagement, and the commander's notes
 * for the staff and the deputies (the server sends them to no one else). The order's text is the staff's before
 * go-live; the notes are a setting, theirs until it closes.
 */
export function MissionSection({ operation, abilities, orders, timeZone }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: readonly OperationLogEntry[];
    timeZone?: string | null;
}) {
    const { save, note, reload } = useTextSave(operation.id);
    const [editing, setEditing] = useState<TextKey | null>(null);
    const paint = useClosedTextPaint<TextKey>();
    // The server strips the notes for everyone but the staff and the deputies; the staff may add them.
    const showNotes = abilities.staff || abilities.deputy || !!operation.commanderNotes;
    // Before go-live the order's texts save themselves here; after it the frozen bar's Post files a logged order instead.
    const editor = (key: TextKey, label: string, value: string | null | undefined, extra: { required?: boolean; links?: boolean; hint?: string; consequence?: string } = {}) => (
        <OrderTextEditor
            record={`${operation.id}:${key}`}
            label={label}
            value={value ?? ''}
            maxLength={LIMITS[key]}
            send={(text) => save(key, text)}
            onDone={(saved) => { paint.close(key, saved, value); setEditing(null); }}
            onReload={reload}
            {...extra}
        />
    );
    // One text open at a time: the other pens are hidden while one is open, so leaving it is always its own Done (its paint,
    // and a refusal said where it was typed).
    const mission = paint.shown('description', operation.description);
    const roe = paint.shown('roe', operation.roe);
    const notes = paint.shown('commanderNotes', operation.commanderNotes);
    return (
        <PlanSectionCard
            id="mission-card"
            home="mission-intent"
            title="Mission & intent"
            tone="accent"
            aside={abilities.editOrder && editing === null ? <EditButton label="Edit the mission line" onClick={() => setEditing('description')} /> : undefined}
        >
            {editing === 'description' && abilities.editOrder
                ? editor('description', 'Mission line', operation.description, { required: true, links: true, consequence: note })
                : <OrderText text={mission.text} links={mission.painted ? undefined : operation.textLinks?.description} linksUnavailable={operation.textLinksUnavailable} empty="No mission line yet." className="text-[16px] @min-[40rem]:text-[17px] font-medium leading-[1.55]" />}
            <p className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-dim" data-testid="mission-kind">
                <i className={cx('fa-solid text-[11px] text-mute', typeIconOf(operation.type))} aria-hidden="true" />
                <span>{operation.type}</span>
                {operation.isTraining && <><span className="text-faint" aria-hidden="true">·</span><span>Training</span></>}
            </p>
            <div className="mt-5 grid gap-3 @min-[44rem]:grid-cols-2">
                <PlanSubCard
                    title="Rules of engagement"
                    tone="accent"
                    data-testid="plan-roe"
                    aside={abilities.editOrder && editing === null ? <EditButton label="Edit the rules of engagement" onClick={() => setEditing('roe')} /> : undefined}
                >
                    {editing === 'roe' && abilities.editOrder
                        ? editor('roe', 'Rules of engagement', operation.roe, { links: true, consequence: note })
                        : <OrderText text={roe.text} links={roe.painted ? undefined : operation.textLinks?.roe} linksUnavailable={operation.textLinksUnavailable} empty="No rules of engagement written." className="text-[13.5px] leading-relaxed" />}
                </PlanSubCard>
                {showNotes && (
                    <PlanSubCard
                        title="Commander's notes"
                        note="Staff only"
                        data-testid="plan-notes"
                        aside={abilities.editSettings && editing === null ? <EditButton label="Edit the commander's notes" onClick={() => setEditing('commanderNotes')} /> : undefined}
                    >
                        {/* A setting, not the order: the staff's until it closes, saved as typed even while it runs. */}
                        {editing === 'commanderNotes' && abilities.editSettings
                            ? editor('commanderNotes', 'Notes', operation.commanderNotes, { hint: 'Only the staff and the deputies read these.' })
                            : <OrderText text={notes.text} empty="No notes." className="text-[13.5px] leading-relaxed text-ink-2" />}
                    </PlanSubCard>
                )}
            </div>
            <LoggedOrders orders={orders} timeZone={timeZone} />
        </PlanSectionCard>
    );
}

/**
 * S · Situation: what the operation walks into (015's `situation`), the places it lists (the primary and the
 * additional ones, both written in the order's details), and the facts card: the commander and unit, when, the
 * roster against its room and the answers, who can see it, the allies invited and the payout. The staff edit the
 * text and the places before go-live. Under the places, the stores' card.
 */
export function SituationSection({ operation, abilities, orders, timeZone, zone, onEditDetails }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: readonly OperationLogEntry[];
    timeZone?: string | null;
    /** The viewer's zone label ("GMT"), for the times. */
    zone: string;
    /** The order's details dialog (the pen in the header): the places are written there. */
    onEditDetails?: () => void;
}) {
    const { save, note, reload } = useTextSave(operation.id);
    const [editing, setEditing] = useState(false);
    const paint = useClosedTextPaint<'situation'>();
    const situation = paint.shown('situation', operation.situation);
    const places = placesOf(operation);
    const start = startMsOf(operation);
    const span = operation.scheduledStart && operation.scheduledEnd ? Date.parse(operation.scheduledEnd) - Date.parse(operation.scheduledStart) : NaN;
    const who = visibilityWords({ ...operation, alliedOrgs: [] });
    const allies = operation.alliedOrgs ?? [];
    const onRoster = (operation.participants ?? []).filter((p) => !p.timeLeft).length;
    const room = typeof operation.maxParticipants === 'number' && operation.maxParticipants > 0 ? operation.maxParticipants : null;
    const counts = operation.intents?.counts;
    return (
        <div className="grid gap-4 @min-[64rem]:grid-cols-[minmax(0,1fr)_300px] @min-[64rem]:items-start">
            <div className="flex min-w-0 flex-col gap-4">
                <PlanSectionCard
                    id="situation-card"
                    home="situation-text"
                    title="Situation"
                    aside={abilities.editOrder && !editing ? <EditButton label="Edit the situation" onClick={() => setEditing(true)} /> : undefined}
                >
                    {editing && abilities.editOrder ? (
                        <OrderTextEditor
                            record={`${operation.id}:situation`}
                            label="Situation"
                            hint="Friendly forces, the threat, the ground. Up to 4,000 characters."
                            consequence={note}
                            value={operation.situation ?? ''}
                            maxLength={LIMITS.situation}
                            links
                            send={(text) => save('situation', text)}
                            onDone={(saved) => { paint.close('situation', saved, operation.situation); setEditing(false); }}
                            onReload={reload}
                        />
                    ) : (
                        <OrderText text={situation.text} links={situation.painted ? undefined : operation.textLinks?.situation} linksUnavailable={operation.textLinksUnavailable} empty="No situation written." className="text-[13.5px] leading-[1.65] text-ink-2" />
                    )}
                    <LoggedOrders orders={orders} timeZone={timeZone} />
                </PlanSectionCard>
                <PlanSectionCard
                    id="places"
                    title="Where"
                    aside={abilities.editOrder && onEditDetails ? <EditButton label="Edit the places" onClick={onEditDetails} /> : undefined}
                >
                    {!places.primary && places.more.length === 0 ? (
                        <p className="text-[13px] italic text-dim">No place set.</p>
                    ) : (
                        <ul className="flex flex-col gap-2" data-testid="situation-places">
                            {places.primary && (
                                <li className="flex min-w-0 items-start gap-3 rounded-[11px] border border-accent-line bg-accent-soft/40 px-3.5 py-2.5">
                                    <i className="fa-solid fa-location-dot mt-[3px] text-[12px] text-accent" aria-hidden="true" />
                                    <span className="min-w-0 flex-1 break-words text-[13.5px] font-semibold text-ink">{places.primary}</span>
                                    <MonoLabel size="xs" tone="accent">Primary</MonoLabel>
                                </li>
                            )}
                            {places.more.map((p) => (
                                <li key={p} className="flex min-w-0 items-start gap-3 rounded-[11px] border border-line bg-ground px-3.5 py-2.5" data-testid="situation-place">
                                    <i className="fa-solid fa-map-pin mt-[3px] text-[11px] text-mute" aria-hidden="true" />
                                    <span className="min-w-0 flex-1 break-words text-[13px] text-ink-2">{p}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </PlanSectionCard>
                {/* Each line hidden from a viewer without its store; nothing drawn when both are. */}
                <StoresCard operation={operation} abilities={abilities} />
            </div>
            <aside aria-labelledby="situation-facts-heading" className="min-w-0 rounded-[13px] border border-line bg-panel px-[18px] py-[17px] @min-[64rem]:sticky @min-[64rem]:top-4" data-testid="situation-facts">
                <MonoLabel as="h2" id="situation-facts-heading" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Facts</MonoLabel>
                <dl className="mt-3 grid grid-cols-1 gap-x-8 @min-[40rem]:@max-[64rem]:grid-cols-2">
                    <Fact term className={SITUATION_FACT} label={operation.unit ? 'Commander · unit' : 'Commander'}>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {operation.owner
                                ? <MemberChip userId={operation.ownerId} person={{ id: operation.ownerId, name: operation.owner.name, avatarUrl: operation.owner.avatarUrl }} density="inline" />
                                : <span className="text-dim">Not named</span>}
                            {operation.unit && <span className="text-ink-2">· {operation.unit.name}</span>}
                        </span>
                    </Fact>
                    <Fact term className={SITUATION_FACT} label="When" data-testid="fact-when">
                        {start !== null
                            ? <span className="font-mono text-[12px] tabular-nums">{dayMonth(start, timeZone)} {clock24(start, timeZone)} {zone}{Number.isFinite(span) && span > 0 ? ` · ${spanWords(span)}` : ''}</span>
                            : <span className="text-dim">No start time</span>}
                    </Fact>
                    <Fact term className={SITUATION_FACT} label="On the roster" data-testid="fact-roster">
                        <span className="font-mono text-[12px] tabular-nums">{onRoster}{room !== null ? ` of ${room}` : ''} in</span>
                        {operation.intentsUnavailable
                            ? <span className="mt-1 block text-[12px] text-dim">Couldn&apos;t read the answers.</span>
                            : counts && (counts.maybe > 0 || counts.cant > 0) && (
                                <span className="mt-1 block font-mono text-[11px] tabular-nums text-dim">{counts.maybe} maybe · {counts.cant} can&apos;t</span>
                            )}
                    </Fact>
                    <Fact term className={SITUATION_FACT} label="Who can see it" data-testid="fact-who">
                        {who.length === 0 ? 'Everyone in the org' : (
                            <span className="flex flex-wrap gap-1.5">
                                {who.map((w) => <span key={w} className="rounded-md border border-line-strong px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-2">{w}</span>)}
                            </span>
                        )}
                    </Fact>
                    {allies.length > 0 && (
                        <Fact term className={SITUATION_FACT} label="Allied orgs invited" data-testid="fact-allies">
                            <ul className="flex flex-col gap-1">
                                {allies.map((a) => (
                                    <li key={a.id} className="flex items-center gap-2">
                                        <i className={cx('fa-solid text-[10px]', a.accepted ? 'fa-handshake text-ok' : 'fa-hourglass-half text-faint')} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate">{a.withheld ? PARTNER_WITHHELD_LABEL : a.profile?.displayName || 'An allied org'}</span>
                                        <MonoLabel size="xs" tone={a.accepted ? 'ok' : 'faint'}>{a.accepted ? 'In' : 'Invited'}</MonoLabel>
                                    </li>
                                ))}
                            </ul>
                        </Fact>
                    )}
                    {operation.tracksUec && (
                        <Fact term className={SITUATION_FACT} label="Payout" data-testid="fact-payout">{PAYOUT_WORDS[operation.payoutMode] ?? 'Even split'}</Fact>
                    )}
                </dl>
            </aside>
        </div>
    );
}
