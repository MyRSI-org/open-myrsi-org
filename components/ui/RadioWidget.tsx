import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useRadio } from '../../contexts/RadioContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useAuth } from '../../contexts/AuthContext';
import { useNavActions } from '../../contexts/useNavActions';
import { useShellFlags } from '../../contexts/useShellFlags';
import Modal from '../shared/ui/surface/Modal';
import { ActionButton } from '../shared/ui';
import DockBar from './radio/DockBar';
import { useNarrow } from './radio/dockMedia';
import { DOCK_EXPANDED_STORE, DOCK_WORDS, readStored, writeStored } from '../../lib/voiceDock';
import { SHAPES_MARK } from '../../lib/capture/marks';
import { useOverSheetHost } from './radio/overSheetHost';
import { preloadWhenIdle } from '../../lib/screenPreload';
import { DockBodyCode as DockBody, DockPanelCode as DockPanel, preloadDock } from './radio/dockCode';

/**
 * The dock. Opened from the header's radio chip, or by a bell row / push with the `radio` link.
 *
 *   - 1024 and up: a panel at the bottom right — the one-line bar or, expanded, the stack.
 *   - Under 768 (the phone, 390): a bottom sheet holding the same body; with voice on and the sheet shut, the
 *     one-line bar rides over the page so push-to-talk is always in reach.
 *   - Latch's open mic is a persistent bar wherever the member is, with Close mic (the failure mode is an open mic).
 *
 * What it lists is the server's (`voice_nets`), never a guess from the member's role.
 *
 * Every root carries SHAPES_MARK: a report's picture draws the dock as shapes on every screen. Its nets, calls and orders
 * reach the member by a unit, a lease or an order addressed to them, never by what the page beneath is.
 */

const RadioWidget: React.FC = () => {
    const { currentUser } = useAuth();
    const { radioConfig } = useConfig();
    const { isRadioOpen } = useShellFlags();
    const { setIsRadioOpen } = useNavActions();
    const radio = useRadio();
    const narrow = useNarrow();
    const [expanded, setExpanded] = useState<boolean>(() => readStored(DOCK_EXPANDED_STORE) !== false);
    const expandTo = (on: boolean) => {
        setExpanded(on);
        writeStored(DOCK_EXPANDED_STORE, on);
    };
    // The phone's sheet is opened by the line, which is not drawn while the sheet is: the sheet cannot hand focus back to
    // it, so the line drawn again takes it, when its open control had it and nothing else took it since.
    const lineOpenRef = useRef<HTMLButtonElement>(null);
    const focusLineBackRef = useRef(false);
    useEffect(() => {
        if (isRadioOpen || !focusLineBackRef.current) return;
        focusLineBackRef.current = false;
        const active = document.activeElement;
        if (active === null || active === document.body) lineOpenRef.current?.focus();
    }, [isRadioOpen]);

    const livekit = radioConfig?.configured === true;
    // Something to answer — an order or a pinned call — shows the stack even when the member keeps the dock to its one
    // line; it goes back to the line once answered. Its collapse control is absent meanwhile (it would do nothing).
    const toAnswer = radio.orders.length > 0 || radio.calls.length > 0;
    const signedIn = currentUser != null;
    useEffect(() => (signedIn && livekit ? preloadWhenIdle(preloadDock) : undefined), [signedIn, livekit]);
    useEffect(() => { if (signedIn && (isRadioOpen || radio.isEnabled || toAnswer)) preloadDock(); }, [signedIn, isRadioOpen, radio.isEnabled, toAnswer]);

    if (!currentUser) return null;
    const close = () => setIsRadioOpen(false);

    return (
        <>
            {radio.latched && <LatchBar />}
            {narrow ? (
                <>
                    {/* The kit Modal's sheet, mounted only while open: in the top layer, so over a full-screen sheet (the
                        tactical board on a phone) as the line that opens it is. */}
                    {isRadioOpen && (
                        <Modal open onClose={close} title={DOCK_WORDS.title} bodyClassName="max-md:pb-[max(18px,var(--bar-inset-bottom))]">
                            <div className="flex flex-col gap-3" data-testid="dock-sheet" {...SHAPES_MARK}>
                                {livekit && radio.isEnabled && <DockBar className="w-full!" />}
                                <DockBody livekit={livekit} withSettings />
                            </div>
                        </Modal>
                    )}
                    {!isRadioOpen && radio.isEnabled && (
                        <DockLine
                            openRef={lineOpenRef}
                            onOpen={() => {
                                focusLineBackRef.current = lineOpenRef.current !== null && document.activeElement === lineOpenRef.current;
                                setIsRadioOpen(true);
                            }}
                        />
                    )}
                </>
            ) : isRadioOpen ? (
                <div className="fixed bottom-[max(calc(1.5rem+var(--shell-bottom-nav,0px)),var(--shell-inset-bottom))] right-6 z-overlay animate-rise" data-testid="dock" {...SHAPES_MARK}>
                    {expanded || !livekit || !radio.isEnabled || toAnswer ? (
                        <DockPanel livekit={livekit} onCollapse={radio.isEnabled && livekit && !toAnswer ? () => expandTo(false) : undefined} onClose={close} />
                    ) : (
                        <DockBar onExpand={() => expandTo(true)} />
                    )}
                </div>
            ) : null}
        </>
    );
};

/** The line's offset from the screen's foot (its `bottom-[max(0.75rem, inset)]`), the room it asks for over its height. */
export const DOCK_LINE_OFFSET = '0.75rem';

/**
 * The phone's one-line bar over the page. It asks for its room: its measured height plus its offset, written as
 * `--dock-line-h` on the document's root, so a layer reads it wherever it is mounted: <main> and the console add it to their
 * foot with the home indicator's inset, and so does the tactical board's sheet, portalled out of the shell
 * (styles/surfaces.css holds the two-net height until the line has measured itself). An EAM band or a second net grows it;
 * the room goes with the line.
 */
const DockLine: React.FC<{ onOpen: () => void; openRef: React.Ref<HTMLButtonElement> }> = ({ onOpen, openRef }) => {
    const ref = useRef<HTMLDivElement>(null);
    // Over a full-screen sheet (the tactical board) the line is drawn inside it: push-to-talk stays in a screen reader's and the
    // keyboard's reach (the sheet is modal), and under the browser's full screen it is drawn at all (overSheetHost).
    const sheet = useOverSheetHost();
    useLayoutEffect(() => {
        const line = ref.current;
        const root = document.documentElement;
        if (!line || typeof ResizeObserver !== 'function') return undefined;
        const write = () => {
            const h = Math.ceil(line.getBoundingClientRect().height);
            if (h > 0) root.style.setProperty('--dock-line-h', `calc(${h}px + ${DOCK_LINE_OFFSET})`);
        };
        write();
        const watch = new ResizeObserver(write);
        watch.observe(line);
        return () => { watch.disconnect(); root.style.removeProperty('--dock-line-h'); };
    }, [sheet]);
    const line = (
        <div ref={ref} className="fixed bottom-[max(calc(0.75rem+var(--shell-bottom-nav,0px)),var(--shell-inset-bottom))] inset-x-3 z-overlay flex justify-center" data-testid="dock-line" data-dock-line="" {...SHAPES_MARK}>
            <DockBar onOpen={onOpen} openRef={openRef} className="w-full!" />
        </div>
    );
    return sheet ? createPortal(line, sheet) : line;
};

const onFullscreenChange = (cb: () => void) => {
    document.addEventListener('fullscreenchange', cb);
    return () => document.removeEventListener('fullscreenchange', cb);
};
const readFullscreen = (): Element | null => document.fullscreenElement ?? null;
/** Elements that draw no children of ours: the latch is never put inside one. */
const DRAWS_NO_CHILDREN = new Set(['VIDEO', 'AUDIO', 'IFRAME', 'CANVAS', 'IMG', 'OBJECT', 'EMBED']);

/** Latch's open mic, wherever the member is (`z-live`: over a full-screen sheet, the dock and the phone drawer): the net it is
 * open on, and Close mic. While the browser holds an element full screen (the tactical board), everything outside it is drawn
 * under it, so the bar is drawn inside that element; while the board's sheet is open without it (an iPhone), inside the sheet,
 * which is modal. Either way its Close mic is one of the sheet's Tab stops and in a screen reader's reach. */
const LatchBar: React.FC = () => {
    const { transmitRoom, nets, closeMic } = useRadio();
    const full = useSyncExternalStore(onFullscreenChange, readFullscreen, () => null);
    const sheet = useOverSheetHost();
    const net = nets.find((n) => n.room === transmitRoom)?.name ?? null;
    if (net === null) return null;
    const host = (full instanceof HTMLElement && !DRAWS_NO_CHILDREN.has(full.tagName) ? full : null) ?? sheet;
    const bar = (
        <div
            role="status"
            data-testid="latch-bar"
            {...SHAPES_MARK}
            className="radio-latch fixed top-[calc(72px+var(--shell-inset-top))] left-1/2 -translate-x-1/2 z-live max-w-[calc(100vw-2rem)] flex items-center gap-3 rounded-full border border-risk bg-panel pl-4 pr-1.5 py-1.5 shadow-lift"
        >
            <span aria-hidden="true" className="size-2 rounded-full bg-risk animate-pulse-live" />
            <span className="text-[12.5px] font-semibold text-ink truncate">{DOCK_WORDS.micOpenOn(net)}</span>
            <ActionButton variant="danger" size="sm" className="bg-panel" onClick={closeMic}>{DOCK_WORDS.closeMic}</ActionButton>
        </div>
    );
    return host ? createPortal(bar, host) : bar;
};

export default RadioWidget;
