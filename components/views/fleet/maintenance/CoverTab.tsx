import React, { useState } from 'react';
import type { FleetHull, FleetMaintenanceView } from '../../../../types';
import { ActionButton, FigureCard, MonoLabel, PAGE_SIZES, Pager, usePagedRows } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { withViewTransition } from '../../../../lib/motion';
import { useFleetRead } from '../useFleetRead';
import { landMaintenance } from '../fleetReads';
import { useFleetAct } from '../useFleetAct';
import { useFleetTime } from '../fleetTime';
import { coverDate, hullTitle, isoDay, modelLine } from '../fleetModel';
import { BlockSkeleton, Unavailable } from '../shell/states';
import type { FleetShellApi } from '../shell/FleetShell';
import { ageText, claimLeftWords, claimTimerDays, daysSince, daysUntilWords, lapseText, toldWords } from './maintenanceModel';
import { useMaintenanceFact } from './useMaintenanceFact';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * Maintenance › Cover, from `fleet_maintenance`.
 *
 *   Cover         three figures (on LTI, lapsing within 30 days, lapsed), each an exact count; the soonest lapse and who
 *                 was told under the second, the reason a lapsed hull is out of readiness under the third; then
 *                 the lapsed hulls and those lapsing, each a line that opens its record. Hulls with no cover
 *                 recorded are counted under them. Open claims every live destroyed hull with its insurance claim
 *                 open, oldest first: destroyed how long ago, the timer it opened with (or settled by hand), its
 *                 days left, and Settle now only where the row's `can.settle` says the server takes it
 *                 (settleClaim's own rule: fleet:manage_own and the report rule). A claim on a hull this viewer
 *                 may not open is counted, never named. A claim opened before the org's newest live era says so
 *                 beside Settle now; nothing is settled or written.
 *
 * Each block that could not be read says so with Try again, never a zero; empty only on a success.
 */
type Claims = NonNullable<FleetMaintenanceView['claims']>;
type ClaimRow = Extract<Claims, { status: 'ok' }>['rows'][number];
type ClaimEra = NonNullable<Extract<Claims, { status: 'ok' }>['era']> | null;

export default function CoverTab({ shell }: { shell: FleetShellApi }) {
    const read = useFleetRead('fleet_maintenance', landMaintenance);
    const { act, busy } = useFleetAct();
    const [nowMs] = useState(() => Date.now());
    const view = read.state.status === 'ok' ? read.state.data : null;
    // 1k's header fact ("6 need work · 2 in repair · 1 claim open") on Cover as on Repairs.
    useMaintenanceFact(shell, view);
    if (read.state.status === 'loading') return <BlockSkeleton rows={5} label="Loading the cover" />;
    if (!view) return <Unavailable what="the cover" onRetry={read.reload} />;
    const open = (id: number) => shell.open(null, id);
    const settle = (row: ClaimRow) => {
        void act(`settle-${row.hull.id}`, 'fleet:settle_claim', { userShipId: row.hull.id }, `Claim settled. ${hullTitle(row.hull)} is flyable.`)
            .then((res) => { if (res !== null) read.reload(); });
    };
    return (
        <div className="flex flex-col gap-8" data-testid="fleet-cover">
            <CoverBand cover={view.cover} todayIso={isoDay(nowMs)} onOpen={open} onRetry={read.reload} />
            <ClaimsBand claims={view.claims ?? { status: 'unavailable' }} nowMs={nowMs} busy={busy} onSettle={settle} onOpen={open} onRetry={read.reload} />
        </div>
    );
}

function CoverBand({ cover, todayIso, onOpen, onRetry }: { cover: FleetMaintenanceView['cover']; todayIso: string; onOpen: (id: number) => void; onRetry: () => void }) {
    if (cover.status !== 'ok') {
        return (
            <section aria-labelledby="cover-head">
                <SectionHead rule title="Cover" id="cover-head" />
                <Unavailable what="the cover" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const soonest = cover.lapsingSoon[0] ?? null;
    const soonTold = soonest ? toldWords(soonest.told, soonest.hull.orgOwned) : null;
    return (
        <section aria-labelledby="cover-head" data-testid="cover-band">
            <SectionHead rule title="Cover" id="cover-head" />
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <FigureCard label="On LTI" count={cover.lti} data-cover-figure="lti" />
                <FigureCard label="Lapse within 30 days" count={cover.lapsingSoon.length} tone={cover.lapsingSoon.length > 0 ? 'warn' : 'neutral'} data-cover-figure="lapsing"
                    sub={soonest?.hull.coverUntil ? `${hullTitle(soonest.hull)} ${daysUntilWords(soonest.hull.coverUntil, todayIso)}${soonTold ? ` · ${soonTold}` : ''}` : undefined} />
                <FigureCard label="Lapsed" count={cover.lapsed.length} tone={cover.lapsed.length > 0 ? 'risk' : 'neutral'} data-cover-figure="lapsed"
                    sub={cover.lapsed.length > 0 ? 'Out of readiness: its cover lapsed' : undefined} />
            </div>
            {cover.lapsed.length > 0 && (
                <HullLines label="Lapsed" testId="cover-lapsed" onOpen={onOpen}
                    rows={cover.lapsed.map((h) => ({ hull: h, words: `${h.coverUntil ? `Lapsed ${coverDate(h.coverUntil, todayIso)}` : 'Lapsed'} · out of readiness`, tone: 'text-risk' }))} />
            )}
            {cover.lapsingSoon.length > 0 && (
                <HullLines label="Lapsing within 30 days" testId="cover-lapsing" onOpen={onOpen}
                    rows={cover.lapsingSoon.map(({ hull, told }) => {
                        const t = toldWords(told, hull.orgOwned);
                        return { hull, words: `${hull.coverUntil ? `Lapses ${lapseText(hull.coverUntil, todayIso)}` : 'Lapses soon'}${t ? ` · ${t}` : ''}`, tone: 'text-warn' };
                    })} />
            )}
            {cover.notRecorded > 0 && (
                <p className="mt-3 text-[12.5px] text-mute" data-testid="cover-not-recorded">
                    {cover.notRecorded === 1 ? '1 hull has no cover recorded.' : `${cover.notRecorded.toLocaleString('en-GB')} hulls have no cover recorded.`}
                </p>
            )}
        </section>
    );
}

/** A list of hulls, each a line that opens its record; 25 a page (the kit Pager) once it runs past the smallest page. */
function HullLines({ label, testId, rows, onOpen }: { label: string; testId: string; rows: Array<{ hull: FleetHull; words: string; tone: string }>; onOpen: (id: number) => void }) {
    const [size, setSize] = useState<number>(PAGE_SIZES[0]);
    const paged = usePagedRows(rows, size, testId);
    const headRef = React.useRef<HTMLUListElement>(null);
    return (
        <div className="mt-4" data-testid={testId}>
            <MonoLabel as="h3" size="xs" tone="dim" className="tracking-[0.14em]">{label}</MonoLabel>
            <ul ref={headRef} tabIndex={-1} className="mt-1.5 flex flex-col rounded-xl border border-line bg-panel outline-hidden" aria-label={label}>
                {paged.rows.map(({ hull, words, tone }) => (
                    <li key={hull.id} className="sf-enter flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line-2 px-4 py-2.5 first:border-t-0" data-cover-hull={hull.id}>
                        <button type="button" onClick={() => onOpen(hull.id)} className="text-[13.5px] font-semibold text-ink hover:underline underline-offset-2 rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line max-md:min-h-11">{hullTitle(hull)}</button>
                        <span className="text-[12px] text-dim">{modelLine(hull.ship, { role: false })}</span>
                        <span className={cx('ml-auto text-[12.5px]', tone)}>{words}</span>
                    </li>
                ))}
            </ul>
            {paged.total > PAGE_SIZES[0] && (
                <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="hulls" nounOne="hull" onPage={(n) => withViewTransition(() => paged.setPage(n))}
                    size={size} onSize={setSize} focusRef={headRef} label={`${label} pages`} className="mt-2" />
            )}
        </div>
    );
}

function ClaimsBand({ claims, nowMs, busy, onSettle, onOpen, onRetry }: {
    claims: Claims; nowMs: number; busy: string | null; onSettle: (row: ClaimRow) => void; onOpen: (id: number) => void; onRetry: () => void;
}) {
    if (claims.status !== 'ok') {
        return (
            <section aria-labelledby="claims-head">
                <SectionHead rule title="Open claims" id="claims-head" />
                <Unavailable what="the claims" onRetry={onRetry} className="mt-3" />
            </section>
        );
    }
    const { rows, withheld, era } = claims;
    return (
        <section aria-labelledby="claims-head" data-testid="cover-claims">
            <SectionHead rule title="Open claims" id="claims-head" />
            {rows.length === 0 && withheld === 0 ? <p className="mt-3 text-[13px] text-mute" data-testid="claims-none">No claim is open.</p> : (
                <ul className="mt-3 flex flex-col gap-3" aria-label="Open claims">
                    {rows.map((row) => <ClaimCard key={row.hull.id} row={row} era={era ?? null} nowMs={nowMs} busy={busy === `settle-${row.hull.id}`} onSettle={() => onSettle(row)} onOpen={() => onOpen(row.hull.id)} />)}
                </ul>
            )}
            {withheld > 0 && (
                <p className="mt-3 text-[12.5px] text-mute" data-testid="claims-withheld">
                    {withheld === 1 ? '1 more claim is on a hull you can’t open.' : `${withheld} more claims are on hulls you can’t open.`}
                </p>
            )}
        </section>
    );
}

/** 1k's bar under a timed claim: how much of its timer has run (the org's date; the app only counts). */
export function ClaimBar({ openedAt, dueAt, nowMs }: { openedAt: string; dueAt: string; nowMs: number }) {
    const span = Date.parse(dueAt) - Date.parse(openedAt);
    const run = span > 0 ? Math.min(1, Math.max(0, (nowMs - Date.parse(openedAt)) / span)) : 1;
    return (
        <div aria-hidden="true" className="mt-2.5 h-1.5 max-w-md overflow-hidden rounded-full bg-well" data-claim-bar={Math.round(run * 100)}>
            <div className="h-full rounded-full bg-linear-to-r from-risk/40 to-risk" style={{ width: `${Math.round(run * 100)}%` }} />
        </div>
    );
}

function ClaimCard({ row, era, nowMs, busy, onSettle, onOpen }: { row: ClaimRow; era: ClaimEra; nowMs: number; busy: boolean; onSettle: () => void; onOpen: () => void }) {
    const time = useFleetTime();
    const beforeEra = era !== null && Date.parse(row.openedAt) < Date.parse(era.startedAt);
    const timer = claimTimerDays(row.openedAt, row.dueAt);
    const ago = daysSince(row.openedAt, nowMs);
    return (
        <li className="sf-enter flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-risk/35 bg-panel px-4 py-4" data-claim={row.hull.id}>
            <div className="min-w-0 flex-1 basis-64">
                <h3 className="flex flex-wrap items-baseline gap-x-2">
                    <MonoLabel as="span" size="xs" tone="risk" weight="semibold" className="tracking-[0.14em]">Open claim</MonoLabel>
                    <button type="button" onClick={onOpen} className="text-[16px] font-bold text-accent hover:underline underline-offset-2 rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">{hullTitle(row.hull)}</button>
                </h3>
                <p className="mt-1.5 text-[13px] text-ink-2">
                    <time dateTime={row.openedAt} title={time.date(row.openedAt)}>{ago <= 0 ? 'Destroyed today.' : `Destroyed ${ageText(ago)} ago.`}</time>
                    {' '}
                    {timer !== null ? `Claim timer set by the org at ${timer} ${timer === 1 ? 'day' : 'days'}.` : 'No claim timer: settled by hand.'}
                </p>
                {row.dueAt !== null && <ClaimBar openedAt={row.openedAt} dueAt={row.dueAt} nowMs={nowMs} />}
            </div>
            {row.daysLeft !== null && (
                <MonoLabel as="span" size="sm" tone={row.daysLeft <= 1 ? 'warn' : 'risk'} weight="bold" className="tracking-[0.1em] tabular-nums" data-claim-left="">
                    {claimLeftWords(row.daysLeft)}
                </MonoLabel>
            )}
            {beforeEra && era && (
                <span className="text-[12.5px] text-ink-2" data-claim-era="">Opened before {era.name.trim() || `era ${era.number}`}</span>
            )}
            {row.can.settle && (
                <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={busy} onClick={onSettle} data-action="settle">Settle now</ActionButton>
            )}
        </li>
    );
}
