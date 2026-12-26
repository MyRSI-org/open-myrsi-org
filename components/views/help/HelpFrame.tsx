import React, { useLayoutEffect, useRef } from 'react';
import { ActionButton } from '../../shared/ui';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import TabStrip, { type TabItem } from '../../shared/ui/surface/TabStrip';
import { useNavActions } from '../../../contexts/useNavActions';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useReportSheet } from '../../help/report/reportSheetContext';
import { canOpenView } from '../../../lib/viewGates';

/** Help's pages. Each is its own view and so its own address (`?view=changelog`): a tab pressed is a view change, one history entry; one walked to by the arrow keys replaces it. */
export type HelpTab = 'help' | 'changelog' | 'whats-coming' | 'tos';

const HELP_TABS: readonly { key: HelpTab; label: string }[] = [
    { key: 'help', label: 'Answers' },
    { key: 'changelog', label: 'Changelog' },
    { key: 'tos', label: 'Terms for clients' },
];

// The new page's strip takes the focus back after a tab choice (the view remounts under its key), never on a plain arrival.
const TAB_CHOICE_MS = 4000;
let tabChoiceAt: number | null = null;
const takeTabChoice = (): boolean => {
    const at = tabChoiceAt;
    tabChoiceAt = null;
    return at !== null && Date.now() - at <= TAB_CHOICE_MS;
};

/**
 * Help's frame: the module header, its two acts (Report a problem, Ask for a feature: they start something, so they stay
 * buttons) and the pages as kit TabStrip page tabs, hidden where the viewer cannot open them. The strip sits in the
 * header's band, so it holds its place whichever page is open and whatever that page's width.
 */
export default function HelpFrame({ tab, meta, children }: { tab: HelpTab; meta?: React.ReactNode; children: React.ReactNode }) {
    const nav = useNavActions();
    const gate = useViewGateContext();
    const reportSheet = useReportSheet();
    const stripRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        if (takeTabChoice()) stripRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }, []);

    const items: TabItem[] = HELP_TABS
        .filter((t) => t.key === tab || canOpenView(t.key, gate))
        .map((t) => ({ key: t.key, label: t.label, testId: `help-tab-${t.key}` }));

    return (
        <div className="h-full flex flex-col overflow-hidden" data-help-frame={tab}>
            <ModuleHeader
                icon="fa-life-ring"
                title="Help"
                meta={meta}
                sections={[]}
                sectionsLabel="Help"
                actions={reportSheet ? (
                    <>
                        <ActionButton variant="ghost" size="sm" onClick={() => reportSheet.openReport('bug')} icon={<i aria-hidden="true" className="fa-solid fa-bug" />}>
                            Report a problem
                            <kbd className="ml-1.5 hidden font-mono text-[10px] text-faint md:inline">Alt+B</kbd>
                        </ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={() => reportSheet.openReport('ask')} icon={<i aria-hidden="true" className="fa-solid fa-lightbulb" />}>
                            Ask for a feature
                        </ActionButton>
                    </>
                ) : undefined}
            />
            {/* One band with the header: drawn over the header's own bottom rule (-mt-px), the strip's rule the band's foot. */}
            <div ref={stripRef} className="relative -mt-px shrink-0 border-b border-line-2 bg-chrome px-4 md:px-8" data-help-tabs="">
                <TabStrip
                    aria-label="Help pages"
                    items={items}
                    value={tab}
                    ruled={false}
                    onChange={(key) => {
                        if (key === tab) return;
                        tabChoiceAt = Date.now();
                        nav.setActiveView(key);
                    }}
                    // A tab pressed is a history step; one walked to by an arrow key, Home or End swaps the entry in place.
                    onKeySelect={(key) => {
                        if (key === tab) return;
                        tabChoiceAt = Date.now();
                        nav.replaceActiveView(key);
                    }}
                />
            </div>
            {children}
        </div>
    );
}
