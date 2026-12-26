// The one builder of a link into Alliances, for the server and the screens: it writes the address lib/addressable.ts reads. An id that
// is no uuid opens the module at its first page.
export const ALLIANCES_VIEW_LINK = 'alliances';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function alliancePartnerLink(partnerId: string): string {
    return UUID_RE.test(partnerId) ? `?view=alliances&partner=${partnerId.toLowerCase()}` : ALLIANCES_VIEW_LINK;
}
