import React, { useState } from 'react';
import { ActionButton, EraConfirm, MonoLabel, PageBar, StatusChip } from '../../../shared/ui';
import { eraRows } from './eraRows';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ERA_NAME_MAX, ERA_UNDO_DAYS, eraUndoPhrase, landEraFigures } from '../../../../lib/logistics/rules';
import type { LogisticsEraFigures, LogisticsEraState, LogisticsEraSummary } from '../../../../types';
import { LOGISTICS_ICON, LogisticsBody } from '../LogisticsFrame';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { canOpenView } from '../../../../lib/viewGates';
import { PanelLoading, PanelUnavailable } from '../HubPanel';
import { grouped } from '../logisticsModel';
import { fetchEra } from '../logisticsReads';
import { useRead } from '../useRead';
import ShortListPage from '../short/ShortListPage';

interface Started { number: number; kitLines: number; stockLines: number; issuancesWiped: number; listingsPaused: number; withdrawals: number }

const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

/**
 * 1n — starting a new era after a wipe, for admin:data:era. The current era leads the page; under it the one signed
 * action (the kit's EraConfirm, its figures live from the server and checked again by the start) and the eras so far,
 * the newest undoable for 7 days. An action's page (the Overview's New era), so it wears crumbs (Logistics › New
 * era), never the module header.
 */
export default function EraPage() {
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const era = useRead(fetchEra, true);
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const hubOpen = canOpenView('logistics', gate);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [staleFigures, setStaleFigures] = useState<{ figures: LogisticsEraFigures; phrase: string } | null>(null);
    const [started, setStarted] = useState<Started | null>(null);

    const data: LogisticsEraState | null = era.state.status === 'ok' ? era.state.data : null;
    const live = staleFigures ?? (data?.figures?.state === 'ok' ? data.figures.data : null);
    const current = data?.current ?? null;

    const start = async (name: string, typedPhrase: string) => {
        if (!live) return;
        setBusy(true);
        setError(null);
        try {
            // The kit arms on the phrase with runs of space inside it ignored; the server checks it exactly, so it is sent as matched.
            const r = await rpcAction('logistics:start_era', { name, phrase: typedPhrase.replace(/\s+/g, ' '), expected: live.figures }) as {
                number: number; kitLines: number; stockLines: number; issuancesWiped: number; listingsPaused: number; withdrawalsDenied: string[];
            };
            setStarted({ number: r.number, kitLines: r.kitLines, stockLines: r.stockLines, issuancesWiped: r.issuancesWiped, listingsPaused: r.listingsPaused, withdrawals: r.withdrawalsDenied?.length ?? 0 });
            setStaleFigures(null);
            addToast(`Era ${r.number} began`, <i className="fa-solid fa-rotate" />, 'border-ok/40 text-ok bg-ok/10');
            era.reload();
        } catch (err: unknown) {
            const e = err as Error & { code?: string; body?: { data?: { figures?: unknown; phrase?: unknown } } };
            if (e.code === 'STALE_COUNT') {
                const f = landEraFigures(e.body?.data?.figures);
                if (f && typeof e.body?.data?.phrase === 'string') setStaleFigures({ figures: f as LogisticsEraFigures, phrase: e.body.data.phrase });
                else era.reload();
            }
            setError(e.message || "The era didn't start.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PageBar icon={LOGISTICS_ICON} crumbs={[{ label: 'Logistics', onClick: hubOpen ? () => setActiveView('logistics') : undefined }, { label: 'New era' }]} pageGutter />
            <LogisticsBody>
            {era.state.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the era" /></div>}
            {era.state.status === 'unavailable' && <div className="rounded-[13px] border border-line bg-panel"><PanelUnavailable what="the era" onRetry={era.reload} /></div>}
            {data && current && (
                <>
                    <section aria-label="The current era" className="lg-panel flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[13px] border border-line bg-panel px-5 py-5 bg-linear-150 from-accent-soft to-transparent to-50%">
                        <div className="flex items-baseline gap-3">
                            <MonoLabel size="sm" tone="dim">Now</MonoLabel>
                            <span className="text-[40px] font-bold leading-none tracking-[-0.03em] text-ink tabular-nums">Era {current.number}</span>
                        </div>
                        <div className="min-w-0">
                            <p className="text-[15px] font-semibold text-ink truncate">{current.name ?? 'Before any era'}</p>
                            <p className="text-[12px] text-dim">{current.startedAt ? `Since ${fmt.date(current.startedAt)}` : 'Since the org began'}</p>
                        </div>
                    </section>
                    <div className="lg-split">
                        <div className="flex flex-col gap-4 min-w-0">
                            {started ? (
                                <StartedCard started={started} />
                            ) : live ? (
                                <EraConfirm
                                    key={live.figures.era}
                                    next={live.figures.era}
                                    phrase={live.phrase}
                                    rows={eraRows(live.figures)}
                                    onStart={(name, typedPhrase) => { void start(name, typedPhrase); }}
                                    busy={busy}
                                    error={error}
                                    nameMax={ERA_NAME_MAX}
                                    reach="Members holding kit and every logistics manager are told."
                                    holders={`You can undo it for ${ERA_UNDO_DAYS} days.`}
                                />
                            ) : (
                                <div className="rounded-[13px] border border-line bg-panel"><PanelUnavailable what="what a new era would change" onRetry={era.reload} /></div>
                            )}
                            {started && <ShortListPage embedded />}
                        </div>
                        <ErasSoFar eras={data.eras} current={current.number} onChanged={() => { setStarted(null); era.reload(); }} />
                    </div>
                </>
            )}
            </LogisticsBody>
        </>
    );
}

function StartedCard({ started: s }: { started: Started }) {
    const parts = [
        s.kitLines > 0 ? plural(s.kitLines, 'kit line', 'kit lines') : null,
        s.stockLines > 0 ? plural(s.stockLines, 'stock line', 'stock lines') : null,
    ].filter(Boolean);
    return (
        <section aria-label={`Era ${s.number} began`} className="lg-panel rounded-[13px] border border-ok/30 bg-ok/5 px-5 py-5 flex flex-col gap-2">
            <div className="flex items-center gap-3">
                <StatusChip word="Complete" size="sm" />
                <h2 className="text-[18px] font-bold text-ink">Era {s.number} began</h2>
            </div>
            <p className="text-[13px] text-ink-2">
                {parts.length > 0 ? `${parts.join(' and ')} zeroed.` : 'Nothing was held.'}
                {s.issuancesWiped > 0 ? ` ${plural(s.issuancesWiped, 'issuance', 'issuances')} closed as wiped.` : ''}
                {s.withdrawals > 0 ? ` ${plural(s.withdrawals, 'withdrawal', 'withdrawals')} denied.` : ''}
                {s.listingsPaused > 0 ? ` ${plural(s.listingsPaused, 'listing', 'listings')} paused.` : ''}
            </p>
            <p className="text-[12.5px] text-dim">Your rebuild list is below.</p>
        </section>
    );
}

/** "Now" beside the era the org is in. */
function NowMark() {
    return <MonoLabel size="xs" tone="accent" weight="semibold" className="shrink-0">Now</MonoLabel>;
}

function ErasSoFar({ eras, current, onChanged }: { eras: LogisticsEraSummary[]; current: number; onChanged: () => void }) {
    return (
        <aside aria-label="Eras so far" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden" style={{ '--i': 1 } as React.CSSProperties}>
            <div className="flex items-center gap-2.5 px-4 min-h-11 border-b border-line-2">
                <i aria-hidden="true" className="fa-solid fa-clock-rotate-left text-[12px] text-accent" />
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Eras so far</MonoLabel>
            </div>
            <ol className="divide-y divide-line-2">
                {eras.map((e) => <EraRow key={e.id} era={e} current={!e.reversedAt && e.number === current} onChanged={onChanged} />)}
                <li className={cx('flex items-center gap-3 px-4 py-3', current === 1 && 'bg-accent-soft')}>
                    <span className="font-mono text-[12px] font-semibold text-dim w-14 tabular-nums">Era 1</span>
                    <span className="flex-1 text-[13px] text-mute">Before any era</span>
                    {current === 1 && <NowMark />}
                </li>
            </ol>
            {eras.length === 0 && <p className="px-4 py-3 border-t border-line-2 text-[12px] text-dim">No era started yet.</p>}
        </aside>
    );
}

function EraRow({ era: e, current, onChanged }: { era: LogisticsEraSummary; current: boolean; onChanged: () => void }) {
    const fmt = useFormatDate();
    const { rpcAction } = useData();
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const phrase = eraUndoPhrase(e.number);
    // The field draws capitals: what is typed is compared, and sent, in capitals.
    const typedPhrase = typed.trim().toUpperCase();
    const undo = async (ev: React.FormEvent) => {
        ev.preventDefault();
        if (typedPhrase !== phrase) return;
        setBusy(true);
        setError(null);
        try {
            await rpcAction('logistics:undo_era', { eraId: e.id, phrase: typedPhrase });
            onChanged();
        } catch (err: unknown) {
            setError(err instanceof Error && err.message ? err.message : "The era wasn't undone.");
        } finally {
            setBusy(false);
        }
    };
    return (
        <li className={cx('px-4 py-3 flex flex-col gap-2', e.reversedAt && 'opacity-75', current && 'bg-accent-soft')}>
            <div className="flex items-center gap-3">
                <span className="font-mono text-[12px] font-semibold text-ink w-14 tabular-nums">Era {e.number}</span>
                <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold text-ink truncate">{e.name}</span>
                    <span className="block text-[11.5px] text-dim">
                        {fmt.date(e.startedAt)}{e.reversedAt ? ` · undone ${fmt.date(e.reversedAt)}` : e.undoableUntil ? ` · undo until ${fmt.date(e.undoableUntil)}` : ''}
                    </span>
                </span>
                {current && <NowMark />}
                {e.reversedAt ? <StatusChip word="Reversed" size="sm" />
                    : e.undoableUntil && !open ? <ActionButton variant="ghost" size="sm" onClick={() => setOpen(true)}>Undo</ActionButton> : null}
            </div>
            {open && e.undoableUntil && !e.reversedAt && (
                <form onSubmit={undo} className="flex flex-col gap-2 rounded-[10px] border border-line bg-well/50 p-3">
                    <p className="text-[12px] text-ink-2">Stock and wiped kit come back. Paused listings stay paused.</p>
                    <Field label={`Type ${phrase}`}>
                        <TextInput value={typed} onChange={(ev) => setTyped(ev.target.value)} autoComplete="off" spellCheck={false} className="font-mono uppercase" disabled={busy} />
                    </Field>
                    {error && <p role="alert" className="text-[12px] text-risk">{error}</p>}
                    <div className="flex items-center gap-2">
                        <ActionButton type="submit" variant="danger" size="sm" disabled={typedPhrase !== phrase || busy} loading={busy}>Undo era {e.number}</ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={() => { setOpen(false); setTyped(''); setError(null); }} disabled={busy}>Keep it</ActionButton>
                    </div>
                </form>
            )}
        </li>
    );
}
