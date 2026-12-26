import React from 'react';
import { cx } from './cx';
import { flowTeeth, flowWords, type FlowDay } from './allianceKitMeasure';

/**
 * The FLOW COMB (Alliances 1d, 1q): records crossing the boundary with one partner, one tooth per day, what they sent us
 * (received) ABOVE the baseline and what we sent them BELOW it, on one scale so the two directions compare. A dead
 * federation is a flat comb: the baseline alone, said as "Nothing crossed in 30 days". Taller teeth are drawn stronger in
 * the info hue (an information flow; never the accent, the actor cyan or a module colour). A read that failed (`days` null)
 * says Unavailable in words and draws no comb, never a flat one. The whole comb is one image named by its sentence; each
 * tooth's title gives its day.
 */
export interface FlowCombProps {
    /** One entry per day, oldest first; null: the read failed. */
    days: readonly FlowDay[] | null;
    /** The comb's name; default the sentence of what crossed. */
    caption?: string;
    /** Height in px, both halves. Default 40. */
    height?: number;
    className?: string;
}

export const FLOW_UNAVAILABLE = 'Unavailable';

const toneOf = (share: number): string => (share >= 0.75 ? 'bg-info' : share >= 0.4 ? 'bg-info/60' : 'bg-info/35');

export default function FlowComb({ days, caption, height = 40, className = '' }: FlowCombProps) {
    if (days === null) {
        return <span data-flow-comb="unavailable" className={cx('font-mono text-[10.5px] text-dim', className)}>{FLOW_UNAVAILABLE}</span>;
    }
    const { teeth, sent, received } = flowTeeth(days);
    const label = caption ?? flowWords(sent, received, teeth.length);
    const half = Math.max(8, Math.round(height / 2));
    return (
        <div role="img" aria-label={label} data-flow-comb={sent + received === 0 ? 'flat' : 'live'} className={cx('flex w-full min-w-0 flex-col', className)}>
            <div className="flex items-end gap-[2px]" style={{ height: half }} data-flow-half="received">
                {teeth.map((t) => (
                    <span key={t.day} title={`${t.day} · ${t.received} received`} className="flex h-full min-w-0 flex-1 basis-0 items-end">
                        {t.received > 0 && <span data-received={t.received} className={cx('block w-full rounded-t-[1.5px]', toneOf(t.receivedShare))} style={{ height: `${Math.max(8, Math.round(t.receivedShare * 100))}%` }} />}
                    </span>
                ))}
            </div>
            <div aria-hidden="true" className="h-px w-full bg-line-strong" />
            <div className="flex items-start gap-[2px]" style={{ height: half }} data-flow-half="sent">
                {teeth.map((t) => (
                    <span key={t.day} title={`${t.day} · ${t.sent} sent`} className="flex h-full min-w-0 flex-1 basis-0 items-start">
                        {t.sent > 0 && <span data-sent={t.sent} className={cx('block w-full rounded-b-[1.5px]', toneOf(t.sentShare))} style={{ height: `${Math.max(8, Math.round(t.sentShare * 100))}%` }} />}
                    </span>
                ))}
            </div>
        </div>
    );
}
