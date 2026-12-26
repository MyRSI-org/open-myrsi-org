import React, { ReactNode } from 'react';
import { prefersReducedMotion } from '../../../../lib/motion';
import { cx } from './cx';
import MonoLabel from './MonoLabel';

/**
 * The AWARD SEAL (Academy 1n): a certificate as awarded, the award glyph in the accent beside its name and who issued it. The
 * one celebratory moment in the Academy: the seal lands once (`fresh`, the screen's call: the certification just arrived),
 * never on every render of the record, and both reduce rules fold it still (the global collapse in index.css). The words
 * carry the meaning; the seal is decoration. The issuer is a person, so the caller passes a MemberChip.
 *
 * `moment` (signature touch 07, a certificate lands): the large seal with its eyebrow, the name as the moment's words and
 * the caller's acts under them. Fresh, twelve ticks spread from the seal and fade once as it lands; with Reduce motion (the
 * device's or the member's own) the ticks are not drawn at all and the seal stands still.
 */
export interface AwardSealProps {
    /** The certificate's name. */
    name: string;
    /** Who issued it (a MemberChip); absent when the record does not say. */
    issuer?: ReactNode;
    /** When, in the viewer's words ("19 Sep 2026"); absent when not known. */
    when?: string | null;
    /** The seal lands once: true only where the award has just arrived. */
    fresh?: boolean;
    /** The large moment: the seal, its eyebrow, the name and `actions` under it. */
    moment?: boolean;
    /** The moment's acts (Announce it), drawn only by a caller whose viewer may take them. */
    actions?: ReactNode;
    className?: string;
}

/** The twelve ticks' turns, a tick every 30 degrees. */
const TICKS = Array.from({ length: 12 }, (_, i) => i * 30);

function Issued({ issuer, when }: { issuer?: ReactNode; when: string | null }) {
    if (!issuer && !when) return null;
    return (
        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-mute">
            {issuer && <><span>Issued by</span><span className="min-w-0">{issuer}</span></>}
            {issuer && when && <span aria-hidden="true">·</span>}
            {when && <span className="font-mono tabular-nums">{issuer ? when : `Issued ${when}`}</span>}
        </p>
    );
}

export default function AwardSeal({ name, issuer, when = null, fresh = false, moment = false, actions, className = '' }: AwardSealProps) {
    if (moment) {
        const ticks = fresh && !prefersReducedMotion();
        return (
            <div data-award-seal="" data-award-moment="" className={cx('flex min-w-0 flex-col items-center gap-4 sm:flex-row sm:gap-6', className)}>
                <span aria-hidden="true" className="relative grid size-[136px] flex-none place-items-center">
                    {ticks && TICKS.map((deg) => (
                        <span
                            key={deg}
                            data-award-tick=""
                            className="sf-award-tick absolute top-1/2 left-1/2 -mt-1 -ml-px h-2 w-0.5 rounded-full bg-accent/55"
                            style={{ '--tick': `${deg}deg` } as React.CSSProperties}
                        />
                    ))}
                    <span className="grid size-24 place-items-center rounded-full border border-accent/30 bg-panel">
                        <i data-award-glyph="" className={cx('fa-solid fa-award text-[44px] text-accent', fresh && 'sf-award-seal')} />
                    </span>
                </span>
                <div className="flex min-w-0 flex-col items-center sm:items-start">
                    <MonoLabel size="lg" tone="accent" weight="semibold">Certificate</MonoLabel>
                    <p className="mt-1 text-center text-[24px] font-bold leading-tight sm:text-[26px] text-ink wrap-break-word sm:text-left">{name}</p>
                    <Issued issuer={issuer} when={when} />
                    {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
                </div>
            </div>
        );
    }
    return (
        <div data-award-seal="" className={cx('flex min-w-0 items-center gap-3', className)}>
            <i aria-hidden="true" data-award-glyph="" className={cx('fa-solid fa-award shrink-0 text-[26px] text-accent', fresh && 'sf-award-seal')} />
            <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-ink">{name}</p>
                <Issued issuer={issuer} when={when} />
            </div>
        </div>
    );
}
