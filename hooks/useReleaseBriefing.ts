import { useCallback, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useConfig } from '../contexts/ConfigContext';
import { useData } from '../contexts/DataContext';
import { usePersistentNotifications } from '../contexts/PersistentNotificationsContext';
import { useOpenNotificationLink } from './useOpenNotificationLink';
import { useViewGateContext } from './useJumpTo';
import { linkTargetView } from '../lib/addressable';
import { canOpenView } from '../lib/viewGates';
import { releaseTagIcon, releaseTagLabel } from '../lib/releaseNotices';
import { BRIEFING_DEFAULT_LINK_LABEL, briefingRows, briefingViewerAllowed, isBriefingFold, openActionSubjects, type BriefingRow } from '../lib/releaseBriefing';
import { landWhatChangedWhole } from '../lib/help/landing';
import type { UpliftItem } from '../components/shared/ui/surface/UpliftNotice';
import type { ReleaseBriefing } from '../types';

/**
 * Who may be shown the release briefing, and the briefing itself (the home card, the changelog's
 * "What changed for you" list, the release band's link all ask here). Light on purpose: Auth, Data
 * and Config only, so a surface can decide to draw nothing before it touches the notices or the
 * link opener. `briefing` is null for a viewer the briefing is not for — a Client by the system
 * Client ROLE ID, or a viewer whose role cannot be placed (lib/releaseBriefing.ts).
 */
export function useReleaseBriefingAccess(): { allowed: boolean; briefing: ReleaseBriefing | null } {
    const { currentUser } = useAuth();
    const { orgMeta } = useData();
    const { releaseBriefing } = useConfig();
    const allowed = briefingViewerAllowed(currentUser, orgMeta?.clientRoleId);
    return { allowed, briefing: allowed ? releaseBriefing ?? null : null };
}

/** True when the briefing holds a row the card or the list could draw (seen or not). */
export function hasBriefingRows(briefing: ReleaseBriefing | null): boolean {
    return briefing !== null && Array.isArray(briefing.notices) && briefingRows(briefing.notices, new Set()).all.length > 0;
}

/**
 * Rows as the kit draws them. A row's link becomes "Have a look →" (or its own words) ONLY when the
 * viewer's view gate admits the view the link opens (lib/addressable.ts linkTargetView, the same
 * routing as the bell's opener; lib/viewGates.ts canOpenView, the Sidebar's own gates): no link that
 * would be clicked and then refused. Opening goes through the bell's one opener
 * (hooks/useOpenNotificationLink.ts) and never acknowledges the briefing.
 */
export function useReleaseItems(): { openSubjects: ReadonlySet<string>; toItems: (rows: readonly BriefingRow[]) => UpliftItem[] } {
    const { currentUser } = useAuth();
    const gate = useViewGateContext();
    const openLink = useOpenNotificationLink();
    const { notifications } = usePersistentNotifications();
    const openSubjects = useMemo(() => openActionSubjects(notifications), [notifications]);
    const selfId = currentUser?.id ?? null;

    const toItems = useCallback((rows: readonly BriefingRow[]): UpliftItem[] => rows.map(({ notice, alsoInNotices }) => {
        const link = notice.link;
        const target = linkTargetView(link, selfId);
        const opens = link !== null && target !== null && canOpenView(target, gate);
        // The card's fold row names the rows past its fourth: it opens the changelog's list with every row drawn.
        const fold = isBriefingFold(notice);
        return {
            key: notice.id,
            tag: releaseTagLabel(notice.module),
            icon: releaseTagIcon(notice.module),
            title: notice.title,
            body: notice.body,
            alsoInNotices,
            action: opens ? {
                label: notice.linkLabel ?? BRIEFING_DEFAULT_LINK_LABEL,
                onClick: () => { if (fold) landWhatChangedWhole(); openLink(link); },
            } : undefined,
        };
    }), [gate, openLink, selfId]);

    return { openSubjects, toItems };
}
