import type { NotificationCategory } from '../../../lib/notificationSpine';
import type { OwedTile } from '../../shared/ui/surface/OwedRow';

/**
 * How an owed row is dressed wherever the feed is drawn as a list of work (Home's rail, the Needs-you page): the category's
 * tile (the six 29f words; a row with no category takes the mute dot) and the open control's word.
 */
export const OWED_TILE: Readonly<Record<NotificationCategory, OwedTile>> = {
    emergency: { icon: 'fa-radiation', tone: 'risk' },
    ops_duty: { icon: 'fa-kit-medical', tone: 'risk' },
    work: { icon: 'fa-list-check', tone: 'warn' },
    about_me: { icon: 'fa-user-clock', tone: 'info' },
    org_business: { icon: 'fa-landmark', tone: 'info' },
    trade: { icon: 'fa-store', tone: 'accent' },
};
export const NO_CATEGORY_TILE: OwedTile = { icon: 'fa-circle-dot', tone: 'mute' };

/** The open control's word by category; `OPEN` when nothing more specific is honest. */
export const OWED_CTA: Readonly<Record<NotificationCategory, string>> = {
    emergency: 'OPEN',
    ops_duty: 'OPEN',
    work: 'REVIEW',
    about_me: 'OPEN',
    org_business: 'REVIEW',
    trade: 'REVIEW',
};

export const tileOf = (category: NotificationCategory | undefined): OwedTile => (category ? OWED_TILE[category] : NO_CATEGORY_TILE);
export const ctaWordOf = (category: NotificationCategory | undefined): string => (category ? OWED_CTA[category] : 'OPEN');
