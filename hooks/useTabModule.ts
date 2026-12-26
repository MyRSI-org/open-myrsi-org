import { useMemo } from 'react';
import { useViewGateContext } from './useJumpTo';
import { tabSectionOf, visibleTabSections, type TabModuleKey, type TabPageDef, type VisibleTabSection } from '../lib/moduleNav';
import type { ViewGateContext } from '../lib/navManifest';

/** Where a tab sits among the viewer's sections. */
export interface TabHere {
    readonly section: VisibleTabSection;
    readonly page: TabPageDef;
}

/**
 * A tab-state module's sections for this viewer (lib/moduleNav.ts `visibleTabSections`, the view's existing gates) and
 * where `tab` sits among them. A tab the viewer cannot open (a key stored by another session, a page gone from their
 * role) lands on `fallback`, then on their first page, so a page that is not drawn as a tab is never drawn as content
 * either. With no section at all (the view itself shut for this viewer, so it is not opened) the tab is left as it is.
 *
 * `duty` is the duty facts a page gate also reads (ViewGateContext `duty`), handed in by a view that reads the duty board
 * (Dispatch's Crews and Shifts); absent, the gates see none.
 */
export function useTabModule(
    module: TabModuleKey, tab: string, fallback: string, duty?: ViewGateContext['duty'],
): { sections: VisibleTabSection[]; here: TabHere | null; tab: string } {
    const base = useViewGateContext();
    const mode = duty?.mode;
    const withheld = duty?.elementsWithheld;
    const offClient = duty?.offClientRole;
    const ctx = useMemo<ViewGateContext>(
        () => (mode === undefined ? base : { ...base, duty: { mode, elementsWithheld: withheld === true, offClientRole: offClient === true } }),
        [base, mode, withheld, offClient],
    );
    const sections = useMemo(() => visibleTabSections(module, ctx), [module, ctx]);
    const here = tabSectionOf(sections, tab) ?? tabSectionOf(sections, fallback)
        ?? (sections[0] ? { section: sections[0], page: sections[0].pages[0] } : null);
    return { sections, here, tab: here?.page.key ?? tab };
}
