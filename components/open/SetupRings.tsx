import React from 'react';
import { cx } from '../shared/ui/surface/cx';

/** The setup's steps as rings around the org's mark, as the browser setup before it draws them (lib/setup/pageLook.ts). For the eye
 *  alone: the card names its step in words, and a narrow screen keeps the plain rail. */
export interface SetupRingsProps {
    steps: ReadonlyArray<{ key: string; label: string }>;
    current: string;
    /** The org's own picture, once it has one. */
    iconUrl?: string | null;
    className?: string;
}

/** One size on every step and in every window, in pixels, as the browser setup draws them. `top` to `low`: how far from the middle the
 *  first and the last step sit, so that each name has a line of its own. `far`: the rings beyond the steps, which only fill the side. */
const g = { wide: 460, high: 800, x: 96, first: 78, last: 290, mark: 60, name: 16, gap: 14, top: -66, low: 110, far: [350, 420, 500, 590, 690] };

export default function SetupRings({ steps, current, iconUrl, className }: SetupRingsProps) {
    const middle = g.high / 2;
    const at = steps.findIndex((s) => s.key === current);
    const span = Math.max(1, steps.length - 1);
    return (
        <div
            aria-hidden="true"
            data-testid="setup-rings"
            className={cx('sticky top-[62px] h-[calc(100dvh-62px)] overflow-hidden border-r border-line bg-panel bg-linear-160 from-brand/15 via-transparent via-45% to-transparent', className)}
        >
            <svg viewBox={`0 0 ${g.wide} ${g.high}`} width={g.wide} height={g.high} className="absolute left-0 top-1/2 max-w-none -translate-y-1/2 overflow-visible">
                {g.far.map((r) => <circle key={r} cx={g.x} cy={middle} r={r} fill="none" strokeWidth={1.3} className="stroke-line" />)}
                {steps.map((s, i) => {
                    const r = g.first + ((g.last - g.first) * i) / span;
                    const now = i === at;
                    return (
                        <circle
                            key={s.key}
                            cx={g.x}
                            cy={middle}
                            r={r}
                            fill="none"
                            strokeWidth={now ? 2.2 : 1.3}
                            strokeDasharray={now ? '5 7' : undefined}
                            style={{ transformOrigin: `${g.x}px ${middle}px` }}
                            className={now ? 'animate-[spin_70s_linear_infinite] stroke-accent' : i < at ? 'stroke-accent/55' : 'stroke-line-strong'}
                        />
                    );
                })}
                {steps.map((s, i) => {
                    const r = g.first + ((g.last - g.first) * i) / span;
                    const up = g.top + ((g.low - g.top) * i) / span;
                    const x = g.x + Math.sqrt(r * r - up * up);
                    const y = middle + up;
                    const state = i < at ? 'done' : i === at ? 'now' : 'next';
                    return (
                        <g key={s.key} data-step={s.key} data-state={state}>
                            <circle
                                cx={x}
                                cy={y}
                                r={state === 'now' ? 7 : 5}
                                strokeWidth={1.5}
                                className={state === 'done' ? 'fill-ok' : state === 'now' ? 'fill-accent' : 'fill-panel stroke-dim'}
                            />
                            <text
                                x={x + g.gap}
                                y={y + g.name / 3}
                                fontSize={g.name}
                                paintOrder="stroke"
                                strokeWidth={7}
                                className={cx('stroke-panel font-sans', state === 'now' ? 'fill-ink font-bold' : state === 'done' ? 'fill-ink-2 font-medium' : 'fill-mute font-medium')}
                            >
                                {s.label.charAt(0) + s.label.slice(1).toLowerCase()}
                            </text>
                        </g>
                    );
                })}
                <image
                    href={iconUrl || '/icon.svg'}
                    x={g.x - g.mark / 2}
                    y={middle - g.mark / 2}
                    width={g.mark}
                    height={g.mark}
                    preserveAspectRatio="xMidYMid slice"
                    style={{ clipPath: 'inset(0 round 14px)' }}
                />
            </svg>
        </div>
    );
}
