import React from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import type { ReportFrame } from './useReportFrame';
import { areasWords, frameTally, strokeKeys } from './frameTally';

/**
 * The report sheet's picture: what we drew, how many areas the rules blurred, and the three doors: check what's blurred, blur
 * more (both the review), send without the picture. Without the picture is always offered; a picture that could not be drawn
 * says so and the report sends without it.
 */
export interface FramePanelProps {
    frame: ReportFrame;
    /** The reporter took the picture off. */
    without: boolean;
    onReview: () => void;
    onWithout: (without: boolean) => void;
}

export default function FramePanel({ frame, without, onReview, onWithout }: FramePanelProps) {
    const tally = frame.counts ? frameTally(frame.counts) : null;
    const keys = strokeKeys(frame.brush);
    return (
        <section aria-label="The picture" className="flex flex-col gap-2.5" data-frame-panel={without ? 'without' : frame.status}>
            <div className="flex items-center gap-2.5">
                <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.16em] text-accent">What we drew</span>
                <span className="flex-1" />
                {tally && !without && frame.status === 'ready' && (
                    <span className="flex items-center gap-1.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-warn" data-frame-areas={tally.areas}>
                        <i className="fa-solid fa-eye-slash text-[9px]" aria-hidden="true" />
                        {`${areasWords(tally.areas)} blurred`}
                    </span>
                )}
            </div>
            {without ? (
                <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-line bg-well px-3 py-2.5">
                    <span className="text-[12px] text-ink-2">Sending without the picture.</span>
                    {frame.status === 'ready' && <ActionButton variant="link" size="sm" onClick={() => onWithout(false)}>Put it back</ActionButton>}
                </div>
            ) : frame.status === 'failed' ? (
                <p className="m-0 rounded-[9px] border border-line bg-well px-3 py-2.5 text-[12px] text-ink-2" data-frame-failed="">Couldn't draw the picture. The report sends without it.</p>
            ) : (
                <>
                    <div
                        className="relative overflow-hidden rounded-[9px] border border-line bg-well"
                        style={frame.size ? { aspectRatio: `${frame.size.width} / ${frame.size.height}` } : { aspectRatio: '16 / 9' }}
                    >
                        {frame.status === 'drawing' && (
                            <span role="status" className="absolute inset-0 flex items-center justify-center font-mono text-[10px] uppercase tracking-[0.1em] text-mute">Drawing the picture…</span>
                        )}
                        {frame.url && <img src={frame.url} alt="The picture this report carries" className="absolute inset-0 size-full object-contain" />}
                        {frame.brush.map((r, i) => frame.size && (
                            <span
                                key={keys[i]}
                                aria-hidden="true"
                                className="sf-capture-brush absolute"
                                style={{ left: `${(r.x / frame.size.width) * 100}%`, top: `${(r.y / frame.size.height) * 100}%`, width: `${(r.w / frame.size.width) * 100}%`, height: `${(r.h / frame.size.height) * 100}%` }}
                            />
                        ))}
                        {frame.status === 'ready' && <span aria-hidden="true" className="sf-frame-flash pointer-events-none absolute inset-0 bg-ink" data-frame-flash="" />}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {frame.status === 'ready' && (
                            <>
                                <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-eye-slash text-[10px]" aria-hidden="true" />} onClick={onReview}>Check what's blurred</ActionButton>
                                <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-brush text-[10px]" aria-hidden="true" />} onClick={onReview}>Blur more</ActionButton>
                            </>
                        )}
                        <ActionButton size="sm" variant="ghost" icon={<i className="fa-solid fa-trash text-[10px]" aria-hidden="true" />} onClick={() => onWithout(true)} data-frame-without="">Send without the picture</ActionButton>
                    </div>
                </>
            )}
        </section>
    );
}
