import React, { ReactNode, useCallback, useRef, useState } from 'react';
import { type ConsoleAreaId, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { JUMP_TO_EVENT } from '../../../../../hooks/useJumpTo';
import { ActionButton, BrandMark, Modal, MonoLabel, TopBar } from '../../../../shared/ui';
import ConsoleRail, { type RailIdentity } from './ConsoleRail';
import { keepTabInside } from './keepTabInside';
import { commandKeyWords } from '../../../../../lib/readerKeys';

/**
 * The full-screen console. It replaces the dashboard's sidebar and header with its own: a top bar — the
 * console's tile and name, the org, "Jump to any setting… ⌘K" (the shell's ⌘K, with the console pages in
 * it) and "Exit to dashboard" — and the seven-area rail. The shell's top stack (EAM bands, platform
 * notices) stays ABOVE it: DashboardApp renders this under the stack, never over it.
 *
 * Widths: at 1440 the rail is 240px, at 1024 200px; under 1024 there is no rail: a menu button at the top bar's left
 * opens the same rail as a sheet (the kit Modal, a bottom sheet on a phone, 44px rows, each area with its one line).
 * Tab and Shift+Tab stay inside it, Esc closes it and the focus goes back to the menu button. Where you are inside an
 * area is said by the page's own header (ConsolePage: the area, its pages as tabs). The page area is one scroll
 * container named `console-page`, so a page change can be a View Transition (styles/surfaces.css).
 */
export interface ConsoleFrameProps {
    page: ConsolePageId;
    canOpen: (page: ConsolePageId) => boolean;
    onOpen: (page: ConsolePageId) => void;
    onExit: () => void;
    orgName: string;
    identity: RailIdentity | null;
    badges?: Partial<Record<ConsoleAreaId, number>>;
    children: ReactNode;
}

const SEARCH = 'group flex items-center gap-2.5 h-9 w-[min(340px,32vw)] rounded-lg border border-line bg-well px-3 text-left text-[12.5px] text-faint transition-[border-color,color] duration-150 hover:border-line-strong hover:text-mute outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const openJumpTo = () => window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT));

export default function ConsoleFrame({ page, canOpen, onOpen, onExit, orgName, identity, badges, children }: ConsoleFrameProps) {
    const [sheetOpen, setSheetOpen] = useState(false);
    const close = useCallback(() => setSheetOpen(false), []);
    const currentRef = useRef<HTMLButtonElement>(null);
    const go = (target: ConsolePageId) => {
        setSheetOpen(false);
        onOpen(target);
    };
    return (
        <div className="h-full min-h-0 flex flex-col bg-ground" data-testid="admin-console">
            <TopBar
                size="sm"
                className="shrink-0"
                brand={(
                    <span className="flex items-center gap-2.5">
                        {/* Under 1024px the rail is a sheet, opened from here. */}
                        <button
                            type="button"
                            onClick={() => setSheetOpen(true)}
                            aria-haspopup="dialog"
                            aria-expanded={sheetOpen}
                            aria-label="Console areas"
                            className="lg:hidden -ml-1.5 size-11 -my-1 inline-flex flex-none items-center justify-center rounded-lg border border-line bg-ghost text-ink-2 transition-[color,border-color,transform] duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                            data-testid="console-menu"
                        >
                            <i className="fa-solid fa-bars text-[14px]" aria-hidden="true" />
                        </button>
                        <BrandMark size="sm" wordmark="" icon={<i className="fa-solid fa-sliders text-[12px]" aria-hidden="true" />} />
                        <MonoLabel size="sm" tone="ink" weight="bold" className="tracking-[0.16em] whitespace-nowrap">Admin console</MonoLabel>
                    </span>
                )}
                left={(
                    <span className="hidden md:flex items-center gap-4 min-w-0">
                        <span aria-hidden="true" className="h-5 w-px bg-line" />
                        <span className="text-[13px] text-ink-2 truncate max-w-[220px]" data-testid="console-org-name">{orgName}</span>
                        <button type="button" onClick={openJumpTo} className={SEARCH} aria-label="Jump to any setting" aria-keyshortcuts="Meta+K Control+K">
                            <i className="fa-solid fa-magnifying-glass text-[11px] text-dim" aria-hidden="true" />
                            <span className="flex-1 truncate">Jump to any setting…</span>
                            <kbd className="flex-none rounded-[5px] border border-line px-1.5 py-0.5 font-mono text-[10px] text-dim">{commandKeyWords('K')}</kbd>
                        </button>
                    </span>
                )}
                right={(
                    <>
                        <button
                            type="button"
                            onClick={openJumpTo}
                            aria-label="Jump to any setting"
                            className="md:hidden size-11 -my-1 inline-flex items-center justify-center rounded-lg text-mute hover:text-ink hover:bg-ghost"
                        >
                            <i className="fa-solid fa-magnifying-glass text-[14px]" aria-hidden="true" />
                        </button>
                        <ActionButton variant="ghost" size="sm" onClick={onExit} icon={<i className="fa-solid fa-arrow-left text-[11px]" aria-hidden="true" />} className="min-h-9 max-md:min-h-11">
                            <span className="hidden sm:inline">Exit to dashboard</span>
                            <span className="sm:hidden">Exit</span>
                        </ActionButton>
                    </>
                )}
            />

            <div className="flex flex-1 min-h-0">
                <aside className="hidden lg:flex shrink-0 flex-col lg:w-[200px] xl:w-60 border-r border-line-2 bg-chrome/50 overflow-y-auto px-3 py-4" aria-label="Console areas">
                    <ConsoleRail page={page} canOpen={canOpen} onOpen={onOpen} badges={badges} identity={identity} />
                </aside>
                <div
                    id="admin-content-container"
                    className="flex-1 min-w-0 overflow-y-auto overscroll-contain [view-transition-name:console-page]"
                    data-testid="console-page-area"
                >
                    {children}
                </div>
            </div>

            {sheetOpen && (
                <Modal
                    open
                    onClose={close}
                    title={(
                        <span className="inline-flex items-center gap-2.5">
                            <span aria-hidden="true" className="inline-flex size-7 items-center justify-center rounded-lg border border-accent-line bg-accent-soft text-accent">
                                <i className="fa-solid fa-sliders text-[12px]" />
                            </span>
                            Admin console
                        </span>
                    )}
                    size="confirm"
                    onKeyDown={keepTabInside}
                    initialFocusRef={currentRef}
                    data-testid="console-rail-sheet"
                >
                    <ConsoleRail page={page} canOpen={canOpen} onOpen={go} badges={badges} variant="sheet" currentRef={currentRef} />
                </Modal>
            )}
        </div>
    );
}
