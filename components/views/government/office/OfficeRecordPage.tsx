import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNow } from '../../../../hooks/useNow';
import type { GovOffice, GovOfficeHolder, GovOrderRow } from '../../../../lib/governmentReads';
import { END_REASON_WORDS } from '../../../../lib/governmentReads';
import { ActionButton, Banner, Chip, EmptyChair, MemberChip, MonoLabel, PageBar, type PageCrumb } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { emptyDays } from '../../../shared/ui/surface/governmentMeasure';
import CallElectionDialog from '../elections/CallElectionDialog';
import { mayCallElection } from '../elections/electionsListModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { electionTarget, orderTarget, type GovTarget } from '../shell/govTargets';
import { useGovRead } from '../shell/useGovRead';
import AppointDialog from './AppointDialog';
import {
    POWER_WORDS, emptyChairs, landOffice, leadVerb, officeFactParts, officeTile, officeVerbs, seatRuleWords, sharedSeatFacts, type OfficeVerbs,
} from './officeRecordModel';

/**
 * An office's record page, at `?view=government&office=<id>`, read from the strict `gov_office` (never the bundle, which
 * cannot tell a failed read from a gone office): what the office is (one facts line: branch, how it is filled, its term,
 * its seats), who is in the chair with their mandate or appointer and the term they hold it to, every empty chair (its days
 * said once), what it carries (its powers, and the permissions it names in the catalogue's words with whether each is in
 * force here, as the server decided), who held it before in the end-reason words (never who ended a seat or why), and its
 * orders in force. Each act sits where it acts and on its own gate (officeRecordModel.ts), hidden never greyed: Appoint on
 * the empty chair, Remove (or Resign, your own) on the holder, the election call under the chair; the lead verb is the
 * primary. An abolished office is a record that says so and offers nothing. The ONE 404 leaves for the Overview with a
 * notice; any other failure says so in place; a re-read that fails after a write keeps the record and says it may be out of
 * date.
 */
export interface OfficeRecordPageProps {
    officeId: number;
    /** The crumbs before the office's own (Government, Overview). */
    crumbs: readonly PageCrumb[];
    icon: string;
    /** The server's ONE 404: the shell leaves for the Overview and says so. */
    onGone: () => void;
    /** Opens another Government record (an election, an order). */
    onOpen: (target: GovTarget) => void;
    bodyClassName: string;
}

type Dialog = { kind: 'appoint' } | { kind: 'call'; electionKind: 'election' | 'by-election' } | null;

const DAY_MS = 86_400_000;
const messageOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : "That didn't go through. Try again.");
const pct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
const daysLeft = (iso: string | null, nowMs: number): number | null => {
    const at = iso ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(at) ? Math.ceil((at - nowMs) / DAY_MS) : null;
};

export default function OfficeRecordPage({ officeId, crumbs, icon, onGone, onOpen, bodyClassName }: OfficeRecordPageProps) {
    const land = useCallback((raw: unknown) => landOffice(raw, officeId), [officeId]);
    // Re-read on a structure change (a seat, an office), an election (certify seats someone) or an order; never a bill or motion.
    const relay = useCallback((d: { kind?: string }) => d.kind === 'structure' || d.kind === 'election' || d.kind === 'order', []);
    const { state, reloading, stale, reload } = useGovRead<GovOffice>(`gov_office&id=${officeId}`, land, relay);

    useEffect(() => { if (state.status === 'gone') onGone(); }, [state.status, onGone]);

    const record = state.status === 'ok' ? state.data : null;
    const abolished = record?.office.state === 'abolished';
    const chip = abolished ? <Chip tone="neutral" size="sm" dot data-testid="government-record-status">Abolished</Chip> : null;
    // An act re-reads this record alone; the bundle follows its own government_update signal.
    const after = reload;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page="overview" data-gov-record="office">
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: record?.office.name || 'Office' }]}
                meta={(reloading && record) || chip ? (
                    <span className="flex items-center gap-2.5">
                        {chip}
                        {reloading && record && <span className="text-[12px] text-mute">Syncing</span>}
                    </span>
                ) : undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={8} label="Loading the office" className="py-2" />}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="office-unavailable">
                            <Unavailable words="This office couldn't be read." onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {record && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid="office-stale" icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={"Couldn't refresh this office. What you see may be out of date."}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {record && <OfficeRecord record={record} onChanged={after} onOpen={onOpen} />}
                </div>
            </div>
        </div>
    );
}

function OfficeRecord({ record, onChanged, onOpen }: { record: GovOffice; onChanged: () => Promise<void>; onOpen: (t: GovTarget) => void }) {
    const { currentUser, hasPermission } = useAuth();
    const { rpcAction } = useData();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const { openConsole } = useNavActions();
    const { addToast, confirm } = useNotification();
    const fmt = useFormatDate();
    const nowMs = useNow(60_000).getTime();
    const [dialog, setDialog] = useState<Dialog>(null);
    const [busy, setBusy] = useState(false);

    const o = record.office;
    const abolished = o.state === 'abolished';
    const can = useMemo(() => ({
        manage: hasPermission('gov:manage'),
        admin: hasPermission('gov:admin'),
        officer: hasPermission('gov:electoral_officer'),
        call: mayCallElection(currentUser?.id, hasPermission('gov:electoral_officer'), governmentPositions, governmentPositionHolders, nowMs),
    }), [hasPermission, currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const verbs: OfficeVerbs = useMemo(() => officeVerbs(record, can, currentUser?.id), [record, can, currentUser?.id]);
    const lead = leadVerb(record, verbs, nowMs);
    const tile = officeTile(record, nowMs);
    const day = (iso: string | null | undefined) => (iso ? fmt.date(iso) : '');

    // The holders on the record are the answer.
    const act = useCallback(async (run: () => Promise<unknown>) => {
        setBusy(true);
        try {
            await run();
            await onChanged();
        } catch (err) {
            addToast('Nothing changed', <i className="fa-solid fa-circle-exclamation" />, '', { variant: 'error', description: messageOf(err) });
        } finally {
            setBusy(false);
        }
    }, [addToast, onChanged]);

    const remove = useCallback(async (h: GovOfficeHolder) => {
        const name = h.person?.name || 'this member';
        const ok = await confirm({ title: `Remove ${name} from ${o.name}?`, message: 'Their seat ends now. The history will read Removed.', confirmText: 'Remove', variant: 'danger' });
        if (ok) await act(() => rpcAction('gov:remove_holder', { holderId: h.holderId }));
    }, [confirm, act, rpcAction, o.name]);
    const resign = useCallback(async () => {
        const ok = await confirm({ title: `Resign from ${o.name}?`, message: 'Your seat ends now and cannot be taken back. The history will read Resigned.', confirmText: 'Resign', variant: 'danger' });
        if (ok) await act(() => rpcAction('gov:resign_office', { positionId: o.id }));
    }, [confirm, act, rpcAction, o.id, o.name]);

    const holders = record.holders.state === 'ok' ? record.holders.data : null;
    // Each holder's own act: Resign on your seat, Remove on anyone else's the viewer may unseat.
    const seatAct = (h: GovOfficeHolder): React.ReactNode => {
        if (verbs.resign?.holderId === h.holderId) {
            return <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void resign(); }} data-testid="office-resign">Resign</ActionButton>;
        }
        if (verbs.remove.has(h.holderId)) {
            return <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy} onClick={() => { void remove(h); }} data-testid="office-holder-remove">Remove</ActionButton>;
        }
        return null;
    };
    const facts = officeFactParts(o);

    return (
        // The head, then the chair and what it carries beside who held it before. Its blocks rise in turn as it opens
        // (.sf-stagger; both reduce rules fold it).
        <div className="sf-stagger flex flex-col gap-5 rounded-xl border border-line bg-panel px-4 py-4 md:px-6 md:py-5" data-testid="office-record" data-office-state={o.state}>
            {/* The card leads with it, in the serif, as a bill's.
                   a motion's and an order's do), what it is in one line, and its focal figure. On a phone the facts run the
                   card's full width under the glyph, the name and the figure; from sm they sit under the name.  */}
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3 sm:gap-y-1" data-testid="office-head">
                <span aria-hidden="true" className="col-start-1 row-start-1 flex size-12 flex-none items-center justify-center rounded-xl border border-accent-line bg-accent-soft text-accent">
                    <i className={cx(o.icon || 'fa-solid fa-landmark', 'text-[20px]')} />
                </span>
                <p className="col-start-2 row-start-1 min-w-0 self-center break-words font-serif text-[19px] font-semibold leading-snug text-ink sm:text-[23px]" data-testid="office-name">{o.name}</p>
                <div className="col-span-3 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2">
                    <p className="flex flex-wrap gap-x-1.5 text-[13px] text-ink-2" data-testid="office-facts">
                        {/* Each fact whole ("12-month term" never breaks at its hyphen); the line wraps between them. */}
                        {facts.map((f, i) => (
                            <React.Fragment key={f}>
                                {i > 0 && ' '}
                                <span className="whitespace-nowrap">{i < facts.length - 1 ? `${f} ·` : f}</span>
                            </React.Fragment>
                        ))}
                    </p>
                    {o.description && <p className="mt-2 max-w-3xl font-serif text-[16.5px] leading-[1.5] text-ink sm:text-[17px]" data-testid="office-duty">{o.description}</p>}
                </div>
                {tile && <div className="col-start-3 row-start-1 sm:row-span-2"><OfficeTileView tile={tile} /></div>}
            </div>

            {abolished && (
                <p className="flex items-center gap-2 text-[13px] text-ink-2" data-testid="office-abolished">
                    <i className="fa-solid fa-box-archive text-[12px] text-mute" aria-hidden="true" />
                    {o.abolishedAt ? `Abolished ${day(o.abolishedAt)}.` : 'Abolished.'}
                </p>
            )}

            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
                <div className="flex min-w-0 flex-col gap-6">
                    {!abolished && (
                        <Chair
                            record={record}
                            verbs={verbs}
                            lead={lead}
                            nowMs={nowMs}
                            day={day}
                            busy={busy}
                            seatAct={seatAct}
                            onAppoint={() => setDialog({ kind: 'appoint' })}
                            onCall={() => setDialog({ kind: 'call', electionKind: verbs.call?.kind ?? 'election' })}
                            onEdit={() => openConsole('structure.government', String(o.id))}
                            onOpenElection={(id) => onOpen(electionTarget(id))}
                            onRetry={() => { void onChanged(); }}
                        />
                    )}
                    <Carries record={record} onChange={can.admin && !abolished ? () => openConsole('structure.office_grants', String(o.id)) : undefined} />
                </div>

                <div className="flex min-w-0 flex-col gap-6">
                    <History record={record} day={day} hasHolders={(holders?.length ?? 0) > 0} />
                    <OrdersInForce record={record} day={day} onOpen={onOpen} />
                </div>
            </div>

            {dialog?.kind === 'appoint' && (
                <AppointDialog
                    office={{ id: o.id, name: o.name }}
                    holderIds={(holders ?? []).flatMap((h) => (h.person ? [h.person.id] : []))}
                    onClose={() => setDialog(null)}
                    onDone={() => { setDialog(null); void onChanged(); }}
                />
            )}
            {dialog?.kind === 'call' && (
                <CallElectionDialog kind={dialog.electionKind} positionId={o.id} onClose={() => setDialog(null)} onCalled={() => { setDialog(null); void onChanged(); }} />
            )}
        </div>
    );
}

/**
 * In the chair: a single seat's holder as one card, several seats as compact rows (two across from xl) with what they
 * share said once over them; every empty chair with its own Appoint; the seat rule in one line; then the election call
 * and Edit the office. The lead verb is the primary.
 */
function Chair({ record, verbs, lead, nowMs, day, busy, seatAct, onAppoint, onCall, onEdit, onOpenElection, onRetry }: {
    record: GovOffice;
    verbs: OfficeVerbs;
    lead: 'call' | 'appoint' | null;
    nowMs: number;
    day: (iso: string | null | undefined) => string;
    busy: boolean;
    seatAct: (h: GovOfficeHolder) => React.ReactNode;
    onAppoint: () => void;
    onCall: () => void;
    onEdit: () => void;
    onOpenElection: (id: number) => void;
    onRetry: () => void;
}) {
    const o = record.office;
    const single = o.maxHolders <= 1;
    const chairs = emptyChairs(record);
    const shared = sharedSeatFacts(record);
    const sharedLeft = daysLeft(shared?.termEndsAt ?? null, nowMs);
    const appointButton = (first: boolean) => verbs.appoint ? (
        <ActionButton
            variant={first && lead === 'appoint' ? 'primary' : 'ghost'}
            size="sm"
            className="max-md:min-h-11"
            icon={<i className="fa-solid fa-user-plus text-[11px]" aria-hidden="true" />}
            disabled={busy}
            onClick={onAppoint}
            data-testid="office-appoint"
        >
            Appoint
        </ActionButton>
    ) : null;
    const hasActs = verbs.call || verbs.edit;

    return (
        <section aria-labelledby="office-chair" className="flex flex-col gap-3" data-testid="office-chair">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="office-chair">In the chair</MonoLabel>
                {shared && (
                    <span className="text-[12.5px] text-mute" data-testid="office-shared">
                        {shared.termEndsAt && (
                            <span className={sharedLeft !== null && sharedLeft <= 14 ? 'font-semibold text-warn' : undefined}>{`Terms end ${day(shared.termEndsAt)}`}</span>
                        )}
                        {shared.termEndsAt && shared.election && ' · '}
                        {shared.election && (
                            <span>
                                {'Elected in '}
                                <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => onOpenElection(shared.election?.id ?? 0)}>{shared.election.title}</button>
                            </span>
                        )}
                    </span>
                )}
            </div>

            {record.holders.state !== 'ok' ? (
                <Unavailable words="Who holds this office couldn't be read." onRetry={onRetry} />
            ) : single ? (
                <>
                    {record.holders.data.map((h) => (
                        <HolderCard key={h.holderId} holder={h} mine={verbs.resign?.holderId === h.holderId} day={day} nowMs={nowMs} onOpenElection={onOpenElection} act={seatAct(h)} />
                    ))}
                    {chairs.map((c) => (
                        <div key={`seat-${c.seat}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line-strong bg-panel-2 px-4 py-3" data-testid="office-empty-chair">
                            {/* One seat: the days are the tile's, said once. */}
                            <EmptyChair office={o.name} days={emptyDays(c.since, nowMs)} label="Empty seat" sub={c.since ? `Since ${day(c.since)}` : undefined} showDays={false} className="flex-1" />
                            {appointButton(true)}
                        </div>
                    ))}
                </>
            ) : (
                <ul className="grid gap-2 xl:grid-cols-2" data-testid="office-seats">
                    {record.holders.data.map((h) => (
                        <li key={h.holderId}>
                            <HolderRow holder={h} mine={verbs.resign?.holderId === h.holderId} day={day} nowMs={nowMs} sharedTerm={!!shared?.termEndsAt} act={seatAct(h)} />
                        </li>
                    ))}
                    {chairs.map((c, i) => (
                        <li key={`seat-${c.seat}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed border-line-strong bg-panel-2 px-3 py-2" data-testid="office-empty-chair">
                            <EmptyChair office={o.name} days={emptyDays(c.since, nowMs)} label={`Seat ${c.seat}`} sub={c.since ? `Since ${day(c.since)}` : undefined} className="min-w-[13rem] flex-1" />
                            {appointButton(i === 0)}
                        </li>
                    ))}
                </ul>
            )}
            {record.holders.state === 'ok' && record.holders.data.length === 0 && chairs.length === 0 && (
                <p className="text-[13px] text-mute">Nobody holds it.</p>
            )}

            <p className="text-[12.5px] leading-[1.5] text-mute" data-testid="office-seat-rule">{seatRuleWords(o)}</p>

            {hasActs && (
                <div className="flex flex-wrap items-center gap-2.5" data-testid="office-acts">
                    {verbs.call && (
                        <ActionButton
                            variant={lead === 'call' ? 'primary' : 'ghost'}
                            size="sm"
                            className="max-md:min-h-11"
                            icon={<i className="fa-solid fa-check-to-slot text-[11px]" aria-hidden="true" />}
                            onClick={onCall}
                            data-testid="office-call"
                        >
                            {verbs.call.label}
                        </ActionButton>
                    )}
                    {verbs.edit && (
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-pen text-[11px]" aria-hidden="true" />} onClick={onEdit} data-testid="office-edit">
                            Edit the office
                        </ActionButton>
                    )}
                </div>
            )}
        </section>
    );
}

function OfficeTileView({ tile }: { tile: NonNullable<ReturnType<typeof officeTile>> }) {
    if (tile.kind === 'term') {
        return (
            <div className={cx('flex-none rounded-xl border px-4 py-2.5 text-center', tile.warn ? 'border-warn/40 bg-warn/7' : 'border-line bg-panel-2')} data-testid="office-tile" data-tile="term">
                <span className={cx('block text-[24px] font-semibold leading-none tabular-nums', tile.warn ? 'text-warn' : 'text-ink')}>{tile.days.toLocaleString('en-GB')}</span>
                <span className="mt-1 block text-[11px] text-mute">{tile.days === 1 ? 'day left' : 'days left'}</span>
            </div>
        );
    }
    if (tile.kind === 'vacant') {
        return (
            <div className={cx('flex-none rounded-xl border px-4 py-2.5 text-center', tile.tone === 'risk' ? 'border-risk/40 bg-risk/7' : 'border-warn/40 bg-warn/7')} data-testid="office-tile" data-tile="vacant">
                <span className={cx('block text-[13px] font-semibold', tile.tone === 'risk' ? 'text-risk' : 'text-warn')}>{tile.words}</span>
            </div>
        );
    }
    return (
        <div className="flex-none rounded-xl border border-line bg-panel-2 px-4 py-2.5 text-center" data-testid="office-tile" data-tile="seats">
            <span className="block text-[24px] font-semibold leading-none tabular-nums text-ink">{`${tile.filled} of ${tile.of}`}</span>
            <span className="mt-1 block text-[11px] text-mute">seats filled</span>
        </div>
    );
}

/** The term a seat holds to, as the chip's second line: warn at 14 days or fewer; an open-ended seat says so. */
function termMeta(holder: GovOfficeHolder, nowMs: number, day: (iso: string | null | undefined) => string): React.ReactNode {
    if (!holder.termEndsAt) return 'Open-ended term';
    const left = daysLeft(holder.termEndsAt, nowMs);
    return <span className={left !== null && left <= 14 ? 'text-warn' : undefined} data-testid="office-term">{`Term ends ${day(holder.termEndsAt)}`}</span>;
}

/** A single seat's holder: the chip (you marked in words), their act at the right, the mandate indented to the name. */
function HolderCard({ holder, mine, day, nowMs, onOpenElection, act }: {
    holder: GovOfficeHolder;
    mine: boolean;
    day: (iso: string | null | undefined) => string;
    nowMs: number;
    onOpenElection: (id: number) => void;
    act: React.ReactNode;
}) {
    const m = holder.mandate;
    return (
        <div className={cx('rounded-xl border px-4 py-3.5', mine ? 'border-accent-line bg-accent-soft' : 'border-ok/30 bg-ok/5')} data-testid="office-holder" data-holder-id={holder.holderId} data-mine={mine ? '' : undefined}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <MemberChip
                    userId={holder.person?.id}
                    person={holder.person ? { id: holder.person.id, name: holder.person.name, avatarUrl: holder.person.avatarUrl } : null}
                    density="card"
                    mark={mine ? 'You' : undefined}
                    meta={termMeta(holder, nowMs, day)}
                    className="min-w-0"
                />
                {act}
            </div>
            <p className="mt-2 text-[12.5px] leading-[1.5] text-ink-2 sm:pl-[52px]" data-testid="office-mandate">
                {m ? (
                    <>
                        {`Elected ${day(holder.startedAt)}`}
                        {typeof m.percent === 'number' && ` · ${pct(m.percent)} of the vote`}
                        {/* The seating turnout when the server could tell it; else the
                               ballots cast, a figure it does hold (never a guessed turnout).  */}
                        {typeof m.turnout === 'number'
                            ? `${typeof m.percent === 'number' ? '' : ' ·'} on a ${pct(m.turnout)} turnout`
                            : typeof m.ballotsCast === 'number' && ` · ${m.ballotsCast.toLocaleString('en-GB')} ballots cast`}
                        {' · '}
                        <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => onOpenElection(m.electionId)}>{m.title}</button>
                    </>
                ) : holder.appointedBy ? (
                    `Appointed ${day(holder.startedAt)} by ${holder.appointedBy.name}. Serves at their pleasure.`
                ) : (
                    `Since ${day(holder.startedAt)}`
                )}
            </p>
        </div>
    );
}

/** One of several seats: a compact row (the chip, how they came to sit there, their act). */
function HolderRow({ holder, mine, day, nowMs, sharedTerm, act }: {
    holder: GovOfficeHolder;
    mine: boolean;
    day: (iso: string | null | undefined) => string;
    nowMs: number;
    sharedTerm: boolean;
    act: React.ReactNode;
}) {
    const m = holder.mandate;
    const how = m
        ? `Elected ${day(holder.startedAt)}${typeof m.percent === 'number' ? ` · ${pct(m.percent)}` : ''}`
        : holder.appointedBy ? `Appointed ${day(holder.startedAt)} by ${holder.appointedBy.name}` : `Since ${day(holder.startedAt)}`;
    const left = daysLeft(holder.termEndsAt, nowMs);
    const term = !sharedTerm && holder.termEndsAt ? ` · to ${day(holder.termEndsAt)}` : '';
    return (
        <div className={cx('flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2', mine ? 'border-accent-line bg-accent-soft' : 'border-ok/30 bg-ok/5')} data-testid="office-holder" data-holder-id={holder.holderId} data-mine={mine ? '' : undefined}>
            <div className="min-w-0 flex-1">
                <MemberChip
                    userId={holder.person?.id}
                    person={holder.person ? { id: holder.person.id, name: holder.person.name, avatarUrl: holder.person.avatarUrl } : null}
                    density="row"
                    mark={mine ? 'You' : undefined}
                    meta={null}
                    className="min-w-0"
                />
                {/* Indented to the name (the avatar and its gap), and it wraps: an appointer's name is never cut. */}
                <p className={cx('mt-0.5 pl-9 text-[12px] leading-[1.4]', term && left !== null && left <= 14 ? 'text-warn' : 'text-mute')}>{`${how}${term}`}</p>
            </div>
            {act}
        </div>
    );
}

/**
 * For gov:admin alone (and a live office), one "Change what it carries" link that opens the console's What offices
 * carry on this office (`onChange`; absent for everyone else, never greyed).
 */
function Carries({ record, onChange }: { record: GovOffice; onChange?: () => void }) {
    const powers = POWER_WORDS.filter((p) => record.carries.powers[p.key]);
    const named = record.carries.namedGrants;
    const grants = record.carries.grants;
    const inForce = grants.state === 'ok' ? new Set(grants.data.inForce) : null;
    const labels = record.carries.grantLabels?.state === 'ok' ? record.carries.grantLabels.data : {};
    return (
        <section aria-labelledby="office-carries" className="flex flex-col gap-2.5" data-testid="office-carries">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="office-carries">{record.office.state === 'abolished' ? 'What it carried' : 'What it carries'}</MonoLabel>
            {powers.length === 0 && named.length === 0 ? (
                <p className="text-[13px] text-mute">{record.office.state === 'abolished' ? 'It carried no powers.' : 'No powers. It is a title.'}</p>
            ) : (
                <ul className="flex flex-col gap-2">
                    {powers.map((p) => (
                        <li key={p.key} className="flex items-center gap-2.5 text-[13px] text-ink" data-power={p.key}>
                            <i className={cx('fa-solid', p.icon, 'w-4 text-center text-[12px] text-accent')} aria-hidden="true" />
                            <span className="flex-1">{p.words}</span>
                            <span className="text-[11.5px] text-mute">While in office</span>
                        </li>
                    ))}
                    {named.map((n) => {
                        const live = inForce?.has(n) ?? null;
                        const words = labels[n];
                        return (
                            <li key={n} className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px] text-ink" data-grant={n}>
                                <i className="fa-solid fa-key w-4 text-center text-[12px] text-accent" aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                    {words ? (
                                        <>
                                            <span className="block" data-testid="grant-words">{words}</span>
                                            <code className="block font-mono text-[11px] text-faint">{n}</code>
                                        </>
                                    ) : <code className="font-mono text-[12px] text-ink-2">{n}</code>}
                                </span>
                                {live === null ? null : live
                                    ? <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-ok" data-testid="grant-in-force"><i className="fa-solid fa-circle-check text-[10px]" aria-hidden="true" />In force</span>
                                    : <span className="text-[11.5px] text-mute" data-testid="grant-not-in-force">Not in force</span>}
                            </li>
                        );
                    })}
                </ul>
            )}
            {named.length > 0 && grants.state === 'ok' && !grants.data.on && (
                <p className="text-[12.5px] text-mute" data-testid="grants-off">Office grants are off here, so these permissions give the holder nothing.</p>
            )}
            {named.length > 0 && grants.state !== 'ok' && (
                <Unavailable words="Couldn't check whether these permissions are in force." data-testid="grants-unavailable" />
            )}
            {onChange && (
                <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={onChange} trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />} data-testid="office-change-carries">
                    Change what it carries in the Admin console
                </ActionButton>
            )}
        </section>
    );
}

function History({ record, day, hasHolders }: { record: GovOffice; day: (iso: string | null | undefined) => string; hasHolders: boolean }) {
    return (
        <section aria-labelledby="office-history" className="flex flex-col gap-2.5" data-testid="office-history">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="office-history">Who held it before</MonoLabel>
            {record.history.state !== 'ok' ? (
                <Unavailable words="The office's history couldn't be read." />
            ) : record.history.data.rows.length === 0 ? (
                <p className="text-[13px] text-mute">{hasHolders ? 'Nobody held it before.' : 'Nobody has held it yet.'}</p>
            ) : (
                <ol className="flex flex-col gap-3">
                    {record.history.data.rows.map((h) => (
                        <li key={h.holderId} className={cx('border-l-2 pl-3', h.reason === 'removed' ? 'border-risk/50' : 'border-line-strong')} data-history-reason={h.reason}>
                            <span className="block text-[13px] font-semibold text-ink">{h.person?.name || 'A former member'}</span>
                            <span className="block text-[12px] text-mute">{`${day(h.startedAt)} to ${day(h.endedAt)} · ${END_REASON_WORDS[h.reason]}`}</span>
                        </li>
                    ))}
                </ol>
            )}
            {record.history.state === 'ok' && record.history.data.meta.saturated && (
                <p className="text-[12px] text-mute">{`The latest ${record.history.data.meta.returned} are shown.`}</p>
            )}
        </section>
    );
}

function OrdersInForce({ record, day, onOpen }: { record: GovOffice; day: (iso: string | null | undefined) => string; onOpen: (t: GovTarget) => void }) {
    const orders = record.ordersInForce;
    // An office that cannot issue and has none in force has nothing to say here.
    if (orders.state === 'ok' && orders.data.rows.length === 0 && !record.carries.powers.issue) return null;
    return (
        <section aria-labelledby="office-orders" className="flex flex-col gap-2.5" data-testid="office-orders">
            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" id="office-orders">Orders in force</MonoLabel>
            {orders.state !== 'ok' ? (
                <Unavailable words="Its orders in force couldn't be read." />
            ) : orders.data.rows.length === 0 ? (
                <p className="text-[13px] text-mute">None in force from this office.</p>
            ) : (
                <ul className="flex flex-col gap-1.5">
                    {orders.data.rows.map((r: GovOrderRow) => (
                        <li key={r.id}>
                            <button type="button" className="flex w-full min-h-11 items-baseline gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-panel-2" onClick={() => onOpen(orderTarget(r.id))}>
                                {r.number && <span className="font-mono text-[11.5px] text-mute">{r.number}</span>}
                                <span className="min-w-0 flex-1 break-words text-[13px] text-ink">{r.title}</span>
                                {r.effectiveAt && <span className="flex-none text-[11.5px] text-mute">{`since ${day(r.effectiveAt)}`}</span>}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {orders.state === 'ok' && orders.data.meta.saturated && (
                <p className="text-[12px] text-mute">{`The latest ${orders.data.meta.returned} are shown. Orders lists them all.`}</p>
            )}
        </section>
    );
}
