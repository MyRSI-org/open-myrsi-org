import React, { useState } from 'react';
import { useRadio } from '../../../contexts/RadioContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useData } from '../../../contexts/DataContext';
import { isClientTier } from '../../../lib/clientTier';
import { ActionButton } from '../../shared/ui';
import DockBar, { MuteToggle } from './DockBar';
import NetStack, { AddNet, AnswerHint } from './NetStack';
import PttSettings from './PttSettings';
import MoveCard from './MoveCard';
import CallPin from './CallPin';
import { DOCK_PANEL_WIDTH_PX } from './dockMedia';
import { DOCK_NETS_MAX, DOCK_WORDS } from '../../../lib/voiceDock';

/**
 * The dock's body: the expanded panel at 768 and up and the phone sheet's body, code of its own (lib/preloadable.tsx, through
 * RadioWidget). The shell keeps the dock's line, its one-line bar and the open-mic latch; this is started when the dock opens,
 * when voice is on or something waits to be answered, and in the idle moment the carrier's code is warmed in, so an order's
 * three-second Undo never waits on it. What it lists is the server's (`voice_nets`), never a guess from the member's role.
 */

/** The expanded dock at 768 and up. */
const DockPanel: React.FC<{ livekit: boolean; onCollapse?: () => void; onClose: () => void }> = ({ livekit, onCollapse, onClose }) => {
    const { isEnabled, nets, setIsEnabled, micMuted, setMicMuted } = useRadio();
    const [settings, setSettings] = useState(false);
    return (
        <section
            aria-label={DOCK_WORDS.title}
            data-testid="dock-panel"
            className="radio-dock flex flex-col max-w-[calc(100vw-3rem)] max-h-[calc(100dvh-7rem)] rounded-xl border border-accent-line bg-panel shadow-lift overflow-hidden"
            style={{ width: DOCK_PANEL_WIDTH_PX }}
        >
            <header className="h-11 shrink-0 flex items-center gap-2.5 pl-4 pr-2 border-b border-accent-line bg-accent-soft">
                <i className="fa-solid fa-layer-group text-[11px] text-accent" aria-hidden="true" />
                <h2 className="font-mono text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink">{isEnabled ? DOCK_WORDS.yourNets : DOCK_WORDS.title}</h2>
                <span className="flex-1" />
                {isEnabled && <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-faint mr-1" data-testid="dock-count">{DOCK_WORDS.netsCount(nets.length)}</span>}
                {/* The mic mute, only while the member is in a net (the hot row says Muted). */}
                {isEnabled && nets.length > 0 && <MuteToggle muted={micMuted} onToggle={() => setMicMuted(!micMuted)} />}
                <HeaderButton icon="fa-sliders" label={DOCK_WORDS.settings} pressed={settings} onClick={() => setSettings((s) => !s)} />
                {isEnabled && (livekit || nets.length > 0) && <HeaderButton icon="fa-power-off" label={DOCK_WORDS.turnOff} onClick={() => setIsEnabled(false)} />}
                {onCollapse && <HeaderButton icon="fa-chevron-down" label={DOCK_WORDS.collapse} onClick={onCollapse} />}
                <HeaderButton icon="fa-xmark" label={DOCK_WORDS.close} onClick={onClose} />
            </header>
            <div className="overflow-y-auto overscroll-contain bg-ground p-3.5 flex flex-col gap-[9px]">
                {/* An order that lands while settings are open is shown above them: its Undo has three seconds. */}
                {settings ? <><DockOrders /><PttSettings /></> : <DockBody livekit={livekit} />}
            </div>
        </section>
    );
};

const HeaderButton: React.FC<{ icon: string; label: string; pressed?: boolean; onClick: () => void }> = ({ icon, label, pressed, onClick }) => (
    <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        aria-pressed={pressed}
        className={`size-7 inline-flex items-center justify-center rounded-md transition-[color,background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line ${pressed ? 'bg-accent/15 text-ink' : 'text-mute hover:text-ink hover:bg-ghost'}`}
    >
        <i className={`fa-solid ${icon} text-[11px]`} aria-hidden="true" />
    </button>
);

/** The orders addressed to the member: in the dock's body, and above its settings when those are open. */
const DockOrders: React.FC = () => {
    const { currentUser } = useAuth();
    const { isEnabled, nets, talkRoom, orders, answerOrder } = useRadio();
    const hotName = nets.find((n) => n.room === talkRoom)?.name ?? null;
    const timezone = currentUser?.timezone ?? null;
    return (
        <>
            {orders.map((o) => (
                <MoveCard key={o.id} order={o} hotName={hotName} voiceOn={isEnabled} timezone={timezone} onAnswer={(id, a) => { void answerOrder(id, a); }} />
            ))}
        </>
    );
};

/** What the dock holds, below its bar: what it said, the orders and calls, then the stack (or the way in). */
export const DockBody: React.FC<{ livekit: boolean; withSettings?: boolean }> = ({ livekit, withSettings = false }) => {
    const { currentUser } = useAuth();
    const {
        isEnabled, nets, calls, dismissCall, notices, dismissNotice, leaseTrouble, micBlocked,
    } = useRadio();
    const [adding, setAdding] = useState(false);
    const [settings, setSettings] = useState(false);
    const timezone = currentUser?.timezone ?? null;
    const held = new Set(nets.map((n) => n.room));
    const looseCalls = calls.filter((c) => !held.has(c.room));

    return (
        <div className="flex flex-col gap-[9px]" data-testid="dock-body">
            {notices.map((n) => (
                <div key={n.id} role="status" className={`radio-card flex items-start gap-2.5 rounded-lg border px-3 py-2 text-[12px] leading-[1.45] ${n.tone === 'risk' ? 'border-risk/40 bg-risk/8 text-ink' : n.tone === 'warn' ? 'border-warn/35 bg-warn/6 text-ink' : 'border-line bg-panel-2 text-ink-2'}`}>
                    <div className="flex-1 min-w-0 flex flex-col gap-1">
                        <span>{n.text}</span>
                        {/* Pass 1L: the refusal hands over the alternative, not a retry that will also fail. */}
                        {n.alternative && (
                            <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5" data-testid="notice-alternative">
                                <span className="text-ink-2">{DOCK_WORDS.alternative(n.alternative.name, n.alternative.carrier)}</span>
                                <ActionButton
                                    variant="link"
                                    size="sm"
                                    href={n.alternative.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    trailing={<i className="fa-solid fa-arrow-up-right-from-square text-[9px]" aria-hidden="true" />}
                                >
                                    {DOCK_WORDS.open}
                                </ActionButton>
                            </span>
                        )}
                    </div>
                    <button type="button" onClick={() => dismissNotice(n.id)} aria-label={DOCK_WORDS.dismiss} className="text-mute hover:text-ink">
                        <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                    </button>
                </div>
            ))}
            {leaseTrouble && <p role="status" className="text-[12px] leading-[1.45] text-warn-soft">{DOCK_WORDS.leaseTrouble}</p>}
            {micBlocked && isEnabled && <p role="status" className="text-[12px] leading-[1.45] text-warn-soft">{DOCK_WORDS.micRefused}</p>}
            <DockOrders />
            {looseCalls.map((c) => <CallPin key={c.id} call={c} showNet timezone={timezone} onGotIt={dismissCall} />)}

            {/* LiveKit unset while the member is on nets: they are still in those rooms, so the stack stays, to hear, leave and turn off. */}
            {!livekit && !(isEnabled && nets.length > 0) ? (
                <>
                    <p className="text-[12px] leading-[1.5] text-mute">{DOCK_WORDS.noLiveKit}</p>
                    <AddNet carriersOnly />
                </>
            ) : !isEnabled ? (
                <DockBar className="w-full!" />
            ) : nets.length === 0 ? (
                <>
                    <p className="text-[12px] text-mute">{DOCK_WORDS.pickANet}</p>
                    <AddNet />
                </>
            ) : (
                <>
                    {!livekit && <p role="status" className="text-[12px] leading-[1.5] text-warn-soft">{DOCK_WORDS.liveKitGone}</p>}
                    <NetStack timezone={timezone} />
                    {!livekit ? null : adding ? (
                        <AddNet onDone={() => setAdding(false)} />
                    ) : nets.length < DOCK_NETS_MAX ? (
                        <button
                            type="button"
                            onClick={() => setAdding(true)}
                            data-testid="add-net"
                            className="rounded-[10px] border border-dashed border-line-strong p-[11px] flex items-center gap-[9px] text-left text-faint hover:text-ink-2 hover:border-accent-line transition-[color,border-color] duration-150"
                        >
                            <i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />
                            <span className="text-[11.5px]">{DOCK_WORDS.addNet}</span>
                            <span className="flex-1" />
                            {/* Pass 1D's "1 left" — said of MyRSI's own four, never "on this plan". */}
                            <span aria-hidden="true" className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-faint" data-testid="dock-left">
                                {DOCK_WORDS.netsLeft(DOCK_NETS_MAX - nets.length)}
                            </span>
                        </button>
                    ) : (
                        <p data-testid="dock-full" className="text-[12px] leading-[1.5] text-mute">{DOCK_WORDS.full}</p>
                    )}
                    <AnswerHint />
                </>
            )}
            <DockLogLink />
            {withSettings && livekit && (
                <div className="border-t border-line pt-3 flex flex-col gap-3">
                    <ActionButton variant="link" size="sm" className="self-start" aria-expanded={settings} onClick={() => setSettings((v) => !v)}>
                        {DOCK_WORDS.settings}
                    </ActionButton>
                    {settings && <PttSettings />}
                </div>
            )}
        </div>
    );
};

/** The member's own lines on the comms log, from the dock. A Client has no log and no way there. */
const DockLogLink: React.FC = () => {
    const { currentUser } = useAuth();
    const { orgMeta } = useData();
    const { setActiveView, setIsRadioOpen } = useNavActions();
    if (!currentUser || isClientTier(currentUser, orgMeta)) return null;
    return (
        <ActionButton
            variant="link"
            size="sm"
            className="self-start"
            icon={<i className="fa-solid fa-list-ul" />}
            onClick={() => { setIsRadioOpen(false); setActiveView('comms-log'); }}
            data-testid="dock-comms-log"
        >
            {DOCK_WORDS.commsLog}
        </ActionButton>
    );
};

export default DockPanel;
