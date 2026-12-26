import React, { useEffect, useReducer, useSyncExternalStore } from 'react';
import ActionButton from '../shared/ui/surface/ActionButton';
import ModelessSheet from '../shared/ui/surface/ModelessSheet';
import { SkeletonRows } from '../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../shared/ui/surface/useShownAfter';
import { ErrorBoundary } from '../utility/ErrorBoundary';
import { useNavActions } from '../../contexts/useNavActions';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { labelForView } from '../../lib/navManifest';
import { OWN_QUESTION_KEY_VIEWS } from '../../lib/help/panelKeys';
import { preloadWhenIdle } from '../../lib/screenPreload';
import { useReportSheet } from './report/reportSheetContext';
import { useHelpPanel } from './panel/helpPanelContext';
import { HelpAnswers } from './panel/helpAnswersCode';

/**
 * Help for the screen you are on, keyed to the active view. Non-modal: no scrim, no focus trap, nothing over the page, so the
 * thing it describes stays usable beside it. Wide, a rail beside the page; narrow, the kit's modeless sheet (`ModelessSheet`). It
 * shows the screen's answers the viewer can start, the org's house rules under them (pages of its Wiki pinned to the screen), the
 * jobs here behind a permission they lack with that permission in words and, for a member, who holds it (never for an admin or
 * clearance permission; never a name to a Client), the module's How it works, the report door and the way to every answer. Two
 * parts: the frame here, always in the shell, and what it says (panel/HelpAnswers.tsx), code of its own.
 */

const NARROW_QUERY = '(max-width: 767px)';

const narrowQuery = (): MediaQueryList | null =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null;
const subscribeNarrow = (onChange: () => void): (() => void) => {
    const query = narrowQuery();
    if (!query) return () => undefined;
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
};
const narrowNow = (): boolean => narrowQuery()?.matches ?? false;

function useNarrow(): boolean {
    return useSyncExternalStore(subscribeNarrow, narrowNow, () => false);
}

/** The inputs that take typing. */
const TYPING_INPUTS: ReadonlySet<string> = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);

/** A field that takes typing: `?` there is a character, never the panel. */
function typingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return tag === 'INPUT' && TYPING_INPUTS.has((target as HTMLInputElement).type);
}

/** `activeView` is the shell's (DashboardApp's UI state), handed down so the panel needs no provider of its own to stay shut. */
export default function HelpPanel({ activeView }: { activeView: string }) {
    const panel = useHelpPanel();
    const narrow = useNarrow();
    const toggle = panel?.toggle;
    useEffect(() => {
        // On Help itself the panel draws nothing, so `?` there changes nothing either (it never opens one on the next screen).
        if (!toggle || OWN_QUESTION_KEY_VIEWS.includes(activeView) || activeView === 'help') return undefined;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== '?' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
            if (typingTarget(e.target) || typingTarget(document.activeElement)) return;
            e.preventDefault();
            toggle();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [toggle, activeView]);
    useEffect(() => preloadWhenIdle(() => { void HelpAnswers.preload(); }), []);
    if (!panel || !panel.open || activeView === 'help') return null;
    const close = () => panel.setOpen(false);
    if (narrow) {
        return (
            <ModelessSheet onClose={close} title="Help here" maxHeight="67dvh">
                <PanelBody key={activeView} view={activeView} onClose={null} />
            </ModelessSheet>
        );
    }
    return (
        <aside
            aria-label="Help here"
            data-help-panel=""
            className="flex w-[380px] max-w-[40vw] shrink-0 flex-col border-l border-line-2 bg-chrome min-h-0"
        >
            <PanelBody key={activeView} view={activeView} onClose={close} />
        </aside>
    );
}

/** How often the loading line looks again when the answers' code it waited on has not arrived (a render's own load is joined). */
const ANSWERS_LOOK_MS = 500;

/**
 * Said while the answers' code is on its way (pressed before the idle moment loaded it), gone the moment it is here. A load that
 * fails is the boundary's: it throws inside it, and this goes with the rest.
 */
function AnswersLoading() {
    const [, drawAgain] = useReducer((n: number) => n + 1, 0);
    const loaded = HelpAnswers.isLoaded();
    useEffect(() => {
        if (loaded) return undefined;
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const look = () => {
            void HelpAnswers.preload().then(() => {
                if (!live) return;
                if (HelpAnswers.isLoaded()) drawAgain();
                else timer = setTimeout(look, ANSWERS_LOOK_MS);
            });
        };
        look();
        return () => { live = false; clearTimeout(timer); };
    }, [loaded]);
    if (loaded) return null;
    return <SkeletonRows rows={3} bar="h-10 rounded-[8px]" label="Loading the answers" delay={SKELETON_DELAY_MS} data-help-answers-loading="" />;
}

/** The frame: the screen's name, the close, the report door and the way to every answer, drawn whatever the answers' code does. */
function PanelBody({ view, onClose }: { view: string; onClose: (() => void) | null }) {
    const nav = useNavActions();
    const gate = useViewGateContext();
    const reportSheet = useReportSheet();
    // A screen with no name of its own is headed "Help" alone.
    const screen = labelForView(view, gate.isClient);

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-help-panel-body={view}>
            <div className="flex items-center gap-2 border-b border-line-2 px-4 py-3">
                <i aria-hidden="true" className="fa-solid fa-circle-question text-[13px] text-accent" />
                <h2 className="m-0 min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">{screen ? `Help · ${screen}` : 'Help'}</h2>
                {onClose && (
                    <button type="button" onClick={onClose} aria-label="Close help" className="inline-flex size-9 items-center justify-center rounded-lg text-mute hover:bg-well hover:text-ink">
                        <i aria-hidden="true" className="fa-solid fa-xmark" />
                    </button>
                )}
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
                <ErrorBoundary fallback={<p className="m-0 text-[13px] text-mute" data-help-panel-failed="">Couldn&apos;t load the answers. Reload the page to try again.</p>}>
                    <AnswersLoading />
                    <HelpAnswers view={view} />
                </ErrorBoundary>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-3">
                {reportSheet && (
                    <ActionButton size="sm" variant="ghost" className="min-h-11" onClick={() => reportSheet.openReport('bug')} icon={<i aria-hidden="true" className="fa-solid fa-bug" />} data-report-door="">
                        Something&apos;s broken here
                        <kbd className="ml-1.5 rounded border border-line-2 px-1 font-mono text-[10px] text-mute">Alt+B</kbd>
                    </ActionButton>
                )}
                <ActionButton size="sm" variant="ghost" className="min-h-11" onClick={() => nav.setActiveView('help')} trailing={<i aria-hidden="true" className="fa-solid fa-arrow-right text-[10px]" />}>
                    All answers
                </ActionButton>
            </div>
        </div>
    );
}
