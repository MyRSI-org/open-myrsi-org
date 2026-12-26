import React, { ReactNode } from 'react';
import { useSession } from '../../contexts/SessionContext';
import { MonoLabel } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { REFUSALS, RefusalKind } from './doorCopy';

// =============================================================================
// RefusalCard — when the door does not open.
// =============================================================================
// Four refusals, each in the same card as the sign-in it replaces, with the org's band and
// colour still around it. None renders as an error: each says WHAT HAPPENED, WHAT YOU CAN DO
// and WHO CAN FIX IT — even when the answer is nobody. The door mounts two of them today: ORG
// OFFLINE here; the caller's own ban is the wall itself, drawn in this card's place.
//
// The card's head is the pass's: the 44px tinted glyph box, the eyebrow (17h's refusal name),
// then a 19px title over the three rows — so a refusal has something at title weight and reads
// as a page, not a list.

const TONE: Record<RefusalKind, { border: string; text: string; glyph: string }> = {
    banned: { border: 'border-risk/30', text: 'text-risk', glyph: 'bg-risk/10 border-risk/35' },
    org_offline: { border: 'border-warn/30', text: 'text-warn', glyph: 'bg-warn/10 border-warn/35' },
    not_a_member: { border: 'border-info/30', text: 'text-info', glyph: 'bg-info/10 border-info/35' },
    org_unlisted: { border: 'border-line', text: 'text-dim', glyph: 'bg-well border-line' },
};

export interface RefusalCardProps {
    kind: RefusalKind;
    /** The refusal's own body under the three rows (BANNED: Bans' notice). */
    children?: ReactNode;
}

export default function RefusalCard({ kind, children }: RefusalCardProps) {
    const copy = REFUSALS[kind];
    const tone = TONE[kind];
    const rows: Array<[string, string]> = [['What happened', copy.what], ['What you can do', copy.do], ['Who can fix it', copy.who]];
    return (
        <section
            aria-labelledby="door-refusal-heading"
            className={cx('border rounded-[13px] overflow-hidden bg-panel', tone.border)}
            data-testid="door-refusal-card"
            data-refusal={kind}
        >
            <div className="px-[22px] pt-[26px] pb-5">
                <span className={cx('flex size-11 rounded-[12px] border items-center justify-center', tone.glyph, tone.text)} aria-hidden="true" data-testid="door-refusal-glyph">
                    <i className={cx('fa-solid text-lg', copy.icon)} />
                </span>
                <MonoLabel as="div" size="sm" weight="bold" className={cx('mt-[18px] tracking-[0.2em]', tone.text)} data-testid="door-refusal-name">{copy.name}</MonoLabel>
                <h2 id="door-refusal-heading" className="mt-[11px] font-sans font-bold text-[19px] leading-[1.25] tracking-[-0.015em] text-ink text-balance" data-testid="door-refusal-title">{copy.title}</h2>
            </div>
            <dl className="px-[22px] pb-[22px] flex flex-col gap-3.5">
                {rows.map(([label, text]) => (
                    <div key={label}>
                        <MonoLabel as="dt" size="xs" tone="faint">{label}</MonoLabel>
                        <dd className="mt-1.5 font-sans text-[13px] leading-[1.6] text-ink-2 text-pretty">{text}</dd>
                    </div>
                ))}
            </dl>
            {children != null && <div className="border-t border-line-2 px-[22px] pt-4 pb-[18px]">{children}</div>}
        </section>
    );
}

/** The org-offline refusal's only action: clear a stale local session, as SuspendedView offered. */
export const OfflineNoticeBody: React.FC = () => {
    const { logout } = useSession();
    return <SignOutLink onClick={logout} />;
};

const SignOutLink: React.FC<{ onClick: () => void }> = ({ onClick }) => (
    <button
        type="button"
        onClick={onClick}
        className="w-full px-4 py-2.5 rounded-lg font-sans text-faint text-xs font-bold uppercase tracking-[0.16em] hover:text-mute transition-colors"
    >
        Sign out
    </button>
);
