import React from 'react';
import { cx } from '../../shared/ui/surface/cx';
import { SkeletonRows } from '../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import type { EligibleView } from './useEligiblePicks';
import type { RosterState } from '../../../contexts/MembersContext';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const LINE = 'px-2 py-2 text-[12px] leading-[1.5]';
/** A wait's row holds its bars' height (py-2 round three 32px rows) from its first frame: the picker's list never grows from a hairline. */
const WAIT = 'min-h-34';

/**
 * The lines a picker shows around the server's list of who it may offer (useEligiblePicks): while it is asked,
 * when it could not be asked (with Retry — the picker offers nobody then), and when the server's list was cut at a
 * cap (it may be missing someone, so it is never read as everyone). List items, for the picker's own list.
 */
export default function EligibleStatus({ view, onRetry, checking, failed }: {
    view: EligibleView;
    onRetry: () => void;
    /** "Checking who can sit here": the label of the rows' skeleton while the list is asked. */
    checking: string;
    /** "Couldn't check who can sit here." */
    failed: string;
}) {
    if (view.state === 'idle' || view.state === 'loading') {
        return <li className={WAIT}><SkeletonRows rows={3} bar="h-8" label={checking} delay={SKELETON_DELAY_MS} className="px-2 py-2" data-testid="eligible-checking" /></li>;
    }
    if (view.state === 'failed') {
        return (
            <li role="alert" className={cx(LINE, 'flex flex-wrap items-center gap-x-2 text-ink-2')} data-testid="eligible-failed">
                <span>{failed}</span>
                <button type="button" onClick={onRetry} className={cx('font-semibold text-accent hover:text-accent-hover rounded-sm', FOCUS)}>Try again</button>
            </li>
        );
    }
    if (view.saturated) {
        return <li className={cx(LINE, 'text-faint')} data-testid="eligible-cut">Not everyone could be checked, so someone may be missing.</li>;
    }
    return null;
}

/**
 * The line a member picker shows when it offers nobody. The picker filters the org's roster by the server's list, so an
 * empty roster that is still on its way, or could not be read, is never "Nobody matches.": only a read roster leaves
 * nobody to offer.
 */
export function MemberPickEmpty({ rosterState, members, none }: { rosterState: RosterState | undefined; members: number; none: string }) {
    if (members === 0 && rosterState === 'pending') {
        return <li className={WAIT}><SkeletonRows rows={3} bar="h-8" label="Loading the members" delay={SKELETON_DELAY_MS} className="px-2 py-2" data-testid="member-pick-loading" /></li>;
    }
    if (members === 0 && rosterState === 'missing') {
        return <li role="alert" className={cx(LINE, 'text-ink-2')} data-testid="member-pick-unread">Couldn't read the members.</li>;
    }
    return <li className={cx(LINE, 'text-dim')} data-testid="member-pick-none">{none}</li>;
}
