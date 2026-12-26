import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';

/**
 * How old the waiting work is, as a few buckets; a label, a bar against the fullest bucket, the count. The bucket's
 * hue says how late it is (ok · warn · risk, the AGE reading); the label and the count carry the meaning, so the
 * bars are decoration and arrive once (DIAL). A queue in any module can use it (claims on the desk, requests waiting
 * on a quartermaster).
 *
 * A bucket's count is a number the caller read; a count it could not read is not drawn as 0: the caller leaves the
 * block out and says so instead.
 */
export type AgeingTone = 'ok' | 'warn' | 'risk';

export interface AgeingBucket {
    key: string;
    /** "< 24h", "1–3d", … */
    label: string;
    count: number;
    tone: AgeingTone;
}

export interface AgeingBarsProps extends Omit<React.HTMLAttributes<HTMLUListElement>, 'children'> {
    buckets: readonly AgeingBucket[];
    className?: string;
}

const FILL: Record<AgeingTone, string> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk' };

export default function AgeingBars({ buckets, className = '', ...rest }: AgeingBarsProps) {
    const max = Math.max(1, ...buckets.map((b) => (Number.isFinite(b.count) ? b.count : 0)));
    return (
        <ul className={cx('flex flex-col gap-2', className)} data-ageing-bars="" {...rest}>
            {buckets.map((b, i) => {
                const n = Number.isFinite(b.count) && b.count > 0 ? b.count : 0;
                return (
                    <li key={b.key} className="grid grid-cols-[52px_minmax(0,1fr)_28px] items-center gap-3" data-ageing={b.key}>
                        <MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">{b.label}</MonoLabel>
                        <span aria-hidden="true" className="relative h-1.5 overflow-hidden rounded-full bg-well">
                            {n > 0 && (
                                <span
                                    className={cx('sf-dial-x absolute inset-y-0 left-0 rounded-full', FILL[b.tone])}
                                    style={{ width: `${Math.max(4, (n / max) * 100)}%`, animationDelay: `${i * 70}ms` }}
                                />
                            )}
                        </span>
                        <span className={cx('text-right font-mono text-[12px] tabular-nums', n > 0 ? 'text-ink' : 'text-faint')}>{n}</span>
                    </li>
                );
            })}
        </ul>
    );
}
