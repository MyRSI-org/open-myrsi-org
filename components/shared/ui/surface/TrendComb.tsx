import React from 'react';
import { cx } from './cx';

/**
 * A short run of periods as teeth; money arrives in lumps after op nights, and a smooth line would draw a trend that
 * does not exist. One neutral tooth per period, the current period in the accent; a period that went negative hangs
 * below the line in the risk hue. Teeth grow once (DIAL).
 *
 * Each tooth is focusable and names its period and exact figure; the whole is a group named by `caption`. A period
 * with nothing in it is a real zero the read found, drawn as a stub on the line.
 */
export interface CombBar {
    key: string;
    /** The period in words ("Week of 7 Sep"). */
    label: string;
    value: number;
}

export interface TrendCombProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    bars: readonly CombBar[];
    caption: string;
    /** The tooth drawn in the accent. Default: the last (the current period). Null: none. */
    highlight?: number | null;
    /** The exact figure a tooth names. */
    format?: (value: number) => string;
    /** Height in px. Default 56. */
    height?: number;
    className?: string;
}

export default function TrendComb({ bars, caption, highlight, format = (v) => String(v), height = 56, className = '', ...rest }: TrendCombProps) {
    const current = highlight === undefined ? bars.length - 1 : highlight;
    const maxUp = Math.max(0, ...bars.map((b) => (Number.isFinite(b.value) ? b.value : 0)));
    const maxDown = Math.max(0, ...bars.map((b) => (Number.isFinite(b.value) ? -b.value : 0)));
    const span = maxUp + maxDown;
    // The line sits where the split of the range puts it; with no negatives it is the floor.
    const upShare = span === 0 ? 1 : maxUp / span;
    const upH = Math.round(height * upShare);
    const downH = height - upH;
    return (
        <div role="group" aria-label={caption} className={cx('min-w-0', className)} data-trend-comb="" {...rest}>
            <div className="flex w-full items-stretch gap-[3px]" style={{ height }}>
                {bars.map((b, i) => {
                    const v = Number.isFinite(b.value) ? b.value : 0;
                    const up = v >= 0;
                    const share = span === 0 ? 0 : Math.abs(v) / (up ? Math.max(maxUp, 1) : Math.max(maxDown, 1));
                    const px = Math.max(2, Math.round((up ? upH : downH) * share));
                    const hot = i === current;
                    return (
                        <span
                            key={b.key}
                            tabIndex={0}
                            role="img"
                            aria-label={`${b.label}: ${format(v)}`}
                            title={`${b.label} · ${format(v)}`}
                            data-tooth={b.key}
                            data-current={hot ? '' : undefined}
                            className="group/tooth relative flex flex-1 basis-0 flex-col rounded-[3px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                        >
                            <span className="flex flex-col justify-end" style={{ height: upH }}>
                                {up && (
                                    <span
                                        className={cx('sf-dial-y block w-full rounded-t-[3px] transition-[filter] duration-150 group-hover/tooth:brightness-125', hot ? 'bg-accent' : 'bg-line-strong')}
                                        style={{ height: px, animationDelay: `${i * 45}ms` }}
                                    />
                                )}
                            </span>
                            {downH > 0 && (
                                <span className="flex flex-col justify-start border-t border-line" style={{ height: downH }}>
                                    {!up && (
                                        <span
                                            data-below=""
                                            className={cx('sf-dial-y block w-full rounded-b-[3px] transition-[filter] duration-150 group-hover/tooth:brightness-125', hot ? 'bg-risk' : 'bg-risk/45')}
                                            style={{ height: px, animationDelay: `${i * 45}ms` }}
                                        />
                                    )}
                                </span>
                            )}
                        </span>
                    );
                })}
            </div>
        </div>
    );
}
