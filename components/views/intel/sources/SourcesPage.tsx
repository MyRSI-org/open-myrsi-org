import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { canOpenConsolePage } from '../../../../lib/navManifest';
import type { IntelFeedRow, IntelSourceRow } from '../../../../lib/intelReads';
import type { IntelSourceTier } from '../../../../lib/intelVocab';
import { formatUserDate } from '../../../../lib/time';
import { ActionButton, MonoLabel, RowTable, Segmented, StatusChip, type Column } from '../../../shared/ui';
import Panel from '../../../shared/ui/surface/Panel';
import { BlockSkeleton, Unavailable } from '../../government/shell/states';
import { levelName, sourceLines, type SourceLine } from '../flowsModel';
import { intelAct, readIntel, useIntelReader, wordsOf } from '../intelClient';
import {
    DRIFT_LINE, TIER_WEIGHT, agreementOf, agreementScale, agreementWordsOf, lastMeasured, sourceSubline, standingDrifts, tierWord,
    type Drift,
} from './sourcesModel';

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; lines: SourceLine[] };

const TIERS = [{ value: 'trusted', label: 'Trusted' }, { value: 'accepted', label: 'Accepted' }, { value: 'review', label: 'Review' }] as const;

const pct = (rate: number): string => `${Math.max(0, Math.min(100, rate * 100))}%`;

/**
 * Sources (Intelligence 12e / 1k, intel:manage; quieter in x6): who we take intel from and how far each is trusted. A drift
 * the nightly made stands at the top with its reason, its date and the officer's two acts (Restore the tier it came down
 * from, Block); then each measured source on one 0 to 100 scale with the drift line at 50%, its figure and its overlap;
 * then the table, the tier switch with each weight beside it and Block apart. The clearance ladder and caveats are the
 * org's (Admin › Classification): read-only here, with the link for those who may change them.
 */
export default function SourcesPage() {
    const { addToast } = useNotification();
    const { ladder, markers } = useIntelReader();
    const { openConsole } = useNavActions();
    const gate = useViewGateContext();
    const [load, setLoad] = useState<Load>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const [busy, setBusy] = useState<string | null>(null);
    const baseId = useId();
    // Where focus goes once a drift band's act lands: the band leaves on the re-read, its button with it.
    const headRef = useRef<HTMLHeadingElement>(null);

    useEffect(() => {
        let live = true;
        Promise.all([
            readIntel<{ intelSources?: IntelSourceRow[] }>('intel_sources'),
            readIntel<{ intelFeeds?: IntelFeedRow[] }>('intel_feeds'),
        ]).then(([s, f]) => {
            if (!live) return;
            if (!Array.isArray(s.intelSources) || !Array.isArray(f.intelFeeds)) { setLoad({ status: 'error' }); return; }
            setLoad({ status: 'ready', lines: sourceLines(s.intelSources, f.intelFeeds) });
        }, () => { if (live) setLoad({ status: 'error' }); });
        return () => { live = false; };
    }, [nonce]);

    const setTier = useCallback(async (line: SourceLine, tier: IntelSourceTier): Promise<boolean> => {
        setBusy(line.key);
        try {
            await intelAct('intel:set_source_tier', {
                tier, ...(line.partnerOrganizationId ? { partnerOrganizationId: line.partnerOrganizationId } : { feedId: line.feedId }),
            });
            addToast(tier === 'blocked' ? `${line.name} is blocked` : `${line.name} is ${tier}`, null, '', { variant: 'success', description: 'The subjects it reported on are re-read on the next tick.' });
            setNonce((n) => n + 1);
            return true;
        } catch (err) {
            addToast(wordsOf(err, "The tier wasn't changed. Try again."), null, '', { variant: 'error' });
            return false;
        } finally {
            setBusy(null);
        }
    }, [addToast]);

    const blockAct = (l: SourceLine) => (l.tier === 'blocked'
        ? <ActionButton size="sm" variant="ghost" loading={busy === l.key} onClick={() => { void setTier(l, 'review'); }}>Unblock</ActionButton>
        : <ActionButton size="sm" variant="danger" loading={busy === l.key} onClick={() => { void setTier(l, 'blocked'); }}>Block</ActionButton>);

    const columns: Column<SourceLine>[] = [
        {
            key: 'source', header: 'Source', width: 'minmax(0,2fr)', phone: true,
            render: (l) => (
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{l.name}</span>
                    <span className="truncate text-[12px] text-mute" data-testid="intel-source-meta">{sourceSubline(l, formatUserDate)}</span>
                    {/* Below sm the table draws only the phone pair: the agreement rides the name's cell, Block the tier's. */}
                    <span className="mt-1 font-mono text-[12px] text-ink-2 tabular-nums sm:hidden" data-testid="intel-source-phone">{agreementWordsOf(agreementOf(l))}</span>
                </span>
            ),
        },
        {
            key: 'tier', header: 'Tier · weight', width: 'minmax(260px,auto)', phone: true,
            render: (l) => (
                <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    {l.tier === 'blocked'
                        ? <StatusChip word="Blocked" size="sm" />
                        : (
                            <>
                                <Segmented label={`${l.name} tier`} size="sm" options={TIERS} value={l.tier} onChange={(v) => { if (v !== l.tier) void setTier(l, v as IntelSourceTier); }} />
                                <span className="font-mono text-[12px] text-mute tabular-nums" data-testid="intel-source-weight">{`weighs ${TIER_WEIGHT[l.tier]}`}</span>
                            </>
                        )}
                    <span className="ml-auto sm:hidden" data-testid="intel-source-phone-act">{blockAct(l)}</span>
                </span>
            ),
        },
        {
            key: 'agreed', header: 'Agreed with us', width: 'minmax(0,1.3fr)', hideBelow: 'md',
            render: (l) => {
                const a = agreementOf(l);
                return <span className={`font-mono text-[12px] tabular-nums ${a.kind === 'measured' ? 'text-ink' : 'text-mute'}`} data-testid="intel-source-agreement">{agreementWordsOf(a)}</span>;
            },
        },
        { key: 'act', header: '', width: '110px', align: 'end', render: blockAct },
    ];

    const levels = [...ladder].sort((a, b) => a.level - b.level);
    const mayEditLadder = canOpenConsolePage('structure.classification', gate);
    const measured = load.status === 'ready' ? lastMeasured(load.lines) : null;

    return (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]" data-testid="intel-sources">
            <section aria-labelledby={`${baseId}-head`} className="flex min-w-0 flex-col gap-5">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h2 id={`${baseId}-head`} ref={headRef} tabIndex={-1} className="text-[17px] font-semibold text-ink">Who we take intel from</h2>
                    {load.status === 'ready' && (
                        <span className="font-mono text-[12px] text-mute tabular-nums" data-testid="intel-sources-count">
                            {[`${load.lines.length} ${load.lines.length === 1 ? 'source' : 'sources'}`, measured ? `measured ${formatUserDate(measured)}` : null].filter(Boolean).join(' · ')}
                        </span>
                    )}
                </div>
                {load.status === 'loading' && <Panel padding="sm"><BlockSkeleton rows={4} label="Loading the sources" /></Panel>}
                {load.status === 'error' && (
                    <Panel padding="sm" data-testid="intel-sources-unavailable"><Unavailable what="the sources" onRetry={() => setNonce((n) => n + 1)} /></Panel>
                )}
                {load.status === 'ready' && (
                    <>
                        {standingDrifts(load.lines).map((d) => (
                            <DriftBand key={d.line.key} d={d} busy={busy === d.line.key} onTier={(t) => { void setTier(d.line, t).then((ok) => { if (ok) headRef.current?.focus(); }); }} />
                        ))}
                        {load.lines.length > 0 && <AgreementScale lines={load.lines} />}
                        <RowTable
                            caption="Intelligence sources"
                            columns={columns}
                            rows={load.lines}
                            rowKey={(l) => l.key}
                            emptyState={<p className="px-5 py-6 text-[13.5px] text-mute">No partner feeds us intel yet.</p>}
                            data-testid="intel-sources-table"
                        />
                    </>
                )}
            </section>

            <aside className="flex flex-col gap-3" aria-labelledby={`${baseId}-ladder`}>
                <div className="flex items-center gap-2">
                    <h2 id={`${baseId}-ladder`} className="text-[15px] font-semibold text-ink">Classification levels</h2>
                    {mayEditLadder && <ActionButton variant="link" size="sm" className="ml-auto" onClick={() => openConsole('structure.classification')}>Change in Admin</ActionButton>}
                </div>
                <Panel padding="rows">
                    <ol className="flex flex-col divide-y divide-line-2" data-testid="intel-sources-ladder">
                        {(levels.length > 0 ? levels : [{ level: 0, name: '' }]).map((l) => (
                            <li key={l.level} className="flex items-center gap-3 px-4 py-2.5">
                                <span className="w-6 font-mono text-[12px] text-faint">{`L${l.level}`}</span>
                                <span className={`font-mono text-[12.5px] font-semibold ${l.name.trim() ? 'text-ink' : 'text-faint'}`}>{levelName(l.level, ladder).toUpperCase()}</span>
                            </li>
                        ))}
                    </ol>
                </Panel>
                {markers.length > 0 && (
                    <>
                        <MonoLabel as="h3" size="md" tone="accent" weight="bold" className="mt-2">Caveats</MonoLabel>
                        <Panel padding="rows">
                            <ul className="flex flex-col divide-y divide-line-2" data-testid="intel-sources-caveats">
                                {markers.map((m) => (
                                    <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                                        <span className="w-16 font-mono text-[12.5px] font-semibold text-ink">{m.code || m.name}</span>
                                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-mute">{m.name}</span>
                                    </li>
                                ))}
                            </ul>
                        </Panel>
                    </>
                )}
            </aside>
        </div>
    );
}

/**
 * A drift standing (the nightly lowered this source and nobody has set it since): when, the source and where it now
 * stands, the reason the nightly wrote, the weight its records now carry, and the officer's two acts, Restore the tier it
 * came down from (a hand-set tier clears the drift) and Block. Either act takes the band away on the re-read, so once it
 * lands the page puts focus on its heading, never on the page body.
 */
function DriftBand({ d, busy, onTier }: { d: Drift; busy: boolean; onTier: (t: IntelSourceTier) => void }) {
    const id = useId();
    const tier = d.line.tier === 'blocked' ? null : d.line.tier;
    const restoreTo = d.restoreTo;
    return (
        <Panel as="section" padding="sm" aria-labelledby={`${id}-t`} data-testid="intel-source-drift" data-source={d.line.key}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-6">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <MonoLabel size="sm" tone="warn" weight="bold" data-testid="intel-source-drift-when">{`Lowered a tier · ${formatUserDate(d.at)}`}</MonoLabel>
                    <h3 id={`${id}-t`} className="text-[15px] font-semibold text-ink">{`${d.line.name} dropped to ${tierWord(d.line.tier)}`}</h3>
                    {d.reason && <p className="text-[13px] leading-[1.55] text-ink-2" data-testid="intel-source-drift-reason">{d.reason}</p>}
                    {tier && <span className="font-mono text-[12px] text-mute tabular-nums">{`Its records now weigh ${TIER_WEIGHT[tier]}`}</span>}
                </div>
                <div className="flex flex-wrap gap-2 sm:flex-none">
                    {restoreTo && <ActionButton size="sm" variant="ghost" loading={busy} onClick={() => onTier(restoreTo)}>{`Restore ${tierWord(restoreTo)}`}</ActionButton>}
                    <ActionButton size="sm" variant="danger" disabled={busy} onClick={() => onTier('blocked')}>Block it</ActionButton>
                </div>
            </div>
        </Panel>
    );
}

/**
 * Agreement on one scale: each measured source at its rate (a quiet fill; under the drift line, the one warm one), its
 * figure and its overlap in mono; the 50% drift line drawn through every track; the sources with no figure named under it
 * in words. Each row says itself in text, so the bar is decoration.
 */
function AgreementScale({ lines }: { lines: readonly SourceLine[] }) {
    const id = useId();
    const { marks, off } = agreementScale(lines);
    const line = pct(DRIFT_LINE);
    return (
        <Panel
            as="section"
            padding="sm"
            aria-labelledby={`${id}-h`}
            data-testid="intel-sources-scale"
            header={(
                <div className="flex flex-wrap items-baseline gap-x-3">
                    <h3 id={`${id}-h`} className="text-[13.5px] font-semibold text-accent">Agreed with what we confirmed</h3>
                    <span className="ml-auto font-mono text-[12px] text-faint">Last 90 days</span>
                </div>
            )}
        >
            {marks.length > 0 && (
                <>
                    <ol className="flex flex-col gap-3" aria-label="Measured sources, highest agreement first">
                        {marks.map((m) => (
                            <li key={m.key} className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,9rem)] sm:items-center" data-testid="intel-source-mark" data-source={m.key}>
                                <span className="truncate text-[13px] text-ink">{m.name}</span>
                                <span aria-hidden="true" className="relative block h-2 rounded-full bg-well">
                                    <span className={`absolute inset-y-0 left-0 rounded-full ${m.under ? 'bg-warn' : 'bg-mute'}`} style={{ width: pct(m.rate) }} data-scale-fill="" />
                                    <span className="absolute -inset-y-1 w-px bg-faint" style={{ left: line }} />
                                </span>
                                <span className="font-mono text-[12.5px] tabular-nums text-ink sm:text-right">
                                    <span data-testid="intel-source-figure">{m.figure}</span>
                                    {m.shared !== null && <span className="text-mute">{` · ${m.shared.toLocaleString('en-GB')} shared`}</span>}
                                </span>
                            </li>
                        ))}
                    </ol>
                    <div aria-hidden="true" className="mt-2 hidden sm:grid sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,9rem)] sm:gap-x-4">
                        <span />
                        <span className="relative block h-4 font-mono text-[10.5px] text-faint">
                            <span className="absolute left-0">0</span>
                            <span className="absolute -translate-x-1/2 text-mute" style={{ left: line }}>50%</span>
                            <span className="absolute right-0">100</span>
                        </span>
                        <span />
                    </div>
                </>
            )}
            {off.length > 0 && (
                <div className={marks.length > 0 ? 'mt-4 border-t border-line-2 pt-3' : ''} data-testid="intel-sources-off-scale">
                    <MonoLabel size="xs" tone="faint">Not on the scale</MonoLabel>
                    <ul className="mt-1.5 flex flex-col gap-1">
                        {off.map((o) => (
                            <li key={o.key} className="flex flex-wrap items-baseline gap-x-3 text-[13px]">
                                <span className="text-ink">{o.name}</span>
                                <span className="font-mono text-[12px] text-mute">{o.words}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Panel>
    );
}
