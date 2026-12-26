import { canOpenView, type ViewGateContext } from '../../../lib/viewGates';
import { ENTITY_VIEWS, parseAddress } from '../../../lib/addressable';
import { isNotificationLink } from '../../../lib/notificationSpine';

/** Who a person's link may open: the viewer's own record is `me`; anyone else's only when they are on the directory. */
export interface PeopleFacts {
    selfId: number | null;
    onDirectory: (id: number) => boolean;
}

/**
 * A record's link opens for this viewer when its view is open to them (lib/viewGates.ts canOpenView); a person only when
 * they are on the directory. The Search page's rows and Jump to's records both ask it, so a row the viewer cannot open
 * is text on the page and never offered in Jump to.
 */
export function recordLinkOpens(link: string, gate: ViewGateContext, people: PeopleFacts): boolean {
    if (!isNotificationLink(link)) return false;
    const address = parseAddress(link);
    if (address.entity?.kind === 'member') {
        const id = Number(address.entity.id);
        if (id === people.selfId) return canOpenView('me', gate);
        return people.onDirectory(id) && canOpenView(ENTITY_VIEWS.member, gate);
    }
    const v = address.entity ? ENTITY_VIEWS[address.entity.kind] : address.view;
    return typeof v === 'string' && canOpenView(v, gate);
}

/** The view a record's link opens on (their own record is `me`), or null: whose code Jump to starts for the row about to be opened. */
export function recordLinkView(link: string, selfId: number | null): string | null {
    if (!isNotificationLink(link)) return null;
    const address = parseAddress(link);
    if (!address.entity) return address.view ?? null;
    return address.entity.kind === 'member' && Number(address.entity.id) === selfId ? 'me' : ENTITY_VIEWS[address.entity.kind];
}
