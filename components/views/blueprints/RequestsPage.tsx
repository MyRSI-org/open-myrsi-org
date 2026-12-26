import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, FilterBar, Money, Pager, StatusChip, usePagedRows, usePageSize } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useData } from '../../../contexts/DataContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { storeItemOf } from '../../../lib/addressable';
import { withViewTransition } from '../../../lib/motion';
import type { BlueprintRequest } from '../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { PageUnavailable, PanelFreshness, PanelLoading } from '../logistics/HubPanel';
import {
    ACT_LABEL, ACT_RPC, CRAFT_WORD, REQUEST_LIST_CAP as LIST_CAP, craftActs, craftParties, craftWhen, inScope, isLive, onBench, requestScopes, scopeHeadline,
    type BlueprintCan, type CraftAct, type RequestScope,
} from './blueprintsModel';
import type { BlueprintsChrome } from './BlueprintsView';
import CraftMaterials from './CraftMaterials';
import { craftCardShown } from './craftCardModel';

const SCOPE_LABEL: Record<RequestScope, string> = { craft: 'For me to craft', open: 'Open board', mine: 'My requests', all: 'All' };

/**
 * 1j — craft requests: what is being crafted and for whom. A crafter lands on their bench (For me to craft), then the open
 * board; everyone has their own requests. The scope's figure leads; one divided panel below it, each row the item, its
 * state, who it is for and who is making it, the offer and the note, and only the acts this viewer has (blueprintsModel
 * craftActs). Only the oldest row with work to do carries the filled act; a ready row takes the ok rule. Live when the staff
 * relay reaches the viewer, "As of" otherwise. The crafting notice lands on its build: that request alone, on the scope that
 * holds it, under a Request facet that clears back to the list; one the read does not hold (taken, closed, not this viewer's
 * to see) opens the page as it is and corrects the address in place.
 */
export default function RequestsPage({ can, meId, isClient, live, chrome, onCraftable }: {
    can: BlueprintCan;
    meId: number | null;
    isClient: boolean;
    live: boolean;
    chrome: BlueprintsChrome;
    onCraftable?: () => void;
}) {
    // The store reads the requests once (BlueprintsView), so every Blueprints page's Requests tab can count your bench.
    const read = chrome.requests;
    const rows = useMemo(() => (read.state.status === 'ok' ? read.state.data : []), [read.state]);
    const scopes = requestScopes(can, rows.some((r) => onBench(r, meId)));
    const nav = useNavigation();
    const namedRef = storeItemOf('blueprints', nav.storeItem);
    const named = namedRef !== null ? Number(namedRef) : null;
    const namedRow = named !== null ? rows.find((r) => r.id === named) ?? null : null;
    const namedMissing = named !== null && read.state.status === 'ok' && namedRow === null;
    useEffect(() => { if (namedMissing) nav.replaceStoreItem('blueprints', null); }, [namedMissing, nav]);
    const clearNamed = () => { if (named !== null) nav.openStoreItem('blueprints', null); };
    const [picked, setPicked] = useState<RequestScope | null>(null);
    const namedScope = namedRow ? scopes.find((s) => inScope(namedRow, s, meId)) ?? null : null;
    const scope: RequestScope = picked !== null && scopes.includes(picked) ? picked : namedScope ?? scopes[0];
    const [now] = useState(() => Date.now());
    // Live work first (oldest waiting at the top), then what closed, newest first.
    const scoped = rows.filter((r) => inScope(r, scope, meId)).sort((a, b) => (Number(isLive(b)) - Number(isLive(a))) || (isLive(a) ? a.createdAt.localeCompare(b.createdAt) : b.updatedAt.localeCompare(a.updatedAt)));
    const shown = namedRow ? [namedRow] : scoped;
    const cut = rows.length >= LIST_CAP;
    const count = (s: RequestScope) => rows.filter((r) => inScope(r, s, meId) && (s === 'all' || s === 'mine' ? isLive(r) : true)).length;
    const head = scopeHeadline(scope, scoped);
    const at = read.state.status === 'ok' ? read.state.at : null;
    // The one filled act on the page: the oldest row that has work for this viewer.
    const leadId = shown.find((r) => craftActs(r, meId, can).some((a) => a !== 'release' && a !== 'cancel'))?.id ?? null;
    const pick = (s: RequestScope) => withViewTransition(() => { setPicked(s); clearNamed(); });
    const [per, setPer] = usePageSize('blueprints.requests');
    const paged = usePagedRows(shown, per, `${scope}|${named ?? ''}`);
    const listRef = useRef<HTMLHeadingElement>(null);

    return (
        <>
            {chrome.header(read.state.status === 'ok' ? <PanelFreshness live={live} at={at} /> : undefined)}
            <LogisticsBody tabs={chrome.tabs}>
                {read.state.status === 'loading' && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the craft requests" /></div>}
                {read.state.status === 'unavailable' && <PageUnavailable what="the craft requests" onRetry={read.reload} />}
                {read.state.status === 'ok' && (
                    <>
                        <section aria-label={SCOPE_LABEL[scope]} className="lg-panel flex flex-wrap items-end justify-between gap-x-6 gap-y-4 rounded-[13px] border border-line bg-panel px-5 py-5 bg-linear-150 from-accent-soft to-transparent to-55%">
                            <div className="flex items-baseline gap-3 min-w-0">
                                <span className={cx('text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums', head.n > 0 ? 'text-ink' : 'text-mute')} data-testid="craft-headline">{head.n.toLocaleString('en-GB')}{cut ? '+' : ''}</span>
                                <span className="text-[14px] text-ink-2">{head.words}</span>
                            </div>
                        </section>
                        {(scopes.length > 1 || namedRow) && (
                            <FilterBar
                                label="Filter the craft requests"
                                facets={namedRow ? [{
                                    key: 'request', name: 'Request', icon: 'fa-hammer', anyLabel: 'Every request', value: namedRow.id,
                                    options: [{ value: namedRow.id, label: `${namedRow.quantity}× ${namedRow.itemName}` }],
                                    onChange: (v: string | number | null) => { if (v === null) withViewTransition(clearNamed); },
                                }] : undefined}
                                quick={scopes.length > 1 ? {
                                    label: 'Show', value: scope, defaultValue: scopes[0], onChange: (k) => pick(k as RequestScope), tone: (k) => (k === 'craft' ? 'accent' : 'neutral'),
                                    options: scopes.map((s) => ({ key: s, label: SCOPE_LABEL[s], count: s === 'all' ? null : count(s) })),
                                } : undefined}
                                onClearAll={() => pick(scopes[0])}
                            />
                        )}
                        {cut && <p className="text-[12px] text-warn">The newest {LIST_CAP.toLocaleString('en-GB')} requests are shown.</p>}
                        {shown.length === 0 ? (
                            <section className="lg-panel flex flex-wrap items-center gap-3 rounded-[13px] border border-line bg-panel px-5 py-5">
                                <p className="text-[13.5px] text-mute">{scope === 'craft' ? 'Nothing on your bench.' : scope === 'open' ? 'The board is clear.' : scope === 'mine' ? 'You have no craft requests.' : 'No craft requests yet.'}</p>
                                {scope === 'craft' && scopes.includes('open') && count('open') > 0 && <ActionButton variant="link" size="sm" onClick={() => pick('open')}>Open board</ActionButton>}
                                {scope === 'mine' && can.request && onCraftable && <ActionButton variant="link" size="sm" onClick={onCraftable}>See what can be crafted</ActionButton>}
                            </section>
                        ) : (
                            <div className="flex min-w-0 flex-col">
                            <section aria-label="Craft requests" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden">
                                <h2 ref={listRef} tabIndex={-1} className="sr-only">Craft requests</h2>
                                <ul className="divide-y divide-line-2">
                                    {paged.rows.map((r, i) => <CraftRow key={r.id} req={r} index={i} meId={meId} can={can} now={now} isClient={isClient} lead={r.id === leadId} onDone={read.reload} />)}
                                </ul>
                            </section>
                            <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="requests" nounOne="request" focusRef={listRef} label="Craft request pages"
                                size={per} onSize={setPer} onPage={(n) => withViewTransition(() => paged.setPage(n))} />
                            </div>
                        )}
                    </>
                )}
            </LogisticsBody>
        </>
    );
}

function CraftRow({ req: r, index, meId, can, now, isClient, lead, onDone }: {
    req: BlueprintRequest;
    index: number;
    meId: number | null;
    can: BlueprintCan;
    now: number;
    isClient: boolean;
    lead: boolean;
    onDone: () => void;
}) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [busy, setBusy] = useState<CraftAct | null>(null);
    const acts = craftActs(r, meId, can);
    const { forWhom, maker } = craftParties(r, meId);
    const live = isLive(r);
    const run = async (act: CraftAct) => {
        if (act === 'cancel') {
            const ok = await confirm({ title: 'Cancel this request?', message: `${r.quantity}× ${r.itemName} closes.`, confirmText: 'Cancel the request', variant: 'warning' });
            if (!ok) return;
        }
        setBusy(act);
        try {
            await rpcAction(ACT_RPC[act], { requestId: r.id });
            onDone();
        } catch (err) {
            addToast("That didn't go through", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(null);
        }
    };
    const primary = acts.find((a) => a !== 'release' && a !== 'cancel');
    return (
        <li
            className={cx(
                'lg-rise flex flex-col gap-2 px-5 py-4 transition-colors hover:bg-well/40',
                !live && 'opacity-75',
                r.status === 'ready' && 'shadow-[inset_3px_0_0_var(--sf-ok)] bg-ok/4',
            )}
            style={{ '--i': Math.min(index, 10) } as React.CSSProperties}
            data-testid={`craft-${r.id}`}
        >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <h3 className="text-[15px] font-semibold text-ink">{r.quantity.toLocaleString('en-GB')}× {r.itemName}</h3>
                <StatusChip word={CRAFT_WORD[r.status]} size="sm" />
                <span className="ml-auto font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint">{craftWhen(r, meId, now)}</span>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-64">
                    <p className="text-[13px] text-ink-2">
                        For <span className="font-semibold text-ink">{forWhom}</span>
                        {maker === 'you' ? null : maker ? <> · made by <span className="font-semibold text-ink">{maker}</span></> : !isClient ? <> · <span className="text-dim">nobody has claimed it</span></> : null}
                        {r.offerPriceUec != null && <> · offered <Money amount={r.offerPriceUec} size="inline" unit tone="ink" /></>}
                    </p>
                    {r.materialsNote && <p className="mt-1 text-[13px] italic text-ink-2">&ldquo;{r.materialsNote}&rdquo;</p>}
                    {r.cancelReason && <p className="mt-1 text-[12.5px] text-risk">Cancelled: {r.cancelReason}</p>}
                </div>
                {acts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        {acts.filter((a) => a !== primary).map((a) => (
                            <ActionButton key={a} variant="ghost" size="sm" onClick={() => { void run(a); }} loading={busy === a} disabled={busy !== null && busy !== a} className={TOOL_BUTTON}>{ACT_LABEL[a]}</ActionButton>
                        ))}
                        {primary && (
                            <ActionButton variant={lead ? 'primary' : 'ghost'} size="sm" onClick={() => { void run(primary); }} loading={busy === primary} disabled={busy !== null && busy !== primary} className={TOOL_BUTTON}>
                                {ACT_LABEL[primary]}
                            </ActionButton>
                        )}
                    </div>
                )}
            </div>
            {/* The claiming crafter's materials, checked against the stores now. */}
            {craftCardShown(r, meId, can.craft) && <CraftMaterials craft={r} />}
        </li>
    );
}
