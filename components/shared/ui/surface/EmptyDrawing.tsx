import React from 'react';
import type { EmptyDrawingName } from './emptyDrawings';

/**
 * Signature touch 06: a 72px line drawing on the surface's own lines, its one light mark (`.sf-empty-mark`) easing
 * into place once (600 ms); both reduce rules leave it still. `horizon`: nothing waiting (a planet's limb and a moon
 * on its orbit); `hangar`: no hulls; `radar`: no operations; `pages`: no pages. Hidden from a screen reader: the
 * note's words say it.
 */
export default function EmptyDrawing({ name, className }: { name: EmptyDrawingName; className?: string }) {
    const common = { 'aria-hidden': true, fill: 'none', 'data-empty-drawing': name, className } as const;
    switch (name) {
        case 'horizon':
            return (
                <svg width="72" height="56" viewBox="0 0 72 56" {...common}>
                    <path d="M4 52 A40 40 0 0 1 68 52" className="fill-panel-2 stroke-line-strong" strokeWidth="1.5" />
                    <ellipse cx="36" cy="26" rx="32" ry="9" className="stroke-line" strokeWidth="1" transform="rotate(-12 36 26)" />
                    <path d="M8 34 A32 9 -12 0 1 22 20" className="stroke-line-strong" strokeWidth="1" strokeDasharray="2 3" />
                    <circle cx="26" cy="18" r="3" className="sf-empty-mark fill-ink-2" />
                </svg>
            );
        case 'hangar':
            return (
                <svg width="72" height="48" viewBox="0 0 72 48" {...common}>
                    <path d="M6 44 V24 A30 18 0 0 1 66 24 V44" className="stroke-line-strong" strokeWidth="1.5" />
                    <path d="M2 44 H70" className="stroke-line-strong" strokeWidth="1.5" />
                    <path d="M20 44 V30 H52 V44" className="stroke-line" strokeWidth="1" />
                    <path d="M26 36 H46" className="stroke-line" strokeWidth="1" />
                    <path d="M30 24 l6 -3 l6 3" className="sf-empty-mark stroke-ink-2" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            );
        case 'radar':
            return (
                <svg width="72" height="48" viewBox="0 0 72 48" {...common}>
                    <path d="M36 44 m-36 0 a36 36 0 0 1 72 0" className="stroke-line" strokeWidth="1" />
                    <path d="M36 44 m-24 0 a24 24 0 0 1 48 0" className="stroke-line-strong" strokeWidth="1" />
                    <path d="M36 44 m-12 0 a12 12 0 0 1 24 0" className="stroke-line-strong" strokeWidth="1.5" />
                    <path d="M36 44 L58 22" className="sf-empty-mark stroke-mute" strokeWidth="1.5" strokeLinecap="round" />
                    <circle cx="36" cy="44" r="2" className="fill-mute" />
                </svg>
            );
        case 'pages':
            return (
                <svg width="72" height="48" viewBox="0 0 72 48" {...common}>
                    <path d="M36 12 C 28 6, 14 6, 6 9 V42 C 14 39, 28 39, 36 44 C 44 39, 58 39, 66 42 V9 C 58 6, 44 6, 36 12 Z" className="stroke-line-strong" strokeWidth="1.5" strokeLinejoin="round" />
                    <path d="M36 12 V44" className="stroke-line-strong" strokeWidth="1" />
                    <path d="M12 18 H28 M12 24 H26 M44 18 H60" className="stroke-line" strokeWidth="1" strokeLinecap="round" />
                    <path d="M44 25 H54" className="sf-empty-mark stroke-ink-2" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
            );
    }
}
