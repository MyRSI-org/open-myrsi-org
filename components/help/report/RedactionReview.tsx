import React, { useRef, useState } from 'react';
import Switch from '../../shared/ui/surface/Switch';
import type { FrameCounts, FrameRegion } from '../../../lib/capture/frameClone';
import { covered, dragRect, regionStroke, type BrushRect, type FrameSize } from './frameBrush';
import { areasWords, frameTally, regionKey, strokeKeys } from './frameTally';

/**
 * The redaction review. The picture as it will be sent, the three rules with what each hid, rule 2's one reveal, and the
 * brush. The brush only adds: drag across the picture, or Tab to an area and press Space. Nothing here unblurs a stroke;
 * only the names rule can be reversed, by its one switch, for the reporter and their crew. Rules 1 and 3 never.
 */
export interface RedactionReviewProps {
    url: string | null;
    size: FrameSize;
    counts: FrameCounts;
    regions: readonly FrameRegion[];
    revealable: boolean;
    reveal: boolean;
    redrawing?: boolean;
    onReveal: (on: boolean) => void;
    brush: readonly BrushRect[];
    onStroke: (r: BrushRect) => void;
}

const pct = (n: number, of: number) => `${of > 0 ? (n / of) * 100 : 0}%`;

interface RuleProps {
    n: 1 | 2 | 3;
    title: string;
    count: number;
    sub: string;
    tone: string;
    children?: React.ReactNode;
}

function Rule({ n, title, count, sub, tone, children }: RuleProps) {
    return (
        <li className="flex items-start gap-3 border-b border-line-2 px-4 py-3 last:border-b-0" data-rule={n}>
            <span
                aria-hidden="true"
                className={`mt-px flex size-5 flex-none items-center justify-center rounded-[5px] font-mono text-[9px] font-bold ${tone} ${count > 0 ? 'animate-[sf-pulse_1.8s_ease-in-out_1]' : ''}`}
            >
                {n}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-[12.5px] font-semibold leading-snug text-ink" data-rule-count={count}>{`${title} · ${areasWords(count)}`}</span>
                <span className="text-[11.5px] leading-[1.45] text-ink-2">{sub}</span>
                {children}
            </div>
        </li>
    );
}

const LOCKED = <span className="ml-2 flex-none font-mono text-[9px] uppercase tracking-[0.12em] text-faint">Locked</span>;

export default function RedactionReview({ url, size, counts, regions, revealable, reveal, redrawing = false, onReveal, brush, onStroke }: RedactionReviewProps) {
    const surfaceRef = useRef<HTMLDivElement>(null);
    const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
    const [draft, setDraft] = useState<BrushRect | null>(null);

    const toFrame = (e: React.PointerEvent): { x: number; y: number } | null => {
        const box = surfaceRef.current?.getBoundingClientRect();
        if (!box || box.width <= 0 || box.height <= 0) return null;
        return { x: ((e.clientX - box.left) / box.width) * size.width, y: ((e.clientY - box.top) / box.height) * size.height };
    };
    const down = (e: React.PointerEvent<HTMLDivElement>) => {
        const p = toFrame(e);
        if (!p) return;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
        setFrom(p);
        setDraft(null);
    };
    const move = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!from) return;
        const p = toFrame(e);
        if (p) setDraft(dragRect(from, p, size));
    };
    const up = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!from) return;
        const p = toFrame(e);
        if (p) onStroke(dragRect(from, p, size));
        setFrom(null);
        setDraft(null);
    };

    const { areas, rules } = frameTally(counts);
    const keys = strokeKeys(brush);
    const box = (r: BrushRect): React.CSSProperties => ({ left: pct(r.x, size.width), top: pct(r.y, size.height), width: pct(r.w, size.width), height: pct(r.h, size.height) });

    return (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start" data-redaction-review="">
            <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="flex items-center gap-2">
                    <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.16em] text-accent">The picture</span>
                    <span className="flex-1" />
                    <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-mute" data-frame-tally="">{`${areasWords(areas)} · ${rules} ${rules === 1 ? 'rule' : 'rules'} fired`}</span>
                </div>
                <div className="overflow-hidden rounded-[10px] border border-line bg-well">
                    <div
                        ref={surfaceRef}
                        className="relative w-full touch-none select-none cursor-crosshair"
                        style={{ aspectRatio: `${size.width} / ${size.height}` }}
                        data-frame-surface=""
                        onPointerDown={down}
                        onPointerMove={move}
                        onPointerUp={up}
                        onPointerCancel={() => { setFrom(null); setDraft(null); }}
                    >
                        {url && <img src={url} alt="" draggable={false} className={`absolute inset-0 size-full object-contain ${redrawing ? 'opacity-60' : 'sf-frame-reveal'}`} key={url} />}
                        {brush.map((r, i) => (
                            <span key={keys[i]} aria-hidden="true" className="sf-capture-brush absolute" style={box(r)} data-brush-stroke="" />
                        ))}
                        {draft && <span aria-hidden="true" className="absolute rounded-[4px] border border-accent-line bg-accent-soft" style={box(draft)} />}
                        {regions.map((r, i) => {
                            const done = covered(brush, r);
                            const blur = () => { if (!done) onStroke(regionStroke(r, size)); };
                            return (
                                // The keyboard's way to the brush: Tab moves between the page's text blocks, Space or Enter
                                // blurs one. A pointer drags instead, so these take no pointer. Blurred stays blurred.
                                <button
                                    key={regionKey(r)}
                                    type="button"
                                    className="pointer-events-none absolute rounded-[3px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                    style={box(r)}
                                    aria-label={`Area ${i + 1} of ${regions.length}`}
                                    aria-pressed={done}
                                    data-frame-region={i}
                                    onKeyDown={(e) => {
                                        if (e.key !== ' ' && e.key !== 'Enter') return;
                                        e.preventDefault();
                                        blur();
                                    }}
                                    onClick={blur}
                                />
                            );
                        })}
                    </div>
                    <p className="m-0 flex items-start gap-2 border-t border-line-2 bg-accent-soft/40 px-3 py-2 text-[11.5px] leading-[1.45] text-ink-2">
                        <i className="fa-solid fa-brush mt-0.5 text-[10px] text-accent" aria-hidden="true" />
                        <span>Drag on the picture to blur more, or Tab to an area and press Space. There is no unblur brush.</span>
                    </p>
                </div>
            </div>

            <section aria-label="What was hidden, and why" className="flex flex-col overflow-hidden rounded-[10px] border border-line bg-panel lg:w-[42%] lg:flex-none">
                <h3 className="m-0 border-b border-line-2 px-4 py-3 font-mono text-[9.5px] font-bold uppercase tracking-[0.16em] text-accent">What was hidden, and why</h3>
                <ol className="m-0 flex list-none flex-col p-0">
                    <Rule n={1} title="Anything behind a clearance gate" count={counts.classified} sub="Classified records and fields, and every Intelligence screen." tone="bg-risk/15 text-risk">
                        <span className="flex">{LOCKED}</span>
                    </Rule>
                    <Rule n={2} title="Names and RSI handles" count={counts.names} sub="Members, subjects and orgs, by name or handle." tone="bg-warn/15 text-warn">
                        {revealable && (
                            <Switch label="Show handles, mine and my crew's" checked={reveal} onChange={onReveal} className="mt-1" />
                        )}
                    </Rule>
                    <Rule n={3} title="Secrets" count={counts.secrets} sub="Passwords, keys, tokens and codes. Never shown, not even to you." tone="bg-accent-soft text-accent">
                        <span className="flex">{LOCKED}</span>
                    </Rule>
                </ol>
                <div className="flex flex-col gap-1 border-t border-line-2 bg-well px-4 py-3">
                    <span className="text-[12px] font-semibold text-ink">What no rule can see</span>
                    <span className="text-[11.5px] leading-[1.45] text-ink-2">Free prose: your own words in a debrief, a case note or a description. Blur it with the brush.</span>
                </div>
            </section>
        </div>
    );
}
