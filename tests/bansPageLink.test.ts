// @vitest-environment node
import { describe, it, expect } from 'vitest';

// =============================================================================
// The owed sanction notice's link (lib/db/sanctionNotices.ts BANS_PAGE_LINK) is a notification link: notify() nulls any link
// isNotificationLink refuses (a value of an address takes no dot), so a console page id written as it is (`people.bans`) reached
// the bell with no link at all. Written in a spelling the spine takes, it still opens the console's Bans & appeals page, and the
// address is written back in the page's own spelling (RETIRED_CONSOLE_PAGES, NavigationContext.replaceConsole).
// =============================================================================

import { BANS_PAGE_LINK } from '../lib/db/sanctionNotices';
import { isNotificationLink } from '../lib/notificationSpine';
import { parseAddress, linkTargetView } from '../lib/addressable';
import { canOpenPage, isConsolePageId } from '../lib/adminConsole/pages';

describe('the Bans page link on an owed sanction notice', () => {
    it('is a link the notification spine keeps', () => {
        expect(isNotificationLink(BANS_PAGE_LINK)).toBe(true);
    });

    it('opens the console on Bans & appeals, and only for a holder of admin:user:ban', () => {
        const address = parseAddress(BANS_PAGE_LINK);
        expect(address.view).toBe('admin');
        expect(address.page).toBe('people.bans');
        expect(isConsolePageId(address.page)).toBe(true);
        expect(address.consoleRetired).toBe(true);
        expect(linkTargetView(BANS_PAGE_LINK, 1)).toBe('admin');
        const on = () => true;
        expect(canOpenPage(['admin:user:ban'], 'people.bans', on)).toBe(true);
        expect(canOpenPage([], 'people.bans', on)).toBe(false);
    });
});
