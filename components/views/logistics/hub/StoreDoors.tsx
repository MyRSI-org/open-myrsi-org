import React, { useState } from 'react';
import { DOOR_ROWS, StoreDoor, type TallyItem } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { canOpenView } from '../../../../lib/viewGates';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { isRemembered } from '../../../../hooks/useReadMemory';
import { usePublishStoreCount, viewerKey } from '../../../../hooks/useStoreCounts';
import { formatAddress } from '../../../../lib/addressable';
import { STORE_ICON } from '../../../../lib/navManifest';
import { STORES, type LogisticsReach, type LogisticsStore } from '../logisticsModel';
import { CRAFTS_READ_CAP } from '../logisticsReads';
import { stageBand, storeHere } from '../storeNav';
import AskKitDialog from '../../quartermaster/dialogs/AskKitDialog';
import WhWithdrawalRequestDialog from '../../warehouse/modals/WhWithdrawalRequestDialog';
import {
    bpCount, bpMemberDoor, bpOrgDoor, qmCount, qmMemberDoor, qmOrgDoor, whCount, whMemberDoor, whOrgDoor, type DoorFigure, type DoorLine,
    type DoorSpec,
} from './doorsModel';
import type { HubReads } from './hubReads';

const LINE_TONE: Record<NonNullable<DoorLine['tone']>, string> = { risk: 'text-risk', warn: 'text-warn', ok: 'text-ok', ink: 'text-ink' };
const LINE_LINK = 'group/link inline-flex items-center gap-1 rounded-sm font-semibold text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors duration-150 hover:text-ink hover:decoration-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** A door's lines: each lead in its status hue and weight, the words after it quiet, then its link (where it goes). */
function Lines({ lines, onLink }: { lines: readonly DoorLine[]; onLink: (view: string) => void }) {
    const gate = useViewGateContext();
    return (
        <>
            {lines.map((l, i) => {
                const link = l.link && canOpenView(l.link.view, gate) ? l.link : null;
                return (
                    <p key={`${l.lead ?? ''}|${l.text}`} className={cx(i > 0 && 'mt-0.5')}>
                        {l.lead && <b className={cx('font-semibold', LINE_TONE[l.tone ?? 'ink'])}>{l.lead}</b>}
                        {l.text}
                        {link && (
                            <>
                                {' '}
                                <button type="button" onClick={() => onLink(link.view)} className={LINE_LINK}>
                                    {link.label}
                                    <i aria-hidden="true" className="fa-solid fa-arrow-right text-[9px] transition-transform duration-150 group-hover/link:translate-x-0.5" />
                                </button>
                            </>
                        )}
                    </p>
                );
            })}
        </>
    );
}

/**
 * The doors' grid: two across from md, three from xl (a door needs room for three figures; at lg beside the sidebar a
 * cell is too narrow for a five-digit figure), the third door under the first two at md, as wide as both.
 */
const GRID: Readonly<Record<number, string>> = { 1: 'md:max-w-[34rem]', 2: 'md:grid-cols-2', 3: 'md:grid-cols-2 xl:grid-cols-3' };

/**
 * DECISIONS 5 "The doors become the Overview page"); the Overview opens on the stores' doors; one per store the viewer
 * can open (logisticsReach.doors; its permission AND its module, the store section's own gates), in the section row's
 * order; stacked on a phone, two across from md, three from xl, their rows shared so the figures and buttons sit
 * level. A door is the store's work side for whoever works it (the queue as its one button, filled while work waits)
 * and the member side for everyone else (what is theirs, and their verb). A member's verbs act here: Ask for kit and
 * Withdraw commodities open their form with a picker over the same server-gated read the store's page uses, Request a
 * craft opens Craftable. The first member verb on a member's Overview is the page's one filled button.
 *
 * The doors also publish each store's section count (the section row, its sheet and the sidebar's Logistics count)
 * from the reads made here.
 */
export default function StoreDoors({ reach, reads, now }: { reach: LogisticsReach; reads: HubReads; now: number }) {
    const { setActiveView } = useNavActions();
    const { currentUser } = useAuth();
    const gate = useViewGateContext();
    const go = (view: string, band?: string) => { if (band) stageBand(view, band); setActiveView(view); };
    // A figure with somewhere to go is a target only when the viewer may open that page (hidden, never greyed).
    const figuresOf = (figures: readonly DoorFigure[]): TallyItem[] => figures.map(({ to, ...f }) => (
        to && canOpenView(to.view, gate) ? { ...f, onSelect: () => go(to.view, to.band), selectWords: to.words } : f
    ));
    const meId = currentUser?.id ?? null;
    const viewer = viewerKey(meId);
    const [asking, setAsking] = useState(false);
    const [withdrawing, setWithdrawing] = useState(false);
    const { sections } = storeHere('logistics', gate);
    const stock = { status: reads.warehouse.status, stock: reads.warehouse.stock, requests: reads.warehouse.requests, stockCut: reads.warehouse.stockCut };

    // Each store's count, as its section and the sidebar draw it (lib/navManifest.ts logisticsCountingStores).
    const qmVersion = reach.doors.quartermaster;
    usePublishStoreCount(viewer, 'quartermaster', qmVersion ? qmCount(qmVersion, reads.queue.state, reads.mine.state, reach.qmFigures ? reads.qmFigures.state : null) : undefined, qmVersion !== null);
    usePublishStoreCount(viewer, 'warehouse', whCount(stock), reach.doors.warehouse === 'org');
    usePublishStoreCount(viewer, 'blueprints', bpCount(reads.crafts.state, meId, CRAFTS_READ_CAP), reach.doors.blueprints === 'org');

    const spec = (store: LogisticsStore): DoorSpec | null => {
        const version = reach.doors[store];
        if (version === null) return null;
        if (store === 'quartermaster') {
            return version === 'org'
                ? qmOrgDoor({ figures: reach.qmFigures ? reads.qmFigures.state : null, queue: reads.queue.state, overdue: reads.overdue.state, now })
                : qmMemberDoor({ mine: reads.mine.state, canAsk: reach.askKit, now });
        }
        if (store === 'warehouse') {
            return version === 'org'
                // A door's figure carries no mark, so it waits for the read (the panel below draws what is remembered).
                ? whOrgDoor({ stock, short: !reach.commodityShort ? null : isRemembered(reads.stockShort.state) ? { status: 'loading' } : reads.stockShort.state, now })
                : whMemberDoor({ stock, meId, canWithdraw: reach.withdraw });
        }
        return version === 'org'
            ? bpOrgDoor({ board: reads.board.state, crafts: reads.crafts.state, craftsCap: CRAFTS_READ_CAP, meId, now })
            : bpMemberDoor({ registry: reads.registry.state, crafts: reads.crafts.state, craftsCap: CRAFTS_READ_CAP, meId, canRequest: reach.requestCraft });
    };
    // Only the stores whose section the viewer may open (the same gates as the section row).
    const doors = STORES
        .map((s) => ({ section: sections.find((x) => x.key === s) ?? null, spec: spec(s) }))
        .filter((d): d is { section: NonNullable<typeof d.section>; spec: DoorSpec } => d.section !== null && d.spec !== null);
    if (doors.length === 0) return null;
    // A member's Overview has one filled button: their first verb (the hub's old first act). Never on the org page.
    const firstVerb = reach.version === 'member' ? doors.find((d) => d.spec.version === 'member' && d.spec.act)?.spec.store ?? null : null;
    // Side by side, the doors share their rows (head, figures, work), so every door's figures and button sit level.
    const aligned = doors.length >= 2;

    return (
        <>
            <div
                role="list"
                aria-label="Stores"
                data-store-doors=""
                className={cx('grid grid-cols-1 gap-4', GRID[Math.min(doors.length, 3)])}
            >
                {doors.map(({ section, spec: d }, i) => {
                    const act = d.act;
                    return (
                        <div
                            role="listitem"
                            key={d.store}
                            className={cx('flex min-w-0', aligned && DOOR_ROWS, doors.length === 3 && i === 2 && 'md:col-span-2 xl:col-span-1')}
                        >
                            <StoreDoor
                                className="w-full"
                                aligned={aligned}
                                data-testid={`door-${d.store}`}
                                icon={STORE_ICON[d.store]}
                                name={d.name}
                                // One purpose per store, the section's own (the section row's sheet says the same); a
                                // member's door adds its verb.
                                purpose={d.verb ? `${section.purpose}. ${d.verb}` : section.purpose}
                                onOpen={() => setActiveView(section.address.view)}
                                href={formatAddress('/', { view: section.address.view })}
                                figures={figuresOf(d.figures)}
                                loading={d.loading}
                                index={i}
                                lines={d.lines.length > 0 ? <Lines lines={d.lines} onLink={(view) => go(view)} /> : undefined}
                                act={act === null ? null : act.kind === 'view'
                                    ? { label: act.label, count: act.count, primary: firstVerb === d.store, onSelect: () => setActiveView(act.view), testId: `door-${d.store}-act` }
                                    : {
                                        label: act.label, count: null, primary: firstVerb === d.store, testId: `door-${d.store}-act`,
                                        onSelect: () => (act.kind === 'ask' ? setAsking(true) : setWithdrawing(true)),
                                    }}
                            />
                        </div>
                    );
                })}
            </div>
            {asking && <AskKitDialog onClose={() => setAsking(false)} onDone={() => reads.mine.reload()} />}
            {reach.withdraw && (
                <WhWithdrawalRequestDialog
                    isOpen={withdrawing}
                    stock={null}
                    pickFrom={reads.warehouse.status === 'ok' ? reads.warehouse.stock : null}
                    pickState={reads.warehouse.status}
                    pickCut={reads.warehouse.stockCut}
                    onRetryPick={reads.warehouse.reload}
                    onClose={() => setWithdrawing(false)}
                    onSubmitted={reads.warehouse.reload}
                />
            )}
        </>
    );
}
