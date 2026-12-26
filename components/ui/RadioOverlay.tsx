
import React from 'react';
import { useRadio } from '../../contexts/RadioContext';
import TXLevelMeter from './TXLevelMeter';
import { SHAPES_MARK } from '../../lib/capture/marks';

/**
 * The radio's top-right tell: TX with the net the mic is open on — the hot net, or the net being answered, never assumed to
 * be the hot one — and RX with who is talking across the member's nets. A report's picture draws it as shapes (SHAPES_MARK,
 * as the dock).
 */
const RadioOverlay: React.FC = () => {
    const { transmitRoom, nets, activeSpeakers, isConnected, localAudioLevel } = useRadio();
    const sending = transmitRoom !== null ? (nets.find((n) => n.room === transmitRoom)?.name ?? null) : null;

    if (!isConnected || (sending === null && activeSpeakers.length === 0)) return null;

    return (
        <div className="fixed top-[calc(5rem+var(--shell-inset-top))] right-6 z-overlay flex flex-col items-end space-y-2 pointer-events-none" data-testid="radio-overlay" {...SHAPES_MARK}>
            {sending !== null && (
                <div className="w-44 animate-pulse rounded-lg border border-risk/60 bg-panel px-3 py-1.5 shadow-lift">
                    <div className="flex items-center mb-1">
                        <span className="mr-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-risk">TX</span>
                        <span className="truncate text-[13px] font-semibold text-ink">{sending}</span>
                    </div>
                    <TXLevelMeter level={localAudioLevel} active={true} segments={12} />
                </div>
            )}

            {activeSpeakers.map(name => (
                <div key={name} className="flex items-center rounded-lg border border-accent-line bg-panel px-3 py-1.5 shadow-lift">
                    <span className="mr-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">RX</span>
                    <span className="text-[13px] font-semibold text-ink">{name}</span>
                </div>
            ))}
        </div>
    );
};

export default RadioOverlay;
