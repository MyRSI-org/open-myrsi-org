import React from 'react';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { FINANCE_BODY } from '../shell/financePages';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useOwnMoneyOpen } from '../money/ownMoney';

/**
 * The whole-page states the Finances shell draws instead of a page; the treasury that could not be read (no figure,
 * Try again) and a viewer who cannot open it (no permission string is printed at a member). Both point at what still
 * works: the member's own money, My money, which reads on its own path under either preset.
 */
function StatePanel({ icon, tone, eyebrow, title, children, testId }: {
    icon: string;
    tone: 'warn' | 'mute';
    eyebrow: string;
    title: string;
    children?: React.ReactNode;
    testId: string;
}) {
    return (
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid={testId}>
            <div className={FINANCE_BODY}><div className="animate-rise flex max-w-[620px] flex-col items-start px-4 py-14 sm:px-6">
                <span aria-hidden="true" className={cx('inline-flex size-12 items-center justify-center rounded-xl', tone === 'warn' ? 'bg-warn/12 text-warn' : 'bg-well text-mute')}>
                    <i className={cx('fa-solid text-[18px]', icon)} />
                </span>
                <MonoLabel as="p" size="xs" tone="faint" className="mt-5">{eyebrow}</MonoLabel>
                <h2 className="mt-2 font-serif text-[24px] leading-[1.3] text-ink">{title}</h2>
                {children}
            </div></div>
        </div>
    );
}

/**
 * The way to the member's own money: offered only to a viewer who has money of their own here (Finances on, not a
 * Client; useOwnMoneyOpen), and it opens My money.
 */
export function YourMoney() {
    const { openFinances } = useNavActions();
    const open = useOwnMoneyOpen();
    if (!open) return null;
    return (
        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openFinances('money')} icon={<i className="fa-solid fa-wallet text-[10px]" aria-hidden="true" />} data-testid="treasury-your-money">
            Open my money
        </ActionButton>
    );
}

/** The finances bundle could not be read: say so, offer Try again, and the member's own money. */
export function TreasuryUnavailable({ onRetry }: { onRetry: () => Promise<void> }) {
    return (
        <ReadFailed density="page" what="treasury" onRetry={onRetry} data-testid="finances-unavailable">
            <YourMoney />
        </ReadFailed>
    );
}

/** A viewer without the treasury read: one line, and their own money. */
export function TreasuryClosed() {
    return (
        <StatePanel icon="fa-lock" tone="mute" eyebrow="Finances" title="You don't have access to the treasury." testId="finances-closed">
            <div className="mt-5"><YourMoney /></div>
        </StatePanel>
    );
}
