import React, { ReactNode, useLayoutEffect, useRef } from 'react';
import { ActionButton, ModuleHeader, TabStrip, type HeaderAct, type ModuleSection, type TabItem } from '../../shared/ui';
import { useNavActions } from '../../../contexts/useNavActions';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { formatAddress } from '../../../lib/addressable';
import { logisticsCountingStores } from '../../../lib/navManifest';
import { LOGISTICS_NAV, visibleActions } from '../../../lib/moduleNav';
import { TOOL_BUTTON } from './LogisticsFrame';
import { useAuth } from '../../../contexts/AuthContext';
import { useStoreCounts, viewerKey, type StoreCounts } from '../../../hooks/useStoreCounts';
import { STORES, type LogisticsStore } from './logisticsModel';
import { markTabChoice, storeHere, takeTabChoice, type PageCounts } from './storeNav';

/**
 * A section's count from the store counts: only a store's own section, only a store that counts for this viewer now
 * (a count read before a permission changed is not drawn), and 0 draws nothing.
 */
function sectionCount(counts: StoreCounts, key: string, counting: readonly LogisticsStore[]): Pick<ModuleSection, 'count' | 'urgent' | 'countWord' | 'countTone' | 'countFloor'> {
    if (!(STORES as readonly string[]).includes(key) || !counting.includes(key as LogisticsStore)) return {};
    const c = counts[key as LogisticsStore];
    return c && c.n > 0 ? { count: c.n, urgent: c.urgent, countWord: c.word, countTone: c.tone, countFloor: c.floor } : {};
}

/**
 * Every Logistics page opens with the kit ModuleHeader; the module's glyph and "Logistics" as the page's h1, then its
 * sections, which ARE the store switch (Overview, Quartermaster, Warehouse, Blueprints, then Places and Movements; each
 * store with its own glyph, lib/navManifest.ts STORE_ICON). The store you are in is the section row's one lit tab (its
 * glyph in the accent, its word in ink, the accent bar); where the row does not fit (a phone, a tablet beside the
 * sidebar) one button names it with its glyph and opens the list of stores, each one tap away. Every section is on its
 * existing gate: hidden, never greyed.
 *
 * The store's main actions sit in the header (`actions`, primary last; the others in `more`, a phone's More menu);
 * `meta` is a fact about the page. A record page (another member's Q-Record) and an action's page (New era) wear the
 * crumbs-only PageBar instead.
 */
export default function LogisticsHeader({ view, meta, actions, more }: { view: string; meta?: ReactNode; actions?: ReactNode; more?: readonly HeaderAct[] }) {
    const { setActiveView } = useNavActions();
    const { currentUser } = useAuth();
    const gate = useViewGateContext();
    const { sections, here } = storeHere(view, gate);
    // Each store's section carries what waits on the viewer there (the queue for whoever works it, your overdue kit, your
    // bench), from the reads Logistics pages already made; quiet unless urgent, and nothing for a store not read or whose
    // read failed (never a 0 for "could not tell").
    const counts = useStoreCounts(viewerKey(currentUser?.id));
    const counting = logisticsCountingStores(gate);
    const items: ModuleSection[] = sections.map((s) => ({
        key: s.key,
        label: s.label,
        icon: s.icon,
        purpose: s.purpose,
        startsGroup: s.startsGroup,
        ...sectionCount(counts, s.key, counting),
        current: here?.section.key === s.key,
        onSelect: () => setActiveView(s.address.view),
        href: formatAddress('/', { view: s.address.view }),
    }));
    // The Overview's own actions (New era, admin:data:era), on their gates; a store's are the page's (`actions`).
    const moduleActions = here?.section.key === 'overview' ? visibleActions(LOGISTICS_NAV, gate) : [];
    const all = moduleActions.length > 0 ? (
        <>
            {actions}
            {moduleActions.map((a) => (
                <ActionButton key={a.key} variant="ghost" size="sm" className={TOOL_BUTTON} icon={<i className={`fa-solid ${a.icon} text-[11px]`} aria-hidden="true" />}
                    onClick={() => setActiveView(a.address.view)} data-testid={`logistics-${a.key}-open`}>
                    {a.label}
                </ActionButton>
            ))}
        </>
    ) : actions;
    return (
        <ModuleHeader
            icon={LOGISTICS_NAV.icon}
            title={LOGISTICS_NAV.label}
            meta={meta}
            actions={all}
            more={more}
            sections={items}
            sectionsLabel={LOGISTICS_NAV.label}
        />
    );
}

/**
 * The section's pages as page tabs at the top of the body (Armoury · Requests · Catalogue · My record; Stock ·
 * Withdrawals · Catalogue · Ledger; Requests · Craftable · Registry; Summary · Below level), the page you are on
 * selected, a count where work waits (amber when it is the viewer's). Only the pages the viewer may open; a section
 * with one page draws none. A tab goes to its page; the new page's strip takes the focus back.
 */
export function StorePageTabs({ view, counts = {} }: { view: string; counts?: PageCounts }) {
    const { setActiveView } = useNavActions();
    const gate = useViewGateContext();
    const { here } = storeHere(view, gate);
    if (!here || here.section.pages.length < 2) return null;
    const pages = here.section.pages;
    const items: TabItem[] = pages.map((p) => {
        const c = counts[p.address.view];
        const n = c?.n;
        return n != null && n > 0
            ? { key: p.key, label: p.label, badge: n, tone: c?.tone ?? (c?.urgent ? 'warn' : undefined), badgeWord: c?.word, badgeFloor: c?.floor }
            : { key: p.key, label: p.label };
    });
    return (
        <PageTabs
            label={`${here.section.label} pages`}
            items={items}
            value={here.page.key}
            onChange={(key) => {
                const p = pages.find((x) => x.key === key);
                if (!p || p.key === here.page.key) return;
                markTabChoice();
                setActiveView(p.address.view);
            }}
        />
    );
}

/** Page tabs (the kit TabStrip, sans page tabs that wrap and never scroll); the selected tab takes the focus after a tab choice. */
export function PageTabs({ label, items, value, onChange }: { label: string; items: TabItem[]; value: string; onChange: (key: string) => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (takeTabChoice()) ref.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }, []);
    return (
        <div ref={ref} data-store-pages="">
            <TabStrip aria-label={label} items={items} value={value} onChange={onChange} />
        </div>
    );
}
