import React, { ReactNode } from 'react';
import ModuleHeader, { type ModuleSection } from '../ui/surface/ModuleHeader';
import TabStrip from '../ui/surface/TabStrip';
import type { TabHere } from '../../../hooks/useTabModule';
import { TAB_MODULE_NAV, type TabModuleKey, type TabPageDef, type VisibleTabSection } from '../../../lib/moduleNav';

/**
 * The kit ModuleHeader with the module's sections from lib/moduleNav.ts (hooks/useTabModule.ts), and the current section's pages as TabStrip page tabs at
 * the top of the content. Composition only: the kit parts are used as they are, so every rule they hold (one accent mark, hidden never greyed, the phone's
 * section sheet, sans sentence-case words) holds here too.
 */

/** What waits on a page, by tab key. Null, undefined or 0 draws nothing. */
export type TabCounts = Readonly<Record<string, number | null | undefined>>;

const sumOf = (pages: readonly TabPageDef[], counts: TabCounts): number =>
    pages.reduce((n, p) => (p.rollUp === false ? n : n + Math.max(0, counts[p.key] ?? 0)), 0);

export interface TabModuleHeaderProps {
    module: TabModuleKey;
    sections: readonly VisibleTabSection[];
    here: TabHere | null;
    /** Go to a tab (a section goes to its first page). */
    onTab: (tab: string) => void;
    counts?: TabCounts;
    /** Tab keys whose count is work waiting on the viewer (drawn amber). */
    urgent?: readonly string[];
    meta?: ReactNode;
    actions?: ReactNode;
}

/** The module's one header: its glyph and name, a fact, the actions, and the sections the viewer may open. */
export function TabModuleHeader({ module, sections, here, onTab, counts = {}, urgent = [], meta, actions }: TabModuleHeaderProps) {
    const def = TAB_MODULE_NAV[module];
    const items: ModuleSection[] = sections.map((s) => {
        const count = sumOf(s.pages, counts);
        return {
            key: s.key,
            label: s.label,
            icon: s.icon,
            purpose: s.purpose,
            count: count > 0 ? count : null,
            urgent: s.pages.some((p) => urgent.includes(p.key) && (counts[p.key] ?? 0) > 0),
            current: here?.section.key === s.key,
            onSelect: () => onTab(s.pages[0].key),
        };
    });
    return <ModuleHeader icon={def.icon} title={def.label} meta={meta} actions={actions} sections={items} sectionsLabel={def.label} />;
}

/** The current section's pages as page tabs; nothing when the section has one page. */
export function SectionPageTabs({ here, onTab, counts = {}, urgent = [], className }: { here: TabHere | null; onTab: (tab: string) => void; counts?: TabCounts; urgent?: readonly string[]; className?: string }) {
    if (!here || here.section.pages.length < 2) return null;
    return (
        <TabStrip
            aria-label={`${here.section.label} pages`}
            className={className}
            value={here.page.key}
            onChange={onTab}
            items={here.section.pages.map((p) => {
                const n = counts[p.key];
                return n != null && n > 0 ? { key: p.key, label: p.label, badge: n, tone: urgent.includes(p.key) ? 'warn' as const : undefined } : { key: p.key, label: p.label };
            })}
        />
    );
}

/** One fact in a header's meta: a phrase, or a phrase in a state colour (risk for what is critical, ok for what is live). */
export type MetaFact = string | { readonly text: string; readonly tone: 'risk' | 'warn' | 'ok' } | null | false | undefined;

/**
 * A quiet run of facts for a header's meta ("3 active allies · 12 in the directory"); empty parts are left out. Pass the
 * parts most telling first: where the header has no room for them all, whole facts drop from the end (each fact with
 * its separator is one unbreakable item on a one-line row that clips what wraps), so a fact is never cut mid-word.
 */
export function MetaFacts({ parts }: { parts: readonly MetaFact[] }) {
    const shown = parts.filter((p): p is string | { readonly text: string; readonly tone: 'risk' | 'warn' | 'ok' } => !!p);
    if (shown.length === 0) return null;
    return (
        <span data-meta-facts="" className="flex h-4 flex-wrap overflow-hidden leading-4">
            {shown.map((p, i) => {
                const text = typeof p === 'string' ? p : p.text;
                return (
                    <span key={text} data-fact-item="" className="whitespace-pre">
                        {i > 0 && ' · '}
                        {typeof p === 'string' ? <span data-fact="">{p}</span> : <span data-fact="" data-fact-tone={p.tone} className={p.tone === 'risk' ? 'text-risk' : p.tone === 'ok' ? 'text-ok' : 'text-warn'}>{p.text}</span>}
                    </span>
                );
            })}
        </span>
    );
}
