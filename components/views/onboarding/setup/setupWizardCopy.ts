// The SetupWizard's and the DONE step's words. No canvas draws the DONE card: it is written in
// the setup steps' register — the eyebrow, a title that states a fact, a lede that says what the
// org IS now, and where each thing the wizard touched lives from here on (every step is
// reversible in Admin and says so). A `.ts` sibling so the two components stay pure component
// files (react-refresh).
//
// Every string below except the brief's own title, its "empty org" lede and the four
// destinations.

import type { SetupStepKey } from './setupTypes';
import { placeOf, type ConsolePageId } from '../../../../lib/adminConsole/pages';

/** The four signed-in steps, in rail order — the SetupWizard's own keys (CLAIM and VERIFY are pre-session). */
export type AuthedSetupStep = Extract<SetupStepKey, 'identity' | 'alerts' | 'features' | 'done'>;
export const AUTHED_SETUP_STEPS: readonly AuthedSetupStep[] = Object.freeze(['identity', 'alerts', 'features', 'done'] as const);

/** The step a mounted wizard opens on: DONE once setup is complete (a hold through FINISH), IDENTITY otherwise. */
export const initialAuthedStep = (completed: boolean): AuthedSetupStep => (completed ? 'done' : 'identity');

// ---------------------------------------------------------------------------------------
// Shell (SetupWizard)
// ---------------------------------------------------------------------------------------
export const SETUP_WIZARD_COPY = {
    /** The quiet header link — completes setup as skipped so a returning admin is never trapped. */
    finishLater: 'Finish later in Admin →',
    finishLaterFailed: 'Setup couldn’t be marked finished.',
    finishLaterFailedBody: 'Nothing else changed. Try again, or keep going through the steps.',
} as const;

// ---------------------------------------------------------------------------------------
// DONE (step 6 of 6)
// ---------------------------------------------------------------------------------------
export type DoneDestination = 'admin' | 'dashboard';

export interface DoneRow {
    key: 'identity' | 'colour' | 'alerts' | 'modules' | 'publicPage';
    /** fa- class without the family prefix. */
    icon: string;
    name: string;
    /** The admin console page it lives on (every page has an address). */
    page: ConsolePageId;
    /** That page's place, in the console's own words (lib/adminConsole/pages.ts placeOf). */
    where: string;
    /** What lives there, one sentence. */
    note: string;
    /** The permission the row's own controls sit on, where the page opens for more people than hold it. */
    permission?: string;
}

/**
 * Where each thing the wizard touched lives now, in the steps' own order, plus the public page
 * — the one switch setup deliberately did NOT flip. The words the release notices use).
 *
 * The stated location must be the REAL one ("the app never claims more than it did"), and `note` lists only what that page
 * holds: the motto and the banner (heroImageUrl) are edited on the Public page, not under Name and logo. The name, the logo,
 * the tagline and the banner are Identity's, and so is the colour, a band on the same page for its own permission.
 */
const doneRow = (r: Omit<DoneRow, 'where'>): DoneRow => ({ ...r, where: placeOf(r.page) });
export const DONE_ROWS: readonly DoneRow[] = Object.freeze([
    doneRow({ key: 'identity', icon: 'fa-signature', name: 'Identity', page: 'public.name', permission: 'admin:config:branding', note: 'The name, logo, tagline, banner, About and links.' }),
    doneRow({ key: 'colour', icon: 'fa-palette', name: 'Colour', page: 'public.name', permission: 'admin:config:theme', note: 'The accent and the ground, on Identity.' }),
    doneRow({ key: 'alerts', icon: 'fa-bell', name: 'Alerts', page: 'connections.discord', permission: 'admin:config:discord', note: 'Channels, ping roles and the per-service overrides.' }),
    doneRow({ key: 'modules', icon: 'fa-toggle-on', name: 'Modules', page: 'modules', note: 'Switch anything on or off. Records are kept either way.' }),
    doneRow({ key: 'publicPage', icon: 'fa-globe', name: 'Public page', page: 'public.page', note: 'What the page is for and the cards it carries. Turn it on when you’ve written an About.' }),
]);

export const DONE_COPY = {
    title: 'Your org is set up.',
    whereEyebrow: 'WHERE EACH THING LIVES NOW',
    whereLabel: 'Where each thing lives now',
    primary: 'Go to the dashboard',
    /** What happens to the people the address is shared with: said here, as nobody is told when one arrives. */
    arrivals: `People who sign in arrive as Clients. Make them members in ${placeOf('people.clients')}.`,
    footPageOff: 'FINISHING SETUP PUBLISHED NOBODY · THE PUBLIC PAGE IS A SEPARATE SWITCH',
    footPageOn: 'THE PUBLIC PAGE WAS ALREADY ON · FINISHING SETUP CHANGED NOTHING ABOUT THAT',
} as const;

/**
 * The lede states what the org IS now — honestly. `fresh` is `setupState.fresh` (the org had no
 * members at claim); `pageOn` is the public page's switch. The brief's sentence is the fresh,
 * page-off case; the other three say the truth for an org claimed with members already in it
 * or with its page already on.
 */
export function doneLede(input: { fresh: boolean; pageOn: boolean }): string {
    const who = input.fresh ? 'An empty org, ready to recruit.' : 'Your members are already here.';
    const page = input.pageOn ? 'The public page is on. Visitors already see it.' : 'The public page is still off.';
    return `${who} ${page}`;
}
